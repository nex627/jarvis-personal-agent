// HC-OWN ──────────────────────────────────────────────────────────────────
// 发票与收付款：erp_invoices / erp_payments → account.move / account.payment
//
// 🔴 与本地模型的根本差异：
//   1. 本地发票只有「未付款/部分付款/已付清/已作废」，没有「草稿」；
//      Odoo 的发票必须先**过账**（action_post）才有单号、才能收款、才进应收账龄。
//      ⇒ 新建即过账（开票本身就是人工动作），过账失败才留草稿并明确告知。
//   2. 本地 paid_amount 是字段；Odoo 是 amount_total - amount_residual 派生。
//      ⇒ 永远不写 paid_amount，只按收款登记反推，避免两套账。
//   3. 本地「删除发票」是物理删除；Odoo 已过账的凭证不允许物理删除（会计留痕），
//      ⇒ 已过账的只能作废（button_cancel），并把这一点说清楚，不能假装删掉了。
//   4. 本地收付款是一张自由台账（可只挂客户）；Odoo 的 account.payment 必须落日记账。
//      ⇒ 挂发票/账单的走「登记收款向导」自动核销；不挂的记为预收/预付。
// ──────────────────────────────────────────────────────────────────────────

import { odooCallKw } from './odoo-client.js';
import { hcUserIdOf } from './crm-user-map.js';
import { logger } from '../logger.js';
import {
  BusinessError,
  WriteOutcome,
  parseOdooId,
  m2oId,
  m2oName,
  engineId,
  htmlToText,
  todayStr,
  resolveCurrencyId,
  resolveUomId,
  resolveVariantOfTemplate,
} from './erp-odoo.js';

export interface InvoiceEngine {
  id: string;
  owner_user_id: string;
  invoice_no: string;
  order_id: string | null;
  partner_id: string;
  partner_name: string;
  invoice_date: string;
  due_date: string;
  currency: string;
  status: string;
  total_amount: number;
  paid_amount: number;
  notes: string;
  tags: string[];
  pool: 'public' | 'private';
  line_count: number;
  lines: Array<{
    id: string;
    product_id: string;
    product_name: string;
    qty: number;
    unit: string;
    unit_price: number;
    amount: number;
  }>;
  updated_at: string;
  _source?: 'odoo';
}

const INVOICE_FIELDS = [
  'id', 'name', 'move_type', 'state', 'payment_state', 'partner_id', 'invoice_date',
  'invoice_date_due', 'date', 'currency_id', 'amount_untaxed', 'amount_total',
  'amount_residual', 'invoice_origin', 'ref', 'narration', 'invoice_user_id',
  'invoice_line_ids', 'create_date', 'write_date',
];

const INVOICE_LINE_FIELDS = [
  'id', 'move_id', 'product_id', 'name', 'quantity', 'price_unit', 'price_subtotal',
  'product_uom_id', 'display_type', 'sequence', 'sale_line_ids',
];

interface OdooInvoiceLine {
  id: number;
  move_id?: [number, string] | false;
  product_id?: [number, string] | false;
  name?: string | false;
  quantity?: number;
  price_unit?: number;
  price_subtotal?: number;
  product_uom_id?: [number, string] | false;
  display_type?: string | false;
  sequence?: number;
  sale_line_ids?: number[];
}

async function loadInvoiceLines(ids: number[]): Promise<Map<number, OdooInvoiceLine[]>> {
  const out = new Map<number, OdooInvoiceLine[]>();
  if (!ids.length) return out;
  const rows = (await odooCallKw('account.move.line', 'search_read',
    [[['move_id', 'in', ids], ['display_type', '=', 'product']]],
    { fields: INVOICE_LINE_FIELDS, limit: 5000, order: 'move_id, sequence, id' },
  )) as OdooInvoiceLine[];
  for (const r of rows) {
    const mid = m2oId(r.move_id);
    if (mid == null) continue;
    if (!out.has(mid)) out.set(mid, []);
    out.get(mid)!.push(r);
  }
  return out;
}

/** 发票状态：已作废 > 已付清 > 部分付款 > 未付款。 */
function invoiceStatusOf(state: string, paymentState: string): string {
  if (state === 'cancel') return '已作废';
  if (paymentState === 'paid') return '已付清';
  if (paymentState === 'partial' || paymentState === 'in_payment') return '部分付款';
  return '未付款';
}

/** invoice_origin（销售单号）→ sale.order id，用于还原「关联订单」。 */
async function loadSoIdsByOrigin(origins: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const names = [...new Set(origins.filter(Boolean))];
  if (!names.length) return out;
  try {
    const rows = (await odooCallKw('sale.order', 'search_read',
      [[['name', 'in', names]]], { fields: ['id', 'name'], limit: 1000 },
    )) as Array<{ id: number; name: string }>;
    for (const r of rows) out.set(r.name, r.id);
  } catch (err) {
    logger.debug({ err: (err as Error).message?.slice(0, 80) }, '[erp-odoo] 单据来源反查失败（忽略）');
  }
  return out;
}

