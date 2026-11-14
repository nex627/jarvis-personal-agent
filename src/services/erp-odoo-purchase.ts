// HC-OWN ──────────────────────────────────────────────────────────────────
// 采购域：erp_purchase_orders / erp_purchase_order_lines → purchase.order / purchase.order.line
//
// 🔴 与本地模型的差异：
//   1. Odoo 的 PO 状态只有 draft / sent / to approve / purchase / cancel，
//      **没有「已入库 / 已完成」** —— 这两个是「收货进度」派生出来的，
//      所以状态只能读不能写（写状态写的是 Odoo 的真实状态：草稿/已确认/已取消）。
//   2. Odoo 19 的 purchase.order 没有 `notes` 字段（有 `note`，HTML）。
//      本地 `notes` → 写 `note`，读回用 htmlToText 还原纯文本。
//   3. 已付款金额本地是字段，Odoo 是「供应商账单的已核销额」派生 ⇒ 查 in_invoice 汇总。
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
  runWizardIfAny,
} from './erp-odoo.js';

export interface PurchaseOrderEngine {
  id: string;
  owner_user_id: string;
  order_no: string;
  partner_id: string;
  partner_name: string;
  order_date: string;
  expected_date: string;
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
    received_qty: number;
    unit: string;
    unit_price: number;
    amount: number;
  }>;
  updated_at: string;
  _source?: 'odoo';
}

const PO_FIELDS = [
  'id', 'name', 'partner_id', 'date_order', 'date_planned', 'currency_id',
  'amount_untaxed', 'amount_total', 'state', 'order_line', 'note', 'origin',
  'picking_ids', 'invoice_ids', 'user_id', 'partner_ref', 'create_date', 'write_date',
];

const PO_LINE_FIELDS = [
  'id', 'order_id', 'product_id', 'name', 'product_qty', 'qty_received',
  'price_unit', 'price_subtotal', 'product_uom_id', 'sequence', 'date_planned',
];

interface OdooPoLine {
  id: number;
  order_id?: [number, string] | false;
  product_id?: [number, string] | false;
  name?: string | false;
  product_qty?: number;
  qty_received?: number;
  price_unit?: number;
  price_subtotal?: number;
  product_uom_id?: [number, string] | false;
  sequence?: number;
  date_planned?: string | false;
}

async function loadPoLines(orderIds: number[]): Promise<Map<number, OdooPoLine[]>> {
  const out = new Map<number, OdooPoLine[]>();
  if (!orderIds.length) return out;
  const rows = (await odooCallKw('purchase.order.line', 'search_read',
    [[['order_id', 'in', orderIds]]],
    { fields: PO_LINE_FIELDS, limit: 5000, order: 'order_id, sequence, id' },
  )) as OdooPoLine[];
  for (const r of rows) {
    const oid = m2oId(r.order_id);
    if (oid == null) continue;
    if (!out.has(oid)) out.set(oid, []);
    out.get(oid)!.push(r);
  }
  return out;
}

/** 采购单已付金额：按「供应商账单」的已核销额汇总（invoice_origin = PO 单号）。 */
async function loadPaidByPoName(names: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (!names.length) return out;
  try {
    const bills = (await odooCallKw('account.move', 'search_read',
      [[['move_type', '=', 'in_invoice'], ['invoice_origin', 'in', names]]],
      { fields: ['id', 'invoice_origin', 'amount_total', 'amount_residual', 'state'], limit: 2000 },
    )) as Array<{
      id: number;
      invoice_origin?: string | false;
      amount_total?: number;
      amount_residual?: number;
      state: string;
    }>;
    for (const b of bills) {
      if (b.state !== 'posted') continue;
      const key = String(b.invoice_origin || '');
      const paid = Number(b.amount_total || 0) - Number(b.amount_residual || 0);
      out.set(key, Number(((out.get(key) || 0) + paid).toFixed(2)));
    }
  } catch (err) {
    logger.debug({ err: (err as Error).message?.slice(0, 80) }, '[erp-odoo] 汇总采购已付失败（忽略）');
  }
  return out;
}

/** 收货进度 → 本地采购单状态。 */
function poStatusOf(state: string, lines: OdooPoLine[]): string {
  if (state === 'cancel') return '已取消';
  if (state !== 'purchase') return '草稿';
  if (!lines.length) return '已确认';
  const all = lines.every((l) => Number(l.qty_received || 0) >= Number(l.product_qty || 0));
  const any = lines.some((l) => Number(l.qty_received || 0) > 0);
  if (all) return '已完成';
  if (any) return '已入库';
  return '已确认';
}

