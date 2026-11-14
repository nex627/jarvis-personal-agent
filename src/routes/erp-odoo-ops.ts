// HC-OWN ──────────────────────────────────────────────────────────────────
// ERP 写端点（第三期）：订单 / 采购 / 发票 / 收付款 / 库存流水
//
// 挂载顺序：本路由必须注册在 `erpRoutes`（本地 SQLite 版）之前，
// 否则 /api/erp/orders 等会被本地路由先接走。回滚 = 删掉 web.ts 里的一行挂载。
//
// 错误约定与第二期一致：
//   BusinessError → 400（message 可直接展示）
//   其它（上游故障）→ 502
//   warnings 非空 = 存了但有几项没存进去，前端应提示而不是报错
// ──────────────────────────────────────────────────────────────────────────

import { Hono } from 'hono';
import { authMiddleware } from '../middleware/auth.js';
import type { Variables } from '../web-context.js';
import {
  BusinessError,
  odooUidFor,
  parseOdooId,
} from '../services/erp-odoo.js';
import {
  listOrders,
  createOrder,
  readOrderEngine,
  updateOrder,
  deleteOrder,
  claimOrder,
  releaseOrder,
  shipOrder,
  confirmQuotation,
} from '../services/erp-odoo-orders.js';
import {
  listPurchaseOrders,
  createPurchaseOrder,
  readPurchaseOrderEngine,
  updatePurchaseOrder,
  deletePurchaseOrder,
  claimPurchaseOrder,
  releasePurchaseOrder,
  receivePurchaseOrder,
} from '../services/erp-odoo-purchase.js';
import {
  listInvoices,
  createInvoice,
  readInvoiceEngine,
  updateInvoice,
  deleteInvoice,
  claimInvoice,
  releaseInvoice,
  payInvoice,
  listPayments,
  createStandalonePayment,
  payPurchaseOrder,
  deletePayment,
} from '../services/erp-odoo-invoices.js';
import {
  listStockMoves,
  createStockMove,
  reverseStockMove,
} from '../services/erp-odoo-stock.js';
import { logger } from '../logger.js';

const erpOps = new Hono<{ Variables: Variables }>();
erpOps.use('*', authMiddleware);

function fail(c: any, e: unknown, label: string) {
  const msg = (e as Error)?.message || label;
  const isBiz = e instanceof BusinessError;
  if (isBiz) logger.info({ err: msg }, `[erp-odoo] ${label}`);
  else logger.error({ err: e }, `[erp-odoo] ${label}`);
  return c.json({ error: msg }, isBiz ? 400 : 502);
}

const bodyOf = async (c: any): Promise<Record<string, unknown>> =>
  ((await c.req.json().catch(() => ({}))) as Record<string, unknown>) || {};

function idOf(raw: string | undefined): number {
  const id = parseOdooId(raw);
  if (id == null) throw new BusinessError('该单据不是本系统的单据（请刷新列表）');
  return id;
}

// ══════════════════════════════════════════════════════════════════════════
// 销售订单
// ══════════════════════════════════════════════════════════════════════════

erpOps.get('/orders', async (c) => {
  try {
    const orders = await listOrders({
      q: c.req.query('q') || undefined,
      status: c.req.query('status') || undefined,
      pool: c.req.query('pool') || undefined,
    });
    return c.json({ orders, _source: 'odoo' });
  } catch (e) {
    return fail(c, e, '读取订单失败');
  }
});

erpOps.post('/orders', async (c) => {
  try {
    const r = await createOrder(await bodyOf(c));
    return c.json({ order: r.data, warnings: r.warnings, _source: 'odoo' }, 201);
  } catch (e) {
    return fail(c, e, '保存订单失败');
  }
});

erpOps.get('/orders/:id', async (c) => {
  try {
    const order = await readOrderEngine(idOf(c.req.param('id')));
    return c.json({ order, _source: 'odoo' });
  } catch (e) {
    if (e instanceof BusinessError && /不存在/.test(e.message)) return c.json({ error: e.message }, 404);
    return fail(c, e, '读取订单失败');
  }
});

