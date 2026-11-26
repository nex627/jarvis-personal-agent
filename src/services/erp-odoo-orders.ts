// HC-OWN ──────────────────────────────────────────────────────────────────
// 销售订单域：erp_orders / erp_order_lines → sale.order / sale.order.line
//
// 🔴 与本地模型的根本差异（决定了下面的所有取舍）：
//   1. 本地「报价单」与「销售订单」是**两张表**；Odoo 只有一张 sale.order，
//      靠 state 区分：draft/sent = 报价，sale = 已确认订单，cancel = 已作废。
//      ⇒ 报价页只读 draft/sent/cancel，订单页只读 sale/cancel（互不重叠）。
//   2. 本地订单状态有 6 个（草稿/已确认/生产中/已发货/已完成/已取消），
//      Odoo 只有 4 个 state（而且**没有 done**）。其余靠派生：
//        · 已发货 ← delivery_status ∈ (partial, started, full)
//        · 生产中 ← 存在进行中的生产工单（mrp.production）
//        · 已完成 —— Odoo 没有对应状态，不伪造（派生不出就显示已发货）
//   3. 本地「新建订单」默认草稿。但草稿在 Odoo 里就是报价单，建成草稿会从订单页
//      消失（用户以为没保存）⇒ 订单页新建即视为「已确认」，并明确告知。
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
  asTags,
  todayStr,
  resolvePricelistId,
  resolveIncotermId,
  resolveUomId,
  resolveVariantOfTemplate,
  ensureFreightProduct,
  loadIncotermCodes,
  runWizardIfAny,
  type OdooSoRow,
} from './erp-odoo.js';

export interface OrderEngine {
  id: string;
  owner_user_id: string;
  order_no: string;
  partner_id: string;
  partner_name: string;
  order_date: string;
  delivery_date: string;
  incoterm: string;
  currency: string;
  status: string;
  total_amount: number;
  notes: string;
  tags: string[];
  pool: 'public' | 'private';
  line_count: number;
  lines: Array<{
    id: string;
    product_id: string;
    product_name: string;
    qty: number;
    qty_delivered: number;
    unit: string;
    unit_price: number;
    amount: number;
  }>;
  updated_at: string;
  _source?: 'odoo';
}

const ORDER_FIELDS = [
  'id', 'name', 'partner_id', 'date_order', 'commitment_date', 'incoterm',
  'currency_id', 'note', 'state', 'delivery_status', 'invoice_status',
  'amount_untaxed', 'amount_total', 'order_line', 'picking_ids', 'user_id',
  'client_order_ref', 'create_date', 'write_date',
];

const ORDER_LINE_FIELDS = [
  'id', 'order_id', 'product_id', 'name', 'product_uom_qty', 'qty_delivered',
  'price_unit', 'price_subtotal', 'product_uom_id', 'sequence',
];

interface OdooOrderLine {
  id: number;
  order_id?: [number, string] | false;
  product_id?: [number, string] | false;
  name?: string | false;
  product_uom_qty?: number;
  qty_delivered?: number;
  price_unit?: number;
  price_subtotal?: number;
  product_uom_id?: [number, string] | false;
  sequence?: number;
}

/** 批量读订单行，按订单分组。 */
async function loadOrderLines(orderIds: number[]): Promise<Map<number, OdooOrderLine[]>> {
  const out = new Map<number, OdooOrderLine[]>();
  if (!orderIds.length) return out;
  const rows = (await odooCallKw('sale.order.line', 'search_read',
    [[['order_id', 'in', orderIds]]],
    { fields: ORDER_LINE_FIELDS, limit: 5000, order: 'order_id, sequence, id' },
  )) as OdooOrderLine[];
  for (const r of rows) {
    const oid = m2oId(r.order_id);
    if (oid == null) continue;
    if (!out.has(oid)) out.set(oid, []);
    out.get(oid)!.push(r);
  }
  return out;
}

/**
 * 是否存在「进行中的生产工单」→ 订单显示「生产中」。
 * mrp 模块没装或字段不可读时静默降级（不能因为这个让整个订单列表 502）。
 */