export function poToEngine(
  r: Record<string, unknown>,
  lines: OdooPoLine[],
  paid: number,
): PurchaseOrderEngine {
  const uid = m2oId(r.user_id);
  const mapped = lines.map((l) => {
    const pid = m2oId(l.product_id);
    return {
      id: engineId(l.id),
      product_id: pid ? engineId(pid) : '',
      product_name: String(l.name || '').split('\n')[0],
      qty: Number(l.product_qty || 0),
      received_qty: Number(l.qty_received || 0),
      unit: m2oName(l.product_uom_id) || '件',
      unit_price: Number(l.price_unit || 0),
      amount: Number(l.price_subtotal || 0),
    };
  });
  return {
    id: engineId(Number(r.id)),
    owner_user_id: uid ? hcUserIdOf(uid) : '',
    order_no: String(r.name || ''),
    partner_id: m2oId(r.partner_id) ? engineId(m2oId(r.partner_id)!) : '',
    partner_name: m2oName(r.partner_id),
    order_date: String(r.date_order || '').slice(0, 10),
    expected_date: String(r.date_planned || '').slice(0, 10),
    currency: m2oName(r.currency_id) || 'CNY',
    status: poStatusOf(String(r.state || ''), lines),
    total_amount: Number(r.amount_untaxed || 0),
    paid_amount: paid,
    notes: htmlToText(r.note),
    tags: [],
    pool: uid ? 'private' : 'public',
    line_count: mapped.length,
    lines: mapped,
    updated_at: String(r.write_date || ''),
    _source: 'odoo',
  };
}

async function assemblePos(rows: Array<Record<string, unknown>>): Promise<PurchaseOrderEngine[]> {
  if (!rows.length) return [];
  const lineMap = await loadPoLines(rows.map((r) => Number(r.id)));
  const paidMap = await loadPaidByPoName(rows.map((r) => String(r.name || '')));
  return rows.map((r) => poToEngine(r, lineMap.get(Number(r.id)) || [], paidMap.get(String(r.name || '')) || 0));
}

export async function listPurchaseOrders(opts: {
  q?: string;
  status?: string;
  pool?: string;
  limit?: number;
} = {}): Promise<PurchaseOrderEngine[]> {
  const domain: unknown[] = [];
  if (opts.q) domain.push('|', ['name', 'ilike', opts.q], ['partner_id.name', 'ilike', opts.q]);
  if (opts.pool === 'public') domain.push(['user_id', '=', false]);
  else if (opts.pool === 'private') domain.push(['user_id', '!=', false]);

  const rows = (await odooCallKw('purchase.order', 'search_read', [domain], {
    fields: PO_FIELDS, limit: opts.limit ?? 500, order: 'id desc',
  })) as Array<Record<string, unknown>>;
  const pos = await assemblePos(rows);
  return opts.status ? pos.filter((p) => p.status === opts.status) : pos;
}

export async function readPurchaseOrderEngine(id: number): Promise<PurchaseOrderEngine> {
  const rows = (await odooCallKw('purchase.order', 'read', [[id]], {
    fields: PO_FIELDS,
  })) as Array<Record<string, unknown>>;
  if (!rows.length) throw new BusinessError('采购单不存在或已删除');
  const [one] = await assemblePos(rows);
  return one;
}

async function poLinesToCommands(
  lines: unknown,
  warnings: string[],
  defaultPlanned: string,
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
      product_qty: qty,
      price_unit: Number(l.unit_price ?? 0),
      sequence: seq,
    };
    if (defaultPlanned) vals.date_planned = `${defaultPlanned} 00:00:00`;
    seq += 10;
    const pid = parseOdooId(String(l.product_id || ''));
    if (pid != null) {
      // 模板 id → 变体 id（采购行同样是 product.product）
      vals.product_id = (await resolveVariantOfTemplate(pid)) ?? pid;
      const uomId = await resolveUomId(String(l.unit || ''));
      if (uomId) vals.product_uom_id = uomId;
    } else {
      warnings.push(`行「${name}」没有选择产品，采购单必须有产品或无法入库`);
    }
    cmds.push([0, 0, vals]);
  }
  return cmds;
}