erpOps.put('/orders/:id', async (c) => {
  try {
    const r = await updateOrder(c.req.param('id'), await bodyOf(c));
    return c.json({ order: r.data, warnings: r.warnings, _source: 'odoo' });
  } catch (e) {
    return fail(c, e, '保存订单失败');
  }
});

erpOps.delete('/orders/:id', async (c) => {
  try {
    const r = await deleteOrder(c.req.param('id'));
    return c.json({ ok: true, warnings: r.warnings, _source: 'odoo' });
  } catch (e) {
    return fail(c, e, '删除订单失败');
  }
});

erpOps.post('/orders/:id/claim', async (c) => {
  try {
    const user = c.get('user') as { id: string };
    const r = await claimOrder(c.req.param('id'), user.id, odooUidFor(user.id));
    return c.json({ ok: true, ...r.data, warnings: r.warnings, _source: 'odoo' });
  } catch (e) {
    return fail(c, e, '认领失败');
  }
});

erpOps.post('/orders/:id/release', async (c) => {
  try {
    const r = await releaseOrder(c.req.param('id'));
    return c.json({ ok: true, ...r.data, warnings: r.warnings, _source: 'odoo' });
  } catch (e) {
    return fail(c, e, '退回失败');
  }
});

/** 发货：把该订单的出库单按订单数量确认（库存同步扣减）。 */
erpOps.post('/orders/:id/ship', async (c) => {
  try {
    const body = await bodyOf(c);
    const r = await shipOrder(c.req.param('id'), {
      moveDate: body.move_date ? String(body.move_date) : undefined,
    });
    return c.json({ ok: true, ...r.data, warnings: r.warnings, _source: 'odoo' });
  } catch (e) {
    return fail(c, e, '出库失败');
  }
});

/** 报价转订单（action_confirm）。 */
erpOps.post('/quotations/:id/convert', async (c) => {
  try {
    const r = await confirmQuotation(c.req.param('id'));
    const order = await readOrderEngine(idOf(r.data.orderId));
    return c.json({ order, quotation_id: r.data.orderId, warnings: r.warnings, _source: 'odoo' });
  } catch (e) {
    return fail(c, e, '转订单失败');
  }
});

// ══════════════════════════════════════════════════════════════════════════
// 采购单
// ══════════════════════════════════════════════════════════════════════════

erpOps.get('/purchase-orders', async (c) => {
  try {
    const purchase_orders = await listPurchaseOrders({
      q: c.req.query('q') || undefined,
      status: c.req.query('status') || undefined,
      pool: c.req.query('pool') || undefined,
    });
    return c.json({ purchase_orders, items: purchase_orders, _source: 'odoo' });
  } catch (e) {
    return fail(c, e, '读取采购单失败');
  }
});

erpOps.post('/purchase-orders', async (c) => {
  try {
    const r = await createPurchaseOrder(await bodyOf(c));
    return c.json({ purchase_order: r.data, warnings: r.warnings, _source: 'odoo' }, 201);
  } catch (e) {
    return fail(c, e, '保存采购单失败');
  }
});

erpOps.get('/purchase-orders/:id', async (c) => {
  try {
    const purchase_order = await readPurchaseOrderEngine(idOf(c.req.param('id')));
    return c.json({ purchase_order, _source: 'odoo' });
  } catch (e) {
    if (e instanceof BusinessError && /不存在/.test(e.message)) return c.json({ error: e.message }, 404);
    return fail(c, e, '读取采购单失败');
  }
});

erpOps.put('/purchase-orders/:id', async (c) => {
  try {
    const r = await updatePurchaseOrder(c.req.param('id'), await bodyOf(c));
    return c.json({ purchase_order: r.data, warnings: r.warnings, _source: 'odoo' });
  } catch (e) {
    return fail(c, e, '保存采购单失败');
  }
});