export function moveToInvoice(
  r: Record<string, unknown>,
  lines: OdooInvoiceLine[],
  soId: number | null,
): InvoiceEngine {
  const uid = m2oId(r.invoice_user_id);
  const total = Number(r.amount_total || 0);
  const residual = Number(r.amount_residual || 0);
  const posted = String(r.state) === 'posted';
  const mapped = lines.map((l) => {
    const pid = m2oId(l.product_id);
    return {
      id: engineId(l.id),
      product_id: pid ? engineId(pid) : '',
      product_name: String(l.name || ''),
      qty: Number(l.quantity || 0),
      unit: m2oName(l.product_uom_id) || '件',
      unit_price: Number(l.price_unit || 0),
      amount: Number(l.price_subtotal || 0),
    };
  });
  return {
    id: engineId(Number(r.id)),
    owner_user_id: uid ? hcUserIdOf(uid) : '',
    invoice_no: String(r.name || ''),
    order_id: soId ? engineId(soId) : null,
    partner_id: m2oId(r.partner_id) ? engineId(m2oId(r.partner_id)!) : '',
    partner_name: m2oName(r.partner_id),
    invoice_date: String(r.invoice_date || r.date || '').slice(0, 10),
    due_date: String(r.invoice_date_due || '').slice(0, 10),
    currency: m2oName(r.currency_id) || 'CNY',
    status: invoiceStatusOf(String(r.state || ''), String(r.payment_state || '')),
    total_amount: total,
    paid_amount: posted ? Number((total - residual).toFixed(2)) : 0,
    notes: htmlToText(r.narration),
    tags: [],
    pool: 'private',
    line_count: mapped.length,
    lines: mapped,
    updated_at: String(r.write_date || ''),
    _source: 'odoo',
  };
}

async function assembleInvoices(rows: Array<Record<string, unknown>>): Promise<InvoiceEngine[]> {
  if (!rows.length) return [];
  const lineMap = await loadInvoiceLines(rows.map((r) => Number(r.id)));
  const soMap = await loadSoIdsByOrigin(rows.map((r) => String(r.invoice_origin || '')));
  return rows.map((r) => moveToInvoice(
    r,
    lineMap.get(Number(r.id)) || [],
    soMap.get(String(r.invoice_origin || '')) ?? null,
  ));
}

export async function listInvoices(opts: {
  q?: string;
  status?: string;
  limit?: number;
} = {}): Promise<InvoiceEngine[]> {
  const domain: unknown[] = [['move_type', '=', 'out_invoice']];
  if (opts.q) domain.push('|', ['name', 'ilike', opts.q], ['partner_id.name', 'ilike', opts.q]);
  const rows = (await odooCallKw('account.move', 'search_read', [domain], {
    fields: INVOICE_FIELDS, limit: opts.limit ?? 500, order: 'id desc',
  })) as Array<Record<string, unknown>>;
  const list = await assembleInvoices(rows);
  return opts.status ? list.filter((i) => i.status === opts.status) : list;
}

export async function readInvoiceEngine(id: number): Promise<InvoiceEngine> {
  const rows = (await odooCallKw('account.move', 'read', [[id]], {
    fields: INVOICE_FIELDS,
  })) as Array<Record<string, unknown>>;
  if (!rows.length) throw new BusinessError('发票不存在或已删除');
  const [one] = await assembleInvoices(rows);
  return one;
}

/** 销售订单行 → 发票行命令（带 sale_line_ids，Odoo 才会把订单的已开票数量对上）。 */
async function linesFromSaleOrder(
  soId: number,
  warnings: string[],
): Promise<unknown[]> {
  const rows = (await odooCallKw('sale.order.line', 'search_read',
    [[['order_id', '=', soId]]],
    { fields: ['id', 'product_id', 'name', 'product_uom_qty', 'qty_invoiced', 'price_unit', 'product_uom_id'], limit: 500 },
  )) as Array<{
    id: number;
    product_id?: [number, string] | false;
    name?: string | false;
    product_uom_qty?: number;
    qty_invoiced?: number;
    price_unit?: number;
    product_uom_id?: [number, string] | false;
  }>;
  const cmds: unknown[] = [];
  const fullyInvoiced: string[] = [];
  let seq = 10;
  for (const l of rows) {
    const remaining = Number(l.product_uom_qty || 0) - Number(l.qty_invoiced || 0);
    if (remaining <= 0) {
      fullyInvoiced.push(String(l.name || '').split('\n')[0]);
      continue;
    }
    const pid = m2oId(l.product_id);
    const vals: Record<string, unknown> = {
      name: String(l.name || ''),
      quantity: remaining,
      price_unit: Number(l.price_unit || 0),
      sequence: seq,
      sale_line_ids: [[6, 0, [l.id]]],
    };
    seq += 10;
    if (pid != null) vals.product_id = pid;
    const uid = m2oId(l.product_uom_id);
    if (uid != null) vals.product_uom_id = uid;
    cmds.push([0, 0, vals]);
  }
  if (fullyInvoiced.length) {
    warnings.push(`订单里这些行已全部开票，本次未重复开：${fullyInvoiced.join('、')}`);
  }
  return cmds;
}

