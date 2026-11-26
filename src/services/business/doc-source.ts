// 询盘 / 报价的数据源 —— **Odoo `sale.order` 草稿是唯一真源**。
//
// 背景（2026-11-06，docs/43 + docs/44）：
//   询盘页原先只读本地 `trade_inquiries`，而单据本体已经写进 Odoo 草稿
//   `sale.order`。结果是「Odoo 里有单、页面没有」——业务上传的询价单看不见，
//   AI 为了补偿又去造 0 元空单。列表必须直读 Odoo，本地表降级为扩展。
//
// 分层：
//   ① 单据本体（客户 / 明细 / 金额 / 币种 / 状态 draft·sent·cancel）→ Odoo
//   ② 外贸业务状态机（新建/跟进中/已报价…）、来源、公海标记、作废留痕
//      → 本地 `trade_inquiries` / `trade_quotations`，靠 `erp_id='odoo:<id>'` 挂接
//   ③ 两边都没有的旧单（`erp_id` 为空）→ 以 `_orphan: true` 一并列出，不许凭空消失
//
// 归属判定（哪张单出现在哪个页签）：
//   询盘 = 有本地询盘扩展行的单 ∪ 既没扩展行、Odoo 也还没 sent 的草稿
//   报价 = 有本地报价扩展行的单 ∪ 既没询盘扩展行、Odoo 已是 sent 的单
//   同一张草稿单可以同时出现在两个页签 —— 这正是 docs/43 的结论：
//   「询盘 / 报价不是两个对象，是同一张草稿单的两种展示状态」。

import { getDb } from '../../db.js';
import { logger } from '../../logger.js';
import type { AuthUser } from '../../types.js';
import { hcUserIdOf } from '../crm-user-map.js';
import { m2oId, m2oName } from '../erp-odoo.js';
import { odooCallKw } from '../odoo-client.js';
// 【2026-11-07】业务岗按负责人隔离，职能岗（采购/单证/车间/财务）看全部
import { hasGlobalDataAccess } from '../../orgs/data-scope.js';
import { hcUserNames } from './shared.js';

/** 前端认的行结构：字段名与旧 `trade_inquiries` / `trade_quotations` 对齐。 */
export interface DocCenterRow {
  id: string;
  odoo_id: number | null;
  inquiry_no?: string;
  quotation_no?: string;
  customer_id: string;
  customer_name: string;
  country: string;
  title: string;
  expected_qty: string;
  currency: string;
  total_amount: number;
  items: string;
  remark: string;
  source: string;
  channel: string;
  status: string;
  owner_user_id: string;
  /** 负责人显示名（后端一次查 users 表填好，避免前端只显示「同事」） */
  owner_name?: string;
  created_at: string;
  updated_at: string;
  erp_id: string;
  version: number;
  current_version?: number;
  valid_until?: string | null;
  voided_at?: string | null;
  void_reason?: string | null;
  _source: 'odoo' | 'trade';
  /** true = 只在引擎侧存在、Odoo 无对应单的历史单 */
  _orphan?: boolean;
}

interface OdooDoc {
  id: number;
  name: string;
  state: string;
  partner_id: number | null;
  partner_name: string;
  owner_uid: number | null;
  currency: string;
  amount_total: number;
  note: string;
  date_order: string;
  validity_date: string;
  lines: Array<{ name: string; qty: number; price: number }>;
}

const DOC_STATES = ['draft', 'sent', 'cancel'];

/**
 * 读 Odoo 侧全部「非订单」单据（草稿 / 已发送 / 已取消）。
 *
 * 🔴 state 必须下沉到 domain：Odoo 里 `sale` 以上才是正式订单，归订单中心；
 *    询盘/报价只看 draft·sent·cancel。全量拉回来再过滤会把几百张已确认单
 *    也拖进内存（响应变慢、还会被 limit 截断）。
 */
