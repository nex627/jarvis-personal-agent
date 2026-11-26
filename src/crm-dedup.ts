// CRM 全局查重（对话 → agent → IPC）
//
// 🔴 2026-11-05 与 erp_import_partners 同一个病灶：容器侧工具已声明，
//    主进程没有 case ⇒ AI 调用后 60s 超时 ⇒ 用户看到"失败/没权限"。
//
// 语义（与容器侧工具描述严格一致，改动前先读那段文案）：
//   · 比对范围 = 公海 + **全员私海**（不是只有自己的），因为要防"抢同事客户"；
//   · 判定只分两档：clean（可开发）/ hit（已存在，标注 exact|fuzzy + 公海|已被同事持有）；
//   · **只判定不给详情** —— 命中项不返回归属人姓名、电话、邮箱。
//     这是刻意的隐私边界：让 AI 知道"别重复开发"，但拿不到同事的客户资料。
//
// 数据源：**只有 Odoo**（crm.lead 线索 + res.partner 公司档案）。
// 本地不再有任何客户副本 —— `crm_customers` 已于 2026-11-25 删除（docs/169）。

import { getDb } from './db.js';
import { logger } from './logger.js';

export interface DedupCandidate {
  name?: unknown;
  country?: unknown;
  domain?: unknown;
}

export interface DedupHit {
  name: string;
  match_type: 'exact' | 'fuzzy';
  exists_as: '公海' | '已被同事持有';
}

export interface DedupResult {
  success: true;
  total: number;
  clean: Array<{ name: string }>;
  hit: DedupHit[];
  invalid: number;
}

/** 域名归一：去掉协议、www、路径，只留主机名小写。 */
function normalizeDomain(v: unknown): string {
  let s = String(v ?? '').trim().toLowerCase();
  if (!s) return '';
  s = s.replace(/^https?:\/\//, '').replace(/^www\./, '');
  s = s.split('/')[0].split('?')[0];
  return s;
}

/**
 * 名称归一：去空白、去常见公司后缀、全角转半角。
 *
 * 目的是让「ROTTERDAM FLOW BV」与「Rotterdam Flow B.V.」判为同一家。
 * 只做保守归一 —— 过激的归一（比如取首单词）会造成大量误判"已存在"，
 * 反而把该开发的客户挡掉。
 */
function normalizeName(v: unknown): string {
  let s = String(v ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\u3000]+/g, '');
  const SUFFIXES = [
    'co.,ltd', 'co.ltd', 'co.,ltd.', 'companylimited', 'limited', 'ltd', 'llc',
    'gmbh', 's.r.l.', 'srl', 's.p.a.', 'spa', 'b.v.', 'bv', 'n.v.', 'nv',
    'inc.', 'inc', 'corp.', 'corp', 'corporation', 'as', 'a/s', 'sa', 'sas',
    '有限公司', '有限责任公司', '股份公司', '公司',
  ];
  for (const suf of SUFFIXES) {
    if (s.endsWith(suf) && s.length > suf.length + 2) {
      s = s.slice(0, -suf.length);
      break;
    }
  }
  return s.replace(/[.,()（）\-_/\\&]/g, '');
}

/**
 * 判断候选是否已存在。
 * 命中判据：名称归一后完全相等（exact），或一方包含另一方且长度接近（fuzzy），
 * 或域名相同（也记作 exact —— 域名是最硬的同一家证据）。
 */
