// 采购申请（PR）：订单确认 → 自动生成 → 采购选供应商 → 推 Odoo RFQ。
//
// 为什么不直接在订单确认时建 purchase.order：Odoo 的 partner_id 必填，
// 而业务下单时不知道供应商，采购价也要采购谈 —— 硬建只会得到一堆「待定供应商」脏单。
//
// 2026-11-06 业务决定：订单确认**自动**生成 PR；通知先走站内待办（飞书后置）。

import { randomUUID } from 'node:crypto';

import { getDb } from '../db.js';
import { odooCallKw } from '../services/odoo-client.js';
import { BusinessError, parseOdooId } from './erp-odoo.js';
import { logger } from '../logger.js';

function now(): string {
  return new Date().toISOString();
}

function newId(): string {
  return randomUUID();
}

export interface PrRow {
  id: string;
  order_id: string;
  order_no: string;
  seq: number;
  vendor_partner_id: string | null;
  currency: string;
  items_json: string;
  total_amount: number;
  status: string;
  po_id: string | null;
  po_name: string | null;
  requested_by: string | null;
  assigned_to: string | null;
  remark: string | null;
  created_at: string;
  updated_at: string;
}

/** 采购员：优先取账号名/显示名含「采购」的启用账号（线上是 pur01 / 采购专员）。 */
export function resolvePurchaseUser(): string | null {
  const row = getDb()
    .prepare(
      `SELECT id FROM users
       WHERE deleted_at IS NULL AND status = 'active'
         AND (display_name LIKE '%采购%' OR username LIKE 'pur%' OR notes LIKE '%采购%')
       ORDER BY (display_name LIKE '%采购%') DESC, created_at ASC LIMIT 1`,
    )
    .get() as { id: string } | undefined;
  return row?.id ?? null;
}

/** 站内待办：通知的「事实」，飞书只是提醒。 */
export function createTodo(input: {
  userId: string;
  kind: string;
  title: string;
  body?: string;
  refType?: string;
  refId?: string;
  dueAt?: string | null;
}): string {
  const id = newId();
  getDb()
    .prepare(
      `INSERT INTO business_todos (id, user_id, kind, title, body, ref_type, ref_id, status, due_at, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,'open',?,?,?)`,
    )
    .run(
      id,
      input.userId,
      input.kind,
      input.title,
      input.body ?? '',
      input.refType ?? null,
      input.refId ?? null,
      input.dueAt ?? null,
      now(),
      now(),
    );
  return id;
}

/** 幂等：一张订单每个 seq 只生成一张 PR。 */
export function ensurePurchaseRequest(order: {
  id: string;
  order_no: string;
  owner_user_id?: string | null;
  currency?: string | null;
  items?: unknown;
  total_amount?: number | null;
  ship_date?: string | null;
}): { created: boolean; pr: PrRow; todoFor: string | null } {
  const db = getDb();
  const existing = db
    .prepare('SELECT * FROM trade_purchase_requests WHERE order_id = ? AND seq = 1')
    .get(order.id) as PrRow | undefined;
  if (existing) {
    return { created: false, pr: existing, todoFor: existing.assigned_to };
  }

  const items = Array.isArray(order.items) ? order.items : [];
  const assignee = resolvePurchaseUser();
  const id = newId();
  const total =
    Number(order.total_amount ?? 0) ||
    items.reduce(
      (s: number, it: Record<string, unknown>) =>
        s + Number(it?.qty ?? 0) * Number(it?.price ?? it?.unit_price ?? 0),
      0,
    );
  db.prepare(
    `INSERT INTO trade_purchase_requests
      (id, order_id, order_no, seq, currency, items_json, total_amount, status, requested_by, assigned_to, created_at, updated_at)
     VALUES (?,?,?,1,?,?,?,'待处理',?,?,?,?)`,
  ).run(
    id,
    order.id,
    order.order_no,
    String(order.currency ?? 'USD'),
    JSON.stringify(items),
    total,
    String(order.owner_user_id ?? ''),
    assignee,
    now(),
    now(),
  );

  const pr = db
    .prepare('SELECT * FROM trade_purchase_requests WHERE id = ?')
    .get(id) as PrRow;

  // 没有采购员账号就挂给管理员，别让待办静默消失
  const target =
    assignee ??
    (db
      .prepare(
        `SELECT id FROM users WHERE role = 'admin' AND deleted_at IS NULL AND status='active' ORDER BY created_at ASC LIMIT 1`,
      )
      .get() as { id: string } | undefined)?.id ??
    null;
  if (target) {
    createTodo({
      userId: target,
      kind: 'purchase_request',
      title: `【采购申请】${order.order_no} · ${items.length} 项`,
      body: `金额 ${total.toFixed(2)} ${String(order.currency ?? 'USD')}，交期 ${
        order.ship_date ?? '未填'
      }。请选供应商后生成采购单。`,
      refType: 'trade_purchase_request',
      refId: id,
      dueAt: order.ship_date ?? null,
    });
  }
  logger.info({ orderNo: order.order_no, pr: id, assignee: target }, '[purchase] PR created');
  return { created: true, pr, todoFor: target };
}