async function listOdooDocs(limit: number): Promise<OdooDoc[]> {
  const baseFields = [
    'id',
    'name',
    'partner_id',
    'user_id',
    'state',
    'currency_id',
    'amount_total',
    'note',
    'date_order',
    'order_line',
  ];
  let rows: Array<Record<string, unknown>>;
  let withValidity = true;
  try {
    rows = (await odooCallKw('sale.order', 'search_read', [[['state', 'in', DOC_STATES]]], {
      fields: [...baseFields, 'validity_date'],
      order: 'id desc',
      limit,
    })) as Array<Record<string, unknown>>;
  } catch (err) {
    // 版本差异兜底：个别库没有 validity_date（自定义模块覆盖过 sale.order）
    withValidity = false;
    logger.warn(
      { err: (err as Error).message?.slice(0, 120) },
      '[doc-source] sale.order.validity_date 不可读，降级不带有效期',
    );
    rows = (await odooCallKw('sale.order', 'search_read', [[['state', 'in', DOC_STATES]]], {
      fields: baseFields,
      order: 'id desc',
      limit,
    })) as Array<Record<string, unknown>>;
  }
  void withValidity;

  const lineIds = rows.flatMap((r) => (r.order_line as number[] | false) || []);
  const lineRows = lineIds.length
    ? ((await odooCallKw('sale.order.line', 'read', [lineIds], {
        fields: ['id', 'name', 'product_uom_qty', 'price_unit', 'order_id'],
      })) as Array<Record<string, unknown>>)
    : [];
  const linesOf = new Map<number, OdooDoc['lines']>();
  for (const l of lineRows) {
    const oid = m2oId(l.order_id);
    if (!oid) continue;
    const arr = linesOf.get(oid) ?? [];
    arr.push({
      name: String(l.name || '').split('\n')[0],
      qty: Number(l.product_uom_qty || 0),
      price: Number(l.price_unit || 0),
    });
    linesOf.set(oid, arr);
  }

  return rows.map((r) => ({
    id: Number(r.id),
    name: String(r.name || ''),
    state: String(r.state || 'draft'),
    partner_id: m2oId(r.partner_id),
    partner_name: m2oName(r.partner_id),
    owner_uid: m2oId(r.user_id),
    currency: m2oName(r.currency_id) || 'USD',
    amount_total: Number(r.amount_total || 0),
    note: String(r.note || ''),
    date_order: String(r.date_order || '').slice(0, 10),
    validity_date: String(r.validity_date || '').slice(0, 10),
    lines: linesOf.get(Number(r.id)) ?? [],
  }));
}

/** partner_id → crm.lead id（客户中心用的是 `odo:<lead_id>`）。 */
async function leadIdByPartner(): Promise<Map<number, number>> {
  const map = new Map<number, number>();
  try {
    const rows = (await odooCallKw('crm.lead', 'search_read', [[['partner_id', '!=', false]]], {
      fields: ['id', 'partner_id'],
      limit: 2000,
    })) as Array<{ id: number; partner_id: [number, string] | false }>;
    for (const r of rows) {
      const pid = Array.isArray(r.partner_id) ? r.partner_id[0] : null;
      if (pid) map.set(pid, r.id);
    }
  } catch (err) {
    logger.debug(
      { err: (err as Error).message?.slice(0, 80) },
      '[doc-source] 读 crm.lead 反查表失败',
    );
  }
  return map;
}

/** 本地扩展行：`odoo:<id>` → 行；以及没有 erp_id 的历史孤儿单。 */
function localExt(table: 'trade_inquiries' | 'trade_quotations'): {
  byOdoo: Map<number, Record<string, unknown>>;
  orphans: Array<Record<string, unknown>>;
} {
  const byOdoo = new Map<number, Record<string, unknown>>();
  const orphans: Array<Record<string, unknown>> = [];
  try {
    const rows = getDb()
      .prepare(
        // 🔴 2026-11-25（docs/169）：原来 LEFT JOIN 本地 crm_customers 取客户名。
        //   客户表已删除；调用方（:327）本来就有「本地没有就用 Odoo 的 base.customer_name」
        //   兜底，所以这里不再取名字，孤儿行名字为空（真值，不编造）。
        `SELECT t.*
           FROM ${table} t
          WHERE t.deleted_at IS NULL
          ORDER BY t.created_at DESC`,
      )
      .all() as Array<Record<string, unknown>>;
    for (const r of rows) {
      const erp = String(r.erp_id ?? '');
      const hit = /^odoo:(\d+)$/.exec(erp);
      if (hit) {
        const n = Number(hit[1]);
        if (Number.isFinite(n)) {
          byOdoo.set(n, r);
          continue;
        }
      }
      orphans.push(r);
    }
  } catch (err) {
    logger.debug({ err: (err as Error).message?.slice(0, 80) }, `[doc-source] 读 ${table} 失败`);
  }
  return { byOdoo, orphans };
}

