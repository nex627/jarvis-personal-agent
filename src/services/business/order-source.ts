// 订单中心的数据源 —— **Odoo `sale.order` 是订单的唯一真源**。
//
// 背景（2026-11-05 用户要求）：
//   ERP 页原本的「报价管理」「销售订单」两个 tab 与订单中心的销售订单是同一件事
//   的两套壳子：前者读 Odoo `sale.order`，后者读 SQLite `trade_sales_orders`，
//   两边数据永远对不上。现在 ERP 那两个 tab 已从导航移除，订单中心成为销售订单
//   的唯一入口，因此它的订单主数据必须改读 Odoo。
//
// 分层原则（与 CRM 的「阶段/归属」同一套思路）：
//   ① 订单主数据（单号 / 客户 / 金额 / 状态 / 日期 / 明细）→ Odoo `sale.order`
//   ② 履约过程（里程碑 / 物流 / 应收 / 单证 / 事件）→ 仍留 SQLite `trade_*`，
//      按 `trade_sales_orders.erp_order_id = 'odoo:<id>'` 桥接到同一张单
//
// 为什么履约层不迁 Odoo：里程碑十节点、单证齐套检查、应收分期是外贸自研的
// 履约模型，Odoo 没有对应结构；硬塞进 sale.order 的 note 会退化成一段文字。
//
// 关键取舍：**旧 trade 单不删除**。Odoo 里没有对应单的历史 trade 行（例如只在
// 引擎侧建过、从未 push 的）会以 `_orphan: true` 一并列出，避免数据凭空消失；
// 但它们的 id 仍是 trade uuid，前端行为不变。

import { getDb } from '../../db.js';
import { logger } from '../../logger.js';
import type { AuthUser } from '../../types.js';
import { hcUserIdOf } from '../crm-user-map.js';
import { m2oId, m2oName } from '../erp-odoo.js';
// 【2026-11-07】业务岗按负责人隔离，职能岗（采购/单证/车间/财务）看全部
import { hasGlobalDataAccess } from '../../orgs/data-scope.js';
import { odooCallKw } from '../odoo-client.js';
import { hcUserNames } from './shared.js';

/** `sale.order.state` → 订单中心状态。与 erp-odoo-orders 的 orderStatusOf 保持一致。 */
function statusOf(state: string, deliveryStatus: string, producing: boolean): string {
  if (state === 'cancel') return '已取消';
  if (state === 'draft' || state === 'sent') return '草稿';
  if (
    deliveryStatus === 'full' ||
    deliveryStatus === 'partial' ||
    deliveryStatus === 'started'
  )
    return '已发货';
  if (producing) return '生产中';
  return '已确认';
}

