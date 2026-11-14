// HC-OWN ──────────────────────────────────────────────────────────────────
// 内部只读接口：把海关数据暴露给同机的工具服务（ai-crm-tools）。
//
// 🔴 为什么需要这一层（而不是让工具服务直连 SQLite）：
//   1. 服务器 Node v20，没有内置 `node:sqlite`；装 better-sqlite3 要 node-gyp 编译。
//   2. 多进程写同一个 SQLite 会锁库（引擎是唯一写者，这条边界必须保留）。
//   3. 工具服务直连 = 绕过全部业务校验与口径（金额折算、国家归一化、信号计算）。
//
// 鉴权：共享密钥 `INTERNAL_TOOL_TOKEN`（引擎与工具服务同源于 .env）。
// 🔴 默认拒绝：没配密钥就 401，不是「没配就放行」——那等于把海关库公开在内网。
//
// 部署：nginx 必须 deny /api/internal（见 docs/16 §7.1），本路由不接受公网访问。
// 只读：本文件不提供任何写接口，避免多写者。
// ──────────────────────────────────────────────────────────────────────────

import { Hono } from 'hono';
import type { Variables } from '../web-context.js';
import {
  listBuyers,
  getBuyerDetail,
  datasetOverview,
  signalCounts,
  type BuyerSort,
} from '../services/customs/query.js';
import { normalizeCountry, countryLabel } from '../services/customs/normalize.js';
import { logger } from '../logger.js';

const internalCustoms = new Hono<{ Variables: Variables }>();

/** 区域 → ISO2 列表。覆盖外贸常说的几个大区；未收录的区域名会退化成单国查询。 */
const REGIONS: Record<string, string[]> = {
  欧洲: ['DE', 'FR', 'IT', 'ES', 'GB', 'NL', 'BE', 'PL', 'PT', 'AT', 'SE', 'DK', 'FI', 'NO', 'IE', 'CZ', 'HU', 'RO', 'GR', 'CH', 'RU', 'UA', 'TR'],
  EU: ['DE', 'FR', 'IT', 'ES', 'NL', 'BE', 'PL', 'PT', 'AT', 'SE', 'DK', 'FI', 'IE', 'CZ', 'HU', 'RO', 'GR'],
  欧盟: ['DE', 'FR', 'IT', 'ES', 'NL', 'BE', 'PL', 'PT', 'AT', 'SE', 'DK', 'FI', 'IE', 'CZ', 'HU', 'RO', 'GR'],
  北美: ['US', 'CA', 'MX'],
  南美: ['BR', 'AR', 'CL', 'PE', 'CO', 'VE', 'EC'],
  拉美: ['BR', 'MX', 'AR', 'CL', 'PE', 'CO'],
  东南亚: ['VN', 'TH', 'ID', 'MY', 'SG', 'PH'],
  东盟: ['VN', 'TH', 'ID', 'MY', 'SG', 'PH'],
  中东: ['AE', 'SA', 'QA', 'KW', 'OM', 'BH', 'IL', 'JO', 'IQ', 'IR'],
  非洲: ['ZA', 'EG', 'NG', 'KE', 'MA', 'DZ', 'TN', 'ET', 'GH'],
  东亚: ['JP', 'KR', 'CN', 'TW', 'HK', 'MN'],
  南亚: ['IN', 'PK', 'BD', 'LK', 'NP'],
  大洋洲: ['AU', 'NZ'],
  独联体: ['RU', 'UA', 'KZ', 'BY', 'UZ'],
};

function regionCountries(region: string): string[] {
  const key = String(region || '').trim();
  if (!key) return [];
  if (REGIONS[key]) return REGIONS[key];
  // 英文/中文别名
  for (const [name, list] of Object.entries(REGIONS)) {
    if (name.toUpperCase() === key.toUpperCase()) return list;
  }
  const alias: Record<string, string> = {
    EUROPE: '欧洲', 'EUROPEAN UNION': '欧盟', 'NORTH AMERICA': '北美',
    'SOUTH AMERICA': '南美', LATAM: '拉美', 'SOUTHEAST ASIA': '东南亚',
    'MIDDLE EAST': '中东', AFRICA: '非洲', 'EAST ASIA': '东亚',
    'SOUTH ASIA': '南亚', OCEANIA: '大洋洲', CIS: '独联体',
  };
  const mapped = alias[key.toUpperCase()];
  return mapped ? REGIONS[mapped] : [];
}

