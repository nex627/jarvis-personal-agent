// 开发信收件人选取（**数据源：Odoo**）
//
// 🔴 2026-11-05：原来圈人读旧 SQLite 的 crm_customers / crm_contacts，
//    而 CRM 页面自 2026-10-28 起读 Odoo ⇒ 两边是两套数据。
//    后果：页面上看到的客户，圈人时圈不到；旧库里有的客户，页面上根本没有。
//    这里统一改成从 Odoo 取（crm.lead + res.partner）。
//
// 设计要点：
//   1. **阶段用 stage_id 表达，不用中文名**。阶段改名是常态（本轮刚从
//      新建/已评估/提案/赢得 改成 初步接触/…/成交签约），拿中文名当规则 key
//      一改名就全失效。对外接口同时接受 id 和名称，但内部一律用 id 过滤。
//   2. 公海/私海严格按 Odoo 语义：**公海 = `user_id` 为空**。
//   3. 只取有可用邮箱的线索（res.partner.email 优先，回落 crm.lead.email_from）。
import { odooCallKw } from '../odoo-client.js';
import {
  customerIdOf,
  extOfCustomer,
  listOdooStages,
  type OdooStageInfo,
} from '../crm-odoo.js';
import { odooToHcMap } from '../crm-user-map.js';
import { logger } from '../../logger.js';

const m2oId = (v: unknown): number | null => (Array.isArray(v) ? (v[0] as number) : null);
const str = (v: unknown): string => (v == null || v === false || v === true ? '' : String(v));

/** 一条可群发的收件人。 */
export interface MailAudienceRow {
  /** 引擎客户 id（`odo:<lead_id>`），与 CRM 页面一致 */
  customer_id: string;
  lead_id: number;
  name: string;
  email: string;
  /** Odoo 阶段（id + 展示名） */
  stage_id: number | null;
  stage_name: string;
  /** 公海 = Odoo 无负责人 */
  pool: 'public' | 'private';
  /** 负责人所在引擎账号（公海为空串） */
  owner_user_id: string;
}

export interface MailAudienceQuery {
  /** 归属范围：默认 private（只看自己的私海） */
  pool?: 'private' | 'public' | 'all';
  /**
   * 限定负责人（引擎用户 id）。
   * 不传 = 不限（调用方通常自己传当前用户）；传 '' = 同样不限。
   */
  ownerUserId?: string;
  /** 只包含这些阶段（stage_id）。空数组/不传 = 不限 */
  includeStageIds?: number[];
  /** 排除这些阶段（stage_id）。优先级高于 include */
  excludeStageIds?: number[];
  /** 行业（模糊）—— 引擎侧 crm_ext 存的自定义字段，取回后本地筛 */
  industry?: string;
  /** 国家 / 地区（模糊，对应 res.partner.street） */
  region?: string;
  /** 关键字（主题 / 公司名 / 联系人 / 邮箱） */
  q?: string;
  limit?: number;
}

/**
 * 从 Odoo 取可群发收件人。
 *
 * 邮箱取 `res.partner.email`，为空时回落 `crm.lead.email_from` ——
 * 线索常常只留一个邮箱、没建 partner，漏掉 email_from 会白丢一批人。
 */