async function loadProducingOrderIds(orderLineIds: number[]): Promise<Set<number>> {
  const out = new Set<number>();
  if (!orderLineIds.length) return out;
  try {
    const rows = (await odooCallKw('mrp.production', 'search_read',
      [[['sale_line_id', 'in', orderLineIds], ['state', 'in', ['confirmed', 'progress', 'to_close']]]],
      { fields: ['id', 'sale_line_id'], limit: 2000 },
    )) as Array<{ id: number; sale_line_id?: [number, string] | false }>;
    for (const r of rows) {
      const lid = m2oId(r.sale_line_id);
      if (lid != null) out.add(lid);
    }
  } catch (err) {
    logger.debug({ err: (err as Error).message?.slice(0, 80) }, '[erp-odoo] 读生产工单失败（忽略）');
  }
  return out;
}

/** Odoo 状态 + 发货进度 + 生产工单 → 本地订单状态。 */
function orderStatusOf(state: string, deliveryStatus: string, producing: boolean): string {
  if (state === 'cancel') return '已取消';
  if (state === 'draft' || state === 'sent') return '草稿';
  if (deliveryStatus === 'full' || deliveryStatus === 'partial' || deliveryStatus === 'started') {
    return '已发货';
  }
  if (producing) return '生产中';
  return '已确认';
}

export function soToOrder(
  r: OdooSoRow & { delivery_status?: string; commitment_date?: string | false },
  lines: OdooOrderLine[],
  incotermCode: string,
  producing: boolean,
): OrderEngine {
  const uid = m2oId(r.user_id);
  const mapped = lines.map((l) => {
    const pid = m2oId(l.product_id);
    return {
      id: engineId(l.id),
      product_id: pid ? engineId(pid) : '',
      product_name: String(l.name || '').split('\n')[0],
      qty: Number(l.product_uom_qty || 0),
      qty_delivered: Number(l.qty_delivered || 0),
      unit: m2oName(l.product_uom_id) || '件',
      unit_price: Number(l.price_unit || 0),
      amount: Number(l.price_subtotal || 0),
    };
  });
  return {
    id: engineId(r.id),
    owner_user_id: uid ? hcUserIdOf(uid) : '',
    order_no: r.name,
    partner_id: m2oId(r.partner_id) ? engineId(m2oId(r.partner_id)!) : '',
    partner_name: m2oName(r.partner_id),
    order_date: String(r.date_order || '').slice(0, 10),
    delivery_date: String(r.commitment_date || '').slice(0, 10),
    incoterm: incotermCode,
    currency: m2oName(r.currency_id) || 'CNY',
    status: orderStatusOf(r.state, String((r as { delivery_status?: string }).delivery_status || ''), producing),
    total_amount: Number(r.amount_untaxed || 0),
    notes: htmlToText(r.note),
    tags: [],
    pool: uid ? 'private' : 'public',
    line_count: mapped.length,
    lines: mapped,
    updated_at: r.write_date || '',
    _source: 'odoo',
  };
}

/** 批量把 sale.order 行拼成引擎形状（列表用，一次把行/incoterm/生产单查全）。 */
async function assembleOrders(rows: Array<OdooSoRow & { delivery_status?: string }>): Promise<OrderEngine[]> {
  if (!rows.length) return [];
  const lineMap = await loadOrderLines(rows.map((r) => r.id));
  const incotermCodes = await loadIncotermCodes(
    rows.map((r) => m2oId(r.incoterm)).filter((x): x is number => x != null),
  );
  const allLineIds: number[] = [];
  for (const lines of lineMap.values()) for (const l of lines) allLineIds.push(l.id);
  const producingLineIds = await loadProducingOrderIds(allLineIds);
  return rows.map((r) => {
    const lines = lineMap.get(r.id) || [];
    const iid = m2oId(r.incoterm);
    const producing = lines.some((l) => producingLineIds.has(l.id));
    return soToOrder(r, lines, iid ? incotermCodes.get(iid) || '' : '', producing);
  });
}

/** 订单列表：只含已确认 / 已发货 / 已取消（草稿与已发送属于报价单，见文件头）。 */
export async function listOrders(opts: {
  q?: string;
  status?: string;
  pool?: string;
  limit?: number;
} = {}): Promise<OrderEngine[]> {
  const domain: unknown[] = [['state', 'in', ['sale', 'cancel']]];
  if (opts.q) {
    domain.push('|', ['name', 'ilike', opts.q], ['partner_id.name', 'ilike', opts.q]);
  }
  if (opts.pool === 'public') domain.push(['user_id', '=', false]);
  else if (opts.pool === 'private') domain.push(['user_id', '!=', false]);

  const rows = (await odooCallKw('sale.order', 'search_read', [domain], {
    fields: ORDER_FIELDS, limit: opts.limit ?? 500, order: 'id desc',
  })) as Array<OdooSoRow & { delivery_status?: string }>;

  let orders = await assembleOrders(rows);
  // 状态是派生的（Odoo 里没有这些状态字段），只能在内存里筛
  if (opts.status) orders = orders.filter((o) => o.status === opts.status);
  return orders;
}

