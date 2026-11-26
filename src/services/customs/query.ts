// 海关数据查询与聚合：买家榜 / 买家详情 / CRM 客户匹配 / 画像重算 / 信号生成
//
// 聚合口径以 customs_shipments 为唯一事实源，customs_buyer_profiles 只是它的
// 物化视图（导入/回滚后调用 recomputeBuyerProfiles 重算），不做增量维护，
// 避免「明细与画像各说一套」。

import { randomUUID } from 'node:crypto';

import { getDb } from '../../db.js';
import {
  extractDomain,
  normalizeCompanyName,
  normalizeCountry,
} from './normalize.js';

/** 买家榜排序字段 */
export type BuyerSort = 'amount' | 'shipments' | 'recent';

export interface ListBuyersParams {
  q?: string;
  country?: string;
  /**
   * 多国查询（区域查询用，如「欧洲」→ DE/FR/IT/…）。
   *
   * 🔴 为什么要有它：`country` 是单值，查「欧洲 5 个客户」要么循环 10 次
   *   （每次 total 是单国命中，拼起来的总数没意义），要么漏掉排序。
   *   一次 `IN (...)` 查完，total 才是「全欧洲命中多少」。
   */
  countries?: string[];
  hs6?: string;
  /** 最低采购额（USD），用于「只要够大的买家」。 */
  minAmountUsd?: number;
  sort?: BuyerSort;
  page?: number;
  pageSize?: number;
}

export interface BuyerRow {
  id: string;
  buyer_name_norm: string;
  buyer_name: string;
  country: string;
  domain: string | null;
  total_shipments: number;
  total_amount_usd: number;
  first_seen: string | null;
  last_seen: string | null;
  supplier_count: number;
  top_hs6: Array<{ hs6: string; amountUsd: number; shipments: number }>;
  signal_types?: string[];
}

function parseTopHs6(raw: unknown): BuyerRow['top_hs6'] {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is Record<string, unknown> => !!item && typeof item === 'object')
      .map((item) => ({
        hs6: String(item.hs6 ?? ''),
        amountUsd: Number(item.amountUsd ?? 0),
        shipments: Number(item.shipments ?? 0),
      }));
  } catch {
    return [];
  }
}

function rowToBuyer(row: Record<string, unknown>): BuyerRow {
  return {
    id: String(row.id ?? ''),
    buyer_name_norm: String(row.buyer_name_norm ?? ''),
    buyer_name: String(row.buyer_name ?? ''),
    country: String(row.country ?? ''),
    domain: (row.domain as string | null) ?? null,
    total_shipments: Number(row.total_shipments ?? 0),
    total_amount_usd: Number(row.total_amount_usd ?? 0),
    first_seen: (row.first_seen as string | null) ?? null,
    last_seen: (row.last_seen as string | null) ?? null,
    supplier_count: Number(row.supplier_count ?? 0),
    top_hs6: parseTopHs6(row.top_hs6),
  };
}