async function invoiceLinesToCommands(
  lines: unknown,
  warnings: string[],
): Promise<unknown[]> {
  const arr = Array.isArray(lines) ? lines : [];
  const cmds: unknown[] = [];
  let seq = 10;
  for (const raw of arr) {
    const l = (raw || {}) as Record<string, unknown>;
    const qty = Number(l.qty ?? 0);
    if (!(qty > 0)) continue;
    const name = String(l.product_name || '').trim() || '（未命名）';
    const vals: Record<string, unknown> = {
      name,
      quantity: qty,
      price_unit: Number(l.unit_price ?? 0),
      sequence: seq,
    };
    seq += 10;
    const pid = parseOdooId(String(l.product_id || ''));
    if (pid != null) {
      // 模板 id → 变体 id
      vals.product_id = (await resolveVariantOfTemplate(pid)) ?? pid;
      const uid = await resolveUomId(String(l.unit || ''));
      if (uid) vals.product_uom_id = uid;
    } else {
      warnings.push(`行「${name}」未选产品：Odoo 记账需要科目，可能过账失败（建议挂产品）`);
    }
    cmds.push([0, 0, vals]);
  }
  return cmds;
}

async function invoiceValsFromBody(
  body: Record<string, unknown>,
  warnings: string[],
): Promise<Record<string, unknown>> {
  const vals: Record<string, unknown> = { move_type: 'out_invoice' };

  const pid = parseOdooId(String(body.partner_id || ''));
  if (pid == null) throw new BusinessError('请选择客户（客户需已在本系统建档）');
  vals.partner_id = pid;

  const invDate = String(body.invoice_date || '').trim();
  if (!invDate) throw new BusinessError('开票日期必填');
  vals.invoice_date = invDate.slice(0, 10);

  if (body.due_date !== undefined) {
    const d = String(body.due_date || '').trim();
    if (d) vals.invoice_date_due = d.slice(0, 10);
  }
  if (body.currency !== undefined && String(body.currency || '').trim()) {
    const cid = await resolveCurrencyId(String(body.currency));
    if (cid) vals.currency_id = cid;
    else warnings.push(`币种「${body.currency}」未启用，按本位币`);
  }
  if (body.notes !== undefined) vals.narration = String(body.notes || '').trim();
  if (body.invoice_no !== undefined && String(body.invoice_no || '').trim()) {
    vals.ref = String(body.invoice_no).trim();
    warnings.push(`发票号由系统在过账时自动生成；原号码「${body.invoice_no}」已存入参考号`);
  }
  if (body.tags !== undefined && Array.isArray(body.tags) && body.tags.length) {
    warnings.push('发票标签在 Odoo 无对应字段，未保存');
  }
  return vals;
}

/** 过账并回读状态（action_post 返回 True 不等于真的过账成功）。 */
async function postInvoice(id: number, warnings: string[]): Promise<boolean> {
  try {
    await odooCallKw('account.move', 'action_post', [[id]]);
  } catch (err) {
    warnings.push(`发票已保存但过账失败：${(err as Error).message?.slice(0, 120)}（当前为草稿，需在系统内补资料后过账）`);
    return false;
  }
  const st = (await odooCallKw('account.move', 'read', [[id]], {
    fields: ['state'],
  })) as Array<{ state: string }>;
  if (st[0]?.state !== 'posted') {
    warnings.push(`发票仍为「${st[0]?.state}」，未过账（请检查开票日期与会计期间）`);
    return false;
  }
  return true;
}

export async function createInvoice(
  body: Record<string, unknown>,
): Promise<WriteOutcome<InvoiceEngine>> {
  const warnings: string[] = [];
  const vals = await invoiceValsFromBody(body, warnings);

  const soId = parseOdooId(String(body.order_id || ''));
  if (soId != null) {
    vals.invoice_origin = (await odooCallKw('sale.order', 'read', [[soId]], {
      fields: ['name'],
    }) as Array<{ name: string }>)[0]?.name || '';
  }

  let cmds: unknown[] = [];
  if (Array.isArray(body.lines) && (body.lines as unknown[]).length) {
    cmds = await invoiceLinesToCommands(body.lines, warnings);
  } else if (soId != null) {
    cmds = await linesFromSaleOrder(soId, warnings);
  }
  if (!cmds.length) throw new BusinessError('发票至少需要一行明细（或选择一个有未开票金额的订单）');
  vals.invoice_line_ids = cmds;

  const id = (await odooCallKw('account.move', 'create', [vals])) as number;
  await postInvoice(id, warnings);
  logger.info({ id, partner: vals.partner_id }, '[erp-odoo] invoice created');
  return { data: await readInvoiceEngine(id), warnings };
}