/** 已知区域名（报错时list给模型看，便于它换个说法重试）。 */
const KNOWN_REGIONS = Object.keys(REGIONS).join(' / ');

/**
 * 「南极洲」这类区域在表里查不到时，**必须报错，不能静默退化成全库**。
 *
 * 🔴 实测踩到（2026-11-05）：用户问「找 3 个南极洲的客户」，
 *    regionCountries 返回 []，等于没加任何国家筛选 ⇒ 查询变成「全库按金额前 3 名」，
 *    结果返回了荷兰/意大利/英国的买家。
 *    模型这次自己发现了矛盾并纠正，但**工具不该把「不认识」变成「不筛选」**——
 *    换个模型或者多轮之后，很可能就把欧洲公司当成南极客户报给用户了。
 *
 * 判据：region 非空 && 解析结果为空 && countries 也没给 ⇒ 400。
 */
function unknownRegionError(region: string, countries: string[]): string | null {
  const key = String(region || '').trim();
  if (!key) return null;
  if (regionCountries(key).length > 0) return null;
  if (countries.length > 0) return null; // 给了具体国家就以国家为准
  return `不认识这个区域「${key}」。可用区域：${KNOWN_REGIONS}。请改用具体国家（如 DE,FR）或换一个区域名。`;
}

/**
 * 密钥校验。支持两种传法：
 *   `X-Internal-Token: <token>`
 *   `Authorization: Bearer <token>`
 */
internalCustoms.use('*', async (c, next) => {
  const expected = (process.env.INTERNAL_TOOL_TOKEN || '').trim();
  if (!expected) {
    // 🔴 没配密钥 = 拒绝，而不是放行。
    logger.error('[internal-customs] INTERNAL_TOOL_TOKEN 未配置，拒绝全部请求');
    return c.json({ error: '内部接口未启用（缺少 INTERNAL_TOOL_TOKEN）' }, 503);
  }
  const header = c.req.header('x-internal-token') || '';
  const bearer = (c.req.header('authorization') || '').replace(/^Bearer\s+/i, '');
  if (header !== expected && bearer !== expected) {
    // 不提示「密钥错误」细节，避免被用来探测
    return c.json({ error: 'Unauthorized' }, 401);
  }
  await next();
});

/** 数据概况：告诉调用方「库里到底有没有数据」，避免模型瞎猜。 */
internalCustoms.get('/overview', (c) => {
  try {
    const overview = datasetOverview();
    const signals = signalCounts();
    return c.json({ ...overview, signals, _source: 'customs' });
  } catch (e) {
    logger.error({ err: e }, '[internal-customs] overview failed');
    return c.json({ error: '海关数据概况读取失败' }, 502);
  }
});

/**
 * 买家搜索（供 customs_buyer_search 工具）。
 *
 * 入参：
 *   region    区域名（欧洲/北美/东南亚…）
 *   countries 逗号分隔 ISO2（与 region 二选一，同时给则取并集）
 *   q         买家名关键词
 *   hs6       HS 前 6 位（可逗号分隔多个）
 *   min_amount_usd
 *   sort      amount | shipments | recent
 *   limit     默认 5，上限 20
 */