erpOps.delete('/purchase-orders/:id', async (c) => {
  try {
    const r = await deletePurchaseOrder(c.req.param('id'));
    return c.json({ ok: true, warnings: r.warnings, _source: 'odoo' });
  } catch (e) {
    return fail(c, e, '删除采购单失败');
  }
});

erpOps.post('/purchase-orders/:id/claim', async (c) => {
  try {
    const user = c.get('user') as { id: string };
    const r = await claimPurchaseOrder(c.req.param('id'), odooUidFor(user.id));
    return c.json({ ok: true, ...r.data, warnings: r.warnings, _source: 'odoo' });
  } catch (e) {
    return fail(c, e, '认领失败');
  }
});

erpOps.post('/purchase-orders/:id/release', async (c) => {
  try {
    const r = await releasePurchaseOrder(c.req.param('id'));
    return c.json({ ok: true, ...r.data, warnings: r.warnings, _source: 'odoo' });
  } catch (e) {
    return fail(c, e, '退回失败');
  }
});

/** 收货（支持部分收货） */
erpOps.post('/purchase-orders/:id/receive', async (c) => {
  try {
    const r = await receivePurchaseOrder(c.req.param('id'), await bodyOf(c));
    return c.json({ purchase_order: r.data, warnings: r.warnings, _source: 'odoo' });
  } catch (e) {
    return fail(c, e, '收货失败');
  }
});

// ══════════════════════════════════════════════════════════════════════════
// 发票
// ══════════════════════════════════════════════════════════════════════════

erpOps.get('/invoices', async (c) => {
  try {
    const invoices = await listInvoices({
      q: c.req.query('q') || undefined,
      status: c.req.query('status') || undefined,
    });
    return c.json({ invoices, items: invoices, _source: 'odoo' });
  } catch (e) {
    return fail(c, e, '读取发票失败');
  }
});

erpOps.post('/invoices', async (c) => {
  try {
    const r = await createInvoice(await bodyOf(c));
    return c.json({ invoice: r.data, warnings: r.warnings, _source: 'odoo' }, 201);
  } catch (e) {
    return fail(c, e, '保存发票失败');
  }
});

erpOps.get('/invoices/:id', async (c) => {
  try {
    const invoice = await readInvoiceEngine(idOf(c.req.param('id')));
    return c.json({ invoice, _source: 'odoo' });
  } catch (e) {
    if (e instanceof BusinessError && /不存在/.test(e.message)) return c.json({ error: e.message }, 404);
    return fail(c, e, '读取发票失败');
  }
});

erpOps.put('/invoices/:id', async (c) => {
  try {
    const r = await updateInvoice(c.req.param('id'), await bodyOf(c));
    return c.json({ invoice: r.data, warnings: r.warnings, _source: 'odoo' });
  } catch (e) {
    return fail(c, e, '保存发票失败');
  }
});

erpOps.delete('/invoices/:id', async (c) => {
  try {
    const r = await deleteInvoice(c.req.param('id'));
    return c.json({ ok: true, warnings: r.warnings, _source: 'odoo' });
  } catch (e) {
    return fail(c, e, '删除发票失败');
  }
});

erpOps.post('/invoices/:id/claim', async (c) => {
  try {
    const user = c.get('user') as { id: string };
    const r = await claimInvoice(c.req.param('id'), odooUidFor(user.id));
    return c.json({ ok: true, ...r.data, warnings: r.warnings, _source: 'odoo' });
  } catch (e) {
    return fail(c, e, '认领失败');
  }
});

erpOps.post('/invoices/:id/release', async (c) => {
  try {
    const r = await releaseInvoice(c.req.param('id'));
    return c.json({ ok: true, ...r.data, warnings: r.warnings, _source: 'odoo' });
  } catch (e) {
    return fail(c, e, '退回失败');
  }
});