export async function updateInvoice(
  rawId: string,
  body: Record<string, unknown>,
): Promise<WriteOutcome<InvoiceEngine>> {
  const id = parseOdooId(rawId);
  if (id == null) throw new BusinessError('该发票不是本系统的单据，无法修改（请刷新列表）');

  const cur = (await odooCallKw('account.move', 'read', [[id]], {
    fields: ['state', 'name', 'payment_state'],
  })) as Array<{ state: string; name: string; payment_state: string }>;
  if (!cur.length) throw new BusinessError('发票不存在');
  const { state, name, payment_state: payState } = cur[0];
  if (state === 'cancel') throw new BusinessError('发票已作废，不能再修改');

  const warnings: string[] = [];
  const wantStatus = String(body.status || '').trim();

  // 作废：已过账的走 button_cancel（会计留痕），草稿直接删行不行 —— 统一作废
  if (wantStatus === '已作废') {
    if (payState !== 'not_paid') {
      throw new BusinessError(`发票 ${name} 已收款（${payState}），不能作废；请先撤销收款/退款`);
    }
    try {
      if (state === 'posted') await odooCallKw('account.move', 'button_cancel', [[id]]);
      else await odooCallKw('account.move', 'button_cancel', [[id]]);
    } catch (err) {
      throw new BusinessError(`作废失败：${(err as Error).message?.slice(0, 120)}`);
    }
    return { data: await readInvoiceEngine(id), warnings };
  }
  if (wantStatus && wantStatus !== '未付款' && wantStatus !== '部分付款' && wantStatus !== '已付清') {
    warnings.push(`状态「${wantStatus}」不是有效值，未保存`);
  } else if (wantStatus && wantStatus !== (payState === 'paid' ? '已付清' : '未付款')) {
    warnings.push('付款状态由收款记录核算（登记收款后自动更新），不能手工设置');
  }

  if (state === 'posted') {
    // 已过账：只放开不影响账务的字段
    const vals: Record<string, unknown> = {};
    if (body.notes !== undefined) vals.narration = String(body.notes || '').trim();
    if (body.invoice_no !== undefined) {
      const no = String(body.invoice_no || '').trim();
      if (no && no !== name) {
        vals.ref = no;
        warnings.push('发票号由系统生成不可改；原号码已存入参考号');
      }
    }
    if (body.due_date !== undefined) {
      const d = String(body.due_date || '').trim();
      if (d) {
        vals.invoice_date_due = d.slice(0, 10);
        warnings.push('已过账发票的到期日已修改，会影响账龄统计');
      }
    }
    if (body.lines !== undefined) {
      const existing = (await loadInvoiceLines([id])).get(id) || [];
      const next = (Array.isArray(body.lines) ? body.lines : []) as Array<Record<string, unknown>>;
      if (!invoiceLinesUnchanged(existing, next)) {
        throw new BusinessError(
          `发票 ${name} 已过账，明细不能再改（改了账就与凭证不符）；如需调整请作废后重开`,
        );
      }
    }
    if (body.partner_id !== undefined || body.invoice_date !== undefined || body.currency !== undefined) {
      warnings.push('已过账发票的客户/日期/币种不能修改（会计凭证已生成）');
    }
    if (Object.keys(vals).length) await odooCallKw('account.move', 'write', [[id], vals]);
    return { data: await readInvoiceEngine(id), warnings };
  }

  // 草稿：整单可改，改完再尝试过账
  const vals = await invoiceValsFromBody(body, warnings);
  const soId = parseOdooId(String(body.order_id || ''));
  if (soId != null) {
    vals.invoice_origin = (await odooCallKw('sale.order', 'read', [[soId]], {
      fields: ['name'],
    }) as Array<{ name: string }>)[0]?.name || '';
  }
  if (Array.isArray(body.lines) && (body.lines as unknown[]).length) {
    const existing = (await loadInvoiceLines([id])).get(id) || [];
    const cmds = await invoiceLinesToCommands(body.lines, warnings);
    vals.invoice_line_ids = [...existing.map((l) => [2, l.id, 0]), ...cmds];
  }
  await odooCallKw('account.move', 'write', [[id], vals]);
  await postInvoice(id, warnings);
  return { data: await readInvoiceEngine(id), warnings };
}

function invoiceLinesUnchanged(
  existing: OdooInvoiceLine[],
  next: Array<Record<string, unknown>>,
): boolean {
  const a = existing.filter((l) => Number(l.quantity || 0) > 0);
  const b = next.filter((l) => Number(l?.qty ?? 0) > 0);
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i];
    const y = b[i];
    if ((m2oId(x.product_id) ?? null) !== (parseOdooId(String(y.product_id || '')) ?? null)) return false;
    if (String(x.name || '') !== String(y.product_name || '').trim()) return false;
    if (Number(x.quantity || 0) !== Number(y.qty || 0)) return false;
    if (Number(x.price_unit || 0) !== Number(y.unit_price || 0)) return false;
  }
  return true;
}