export async function readOrderEngine(id: number): Promise<OrderEngine> {
  const rows = (await odooCallKw('sale.order', 'read', [[id]], {
    fields: ORDER_FIELDS,
  })) as Array<OdooSoRow & { delivery_status?: string }>;
  if (!rows.length) throw new BusinessError('订单不存在或已删除');
  const [one] = await assembleOrders(rows);
  return one;
}

// ── 出库单（stock.picking）─────────────────────────────────────────────────
// docs/171 B2：订单详情的「出库」页签此前显示的是船期（trade_shipments 的
//   提单/ETD/ETA），真正的仓库交货单一直没有入口。这里按 sale.order 读它的
//   stock.picking，页签语义才和名字对得上。
//
// 🔴 本库实测（2026-11-25）：
//   1. `stock.picking` **没有** `carrier_id` / `tracking_ref`（delivery 模块未装）⇒
//      承运商只能来自船务页签的 trade_shipments.carrier，两处不能混。
//   2. `stock.move.name` 是计算字段，`read` 会报 `Invalid field 'name'` ⇒
//      产品名只能取 `product_id` 的显示名。

export interface OrderPickingMove {
  product: string;
  demand: number;
  done: number;
  unit: string;
}

export interface OrderPicking {
  id: string;
  name: string;
  state: string;
  state_label: string;
  scheduled_date: string;
  date_done: string;
  origin: string;
  picking_type: string;
  qty_demand: number;
  qty_done: number;
  moves: OrderPickingMove[];
  _source: 'odoo';
}

/** 与 `erp-odoo-mfg.ts` 的 `PICK_STATE_LABEL` 同一张表（那张未导出，这里保持字面一致）。 */
const PICK_STATE_LABEL: Record<string, string> = {
  draft: '草稿',
  waiting: '等待',
  confirmed: '待处理',
  assigned: '已就绪',
  done: '已完成',
  cancel: '已取消',
};

/** Odoo datetime（UTC，`2026-11-05 08:30:00`）→ 日粒度 */
function dayOf(v: unknown): string {
  return typeof v === 'string' && v ? v.slice(0, 10) : '';
}

/**
 * 某张销售订单对应的出库单（含明细行）。
 *
 * 域：`sale_id = <so>` **或** `origin = <单号>` —— 部分单据（老数据/手工建单）
 * 没有回填 sale_id，只有 origin；两个都认才不会漏。
 * `state=cancel` 不列：作废的交货单不是履约事实。
 */
export async function listOrderPickings(odooId: number): Promise<OrderPicking[]> {
  const soRows = (await odooCallKw('sale.order', 'read', [[odooId]], {
    fields: ['name'],
  })) as Array<{ name?: string }>;
  const soName = String(soRows[0]?.name || '');

  const domain: unknown[] = [
    '|',
    ['sale_id', '=', odooId],
    ['origin', '=', soName],
  ];
  domain.push(['state', '!=', 'cancel']);

  const rows = (await odooCallKw('stock.picking', 'search_read', [domain], {
    fields: [
      'id', 'name', 'state', 'scheduled_date', 'date_done',
      'origin', 'picking_type_id', 'move_ids',
    ],
    order: 'scheduled_date desc, id desc',
    limit: 100,
  })) as Array<Record<string, unknown>>;
  if (!rows.length) return [];

  // 明细：一次读完所有 move，避免 N+1
  const moveIds = rows.flatMap((r) =>
    Array.isArray(r.move_ids) ? (r.move_ids as number[]) : [],
  );
  const moveById = new Map<number, OrderPickingMove>();
  if (moveIds.length) {
    const moves = (await odooCallKw('stock.move', 'read', [moveIds], {
      fields: ['id', 'product_id', 'product_uom_qty', 'quantity', 'product_uom'],
    })) as Array<Record<string, unknown>>;
    for (const m of moves) {
      moveById.set(Number(m.id), {
        product: m2oName(m.product_id) || '（无产品）',
        demand: Number(m.product_uom_qty || 0),
        done: Number(m.quantity || 0),
        unit: m2oName(m.product_uom) || '',
      });
    }
  }

  return rows.map((r) => {
    const ids = Array.isArray(r.move_ids) ? (r.move_ids as number[]) : [];
    const moves = ids.map((id) => moveById.get(id)).filter((m): m is OrderPickingMove => !!m);
    const state = String(r.state || '');
    return {
      id: engineId(Number(r.id)),
      name: String(r.name || ''),
      state,
      state_label: PICK_STATE_LABEL[state] || state,
      scheduled_date: dayOf(r.scheduled_date),
      date_done: dayOf(r.date_done),
      origin: String(r.origin || ''),
      picking_type: m2oName(r.picking_type_id),
      qty_demand: moves.reduce((s, m) => s + m.demand, 0),
      qty_done: moves.reduce((s, m) => s + m.done, 0),
      moves,
      _source: 'odoo' as const,
    };
  });
}