/** 登记收款（走 Odoo 核销向导） */
erpOps.post('/invoices/:id/payment', async (c) => {
  try {
    const r = await payInvoice(c.req.param('id'), await bodyOf(c));
    return c.json({ invoice: r.data.invoice, payment: r.data.payment, warnings: r.warnings, _source: 'odoo' });
  } catch (e) {
    return fail(c, e, '登记收款失败');
  }
});

// ══════════════════════════════════════════════════════════════════════════
// 收付款台账
// ══════════════════════════════════════════════════════════════════════════

erpOps.get('/payments', async (c) => {
  try {
    const payments = await listPayments({
      direction: c.req.query('direction') || undefined,
      invoiceId: c.req.query('invoice_id') || undefined,
      purchaseId: c.req.query('purchase_id') || undefined,
      partnerId: c.req.query('partner_id') || undefined,
    });
    return c.json({ payments, items: payments, _source: 'odoo' });
  } catch (e) {
    return fail(c, e, '读取收付款失败');
  }
});

erpOps.post('/payments', async (c) => {
  try {
    const body = await bodyOf(c);
    const direction = body.direction === '付款' ? '付款' : '收款';
    const invoiceId = parseOdooId(String(body.invoice_id || ''));
    const purchaseId = parseOdooId(String(body.purchase_id || ''));
    if (invoiceId != null && purchaseId != null) {
      throw new BusinessError('一笔收付款只能关联发票或采购单之一');
    }
    if (invoiceId != null) {
      if (direction !== '收款') throw new BusinessError('关联发票的流水应为「收款」');
      const r = await payInvoice(String(body.invoice_id), body);
      return c.json({ payment: r.data.payment, invoice: r.data.invoice, warnings: r.warnings, _source: 'odoo' }, 201);
    }
    if (purchaseId != null) {
      if (direction !== '付款') throw new BusinessError('关联采购单的流水应为「付款」');
      const r = await payPurchaseOrder(String(body.purchase_id), body);
      return c.json({ payment: r.data, warnings: r.warnings, _source: 'odoo' }, 201);
    }
    const r = await createStandalonePayment(body);
    return c.json({ payment: r.data, warnings: r.warnings, _source: 'odoo' }, 201);
  } catch (e) {
    return fail(c, e, '登记收付款失败');
  }
});

erpOps.delete('/payments/:id', async (c) => {
  try {
    const r = await deletePayment(c.req.param('id'));
    return c.json({ ok: true, warnings: r.warnings, _source: 'odoo' });
  } catch (e) {
    return fail(c, e, '撤销收付款失败');
  }
});

// ══════════════════════════════════════════════════════════════════════════
// 库存流水
// ══════════════════════════════════════════════════════════════════════════

erpOps.get('/stock/moves', async (c) => {
  try {
    const moves = await listStockMoves({
      productId: c.req.query('product_id') || undefined,
      moveType: c.req.query('move_type') || undefined,
    });
    return c.json({ moves, items: moves, _source: 'odoo' });
  } catch (e) {
    return fail(c, e, '读取库存流水失败');
  }
});

erpOps.post('/stock/moves', async (c) => {
  try {
    const r = await createStockMove(await bodyOf(c));
    return c.json({ ok: true, ...r.data, warnings: r.warnings, _source: 'odoo' }, 201);
  } catch (e) {
    return fail(c, e, '记录流水失败');
  }
});

/**
 * 撤销流水 = 反向调整。
 * 🔴 不删原流水（那是库存账的凭据），返回里明确说明生成了反向单据。
 */
erpOps.delete('/stock/moves/:id', async (c) => {
  try {
    const r = await reverseStockMove(c.req.param('id'));
    return c.json({ ok: true, ...r.data, warnings: r.warnings, _source: 'odoo' });
  } catch (e) {
    return fail(c, e, '撤销流水失败');
  }
});

export default erpOps;