/**
 * 已经是「订单」的 Odoo 单 id 集合（`trade_sales_orders.erp_order_id='odoo:<id>'`）。
 *
 * 🔴 2026-11-07：订单中心「只看作废」里 S00091/S00092 是订单，但由于 Odoo 侧
 *    是 cancel、本地又没有询盘扩展行，它们被询盘页的兜底分支（`!localInq &&
 *    state==='cancel'` → 归询盘）又捞了一遍 —— 同一张作废单在「询盘管理」和
 *    「订单与交付」两处各出现一次，作废单数被重复计算。
 *    口径修正：**有订单桥接行的单只属于订单页**，询盘页不再兜底捞它。
 */
function orderBridgeIds(): Set<number> {
  const set = new Set<number>();
  try {
    const rows = getDb()
      .prepare(
        `SELECT erp_order_id FROM trade_sales_orders
          WHERE deleted_at IS NULL AND erp_order_id LIKE 'odoo:%'`,
      )
      .all() as Array<{ erp_order_id: string | null }>;
    for (const r of rows) {
      const n = Number(String(r.erp_order_id ?? '').slice(5));
      if (Number.isFinite(n) && n > 0) set.add(n);
    }
  } catch (err) {
    logger.debug(
      { err: (err as Error).message?.slice(0, 80) },
      '[doc-source] 读订单桥接表失败',
    );
  }
  return set;
}

function itemsJsonOf(doc: OdooDoc): string {
  return JSON.stringify(
    doc.lines
      .filter((l) => l.name)
      .map((l) => ({ name: l.name, qty: String(l.qty), price: l.price })),
  );
}

function totalQtyOf(doc: OdooDoc): string {
  const sum = doc.lines.reduce((s, l) => s + Number(l.qty || 0), 0);
  return sum > 0 ? String(sum) : '';
}

/** 状态：Odoo 已作废 → 一律「已作废」；否则本地状态机优先，其次按 Odoo state 推断。 */
function statusOf(
  doc: OdooDoc,
  local: Record<string, unknown> | undefined,
  kind: 'inquiry' | 'quotation',
): string {
  if (doc.state === 'cancel') return '已作废';
  const localStatus = String(local?.status ?? '').trim();
  if (localStatus === '已作废' && local?.voided_at) return '已作废';
  if (kind === 'quotation') {
    if (doc.state === 'sent' && ['草稿', '待审批', '已批准'].includes(localStatus)) return '已发送';
    if (localStatus) return localStatus;
    return doc.state === 'sent' ? '已发送' : '草稿';
  }
  // 询盘：Odoo 已 sent 说明报价已经发出去了，本地状态不能还停在「新建/跟进中」
  if (doc.state === 'sent' && ['', '新建', '已分配', '跟进中'].includes(localStatus)) return '已报价';
  if (localStatus) return localStatus;
  return doc.state === 'sent' ? '已报价' : '新建';
}

function odooRow(
  doc: OdooDoc,
  leadMap: Map<number, number>,
  kind: 'inquiry' | 'quotation',
): DocCenterRow {
  const leadId = doc.partner_id ? leadMap.get(doc.partner_id) : undefined;
  return {
    id: `so:${doc.id}`,
    odoo_id: doc.id,
    // 🔴 单号必须给：纯 Odoo 行（没有本地扩展）如果 inquiry_no 为空，
    //    列表「单号」列就是空白，业务无法核对 —— 这正是「询价单看不见」的观感来源。
    ...(kind === 'inquiry' ? { inquiry_no: doc.name } : { quotation_no: doc.name }),
    customer_id: leadId ? `odo:${leadId}` : '',
    customer_name: doc.partner_name,
    country: '',
    title: doc.lines[0]?.name ?? doc.name,
    expected_qty: totalQtyOf(doc),
    currency: doc.currency,
    total_amount: doc.amount_total,
    items: itemsJsonOf(doc),
    remark: doc.note,
    source: '',
    channel: '',
    status: doc.state === 'cancel' ? '已作废' : '新建',
    owner_user_id: doc.owner_uid ? hcUserIdOf(doc.owner_uid) : '',
    created_at: doc.date_order,
    updated_at: doc.date_order,
    erp_id: `odoo:${doc.id}`,
    version: 1,
    valid_until: doc.validity_date || null,
    _source: 'odoo',
  };
}