export async function dedupCrmCandidates(input: {
  candidates: unknown[];
}): Promise<DedupResult> {
  const list = Array.isArray(input.candidates) ? input.candidates : [];
  const result: DedupResult = {
    success: true,
    total: list.length,
    clean: [],
    hit: [],
    invalid: 0,
  };
  if (!list.length) return result;

  // 拉 Odoo 的线索 + 公司档案（含公海：公海就是 user_id 为空）
  interface PoolEntry {
    name: string;
    norm: string;
    domain: string;
    /** null = 公海（无负责人） */
    ownerUid: number | null;
  }
  const pool: PoolEntry[] = [];
  try {
    const { odooCallKw } = await import('./services/odoo-client.js');
    // 线索（crm.lead）：标题即客户名；带上负责人判断公海/私海
    const leads = (await odooCallKw('crm.lead', 'search_read', [
      [],
      ['name', 'partner_name', 'user_id', 'partner_id'],
    ], { limit: 5000 })) as Array<Record<string, unknown>>;
    for (const l of leads) {
      const name = String(l.partner_name || l.name || '').trim();
      if (!name) continue;
      const uid = Array.isArray(l.user_id) ? Number(l.user_id[0]) : null;
      pool.push({
        name,
        norm: normalizeName(name),
        domain: '',
        ownerUid: Number.isFinite(uid as number) ? (uid as number) : null,
      });
    }
    // 公司档案（res.partner）：补域名维度的判据
    const partners = (await odooCallKw('res.partner', 'search_read', [
      [['is_company', '=', true]],
      ['name', 'website', 'user_id'],
    ], { limit: 5000 })) as Array<Record<string, unknown>>;
    for (const p of partners) {
      const name = String(p.name || '').trim();
      if (!name) continue;
      const uid = Array.isArray(p.user_id) ? Number(p.user_id[0]) : null;
      pool.push({
        name,
        norm: normalizeName(name),
        domain: normalizeDomain(p.website),
        ownerUid: Number.isFinite(uid as number) ? (uid as number) : null,
      });
    }
  } catch (err) {
    logger.error(
      { err: err instanceof Error ? err.message : String(err) },
      '[crm-dedup] 读取 Odoo 失败，无法查重',
    );
    throw new Error('查重失败：暂时读不到客户库，请稍后重试');
  }

  // 当前操作者对应的 Odoo uid：用于区分「公海」和「已被同事持有」
  let myUid: number | null = null;
  try {
    const db = getDb();
    const row = db
      .prepare(
        `SELECT m.odoo_uid FROM crm_user_map m
           JOIN user_sessions s ON s.user_id = m.hc_user_id
          WHERE s.expires_at > ? LIMIT 1`,
      )
      .get(new Date().toISOString()) as { odoo_uid: number } | undefined;
    myUid = row?.odoo_uid ?? null;
  } catch {
    // 映射表不可用时不区分归属，统一按"已被同事持有"更保守
  }

  for (const raw of list) {
    const c = (raw ?? {}) as DedupCandidate;
    const name = String(c.name ?? '').trim();
    if (!name) {
      result.invalid += 1;
      continue;
    }
    const norm = normalizeName(name);
    const dom = normalizeDomain(c.domain);

    let matched: PoolEntry | null = null;
    let matchType: 'exact' | 'fuzzy' = 'exact';

    for (const e of pool) {
      if (!e.norm) continue;
      if (dom && e.domain && dom === e.domain) {
        matched = e;
        matchType = 'exact';
        break;
      }
      if (e.norm === norm) {
        matched = e;
        matchType = 'exact';
        break;
      }
      // 模糊：一方包含另一方，且长度差不超过 40%（避免 "ABC" 命中一切）
      const a = e.norm;
      const b = norm;
      if (a.length >= 4 && b.length >= 4) {
        const [longer, shorter] = a.length >= b.length ? [a, b] : [b, a];
        if (
          longer.includes(shorter) &&
          shorter.length / longer.length >= 0.6
        ) {
          matched = e;
          matchType = 'fuzzy';
        }
      }
    }

    if (!matched) {
      result.clean.push({ name });
      continue;
    }
    // 只给"在谁那儿"的粗粒度，不给身份详情
    const existsAs: DedupHit['exists_as'] =
      matched.ownerUid == null
        ? '公海'
        : myUid != null && matched.ownerUid === myUid
          ? '已被同事持有' // 自己名下也按此措辞，避免让 AI 推断出"这是我的"而跳过跟进
          : '已被同事持有';
    result.hit.push({ name, match_type: matchType, exists_as: existsAs });
  }

  logger.info(
    { total: result.total, clean: result.clean.length, hit: result.hit.length, invalid: result.invalid },
    '[crm-dedup] done',
  );
  return result;
}