export async function deleteInvoice(
  rawId: string,
): Promise<WriteOutcome<{ id: string; cancelled: boolean }>> {
  const id = parseOdooId(rawId);
  if (id == null) throw new BusinessError('该发票不是本系统的单据，无法删除（请刷新列表）');

  const rows = (await odooCallKw('account.move', 'read', [[id]], {
    fields: ['state', 'name', 'payment_state', 'payment_ids'],
  })) as Array<{ state: string; name: string; payment_state: string; payment_ids: number[] }>;
  if (!rows.length) throw new BusinessError('发票不存在');
  const inv = rows[0];

  if (inv.state === 'posted' && (inv.payment_ids?.length || inv.payment_state !== 'not_paid')) {
    throw new BusinessError(`发票 ${inv.name} 已有收款记录，不能删除/作废；请先撤销收款`);
  }
  if (inv.state === 'draft') {
    await odooCallKw('account.move', 'unlink', [[id]]);
    return { data: { id: rawId, cancelled: false }, warnings: [] };
  }
  if (inv.state === 'posted') {
    try {
      await odooCallKw('account.move', 'button_cancel', [[id]]);
    } catch (err) {
      throw new BusinessError(`作废失败：${(err as Error).message?.slice(0, 120)}`);
    }
    return {
      data: { id: rawId, cancelled: true },
      warnings: [`已过账发票不能物理删除（会计凭证需留痕），发票 ${inv.name} 已作废`],
    };
  }
  await odooCallKw('account.move', 'unlink', [[id]]).catch(() => null);
  return { data: { id: rawId, cancelled: true }, warnings: [] };
}

export async function claimInvoice(
  rawId: string,
  uid: number | null,
): Promise<WriteOutcome<{ id: string }>> {
  const id = parseOdooId(rawId);
  if (id == null) throw new BusinessError('该发票不是本系统的单据');
  if (uid == null) throw new BusinessError('当前账号还没有对应的 ERP 账号，无法认领');
  await odooCallKw('account.move', 'write', [[id], { invoice_user_id: uid }]);
  return { data: { id: rawId }, warnings: [] };
}

export async function releaseInvoice(rawId: string): Promise<WriteOutcome<{ id: string }>> {
  const id = parseOdooId(rawId);
  if (id == null) throw new BusinessError('该发票不是本系统的单据');
  await odooCallKw('account.move', 'write', [[id], { invoice_user_id: false }]);
  return { data: { id: rawId }, warnings: [] };
}

// ══════════════════════════════════════════════════════════════════════════
// 收付款（erp_payments → account.payment）
// ══════════════════════════════════════════════════════════════════════════

export interface PaymentEngine {
  id: string;
  owner_user_id: string;
  direction: '收款' | '付款';
  partner_id: string | null;
  partner_name: string;
  invoice_id: string | null;
  invoice_no: string | null;
  purchase_id: string | null;
  purchase_no: string | null;
  amount: number;
  currency: string;
  pay_date: string;
  method: string;
  ref_no: string;
  notes: string;
  updated_at: string;
  _source?: 'odoo';
}

const PAYMENT_FIELDS = [
  'id', 'name', 'payment_type', 'partner_type', 'partner_id', 'amount', 'currency_id',
  'date', 'state', 'journal_id', 'payment_method_line_id', 'payment_reference', 'memo',
  'reconciled_invoice_ids', 'reconciled_bill_ids', 'create_date', 'write_date',
];

async function bankJournalId(): Promise<number | null> {
  try {
    const rows = (await odooCallKw('account.journal', 'search_read',
      [[['type', '=', 'bank']]], { fields: ['id'], limit: 1 },
    )) as Array<{ id: number }>;
    return rows.length ? rows[0].id : null;
  } catch {
    return null;
  }
}