async function poValsFromBody(
  body: Record<string, unknown>,
  warnings: string[],
  currentName = '',
): Promise<Record<string, unknown>> {
  const vals: Record<string, unknown> = {};

  const pid = parseOdooId(String(body.partner_id || ''));
  if (pid == null) throw new BusinessError('请选择供应商（供应商需已在本系统建档）');
  // 本地会校验「必须是供应商」；Odoo 侧同样查 supplier_rank，避免把客户当供应商下单
  const p = (await odooCallKw('res.partner', 'read', [[pid]], {
    fields: ['name', 'supplier_rank'],
  })) as Array<{ name: string; supplier_rank?: number }>;
  if (!p.length) throw new BusinessError('供应商不存在');
  if (Number(p[0].supplier_rank || 0) <= 0) {
    throw new BusinessError(`「${p[0].name}」不是供应商（请先在往来单位里把类型改为供应商）`);
  }
  vals.partner_id = pid;

  const orderDate = String(body.order_date || '').trim();
  if (!orderDate) throw new BusinessError('下单日期必填');
  vals.date_order = `${orderDate.slice(0, 10)} 00:00:00`;

  if (body.expected_date !== undefined) {
    const d = String(body.expected_date || '').trim();
    vals.date_planned = d ? `${d.slice(0, 10)} 00:00:00` : false;
  }
  if (body.currency !== undefined && String(body.currency || '').trim()) {
    const cid = await resolveCurrencyId(String(body.currency));
    if (cid) vals.currency_id = cid;
    else warnings.push(`币种「${body.currency}」未启用，按本位币`);
  }
  if (body.notes !== undefined) vals.note = String(body.notes || '').trim();

  const wantNo = String(body.order_no || '').trim();
  if (wantNo && wantNo !== currentName) {
    vals.partner_ref = wantNo;
    warnings.push(`单号由系统自动生成；原单号「${wantNo}」已存入供应商参考号`);
  }
  if (body.tags !== undefined && Array.isArray(body.tags) && body.tags.length) {
    warnings.push('采购单标签在 Odoo 无对应字段，未保存');
  }
  return vals;
}

export async function createPurchaseOrder(
  body: Record<string, unknown>,
): Promise<WriteOutcome<PurchaseOrderEngine>> {
  const wantStatus = String(body.status || '草稿').trim();
  if (['已入库', '已完成'].includes(wantStatus)) {
    throw new BusinessError(`新建采购单不能直接是「${wantStatus}」；入库请在采购单上点收货`);
  }
  const warnings: string[] = [];
  const vals = await poValsFromBody(body, warnings);
  const planned = String(body.expected_date || '').slice(0, 10);
  const lineCmds = await poLinesToCommands(body.lines, warnings, planned);
  if (!lineCmds.length) throw new BusinessError('采购单至少需要一行明细');
  vals.order_line = lineCmds;

  const id = (await odooCallKw('purchase.order', 'create', [vals])) as number;
  if (wantStatus === '已确认') {
    await odooCallKw('purchase.order', 'button_confirm', [[id]]);
    const st = (await odooCallKw('purchase.order', 'read', [[id]], {
      fields: ['state'],
    })) as Array<{ state: string }>;
    if (st[0]?.state !== 'purchase') {
      warnings.push('采购单已保存，但确认动作未生效（当前仍为询价单）');
    }
  } else if (wantStatus === '已取消') {
    await odooCallKw('purchase.order', 'button_cancel', [[id]]);
  }
  logger.info({ id, partner: vals.partner_id }, '[erp-odoo] purchase order created');
  return { data: await readPurchaseOrderEngine(id), warnings };
}