/** 把 Odoo 单据 + 本地扩展合并成一行。金额/明细/客户一律取 Odoo。 */
function mergeRow(
  doc: OdooDoc,
  local: Record<string, unknown>,
  leadMap: Map<number, number>,
  kind: 'inquiry' | 'quotation',
): DocCenterRow {
  const base = odooRow(doc, leadMap, kind);
  const localCustomer = String(local.customer_id ?? '');
  return {
    ...base,
    // 主键沿用本地 uuid：转报价 / 作废 / 事件时间线都挂在这个 id 上
    id: String(local.id),
    customer_id: localCustomer || base.customer_id,
    customer_name: String(local._customer_name ?? '') || base.customer_name,
    title: String(local.title ?? '') || base.title,
    expected_qty: String(local.expected_qty ?? '') || base.expected_qty,
    currency: base.currency || String(local.currency ?? 'USD'),
    total_amount: base.total_amount,
    items: base.items === '[]' ? String(local.items ?? '[]') : base.items,
    remark: String(local.remark ?? '') || base.remark,
    source: String(local.source ?? ''),
    channel: String(local.channel ?? ''),
    status: statusOf(doc, local, kind),
    owner_user_id: String(local.owner_user_id ?? '') || base.owner_user_id,
    created_at: String(local.created_at ?? '') || base.created_at,
    updated_at: String(local.updated_at ?? '') || base.updated_at,
    erp_id: `odoo:${doc.id}`,
    version: Number(local.version ?? 1),
    voided_at: local.voided_at ? String(local.voided_at) : null,
    void_reason: local.void_reason ? String(local.void_reason) : null,
    ...(kind === 'inquiry'
      ? { inquiry_no: String(local.inquiry_no ?? '') || doc.name }
      : {
          quotation_no: String(local.quotation_no ?? '') || doc.name,
          current_version: Number(local.current_version ?? 1),
          valid_until: String(local.valid_until ?? '') || base.valid_until || null,
        }),
    _source: 'odoo' as const,
  };
}

/** 本地孤儿行（Odoo 无对应单）：照样列出，标 `_orphan`。 */
function orphanRow(
  r: Record<string, unknown>,
  kind: 'inquiry' | 'quotation',
): DocCenterRow {
  return {
    id: String(r.id),
    odoo_id: null,
    customer_id: String(r.customer_id ?? ''),
    customer_name: String(r._customer_name ?? ''),
    country: '',
    title: String(r.title ?? ''),
    expected_qty: String(r.expected_qty ?? ''),
    currency: String(r.currency ?? 'USD'),
    total_amount: Number(r.total_amount ?? 0),
    items: String(r.items ?? '[]'),
    remark: String(r.remark ?? ''),
    source: String(r.source ?? ''),
    channel: String(r.channel ?? ''),
    status: String(r.status ?? (kind === 'inquiry' ? '新建' : '草稿')),
    owner_user_id: String(r.owner_user_id ?? ''),
    created_at: String(r.created_at ?? ''),
    updated_at: String(r.updated_at ?? ''),
    erp_id: '',
    version: Number(r.version ?? 1),
    voided_at: r.voided_at ? String(r.voided_at) : null,
    void_reason: r.void_reason ? String(r.void_reason) : null,
    ...(kind === 'inquiry'
      ? { inquiry_no: String(r.inquiry_no ?? '') }
      : {
          quotation_no: String(r.quotation_no ?? ''),
          current_version: Number(r.current_version ?? 1),
          valid_until: r.valid_until ? String(r.valid_until) : null,
        }),
    _source: 'trade' as const,
    _orphan: true,
  };
}

/** 可见性：全局数据权限（admin / 职能岗）全见；业务岗看自己负责的 + 无主 + 公海。 */
function visible(
  row: DocCenterRow,
  user: AuthUser,
  local: Record<string, unknown> | undefined,
): boolean {
  if (hasGlobalDataAccess(user)) return true;
  // 🔴 负责人以**扩展行为准**：Odoo 单据的 user_id 是 API 账号（引擎建单时必然
  //    落成「HC 工具账号」），照它判权限会把业务自己建的单过滤掉 —— 表现就是
  //    「询盘页看得见、报价页看不见」。本地扩展行记的才是真人。
  const owner = String(local?.owner_user_id ?? '') || row.owner_user_id;
  if (!owner || owner === user.id) return true;
  if (String(local?.tags ?? '').includes('公海')) return true;
  return false;
}