async function assemblePayments(rows: Array<Record<string, unknown>>): Promise<PaymentEngine[]> {
  if (!rows.length) return [];
  const invIds = new Set<number>();
  const billIds = new Set<number>();
  for (const r of rows) {
    for (const id of (r.reconciled_invoice_ids as number[]) || []) invIds.add(Number(id));
    for (const id of (r.reconciled_bill_ids as number[]) || []) billIds.add(Number(id));
  }
  const moves = new Map<number, { name: string; origin: string }>();
  const allIds = [...invIds, ...billIds];
  if (allIds.length) {
    const mv = (await odooCallKw('account.move', 'read', [allIds], {
      fields: ['id', 'name', 'invoice_origin'],
    })) as Array<{ id: number; name: string; invoice_origin?: string | false }>;
    for (const m of mv) moves.set(m.id, { name: m.name, origin: String(m.invoice_origin || '') });
  }
  const poNames = [...new Set([...billIds].map((id) => moves.get(id)?.origin || '').filter(Boolean))];
  const poMap = new Map<string, number>();
  if (poNames.length) {
    const pos = (await odooCallKw('purchase.order', 'search_read',
      [[['name', 'in', poNames]]], { fields: ['id', 'name'], limit: 1000 },
    )) as Array<{ id: number; name: string }>;
    for (const p of pos) poMap.set(p.name, p.id);
  }
  return rows.map((r) => {
    const invId = ((r.reconciled_invoice_ids as number[]) || [])[0];
    const billId = ((r.reconciled_bill_ids as number[]) || [])[0];
    const bill = billId ? moves.get(Number(billId)) : undefined;
    const poId = bill?.origin ? poMap.get(bill.origin) : undefined;
    return {
      id: engineId(Number(r.id)),
      owner_user_id: '',
      direction: r.payment_type === 'outbound' ? '付款' : '收款',
      partner_id: m2oId(r.partner_id) ? engineId(m2oId(r.partner_id)!) : null,
      partner_name: m2oName(r.partner_id),
      invoice_id: invId ? engineId(Number(invId)) : null,
      invoice_no: invId ? moves.get(Number(invId))?.name || null : null,
      purchase_id: poId ? engineId(poId) : null,
      purchase_no: bill?.origin || (bill ? bill.name : null),
      amount: Number(r.amount || 0),
      currency: m2oName(r.currency_id) || 'CNY',
      pay_date: String(r.date || '').slice(0, 10),
      method: m2oName(r.payment_method_line_id) || '',
      ref_no: String(r.payment_reference || '') || String(r.memo || ''),
      notes: String(r.memo || ''),
      updated_at: String(r.write_date || ''),
      _source: 'odoo' as const,
    };
  });
}

export async function listPayments(opts: {
  direction?: string;
  invoiceId?: string;
  purchaseId?: string;
  partnerId?: string;
  limit?: number;
} = {}): Promise<PaymentEngine[]> {
  const domain: unknown[] = [['state', '!=', 'cancel']];
  if (opts.direction === '收款') domain.push(['payment_type', '=', 'inbound']);
  else if (opts.direction === '付款') domain.push(['payment_type', '=', 'outbound']);
  const pid = parseOdooId(opts.partnerId);
  if (pid != null) domain.push(['partner_id', '=', pid]);
  const inv = parseOdooId(opts.invoiceId);
  if (inv != null) domain.push(['reconciled_invoice_ids', 'in', [inv]]);

  const rows = (await odooCallKw('account.payment', 'search_read', [domain], {
    fields: PAYMENT_FIELDS, limit: opts.limit ?? 500, order: 'date desc, id desc',
  })) as Array<Record<string, unknown>>;
  let list = await assemblePayments(rows);
  const po = parseOdooId(opts.purchaseId);
  if (po != null) list = list.filter((p) => p.purchase_id === engineId(po));
  return list;
}