export async function updatePurchaseOrder(
  rawId: string,
  body: Record<string, unknown>,
): Promise<WriteOutcome<PurchaseOrderEngine>> {
  const id = parseOdooId(rawId);
  if (id == null) throw new BusinessError('该采购单不是本系统的单据，无法修改（请刷新列表）');

  const cur = (await odooCallKw('purchase.order', 'read', [[id]], {
    fields: ['state', 'name'],
  })) as Array<{ state: string; name: string }>;
  if (!cur.length) throw new BusinessError('采购单不存在或已删除');
  const state = cur[0].state;
  if (state === 'cancel') throw new BusinessError('采购单已取消，不能再修改');

  const warnings: string[] = [];
  const vals = await poValsFromBody(body, warnings, cur[0].name);

  if (body.lines !== undefined) {
    const existing = (await odooCallKw('purchase.order.line', 'search_read',
      [[['order_id', '=', id]]], { fields: PO_LINE_FIELDS, limit: 500, order: 'sequence, id' },
    )) as OdooPoLine[];
    const next = (Array.isArray(body.lines) ? body.lines : []) as Array<Record<string, unknown>>;
    if (!poLinesUnchanged(existing, next)) {
      if (existing.some((l) => Number(l.qty_received || 0) > 0)) {
        throw new BusinessError('该采购单已有入库数量，明细不能再修改（会与已入库流水冲突）');
      }
      const lineCmds = await poLinesToCommands(next, warnings, String(body.expected_date || '').slice(0, 10));
      vals.order_line = [...existing.map((l) => [2, l.id, 0]), ...lineCmds];
    }
  }

  const wantStatus = String(body.status || '').trim();
  if (wantStatus === '已确认' && state !== 'purchase') {
    await odooCallKw('purchase.order', 'button_confirm', [[id]]);
  } else if (wantStatus === '已取消' && state !== 'cancel') {
    await odooCallKw('purchase.order', 'button_cancel', [[id]]);
  } else if (wantStatus === '已入库' || wantStatus === '已完成') {
    warnings.push(`「${wantStatus}」由收货进度决定（在采购单上点收货），不能手工设置`);
  }

  if (Object.keys(vals).length) await odooCallKw('purchase.order', 'write', [[id], vals]);
  return { data: await readPurchaseOrderEngine(id), warnings };
}

function poLinesUnchanged(existing: OdooPoLine[], next: Array<Record<string, unknown>>): boolean {
  const a = existing.filter((l) => Number(l.product_qty || 0) > 0);
  const b = next.filter((l) => Number(l?.qty ?? 0) > 0);
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i];
    const y = b[i];
    if ((m2oId(x.product_id) ?? null) !== (parseOdooId(String(y.product_id || '')) ?? null)) return false;
    if (String(x.name || '').split('\n')[0] !== String(y.product_name || '').trim()) return false;
    if (Number(x.product_qty || 0) !== Number(y.qty || 0)) return false;
    if (Number(x.price_unit || 0) !== Number(y.unit_price || 0)) return false;
  }
  return true;
}

export async function deletePurchaseOrder(
  rawId: string,
): Promise<WriteOutcome<{ id: string; cancelled: boolean }>> {
  const id = parseOdooId(rawId);
  if (id == null) throw new BusinessError('该采购单不是本系统的单据，无法删除（请刷新列表）');

  const rows = (await odooCallKw('purchase.order', 'read', [[id]], {
    fields: ['state', 'name', 'picking_ids', 'invoice_ids'],
  })) as Array<{ state: string; name: string; picking_ids: number[]; invoice_ids: number[] }>;
  if (!rows.length) throw new BusinessError('采购单不存在');
  const po = rows[0];

  if (po.picking_ids?.length) {
    const picks = (await odooCallKw('stock.picking', 'read', [po.picking_ids], {
      fields: ['id', 'state'],
    })) as Array<{ id: number; state: string }>;
    if (picks.some((p) => p.state === 'done')) {
      throw new BusinessError(`采购单 ${po.name} 已有入库单，不能删除（库存已增加）`);
    }
  }
  if (po.invoice_ids?.length) {
    throw new BusinessError(`采购单 ${po.name} 已关联供应商账单，不能删除`);
  }

  if (po.state !== 'cancel') await odooCallKw('purchase.order', 'button_cancel', [[id]]);
  try {
    await odooCallKw('purchase.order', 'unlink', [[id]]);
    return { data: { id: rawId, cancelled: false }, warnings: [] };
  } catch (err) {
    logger.warn({ id, err: (err as Error).message?.slice(0, 120) }, '[erp-odoo] PO unlink failed');
    return {
      data: { id: rawId, cancelled: true },
      warnings: [`采购单未能删除（${(err as Error).message?.slice(0, 60)}），已取消`],
    };
  }
}

export async function claimPurchaseOrder(
  rawId: string,
  uid: number | null,
): Promise<WriteOutcome<{ id: string }>> {
  const id = parseOdooId(rawId);
  if (id == null) throw new BusinessError('该采购单不是本系统的单据');
  if (uid == null) throw new BusinessError('当前账号还没有对应的 ERP 账号，无法认领');
  await odooCallKw('purchase.order', 'write', [[id], { user_id: uid }]);
  return { data: { id: rawId }, warnings: [] };
}