/** 采购申请列表：全局数据权限（admin / 采购等职能岗）看全部；业务岗看自己相关的。 */
export function listPurchaseRequests(
  user: { id: string; role: string; data_scope?: 'self' | 'all' },
  opts: { status?: string; orderId?: string } = {},
): PrRow[] {
  const conds: string[] = [];
  const params: unknown[] = [];
  const global = user.role === 'admin' || user.data_scope === 'all';
  if (!global) {
    conds.push('(assigned_to = ? OR assigned_to IS NULL OR requested_by = ?)');
    params.push(user.id, user.id);
  }
  if (opts.status) {
    conds.push('status = ?');
    params.push(opts.status);
  }
  if (opts.orderId) {
    conds.push('order_id = ?');
    params.push(opts.orderId);
  }
  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
  return getDb()
    .prepare(`SELECT * FROM trade_purchase_requests ${where} ORDER BY created_at DESC LIMIT 200`)
    .all(...params) as PrRow[];
}

/** 推 Odoo：生成 draft purchase.order（RFQ）。供应商必填。 */
export async function createRfqForPr(
  prId: string,
  input: { vendorId: string; currency?: string; remark?: string },
): Promise<{ pr: PrRow; poId: number; poName: string; warnings: string[] }> {
  const db = getDb();
  const pr = db.prepare('SELECT * FROM trade_purchase_requests WHERE id = ?').get(prId) as
    | PrRow
    | undefined;
  if (!pr) throw new BusinessError('采购申请不存在');
  if (pr.po_id) throw new BusinessError(`该申请已生成采购单 ${pr.po_name ?? pr.po_id}，请勿重复生成`);
  if (pr.status === '已取消') throw new BusinessError('该采购申请已取消');

  const vendorId = parseOdooId(input.vendorId);
  if (vendorId == null) {
    throw new BusinessError('必须选择供应商（供应商需在 Odoo 档案里）才能生成采购单');
  }
  const items = JSON.parse(pr.items_json || '[]') as Array<Record<string, unknown>>;
  if (!items.length) throw new BusinessError('采购申请没有明细，无法生成采购单');

  // Odoo 19 的 purchase.order.line 允许纯文字行（product_id 非必填），
  // 但计量单位仍要有值。🔴 字段名是 `product_uom_id`，**不是** `product_uom`
  // （写错会得到「Invalid field 'product_uom' on model 'purchase.order.line'」）。
  const uomId = (await odooCallKw('uom.uom', 'search', [[['name', 'in', ['Units', '件', 'Unit']]]], {
    limit: 1,
  })) as number[];

  const orderLine = items.map((it) => ({
    name: String(it.name ?? it.product_name ?? '采购品'),
    product_qty: Number(it.qty ?? 1) || 1,
    price_unit: Number(it.price ?? it.unit_price ?? 0) || 0,
    ...(uomId[0] ? { product_uom_id: uomId[0] } : {}),
  }));

  const curId = await currencyId(input.currency || pr.currency);
  const poVals: Record<string, unknown> = {
    partner_id: vendorId,
    origin: pr.order_no,
    order_line: orderLine.map((l) => [0, 0, l]),
  };
  if (curId) poVals.currency_id = curId;

  const poId = (await odooCallKw('purchase.order', 'create', [poVals])) as number;

  let poName = '';
  try {
    const row = (await odooCallKw('purchase.order', 'read', [[poId]], {
      fields: ['name'],
    })) as Array<{ name: string }>;
    poName = row[0]?.name ?? '';
  } catch {
    poName = `#${poId}`;
  }

  const warnings: string[] = [];

  db.prepare(
    `UPDATE trade_purchase_requests
       SET status='已下单', po_id=?, po_name=?, vendor_partner_id=?, remark=?, updated_at=?
     WHERE id=?`,
  ).run(
    `odoo:${poId}`,
    poName,
    `odoo:${vendorId}`,
    input.remark ?? pr.remark ?? '',
    now(),
    prId,
  );
  db.prepare(
    'UPDATE trade_sales_orders SET procurement_po_id = ?, updated_at = ? WHERE id = ?',
  ).run(`odoo:${poId}`, now(), pr.order_id);

  const updated = db.prepare('SELECT * FROM trade_purchase_requests WHERE id = ?').get(prId) as PrRow;

  // ── 站内待办（2026-11-07 用户要求 B：通知先加在待办里）──────────────────
  //
  // 🔴 原先通知只在「订单确认」那一步：采购收到「请选供应商」后就断了 ——
  //    生成 RFQ 之后业务方不知道采购单号，采购也收不到「去确认哪张单」的提醒，
  //    双方只能靠问。这里补两条待办（事实记录），飞书群机器人仍后置。
  //    文案分开写：业务关心「交期/到货」，采购关心「价格/确认动作」。
  const vendorName = await vendorNameOf(vendorId);
  const amountText = `${Number(updated.total_amount || 0).toFixed(2)} ${updated.currency || 'USD'}`;
  const poLabel = poName || `#${poId}`;
  const targets: Array<{ userId: string; kind: string; title: string; body: string }> = [];
  if (updated.requested_by) {
    targets.push({
      userId: updated.requested_by,
      kind: 'purchase_rfq_created',
      title: `【采购单已生成】${pr.order_no} → ${poLabel}`,
      body: `供应商 ${vendorName}，金额 ${amountText}，共 ${items.length} 项。采购单当前为草稿（RFQ），请跟进交期与到货。`,
    });
  }
  // 同一人不重复发两条；requested_by 为空的单只通知采购
  if (updated.assigned_to && updated.assigned_to !== updated.requested_by) {
    targets.push({
      userId: updated.assigned_to,
      kind: 'purchase_rfq_confirm',
      title: `【采购单待确认】${poLabel}`,
      body: `来源订单 ${pr.order_no}，供应商 ${vendorName}，金额 ${amountText}。请在 Odoo 里与供应商确认价格与交期后确认采购单。`,
    });
  }
  for (const t of targets) {
    createTodo({ ...t, refType: 'trade_purchase_request', refId: prId });
  }
  if (targets.length) logger.info({ prId, po: poLabel, todos: targets.length }, '[purchase] RFQ todos created');

  return { pr: updated, poId, poName, warnings };
}