/** 买家榜：支持关键词/国家/HS6 过滤，按金额/次数/最近船期排序 */
export function listBuyers(params: ListBuyersParams): {
  total: number;
  page: number;
  pageSize: number;
  rows: BuyerRow[];
} {
  const db = getDb();
  const page = Math.max(1, Math.floor(params.page ?? 1));
  const pageSize = Math.min(200, Math.max(1, Math.floor(params.pageSize ?? 20)));
  const where: string[] = [];
  const args: unknown[] = [];

  if (params.q?.trim()) {
    where.push('(p.buyer_name LIKE ? OR p.buyer_name_norm LIKE ?)');
    const like = `%${params.q.trim().toUpperCase()}%`;
    args.push(`%${params.q.trim()}%`, like);
  }
  if (params.country?.trim()) {
    where.push('p.country = ?');
    args.push(normalizeCountry(params.country));
  }
  if (params.countries?.length) {
    const list = [...new Set(params.countries.map((x) => normalizeCountry(x)).filter(Boolean))];
    if (list.length) {
      where.push(`p.country IN (${list.map(() => '?').join(',')})`);
      args.push(...list);
    }
  }
  if (params.minAmountUsd && params.minAmountUsd > 0) {
    where.push('p.total_amount_usd >= ?');
    args.push(params.minAmountUsd);
  }
  if (params.hs6?.trim()) {
    where.push(
      'EXISTS (SELECT 1 FROM customs_shipments s WHERE s.buyer_name_norm = p.buyer_name_norm AND s.buyer_country = p.country AND s.hs6 = ?)',
    );
    args.push(params.hs6.replace(/\D+/g, '').slice(0, 6));
  }

  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const sort = params.sort ?? 'amount';
  // 每档排序都以 `p.id ASC` 收尾：同金额 / 同单量 / 同船期时给出确定性的
  // 全序，否则 SQLite 对并列行不保证稳定次序，翻页会出现「重复或漏行」。
  const orderSql =
    sort === 'shipments'
      ? 'ORDER BY p.total_shipments DESC, p.total_amount_usd DESC, p.id ASC'
      : sort === 'recent'
        ? 'ORDER BY p.last_seen DESC NULLS LAST, p.total_amount_usd DESC, p.id ASC'
        : 'ORDER BY p.total_amount_usd DESC, p.total_shipments DESC, p.id ASC';

  const totalRow = db
    .prepare(`SELECT COUNT(*) AS n FROM customs_buyer_profiles p ${whereSql}`)
    .get(...args) as { n: number };

  const rows = db
    .prepare(
      `SELECT p.* FROM customs_buyer_profiles p
       ${whereSql}
       ${orderSql}
       LIMIT ? OFFSET ?`,
    )
    .all(...args, pageSize, (page - 1) * pageSize) as Array<Record<string, unknown>>;

  const buyers = rows.map(rowToBuyer);

  // 附带信号类型（列表只给标签，详情给证据）
  if (buyers.length > 0) {
    const placeholders = buyers.map(() => '?').join(',');
    const signals = db
      .prepare(
        `SELECT buyer_profile_id, signal_type FROM customs_buyer_signals
          WHERE buyer_profile_id IN (${placeholders})`,
      )
      .all(...buyers.map((b) => b.id)) as Array<{
      buyer_profile_id: string;
      signal_type: string;
    }>;
    const byId = new Map<string, string[]>();
    for (const signal of signals) {
      const list = byId.get(signal.buyer_profile_id) ?? [];
      list.push(signal.signal_type);
      byId.set(signal.buyer_profile_id, list);
    }
    for (const buyer of buyers) buyer.signal_types = byId.get(buyer.id) ?? [];
  }

  return { total: totalRow.n, page, pageSize, rows: buyers };
}

export interface SupplierBreakdown {
  supplierName: string;
  supplierNameNorm: string;
  shipments: number;
  amountUsd: number;
  lastShipmentDate: string | null;
  sharePct: number;
}

export interface BuyerDetail {
  profile: BuyerRow;
  shipments: Array<Record<string, unknown>>;
  suppliers: SupplierBreakdown[];
  signals: Array<Record<string, unknown>>;
  summary: {
    totalAmountUsd: number;
    totalShipments: number;
    supplierCount: number;
    firstSeen: string | null;
    lastSeen: string | null;
    avgAmountUsd: number;
  };
}

