// 采购申请 + 站内待办（2026-11-06）
// 挂载于 /api/business，与 trade 路由同前缀但不冲突（路径不同）。
//
// 业务决定：订单确认自动生成采购申请；通知先做站内待办，飞书群机器人后置。

import { Hono } from 'hono';
import type { Context } from 'hono';

import type { Variables } from '../web-context.js';
import { authMiddleware } from '../middleware/auth.js';
import type { AuthUser } from '../types.js';
import {
  createRfqForPr,
  listPurchaseRequests,
  listTodos,
  markTodo,
  unreadTodoCount,
} from '../services/purchase-request.js';
import { BusinessError } from '../services/erp-odoo.js';
import { odooCallKw } from '../services/odoo-client.js';

const router = new Hono<{ Variables: Variables }>();
router.use('*', authMiddleware);

function handleError(c: Context<{ Variables: Variables }>, e: unknown): Response {
  const msg = (e as Error).message || '操作失败';
  const status: 400 | 502 =
    e instanceof BusinessError || /必填|不存在|已生成|已取消|未在/.test(msg) ? 400 : 502;
  return c.json({ error: msg }, status);
}

// ── 采购申请 ────────────────────────────────────────────────────────────────

router.get('/purchase-requests', (c) => {
  const user = c.get('user') as AuthUser;
  const rows = listPurchaseRequests(user, {
    status: c.req.query('status') || undefined,
    orderId: c.req.query('order_id') || undefined,
  });
  return c.json({
    purchase_requests: rows.map((r) => ({
      ...r,
      items: JSON.parse(r.items_json || '[]'),
    })),
  });
});

/** 生成采购单（Odoo RFQ）。供应商必填，这是业务上唯一不能省的字段。 */
router.post('/purchase-requests/:id/rfq', async (c) => {
  const body = await c.req.json().catch(() => null);
  const vendor = String(body?.vendor_id ?? body?.vendor_partner_id ?? '').trim();
  if (!vendor) {
    return c.json(
      {
        error: 'vendor_id 必填：采购单必须有供应商（Odoo purchase.order.partner_id 是必填字段）',
        hint: { vendor_id: 'odoo:<res.partner id> 或纯数字 id' },
      },
      400,
    );
  }
  try {
    const out = await createRfqForPr(c.req.param('id'), {
      vendorId: vendor,
      currency: body?.currency ? String(body.currency) : undefined,
      remark: body?.remark ? String(body.remark) : undefined,
    });
    return c.json(
      {
        purchase_request: { ...out.pr, items: JSON.parse(out.pr.items_json || '[]') },
        po: { id: `odoo:${out.poId}`, name: out.poName },
        warnings: out.warnings,
      },
      201,
    );
  } catch (e) {
    return handleError(c, e);
  }
});

// ── 供应商（Odoo res.partner，supplier_rank > 0）────────────────────────────
// 采购单的 `partner_id` 是必填且必须存在于 Odoo，所以下拉框不能猜、不能自建，
// 只能把 Odoo 里真实的供应商列出来给采购选。
router.get('/vendors', async (c) => {
  const q = String(c.req.query('q') ?? '').trim();
  const domain: unknown[] = [['supplier_rank', '>', 0]];
  if (q) domain.push(['name', 'ilike', q]);
  try {
    const rows = (await odooCallKw('res.partner', 'search_read', [domain], {
      fields: ['id', 'name', 'country_id', 'currency_id'],
      order: 'name asc',
      limit: 300,
    })) as Array<{
      id: number;
      name: string;
      country_id: [number, string] | false;
      currency_id: [number, string] | false;
    }>;
    return c.json({
      vendors: rows.map((r) => ({
        id: `odoo:${r.id}`,
        odoo_id: r.id,
        name: r.name,
        country: Array.isArray(r.country_id) ? r.country_id[1] : '',
        currency: Array.isArray(r.currency_id) ? r.currency_id[1] : '',
        _source: 'odoo',
      })),
    });
  } catch (e) {
    // Odoo 不可用时不返回空数组冒充「没有供应商」——让界面知道是查询失败
    return c.json({ error: `读取供应商失败：${(e as Error).message.slice(0, 160)}` }, 502);
  }
});

// ── 站内待办（通知的「事实」）──────────────────────────────────────────────
//
// 🔴 路径必须带 `business-` 前缀：`GET /api/business/todos` 已经被「待办中心」
//    占用（business.ts，读 todos 表、按 scope 分区、有优先级排序）。同名会被
//    本路由先命中，待办中心直接变成空列表 —— 实测踩过一次。
//    这里读的是 business_todos（系统派发：订单确认 → 采购申请），与人工待办是两张表。

router.get('/business-todos', (c) => {
  const user = c.get('user') as AuthUser;
  return c.json({
    todos: listTodos(user.id, {
      status: c.req.query('status') || undefined,
      limit: Number(c.req.query('limit') ?? 50),
    }),
  });
});

router.get('/business-todos/unread-count', (c) => {
  const user = c.get('user') as AuthUser;
  return c.json({ unread: unreadTodoCount(user.id) });
});

router.post('/business-todos/:id/:action', (c) => {
  const user = c.get('user') as AuthUser;
  const action = c.req.param('action');
  if (!['read', 'done', 'reopen'].includes(action)) {
    return c.json({ error: 'action 只能是 read / done / reopen' }, 400);
  }
  const ok = markTodo(c.req.param('id'), user.id, action as 'read' | 'done' | 'reopen');
  if (!ok) return c.json({ error: '待办不存在或不属于当前账号' }, 404);
  return c.json({ ok: true });
});

export default router;