/** 登记一笔对某张发票的收款（走 Odoo 的登记收款向导，自动核销）。 */
async function registerForInvoice(
  invoiceId: number,
  input: {
    amount: number;
    payDate: string;
    refNo: string;
    notes: string;
    method?: string;
    journalId?: number | null;
  },
): Promise<{ invoice: InvoiceEngine; payment: PaymentEngine | null; warnings: string[] }> {
  const warnings: string[] = [];
  const invRows = (await odooCallKw('account.move', 'read', [[invoiceId]], {
    fields: ['state', 'name', 'payment_state', 'amount_residual', 'currency_id'],
  })) as Array<{
    state: string;
    name: string;
    payment_state: string;
    amount_residual: number;
    currency_id?: [number, string] | false;
  }>;
  if (!invRows.length) throw new BusinessError('发票不存在');
  const inv = invRows[0];
  if (inv.state === 'cancel') throw new BusinessError('发票已作废，不能再收款');
  if (inv.state !== 'posted') throw new BusinessError('发票还没过账，不能收款（请先在系统内过账）');
  if (inv.payment_state === 'paid') throw new BusinessError(`发票 ${inv.name} 已付清，不能重复收款`);
  const residual = Number(inv.amount_residual || 0);
  if (!(input.amount > 0)) throw new BusinessError('收款金额必须大于 0');
  if (input.amount > residual + 0.005) {
    throw new BusinessError(`收款金额 ${input.amount} 超过应收余额 ${residual.toFixed(2)}（多收请分次或走预收）`);
  }

  const ctx = { active_model: 'account.move', active_ids: [invoiceId] };
  const vals: Record<string, unknown> = {
    amount: input.amount,
    payment_date: input.payDate,
  };
  if (input.journalId) vals.journal_id = input.journalId;
  // 🔴 Odoo 的收付款没有「T/T、L/C」这类业务收款方式字段（只有日记账的支付方式），
  //    所以方式并入备注，并在返回里说明 —— 不能静默丢掉（对账时要看这个）。
  const memo = [input.method, input.refNo, input.notes].filter(Boolean).join(' ');
  if (memo) vals.communication = memo;
  if (String(input.method || '').trim()) {
    warnings.push(`收款方式「${input.method}」不单独保存，已并入备注`);
  }
  // 🔴 context 走 kwargs 第 4 参，不能塞进位置参数（会把 create 变成 3 个位置参而报 TypeError）
  const wizId = (await odooCallKw('account.payment.register', 'create', [vals], { context: ctx })) as number;
  await odooCallKw('account.payment.register', 'action_create_payments', [[wizId]], { context: ctx });

  const after = (await odooCallKw('account.move', 'read', [[invoiceId]], {
    fields: ['payment_state', 'amount_residual'],
  })) as Array<{ payment_state: string; amount_residual: number }>;
  if (Number(after[0]?.amount_residual || 0) >= residual - 0.005 && after[0]?.payment_state === inv.payment_state) {
    // 金额扣了但状态没动 —— 说明向导没真的核销
    throw new BusinessError('收款登记未生效（发票余额未变），请在系统内手工登记收款');
  }
  if (Number(after[0]?.amount_residual || 0) > 0.005) {
    warnings.push(`本次为部分收款，剩余应收 ${Number(after[0].amount_residual).toFixed(2)}`);
  }

  // 找回刚生成的收款单
  let payment: PaymentEngine | null = null;
  try {
    const pays = (await odooCallKw('account.payment', 'search_read',
      [[['reconciled_invoice_ids', 'in', [invoiceId]]]],
      { fields: PAYMENT_FIELDS, limit: 1, order: 'id desc' },
    )) as Array<Record<string, unknown>>;
    if (pays.length) payment = (await assemblePayments(pays))[0];
  } catch (err) {
    logger.warn({ err: (err as Error).message?.slice(0, 100) }, '[erp-odoo] 回读收款单失败');
  }
  return { invoice: await readInvoiceEngine(invoiceId), payment, warnings };
}

export async function payInvoice(
  rawId: string,
  body: Record<string, unknown>,
): Promise<WriteOutcome<{ invoice: InvoiceEngine; payment: PaymentEngine | null }>> {
  const id = parseOdooId(rawId);
  if (id == null) throw new BusinessError('该发票不是本系统的单据，无法收款（请刷新列表）');
  const amount = Number(body.amount ?? 0);
  const cur = (await odooCallKw('account.move', 'read', [[id]], {
    fields: ['currency_id'],
  })) as Array<{ currency_id?: [number, string] | false }>;
  const invCurrency = m2oName(cur[0]?.currency_id) || 'CNY';
  if (body.currency && String(body.currency) !== invCurrency) {
    throw new BusinessError(`收款币种（${String(body.currency)}）与发票币种（${invCurrency}）不一致，请勿混币种核销`);
  }
  const r = await registerForInvoice(id, {
    amount,
    payDate: String(body.pay_date || '').trim().slice(0, 10) || todayStr(),
    refNo: String(body.ref_no || '').trim(),
    notes: String(body.notes || '').trim(),
    method: String(body.method || '').trim(),
    journalId: await bankJournalId(),
  });
  return { data: { invoice: r.invoice, payment: r.payment }, warnings: r.warnings };
}

/** 直接建一张收付款单（不核销）。用于预收/预付或暂未开票的往来。 */
export async function createStandalonePayment(
  body: Record<string, unknown>,
): Promise<WriteOutcome<PaymentEngine>> {
  const direction = body.direction === '付款' ? '付款' : '收款';
  const amount = Number(body.amount ?? 0);
  if (!(amount > 0)) throw new BusinessError('金额必须大于 0');

  const warnings: string[] = [];
  const vals: Record<string, unknown> = {
    payment_type: direction === '收款' ? 'inbound' : 'outbound',
    partner_type: direction === '收款' ? 'customer' : 'supplier',
    amount,
    date: String(body.pay_date || '').trim().slice(0, 10) || todayStr(),
  };
  const pid = parseOdooId(String(body.partner_id || ''));
  if (pid != null) vals.partner_id = pid;
  else warnings.push('未选择往来单位，收付款单没有对手方（后续对账会比较麻烦）');
  if (body.currency && String(body.currency).trim()) {
    const cid = await resolveCurrencyId(String(body.currency));
    if (cid) vals.currency_id = cid;
    else warnings.push(`币种「${body.currency}」未启用，按本位币`);
  }
  const journalId = await bankJournalId();
  if (journalId) vals.journal_id = journalId;
  const method = String(body.method || '').trim();
  const memo = [method, String(body.ref_no || '').trim(), String(body.notes || '').trim()]
    .filter(Boolean)
    .join(' ');
  if (memo) vals.memo = memo;
  if (method) {
    warnings.push(`收付款方式「${method}」不单独保存，已并入备注`);
  }

  const id = (await odooCallKw('account.payment', 'create', [vals])) as number;
  try {
    await odooCallKw('account.payment', 'action_post', [[id]]);
  } catch (err) {
    warnings.push(`收款单已建但未确认：${(err as Error).message?.slice(0, 120)}`);
  }
  const rows = (await odooCallKw('account.payment', 'read', [[id]], {
    fields: PAYMENT_FIELDS,
  })) as Array<Record<string, unknown>>;
  const [one] = await assemblePayments(rows);
  return { data: one, warnings };
}