/** 买家详情：画像 + 最近 50 条明细 + 供应商结构 + 信号 */
export function getBuyerDetail(id: string): BuyerDetail | null {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM customs_buyer_profiles WHERE id = ?')
    .get(id) as Record<string, unknown> | undefined;
  if (!row) return null;
  const profile = rowToBuyer(row);

  const shipments = db
    .prepare(
      `SELECT id, record_no, direction, buyer_name, buyer_country, supplier_name,
              hs_code_raw, hs6, product_desc, quantity, quantity_unit, amount_usd,
              currency, shipment_date, port, source, source_batch_id
         FROM customs_shipments
        WHERE buyer_name_norm = ? AND buyer_country = ?
        ORDER BY shipment_date DESC
        LIMIT 50`,
    )
    .all(profile.buyer_name_norm, profile.country) as Array<Record<string, unknown>>;

  const supplierRows = db
    .prepare(
      `SELECT supplier_name, supplier_name_norm, COUNT(*) AS shipments,
              COALESCE(SUM(amount_usd), 0) AS amount, MAX(shipment_date) AS last_date
         FROM customs_shipments
        WHERE buyer_name_norm = ? AND buyer_country = ? AND supplier_name_norm <> ''
        GROUP BY supplier_name_norm
        ORDER BY amount DESC`,
    )
    .all(profile.buyer_name_norm, profile.country) as Array<{
    supplier_name: string;
    supplier_name_norm: string;
    shipments: number;
    amount: number;
    last_date: string;
  }>;
  const supplierTotal = supplierRows.reduce((sum, s) => sum + s.amount, 0);

  const signals = db
    .prepare(
      `SELECT id, signal_type, confidence, evidence, generated_at
         FROM customs_buyer_signals WHERE buyer_profile_id = ?
        ORDER BY confidence DESC, generated_at DESC`,
    )
    .all(profile.id) as Array<Record<string, unknown>>;

  const signalsParsed = signals.map((signal) => ({
    ...signal,
    evidence: safeJson(signal.evidence),
  }));

  return {
    profile,
    shipments,
    suppliers: supplierRows.map((s) => ({
      supplierName: s.supplier_name,
      supplierNameNorm: s.supplier_name_norm,
      shipments: s.shipments,
      amountUsd: Math.round(s.amount * 100) / 100,
      lastShipmentDate: s.last_date,
      sharePct:
        supplierTotal > 0 ? Math.round((s.amount / supplierTotal) * 1000) / 10 : 0,
    })),
    signals: signalsParsed,
    summary: {
      totalAmountUsd: profile.total_amount_usd,
      totalShipments: profile.total_shipments,
      supplierCount: profile.supplier_count,
      firstSeen: profile.first_seen,
      lastSeen: profile.last_seen,
      avgAmountUsd:
        profile.total_shipments > 0
          ? Math.round((profile.total_amount_usd / profile.total_shipments) * 100) / 100
          : 0,
    },
  };
}