/** 读 Odoo 侧 partner → crm.lead 的对应关系（一次 Odoo 查询，避免逐单反查）。 */
async function leadIdByPartner(): Promise<Map<number, number>> {
  const map = new Map<number, number>();
  try {
    const rows = (await odooCallKw('crm.lead', 'search_read', [
      [['partner_id', '!=', false]],
    ], {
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
      '[order-source] 读 crm.lead 反查表失败（客户名回落 partner_name）',
    );
  }
  return map;
}

/** 订单中心前端读取的订单行（字段名对齐旧 `trade_sales_orders`，前端零改动）。 */
export interface OrderCenterRow {
  id: string;
  odoo_id: number | null;
  order_no: string;
  customer_id: string;
  customer_name: string;
  country: string;
  owner_user_id: string;
  /** 负责人显示名（后端填，避免前端把非本人一律显示成「同事」） */
  owner_name?: string;
  status: string;
  currency: string;
  total_amount: number;
  items: string;
  delivery_term: string;
  payment_term: string;
  ship_date: string;
  remark: string;
  created_at: string;
  updated_at: string;
  erp_order_id: string;
  version: number;
  _source: 'odoo' | 'trade';
  /** true = 只在引擎侧存在、Odoo 无对应单的历史单 */
  _orphan?: boolean;
}

/** 把 Odoo 订单明细转成前端认的 `items` JSON（`[{name,qty,price,product_id?}]`）。
 *  `product_id`（形如 `odoo:4783`）是成本估算的锚点：盈利页靠它查产品标准成本。
 *  拿不到就不写这个键，前端据此把该行标成「无成本」，绝不当 0。 */
function itemsJson(
  lines: Array<{ product_id?: string; product_name: string; qty: number; unit_price: number }>,
): string {
  return JSON.stringify(
    lines
      .filter((l) => l.product_name)
      .map((l) => ({
        name: l.product_name,
        qty: String(l.qty),
        price: l.unit_price,
        ...(l.product_id ? { product_id: l.product_id } : {}),
      })),
  );
}

/** trade 侧桥接表：`odoo:<id>` → trade 行。跑不了就返回空表（Odoo 单照样能列）。 */
function tradeBridgeByOdooId(): Map<number, Record<string, unknown>> {
  const map = new Map<number, Record<string, unknown>>();
  try {
    const rows = getDb()
      .prepare(
        `SELECT * FROM trade_sales_orders
         WHERE deleted_at IS NULL AND erp_order_id LIKE 'odoo:%'`,
      )
      .all() as Array<Record<string, unknown>>;
    for (const r of rows) {
      const n = Number(String(r.erp_order_id).slice(5));
      if (Number.isFinite(n)) map.set(n, r);
    }
  } catch (err) {
    logger.debug(
      { err: (err as Error).message?.slice(0, 80) },
      '[order-source] 读 trade_sales_orders 桥接表失败',
    );
  }
  return map;
}

/**
 * 只列 Odoo 单、不列孤儿行（用于 detail / dashboard 的严格口径）。
 *
 * 🔴 2026-11-07 修正（用户反馈「昨天录的是询盘，订单与交付里重复了一份」）：
 *    Odoo 的 `draft` / `sent` 就是**询盘 / 报价**，它们已经在「询盘管理 / 报价管理」
 *    两个页签里各出现一次。原先这里把全量 sale.order 都列出来，`statusOf` 又把
 *    draft/sent 映射成「草稿」，于是同一张单在「订单与交付」里又出现一次 ——
 *    用户看到的就是「询盘重复成了订单」。
 *
 *    现在的口径：
 *      订单 = Odoo 已成交（sale / done）
 *             ∪ 有本地履约桥接行（`trade_sales_orders.erp_order_id='odoo:<id>'`）
 *     排除 = 纯 Odoo 的 draft / sent 且没有本地桥接行 → 它们属于询盘 / 报价页。
 *
 *    为什么桥接行要单独保留：订单确认接口目前只改本地状态、不同步 Odoo
 *    （老账），所以「本地已确认、Odoo 还是 draft」的单必须照样出现在订单页，
 *    否则会凭空消失。同理，被作废的订单在 Odoo 里是 cancel，也要靠桥接行留住。
 */
export async function listOdooOrderRows(): Promise<OrderCenterRow[]> {
  const [orders, leadMap] = await Promise.all([
    listOdooOrdersAll(),
    leadIdByPartner(),
  ]);
  const bridge = tradeBridgeByOdooId();
  const names = hcUserNames();
  return orders
    .filter((o) => o.state === 'sale' || o.state === 'done' || bridge.has(o.id))
    .map((o) => toRow(o, bridge, leadMap))
    .map((r) => ({ ...r, owner_name: names.get(r.owner_user_id) ?? '' }));
}

/**
 * 读全部 Odoo 订单。
 *
 * 🔴 不能用 `listOrders()`：它的 domain 固定 `state in ['sale','cancel']`，
 *    Odoo 里 `draft/sent` 就是「报价」，而 ERP 的报价 tab 已被移除 ——
 *    若这里也漏掉 draft，草稿单会在两个页面同时消失。所以单独查全量。
 */
async function listOdooOrdersAll(): Promise<
  Array<{
    id: number;
    order_no: string;
    /** Odoo 原始 state（draft/sent/sale/cancel/done）——筛选归属页签要用 */
    state: string;
    partner_id: number | null;
    partner_name: string;
    owner_uid: number | null;
    status: string;
    currency: string;
    total_amount: number;
    incoterm: string;
    date_order: string;
    commitment_date: string;
    note: string;
    lines: Array<{ product_id?: string; product_name: string; qty: number; unit_price: number }>;
  }>
> {
  const rows = (await odooCallKw('sale.order', 'search_read', [[]], {
    fields: [
      'id',
      'name',
      'partner_id',
      'user_id',
      'state',
      'currency_id',
      'amount_total',
      'incoterm',
      'date_order',
      'commitment_date',
      'note',
      'delivery_status',
      'order_line',
    ],
    order: 'id desc',
    limit: 500,
  })) as Array<Record<string, unknown>>;

  const lineIds = rows.flatMap((r) => (r.order_line as number[] | false) || []);
  const lineRows = lineIds.length
    ? ((await odooCallKw('sale.order.line', 'read', [lineIds], {
        fields: ['id', 'name', 'product_uom_qty', 'price_unit', 'order_id', 'product_id'],
      })) as Array<Record<string, unknown>>)
    : [];
  const linesOf = new Map<
    number,
    Array<{ product_id?: string; product_name: string; qty: number; unit_price: number }>
  >();
  for (const l of lineRows) {
    const oid = m2oId(l.order_id);
    if (!oid) continue;
    const pid = m2oId(l.product_id);
    const arr = linesOf.get(oid) ?? [];
    arr.push({
      // 转成 `odoo:<id>`，与 /finance/product-costs 返回的键同形，
      // 盈利页才能直接对上产品标准成本（docs/146）。
      ...(pid ? { product_id: `odoo:${pid}` } : {}),
      product_name: String(l.name || '').split('\n')[0],
      qty: Number(l.product_uom_qty || 0),
      unit_price: Number(l.price_unit || 0),
    });
    linesOf.set(oid, arr);
  }

  return rows.map((r) => ({
    id: Number(r.id),
    order_no: String(r.name || ''),
    state: String(r.state || 'draft'),
    partner_id: m2oId(r.partner_id),
    partner_name: m2oName(r.partner_id),
    owner_uid: m2oId(r.user_id),
    status: statusOf(
      String(r.state || ''),
      String(r.delivery_status || ''),
      false,
    ),
    currency: m2oName(r.currency_id) || 'USD',
    total_amount: Number(r.amount_total || 0),
    incoterm: String(r.incoterm || ''),
    date_order: String(r.date_order || '').slice(0, 10),
    commitment_date: String(r.commitment_date || '').slice(0, 10),
    note: String(r.note || ''),
    lines: linesOf.get(Number(r.id)) ?? [],
  }));
}

function toRow(
  o: Awaited<ReturnType<typeof listOdooOrdersAll>>[number],
  bridge: Map<number, Record<string, unknown>>,
  leadMap: Map<number, number>,
): OrderCenterRow {
  const trade = bridge.get(o.id);
  const leadId = o.partner_id ? leadMap.get(o.partner_id) : undefined;
  return {
    // 有 trade 桥接行就用它当主键 —— 里程碑/单证/应收都挂在那个 uuid 上，
    // 换成 `so:` 会让已存在的履约过程全部失联。
    id: trade ? String(trade.id) : `so:${o.id}`,
    odoo_id: o.id,
    order_no: o.order_no,
    customer_id: leadId ? `odo:${leadId}` : '',
    customer_name: o.partner_name,
    country: '',
    // 🔴 负责人优先取本地桥接行：引擎建单用的是 Odoo API 账号（uid=7「HC 工具账号」），
    //    照 Odoo 的 user_id 判可见性 ⇒ 业务自己建的订单在自己列表里看不见。
    //    本地 trade_sales_orders 记的才是真人。
    owner_user_id:
      String(trade?.owner_user_id ?? '') || (o.owner_uid ? hcUserIdOf(o.owner_uid) : ''),
    status: o.status,
    currency: o.currency,
    total_amount: o.total_amount,
    items: itemsJson(o.lines),
    delivery_term: o.incoterm,
    payment_term: String(trade?.payment_term ?? ''),
    ship_date: o.commitment_date,
    remark: o.note,
    created_at: o.date_order,
    updated_at: o.date_order,
    erp_order_id: `odoo:${o.id}`,
    version: Number(trade?.version ?? 1),
    _source: 'odoo',
  };
}

/** 只有引擎侧、Odoo 无对应单的历史订单（`erp_order_id` 不是 `odoo:` 或为空）。 */
export function listOrphanTradeOrders(): OrderCenterRow[] {
  try {
    // 带上客户名：这些单的 customer_id 是旧引擎 uuid，前端客户表（已切 Odoo，
    // id 形如 `odo:12`）匹配不上，不补名字就会把 uuid 直接显示成客户名。
    const rows = getDb()
      .prepare(
        `SELECT o.*, c.name AS _customer_name
         FROM trade_sales_orders o
         LEFT JOIN crm_customers c ON c.id = o.customer_id AND c.deleted_at IS NULL
         WHERE o.deleted_at IS NULL
           AND (o.erp_order_id IS NULL OR o.erp_order_id NOT LIKE 'odoo:%')
         ORDER BY o.created_at DESC`,
      )
      .all() as Array<Record<string, unknown>>;
    const names = hcUserNames();
    return rows.map((r) => ({
      id: String(r.id),
      odoo_id: null,
      order_no: String(r.order_no ?? ''),
      customer_id: String(r.customer_id ?? ''),
      customer_name: String(r._customer_name ?? ''),
      country: '',
      owner_user_id: String(r.owner_user_id ?? ''),
      owner_name: names.get(String(r.owner_user_id ?? '')) ?? '',
      status: String(r.status ?? '草稿'),
      currency: String(r.currency ?? 'USD'),
      total_amount: Number(r.total_amount ?? 0),
      items: String(r.items ?? '[]'),
      delivery_term: String(r.delivery_term ?? ''),
      payment_term: String(r.payment_term ?? ''),
      ship_date: String(r.ship_date ?? ''),
      remark: String(r.remark ?? ''),
      created_at: String(r.created_at ?? ''),
      updated_at: String(r.updated_at ?? ''),
      erp_order_id: '',
      version: Number(r.version ?? 1),
      _source: 'trade',
      _orphan: true,
    }));
  } catch {
    return [];
  }
}

/** 可见性：全局数据权限（admin / 职能岗）全见；业务岗只见自己负责的 + 未分配。 */
export function rowVisible(
  row: OrderCenterRow,
  user: AuthUser,
): boolean {
  if (hasGlobalDataAccess(user)) return true;
  return row.owner_user_id === user.id || row.owner_user_id === '';
}