/** 采购单付款：优先核销它的供应商账单；没有账单则记为预付。 */
export async function payPurchaseOrder(
  rawId: string,
  body: Record<string, unknown>,
): Promise<WriteOutcome<PaymentEngine>> {
  const poId = parseOdooId(rawId);
  if (poId == null) throw new BusinessError('该采购单不是本系统的单据');

  const pos = (await odooCallKw('purchase.order', 'read', [[poId]], {
    fields: ['name', 'partner_id'],
  })) as Array<{ name: string; partner_id?: [number, string] | false }>;
  if (!pos.length) throw new BusinessError('采购单不存在');
  const po = pos[0];

  const bills = (await odooCallKw('account.move', 'search_read',
    [[['move_type', '=', 'in_invoice'], ['invoice_origin', '=', po.name], ['state', '=', 'posted'], ['payment_state', '!=', 'paid']]],
    { fields: ['id', 'name', 'amount_residual'], limit: 5, order: 'id asc' },
  )) as Array<{ id: number; name: string; amount_residual: number }>;

  if (bills.length) {
    // 账单付款：翻成 inbound→outbound 的向导（partner_type 自动为 supplier）
    const bill = bills[0];
    const amount = Number(body.amount ?? 0);
    const residual = Number(bill.amount_residual || 0);
    if (!(amount > 0)) throw new BusinessError('付款金额必须大于 0');
    if (amount > residual + 0.005) {
      throw new BusinessError(`付款金额 ${amount} 超过账单未付余额 ${residual.toFixed(2)}`);
    }
    const ctx = { active_model: 'account.move', active_ids: [bill.id] };
    const wizVals: Record<string, unknown> = { amount, payment_date: String(body.pay_date || '').slice(0, 10) || todayStr() };
    const journalId = await bankJournalId();
    if (journalId) wizVals.journal_id = journalId;
    const wizId = (await odooCallKw('account.payment.register', 'create', [wizVals], { context: ctx })) as number;
    await odooCallKw('account.payment.register', 'action_create_payments', [[wizId]], { context: ctx });

    const pays = (await odooCallKw('account.payment', 'search_read',
      [[['reconciled_bill_ids', 'in', [bill.id]]]],
      { fields: PAYMENT_FIELDS, limit: 1, order: 'id desc' },
    )) as Array<Record<string, unknown>>;
    const [one] = await assemblePayments(pays);
    const warnings: string[] = [];
    if (Number(bill.amount_residual) - amount > 0.005) {
      warnings.push(`本次为部分付款，账单剩余未付 ${(Number(bill.amount_residual) - amount).toFixed(2)}`);
    }
    return { data: one, warnings };
  }

  const warnings = [`采购单 ${po.name} 还没有供应商账单，本次付款记为预付款（未核销）`];
  const r = await createStandalonePayment({
    direction: '付款',
    partner_id: m2oId(po.partner_id) ? engineId(m2oId(po.partner_id)!) : '',
    amount: body.amount,
    currency: body.currency,
    pay_date: body.pay_date,
    ref_no: String(body.ref_no || ''),
    notes: [String(po.name), String(body.notes || '')].filter(Boolean).join(' '),
  });
  return { data: r.data, warnings: [...warnings, ...r.warnings] };
}

export async function deletePayment(rawId: string): Promise<WriteOutcome<{ id: string }>> {
  const id = parseOdooId(rawId);
  if (id == null) throw new BusinessError('该收付款不是本系统的单据');
  const rows = (await odooCallKw('account.payment', 'read', [[id]], {
    fields: ['state', 'name'],
  })) as Array<{ state: string; name: string }>;
  if (!rows.length) throw new BusinessError('收付款记录不存在');
  const pay = rows[0];

  // 已确认的付款单要先把核销取消，否则删除会破坏发票余额
  try {
    if (pay.state !== 'draft' && pay.state !== 'canceled') {
      await odooCallKw('account.payment', 'action_cancel', [[id]]);
    }
    await odooCallKw('account.payment', 'unlink', [[id]]);
    return { data: { id: rawId }, warnings: [] };
  } catch (err) {
    throw new BusinessError(
      `收款单 ${pay.name} 无法撤销（已核销到发票/账单）：${(err as Error).message?.slice(0, 120)}；` +
        '请在系统内对发票做退款或反向核销',
    );
  }
}