/** 订单行 → sale.order.line 命令。 */
async function orderLinesToCommands(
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
      product_uom_qty: qty,
      price_unit: Number(l.unit_price ?? 0),
      sequence: seq,
    };
    seq += 10;
    const pid = parseOdooId(String(l.product_id || ''));
    if (pid != null) {
      // 模板 id → 变体 id（前端主键是 template，订单行要 product.product）
      const vid = (await resolveVariantOfTemplate(pid)) ?? pid;
      vals.product_id = vid;
      const uomId = await resolveUomId(String(l.unit || ''));
      if (uomId) vals.product_uom_id = uomId;
    } else if (String(l.unit || '').trim()) {
      // 纯文字行也挂服务产品，否则无法确认/发货（见 erp-odoo.ts ensureFreightProduct）
      const svc = await ensureFreightProduct();
      if (svc) vals.product_id = svc;
      const uomId = await resolveUomId(String(l.unit || ''));
      if (uomId) vals.product_uom_id = uomId;
      else warnings.push(`行「${name}」没有产品，且单位「${l.unit}」不存在，可能保存失败`);
    }
    cmds.push([0, 0, vals]);
  }
  return cmds;
}

/** 订单头公共 vals。`currentName` 用于编辑：单号与系统单号相同时不该反复覆盖客户参考号。 */
async function orderValsFromBody(
  body: Record<string, unknown>,
  warnings: string[],
  currentName = '',
  /**
   * 是否允许写价目表。
   *
   * 🔴 已确认（state=sale）的订单**不能改价目表** —— Odoo 会直接抛
   *    `UserError: 您不能更改已确认订单的价格表！`，整单保存失败。
   *    实测：前端「只改备注」也会把 currency 一起提交，于是保存被拒。
   *    ⇒ 编辑路径要按状态传 false，并在币种真变了时明说「不能改」。
   */
  allowPricelist = true,
): Promise<Record<string, unknown>> {
  const vals: Record<string, unknown> = {};

  const pid = parseOdooId(String(body.partner_id || ''));
  if (pid == null) throw new BusinessError('请选择客户（客户需已在本系统建档）');
  vals.partner_id = pid;

  // 🔴 2026-11-07：建单写真实负责人（同 createQuotation 的口径）。
  //    Odoo 的 user_id 是整数 uid，前端/路由传 `owner_uid`（由 crm_user_map 翻译）。
  const ownerUid = Number(body.owner_uid ?? 0);
  if (Number.isFinite(ownerUid) && ownerUid > 0) vals.user_id = ownerUid;

  const orderDate = String(body.order_date || '').trim();
  if (!orderDate) throw new BusinessError('订单日期必填');
  vals.date_order = `${orderDate.slice(0, 10)} 00:00:00`;

  if (body.delivery_date !== undefined) {
    const d = String(body.delivery_date || '').trim();
    vals.commitment_date = d ? `${d.slice(0, 10)} 00:00:00` : false;
  }
  if (body.incoterm !== undefined) {
    const iid = await resolveIncotermId(String(body.incoterm || ''));
    if (iid) vals.incoterm = iid;
    else if (String(body.incoterm || '').trim()) {
      warnings.push(`贸易术语「${body.incoterm}」不是标准 Incoterms（EXW/FOB/CIF…），未保存`);
    }
  }
  if (body.currency !== undefined && String(body.currency || '').trim()) {
    // 🔴 sale.order.currency_id 是 readonly（由价目表派生），写它不报错但无效。
    //    实测：传 CNY 建单，订单仍是 USD（默认价目表），卡片显示 $ 而剧本期望 ¥。
    if (!allowPricelist) {
      warnings.push('已确认订单不能改币种/价目表（会重算全部行价），未保存');
    } else {
      const plid = await resolvePricelistId(String(body.currency));
      if (plid) vals.pricelist_id = plid;
      else warnings.push(`币种「${body.currency}」未启用，按默认价目表`);
    }
  }
  if (body.notes !== undefined) vals.note = String(body.notes || '').trim();

  // 单号：Odoo 自动流水（S00001…），本地单号只能存进「客户参考号」
  const wantNo = String(body.order_no || '').trim();
  if (wantNo && wantNo !== currentName) {
    vals.client_order_ref = wantNo;
    warnings.push(`单号由系统自动生成；原单号「${wantNo}」已存入客户参考号（Odoo 里可检索）`);
  }
  if (body.tags !== undefined && asTags(body.tags).length) {
    warnings.push('订单标签在 Odoo 无对应字段，未保存');
  }
  return vals;
}