export async function listMailAudience(opts: MailAudienceQuery = {}): Promise<MailAudienceRow[]> {
  const limit = Math.min(500, Math.max(1, Number(opts.limit ?? 200) || 200));
  const stages = await listOdooStages();

  const domain: Array<unknown> = [
    ['type', 'in', ['lead', 'opportunity']],
    ['active', '=', true],
  ];
  // 归属：私海 = 有负责人；公海 = 无负责人
  const pool = opts.pool ?? 'private';
  if (pool === 'public') domain.push(['user_id', '=', false]);
  if (pool === 'private') domain.push(['user_id', '!=', false]);

  // 负责人：传了具体账号就按 Odoo uid 过滤（需要映射表翻译）
  if (opts.ownerUserId) {
    const uid = odooUidOfHc(opts.ownerUserId);
    if (uid === null) {
      logger.warn(
        { ownerUserId: opts.ownerUserId },
        '[mail-audience] 该账号没有 Odoo 用户映射，收件人为空',
      );
      return [];
    }
    domain.push(['user_id', '=', uid]);
  }

  // 阶段：包含 / 排除（用 id，改名不影响）
  const include = (opts.includeStageIds || []).filter((n) => Number.isFinite(n));
  const exclude = (opts.excludeStageIds || []).filter((n) => Number.isFinite(n));
  if (include.length) domain.push(['stage_id', 'in', include]);
  if (exclude.length) domain.push(['stage_id', 'not in', exclude]);

  if (opts.q) {
    domain.push(
      '|', '|', '|',
      ['name', 'ilike', opts.q],
      ['partner_name', 'ilike', opts.q],
      ['contact_name', 'ilike', opts.q],
      ['email_from', 'ilike', opts.q],
    );
  }
  if (opts.region) domain.push(['partner_id.street', 'ilike', opts.region]);

  const leads = (await odooCallKw('crm.lead', 'search_read', [domain], {
    fields: [
      'id', 'name', 'partner_id', 'partner_name', 'contact_name',
      'email_from', 'stage_id', 'user_id',
    ],
    limit: 2000,
    order: 'create_date asc',
  })) as Array<Record<string, unknown>>;

  // partner 补全（一次 read，避免 N+1）
  const pids = [...new Set(leads.map((l) => m2oId(l.partner_id)).filter(Boolean))] as number[];
  const partners = pids.length
    ? ((await odooCallKw('res.partner', 'read', [pids], {
        fields: ['id', 'name', 'email', 'street', 'is_company'],
      })) as Array<Record<string, unknown>>)
    : [];
  const pmap = new Map(partners.map((p) => [Number(p.id), p]));

  const ownerMap = odooToHcMap();

  const out: MailAudienceRow[] = [];
  for (const l of leads) {
    const leadId = Number(l.id);
    const p = pmap.get(m2oId(l.partner_id) ?? 0) || null;
    // 邮箱：partner 优先，回落线索上的 email_from
    const email = (p ? str(p.email) : '') || str(l.email_from);
    if (!email || !email.includes('@')) continue;

    // 行业过滤（引擎侧 crm_ext）—— Odoo 没有这个字段，取回后本地筛
    if (opts.industry) {
      const ind = String(extOfCustomer(customerIdOf(leadId)).industry ?? '');
      if (!ind.includes(opts.industry)) continue;
    }

    const stageId = m2oId(l.stage_id);
    const info = stageId === null ? null : stages.find((s) => s.id === stageId) ?? null;
    const uid = m2oId(l.user_id);
    out.push({
      customer_id: customerIdOf(leadId),
      lead_id: leadId,
      // 标题与 CRM 页面同源：主题优先，回落公司名
      name: str(l.name) || str(l.partner_name) || (p ? str(p.name) : ''),
      email: email.trim().toLowerCase(),
      stage_id: stageId,
      stage_name: info ? labelOf(info) : '',
      pool: uid ? 'private' : 'public',
      owner_user_id: uid ? (ownerMap.get(uid) ?? '') : '',
    });
    if (out.length >= limit) break;
  }
  return out;
}

function labelOf(info: OdooStageInfo): string {
  return info.label || info.name;
}

/** 引擎用户 id → Odoo uid（找不到返回 null）。 */
export function odooUidOfHc(hcUserId: string): number | null {
  try {
    const m = odooToHcMap();
    for (const [uid, hid] of m) if (hid === hcUserId) return uid;
  } catch {
    /* 映射表未就绪，按无映射处理 */
  }
  return null;
}

/**
 * 解析一组 stage_id 或阶段名 → stage_id 列表。
 * 允许前端传中文名（历史配置），但内部统一转成 id，改名后依然对得上旧配置。
 */
export async function resolveStageIds(
  namesOrIds: Array<string | number> | undefined,
): Promise<number[]> {
  const list = (namesOrIds || []).filter(
    (x) => (typeof x === 'number' && Number.isFinite(x)) || (typeof x === 'string' && x.trim()),
  );
  if (!list.length) return [];
  const stages = await listOdooStages();
  const out: number[] = [];
  for (const x of list) {
    if (typeof x === 'number') {
      if (stages.some((s) => s.id === x)) out.push(x);
      continue;
    }
    const name = String(x).trim();
    const hit =
      stages.find((s) => s.name === name) || stages.find((s) => s.label === name);
    if (hit) out.push(hit.id);
  }
  return [...new Set(out)];
}