function safeJson(raw: unknown): unknown {
  if (typeof raw !== 'string') return raw ?? null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export interface CrmCustomsMatch {
  matched: boolean;
  reason?: string;
  profile?: BuyerRow;
  matchedBy?: 'name_exact' | 'name_partial' | 'domain';
  summary?: {
    windowMonths: number;
    shipments: number;
    amountUsd: number;
    supplierCount: number;
    topHs6: BuyerRow['top_hs6'];
    lastSeen: string | null;
  };
  candidates?: Array<{ id: string; buyerName: string; country: string; amountUsd: number }>;
}

/**
 * CRM 客户 ↔ 海关买家匹配。
 *
 * 顺序：公司名归一精确匹配 → 域名匹配 → 公司名核心词包含匹配。
 * **无命中返回 `{matched:false}`**，不抛 404。
 *
 * 说明：国贸通数据不含邮箱/地址，因此 `domain` 在纯国贸通数据下为空，
 * 域名路径要等「精准决策人」技能回填。CRM 侧的域名从联系人邮箱与备注里抽。
 */
export async function matchCrmCustomer(
  crmCustomerId: string,
): Promise<CrmCustomsMatch> {
  const db = getDb();
  // 🔴 2026-11-25（docs/169）：客户主数据改从 Odoo 取（本地 crm_customers 已删除）。
  //   取不到就是 customer_not_found —— 不是"读了张空表所以没匹配上"。
  const { getCustomer } = await import('../crm-odoo.js');
  const cust = await getCustomer(crmCustomerId).catch(() => null);
  if (!cust) return { matched: false, reason: 'customer_not_found' };
  const customer = {
    id: cust.id,
    name: cust.name,
    region: cust.region || null,
    business_profile: cust.business_profile || null,
    key_requirements: cust.key_requirements || null,
  };

  const norm = normalizeCompanyName(customer.name);
  if (!norm) return { matched: false, reason: 'empty_company_name' };

  const countryHint = customer.region ? normalizeCountry(customer.region) : '';

  // 1) 精确归一匹配（有国家提示就优先同国，否则跨国取金额最大的一条）
  const exact = db
    .prepare(
      `SELECT * FROM customs_buyer_profiles
        WHERE buyer_name_norm = ?
        ORDER BY (country = ?) DESC, total_amount_usd DESC
        LIMIT 1`,
    )
    .get(norm, countryHint) as Record<string, unknown> | undefined;
  if (exact) {
    return buildMatch(rowToBuyer(exact), 'name_exact');
  }

  // 2) 域名匹配（画像 domain 与 CRM 客户备注里的域名一致）
  //
  // 🔴 2026-11-25：原来还会查 `crm_contacts.email/notes` 抽域名，该表已删（docs/163）。
  //    现在只剩客户自身的 business_profile / key_requirements —— 文本里出现过的域名
  //    本来就是唯一能用的信号（国贸通画像不带邮箱）。
  // 注（docs/171 A5）：入口已随 docs/169 改走 Odoo，入参是 `odo:<lead_id>`。
  //    实测 `odo:78` → `no_hit`（走通了 Odoo，海关库里没有这家买家）；
  //    旧 uuid → `customer_not_found`。两者语义不同，不能合并成一个 404。
  const domains = new Set<string>();
  for (const text of [customer.business_profile, customer.key_requirements]) {
    const domain = extractDomain(text);
    if (domain) domains.add(domain);
  }
  for (const domain of domains) {
    const hit = db
      .prepare(
        `SELECT * FROM customs_buyer_profiles WHERE domain = ? ORDER BY total_amount_usd DESC LIMIT 1`,
      )
      .get(domain) as Record<string, unknown> | undefined;
    if (hit) return buildMatch(rowToBuyer(hit), 'domain');
  }

  // 3) 核心词包含匹配：取归一化后最长的单词（>=4 字符）做 LIKE，最多给 5 个候选
  const core = norm
    .split(' ')
    .filter((token) => token.length >= 4)
    .sort((a, b) => b.length - a.length)[0];
  if (core) {
    const rows = db
      .prepare(
        `SELECT * FROM customs_buyer_profiles
          WHERE buyer_name_norm LIKE ?
          ORDER BY total_amount_usd DESC
          LIMIT 5`,
      )
      .all(`%${core}%`) as Array<Record<string, unknown>>;
    if (rows.length === 1) {
      return buildMatch(rowToBuyer(rows[0]), 'name_partial');
    }
    if (rows.length > 1) {
      return {
        matched: false,
        reason: 'ambiguous',
        candidates: rows.map((row) => {
          const buyer = rowToBuyer(row);
          return {
            id: buyer.id,
            buyerName: buyer.buyer_name,
            country: buyer.country,
            amountUsd: buyer.total_amount_usd,
          };
        }),
      };
    }
  }

  return { matched: false, reason: 'no_hit' };
}

function buildMatch(
  profile: BuyerRow,
  matchedBy: NonNullable<CrmCustomsMatch['matchedBy']>,
): CrmCustomsMatch {
  const db = getDb();
  // 近 12 个月：以数据集内最新船期为基准（数据是离线批次，用「今天」会全空）
  const refRow = db
    .prepare('SELECT MAX(shipment_date) AS d FROM customs_shipments')
    .get() as { d: string | null };
  const ref = refRow.d ?? new Date().toISOString().slice(0, 10);
  const windowStart = shiftMonths(ref, -12);

  const agg = db
    .prepare(
      `SELECT COUNT(*) AS shipments, COALESCE(SUM(amount_usd), 0) AS amount,
              MAX(shipment_date) AS last_seen,
              COUNT(DISTINCT CASE WHEN supplier_name_norm <> '' THEN supplier_name_norm END) AS supplier_count
         FROM customs_shipments
        WHERE buyer_name_norm = ? AND buyer_country = ? AND shipment_date >= ?`,
    )
    .get(profile.buyer_name_norm, profile.country, windowStart) as {
    shipments: number;
    amount: number;
    last_seen: string | null;
    supplier_count: number;
  };

  return {
    matched: true,
    matchedBy,
    profile,
    summary: {
      windowMonths: 12,
      shipments: agg.shipments,
      amountUsd: Math.round(agg.amount * 100) / 100,
      supplierCount: agg.supplier_count,
      topHs6: profile.top_hs6,
      lastSeen: agg.last_seen,
    },
  };
}

/** `YYYY-MM-DD` 加减月份（月末自动回退到当月最后一天） */
function shiftMonths(date: string, months: number): string {
  const [y, m, d] = date.slice(0, 10).split('-').map(Number);
  const total = y * 12 + (m - 1) + months;
  const year = Math.floor(total / 12);
  const month = (total % 12 + 12) % 12;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const day = Math.min(d, lastDay);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${year}-${p(month + 1)}-${p(day)}`;
}

/** 每个买家的 top_hs6（按金额取前 3） */
const TOP_HS_LIMIT = 3;

/**
 * 重算买家画像：以 customs_shipments 为源全量聚合 upsert。
 * 同时清理已经没有明细的画像（回滚后不会留下幽灵买家）。
 *
 * @returns 更新/插入的画像数
 */
export function recomputeBuyerProfiles(): number {
  const db = getDb();

  return db.transaction(() => {
    db.exec('DROP TABLE IF EXISTS temp.tmp_customs_buyer_agg');
    db.exec(`
      CREATE TEMP TABLE tmp_customs_buyer_agg AS
      SELECT
        buyer_name_norm AS norm,
        COALESCE(buyer_country, '') AS country,
        COUNT(*) AS shipments,
        COALESCE(SUM(amount_usd), 0) AS amount,
        MIN(shipment_date) AS first_seen,
        MAX(shipment_date) AS last_seen,
        COUNT(DISTINCT CASE WHEN supplier_name_norm <> '' THEN supplier_name_norm END) AS supplier_count,
        MAX(buyer_name) AS display_name
      FROM customs_shipments
      WHERE buyer_name_norm IS NOT NULL AND buyer_name_norm <> ''
      GROUP BY 1, 2
    `);

    const upsert = db.prepare(
      `INSERT INTO customs_buyer_profiles (
         id, buyer_name_norm, buyer_name, country, domain,
         total_shipments, total_amount_usd, first_seen, last_seen,
         supplier_count, top_hs6, created_at, updated_at
       )
       SELECT ?, norm, display_name, country, NULL,
              shipments, amount, first_seen, last_seen,
              supplier_count, '[]', datetime('now'), datetime('now')
         FROM tmp_customs_buyer_agg
        WHERE norm = ? AND country = ?
       ON CONFLICT(buyer_name_norm, country) DO UPDATE SET
         buyer_name = excluded.buyer_name,
         total_shipments = excluded.total_shipments,
         total_amount_usd = excluded.total_amount_usd,
         first_seen = excluded.first_seen,
         last_seen = excluded.last_seen,
         supplier_count = excluded.supplier_count,
         updated_at = datetime('now')`,
    );

    // 逐条 upsert（profile 数量级 = 买家数，远小于明细数；保持 id 稳定）
    const aggRows = db
      .prepare('SELECT * FROM tmp_customs_buyer_agg')
      .all() as Array<{
      norm: string;
      country: string;
      shipments: number;
      amount: number;
      first_seen: string;
      last_seen: string;
      supplier_count: number;
      display_name: string;
    }>;
    for (const row of aggRows) {
      upsert.run(randomUUID(), row.norm, row.country);
    }

    // 清理僵尸画像（明细已删除/回滚）
    db.exec(`
      DELETE FROM customs_buyer_profiles
       WHERE NOT EXISTS (
         SELECT 1 FROM tmp_customs_buyer_agg t
          WHERE t.norm = customs_buyer_profiles.buyer_name_norm
            AND t.country = customs_buyer_profiles.country
       )
    `);

    // top_hs6：按买家分组取金额前 3
    const hsRows = db
      .prepare(
        `SELECT buyer_name_norm AS norm, COALESCE(buyer_country,'') AS country,
                hs6, COUNT(*) AS shipments, COALESCE(SUM(amount_usd),0) AS amount
           FROM customs_shipments
          WHERE hs6 IS NOT NULL AND hs6 <> ''
            AND buyer_name_norm IS NOT NULL AND buyer_name_norm <> ''
          GROUP BY 1, 2, 3`,
      )
      .all() as Array<{
      norm: string;
      country: string;
      hs6: string;
      shipments: number;
      amount: number;
    }>;

    const grouped = new Map<
      string,
      Array<{ hs6: string; amountUsd: number; shipments: number }>
    >();
    for (const row of hsRows) {
      const key = `${row.norm}\u0000${row.country}`;
      const list = grouped.get(key) ?? [];
      list.push({
        hs6: row.hs6,
        amountUsd: Math.round(row.amount * 100) / 100,
        shipments: row.shipments,
      });
      grouped.set(key, list);
    }

    const updateTop = db.prepare(
      `UPDATE customs_buyer_profiles SET top_hs6 = ?
        WHERE buyer_name_norm = ? AND country = ?`,
    );
    for (const [key, list] of grouped) {
      const [norm, country] = key.split('\u0000');
      const top = list
        .sort((a, b) => b.amountUsd - a.amountUsd)
        .slice(0, TOP_HS_LIMIT);
      updateTop.run(JSON.stringify(top), norm, country);
    }

    db.exec('DROP TABLE IF EXISTS temp.tmp_customs_buyer_agg');
    return aggRows.length;
  })();
}

/** 数据集参考日期：最新船期（无数据时回退今天） */
function datasetRefDate(): string {
  const row = getDb()
    .prepare('SELECT MAX(shipment_date) AS d FROM customs_shipments')
    .get() as { d: string | null };
  return row.d ?? new Date().toISOString().slice(0, 10);
}

export interface SignalSummary {
  new_buyer: number;
  supplier_switch: number;
  surge: number;
  total: number;
}

/**
 * 生成买家信号（全量重算，幂等）：
 * - new_buyer：数据集参考日前 90 天内首次出现
 * - supplier_switch：供应商 ≥2 且最近一次供应商 ≠ 历史上单量最多的主供应商
 * - surge：近 3 个月月均金额 > 之前 6 个月月均 × 2
 */
export function generateSignals(): SignalSummary {
  const db = getDb();
  const ref = datasetRefDate();
  const ref90 = addDays(ref, -90);

  return db.transaction(() => {
    db.exec('DELETE FROM customs_buyer_signals');

    const insert = db.prepare(
      `INSERT INTO customs_buyer_signals
         (id, buyer_profile_id, signal_type, confidence, evidence, generated_at)
       VALUES (?, ?, ?, ?, ?, datetime('now'))`,
    );
    const counts: SignalSummary = {
      new_buyer: 0,
      supplier_switch: 0,
      surge: 0,
      total: 0,
    };

    const profiles = db
      .prepare('SELECT id, buyer_name_norm, buyer_name, country, first_seen, last_seen FROM customs_buyer_profiles')
      .all() as Array<{
      id: string;
      buyer_name_norm: string;
      buyer_name: string;
      country: string;
      first_seen: string;
      last_seen: string;
    }>;

    // ── 1. 新买家 ──
    for (const profile of profiles) {
      if (!profile.first_seen) continue;
      if (profile.first_seen < ref90) continue;
      const days = daysBetween(profile.first_seen, ref);
      const confidence = days <= 30 ? 0.9 : 0.7;
      insert.run(
        randomUUID(),
        profile.id,
        'new_buyer',
        confidence,
        JSON.stringify({ firstSeen: profile.first_seen, daysAgo: days, refDate: ref }),
      );
      counts.new_buyer += 1;
    }

    // ── 2. 换供应商 ──
    const supplierStats = db
      .prepare(
        `SELECT buyer_name_norm AS norm, COALESCE(buyer_country,'') AS country,
                supplier_name_norm AS supplier, COUNT(*) AS shipments,
                COALESCE(SUM(amount_usd),0) AS amount, MAX(shipment_date) AS last_date
           FROM customs_shipments
          WHERE supplier_name_norm <> ''
          GROUP BY 1, 2, 3`,
      )
      .all() as Array<{
      norm: string;
      country: string;
      supplier: string;
      shipments: number;
      amount: number;
      last_date: string;
    }>;

    const byBuyer = new Map<string, typeof supplierStats>();
    for (const row of supplierStats) {
      const key = `${row.norm}\u0000${row.country}`;
      const list = byBuyer.get(key) ?? [];
      list.push(row);
      byBuyer.set(key, list);
    }

    for (const profile of profiles) {
      const key = `${profile.buyer_name_norm}\u0000${profile.country}`;
      const list = byBuyer.get(key);
      if (!list || list.length < 2) continue;
      // 主供应商 = 单量最多（并列时按金额）
      const primary = [...list].sort(
        (a, b) => b.shipments - a.shipments || b.amount - a.amount,
      )[0];
      // 最近供应商 = 最后船期最晚
      const latest = [...list].sort((a, b) =>
        (b.last_date ?? '').localeCompare(a.last_date ?? ''),
      )[0];
      if (!primary || !latest || primary.supplier === latest.supplier) continue;
      insert.run(
        randomUUID(),
        profile.id,
        'supplier_switch',
        0.65,
        JSON.stringify({
          primarySupplier: primary.supplier,
          primaryShipments: primary.shipments,
          latestSupplier: latest.supplier,
          latestSupplierLastDate: latest.last_date,
          supplierCount: list.length,
        }),
      );
      counts.supplier_switch += 1;
    }

    // ── 3. 采购激增 ──
    const monthly = db
      .prepare(
        `SELECT buyer_name_norm AS norm, COALESCE(buyer_country,'') AS country,
                substr(shipment_date, 1, 7) AS month,
                COALESCE(SUM(amount_usd), 0) AS amount
           FROM customs_shipments
          WHERE shipment_date IS NOT NULL AND shipment_date <> ''
          GROUP BY 1, 2, 3`,
      )
      .all() as Array<{ norm: string; country: string; month: string; amount: number }>;

    const monthlyByBuyer = new Map<string, Map<string, number>>();
    for (const row of monthly) {
      const key = `${row.norm}\u0000${row.country}`;
      const map = monthlyByBuyer.get(key) ?? new Map<string, number>();
      map.set(row.month, (map.get(row.month) ?? 0) + row.amount);
      monthlyByBuyer.set(key, map);
    }

    for (const profile of profiles) {
      const key = `${profile.buyer_name_norm}\u0000${profile.country}`;
      const map = monthlyByBuyer.get(key);
      if (!map) continue;

      const recent = [0, 1, 2].map((offset) => map.get(shiftMonthKey(ref, -offset)) ?? 0);
      const baseline = [-3, -4, -5, -6, -7, -8].map(
        (offset) => map.get(shiftMonthKey(ref, offset)) ?? 0,
      );
      if (baseline.every((v) => v === 0)) continue;

      const recentAvg = recent.reduce((a, b) => a + b, 0) / recent.length;
      const baseAvg = baseline.reduce((a, b) => a + b, 0) / baseline.length;
      if (baseAvg <= 0 || recentAvg <= baseAvg * 2) continue;

      const ratio = recentAvg / baseAvg;
      insert.run(
        randomUUID(),
        profile.id,
        'surge',
        Math.min(0.95, Math.round((0.5 + ratio / 20) * 100) / 100),
        JSON.stringify({
          recent3mAvgUsd: Math.round(recentAvg * 100) / 100,
          baseline6mAvgUsd: Math.round(baseAvg * 100) / 100,
          ratio: Math.round(ratio * 100) / 100,
          months: [...recent, ...baseline],
        }),
      );
      counts.surge += 1;
    }

    counts.total = counts.new_buyer + counts.supplier_switch + counts.surge;
    return counts;
  })();
}

/** `YYYY-MM-DD` 加减天数 */
function addDays(date: string, days: number): string {
  const base = Date.parse(`${date.slice(0, 10)}T00:00:00Z`);
  return new Date(base + days * 86_400_000).toISOString().slice(0, 10);
}

function daysBetween(from: string, to: string): number {
  const a = Date.parse(`${from.slice(0, 10)}T00:00:00Z`);
  const b = Date.parse(`${to.slice(0, 10)}T00:00:00Z`);
  return Math.max(0, Math.round((b - a) / 86_400_000));
}

/** 以 `YYYY-MM-DD` 为基准取偏移月份的 `YYYY-MM` */
function shiftMonthKey(date: string, months: number): string {
  return shiftMonths(date, months).slice(0, 7);
}

/** 列表页信号标签文案由前端决定，这里只提供计数快照（供路由返回） */
export function signalCounts(): SignalSummary {
  const rows = getDb()
    .prepare('SELECT signal_type, COUNT(*) AS n FROM customs_buyer_signals GROUP BY 1')
    .all() as Array<{ signal_type: string; n: number }>;
  const counts: SignalSummary = { new_buyer: 0, supplier_switch: 0, surge: 0, total: 0 };
  for (const row of rows) {
    if (row.signal_type === 'new_buyer') counts.new_buyer = row.n;
    else if (row.signal_type === 'supplier_switch') counts.supplier_switch = row.n;
    else if (row.signal_type === 'surge') counts.surge = row.n;
    counts.total += row.n;
  }
  return counts;
}

/** 数据集概况（供前端顶部展示覆盖范围） */
export function datasetOverview(): {
  shipments: number;
  buyers: number;
  suppliers: number;
  countries: number;
  amountUsd: number;
  firstDate: string | null;
  lastDate: string | null;
  batches: number;
} {
  const db = getDb();
  const agg = db
    .prepare(
      `SELECT COUNT(*) AS shipments,
              COUNT(DISTINCT buyer_name_norm || '|' || COALESCE(buyer_country,'')) AS buyers,
              COUNT(DISTINCT CASE WHEN supplier_name_norm <> '' THEN supplier_name_norm END) AS suppliers,
              COUNT(DISTINCT buyer_country) AS countries,
              COALESCE(SUM(amount_usd), 0) AS amount,
              MIN(shipment_date) AS first_date,
              MAX(shipment_date) AS last_date
         FROM customs_shipments`,
    )
    .get() as {
    shipments: number;
    buyers: number;
    suppliers: number;
    countries: number;
    amount: number;
    first_date: string | null;
    last_date: string | null;
  };
  const batches = db
    .prepare(
      "SELECT COUNT(*) AS n FROM customs_import_batches WHERE status = 'committed'",
    )
    .get() as { n: number };

  return {
    shipments: agg.shipments,
    buyers: agg.buyers,
    suppliers: agg.suppliers,
    countries: agg.countries,
    amountUsd: Math.round(agg.amount * 100) / 100,
    firstDate: agg.first_date,
    lastDate: agg.last_date,
    batches: batches.n,
  };
}