/** 只允许的初始状态（与本地 ERP_ORDER_MANUAL_STATUSES 对齐，但草稿=报价，见文件头）。 */
const ORDER_INITIAL_STATUSES = ['已确认', '已取消'];

export async function createOrder(
  body: Record<string, unknown>,
): Promise<WriteOutcome<OrderEngine>> {
  const wantStatus = String(body.status || '已确认').trim();
  if (!ORDER_INITIAL_STATUSES.includes(wantStatus)) {
    throw new BusinessError(
      `订单初始状态不能是「${wantStatus}」；新建即为已确认（草稿请用报价单，发货请在订单上点发货）`,
    );
  }
  const warnings: string[] = [];
  const vals = await orderValsFromBody(body, warnings);
  const lineCmds = await orderLinesToCommands(body.lines, warnings);
  if (lineCmds.length) vals.order_line = lineCmds;
  else warnings.push('订单没有明细行（保存后可在订单详情里补）');

  const id = (await odooCallKw('sale.order', 'create', [vals])) as number;
  if (wantStatus === '已确认') {
    await odooCallKw('sale.order', 'action_confirm', [[id]]);
    const st = (await odooCallKw('sale.order', 'read', [[id]], { fields: ['state'] })) as Array<{ state: string }>;
    if (st[0]?.state !== 'sale') {
      warnings.push('订单已保存，但确认动作未生效（请检查库存/客户设置），当前仍为草稿');
    }
  } else {
    await odooCallKw('sale.order', 'action_cancel', [[id]]);
  }
  logger.info({ id, partner: vals.partner_id }, '[erp-odoo] order created');
  return { data: await readOrderEngine(id), warnings };
}

export async function updateOrder(
  rawId: string,
  body: Record<string, unknown>,
): Promise<WriteOutcome<OrderEngine>> {
  const id = parseOdooId(rawId);
  if (id == null) throw new BusinessError('该订单不是本系统的单据，无法修改（请刷新列表）');

  const cur = (await odooCallKw('sale.order', 'read', [[id]], {
    fields: ['state', 'delivery_status', 'name'],
  })) as Array<{ state: string; delivery_status?: string; name: string }>;
  if (!cur.length) throw new BusinessError('订单不存在或已删除');
  const state = cur[0].state;
  const delivered = ['partial', 'started', 'full'].includes(String(cur[0].delivery_status || ''));

  const warnings: string[] = [];
  // 已确认的订单不能改价目表（Odoo 直接拒），编辑路径按状态放开/关闭
  const vals = await orderValsFromBody(body, warnings, cur[0].name, state !== 'sale');

  // 明细：前端保存时提交的是**整张单**（不是差量），所以不能「带 lines 就拒绝」，
  // 必须先判有没有真改过 —— 否则连改个备注都会被拦下（本地版踩过同样的坑）。
  if (body.lines !== undefined) {
    const existing = (await odooCallKw('sale.order.line', 'search_read',
      [[['order_id', '=', id]]], { fields: ORDER_LINE_FIELDS, limit: 500, order: 'sequence, id' },
    )) as OdooOrderLine[];
    const next = (Array.isArray(body.lines) ? body.lines : []) as Array<Record<string, unknown>>;
    if (!linesUnchanged(existing, next)) {
      if (delivered) {
        throw new BusinessError(
          `订单 ${cur[0].name} 已发货，明细不能再修改（改动不会追溯已产生的出库流水）`,
        );
      }
      const lineCmds = await orderLinesToCommands(next, warnings);
      vals.order_line = [...existing.map((l) => [2, l.id, 0]), ...lineCmds];
      if (state === 'sale') {
        warnings.push('已确认订单的明细已调整，系统会同步调整出库需求（请核对该订单的出库单）');
      }
    }
  }

  const wantStatus = body.status !== undefined ? String(body.status).trim() : '';
  if (wantStatus && wantStatus !== '草稿') {
    if (wantStatus === '已确认') {
      if (state === 'draft' || state === 'sent') {
        await odooCallKw('sale.order', 'action_confirm', [[id]]);
      }
    } else if (wantStatus === '已取消') {
      if (state !== 'cancel') {
        if (delivered) {
          throw new BusinessError('订单已发货，不能直接取消；请先处理退货/出库回滚');
        }
        await odooCallKw('sale.order', 'action_cancel', [[id]]);
      }
    } else if (wantStatus === '生产中') {
      warnings.push('「生产中」由生产工单驱动（投料/完工在系统内操作），订单本身不会手改为生产中');
    } else {
      warnings.push(`「${wantStatus}」由发货动作驱动（订单上点发货），不能手工设置`);
    }
  } else if (wantStatus === '草稿' && state === 'sale') {
    warnings.push('已确认订单不能退回草稿（Odoo 中草稿即报价单）；如需作废请选「已取消」');
  }

  if (Object.keys(vals).length) await odooCallKw('sale.order', 'write', [[id], vals]);
  return { data: await readOrderEngine(id), warnings };
}