/**
 * 询盘列表。Odoo 不可用时抛错，由路由决定降级（页面不白屏但要标 `_degraded`）。
 */
export async function listInquiryRows(user: AuthUser): Promise<DocCenterRow[]> {
  const [docs, leadMap] = await Promise.all([listOdooDocs(200), leadIdByPartner()]);
  const inq = localExt('trade_inquiries');
  const qt = localExt('trade_quotations');
  // 已落成订单的单（有 trade_sales_orders 桥接行）只归订单页 —— 避免作废单
  // 在「询盘管理」和「订单与交付」各出现一次被重复计数。
  const orderIds = orderBridgeIds();

  const rows: DocCenterRow[] = [];
  for (const doc of docs) {
    const localInq = inq.byOdoo.get(doc.id);
    const localQt = qt.byOdoo.get(doc.id);
    // 只属于报价（已转报价且没有询盘扩展行、且 Odoo 已发送）→ 不进询盘页
    if (!localInq && (localQt || doc.state === 'sent')) continue;
    // 没有询盘扩展行、但已经有订单桥接行 → 它从订单页进来的，询盘页不重复列
    if (!localInq && orderIds.has(doc.id)) continue;
    const row = localInq ? mergeRow(doc, localInq, leadMap, 'inquiry') : odooRow(doc, leadMap, 'inquiry');
    if (!localInq) row.status = doc.state === 'cancel' ? '已作废' : doc.state === 'sent' ? '已报价' : '新建';
    if (visible(row, user, localInq)) rows.push(row);
  }
  for (const r of inq.orphans) {
    const row = orphanRow(r, 'inquiry');
    if (visible(row, user, r)) rows.push(row);
  }
  const names = hcUserNames();
  for (const row of rows) row.owner_name = names.get(row.owner_user_id) ?? '';
  return rows.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
}

/** 报价列表：有本地报价行的单 + Odoo 已 sent 的单；孤儿报价单照列。 */
export async function listQuotationRows(user: AuthUser): Promise<DocCenterRow[]> {
  const [docs, leadMap] = await Promise.all([listOdooDocs(200), leadIdByPartner()]);
  const inq = localExt('trade_inquiries');
  const qt = localExt('trade_quotations');

  const rows: DocCenterRow[] = [];
  for (const doc of docs) {
    const localInq = inq.byOdoo.get(doc.id);
    const localQt = qt.byOdoo.get(doc.id);
    // 🔴 2026-11-06 修正：判断属于哪个页签**只看 Odoo 的 state**，不看「有没有询盘
    //    扩展行」。原先写 `!localQt && (localInq || state==='draft') → skip`，
    //    结果「询盘已发出报价（Odoo state=sent）但没点过转报价」的单在报价页
    //    彻底消失 —— 又是「Odoo 里有、页面没有」。报价已发出是事实，页面必须体现。
    if (!localQt && doc.state === 'draft') continue;
    // 作废单：有本地报价行才留在报价页追溯；只有询盘行、或两边都没有扩展行的，
    // 一律归询盘页 —— 否则同一张作废单会在「询盘管理」和「报价管理」各出现一次。
    if (!localQt && doc.state === 'cancel') continue;
    const row = localQt ? mergeRow(doc, localQt, leadMap, 'quotation') : odooRow(doc, leadMap, 'quotation');
    if (!localQt) {
      row.status = doc.state === 'cancel' ? '已作废' : '已发送';
      row.quotation_no = doc.name;
      row.current_version = 1;
      row.valid_until = doc.validity_date || null;
    }
    // 可见性：报价行优先；这张单只有询盘扩展行时，用询盘行的负责人判定
    // （否则「我建的询盘已发出报价」在报价页会被 Odoo user_id 映射不到而过滤掉）
    if (visible(row, user, localQt ?? localInq)) rows.push(row);
  }
  for (const r of qt.orphans) {
    const row = orphanRow(r, 'quotation');
    if (visible(row, user, r)) rows.push(row);
  }
  const names = hcUserNames();
  for (const row of rows) row.owner_name = names.get(row.owner_user_id) ?? '';
  return rows.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
}