export async function releasePurchaseOrder(rawId: string): Promise<WriteOutcome<{ id: string }>> {
  const id = parseOdooId(rawId);
  if (id == null) throw new BusinessError('该采购单不是本系统的单据');
  await odooCallKw('purchase.order', 'write', [[id], { user_id: false }]);
  return { data: { id: rawId }, warnings: [] };
}

/**
 * 采购收货：把该单的入库单按数量确认。
 *
 * body.lines 可选 `[{ line_id: 'odoo:<采购行id>', qty }]` 做部分收货；
 * 不传则「剩余数量全收」。部分收货会由 Odoo 生成欠单（backorder）。
 */
export async function receivePurchaseOrder(
  rawId: string,
  body: Record<string, unknown>,
): Promise<WriteOutcome<PurchaseOrderEngine>> {
  const id = parseOdooId(rawId);
  if (id == null) throw new BusinessError('该采购单不是本系统的单据，无法收货（请刷新列表）');

  const rows = (await odooCallKw('purchase.order', 'read', [[id]], {
    fields: ['state', 'name', 'picking_ids'],
  })) as Array<{ state: string; name: string; picking_ids: number[] }>;
  if (!rows.length) throw new BusinessError('采购单不存在');
  const po = rows[0];
  if (po.state === 'cancel') throw new BusinessError('采购单已取消，不能收货');
  if (po.state !== 'purchase') {
    throw new BusinessError('采购单还没确认（仍为询价单），不能收货；请先把状态改为已确认');
  }
  if (!po.picking_ids?.length) {
    throw new BusinessError(`采购单 ${po.name} 没有入库单（可能产品为非库存型），无法收货`);
  }

  const picks = (await odooCallKw('stock.picking', 'read', [po.picking_ids], {
    fields: ['id', 'name', 'state', 'move_ids'],
  })) as Array<{ id: number; name: string; state: string; move_ids: number[] }>;
  const open = picks.filter((p) => !['done', 'cancel'].includes(p.state));
  if (!open.length) throw new BusinessError(`采购单 ${po.name} 已全部入库，不能重复收货`);

  const wanted = new Map<number, number>();
  for (const raw of Array.isArray(body.lines) ? (body.lines as Array<Record<string, unknown>>) : []) {
    const lid = parseOdooId(String(raw?.line_id || ''));
    if (lid != null) wanted.set(lid, Number(raw?.qty ?? 0));
  }
  const moveDate = String(body.move_date || '').trim().slice(0, 10) || todayStr();

  const warnings: string[] = [];
  let receivedAny = false;
  for (const p of open) {
    const moves = (await odooCallKw('stock.move', 'read', [p.move_ids], {
      fields: ['id', 'product_uom_qty', 'quantity', 'purchase_line_id'],
    })) as Array<{
      id: number;
      product_uom_qty: number;
      quantity: number;
      purchase_line_id?: [number, string] | false;
    }>;
    for (const m of moves) {
      const polId = m2oId(m.purchase_line_id);
      const ordered = Number(m.product_uom_qty || 0);
      const qty = wanted.size ? Math.max(0, Math.min(wanted.get(polId ?? -1) ?? 0, ordered)) : ordered;
      await odooCallKw('stock.move', 'write', [[m.id], {
        quantity: qty,
        picked: qty > 0,
      }]);
      if (qty > 0) receivedAny = true;
    }
    await odooCallKw('stock.picking', 'write', [[p.id], {
      scheduled_date: `${moveDate} 00:00:00`,
    }]);
    const res = await odooCallKw('stock.picking', 'button_validate', [[p.id]]);
    await runWizardIfAny(res, { activeModel: 'stock.picking', activeIds: [p.id] });
    const after = (await odooCallKw('stock.picking', 'read', [[p.id]], {
      fields: ['state'],
    })) as Array<{ state: string }>;
    if (after[0]?.state !== 'done') {
      warnings.push(`入库单 ${p.name} 未完成（当前状态 ${after[0]?.state}），请到系统内检查`);
    }
  }
  if (!receivedAny) throw new BusinessError('没有可收货的数量（请检查填写的收货数量）');

  const engine = await readPurchaseOrderEngine(id);
  if (engine.status === '已入库') {
    warnings.push('本次为部分收货，剩余数量已生成欠单（可在系统中的入库单里继续收货）');
  }
  return { data: engine, warnings };
}