/** 明细是否与库里一致（前端整体提交，必须比对而不是「有 lines 就当改动」）。 */
function linesUnchanged(
  existing: OdooOrderLine[],
  next: Array<Record<string, unknown>>,
): boolean {
  const a = existing.filter((l) => Number(l.product_uom_qty || 0) > 0);
  const b = next.filter((l) => Number(l?.qty ?? 0) > 0);
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i];
    const y = b[i];
    const xPid = m2oId(x.product_id);
    const yPid = parseOdooId(String(y.product_id || ''));
    if ((xPid ?? null) !== (yPid ?? null)) return false;
    if (String(x.name || '').split('\n')[0] !== String(y.product_name || '').trim()) return false;
    if (Number(x.product_uom_qty || 0) !== Number(y.qty || 0)) return false;
    if (Number(x.price_unit || 0) !== Number(y.unit_price || 0)) return false;
  }
  return true;
}

/**
 * 删除订单。
 * - 草稿/已取消：直接删（Odoo 允许）
 * - 已确认且未发货：先取消再删；删不掉就留作已取消（不假装删成功）
 * - 有任何已完成的出入库：拒绝（那是履约事实，删了库存账就断了）
 */
export async function deleteOrder(
  rawId: string,
): Promise<WriteOutcome<{ id: string; cancelled: boolean }>> {
  const id = parseOdooId(rawId);
  if (id == null) throw new BusinessError('该订单不是本系统的单据，无法删除（请刷新列表）');

  const rows = (await odooCallKw('sale.order', 'read', [[id]], {
    fields: ['state', 'name', 'picking_ids', 'delivery_status'],
  })) as Array<{ state: string; name: string; picking_ids: number[]; delivery_status?: string }>;
  if (!rows.length) throw new BusinessError('订单不存在');
  const so = rows[0];

  if (['partial', 'started', 'full'].includes(String(so.delivery_status || ''))) {
    throw new BusinessError(`订单 ${so.name} 已发货，不能删除（已有出库流水）；如需终止请走退货/取消流程`);
  }
  if (so.picking_ids?.length) {
    const picks = (await odooCallKw('stock.picking', 'read', [so.picking_ids], {
      fields: ['id', 'state'],
    })) as Array<{ id: number; state: string }>;
    if (picks.some((p) => p.state === 'done')) {
      throw new BusinessError(`订单 ${so.name} 已有完成的出入库单，不能删除`);
    }
  }

  if (so.state !== 'cancel') {
    await odooCallKw('sale.order', 'action_cancel', [[id]]);
  }
  try {
    await odooCallKw('sale.order', 'unlink', [[id]]);
    return { data: { id: rawId, cancelled: false }, warnings: [] };
  } catch (err) {
    logger.warn({ id, err: (err as Error).message?.slice(0, 120) }, '[erp-odoo] order unlink failed');
    return {
      data: { id: rawId, cancelled: true },
      warnings: [`订单未能删除（${(err as Error).message?.slice(0, 60)}），已置为「已取消」，不再出现在有效列表中`],
    };
  }
}