/** 供应商显示名（只用于待办文案，读失败不影响主流程）。 */
async function vendorNameOf(vendorId: number): Promise<string> {
  try {
    const rows = (await odooCallKw('res.partner', 'read', [[vendorId]], {
      fields: ['name'],
    })) as Array<{ name: string }>;
    return rows[0]?.name || `#${vendorId}`;
  } catch {
    return `#${vendorId}`;
  }
}

async function currencyId(code: string | null | undefined): Promise<number | undefined> {
  if (!code) return undefined;
  try {
    const rows = (await odooCallKw('res.currency', 'search_read', [[['name', '=', code], ['active', '=', true]]], {
      fields: ['id'],
      limit: 1,
    })) as Array<{ id: number }>;
    return rows[0]?.id;
  } catch {
    logger.warn({ code }, '[purchase] currency lookup failed');
    return undefined;
  }
}

// ── 站内待办 ────────────────────────────────────────────────────────────────

export function listTodos(
  userId: string,
  opts: { status?: string; limit?: number } = {},
): Array<Record<string, unknown>> {
  const status = opts.status ?? 'open';
  const rows = getDb()
    .prepare(
      `SELECT * FROM business_todos WHERE user_id = ? AND status = ?
       ORDER BY created_at DESC LIMIT ?`,
    )
    .all(userId, status, Math.min(Number(opts.limit ?? 50) || 50, 200)) as Array<
    Record<string, unknown>
  >;
  return rows;
}

export function unreadTodoCount(userId: string): number {
  const row = getDb()
    .prepare(
      `SELECT COUNT(*) AS n FROM business_todos WHERE user_id = ? AND status = 'open' AND read_at IS NULL`,
    )
    .get(userId) as { n: number };
  return row.n;
}

export function markTodo(id: string, userId: string, action: 'read' | 'done' | 'reopen'): boolean {
  const db = getDb();
  const row = db.prepare('SELECT * FROM business_todos WHERE id = ? AND user_id = ?').get(id, userId) as
    | { id: string }
    | undefined;
  if (!row) return false;
  if (action === 'read') {
    db.prepare('UPDATE business_todos SET read_at = COALESCE(read_at, ?), updated_at = ? WHERE id = ?').run(
      now(),
      now(),
      id,
    );
  } else if (action === 'done') {
    db.prepare(
      "UPDATE business_todos SET status='done', read_at=COALESCE(read_at, ?), updated_at=? WHERE id=?",
    ).run(now(), now(), id);
  } else {
    db.prepare("UPDATE business_todos SET status='open', updated_at=? WHERE id=?").run(now(), id);
  }
  return true;
}