internalCustoms.get('/buyers', (c) => {
  try {
    const region = c.req.query('region') || '';
    const countriesRaw = c.req.query('countries') || '';
    const q = (c.req.query('q') || '').trim();
    const hs6Raw = c.req.query('hs6') || '';
    const sortRaw = c.req.query('sort') || 'amount';
    const sort: BuyerSort = sortRaw === 'shipments' || sortRaw === 'recent' ? sortRaw : 'amount';
    const limit = Math.min(20, Math.max(1, Number(c.req.query('limit') || 5) || 5));
    const minAmount = Number(c.req.query('min_amount_usd') || 0) || 0;

    const countrySet = new Set<string>(regionCountries(region));
    for (const x of countriesRaw.split(/[,，\s]+/).filter(Boolean)) {
      const iso = normalizeCountry(x);
      if (iso) countrySet.add(iso);
    }
    const countries = [...countrySet];

    // 🔴 未知区域不许静默退化成全库（见 unknownRegionError 的注释）
    const regionErr = unknownRegionError(region, countries);
    if (regionErr) {
      return c.json({ error: regionErr, code: 'unknown_region' }, 400);
    }

    // 先看库里有没有数据 —— 空库要明确告知，不能返回空数组让模型自己编
    const overview = datasetOverview();
    const totalShipments = Number((overview as { shipments?: number }).shipments ?? 0);
    if (totalShipments === 0) {
      return c.json({
        total: 0,
        buyers: [],
        data_as_of: null,
        empty_reason: '海关库为空，请先在「数据资产」页导入海关进出口数据',
        _source: 'customs',
      });
    }

    const hs6List = hs6Raw.split(/[,，\s]+/).map((x) => x.replace(/\D+/g, '').slice(0, 6)).filter(Boolean);

    // 多 HS 时逐个查再合并（HS 之间是"或"语义；一次查询只能一个 hs6）
    const pages = (hs6List.length ? hs6List : ['']).map((hs6) =>
      listBuyers({
        q: q || undefined,
        countries: countries.length ? countries : undefined,
        hs6: hs6 || undefined,
        minAmountUsd: minAmount || undefined,
        sort,
        page: 1,
        pageSize: 200,
      }),
    );

    // 合并去重（同一个买家可能命中多个 HS）
    const seen = new Set<string>();
    const merged: Array<(typeof pages)[number]['rows'][number]> = [];
    for (const p of pages) {
      for (const row of p.rows) {
        if (seen.has(row.id)) continue;
        seen.add(row.id);
        merged.push(row);
      }
    }
    // 合并后重排（各 HS 的结果各自有序，合并后要重新按同一口径排）
    merged.sort((a, b) => {
      if (sort === 'shipments') return b.total_shipments - a.total_shipments || b.total_amount_usd - a.total_amount_usd;
      if (sort === 'recent') return String(b.last_seen || '').localeCompare(String(a.last_seen || '')) || b.total_amount_usd - a.total_amount_usd;
      return b.total_amount_usd - a.total_amount_usd || b.total_shipments - a.total_shipments;
    });

    const buyers = merged.slice(0, limit).map((b) => ({
      profile_id: b.id,
      name: b.buyer_name,
      country: b.country,
      country_label: countryLabel(b.country),
      amount_usd: Math.round(b.total_amount_usd),
      shipments: b.total_shipments,
      first_seen: b.first_seen,
      last_seen: b.last_seen,
      supplier_count: b.supplier_count,
      top_hs6: b.top_hs6.slice(0, 3).map((h) => h.hs6),
      signals: b.signal_types || [],
    }));

    // 数据截止日：取最新船期，让模型能说清楚"数据到哪天为止"
    const asOf = merged.reduce<string | null>((acc, b) => {
      const d = String(b.last_seen || '').slice(0, 10);
      return d && (!acc || d > acc) ? d : acc;
    }, null);

    return c.json({
      total: merged.length,
      returned: buyers.length,
      buyers,
      data_as_of: asOf,
      filters: {
        region: region || null,
        countries,
        q: q || null,
        hs6: hs6List,
        min_amount_usd: minAmount || null,
        sort,
      },
      empty_reason: merged.length === 0
        ? `库里有 ${totalShipments} 条海关记录，但没有命中当前筛选条件（可能没有该区域/该品类的买家）`
        : null,
      _source: 'customs',
    });
  } catch (e) {
    logger.error({ err: e }, '[internal-customs] buyers failed');
    return c.json({ error: (e as Error).message || '买家查询失败' }, 502);
  }
});

/** 单个买家详情（供应商结构 + 船期分布）。 */
internalCustoms.get('/buyers/:id', (c) => {
  try {
    const detail = getBuyerDetail(c.req.param('id'));
    if (!detail) return c.json({ error: '买家不存在' }, 404);
    return c.json({ ...detail, _source: 'customs' });
  } catch (e) {
    logger.error({ err: e }, '[internal-customs] buyer detail failed');
    return c.json({ error: '买家详情读取失败' }, 502);
  }
});

export default internalCustoms;