/** 认领：写 sale.order.user_id。 */
export async function claimOrder(
  rawId: string,
  hcUserId: string,
  uid: number | null,
): Promise<WriteOutcome<{ id: string }>> {
  const id = parseOdooId(rawId);
  if (id == null) throw new BusinessError('该订单不是本系统的单据');
  if (uid == null) throw new BusinessError('当前账号还没有对应的 ERP 账号，无法认领');
  await odooCallKw('sale.order', 'write', [[id], { user_id: uid }]);
  return { data: { id: rawId }, warnings: [] };
}

export async function releaseOrder(rawId: string): Promise<WriteOutcome<{ id: string }>> {
  const id = parseOdooId(rawId);
  if (id == null) throw new BusinessError('该订单不是本系统的单据');
  await odooCallKw('sale.order', 'write', [[id], { user_id: false }]);
  return { data: { id: rawId }, warnings: [] };
}

/**
 * 报价转订单：`action_confirm`（这才是「人点了转订单」的动作）。
 *
 * 🔴 为什么现在才做：报价已切 Odoo 而订单域没切时，转订单会在本地建单 ——
 *    造成「报价在 Odoo、订单在本地」的分裂，两边的金额/客户永远对不上。
 */
export async function confirmQuotation(
  rawId: string,
): Promise<WriteOutcome<{ orderId: string; orderNo: string }>> {
  const id = parseOdooId(rawId);
  if (id == null) throw new BusinessError('该报价单不是本系统的单据，无法转订单（请刷新列表）');
  const rows = (await odooCallKw('sale.order', 'read', [[id]], {
    fields: ['state', 'name', 'order_line'],
  })) as Array<{ state: string; name: string; order_line: number[] }>;
  if (!rows.length) throw new BusinessError('报价单不存在或已删除');
  const so = rows[0];
  if (so.state === 'sale') throw new BusinessError('该报价单已转订单，请勿重复转换');
  if (so.state === 'cancel') throw new BusinessError('该报价单已作废，不能转订单');

  const warnings: string[] = [];
  // 🔴 兼容改造前建的报价：纯文字行（运费/手工费）没有产品，
  //    action_confirm 会直接报「部分订单行缺少产品」。确认前先挂到服务产品上。
  const bareLines = (await odooCallKw('sale.order.line', 'search_read',
    [[['order_id', '=', id], ['product_id', '=', false]]],
    { fields: ['id', 'name', 'price_unit', 'product_uom_qty'], limit: 100 },
  )) as Array<{ id: number; name?: string | false }>;
  if (bareLines.length) {
    const svc = await ensureFreightProduct();
    if (!svc) {
      throw new BusinessError(
        '报价单里有纯文字行（无产品），无法转订单；请先给这些行选一个产品（可用服务类产品）',
      );
    }
    for (const l of bareLines) {
      await odooCallKw('sale.order.line', 'write', [[l.id], { product_id: svc }]);
    }
    warnings.push(
      `${bareLines.length} 行纯文字明细已挂到服务产品（Odoo 无法确认不带产品的订单行）`,
    );
  }

  await odooCallKw('sale.order', 'action_confirm', [[id]]);
  // 🔴 必须回读：action_confirm 可能返回 True 而单据被别的规则挡住（例如缺库存策略）
  const after = (await odooCallKw('sale.order', 'read', [[id]], {
    fields: ['state'],
  })) as Array<{ state: string }>;
  if (after[0]?.state !== 'sale') {
    throw new BusinessError('转订单未生效（单据仍为报价状态），请检查产品是否为「可销售」');
  }
  return { data: { orderId: engineId(id), orderNo: so.name }, warnings };
}

/**
 * 发货：把该订单的出库单全部按订单数量确认。
 *
 * 🔴 三个必须回读的点：
 *   1. `button_validate` 可能只返回一个向导（回单/立即调拨）⇒ 跑向导再读状态
 *   2. 部分数量会生成「欠单」，此时 picking 变 done 但还有后续单 ⇒ 不能报「全部发货」
 *   3. 库存不足时 Odoo 允许确认（负库存）⇒ 要如实提示，而不是假装成功
 */
export async function shipOrder(
  rawId: string,
  opts: { moveDate?: string } = {},
): Promise<WriteOutcome<{ shipped: number; pending: number }>> {
  const id = parseOdooId(rawId);
  if (id == null) throw new BusinessError('该订单不是本系统的单据，无法发货（请刷新列表）');

  const rows = (await odooCallKw('sale.order', 'read', [[id]], {
    fields: ['state', 'name', 'picking_ids', 'delivery_status'],
  })) as Array<{ state: string; name: string; picking_ids: number[]; delivery_status?: string }>;
  if (!rows.length) throw new BusinessError('订单不存在或已删除');
  const so = rows[0];
  if (so.state !== 'sale') {
    throw new BusinessError(`订单 ${so.name} 还未确认（当前为报价/已取消），不能发货`);
  }

  const warnings: string[] = [];
  if (!so.picking_ids?.length) {
    // 已全部发货时 Odoo 仍保留 picking_ids，所以这里通常意味着「没有可出库的单」
    throw new BusinessError(`订单 ${so.name} 没有可用的出库单（可能已全部发货或产品为非库存型）`);
  }

  const picks = (await odooCallKw('stock.picking', 'read', [so.picking_ids], {
    fields: ['id', 'name', 'state', 'move_ids'],
  })) as Array<{ id: number; name: string; state: string; move_ids: number[] }>;

  const open = picks.filter((p) => !['done', 'cancel'].includes(p.state));
  if (!open.length) throw new BusinessError(`订单 ${so.name} 已全部发货，不能重复出库`);

  let shipped = 0;
  for (const p of open) {
    // 按订单数量出库：把每条 move 的 quantity 拉满并标记 picked
    const moves = (await odooCallKw('stock.move', 'read', [p.move_ids], {
      fields: ['id', 'product_uom_qty', 'quantity'],
    })) as Array<{ id: number; product_uom_qty: number; quantity: number }>;
    for (const m of moves) {
      await odooCallKw('stock.move', 'write', [[m.id], {
        quantity: Number(m.product_uom_qty || 0),
        picked: true,
      }]);
    }
    if (opts.moveDate) {
      await odooCallKw('stock.picking', 'write', [[p.id], {
        scheduled_date: `${opts.moveDate.slice(0, 10)} 00:00:00`,
      }]);
    }
    const res = await odooCallKw('stock.picking', 'button_validate', [[p.id]]);
    await runWizardIfAny(res, { activeModel: 'stock.picking', activeIds: [p.id] });
    const after = (await odooCallKw('stock.picking', 'read', [[p.id]], {
      fields: ['state'],
    })) as Array<{ state: string }>;
    if (after[0]?.state === 'done') shipped += 1;
    else warnings.push(`出库单 ${p.name} 未完成（当前状态 ${after[0]?.state}），请到系统内检查库存`);
  }

  // 回读订单：发货进度以 Odoo 的 delivery_status 为准，不自己算
  const final = (await odooCallKw('sale.order', 'read', [[id]], {
    fields: ['delivery_status'],
  })) as Array<{ delivery_status?: string }>;
  const pendingPicks = (await odooCallKw('stock.picking', 'search_count',
    [[['sale_id', '=', id], ['state', 'not in', ['done', 'cancel']]]],
  )) as number;

  // 🔴 负库存检查：Odoo 默认允许「库存不足也发货」（不拦，直接记负），
  //    这和本地版行为一致（本地也不校验），但**必须告知** ——
  //    否则用户以为库存够，等盘点时才发现账面是负的（实测 DN200 已被发到 -50）。
  try {
    const quants = (await odooCallKw('stock.quant', 'search_read',
      [[['location_id.usage', '=', 'internal'], ['quantity', '<', 0]]],
      { fields: ['product_id', 'quantity'], limit: 200 },
    )) as Array<{ product_id?: [number, string] | false; quantity: number }>;
    const negative = quants.filter((q) => Number(q.quantity) < -0.001);
    if (negative.length) {
      warnings.push(
        '发货后出现负库存（库存本来就不够）：' +
          negative
            .map((q) => `${m2oName(q.product_id)} ${Number(q.quantity).toFixed(0)}`)
            .join('、') +
          '；请及时补货入库，否则账面数量与实际不符',
      );
    }
  } catch (err) {
    logger.debug({ err: (err as Error).message?.slice(0, 80) }, '[erp-odoo] 负库存检查跳过');
  }

  if (String(final[0]?.delivery_status || '') !== 'full') {
    warnings.push('订单尚未全部发货（存在未完成的出库单或部分数量），订单状态仍为「已发货」');
  }
  return { data: { shipped, pending: pendingPicks }, warnings };
}

/** 本次发货用的日期（前端可传 move_date）。 */
export function shipDate(body: Record<string, unknown>): string {
  const d = String(body.move_date || '').trim();
  return d ? d.slice(0, 10) : todayStr();
}
