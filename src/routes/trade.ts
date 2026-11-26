// 外贸订单中心后端（§4.2）：询盘 / 报价（版本不可变）/ 样品 / 销售订单 /
// 履约里程碑 / 物流 / 应收 / 单证 / 事件时间线 / dashboard。挂载于 /api/business。
// 状态流转由 rules.ts 中文白名单控制；成本敏感字段（cost_amount）按角色裁剪，
// 毛利率仅对 admin 实时计算返回；转报价、转订单、询盘创建支持幂等键。

import { Hono } from 'hono';

import type { Variables } from '../web-context.js';
import { authMiddleware } from '../middleware/auth.js';
import type { AuthUser } from '../types.js';
import { getDb } from '../db.js';
// 【T39】单证域：齐套检查与留痕（请款软阻断与单证中心共用同一套口径）
import {
  computeCompleteness,
  docTypeMap,
  writeDocumentEvent,
} from '../documents-core.js';
import { resolveUserOrg } from '../orgs/org-context.js';
// 【2026-11-07】数据范围：业务岗按负责人隔离，职能岗（采购/单证/车间/财务）看全部。
//   原先只有 admin 能越过隔离 ⇒ 采购登录订单中心 0 行，接不了单也确认不了采购。
import { hasGlobalDataAccess } from '../orgs/data-scope.js';
// 【2026-11-05】ERP 域已统一到 Odoo：推送订单不再写引擎侧的 erp_orders /
// erp_partners，改为在 Odoo 建 sale.order + res.partner。
import { odooCallKw } from '../services/odoo-client.js';
import { hcUserIdOf, odooUidOf } from '../services/crm-user-map.js';
import {
  confirmQuotation,
  createOrder as createOdooOrder,
  listOrderPickings,
  readOrderEngine,
} from '../services/erp-odoo-orders.js';
import { createQuotation as createOdooQuotation } from '../services/erp-odoo.js';
// 【2026-11-06】询盘/报价的单据本体落 Odoo（草稿 sale.order）；作废只走 action_cancel，不删。
import {
  createDraftSaleDoc,
  restoreSaleDoc,
  voidSaleDoc,
} from '../services/trade-odoo-doc.js';
// 【2026-11-06】订单确认 → 自动生成采购申请 + 站内待办（业务决定：自动生成）
import { ensurePurchaseRequest } from '../services/purchase-request.js';
import { canPushOrderToErp } from '../services/business/order-permissions.js';
// 【2026-11-06】实收回款必须记账到 Odoo：核销未付发票，或（未开票时）记预收。
import {
  createStandalonePayment,
  payInvoice,
} from '../services/erp-odoo-invoices.js';
import { logger } from '../logger.js';
import {
  nowIso,
  randomUUID,
  writeAudit,
  findByIdempotencyKey,
} from '../services/business/shared.js';
import {
  INQUIRY_STATUS_FLOW,
  QUOTATION_STATUS_FLOW,
  ORDER_STATUS_FLOW,
  SAMPLE_STATUS_FLOW,
  FULFILLMENT_MILESTONES,
  canTransition,
  quotationMarginRate,
} from '../services/business/rules.js';

const trade = new Hono<{ Variables: Variables }>();
trade.use('*', authMiddleware);

const now = nowIso;

function docTypeName(code: string): string {
  return docTypeMap().get(code)?.name ?? code;
}

// ── 通用工具 ─────────────────────────────────────────────────────────────────

/** 单号生成：INQ-YYMM-0001（按 owner + 前缀 + 年月计数） */
function genNo(
  prefix: string,
  table: string,
  noColumn: string,
  ownerUserId: string,
): string {
  const ym = now().slice(2, 7).replace('-', '');
  const base = `${prefix}-${ym}-`;
  const row = getDb()
    .prepare(
      `SELECT COUNT(*) AS n FROM ${table} WHERE owner_user_id = ? AND ${noColumn} LIKE ?`,
    )
    .get(ownerUserId, `${base}%`) as { n: number };
  return `${base}${String(row.n + 1).padStart(4, '0')}`;
}

/** 客户可见性：公海全员可见；私海 admin 全见、member 仅自己 */
/**
 * 客户可见性：admin 全见；member 只见「公海」或自己负责的。
 *
 * 🔴 2026-11-06：CRM 已切 Odoo，客户 id 是 `odo:<lead_id>`，而旧实现只查
 *    `crm_customers`（旧引擎表）⇒ **任何 Odoo 客户都被判「不存在或不可见」**，
 *    `POST /inquiries` 一律 404。这是「询价单录不进询盘管理」的第二道墙
 *    （第一道是网关目录里没有询盘端点，AI 根本不知道有这个接口）。
 */
async function customerVisible(
  user: AuthUser,
  customerId: string,
): Promise<boolean> {
  if (hasGlobalDataAccess(user)) return true;
  const raw = String(customerId || '').trim();
  const hit = /^odo:(\d+)$/.exec(raw);
  if (hit) {
    try {
      const rows = (await odooCallKw('crm.lead', 'read', [[Number(hit[1])]], {
        fields: ['user_id'],
      })) as Array<{ user_id: [number, string] | false }>;
      const lead = rows[0];
      if (!lead) return false;
      const odooUid = Array.isArray(lead.user_id) ? lead.user_id[0] : null;
      // 没有负责人 = 公海，人人可见（与 CRM 列表的可见口径一致）
      if (!odooUid) return true;
      return hcUserIdOf(odooUid) === user.id;
    } catch {
      return false;
    }
  }
  // 🔴 2026-11-25（docs/169）：本地 crm_customers 已删除，只有 `odo:<lead_id>` 形式的
  //   客户 id 存在。历史本地 uuid 客户已不存在 ⇒ 判不可见（原来那段查本地表必然会
  //   在表缺失后抛错，反而让整条询盘链路 500）。
  return false;
}

function loadOwnedRow(
  user: AuthUser,
  table: string,
  id: string,
): Record<string, unknown> | null {
  const row = getDb()
    .prepare(`SELECT * FROM ${table} WHERE id = ? AND deleted_at IS NULL`)
    .get(id) as Record<string, unknown> | undefined;
  if (!row) return null;
  if (!hasGlobalDataAccess(user) && row.owner_user_id !== user.id) return null;
  return row;
}

/**
 * 作废 / 撤销作废用的取行：**不看归属，只看存在**。
 *
 * 🔴 2026-11-07 业务要求：「作废不止管理员可以作废，所有人都可以作废」。
 *    原先走 `loadOwnedRow`，非管理员点别人名下的单直接 404「单据不存在」，
 *    以及「已确认订单需要管理员作废」的 403 —— 两条都会挡住业务自己纠错。
 *    放开后谁作废的、什么时候、为什么，仍然全部写进 biz_audit_log / 订单事件。
 */
function loadRowForVoid(table: string, id: string): Record<string, unknown> | null {
  const row = getDb()
    .prepare(`SELECT * FROM ${table} WHERE id = ? AND deleted_at IS NULL`)
    .get(id) as Record<string, unknown> | undefined;
  return row ?? null;
}

/**
 * 列表负责人筛选。
 *
 * 2026-11-07 业务口径（重要）：**业务岗隔离、职能岗不隔离**。
 *   - 业务岗（users.data_scope='self'，默认）：只看自己负责的 + 未分配；
 *   - 职能岗（data_scope='all'：采购/单证/车间/财务）与 admin：默认就是「全部」，
 *     不再按负责人切分 —— 采购看不到全公司的单就没法接单、确认采购。
 *
 * 为什么默认收紧（历史）：Odoo 直读后，引擎建单用的是 API 账号（uid=5「Waimao API」），
 * 映射不到具体人 → `owner_user_id` 为空，于是全员的列表里都会混进别人的单。
 *
 * 🔴 为什么 `mine` **还要带上「未分配」**：引擎代建的单（对话/导入/智能体）负责人
 *    落成空串，线上 8 张单有 6 张是这种情况。若严格只认 `owner = 我`，业务打开
 *    页面就是全空 —— 那不是「只看自己的」，那是「什么都没有」。所以 `mine` 的口径是
 *    「我负责的 + 没主的」，别人的（salesd / admin 名下）照样过滤掉。
 */
function ownerScopeOf(
  c: { req: { query: (k: string) => string | undefined } },
  user: AuthUser,
): { mode: 'all' | 'mine' | 'user'; userId: string | null } {
  const global = hasGlobalDataAccess(user);
  const raw = String(c.req.query('owner') ?? '').trim();
  // 未显式指定：职能岗默认「全部」，业务岗默认「我的」
  if (raw === '') {
    return global ? { mode: 'all', userId: null } : { mode: 'mine', userId: user.id };
  }
  if (raw === 'all') {
    return global ? { mode: 'all', userId: null } : { mode: 'mine', userId: user.id };
  }
  if (raw === 'mine' || raw === 'me') return { mode: 'mine', userId: user.id };
  return { mode: 'user', userId: raw };
}

/** 行是否命中负责人筛选。 */
function ownerHit(
  scope: { mode: 'all' | 'mine' | 'user'; userId: string | null },
  ownerUserId: string | null | undefined,
): boolean {
  if (scope.mode === 'all') return true;
  const owner = String(ownerUserId ?? '');
  if (scope.userId && owner === scope.userId) return true;
  // 只有「我的」口径才把未分配算进来；指定某个业务员时不含未分配
  return scope.mode === 'mine' && owner === '';
}

/**
 * 作废单口径：**默认不列**，只有显式筛选才出现。
 *
 * 2026-11-07 用户要求「订单中心过滤作废的订单，作废订单需要单独筛选作废的订单才出现」。
 * 为什么放在后端而不是只靠前端过滤：列表除了页面，还被数字员工 / 业务卡片 / 报表
 * 直接调用，默认带一堆灰掉的作废单会污染统计口径。
 *
 * 参数：`?voided=all` 含作废；`?voided=only` 只看作废；缺省 = 隐藏。
 * 另外：显式传 `status=已作废|已取消` 时自动按 only 处理 —— 否则调用方选了作废状态
 * 却拿到空列表（这是最容易踩的坑）。
 */
const VOID_STATUSES = ['已作废', '已取消'];

function voidScopeOf(
  c: { req: { query: (k: string) => string | undefined } },
  status?: string | null,
): 'hide' | 'all' | 'only' {
  if (status && VOID_STATUSES.includes(status)) return 'only';
  const raw = String(c.req.query('voided') ?? 'hide').trim().toLowerCase();
  if (raw === 'all' || raw === 'include' || raw === 'with') return 'all';
  if (raw === 'only' || raw === 'voided') return 'only';
  return 'hide';
}

function voidHit(scope: 'hide' | 'all' | 'only', status: string): boolean {
  const isVoid = VOID_STATUSES.includes(status);
  if (scope === 'only') return isVoid;
  if (scope === 'hide') return !isVoid;
  return true;
}

// ── 【T10】Trade 域组织化可见性（对齐 CRM 模型） ───────────────────────────
// ① admin 全见 ② owner 本人 ③ 公海标记（trade_inquiries.tags 含「公海」，
//    全员可见可认领）④ org_owner/org_manager 可见本组织全部成员数据
//    ⑤ 同 org 普通成员：不见他人私数据（写权限不变，仅放开读）

const TRADE_PUBLIC_POOL_TAG = '公海';

/** 当前行是否带公海标记（仅询盘表支持；其他表恒 false） */
function isTradePublicPool(table: string, row: Record<string, unknown>): boolean {
  if (table !== 'trade_inquiries') return false;
  return String(row.tags ?? '').includes(TRADE_PUBLIC_POOL_TAG);
}

/**
 * 行级可见判定（读路径；写路径仍走 loadOwnedRow 不放宽）。
 * 返回 true=当前用户可见该行。
 */
export function canViewTradeRow(
  user: AuthUser,
  table: string,
  row: Record<string, unknown>,
): boolean {
  if (hasGlobalDataAccess(user)) return true;
  if (row.owner_user_id === user.id) return true;
  if (isTradePublicPool(table, row)) return true;
  // ④ 组织管理账号（org_owner/org_admin）：见本 org 全部成员数据
  const ctx = resolveUserOrg(user.id);
  if (ctx && (ctx.org_role === 'org_owner' || ctx.org_role === 'org_manager')) {
    const ownerOrg = getDb()
      .prepare('SELECT org_id FROM users WHERE id = ?')
      .get(String(row.owner_user_id)) as { org_id: string | null } | undefined;
    return !!ownerOrg && ownerOrg.org_id === ctx.org_id;
  }
  return false;
}

/** loadOwnedRow 的读路径组织感知版：不可见统一返回 null（404 语义与现有一致）。 */
function loadVisibleTradeRow(
  user: AuthUser,
  table: string,
  id: string,
): Record<string, unknown> | null {
  const row = getDb()
    .prepare(`SELECT * FROM ${table} WHERE id = ? AND deleted_at IS NULL`)
    .get(id) as Record<string, unknown> | undefined;
  if (!row) return null;
  return canViewTradeRow(user, table, row) ? row : null;
}

/**
 * 列表 WHERE 作用域（对齐上述四层）：
 *   admin → 空条件全量；org_owner/org_manager → 本 org 全员；
 *   普通成员 → 自己 +（仅询盘表）公海。
 */
export function tradeListScope(
  user: AuthUser,
  table: string,
): { sql: string; params: unknown[] } {
  if (hasGlobalDataAccess(user)) return { sql: '', params: [] };
  const ctx = resolveUserOrg(user.id);
  if (ctx && (ctx.org_role === 'org_owner' || ctx.org_role === 'org_manager')) {
    return {
      sql: ' AND owner_user_id IN (SELECT id FROM users WHERE org_id = ?)',
      params: [ctx.org_id],
    };
  }
  if (table === 'trade_inquiries') {
    return {
      sql: " AND (owner_user_id = ? OR tags LIKE ?)",
      params: [user.id, `%${TRADE_PUBLIC_POOL_TAG}%`],
    };
  }
  return { sql: ' AND owner_user_id = ?', params: [user.id] };
}

/** 订单行转响应：cost_amount 仅 admin；毛利率 admin 实时计算 */
function rowToOrder(
  user: AuthUser,
  row: Record<string, unknown>,
): Record<string, unknown> {
  if (user.role !== 'admin') {
    const { cost_amount, ...rest } = row;
    void cost_amount;
    return rest;
  }
  const rate = quotationMarginRate(
    Number(row.total_amount ?? 0),
    Number(row.cost_amount ?? 0),
  );
  return { ...row, margin_rate: rate };
}

function writeOrderEvent(
  orderId: string,
  eventType: string,
  fromStatus: string | null,
  toStatus: string | null,
  summary: string,
  operatorId: string,
): void {
  getDb()
    .prepare(
      'INSERT INTO trade_order_events (id, order_id, event_type, from_status, to_status, summary, operator_id, created_at) VALUES (?,?,?,?,?,?,?,?)',
    )
    .run(
      randomUUID(),
      orderId,
      eventType,
      fromStatus,
      toStatus,
      summary,
      operatorId,
      now(),
    );
}

/** 为新订单生成履约十节点里程碑 */
function insertMilestones(orderId: string): void {
  const db = getDb();
  FULFILLMENT_MILESTONES.forEach((name, i) => {
    db.prepare(
      'INSERT INTO trade_order_milestones (id, order_id, name, status, sort, created_at, updated_at) VALUES (?,?,?,?,?,?,?)',
    ).run(randomUUID(), orderId, name, 'pending', i, now(), now());
  });
}

// ── 询盘 ─────────────────────────────────────────────────────────────────────

// 🔴 2026-11-06：询盘列表直读 Odoo 草稿 `sale.order`（docs/43、44）。
//    本地 `trade_inquiries` 只提供状态机/来源/公海标记，不再是列表的事实源；
//    Odoo 不可用时降级回 SQLite，页面不白屏但带 `_degraded` 标记。
trade.get('/inquiries', async (c) => {
  const user = c.get('user') as AuthUser;
  const status = c.req.query('status');
  const customerId = c.req.query('customer_id');
  // 负责人口径与订单页一致：默认只看自己的（2026-11-07 业务要求）
  const owner = ownerScopeOf(c, user);
  // 作废单默认隐藏，需 `?voided=only|all` 才出现
  const voidScope = voidScopeOf(c, status);
  try {
    const { listInquiryRows } = await import('../services/business/doc-source.js');
    let rows = await listInquiryRows(user);
    rows = rows.filter((r) => ownerHit(owner, r.owner_user_id));
    rows = rows.filter((r) => voidHit(voidScope, r.status));
    if (status) rows = rows.filter((r) => r.status === status);
    if (customerId) rows = rows.filter((r) => r.customer_id === customerId);
    return c.json({ inquiries: rows, _source: 'odoo' });
  } catch (err) {
    logger.warn(
      { err: (err as Error).message?.slice(0, 120) },
      '[trade] 询盘列表读 Odoo 失败，降级 SQLite',
    );
  }

  const scope = tradeListScope(user, 'trade_inquiries');
  const conds: string[] = ['deleted_at IS NULL'];
  const params: unknown[] = [];
  if (scope.sql) {
    conds.push(scope.sql.replace(/^ AND /, ''));
    params.push(...scope.params);
  }
  if (owner.mode === 'mine') {
    // 我的 = 我负责的 + 未分配（引擎代建的单没有负责人）
    conds.push("(owner_user_id = ? OR owner_user_id IS NULL OR owner_user_id = '')");
    params.push(owner.userId);
  } else if (owner.mode === 'user') {
    conds.push('owner_user_id = ?');
    params.push(owner.userId);
  }
  if (voidScope === 'hide') {
    conds.push("status NOT IN ('已作废','已取消')");
  } else if (voidScope === 'only' && !status) {
    conds.push("status IN ('已作废','已取消')");
  }
  if (status) {
    conds.push('status = ?');
    params.push(status);
  }
  if (customerId) {
    conds.push('customer_id = ?');
    params.push(customerId);
  }
  const rows = getDb()
    .prepare(
      `SELECT * FROM trade_inquiries WHERE ${conds.join(' AND ')} ORDER BY created_at DESC LIMIT 200`,
    )
    .all(...params);
  return c.json({ inquiries: rows, _source: 'sqlite', _degraded: true });
});

trade.post('/inquiries', async (c) => {
  const user = c.get('user') as AuthUser;
  const body = await c.req.json().catch(() => null);
  const customerId = String(body?.customer_id ?? '');
  if (!customerId || !(await customerVisible(user, customerId))) {
    return c.json({ error: '客户不存在或不可见' }, 404);
  }
  const idempotencyKey = body?.idempotency_key
    ? String(body.idempotency_key)
    : null;
  if (idempotencyKey) {
    const replay = findByIdempotencyKey(
      'trade_inquiries',
      user.id,
      idempotencyKey,
    );
    if (replay) return c.json({ inquiry: replay, replayed: true });
  }
  const title = String(body?.title ?? '').trim();
  if (!title) return c.json({ error: 'title 必填' }, 400);
  const items = Array.isArray(body?.items) ? body.items : [];
  const lines = itemsToLines(items);
  if (!lines.length) {
    return c.json(
      {
        error:
          '询盘至少要有一行明细（品名 + 数量）。Odoo 里「询盘」就是一张草稿报价单，没有明细建不出来。',
        hint: { items: '[{ name, qty, unit, price }]' },
      },
      400,
    );
  }

  // 🔴 2026-11-06：询盘的单据本体写 Odoo（草稿 sale.order），本地那行只是
  //    状态机 + 扩展。顺序不能反：Odoo 失败就 502，本地一行不留 ——
  //    否则又会出现「本地看得见、Odoo 里没有」的孤岛（询价单落错位置的根因）。
  const partnerId = await resolveOdooPartnerId(customerId).catch(() => null);
  if (!partnerId) {
    return c.json(
      { error: '客户在 Odoo 里没有对应档案，无法建询盘（请先在 CRM 里补全该客户）' },
      400,
    );
  }
  let doc: { odooId: number; name: string };
  try {
    doc = await createDraftSaleDoc({
      partnerId,
      currency: String(body?.currency ?? 'USD'),
      note: [title, String(body?.remark ?? '')].filter(Boolean).join(' / '),
      lines,
      // 负责人写真实业务员（Odoo user_id），否则落成 API 账号 ⇒ 列表里全员可见
      ownerUid: odooUidOf(user.id),
    });
  } catch (err) {
    logger.error(
      { err: (err as Error).message?.slice(0, 200) },
      '[trade] 新建询盘写 Odoo 失败',
    );
    return c.json(
      { error: `写入 Odoo 失败：${(err as Error).message?.slice(0, 200)}` },
      502,
    );
  }

  const id = randomUUID();
  const no = genNo('INQ', 'trade_inquiries', 'inquiry_no', user.id);
  getDb()
    .prepare(
      `INSERT INTO trade_inquiries (
        id, owner_user_id, customer_id, inquiry_no, title, source, channel,
        status, expected_qty, currency, items, remark, idempotency_key,
        version, created_by, created_at, updated_at, erp_id, erp_no
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,1,?,?,?,?,?)`,
    )
    .run(
      id,
      user.id,
      customerId,
      no,
      title,
      String(body?.source ?? 'manual'),
      String(body?.channel ?? ''),
      '新建',
      String(body?.expected_qty ?? ''),
      String(body?.currency ?? 'USD'),
      JSON.stringify(items),
      String(body?.remark ?? ''),
      idempotencyKey,
      user.id,
      now(),
      now(),
      `odoo:${doc.odooId}`,
      doc.name,
    );
  writeAudit({
    ownerUserId: user.id,
    actorId: user.id,
    objectType: 'trade_inquiry',
    objectId: id,
    action: 'create',
    afterSummary: `${no} → Odoo ${doc.name}`,
  });
  return c.json(
    {
      inquiry: getDb()
        .prepare('SELECT * FROM trade_inquiries WHERE id = ?')
        .get(id),
      odoo_no: doc.name,
    },
    201,
  );
});

trade.post('/inquiries/:id/status', async (c) => {
  const user = c.get('user') as AuthUser;
  const body = await c.req.json().catch(() => null);
  const to = String(body?.status ?? '');
  const row = loadOwnedRow(user, 'trade_inquiries', c.req.param('id'));
  if (!row) return c.json({ error: '询盘不存在' }, 404);
  if (!canTransition(INQUIRY_STATUS_FLOW, String(row.status), to)) {
    return c.json(
      { error: `询盘状态不允许流转（${String(row.status)} → ${to}）` },
      400,
    );
  }
  getDb()
    .prepare(
      'UPDATE trade_inquiries SET status = ?, version = version + 1, updated_at = ? WHERE id = ?',
    )
    .run(to, now(), row.id);
  writeAudit({
    ownerUserId: String(row.owner_user_id),
    actorId: user.id,
    objectType: 'trade_inquiry',
    objectId: String(row.id),
    action: `status:${to}`,
    beforeSummary: String(row.status),
    afterSummary: to,
  });
  return c.json({ ok: true });
});

trade.post('/inquiries/:id/close', async (c) => {
  const user = c.get('user') as AuthUser;
  const body = await c.req.json().catch(() => ({}));
  const row = loadOwnedRow(user, 'trade_inquiries', c.req.param('id'));
  if (!row) return c.json({ error: '询盘不存在' }, 404);
  if (!canTransition(INQUIRY_STATUS_FLOW, String(row.status), '已丢失')) {
    return c.json(
      { error: `状态不允许关闭（当前「${String(row.status)}」）` },
      400,
    );
  }
  getDb()
    .prepare(
      "UPDATE trade_inquiries SET status = '已丢失', remark = ?, version = version + 1, updated_at = ? WHERE id = ?",
    )
    .run(
      body?.reason
        ? `${String(row.remark ?? '')} 关闭原因：${String(body.reason)}`.trim()
        : row.remark,
      now(),
      row.id,
    );
  writeAudit({
    ownerUserId: String(row.owner_user_id),
    actorId: user.id,
    objectType: 'trade_inquiry',
    objectId: String(row.id),
    action: 'close',
    beforeSummary: String(row.status),
  });
  return c.json({ ok: true });
});

trade.post('/inquiries/:id/convert-to-quotation', async (c) => {
  const user = c.get('user') as AuthUser;
  const body = await c.req.json().catch(() => ({}));
  const row = loadOwnedRow(user, 'trade_inquiries', c.req.param('id'));
  if (!row) return c.json({ error: '询盘不存在' }, 404);
  const idempotencyKey = body?.idempotency_key
    ? String(body.idempotency_key)
    : null;
  if (idempotencyKey) {
    const replay = findByIdempotencyKey(
      'trade_quotations',
      user.id,
      idempotencyKey,
    );
    if (replay) return c.json({ quotation: replay, replayed: true });
  }
  if (!canTransition(INQUIRY_STATUS_FLOW, String(row.status), '已报价')) {
    return c.json(
      {
        error: `询盘状态不允许转报价（当前「${String(row.status)}」，需为「跟进中」）`,
      },
      400,
    );
  }
  const id = randomUUID();
  const no = genNo('QT', 'trade_quotations', 'quotation_no', user.id);
  const db = getDb();
  const tx = db.transaction(() => {
    db.prepare(
      `INSERT INTO trade_quotations (
        id, owner_user_id, inquiry_id, customer_id, quotation_no, currency,
        exchange_rate, total_amount, valid_until, status, current_version,
        idempotency_key, version, created_by, created_at, updated_at, erp_id
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,1,?,?,?,?)`,
    ).run(
      id,
      user.id,
      String(row.id),
      String(row.customer_id ?? ''),
      no,
      String(body?.currency ?? row.currency ?? 'USD'),
      Number(body?.exchange_rate ?? 1) || 1,
      Number(body?.total_amount ?? 0) || 0,
      body?.valid_until ? String(body.valid_until) : null,
      '草稿',
      1,
      idempotencyKey,
      user.id,
      now(),
      now(),
      // 🔴 转报价不新建 Odoo 单据：询盘那张草稿 sale.order 就是报价单，
      //    erp_id 直接继承，否则会出现「两张 Odoo 单、一张本地报价」的错位。
      row.erp_id ? String(row.erp_id) : null,
    );
    db.prepare(
      'INSERT INTO trade_quotation_versions (id, quotation_id, version_no, snapshot, status, created_by, created_at) VALUES (?,?,?,?,?,?,?)',
    ).run(
      randomUUID(),
      id,
      1,
      JSON.stringify({
        currency: String(body?.currency ?? row.currency ?? 'USD'),
        total_amount: Number(body?.total_amount ?? 0) || 0,
        items: Array.isArray(body?.items) ? body.items : [],
        remark: String(body?.remark ?? ''),
      }),
      '草稿',
      user.id,
      now(),
    );
    db.prepare(
      "UPDATE trade_inquiries SET status = '已报价', converted_quotation_id = ?, version = version + 1, updated_at = ? WHERE id = ?",
    ).run(id, now(), row.id);
  });
  tx();
  writeAudit({
    ownerUserId: user.id,
    actorId: user.id,
    objectType: 'trade_quotation',
    objectId: id,
    action: 'create_from_inquiry',
    afterSummary: `${no} ← ${String(row.inquiry_no)}`,
  });
  return c.json(
    {
      quotation: getDb()
        .prepare('SELECT * FROM trade_quotations WHERE id = ?')
        .get(id),
    },
    201,
  );
});

// ── 作废 / 撤销作废（2026-11-06 业务决定：只作废不删）─────────────────────
//
// 为什么不是删除：
//   ① 已生效单据在 Odoo 里已经有会计/库存影响，物理删除会让账断掉；
//   ② 软删会让「这张单为什么没了」永远查不清。
// 作废 = Odoo `action_cancel` + 保留单号；谁、何时、为什么作废全部留痕。

type VoidDocKind = 'inquiry' | 'quotation' | 'order';

/** `so:<id>` = 只在 Odoo 里存在、没有本地扩展行的单据（列表直读后会遇到）。 */
function odooOnlyId(raw: string): number | null {
  const hit = /^so:(\d+)$/.exec(raw);
  return hit ? Number(hit[1]) : null;
}

/** 作废/恢复 Odoo 孤单：只动 Odoo，本地无行可写。 */
async function voidOdooOnlyDoc(
  odooId: number,
  act: 'void' | 'unvoid',
  reason: string,
): Promise<{ ok: true; state: string; warnings: string[] }> {
  const out =
    act === 'void'
      ? await voidSaleDoc(`odoo:${odooId}`, reason || undefined)
      : await restoreSaleDoc(`odoo:${odooId}`);
  return { ok: true, state: out.state, warnings: out.warnings };
}

/**
 * 取本地行对应的 Odoo 单据引用。
 *
 * 🔴 订单表列名是 `erp_order_id`，询盘/报价是 `erp_id`。统一读 `erp_id` 会让
 *    「作废订单」永远认为「Odoo 里没有这张单」，只改本地状态 —— 表面上返回 200，
 *    Odoo 那边订单还是活的，是最容易漏的一类假成功。
 */
function erpRefOf(kind: VoidDocKind, row: Record<string, unknown>): string | null {
  const raw = kind === 'order' ? (row.erp_order_id ?? row.erp_id) : row.erp_id;
  const s = String(raw ?? '').trim();
  return s || null;
}

const VOID_DOC: Record<
  VoidDocKind,
  { table: string; type: string; label: string; voidStatus: string }
> = {
  inquiry: { table: 'trade_inquiries', type: 'trade_inquiry', label: '询盘', voidStatus: '已作废' },
  quotation: { table: 'trade_quotations', type: 'trade_quotation', label: '报价', voidStatus: '已作废' },
  order: { table: 'trade_sales_orders', type: 'trade_sales_order', label: '订单', voidStatus: '已取消' },
};

for (const [kind, base] of [
  ['inquiry', '/inquiries'],
  ['quotation', '/quotations'],
  ['order', '/orders'],
] as Array<[VoidDocKind, string]>) {
  trade.post(`${base}/:id/void`, async (c) => {
    const user = c.get('user') as AuthUser;
    const body = await c.req.json().catch(() => ({}));
    const reason = String(body?.reason ?? '').trim();
    const meta = VOID_DOC[kind];
    // Odoo 直读后列表会出现「只有 Odoo、没有本地行」的单据：照样允许作废
    const onlyOdoo = odooOnlyId(c.req.param('id'));
    if (onlyOdoo != null) {
      try {
        const out = await voidOdooOnlyDoc(onlyOdoo, 'void', reason);
        return c.json({ ok: true, status: meta.voidStatus, warnings: out.warnings });
      } catch (e) {
        return c.json({ error: (e as Error).message }, 400);
      }
    }
    // 作废不限归属、不限角色（2026-11-07 业务要求：所有人都可以作废）
    const row = loadRowForVoid(meta.table, c.req.param('id'));
    if (!row) return c.json({ error: `${meta.label}不存在` }, 404);
    if (row.voided_at) {
      return c.json({ ok: true, already: true, status: row.status });
    }

    const warnings: string[] = [];
    try {
      const out = await voidSaleDoc(erpRefOf(kind, row), reason || undefined);
      warnings.push(...out.warnings);
    } catch (e) {
      const msg = (e as Error).message;
      if (/不在 Odoo/.test(msg)) {
        warnings.push('该单据是历史本地单据（Odoo 里没有对应单据），只作废本地状态');
      } else {
        return c.json({ error: msg }, 400);
      }
    }

    getDb()
      .prepare(
        `UPDATE ${meta.table}
           SET status = ?, void_prev_status = ?, voided_at = ?, void_reason = ?,
               version = version + 1, updated_at = ?
         WHERE id = ?`,
      )
      .run(meta.voidStatus, String(row.status), now(), reason, now(), row.id);

    writeAudit({
      ownerUserId: String(row.owner_user_id),
      actorId: user.id,
      objectType: meta.type,
      objectId: String(row.id),
      action: 'void',
      beforeSummary: String(row.status),
      afterSummary: `${meta.voidStatus}${reason ? `（${reason}）` : ''}`,
    });
    if (kind === 'order') {
      writeOrderEvent(
        String(row.id),
        'void',
        String(row.status),
        meta.voidStatus,
        `作废${reason ? `：${reason}` : ''}`,
        user.id,
      );
    }
    return c.json({ ok: true, status: meta.voidStatus, warnings });
  });

  trade.post(`${base}/:id/unvoid`, async (c) => {
    const user = c.get('user') as AuthUser;
    const meta = VOID_DOC[kind];
    const onlyOdoo = odooOnlyId(c.req.param('id'));
    if (onlyOdoo != null) {
      try {
        const out = await voidOdooOnlyDoc(onlyOdoo, 'unvoid', '');
        return c.json({ ok: true, status: out.state === 'draft' ? '草稿' : out.state, warnings: out.warnings });
      } catch (e) {
        return c.json({ error: (e as Error).message }, 400);
      }
    }
    // 撤销作废同样不限归属、不限角色（与作废同口径）
    const row = loadRowForVoid(meta.table, c.req.param('id'));
    if (!row) return c.json({ error: `${meta.label}不存在` }, 404);
    if (!row.voided_at) return c.json({ ok: true, already: true, status: row.status });

    const warnings: string[] = [];
    try {
      const out = await restoreSaleDoc(erpRefOf(kind, row));
      warnings.push(...out.warnings);
    } catch (e) {
      const msg = (e as Error).message;
      if (/不在 Odoo/.test(msg)) {
        warnings.push('该单据是历史本地单据（Odoo 里没有对应单据），只恢复本地状态');
      } else {
        return c.json({ error: msg }, 400);
      }
    }

    // 订单撤销作废后 Odoo 会回到 draft（草稿=报价单），本地也必须对齐，不能直接回「已确认」
    const prev = String(row.void_prev_status ?? '').trim();
    const restored = kind === 'order' ? '草稿' : prev || '新建';
    getDb()
      .prepare(
        `UPDATE ${meta.table}
           SET status = ?, voided_at = NULL, void_reason = NULL, void_prev_status = NULL,
               version = version + 1, updated_at = ?
         WHERE id = ?`,
      )
      .run(restored, now(), row.id);
    writeAudit({
      ownerUserId: String(row.owner_user_id),
      actorId: user.id,
      objectType: meta.type,
      objectId: String(row.id),
      action: 'unvoid',
      beforeSummary: String(row.status),
      afterSummary: restored,
    });
    return c.json({ ok: true, status: restored, warnings });
  });
}

// ── 报价 ─────────────────────────────────────────────────────────────────────

// 🔴 2026-11-06：报价列表同样直读 Odoo（sale.order sent / 已转报价的草稿）
trade.get('/quotations', async (c) => {
  const user = c.get('user') as AuthUser;
  const status = c.req.query('status');
  const customerId = c.req.query('customer_id');
  const owner = ownerScopeOf(c, user);
  const voidScope = voidScopeOf(c, status);
  try {
    const { listQuotationRows } = await import('../services/business/doc-source.js');
    let rows = await listQuotationRows(user);
    rows = rows.filter((r) => ownerHit(owner, r.owner_user_id));
    rows = rows.filter((r) => voidHit(voidScope, r.status));
    if (status) rows = rows.filter((r) => r.status === status);
    if (customerId) rows = rows.filter((r) => r.customer_id === customerId);
    return c.json({ quotations: rows, _source: 'odoo' });
  } catch (err) {
    logger.warn(
      { err: (err as Error).message?.slice(0, 120) },
      '[trade] 报价列表读 Odoo 失败，降级 SQLite',
    );
  }

  const scope = tradeListScope(user, 'trade_quotations');
  const conds: string[] = ['deleted_at IS NULL'];
  const params: unknown[] = [];
  if (scope.sql) {
    conds.push(scope.sql.replace(/^ AND /, ''));
    params.push(...scope.params);
  }
  if (owner.mode === 'mine') {
    // 我的 = 我负责的 + 未分配（引擎代建的单没有负责人）
    conds.push("(owner_user_id = ? OR owner_user_id IS NULL OR owner_user_id = '')");
    params.push(owner.userId);
  } else if (owner.mode === 'user') {
    conds.push('owner_user_id = ?');
    params.push(owner.userId);
  }
  if (voidScope === 'hide') {
    conds.push("status NOT IN ('已作废','已取消')");
  } else if (voidScope === 'only' && !status) {
    conds.push("status IN ('已作废','已取消')");
  }
  if (status) {
    conds.push('status = ?');
    params.push(status);
  }
  if (customerId) {
    conds.push('customer_id = ?');
    params.push(customerId);
  }
  const rows = getDb()
    .prepare(
      `SELECT * FROM trade_quotations WHERE ${conds.join(' AND ')} ORDER BY created_at DESC LIMIT 200`,
    )
    .all(...params);
  return c.json({ quotations: rows, _source: 'sqlite', _degraded: true });
});

trade.get('/quotations/:id', async (c) => {
  const user = c.get('user') as AuthUser;
  const rawId = c.req.param('id');
  const row = loadVisibleTradeRow(user, 'trade_quotations', rawId);
  if (row) {
    const versions = getDb()
      .prepare(
        'SELECT id, version_no, snapshot, status, approved_by, approved_at, created_by, created_at FROM trade_quotation_versions WHERE quotation_id = ? ORDER BY version_no DESC',
      )
      .all(row.id);
    return c.json({ quotation: row, versions });
  }

  // docs/167 §4 B3-1：纯 Odoo 报价的列表行 id 就是 `so:<n>`，本地没有扩展行。
  //   回落必须走**列表同一函数**（listQuotationRows），否则可见性口径会分叉成
  //   「列表看得见、详情 404」（§7 方案 E 已否）。
  if (/^so:\d+$/.test(rawId)) {
    try {
      const { listQuotationRows } = await import('../services/business/doc-source.js');
      const hit = (await listQuotationRows(user)).find((r) => r.id === rawId);
      if (hit) {
        return c.json({
          quotation: hit,
          versions: [],
          _source: 'odoo',
          _odoo_only: true,
        });
      }
    } catch (err) {
      // 读不到 Odoo 时说"不存在"就是撒谎：单可能在，只是查不到
      const msg = (err as Error).message?.slice(0, 200) ?? '';
      logger.warn({ err: msg }, '[trade] 报价详情回落 Odoo 失败');
      return c.json({ error: `读取 Odoo 报价失败：${msg}` }, 502);
    }
  }
  return c.json({ error: '报价不存在' }, 404);
});

// ── 【T06②】报价单导出：GET /quotations/:id/export?format=html|pdf ──────────
//   权限与详情端点一致（loadOwnedRow）；已批准及之后的状态才允许导出（草稿/待审批 400）。
//   html：服务端渲染完整可打印报价单（含打印样式，浏览器 Ctrl+P 即 PDF——不引重型无头依赖）。
//   pdf：与 html 同体（打印样式已含 @page），Content-Disposition 按 .html 落地后打印即 PDF；
//        需要服务端直出 PDF 时由部署方接无头渲染，本期不引依赖。
const QUOTATION_EXPORT_ALLOWED = new Set(['已批准', '已发送', '已接受']);

function esc(s: unknown): string {
  return String(s ?? '')
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function renderQuotationHtml(
  q: Record<string, unknown>,
  customerName: string,
  items: Array<Record<string, unknown>>,
): string {
  const cur = String(q.currency ?? 'USD');
  const fmt = (n: unknown) => `${Number(n ?? 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${cur}`;
  const rows = items.map((it, i) => `
      <tr>
        <td class="num">${i + 1}</td>
        <td>${esc(it.name)}</td>
        <td class="num">${esc(it.qty)}</td>
        <td>${esc(it.unit)}</td>
        <td class="num">${esc(it.price)}</td>
        <td class="num">${fmt(Number(it.qty ?? 0) * Number(it.price ?? 0))}</td>
        <td>${esc(it.remark)}</td>
      </tr>`).join('');
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<title>报价单 ${esc(q.quotation_no)}</title>
<style>
  body { font-family: "Microsoft YaHei", "PingFang SC", sans-serif; color: #1f2937; margin: 40px; font-size: 13px; }
  header { display: flex; justify-content: space-between; border-bottom: 2px solid #1e3a8a; padding-bottom: 12px; }
  .company { font-size: 20px; font-weight: 700; color: #1e3a8a; }
  .muted { color: #6b7280; font-size: 12px; }
  h1 { font-size: 16px; margin: 24px 0 8px; }
  table.meta { width: 100%; border-collapse: collapse; margin-bottom: 16px; }
  table.meta td { padding: 4px 8px; }
  table.items { width: 100%; border-collapse: collapse; }
  table.items th, table.items td { border: 1px solid #d1d5db; padding: 6px 8px; text-align: left; }
  table.items th { background: #eff6ff; }
  td.num, th.num { text-align: right; }
  .total { margin-top: 12px; text-align: right; font-size: 15px; font-weight: 700; }
  .terms { margin-top: 20px; font-size: 12px; color: #374151; }
  footer { margin-top: 40px; border-top: 1px solid #d1d5db; padding-top: 10px; font-size: 11px; color: #6b7280; }
  @media print { body { margin: 12mm; } .noprint { display: none; } @page { size: A4; margin: 12mm; } }
</style></head><body>
<header>
  <div>
    <div class="company">三施科技 · SANSHI TECHNOLOGY</div>
    <div class="muted">Quotation / 报价单</div>
  </div>
  <div class="muted" style="text-align:right">
    <div><strong>${esc(q.quotation_no)}</strong></div>
    <div>日期：${esc(String(q.created_at ?? '').slice(0, 10))}</div>
  </div>
</header>

<table class="meta">
  <tr>
    <td style="width:50%"><strong>买方 / To：</strong>${esc(customerName)}</td>
    <td><strong>有效期 / Valid Until：</strong>${esc(String(q.valid_until ?? '以书面确认为准').slice(0, 10) || '以书面确认为准')}</td>
  </tr>
  <tr>
    <td><strong>币种 / Currency：</strong>${esc(cur)}</td>
    <td><strong>版本 / Version：</strong>v${esc(q.current_version)}</td>
  </tr>
</table>

<h1>报价明细 / Quotation Details</h1>
<table class="items">
  <thead><tr>
    <th class="num">#</th><th>品名 / Description</th><th class="num">数量 / Qty</th>
    <th>单位 / Unit</th><th class="num">单价 / Unit Price</th><th class="num">小计 / Amount</th><th>备注</th>
  </tr></thead>
  <tbody>${rows || '<tr><td colspan="7" class="muted">（无明细）</td></tr>'}</tbody>
</table>

<div class="total">总计 / TOTAL：${fmt(q.total_amount)}</div>

<div class="terms">
  <p><strong>条款说明：</strong>价格含包装费；付款方式与交期以双方确认为准；报价自有效期截止日前下单有效。</p>
  <p>Thank you for your inquiry. We look forward to your confirmation.</p>
</div>

<footer>
  <div>感谢您的询价，期待合作 —— Thank you for your business.</div>
  <div>本报价单由三施外贸工作台生成（${esc(q.quotation_no)} · v${esc(q.current_version)}）</div>
</footer>
<p class="noprint muted" style="text-align:center;margin-top:16px">提示：按 Ctrl+P 可另存为 PDF</p>
</body></html>`;
}

trade.get('/quotations/:id/export', async (c) => {
  const user = c.get('user') as AuthUser;
  const rawId = c.req.param('id');
  let row = loadVisibleTradeRow(user, 'trade_quotations', rawId);
  // docs/167 §4 B3-2：纯 Odoo 报价同样能导出（明细取列表行里的 items，不另查 Odoo）
  let onlyOdoo = false;
  if (!row && /^so:\d+$/.test(rawId)) {
    try {
      const { listQuotationRows } = await import('../services/business/doc-source.js');
      const hit = (await listQuotationRows(user)).find((r) => r.id === rawId);
      if (hit) {
        row = hit as unknown as Record<string, unknown>;
        onlyOdoo = true;
      }
    } catch (err) {
      const msg = (err as Error).message?.slice(0, 200) ?? '';
      logger.warn({ err: msg }, '[trade] 报价导出回落 Odoo 失败');
      return c.json({ error: `读取 Odoo 报价失败：${msg}` }, 502);
    }
  }
  if (!row) return c.json({ error: '报价不存在' }, 404);
  if (!QUOTATION_EXPORT_ALLOWED.has(String(row.status))) {
    return c.json({ error: `当前状态「${row.status}」不可导出（需先批准）` }, 400);
  }
  const format = String(c.req.query('format') ?? 'html').toLowerCase();
  if (format !== 'html' && format !== 'pdf') {
    return c.json({ error: 'format 仅支持 html|pdf' }, 400);
  }

  // 买方名：纯 Odoo 行直接用列表带的 partner 名；本地行按 customer_id 向 Odoo 要名字
  //（本地 crm_customers 已删除，见 docs/169 —— 取不到就显示 '—'，不编造）
  const db = getDb();
  let customerName = onlyOdoo ? String(row.customer_name ?? '') || '—' : '—';
  if (!onlyOdoo && row.customer_id) {
    const { getCustomer } = await import('../services/crm-odoo.js');
    const cu = await getCustomer(String(row.customer_id)).catch(() => null);
    if (cu?.name) customerName = cu.name;
  }
  // 明细：优先最新已批准版本快照，回落主行 items（quotations 主行无 items 列时为空）
  let items: Array<Record<string, unknown>> = [];
  if (onlyOdoo) {
    try {
      const parsed = JSON.parse(String(row.items ?? '[]'));
      if (Array.isArray(parsed)) items = parsed as Array<Record<string, unknown>>;
    } catch { /* 明细 JSON 坏了按无明细渲染 */ }
  }
  const ver = db
    .prepare("SELECT snapshot FROM trade_quotation_versions WHERE quotation_id = ? ORDER BY version_no DESC LIMIT 1")
    .get(String(row.id)) as { snapshot?: string } | undefined;
  if (ver?.snapshot) {
    try {
      const snap = JSON.parse(ver.snapshot) as { items?: Array<Record<string, unknown>> };
      if (Array.isArray(snap.items)) items = snap.items;
    } catch { /* 快照损坏按无明细渲染 */ }
  }
  if (items.length === 0 && Array.isArray((row as { items?: unknown }).items)) {
    items = (row as { items: Array<Record<string, unknown>> }).items;
  }

  const html = renderQuotationHtml(row, customerName, items);
  const safeNo = String(row.quotation_no ?? 'quotation').replace(/[^\w.-]/g, '_');
  return c.body(html, 200, {
    'content-type': 'text/html; charset=utf-8',
    'content-disposition': `attachment; filename="quotation-${safeNo}.html"`,
    'x-export-format': format, // pdf 与 html 同体（打印样式已备 @page；见端点注释）
  });
});

/** 报价编辑（仅草稿）：不可变追加新版本快照 */
trade.post('/quotations/:id', async (c) => {
  const user = c.get('user') as AuthUser;
  // docs/167 §4 B3：纯 Odoo 报价没有本地版本链，改本地会被读侧覆盖 → 明确拒绝
  if (/^so:\d+$/.test(c.req.param('id'))) {
    return c.json(
      { error: '该报价主数据在 Odoo，编辑请到 Odoo；本页只读' },
      409,
    );
  }
  const row = loadOwnedRow(user, 'trade_quotations', c.req.param('id'));
  if (!row) return c.json({ error: '报价不存在' }, 404);
  if (row.status !== '草稿') return c.json({ error: '仅草稿可编辑' }, 400);
  const body = await c.req.json().catch(() => null);
  const currency = String(body?.currency ?? row.currency);
  const exchangeRate = Number(body?.exchange_rate ?? row.exchange_rate) || 1;
  const totalAmount =
    body?.total_amount !== undefined
      ? Number(body.total_amount) || 0
      : Number(row.total_amount);
  const nextVersion = Number(row.current_version) + 1;
  const db = getDb();
  const tx = db.transaction(() => {
    db.prepare(
      `UPDATE trade_quotations SET currency = ?, exchange_rate = ?,
      total_amount = ?, valid_until = ?, current_version = ?,
      version = version + 1, updated_at = ? WHERE id = ?`,
    ).run(
      currency,
      exchangeRate,
      totalAmount,
      body?.valid_until ? String(body.valid_until) : row.valid_until,
      nextVersion,
      now(),
      row.id,
    );
    db.prepare(
      'INSERT INTO trade_quotation_versions (id, quotation_id, version_no, snapshot, status, created_by, created_at) VALUES (?,?,?,?,?,?,?)',
    ).run(
      randomUUID(),
      String(row.id),
      nextVersion,
      JSON.stringify({
        currency,
        exchange_rate: exchangeRate,
        total_amount: totalAmount,
        items: Array.isArray(body?.items) ? body.items : [],
        remark: String(body?.remark ?? ''),
      }),
      '草稿',
      user.id,
      now(),
    );
  });
  tx();
  return c.json({
    quotation: getDb()
      .prepare('SELECT * FROM trade_quotations WHERE id = ?')
      .get(row.id),
  });
});

function transitionQuotation(
  user: AuthUser,
  id: string,
  to: string,
):
  | { error: string; status: 400 | 403 | 404 }
  | { quotation: Record<string, unknown> } {
  const row = loadOwnedRow(user, 'trade_quotations', id);
  if (!row) return { error: '报价不存在', status: 404 };
  if (to === '已批准') {
    if (user.role !== 'admin') {
      return { error: '报价批准仅管理员可执行', status: 403 };
    }
    if (row.created_by === user.id) {
      return { error: '报价批准人不能是提交人本人（审批回避）', status: 403 };
    }
  }
  if (!canTransition(QUOTATION_STATUS_FLOW, String(row.status), to)) {
    return {
      error: `报价状态不允许流转（${String(row.status)} → ${to}）`,
      status: 400,
    };
  }
  const db = getDb();
  const tx = db.transaction(() => {
    db.prepare(
      'UPDATE trade_quotations SET status = ?, version = version + 1, updated_at = ? WHERE id = ?',
    ).run(to, now(), row.id);
    if (to === '已批准') {
      db.prepare(
        'UPDATE trade_quotation_versions SET status = ?, approved_by = ?, approved_at = ? WHERE quotation_id = ? AND version_no = ?',
      ).run(to, user.id, now(), row.id, row.current_version);
    }
  });
  tx();
  writeAudit({
    ownerUserId: String(row.owner_user_id),
    actorId: user.id,
    objectType: 'trade_quotation',
    objectId: String(row.id),
    action: `status:${to}`,
    beforeSummary: String(row.status),
    afterSummary: `${String(row.quotation_no)} → ${to}`,
  });
  return {
    quotation: getDb()
      .prepare('SELECT * FROM trade_quotations WHERE id = ?')
      .get(row.id) as Record<string, unknown>,
  };
}

/**
 * 纯 Odoo 报价（`so:<n>`）的动作端点（docs/171 Q1）。
 *
 * 以前这些端点对 `so:` 一律 404「报价不存在」—— 单据明明在，说"不存在"是撒谎
 * （`docs/167` 只修了详情与导出，动作端点漏了）。
 *
 * Odoo 侧能表达什么（实测）：
 *   - 没有审批流、没有"客户已接受"、没有拒绝/过期态 ⇒ 对应的本地动作明确 409；
 *   - `action_quotation_send` 只是**打开邮件编辑器**的向导，引擎不能代发
 *     ⇒ 「发送」也 409，不把状态改成 sent 假装发出了邮件；
 *   - 「转订单」= `action_confirm`，是真实可执行的，单独实现（见 convert-to-order）。
 */
function odooQuotationBlocked(
  rawId: string,
  action: 'submit' | 'approve' | 'send' | 'accept' | 'reject' | 'expire',
): { error: string; code: string } | null {
  if (!/^so:\d+$/.test(rawId)) return null;
  const table: Record<typeof action, string> = {
    submit: 'Odoo 报价没有审批流（审批是本地流程）—— 不需要提交审批，直接发送或转订单',
    approve: 'Odoo 报价没有审批态（审批是本地流程）—— 无需批准',
    send: 'Odoo 的「发送报价」会打开邮件编辑器（mail composer），引擎不能代发；请到 Odoo 里发送',
    accept: 'Odoo 没有「客户已接受」这一态 —— 客户接受后直接转订单（convert-to-order）',
    reject: 'Odoo 报价没有「已拒绝」态 —— 如需终止请在 Odoo 里作废',
    expire: 'Odoo 报价没有「已过期」态 —— 有效期是 valid_until 字段，不改报价状态',
  };
  return { error: table[action], code: `odoo_quotation_${action}_unsupported` };
}

trade.post('/quotations/:id/submit', (c) => {
  const user = c.get('user') as AuthUser;
  const blocked = odooQuotationBlocked(c.req.param('id'), 'submit');
  if (blocked) return c.json(blocked, 409);
  const r = transitionQuotation(user, c.req.param('id'), '待审批');
  if ('error' in r) return c.json({ error: r.error }, r.status);
  return c.json({ quotation: r.quotation });
});

trade.post('/quotations/:id/approve', (c) => {
  const user = c.get('user') as AuthUser;
  const blocked = odooQuotationBlocked(c.req.param('id'), 'approve');
  if (blocked) return c.json(blocked, 409);
  const r = transitionQuotation(user, c.req.param('id'), '已批准');
  if ('error' in r) return c.json({ error: r.error }, r.status);
  return c.json({ quotation: r.quotation });
});

trade.post('/quotations/:id/send', (c) => {
  const user = c.get('user') as AuthUser;
  const blocked = odooQuotationBlocked(c.req.param('id'), 'send');
  if (blocked) return c.json(blocked, 409);
  const r = transitionQuotation(user, c.req.param('id'), '已发送');
  if ('error' in r) return c.json({ error: r.error }, r.status);
  return c.json({ quotation: r.quotation });
});

trade.post('/quotations/:id/accept', (c) => {
  const user = c.get('user') as AuthUser;
  const blocked = odooQuotationBlocked(c.req.param('id'), 'accept');
  if (blocked) return c.json(blocked, 409);
  const r = transitionQuotation(user, c.req.param('id'), '已接受');
  if ('error' in r) return c.json({ error: r.error }, r.status);
  return c.json({ quotation: r.quotation });
});

trade.post('/quotations/:id/reject', (c) => {
  const user = c.get('user') as AuthUser;
  const blocked = odooQuotationBlocked(c.req.param('id'), 'reject');
  if (blocked) return c.json(blocked, 409);
  const r = transitionQuotation(user, c.req.param('id'), '已拒绝');
  if ('error' in r) return c.json({ error: r.error }, r.status);
  return c.json({ quotation: r.quotation });
});

trade.post('/quotations/:id/expire', (c) => {
  const user = c.get('user') as AuthUser;
  const blocked = odooQuotationBlocked(c.req.param('id'), 'expire');
  if (blocked) return c.json(blocked, 409);
  const r = transitionQuotation(user, c.req.param('id'), '已过期');
  if ('error' in r) return c.json({ error: r.error }, r.status);
  return c.json({ quotation: r.quotation });
});

trade.post('/quotations/:id/convert-to-order', async (c) => {
  const user = c.get('user') as AuthUser;
  const rawId = c.req.param('id');

  // docs/171 Q1：纯 Odoo 报价转订单 = `action_confirm`（客户接受在 Odoo 里就是这一步）。
  if (/^so:\d+$/.test(rawId)) {
    const odooId = Number(rawId.slice(3));
    const rows = (await odooCallKw('sale.order', 'read', [[odooId]], {
      fields: ['state', 'name'],
    })) as Array<{ state: string; name: string }>;
    if (!rows.length) return c.json({ error: '报价不存在' }, 404);

    // 注意：转成订单后（state=sale）这张单已经不在「报价列表」里，
    // 所以可见性要按它当前所在的列表判定 —— 否则重复转会被误报成「不存在」。
    if (rows[0].state === 'sale') {
      const { listOdooOrderRows, rowVisible } = await import(
        '../services/business/order-source.js'
      );
      const order = (await listOdooOrderRows()).find((r) => r.odoo_id === odooId);
      if (!order || !rowVisible(order, user)) {
        return c.json({ error: '报价不存在' }, 404);
      }
      return c.json(
        {
          error: '该报价已转为订单，请勿重复转换',
          order: { id: String(order.id), order_no: String(order.order_no) },
        },
        400,
      );
    }

    const { listQuotationRows } = await import('../services/business/doc-source.js');
    const visible = (await listQuotationRows(user)).some((q) => q.id === rawId);
    if (!visible) return c.json({ error: '报价不存在' }, 404);
    if (rows[0].state === 'cancel') {
      return c.json({ error: '该报价已作废，不能转订单' }, 400);
    }
    // `confirmQuotation` 的入参是引擎的 `odoo:<n>` 形态（parseOdooId 只认这个前缀），
    // 而本接口对外用的是报价列表的 `so:<n>` —— 内部换一次，返回仍用 `so:`。
    let out;
    try {
      out = await confirmQuotation(`odoo:${odooId}`);
    } catch (err) {
      return c.json(
        { error: `转订单失败：${(err as Error).message}` },
        400,
      );
    }
    writeAudit({
      ownerUserId: user.id,
      actorId: user.id,
      objectType: 'trade_quotation',
      objectId: rawId,
      action: 'convert_to_order',
      beforeSummary: rows[0].name,
      afterSummary: `Odoo ${out.data.orderNo}`,
    });
    return c.json({
      order: { id: rawId, order_no: out.data.orderNo },
      replayed: false,
      warnings: out.warnings,
    });
  }

  const body = await c.req.json().catch(() => ({}));
  const row = loadOwnedRow(user, 'trade_quotations', c.req.param('id'));
  if (!row) return c.json({ error: '报价不存在' }, 404);
  if (row.status !== '已接受') {
    return c.json({ error: '仅客户已接受（已接受）的报价可转订单' }, 400);
  }
  if (row.converted_order_id) {
    const existing = getDb()
      .prepare('SELECT * FROM trade_sales_orders WHERE id = ?')
      .get(row.converted_order_id);
    if (existing) {
      return c.json({
        order: rowToOrder(user, existing as Record<string, unknown>),
        replayed: true,
      });
    }
  }
  const idempotencyKey = body?.idempotency_key
    ? String(body.idempotency_key)
    : null;
  if (idempotencyKey) {
    const replay = findByIdempotencyKey(
      'trade_sales_orders',
      user.id,
      idempotencyKey,
    );
    if (replay)
      return c.json({ order: rowToOrder(user, replay), replayed: true });
  }
  // 🔴 2026-11-25（docs/159）：先写 Odoo，成功才落本地影子行。
  //   旧实现只写本地，这张单会以 `_orphan` 出现，但 Odoo 侧没有对应单
  //   （采购/库存/发票/报表看不见），且本地单号与 Odoo 单号两套。
  const quoteItems = (() => {
    try {
      const parsed = JSON.parse(String(row.items ?? '[]'));
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  })();
  const odooOut = await createOdooOrderForLocal(user, {
    customerId: String(row.customer_id ?? ''),
    currency: String(row.currency ?? 'USD'),
    items: quoteItems,
    remark: `来自报价 ${String(row.quotation_no)}`,
    deliveryTerm: String(body?.delivery_term ?? ''),
    paymentTerm: String(body?.payment_term ?? ''),
    shipDate: body?.ship_date ? String(body.ship_date) : null,
    confirmed: true,
  });
  if (!odooOut.ok) {
    return c.json({ error: odooOut.error }, odooOut.status);
  }
  const id = randomUUID();
  const no =
    odooOut.orderNo || genNo('SO', 'trade_sales_orders', 'order_no', user.id);
  const costAmount =
    user.role === 'admin' && body?.cost_amount !== undefined
      ? Number(body.cost_amount) || 0
      : 0;
  const db = getDb();
  const tx = db.transaction(() => {
    db.prepare(
      `INSERT INTO trade_sales_orders (
        id, owner_user_id, customer_id, quotation_id, order_no, currency,
        exchange_rate, total_amount, cost_amount, status, customer_po,
        delivery_term, payment_term, ship_date, items, remark,
        idempotency_key, version, erp_order_id, created_by, created_at, updated_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,?,?,?,?)`,
    ).run(
      id,
      user.id,
      String(row.customer_id ?? ''),
      String(row.id),
      no,
      String(row.currency),
      Number(row.exchange_rate ?? 1) || 1,
      Number(row.total_amount ?? 0) || 0,
      costAmount,
      '已确认',
      String(body?.customer_po ?? ''),
      String(body?.delivery_term ?? ''),
      String(body?.payment_term ?? ''),
      body?.ship_date ? String(body.ship_date) : null,
      // 与写进 Odoo 的明细保持同一份，避免「页面看到的行」和「Odoo 里的行」不一致
      JSON.stringify(quoteItems),
      `来自报价 ${String(row.quotation_no)}`,
      idempotencyKey,
      `odoo:${odooOut.odooId}`,
      user.id,
      now(),
      now(),
    );
    insertMilestones(id);
    db.prepare(
      'UPDATE trade_quotations SET converted_order_id = ?, version = version + 1, updated_at = ? WHERE id = ?',
    ).run(id, now(), row.id);
    if (row.inquiry_id) {
      db.prepare(
        "UPDATE trade_inquiries SET status = '已转订单', version = version + 1, updated_at = ? WHERE id = ? AND status = '已报价'",
      ).run(now(), row.inquiry_id);
    }
  });
  tx();
  writeOrderEvent(
    id,
    'created',
    null,
    '已确认',
    `订单创建（来自报价 ${String(row.quotation_no)}，写入 Odoo）`,
    user.id,
  );
  writeAudit({
    ownerUserId: user.id,
    actorId: user.id,
    objectType: 'trade_sales_order',
    objectId: id,
    action: 'create_from_quotation',
    afterSummary: `${no} ← ${String(row.quotation_no)}`,
  });
  // 已确认的单立刻生成采购申请 —— 与 POST /orders 同一口径，
  // 否则「从报价转的单」和「直接建的单」在采购侧表现不一致。
  const extraWarnings = [...odooOut.warnings];
  try {
    const prOut = ensurePurchaseRequest({
      id,
      order_no: no,
      owner_user_id: user.id,
      currency: String(row.currency ?? 'USD'),
      items: quoteItems,
      total_amount: Number(row.total_amount ?? 0) || 0,
      ship_date: body?.ship_date ? String(body.ship_date) : null,
    });
    if (!prOut.todoFor) extraWarnings.push('没有找到采购员账号，采购申请已生成但未指派');
  } catch (e) {
    extraWarnings.push(`采购申请生成失败：${(e as Error).message.slice(0, 120)}`);
  }
  return c.json(
    {
      order: rowToOrder(
        user,
        getDb()
          .prepare('SELECT * FROM trade_sales_orders WHERE id = ?')
          .get(id) as Record<string, unknown>,
      ),
      warnings: extraWarnings,
    },
    201,
  );
});

// ── 样品 ─────────────────────────────────────────────────────────────────────

trade.get('/samples', (c) => {
  const user = c.get('user') as AuthUser;
  const scope = tradeListScope(user, 'trade_samples');
  const conds: string[] = ['deleted_at IS NULL'];
  const params: unknown[] = [];
  if (scope.sql) {
    conds.push(scope.sql.replace(/^ AND /, ''));
    params.push(...scope.params);
  }
  const rows = getDb()
    .prepare(
      `SELECT * FROM trade_samples WHERE ${conds.join(' AND ')} ORDER BY created_at DESC LIMIT 200`,
    )
    .all(...params);
  return c.json({ samples: rows });
});

trade.post('/samples', async (c) => {
  const user = c.get('user') as AuthUser;
  const body = await c.req.json().catch(() => null);
  const customerId = String(body?.customer_id ?? '');
  if (!customerId || !(await customerVisible(user, customerId))) {
    return c.json({ error: '客户不存在或不可见' }, 404);
  }
  const name = String(body?.name ?? '').trim();
  if (!name) return c.json({ error: '样品名称必填' }, 400);
  const id = randomUUID();
  getDb()
    .prepare(
      `INSERT INTO trade_samples (
        id, owner_user_id, inquiry_id, customer_id, name, qty, status, remark,
        version, created_by, created_at, updated_at
      ) VALUES (?,?,?,?,?,?,?,?,1,?,?,?)`,
    )
    .run(
      id,
      user.id,
      body?.inquiry_id ? String(body.inquiry_id) : null,
      customerId,
      name,
      String(body?.qty ?? '1'),
      '申请',
      String(body?.remark ?? ''),
      user.id,
      now(),
      now(),
    );
  writeAudit({
    ownerUserId: user.id,
    actorId: user.id,
    objectType: 'trade_sample',
    objectId: id,
    action: 'create',
    afterSummary: name,
  });
  return c.json(
    {
      sample: getDb()
        .prepare('SELECT * FROM trade_samples WHERE id = ?')
        .get(id),
    },
    201,
  );
});

function transitionSample(
  user: AuthUser,
  id: string,
  to: string,
  patch?: Record<string, unknown>,
):
  | { error: string; status?: 400 | 403 | 404 }
  | { sample: Record<string, unknown> } {
  const row = loadOwnedRow(user, 'trade_samples', id);
  if (!row) return { error: '样品不存在', status: 404 };
  if (!canTransition(SAMPLE_STATUS_FLOW, String(row.status), to)) {
    return {
      error: `样品状态不允许流转（${String(row.status)} → ${to}）`,
      status: 400,
    };
  }
  const sets = ['status = ?', 'version = version + 1', 'updated_at = ?'];
  const params: unknown[] = [to, now()];
  for (const [k, v] of Object.entries(patch ?? {})) {
    sets.push(`${k} = ?`);
    params.push(v);
  }
  params.push(row.id);
  getDb()
    .prepare(`UPDATE trade_samples SET ${sets.join(', ')} WHERE id = ?`)
    .run(...params);
  writeAudit({
    ownerUserId: String(row.owner_user_id),
    actorId: user.id,
    objectType: 'trade_sample',
    objectId: String(row.id),
    action: `status:${to}`,
    beforeSummary: String(row.status),
    afterSummary: to,
  });
  return {
    sample: getDb()
      .prepare('SELECT * FROM trade_samples WHERE id = ?')
      .get(row.id) as Record<string, unknown>,
  };
}

trade.post('/samples/:id/ship', async (c) => {
  const user = c.get('user') as AuthUser;
  const body = await c.req.json().catch(() => ({}));
  const r = transitionSample(user, c.req.param('id'), '已寄送', {
    courier: String(body?.courier ?? ''),
    tracking_no: String(body?.tracking_no ?? ''),
    sent_at: now(),
  });
  if ('error' in r) return c.json({ error: r.error }, r.status ?? 400);
  return c.json({ sample: r.sample });
});

trade.post('/samples/:id/receive', (c) => {
  const user = c.get('user') as AuthUser;
  const r = transitionSample(user, c.req.param('id'), '已签收', {
    received_at: now(),
  });
  if ('error' in r) return c.json({ error: r.error }, r.status ?? 400);
  return c.json({ sample: r.sample });
});

trade.post('/samples/:id/feedback', async (c) => {
  const user = c.get('user') as AuthUser;
  const body = await c.req.json().catch(() => ({}));
  const feedback = String(body?.feedback ?? '').trim();
  if (!feedback) return c.json({ error: 'feedback 必填' }, 400);
  const r = transitionSample(user, c.req.param('id'), '已反馈', { feedback });
  if ('error' in r) return c.json({ error: r.error }, r.status ?? 400);
  return c.json({ sample: r.sample });
});

trade.post('/samples/:id/convert-to-order', async (c) => {
  const user = c.get('user') as AuthUser;
  const body = await c.req.json().catch(() => ({}));
  const row = loadOwnedRow(user, 'trade_samples', c.req.param('id'));
  if (!row) return c.json({ error: '样品不存在' }, 404);
  if (!canTransition(SAMPLE_STATUS_FLOW, String(row.status), '已转订单')) {
    return c.json(
      {
        error: `样品状态不允许转订单（当前「${String(row.status)}」，需为「已反馈」）`,
      },
      400,
    );
  }
  const customerId = String(body?.customer_id ?? row.customer_id ?? '');
  if (!customerId || !(await customerVisible(user, customerId))) {
    return c.json({ error: '客户不存在或不可见' }, 404);
  }
  // 🔴 2026-11-25（docs/159）：与报价转订单同一口径 —— 先写 Odoo，成功才落本地。
  //   样品表没有单价字段，所以这里落**草稿报价单**（不是已确认订单），
  //   避免造出「0 元已确认订单」；单价由 body.price / body.items 传，缺省 0 待补。
  const sampleItems = Array.isArray(body?.items)
    ? body.items
    : [
        {
          name: String(row.name),
          qty: String(row.qty ?? '1'),
          unit: '件',
          price: Number(body?.price ?? 0) || 0,
        },
      ];
  const odooOut = await createOdooOrderForLocal(user, {
    customerId,
    currency: String(body?.currency ?? 'USD'),
    items: sampleItems,
    remark: `样品「${String(row.name)}」转订单`,
    confirmed: false,
  });
  if (!odooOut.ok) {
    return c.json({ error: odooOut.error }, odooOut.status);
  }
  const id = randomUUID();
  const no =
    odooOut.orderNo || genNo('SO', 'trade_sales_orders', 'order_no', user.id);
  const db = getDb();
  const tx = db.transaction(() => {
    db.prepare(
      `INSERT INTO trade_sales_orders (
        id, owner_user_id, customer_id, order_no, currency, total_amount,
        status, items, remark, version, erp_order_id, created_by, created_at, updated_at
      ) VALUES (?,?,?,?,?,?,?,?,?,1,?,?,?,?)`,
    ).run(
      id,
      user.id,
      customerId,
      no,
      String(body?.currency ?? 'USD'),
      Number(body?.total_amount ?? 0) || 0,
      '待确认',
      JSON.stringify(sampleItems),
      `样品「${String(row.name)}」转订单`,
      `odoo:${odooOut.odooId}`,
      user.id,
      now(),
      now(),
    );
    insertMilestones(id);
    db.prepare(
      "UPDATE trade_samples SET status = '已转订单', version = version + 1, updated_at = ? WHERE id = ?",
    ).run(now(), row.id);
  });
  tx();
  writeOrderEvent(
    id,
    'created',
    null,
    '待确认',
    `订单创建（样品 ${String(row.name)} 转订单）`,
    user.id,
  );
  writeAudit({
    ownerUserId: user.id,
    actorId: user.id,
    objectType: 'trade_sales_order',
    objectId: id,
    action: 'create_from_sample',
    afterSummary: no,
  });
  return c.json(
    {
      order: rowToOrder(
        user,
        getDb()
          .prepare('SELECT * FROM trade_sales_orders WHERE id = ?')
          .get(id) as Record<string, unknown>,
      ),
    },
    201,
  );
});

// ── 销售订单 ─────────────────────────────────────────────────────────────────

trade.get('/orders', async (c) => {
  const user = c.get('user') as AuthUser;
  const status = c.req.query('status');
  const customerId = c.req.query('customer_id');

  // 🔴 2026-11-05：销售订单的唯一真源 = Odoo `sale.order`（ERP 的「报价管理」
  //    「销售订单」两个 tab 已从导航移除，订单中心是唯一入口，两边必须是同一批单）。
  //    Odoo 不可用时降级回 SQLite，页面不白屏但会带 `_degraded` 标记。
  const owner = ownerScopeOf(c, user);
  // 作废单默认隐藏（2026-11-07 用户要求：要单独筛选才出现）
  const voidScope = voidScopeOf(c, status);
  try {
    const { listOdooOrderRows, listOrphanTradeOrders, rowVisible } = await import(
      '../services/business/order-source.js'
    );
    const odooRows = (await listOdooOrderRows())
      .filter((r) => rowVisible(r, user))
      .filter((r) => ownerHit(owner, r.owner_user_id));
    // 只在引擎侧、从未推到 Odoo 的历史单：一并列出（标 `_orphan`），
    // 否则「改数据源」会让人以为单子丢了。
    const orphans = listOrphanTradeOrders()
      .filter((r) => rowVisible(r, user))
      .filter((r) => ownerHit(owner, r.owner_user_id));
    let rows = [...odooRows, ...orphans];
    rows = rows.filter((r) => voidHit(voidScope, r.status));
    if (status) rows = rows.filter((r) => r.status === status);
    if (customerId) rows = rows.filter((r) => r.customer_id === customerId);
    return c.json({ orders: rows, _source: 'odoo' });
  } catch (err) {
    logger.warn(
      { err: (err as Error).message?.slice(0, 120) },
      '[trade] 订单列表读 Odoo 失败，降级 SQLite',
    );
  }

  // ── 降级：旧 SQLite 口径 ──
  const scope = tradeListScope(user, 'trade_sales_orders');
  const conds: string[] = ['deleted_at IS NULL'];
  const params: unknown[] = [];
  if (scope.sql) {
    conds.push(scope.sql.replace(/^ AND /, ''));
    params.push(...scope.params);
  }
  if (owner.mode === 'mine') {
    // 我的 = 我负责的 + 未分配（引擎代建的单没有负责人）
    conds.push("(owner_user_id = ? OR owner_user_id IS NULL OR owner_user_id = '')");
    params.push(owner.userId);
  } else if (owner.mode === 'user') {
    conds.push('owner_user_id = ?');
    params.push(owner.userId);
  }
  if (voidScope === 'hide') {
    conds.push("status NOT IN ('已作废','已取消')");
  } else if (voidScope === 'only' && !status) {
    conds.push("status IN ('已作废','已取消')");
  }
  if (status) {
    conds.push('status = ?');
    params.push(status);
  }
  if (customerId) {
    conds.push('customer_id = ?');
    params.push(customerId);
  }
  const rows = getDb()
    .prepare(
      `SELECT * FROM trade_sales_orders WHERE ${conds.join(' AND ')} ORDER BY created_at DESC LIMIT 200`,
    )
    .all(...params) as Array<Record<string, unknown>>;
  return c.json({ orders: rows.map((r) => rowToOrder(user, r)), _source: 'sqlite', _degraded: true });
});

trade.get('/orders-dashboard', async (c) => {
  const user = c.get('user') as AuthUser;
  const db = getDb();
  // 【T10】组织化：org_owner 看全 org；普通成员看自己（dashboard 仅订单口径，无公海）
  const dashScope = tradeListScope(user, 'trade_sales_orders');
  const scope = dashScope.sql.replace(/^ AND /, 'AND ');
  const params: unknown[] = dashScope.params;

  // 🔴 2026-11-05：订单相关指标（by_status / open_orders）改为按 **Odoo** 口径算，
  //    与列表同源；应收/询盘/事件仍是 trade 自研履约层，保持 SQLite。
  let byStatus: Array<{ status: string; currency: string; n: number; amount: number }> = [];
  let openOrders = { n: 0 };
  try {
    const { listOdooOrderRows, listOrphanTradeOrders, rowVisible } = await import(
      '../services/business/order-source.js'
    );
    const rows = [
      ...(await listOdooOrderRows()).filter((r) => rowVisible(r, user)),
      ...listOrphanTradeOrders().filter((r) => rowVisible(r, user)),
    ];
    const agg = new Map<string, { status: string; currency: string; n: number; amount: number }>();
    for (const r of rows) {
      const k = `${r.status}|${r.currency}`;
      const cur = agg.get(k) ?? { status: r.status, currency: r.currency, n: 0, amount: 0 };
      cur.n += 1;
      cur.amount += Number(r.total_amount || 0);
      agg.set(k, cur);
    }
    byStatus = [...agg.values()].sort((a, b) => b.n - a.n);
    openOrders = {
      n: rows.filter((r) => !['已完成', '已取消'].includes(r.status)).length,
    };
  } catch (err) {
    logger.warn(
      { err: (err as Error).message?.slice(0, 120) },
      '[trade] 看板读 Odoo 失败，订单指标降级 SQLite',
    );
    byStatus = db
      .prepare(
        `SELECT status, currency, COUNT(*) AS n, SUM(total_amount) AS amount FROM trade_sales_orders
      WHERE deleted_at IS NULL ${scope} GROUP BY status, currency ORDER BY n DESC`,
      )
      .all(...params) as typeof byStatus;
    openOrders = db
      .prepare(
        `SELECT COUNT(*) AS n FROM trade_sales_orders
      WHERE deleted_at IS NULL AND status NOT IN ('已完成','已取消') ${scope}`,
      )
      .get(...params) as { n: number };
  }
  const receivablePending = db
    .prepare(
      `SELECT COUNT(*) AS n FROM trade_receivables r
      JOIN trade_sales_orders o ON o.id = r.order_id
      WHERE r.kind = 'plan' AND r.status IN ('pending','overdue') AND o.deleted_at IS NULL ${scope}`,
    )
    .get(...params) as { n: number };
  const receivableDueByCurrency = db
    .prepare(
      `SELECT o.currency, COALESCE(SUM(r.amount),0) AS due FROM trade_receivables r
      JOIN trade_sales_orders o ON o.id = r.order_id
      WHERE r.kind = 'plan' AND r.status IN ('pending','overdue') AND o.deleted_at IS NULL ${scope}
      GROUP BY o.currency ORDER BY due DESC`,
    )
    .all(...params) as Array<{ currency: string; due: number }>;
  const overdue = db
    .prepare(
      `SELECT COUNT(*) AS n FROM trade_receivables r
      JOIN trade_sales_orders o ON o.id = r.order_id
      WHERE r.kind = 'plan' AND r.status != 'paid' AND r.due_date != ''
      AND r.due_date < date('now') AND o.deleted_at IS NULL ${scope}`,
    )
    .get(...params) as { n: number };
  const inquiryOpen = db
    .prepare(
      `SELECT COUNT(*) AS n FROM trade_inquiries
      WHERE deleted_at IS NULL AND status IN ('新建','已分配','跟进中') ${scope}`,
    )
    .get(...params) as { n: number };
  const quotationSent = db
    .prepare(
      `SELECT COUNT(*) AS n FROM trade_quotations
      WHERE deleted_at IS NULL AND status = '已发送' ${scope}`,
    )
    .get(...params) as { n: number };
  const recentEvents = db
    .prepare(
      `SELECT e.*, o.order_no FROM trade_order_events e
      JOIN trade_sales_orders o ON o.id = e.order_id
      WHERE o.deleted_at IS NULL ${scope}
      ORDER BY e.created_at DESC LIMIT 20`,
    )
    .all(...params);
  return c.json({
    open_orders: openOrders.n,
    by_status: byStatus,
    receivable_pending: receivablePending,
    receivable_due_by_currency: receivableDueByCurrency,
    overdue_receivables: overdue.n,
    inquiry_open: inquiryOpen.n,
    quotation_sent: quotationSent.n,
    recent_events: recentEvents,
  });
});

trade.get('/orders/:id', async (c) => {
  const user = c.get('user') as AuthUser;
  const rawId = c.req.param('id');

  // 🔴 2026-11-05：订单主数据以 Odoo 为准，履约过程仍在 SQLite。
  //   id 有两种形态：
  //     ① `so:<sale.order.id>` —— 订单只在 Odoo 存在（在 ERP/Odoo 侧建的）
  //     ② trade uuid           —— 有桥接行，里程碑/单证/应收挂在这个 uuid 上
  //   ② 的主数据也用 Odoo 覆盖，避免「列表显示 Odoo 金额、详情显示旧金额」。
  const { listOdooOrderRows, listOrphanTradeOrders, rowVisible } = await import(
    '../services/business/order-source.js'
  );

  let orderRow: Record<string, unknown> | null = null;
  let bridgeTradeId: string | null = null;

  if (/^so:\d+$/.test(rawId)) {
    const odooId = Number(rawId.slice(3));
    const hit = (await listOdooOrderRows()).find((r) => r.odoo_id === odooId);
    if (hit) {
      if (!rowVisible(hit, user)) return c.json({ error: '订单不存在' }, 404);
      orderRow = { ...hit };
      bridgeTradeId = hit.id !== rawId ? hit.id : null;
    }
  } else {
    const tradeRow = loadVisibleTradeRow(user, 'trade_sales_orders', rawId);
    if (tradeRow) {
      bridgeTradeId = String(tradeRow.id);
      const ref = String(tradeRow.erp_order_id ?? '');
      if (ref.startsWith('odoo:')) {
        const odooId = Number(ref.slice(5));
        const hit = (await listOdooOrderRows()).find((r) => r.odoo_id === odooId);
        // Odoo 有单 → 用 Odoo 主数据（但 id 保持 trade uuid，履约层才对得上）
        orderRow = hit ? { ...hit, id: String(tradeRow.id) } : null;
      }
      if (!orderRow) {
        const orphan = listOrphanTradeOrders().find((r) => r.id === rawId);
        if (orphan) orderRow = { ...orphan };
      }
    }
  }
  if (!orderRow) return c.json({ error: '订单不存在' }, 404);

  const db = getDb();
  const linkId = bridgeTradeId ?? '';
  const q = <T>(sql: string): T[] =>
    linkId ? (db.prepare(sql).all(linkId) as T[]) : [];
  const milestones = q<Record<string, unknown>>(
    'SELECT * FROM trade_order_milestones WHERE order_id = ? ORDER BY sort ASC',
  );
  const shipments = q<Record<string, unknown>>(
    'SELECT * FROM trade_shipments WHERE order_id = ? ORDER BY created_at DESC',
  );
  const receivables = q<Record<string, unknown>>(
    'SELECT * FROM trade_receivables WHERE order_id = ? ORDER BY kind ASC, due_date ASC',
  );
  const documents = q<Record<string, unknown>>(
    'SELECT * FROM trade_order_documents WHERE order_id = ? ORDER BY created_at DESC',
  );
  const events = q<Record<string, unknown>>(
    'SELECT * FROM trade_order_events WHERE order_id = ? ORDER BY created_at DESC LIMIT 100',
  );
  const odooId = Number(orderRow.odoo_id ?? 0);
  // docs/167 §4 B1-1：纯 Odoo 单（没有 trade_sales_orders 挂载行）的 5 个页签
  //   必然是空的 —— 那不是坏，是「从没录过履约」。用标记如实说明，不补假数据。
  const mounted = !!bridgeTradeId;
  // docs/171 B2：「出库」页签改读 Odoo 交货单（stock.picking）。
  //   🔴 读失败就是读失败 —— 给 `_pickings_error`，让页面说「读不到」，
  //      绝不能返回空数组让用户以为「这张单没有出库单」。
  let pickings: Awaited<ReturnType<typeof listOrderPickings>> = [];
  let pickingsError = '';
  if (odooId) {
    try {
      pickings = await listOrderPickings(odooId);
    } catch (err) {
      pickingsError = (err as Error).message || '读取 Odoo 出库单失败';
      logger.warn({ err, odooId }, '[trade] 读取出库单失败');
    }
  }
  return c.json({
    order: rowToOrder(user, orderRow),
    _odoo_only: !mounted,
    _mount: mounted ? 'trade' : 'none',
    milestones,
    shipments,
    pickings,
    ...(pickingsError ? { _pickings_error: pickingsError } : {}),
    receivables,
    documents,
    events,
    erp_order: odooId ? await (async () => {
      try {
        return await readOrderEngine(odooId);
      } catch {
        return null;
      }
    })() : null,
  });
});

// ── 推送 ERP（D1 桥接）：此前贸易单与 ERP 单互不相通，应收两套并行漂移 ──────
// 单向桥：trade_sales_orders → **Odoo sale.order**（2026-11-05 起）。
// 履约事实源统一到 ERP 侧（出库/发票/收款），贸易侧保留业务过程
// （里程碑/物流/单证/应收计划）。幂等：以 trade_sales_orders.erp_order_id
// 回放（存 `odoo:<id>`），重复推送返回同一张 Odoo 单。
//
// 🔴 2026-11-05 改造：原来写引擎侧 erp_partners + erp_orders + erp_order_lines，
//    现全部改走 Odoo（用户要求「ERP 数据统一到 Odoo，旧表不再读写」）。
//    差异：Odoo 侧新建订单即「已确认」（没有草稿态入口，草稿请用报价单）。
trade.post('/orders/:id/push-to-erp', async (c) => {
  const user = c.get('user') as AuthUser;
  const row = loadOwnedRow(user, 'trade_sales_orders', c.req.param('id'));
  if (!row) return c.json({ error: '订单不存在' }, 404);
  // docs/171 B4：`loadOwnedRow` 对 `data_scope='all'` 的账号（采购/单证/财务等职能岗）
  //   直接放行，于是职能岗能把任意业务员的订单推进 Odoo —— 建的是真实 sale.order，
  //   会触发库存预留与发票链。推单只允许 admin 或订单负责人本人。
  //   判 403 不是 404：单据存在、用户也看得见，说"不存在"是撒谎。
  //   判定抽在 `services/business/order-permissions.ts`，由单测覆盖 5 种组合。
  if (!canPushOrderToErp(user, row)) {
    return c.json({ error: '只有订单负责人或管理员可以推送 ERP' }, 403);
  }
  const db = getDb();
  const replayRef = row.erp_order_id ? String(row.erp_order_id) : '';
  if (replayRef.startsWith('odoo:')) {
    const rid = Number(replayRef.slice(5));
    if (Number.isFinite(rid)) {
      try {
        const existing = await readOrderEngine(rid);
        return c.json({ erp_order: existing, replayed: true });
      } catch {
        // Odoo 侧已删除，继续往下重新建
      }
    }
  }
  if (String(row.status) === '已取消')
    return c.json({ error: '已取消的订单不能推送 ERP' }, 400);

  // 客户 → Odoo 往来单位：按名称查找，缺失则建一个公司档案。
  // 注意这里**不建 CRM 线索**（推单不等于获客），所以直接写 res.partner。
  // 🔴 2026-11-25（docs/169）：客户名改从 Odoo 取（本地 crm_customers 已删除）。
  //   取不到仍用「未命名客户」，与原来空表时的行为一致。
  const { getCustomer: getCrmCustomer } = await import('../services/crm-odoo.js');
  const crmCust = row.customer_id
    ? await getCrmCustomer(String(row.customer_id)).catch(() => null)
    : null;
  const customerName = crmCust?.name || '未命名客户';
  let partnerId: number | null = null;
  try {
    const found = (await odooCallKw('res.partner', 'search_read', [
      [['name', '=', customerName]],
      ['id'],
    ], { limit: 1 })) as Array<{ id: number }>;
    if (found.length) {
      partnerId = found[0].id;
    } else {
      partnerId = (await odooCallKw('res.partner', 'create', [
        { name: customerName, is_company: true, customer_rank: 1 },
      ])) as number;
    }
  } catch (err) {
    logger.error({ err, customerName }, '[trade] 推送 ERP 时建客户失败');
    return c.json({ error: '无法在 ERP 中建立客户档案，请先在 ERP 供应商/客户里维护' }, 502);
  }

  // 明细映射：trade items 是宽松 JSON（name/qty/unitPrice 可能带单位与货币符号），
  // 数值解析失败时回退 amount，全部失败则按订单总额结转成单行
  const items = (() => {
    try {
      const parsed = JSON.parse(String(row.items ?? '[]')) as unknown;
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  })();
  const num = (v: unknown): number => {
    const n = Number(String(v ?? '').replace(/[^0-9.\-]/g, ''));
    return Number.isFinite(n) ? n : 0;
  };
  const lines = items
    .map((raw) => {
      const item = (raw ?? {}) as Record<string, unknown>;
      const name = String(
        item.name ?? item.product_name ?? item.description ?? '',
      ).trim();
      if (!name) return null;
      const qty = num(item.qty);
      const amount = num(item.amount);
      let unitPrice = num(item.unitPrice ?? item.unit_price ?? item.price);
      if (unitPrice === 0 && qty > 0 && amount > 0) unitPrice = amount / qty;
      return {
        product_name: name,
        qty,
        unit_price: Math.round(unitPrice * 100) / 100,
        // 🔴 Odoo 侧要求每一行都能挂到产品上，否则 action_confirm 会抛
        //    「部分订单行缺少产品，请修正后再继续」。贸易侧的行是自由文本，
        //    没有 product_id；带上单位后 orderLinesToCommands 会挂「运费」服务产品兜底。
        unit: String(item.unit ?? '').trim() || '项',
      };
    })
    .filter(
      (l): l is {
        product_name: string;
        qty: number;
        unit_price: number;
        unit: string;
      } => l !== null,
    );
  const totalAmount = Number(row.total_amount ?? 0) || 0;
  const effectiveLines =
    lines.length > 0
      ? lines
      : [
          {
            product_name: `${String(row.order_no)} 订单金额结转`,
            qty: 1,
            unit_price: Math.round(totalAmount * 100) / 100,
            unit: '项',
          },
        ];

  // ── 在 Odoo 建销售订单 ──
  // 纯文字行没有 product_id：orderLinesToCommands 会挂「运费」服务产品兜底，
  // 否则 Odoo 不允许确认无产品的订单。
  let erpId = '';
  let pushWarnings: string[] = [];
  try {
    const out = await createOdooOrder({
      partner_id: `odoo:${partnerId}`,
      order_date: String(row.created_at ?? now()).slice(0, 10),
      delivery_date: row.ship_date ? String(row.ship_date) : '',
      incoterm: String(row.delivery_term ?? ''),
      currency: String(row.currency ?? 'USD'),
      // Odoo 新建即确认（没有草稿态入口）；要草稿请走报价单。
      status: '已确认',
      client_order_ref: String(row.order_no),
      notes: `由外贸订单 ${String(row.order_no)} 推送生成`,
      lines: effectiveLines.map((line) => ({
        product_name: line.product_name,
        qty: line.qty,
        unit_price: line.unit_price,
        unit: line.unit,
      })),
    });
    erpId = out.data.id; // `odoo:<id>`
    pushWarnings = out.warnings || [];
  } catch (err) {
    logger.error({ err, orderNo: row.order_no }, '[trade] 推送 ERP 建单失败');
    return c.json(
      { error: `ERP 建单失败：${err instanceof Error ? err.message : String(err)}` },
      502,
    );
  }

  db.prepare(
    'UPDATE trade_sales_orders SET erp_order_id = ?, updated_at = ? WHERE id = ?',
  ).run(erpId, now(), String(row.id));

  writeOrderEvent(
    String(row.id),
    'erp_pushed',
    String(row.status),
    String(row.status),
    `推送 ERP 生成销售订单（Odoo ${erpId}）`,
    user.id,
  );
  writeAudit({
    ownerUserId: String(row.owner_user_id),
    actorId: user.id,
    objectType: 'trade_sales_order',
    objectId: String(row.id),
    action: 'push_to_erp',
    afterSummary: String(row.order_no),
  });
  // 回读 Odoo 的订单详情（建单返回的只是 Engine 形态，这里保持一致对外结构）
  let erpOrder: unknown = null;
  try {
    erpOrder = await readOrderEngine(Number(erpId.slice(5)));
  } catch {
    erpOrder = null;
  }
  return c.json(
    { erp_order: erpOrder, erp_order_id: erpId, warnings: pushWarnings, replayed: false },
    201,
  );
});

/**
 * 订单中心的 `customer_id` → Odoo `res.partner.id`。
 *
 * 订单中心前端的客户 id 是 CRM 的 `odo:<crm.lead.id>`（因为 CRM 已切 Odoo），
 * 而 `sale.order` 要的是 partner id。反查链：lead → `partner_id`。
 * 兼容纯数字（直接是 partner id）与旧 SQLite 客户名（按名精确匹配 Odoo partner）。
 */
async function resolveOdooPartnerId(customerId: string): Promise<number | null> {
  const raw = String(customerId || '').trim();
  if (!raw) return null;
  // ① 直接是 Odoo partner id
  if (/^\d+$/.test(raw)) return Number(raw);
  // ② `odo:<lead_id>`（CRM 主键）
  const m = /^odo:(\d+)$/.exec(raw);
  if (m) {
    const leadId = Number(m[1]);
    const rows = (await odooCallKw('crm.lead', 'read', [[leadId]], {
      fields: ['partner_id'],
    })) as Array<{ partner_id: [number, string] | false }>;
    const pid = rows[0]?.partner_id;
    if (Array.isArray(pid)) return pid[0];
    // 线索还没建 partner ⇒ 用线索主题名在 Odoo 里找不到就报错（不自动建，避免脏档案）
    return null;
  }
  // ③ 旧引擎客户 uuid —— 🔴 2026-11-25（docs/169）：本地 crm_customers 已删除，
  //   这类 id 不可能再存在。原来那段会"按客户名去 Odoo 猜一个 partner、猜不到就新建"，
  //   现在既没有名字可猜，也不该为一个不存在的客户新建往来单位（会产生脏档案）。
  return null;
}

/**
 * 找该订单下**还没收完钱**的销售发票（Odoo `invoice_origin` = 订单号）。
 *
 * 为什么用 invoice_origin 而不是 sale_line_ids 反查：外贸订单的发票通常由
 * 「按订单开票」生成，origin 就是 SO 号，一次 search_read 就能拿到；
 * 而 sale_line_ids 要走 account.move.line 再回表，多两次往返。
 */
async function findOpenInvoiceOfOrder(
  orderNo: string,
): Promise<{ id: number; name: string; residual: number; currency: string } | null> {
  if (!orderNo) return null;
  const rows = (await odooCallKw('account.move', 'search_read', [
    [
      ['move_type', '=', 'out_invoice'],
      ['invoice_origin', '=', orderNo],
      ['state', '=', 'posted'],
      ['payment_state', 'in', ['not_paid', 'partial', 'in_payment']],
    ],
  ], {
    fields: ['id', 'name', 'amount_residual', 'currency_id'],
    order: 'id asc',
    limit: 20,
  })) as Array<{
    id: number;
    name: string;
    amount_residual: number;
    currency_id: [number, string] | false;
  }>;
  for (const r of rows) {
    if (Number(r.amount_residual || 0) > 0.005) {
      return {
        id: r.id,
        name: String(r.name || ''),
        residual: Number(r.amount_residual || 0),
        currency: Array.isArray(r.currency_id) ? r.currency_id[1] : '',
      };
    }
  }
  return null;
}

/** 订单中心 `items` → Odoo `lines`。纯文字行补 `unit`，否则确认订单会因缺产品失败。 */
function itemsToLines(items: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(items)) return [];
  const out: Array<Record<string, unknown>> = [];
  for (const raw of items) {
    const it = (raw ?? {}) as Record<string, unknown>;
    const name = String(it.name ?? it.product_name ?? '').trim();
    if (!name) continue;
    const qty = Number(it.qty ?? 0);
    if (!(qty > 0)) continue;
    const price = Number(it.price ?? it.unit_price ?? 0) || 0;
    out.push({
      product_name: name,
      qty,
      unit_price: price,
      product_id: it.product_id ? String(it.product_id) : undefined,
      // 🔴 必须有单位：erp-odoo 的 orderLinesToCommands 只在「有 unit」时
      //    给纯文字行挂服务产品，否则 Odoo 会拒绝确认订单。
      unit: String(it.unit || '件'),
    });
  }
  return out;
}

/** 建 trade 影子行，让履约过程（里程碑/单证/应收）能挂到这张 Odoo 单上。 */
function createTradeShadow(
  user: AuthUser,
  input: {
    customerId: string;
    orderNo: string;
    currency: string;
    totalAmount: number;
    items: unknown;
    deliveryTerm: string;
    paymentTerm: string;
    shipDate: string | null;
    remark: string;
    odooId: number;
    status: string;
    idempotencyKey: string | null;
    /** 归属人：优先 Odoo 负责人映射；映射不到才落操作人（docs/167 I2） */
    ownerId?: string;
  },
): string {
  const id = randomUUID();
  getDb()
    .prepare(
      `INSERT INTO trade_sales_orders (
        id, owner_user_id, customer_id, order_no, currency, exchange_rate,
        total_amount, cost_amount, status, customer_po, delivery_term,
        payment_term, ship_date, items, remark, idempotency_key, version,
        erp_order_id, created_by, created_at, updated_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,?,?,?,?)`,
    )
    .run(
      id,
      input.ownerId ?? user.id,
      input.customerId,
      input.orderNo,
      input.currency,
      1,
      input.totalAmount,
      0,
      input.status,
      '',
      input.deliveryTerm,
      input.paymentTerm,
      input.shipDate,
      JSON.stringify(Array.isArray(input.items) ? input.items : []),
      input.remark,
      input.idempotencyKey,
      `odoo:${input.odooId}`,
      user.id,
      now(),
      now(),
    );
  insertMilestones(id);
  return id;
}

/**
 * 履约挂载点：纯 Odoo 单（`so:<n>`）**第一次写履约子行**时补建 trade 影子行。
 *
 * 背景（docs/167 §3）：5 张履约子表（里程碑/物流/单证/应收/事件）的 `order_id`
 * 只认 `trade_sales_orders.id`（uuid），而纯 Odoo 单没有这行 ——
 * 详情 5 个页签恒空、写端点一律 404「订单不存在」（单明明在）。
 *
 * 取舍：
 *   - **只在写的时候补建**。读详情时补建 = 看一眼就产数据，等于编数据（§7 方案 B 已否）。
 *   - 影子行内容**全部取 Odoo**，不手填；`erp_order_id='odoo:<n>'` 是唯一锚点（I1）。
 *   - 归属：优先 Odoo 负责人映射，映射不到才记操作人（I2）。
 *   - 主数据类写入不走这里：那条路要 409，不能靠建影子行"假装能改"（B1-3）。
 */
async function ensureFulfillmentMount(
  user: AuthUser,
  rawId: string,
  opts: { create?: boolean } = {},
): Promise<
  | { ok: true; row: Record<string, unknown>; mounted: boolean }
  | { ok: false; status: 404 | 502; error: string }
> {
  const raw = String(rawId ?? '');
  const hitSo = /^so:(\d+)$/.exec(raw);
  if (!hitSo) {
    const row = loadOwnedRow(user, 'trade_sales_orders', raw);
    if (!row) return { ok: false, status: 404, error: '订单不存在' };
    return { ok: true, row, mounted: false };
  }

  const odooId = Number(hitSo[1]);
  const db = getDb();
  const existing = db
    .prepare(
      `SELECT * FROM trade_sales_orders
        WHERE erp_order_id = ? AND deleted_at IS NULL
        ORDER BY created_at ASC LIMIT 1`,
    )
    .get(`odoo:${odooId}`) as Record<string, unknown> | undefined;
  if (existing) {
    // 与 loadOwnedRow 同口径：已归属别人的单，非负责人不写；未分配的谁都能补履约
    const owner = String(existing.owner_user_id ?? '');
    if (!hasGlobalDataAccess(user) && owner && owner !== user.id) {
      return { ok: false, status: 404, error: '订单不存在' };
    }
    return { ok: true, row: existing, mounted: false };
  }

  // 只改已有子行（改物流/勾里程碑）不建挂载：没有挂载行就说明这条子行也不存在
  if (opts.create === false) {
    return {
      ok: false,
      status: 404,
      error: '该订单还没有履约记录（先录一条出库/单证/应收建立挂载）',
    };
  }

  const { listOdooOrderRows, rowVisible } = await import(
    '../services/business/order-source.js'
  );
  let hit;
  try {
    hit = (await listOdooOrderRows()).find((r) => r.odoo_id === odooId);
  } catch (err) {
    return {
      ok: false,
      status: 502,
      error: `读取 Odoo 订单失败：${(err as Error).message?.slice(0, 200)}`,
    };
  }
  // 报价/草稿不在订单集合里（order-source 只认 sale/done ∪ 桥接行）→ 这里也取不到
  if (!hit || !rowVisible(hit, user)) {
    return { ok: false, status: 404, error: '订单不存在' };
  }

  let items: unknown = [];
  try {
    items = JSON.parse(hit.items || '[]');
  } catch {
    items = []; // 明细 JSON 坏了按空处理：不影响建挂载，页面明细照旧从 Odoo 读
  }

  let shadowId: string;
  try {
    shadowId = createTradeShadow(user, {
      customerId: hit.customer_id,
      orderNo: hit.order_no,
      currency: hit.currency,
      totalAmount: hit.total_amount,
      items,
      deliveryTerm: hit.delivery_term,
      // 付款条件是本地履约字段，Odoo 侧没有映射 → 留空（显示「—」），不猜
      paymentTerm: hit.payment_term || '',
      shipDate: hit.ship_date || null,
      remark: hit.remark,
      odooId,
      status: hit.status,
      idempotencyKey: null,
      ownerId: hit.owner_user_id || user.id,
    });
  } catch (err) {
    return {
      ok: false,
      status: 502,
      error: `建立履约挂载失败：${(err as Error).message?.slice(0, 200)}`,
    };
  }
  const row = db
    .prepare('SELECT * FROM trade_sales_orders WHERE id = ?')
    .get(shadowId) as Record<string, unknown>;
  logger.info(
    { orderId: shadowId, erp: `odoo:${odooId}`, actor: user.id },
    '[trade] 纯 Odoo 单首次录履约，已补建挂载行',
  );
  return { ok: true, row, mounted: true };
}

/**
 * 🔴 2026-11-25（docs/159）双写残口封堵：本地业务单转订单也必须「先写 Odoo」。
 *
 *   列表口径（order-source.ts）：odooRows（Odoo 的 sale/done ∪ 带 erp_order_id 的桥接行）
 *   ∪ orphans（本地 erp_order_id 为空的行，标 `_orphan`）。
 *   所以只写本地的单**不会消失**，但它只活在本地：Odoo 的采购/库存/发票/财务报表都看不到，
 *   且本地单号与 Odoo 单号两套 —— 这就是 `docs/158` 清掉的那批双份数据的来源。
 *
 *   语义：Odoo 写不进去 → 返回失败，**本地一行都不留**；成功 → 把 `odoo:<id>` 一并写回。
 *   不抛异常，用返回值区分「参数不合法(400)」与「Odoo 失败(502)」。
 */
async function createOdooOrderForLocal(
  user: AuthUser,
  input: {
    customerId: string;
    currency: string;
    items: unknown;
    remark?: string;
    deliveryTerm?: string;
    paymentTerm?: string;
    shipDate?: string | null;
    /** true = 已确认（报价转订单）；false = 草稿（样品转订单） */
    confirmed: boolean;
  },
):
  Promise<
    | { ok: true; odooId: number; orderNo: string; status: string; warnings: string[] }
    | { ok: false; status: 400 | 502; error: string }
  > {
  const partnerId = await resolveOdooPartnerId(input.customerId).catch(() => null);
  if (!partnerId) {
    return {
      ok: false,
      status: 400,
      error: '客户在 Odoo 里没有对应档案，无法建单（请先在 CRM 里补全该客户）',
    };
  }
  const lines = itemsToLines(input.items);
  if (!lines.length) {
    return { ok: false, status: 400, error: '订单至少要有一行明细（品名 + 数量）' };
  }
  // 已确认的单必须有金额，否则就是「0 元已确认订单」（S00091/S00092 那类垃圾）。
  if (input.confirmed && !lines.some((l) => Number(l.unit_price) > 0)) {
    return {
      ok: false,
      status: 400,
      error: '订单至少要有一行带单价的明细（0 元订单不允许直接确认）',
    };
  }
  try {
    const common: Record<string, unknown> = {
      partner_id: `odoo:${partnerId}`,
      order_date: now().slice(0, 10),
      incoterm: input.deliveryTerm ?? '',
      currency: input.currency || 'USD',
      note: input.remark ?? '',
      lines,
      ...(odooUidOf(user.id) ? { owner_uid: odooUidOf(user.id) } : {}),
    };
    const out = input.confirmed
      ? await createOdooOrder({ ...common, status: '已确认' })
      : await createOdooQuotation(common);
    const data = (out.data ?? {}) as unknown as Record<string, unknown>;
    const odooId = Number(String(data.id ?? '').replace(/^odoo:/, ''));
    if (!odooId) {
      return { ok: false, status: 502, error: 'Odoo 未返回订单 id，已中止（本地未落库）' };
    }
    return {
      ok: true,
      odooId,
      orderNo: String(data.order_no ?? data.quote_no ?? ''),
      status: String(data.status ?? (input.confirmed ? '已确认' : '草稿')),
      warnings: (out.warnings as string[]) ?? [],
    };
  } catch (err) {
    logger.error(
      { err: (err as Error).message?.slice(0, 200) },
      '[trade] 本地业务单转订单写 Odoo 失败',
    );
    return {
      ok: false,
      status: 502,
      error: `写入 Odoo 失败：${(err as Error).message?.slice(0, 200)}`,
    };
  }
}

trade.post('/orders', async (c) => {
  const user = c.get('user') as AuthUser;
  const body = await c.req.json().catch(() => null);
  const customerId = String(body?.customer_id ?? '');
  if (!customerId) {
    return c.json({ error: '请选择客户' }, 400);
  }
  const idempotencyKey = body?.idempotency_key
    ? String(body.idempotency_key)
    : null;
  if (idempotencyKey) {
    const replay = findByIdempotencyKey(
      'trade_sales_orders',
      user.id,
      idempotencyKey,
    );
    if (replay)
      return c.json({ order: rowToOrder(user, replay), replayed: true });
  }

  // 🔴 2026-11-05：新建订单直接写 Odoo（唯一真源）。
  //   若仍只写 SQLite，列表（读 Odoo）会立刻看不到这张单 —— 那才是真的不一致。
  const partnerId = await resolveOdooPartnerId(customerId).catch(() => null);
  if (!partnerId) {
    return c.json(
      { error: '客户在 Odoo 里没有对应档案，无法建单（请先在 CRM 里补全该客户）' },
      400,
    );
  }
  const items = Array.isArray(body?.items) ? body.items : [];
  const lines = itemsToLines(items);
  const totalAmount =
    lines.reduce(
      (sum, l) => sum + Number(l.qty) * Number(l.unit_price),
      0,
    ) || Number(body?.total_amount ?? 0) || 0;

  // 🔴 2026-11-06：空单拦截。业务上传「询价单」时 AI 曾用本接口兜底，
  //    结果造出「0 元 / 无明细 / 状态已确认」的销售订单（S00091、S00092），
  //    既进了订单中心，也真的写进了 Odoo 的 sale.order。
  //    订单必须有行；只有金额没有行 = 多半是把询价单当订单录了，直接拒绝并指路。
  if (!lines.length && !(Number(body?.total_amount ?? 0) > 0)) {
    return c.json(
      {
        error:
          '订单至少要有一行明细（品名 + 数量）。' +
          '如果是客户发来的询价单，请录成「询盘」：POST /api/business/inquiries ' +
          '（客户用 odo:<客户id>，明细放 items，不要建订单）。',
        hint: {
          inquiry_endpoint: 'POST /api/business/inquiries',
          fields: ['customer_id', 'title', 'items:[{name,qty,unit,price}]', 'expected_qty', 'source', 'remark'],
        },
      },
      400,
    );
  }

  let odooOrder: { id: string; orderNo: string; status: string; warnings: string[] };
  try {
    const common = {
      // 🔴 erp-odoo 的 parseOdooId 只认 `odoo:<id>`，纯数字会被判成「未选客户」。
      partner_id: `odoo:${partnerId}`,
      order_date: String(body?.order_date ?? now().slice(0, 10)),
      incoterm: String(body?.delivery_term ?? ''),
      currency: String(body?.currency ?? 'USD'),
      note: String(body?.remark ?? ''),
      lines,
      // 负责人 = 当前登录账号（Odoo uid）；不传会落成 API 账号
      ...(odooUidOf(user.id) ? { owner_uid: odooUidOf(user.id) } : {}),
    };
    // 🔴 Odoo 里 draft/sent = 报价单，sale = 已确认订单。
    //   订单中心的「草稿」必须落 draft（走 createQuotation），不能走
    //   createOrder —— 后者只接受「已确认/已取消」，传草稿会直接抛错。
    //
    //   2026-11-06：**没传 status 不再默认「已确认」**。默认确认 = 任何一次
    //   误调用都往 Odoo 里塞一张已成立的销售订单，风险远大于省一个参数。
    //   要确认必须显式传 status='已确认'。
    const wantStatus = String(body?.status ?? '').trim();
    const isDraft = !wantStatus || wantStatus === '草稿';
    const out = isDraft
      ? await createOdooQuotation(common)
      : await createOdooOrder({ ...common, status: '已确认' });
    const data = out.data as unknown as Record<string, unknown>;
    odooOrder = {
      id: String(data.id ?? ''),
      // 订单引擎叫 `order_no`，报价引擎叫 `quote_no` —— 两个都认，否则影子行
      // 单号为空，订单中心列表里会出现一张「无名单」。
      orderNo: String(data.order_no ?? data.quote_no ?? ''),
      status: String(data.status ?? (isDraft ? '草稿' : '已确认')),
      warnings: (out.warnings as string[]) ?? [],
    };
  } catch (err) {
    logger.error(
      { err: (err as Error).message?.slice(0, 200) },
      '[trade] 新建订单写 Odoo 失败',
    );
    return c.json(
      { error: `写入 Odoo 失败：${(err as Error).message?.slice(0, 200)}` },
      502,
    );
  }
  const odooId = Number(odooOrder.id.replace(/^odoo:/, ''));
  const orderNo = odooOrder.orderNo;
  const tradeId = createTradeShadow(user, {
    customerId,
    orderNo,
    currency: String(body?.currency ?? 'USD'),
    totalAmount,
    items,
    deliveryTerm: String(body?.delivery_term ?? ''),
    paymentTerm: String(body?.payment_term ?? ''),
    shipDate: body?.ship_date ? String(body.ship_date) : null,
    remark: String(body?.remark ?? ''),
    odooId,
    status: odooOrder.status || '已确认',
    idempotencyKey,
  });

  writeOrderEvent(tradeId, 'created', null, '草稿', '订单创建（写入 Odoo）', user.id);
  writeAudit({
    ownerUserId: user.id,
    actorId: user.id,
    objectType: 'trade_sales_order',
    objectId: tradeId,
    action: 'create',
    afterSummary: orderNo,
  });
  const row = getDb()
    .prepare('SELECT * FROM trade_sales_orders WHERE id = ?')
    .get(tradeId) as Record<string, unknown>;
  // 建单即「已确认」的，也要立刻生成采购申请（与状态流转路径同一口径）
  const extraWarnings = [...(odooOrder.warnings ?? [])];
  if (String(row.status) === '已确认') {
    try {
      const out = ensurePurchaseRequest({
        id: tradeId,
        order_no: orderNo,
        owner_user_id: user.id,
        currency: String(body?.currency ?? 'USD'),
        items,
        total_amount: totalAmount,
        ship_date: body?.ship_date ? String(body.ship_date) : null,
      });
      if (!out.todoFor) extraWarnings.push('没有找到采购员账号，采购申请已生成但未指派');
    } catch (e) {
      extraWarnings.push(`采购申请生成失败：${(e as Error).message.slice(0, 120)}`);
    }
  }
  return c.json(
    { order: rowToOrder(user, row), warnings: extraWarnings },
    201,
  );
});

trade.post('/orders/:id/status', async (c) => {
  const user = c.get('user') as AuthUser;
  const body = await c.req.json().catch(() => null);
  const to = String(body?.status ?? '');
  // docs/167 §4 B1-3：纯 Odoo 单的状态就是 sale.order.state。写本地会被读侧
  //   用 Odoo 覆盖 ⇒ 用户看到「保存成功」但刷新回原值，比 404 更坏。
  if (/^so:\d+$/.test(c.req.param('id'))) {
    return c.json(
      { error: '该订单主数据在 Odoo，订单状态请到 Odoo 修改（本页只维护履约过程）' },
      409,
    );
  }
  const row = loadOwnedRow(user, 'trade_sales_orders', c.req.param('id'));
  if (!row) return c.json({ error: '订单不存在' }, 404);
  if (!canTransition(ORDER_STATUS_FLOW, String(row.status), to)) {
    return c.json(
      { error: `订单状态不允许流转（${String(row.status)} → ${to}）` },
      400,
    );
  }
  getDb()
    .prepare(
      'UPDATE trade_sales_orders SET status = ?, version = version + 1, updated_at = ? WHERE id = ?',
    )
    .run(to, now(), row.id);
  writeOrderEvent(
    String(row.id),
    `status:${to}`,
    String(row.status),
    to,
    `状态 ${String(row.status)} → ${to}`,
    user.id,
  );
  writeAudit({
    ownerUserId: String(row.owner_user_id),
    actorId: user.id,
    objectType: 'trade_sales_order',
    objectId: String(row.id),
    action: `status:${to}`,
    beforeSummary: String(row.status),
    afterSummary: to,
  });
  // 【2026-11-06】订单确认 → 自动生成采购申请（业务决定：自动，不用手点）+ 站内待办。
  // 失败不能连累状态变更（状态已经写进 Odoo/本地了），只把原因带回给调用方。
  //
  // 🔴 2026-11-07 修正：订单中心的状态机里**没有「已确认」**这个状态
  //     （草稿 → 待确认 → 待定金 → 履约中 → 待尾款 → 待出运 → 已出运 → 已完成），
  //     原来写 `to === '已确认'` 是死代码 —— 采购申请从来没被自动生成过，
  //     所以线上 `trade_purchase_requests` 一直是 0 条。真正的成交点是
  //     「待确认 → 待定金」，这里同时兼容显式传「已确认」的旧调用。
  let purchaseRequest: { id: string; created: boolean; assigned_to: string | null } | null = null;
  const warnings: string[] = [];
  if (to === '待定金' || to === '已确认') {
    try {
      const out = ensurePurchaseRequest({
        id: String(row.id),
        order_no: String(row.order_no),
        owner_user_id: String(row.owner_user_id),
        currency: String(row.currency ?? 'USD'),
        items: JSON.parse(String(row.items ?? '[]')),
        total_amount: Number(row.total_amount ?? 0),
        ship_date: row.ship_date ? String(row.ship_date) : null,
      });
      purchaseRequest = {
        id: out.pr.id,
        created: out.created,
        assigned_to: out.todoFor,
      };
      if (!out.todoFor) warnings.push('没有找到采购员账号，采购申请已生成但未指派（请先建账号）');
    } catch (e) {
      warnings.push(`采购申请生成失败：${(e as Error).message.slice(0, 120)}`);
    }
  }
  return c.json({ ok: true, purchase_request: purchaseRequest, warnings });
});

trade.patch('/orders/:id', async (c) => {
  const user = c.get('user') as AuthUser;
  const body = await c.req.json().catch(() => null);
  // docs/167 §4 B1-3：主数据（客户/明细/金额/条款）以 Odoo 为准，纯 Odoo 单改本地无效
  if (/^so:\d+$/.test(c.req.param('id'))) {
    return c.json(
      { error: '该订单主数据在 Odoo，请到 Odoo 修改（本页只维护履约过程）' },
      409,
    );
  }
  const row = loadOwnedRow(user, 'trade_sales_orders', c.req.param('id'));
  if (!row) return c.json({ error: '订单不存在' }, 404);
  const sets: string[] = ['version = version + 1', 'updated_at = ?'];
  const params: unknown[] = [now()];
  for (const k of [
    'customer_po',
    'delivery_term',
    'payment_term',
    'ship_date',
    'remark',
    'currency',
  ]) {
    if (body?.[k] !== undefined) {
      sets.push(`${k} = ?`);
      params.push(body[k] === null ? null : String(body[k]));
    }
  }
  if (body?.exchange_rate !== undefined) {
    sets.push('exchange_rate = ?');
    params.push(Number(body.exchange_rate) || 1);
  }
  if (body?.items !== undefined) {
    sets.push('items = ?');
    params.push(JSON.stringify(Array.isArray(body.items) ? body.items : []));
  }
  if (user.role === 'admin') {
    if (body?.total_amount !== undefined) {
      sets.push('total_amount = ?');
      params.push(Number(body.total_amount) || 0);
    }
    if (body?.cost_amount !== undefined) {
      sets.push('cost_amount = ?');
      params.push(Number(body.cost_amount) || 0);
    }
  }
  params.push(row.id);
  getDb()
    .prepare(`UPDATE trade_sales_orders SET ${sets.join(', ')} WHERE id = ?`)
    .run(...params);
  return c.json({
    order: rowToOrder(
      user,
      getDb()
        .prepare('SELECT * FROM trade_sales_orders WHERE id = ?')
        .get(row.id) as Record<string, unknown>,
    ),
  });
});

// ── 履约里程碑 ───────────────────────────────────────────────────────────────

trade.patch('/orders/:id/milestones/:mid', async (c) => {
  const user = c.get('user') as AuthUser;
  const body = await c.req.json().catch(() => null);
  // 改已有节点：不建挂载行（没有挂载行 = 没有节点可改）
  const mount = await ensureFulfillmentMount(user, c.req.param('id'), { create: false });
  if (!mount.ok) return c.json({ error: mount.error }, mount.status);
  const order = mount.row;
  const ms = getDb()
    .prepare(
      'SELECT * FROM trade_order_milestones WHERE id = ? AND order_id = ?',
    )
    .get(c.req.param('mid'), order.id) as Record<string, unknown> | undefined;
  if (!ms) return c.json({ error: '里程碑不存在' }, 404);
  const status = String(body?.status ?? '');
  if (!['pending', 'done', 'skipped'].includes(status)) {
    return c.json({ error: 'status 必须为 pending/done/skipped' }, 400);
  }
  getDb()
    .prepare(
      'UPDATE trade_order_milestones SET status = ?, note = ?, planned_at = COALESCE(?, planned_at), completed_at = ?, updated_at = ? WHERE id = ?',
    )
    .run(
      status,
      body?.note !== undefined ? String(body.note) : (ms.note ?? null),
      body?.planned_at ? String(body.planned_at) : null,
      status === 'done' ? now() : null,
      now(),
      ms.id,
    );
  writeOrderEvent(
    String(order.id),
    'milestone',
    String(ms.status),
    status,
    `节点「${String(ms.name)}」→ ${status}`,
    user.id,
  );
  return c.json({ ok: true });
});

// ── 物流 ─────────────────────────────────────────────────────────────────────

trade.post('/orders/:id/shipments', async (c) => {
  const user = c.get('user') as AuthUser;
  const body = await c.req.json().catch(() => null);
  // docs/167 §4 B1-2：纯 Odoo 单第一次录物流时补建挂载行（内容全取 Odoo）
  const mount = await ensureFulfillmentMount(user, c.req.param('id'));
  if (!mount.ok) return c.json({ error: mount.error }, mount.status);
  const order = mount.row;
  const id = randomUUID();
  getDb()
    .prepare(
      'INSERT INTO trade_shipments (id, order_id, shipment_no, carrier, bl_no, etd, eta, status, remark, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
    )
    .run(
      id,
      String(order.id),
      String(body?.shipment_no ?? ''),
      String(body?.carrier ?? ''),
      String(body?.bl_no ?? ''),
      body?.etd ? String(body.etd) : null,
      body?.eta ? String(body.eta) : null,
      String(body?.status ?? '筹备中'),
      String(body?.remark ?? ''),
      now(),
      now(),
    );
  writeOrderEvent(
    String(order.id),
    'shipment',
    null,
    null,
    `新增物流（${String(body?.carrier ?? '')}）`,
    user.id,
  );
  return c.json(
    {
      shipment: getDb()
        .prepare('SELECT * FROM trade_shipments WHERE id = ?')
        .get(id),
      // 挂载后主键从 `so:<n>` 变成 uuid，回给前端才能继续用同一张单
      order_id: String(order.id),
      mounted: mount.mounted,
    },
    201,
  );
});

trade.patch('/orders/:id/shipments/:sid', async (c) => {
  const user = c.get('user') as AuthUser;
  const body = await c.req.json().catch(() => null);
  const mount = await ensureFulfillmentMount(user, c.req.param('id'), { create: false });
  if (!mount.ok) return c.json({ error: mount.error }, mount.status);
  const order = mount.row;
  const sh = getDb()
    .prepare('SELECT * FROM trade_shipments WHERE id = ? AND order_id = ?')
    .get(c.req.param('sid'), order.id) as Record<string, unknown> | undefined;
  if (!sh) return c.json({ error: '物流记录不存在' }, 404);
  const allowed = [
    'shipment_no',
    'carrier',
    'bl_no',
    'etd',
    'eta',
    'status',
    'remark',
  ];
  const sets: string[] = ['updated_at = ?'];
  const params: unknown[] = [now()];
  for (const k of allowed) {
    if (body?.[k] !== undefined) {
      sets.push(`${k} = ?`);
      params.push(String(body[k]));
    }
  }
  params.push(sh.id);
  getDb()
    .prepare(`UPDATE trade_shipments SET ${sets.join(', ')} WHERE id = ?`)
    .run(...params);
  writeOrderEvent(
    String(order.id),
    'shipment',
    String(sh.status ?? ''),
    String(body?.status ?? sh.status ?? ''),
    `物流更新（${String(sh.carrier ?? '')}）`,
    user.id,
  );
  return c.json({
    shipment: getDb()
      .prepare('SELECT * FROM trade_shipments WHERE id = ?')
      .get(sh.id),
  });
});

// ── 应收 ─────────────────────────────────────────────────────────────────────

trade.post('/orders/:id/receivables', async (c) => {
  const user = c.get('user') as AuthUser;
  const body = await c.req.json().catch(() => null);
  // docs/167 §4 B1-2：同物流 —— 纯 Odoo 单首次录应收计划时补建挂载行
  const mount = await ensureFulfillmentMount(user, c.req.param('id'));
  if (!mount.ok) return c.json({ error: mount.error }, mount.status);
  const order = mount.row;
  const amount = Number(body?.amount ?? 0);
  if (!(amount > 0)) return c.json({ error: 'amount 必须大于 0' }, 400);
  // 计划币种强制与订单一致（D2）：跨币种计划会污染应收的分币种口径
  const orderCurrency = String(order.currency || 'USD');
  if (body?.currency && String(body.currency) !== orderCurrency) {
    return c.json(
      {
        error: `回款计划币种（${String(body.currency)}）与订单币种（${orderCurrency}）不一致，请勿混币种`,
      },
      400,
    );
  }
  const id = randomUUID();
  // 【T39 P0-7④】请款前置单证校验 = **软阻断**：
  //   齐套 <100% 或发票金额与订单不一致时，先回 needs_ack 提示；
  //   前端填 override_reason 后可继续，后端留痕（trade_document_events + 订单时间线）。
  //   绝不硬拒绝——财务口径要能强制继续。
  const overrideReason = String(body?.override_reason ?? '').trim();
  // 定稿口径：强制继续必须写清原因（≥5 字），否则拦在「填原因」这一步，而不是拒绝业务
  if (overrideReason && overrideReason.length < 5) {
    return c.json({ error: '强制继续需填写不少于 5 个字的原因' }, 400);
  }
  const docCheck = computeCompleteness({
    id: String(order.id),
    customer_id: (order.customer_id as string | null) ?? null,
    delivery_term: (order.delivery_term as string | null) ?? null,
    ship_date: (order.ship_date as string | null) ?? null,
    currency: (order.currency as string | null) ?? null,
    total_amount: Number(order.total_amount ?? 0),
    items: order.items,
  });
  const hasBlocker = docCheck.score < 100 || docCheck.mismatch.length > 0;
  if (hasBlocker && !overrideReason) {
    const missingNames = docCheck.missing
      .map((code) => docTypeName(code))
      .join('、');
    return c.json(
      {
        needs_ack: true,
        message: `单证未齐套（${docCheck.score}%），请先确认或填写原因继续`,
        check: {
          score: docCheck.score,
          missing: docCheck.missing,
          missing_names: missingNames,
          expired: docCheck.expired,
          mismatch: docCheck.mismatch,
          issues: docCheck.issues,
        },
      },
      200,
    );
  }
  if (hasBlocker && overrideReason) {
    // 强制继续：留痕（单证事件 + 订单时间线），不改变单证本身状态
    writeDocumentEvent({
      documentId: null,
      orderId: String(order.id),
      action: 'override',
      fromStatus: null,
      toStatus: null,
      note: `单证未齐套（${docCheck.score}%）强制请款，原因：${overrideReason}`,
      actorId: user.id,
    });
  }
  getDb()
    .prepare(
      'INSERT INTO trade_receivables (id, order_id, kind, stage, due_date, amount, currency, status, remark, created_at, updated_at, doc_override_reason, doc_override_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
    )
    .run(
      id,
      String(order.id),
      'plan',
      String(body?.stage ?? '定金'),
      String(body?.due_date ?? ''),
      amount,
      orderCurrency,
      'pending',
      String(body?.remark ?? ''),
      now(),
      now(),
      hasBlocker && overrideReason ? overrideReason : null,
      hasBlocker && overrideReason ? now() : null,
    );
  writeOrderEvent(
    String(order.id),
    'receivable',
    null,
    null,
    `新增回款计划 ${String(body?.stage ?? '定金')} ${amount} ${String(order.currency)}${
      hasBlocker && overrideReason ? `（单证未齐套，强制继续：${overrideReason}）` : ''
    }`,
    user.id,
  );
  // 订单已开票时给个明确提示：这张计划和发票是**同一笔应收**。
  // 财务总览按发票计（见 business-finance 的 trade_receivable_overlap），
  // 不提示的话，用户会以为「我加了 700 计划，总额怎么没涨」。
  const warnings: string[] = [];
  try {
    const openInv = await findOpenInvoiceOfOrder(String(order.order_no || ''));
    if (openInv) {
      warnings.push(
        `该订单已开票（${openInv.name}，应收余额 ${openInv.residual.toFixed(2)} ${orderCurrency}）：` +
          '本计划与发票是同一笔应收，财务总览按发票计算、不重复相加；登记回款会直接核销这张发票。',
      );
    }
  } catch {
    // 读不到发票不影响建计划，静默跳过提示
  }
  return c.json(
    {
      receivable: getDb()
        .prepare('SELECT * FROM trade_receivables WHERE id = ?')
        .get(id),
      warnings,
      order_id: String(order.id),
      mounted: mount.mounted,
    },
    201,
  );
});

// 回款登记：**先记账到 Odoo，再落本地凭据**（2026-11-06 口径调整）
//
// 原来的顺序是纯本地：写一行 actual + 把 plan 标 paid，就返回 200。
// 结果 Odoo 发票的 amount_residual 永远不动 ⇒ 财务总览的「应收账龄」按发票算，
// 越滚越大，客户其实早付了。账（本地）与实（Odoo）两条线，根因就在这里。
//
// 现在的契约：
//   ① 订单在 Odoo 有未付发票 → 调 account.payment.register 真核销，金额不得超余额；
//   ② 订单还没开票 → 记一张「预收」account.payment（钱确实收到了，账上要有）；
//   ③ 客户在 Odoo 没档案 → 直接拒绝（宁可不让点，也不留一笔看不见的收款）；
//   ④ Odoo 任何一步失败 → 502，**本地一行都不写**。宁可让用户重试，也不造出
//      「本地显示已回款、Odoo 没有」这种最难查的账实不符。
trade.post('/receivables/:id/pay', async (c) => {
  const user = c.get('user') as AuthUser;
  const body = await c.req.json().catch(() => null);
  const row = getDb()
    .prepare(
      `SELECT r.*, o.owner_user_id AS order_owner, o.erp_order_id AS erp_order_id,
              o.order_no AS order_no, o.customer_id AS customer_id,
              o.currency AS order_currency
       FROM trade_receivables r
       JOIN trade_sales_orders o ON o.id = r.order_id WHERE r.id = ?`,
    )
    .get(c.req.param('id')) as Record<string, unknown> | undefined;
  if (!row || (!hasGlobalDataAccess(user) && row.order_owner !== user.id)) {
    return c.json({ error: '应收记录不存在' }, 404);
  }
  if (row.kind !== 'plan')
    return c.json({ error: '仅回款计划可登记实收' }, 400);
  if (row.status === 'paid') return c.json({ error: '该计划已结清' }, 400);
  const actual = Number(body?.amount ?? row.amount);
  if (!(actual > 0)) return c.json({ error: 'amount 必须大于 0' }, 400);

  const orderNo = String(row.order_no || '');
  const currency = String(row.order_currency || row.currency || 'USD');
  const stageLabel = row.stage ? String(row.stage) : '';
  const payDate = String(body?.pay_date || '').trim().slice(0, 10) || now().slice(0, 10);
  const method = String(body?.method ?? '').trim();
  const warnings: string[] = [];

  // ── ① 记账到 Odoo ──────────────────────────────────────────────────────────
  let invoiceId: number | null = null;
  let paymentRef = '';
  let booked: 'invoice' | 'advance' = 'invoice';
  try {
    const openInv = await findOpenInvoiceOfOrder(orderNo);
    if (openInv) {
      if (actual > openInv.residual + 0.005) {
        return c.json(
          {
            error:
              `收款 ${actual} ${currency} 超过发票 ${openInv.name} 的应收余额 ` +
              `${openInv.residual.toFixed(2)}（多收请走预收或分次登记）`,
          },
          400,
        );
      }
      const out = await payInvoice(`odoo:${openInv.id}`, {
        amount: actual,
        pay_date: payDate,
        method,
        notes: `外贸回款 ${orderNo}${stageLabel ? ' ' + stageLabel : ''}`,
      });
      invoiceId = openInv.id;
      warnings.push(...(out.warnings ?? []));
      const pay = (out.data as { payment?: { id?: string } } | undefined)?.payment;
      paymentRef = String(pay?.id ?? '');
    } else {
      // 没开票：钱已经到账，账上必须有这笔 —— 记预收，不做无票挂账。
      booked = 'advance';
      const pid = await resolveOdooPartnerId(String(row.customer_id || ''));
      if (!pid) {
        return c.json(
          {
            error:
              '该订单的客户在 Odoo 没有档案，且订单尚未开票，无法记账。' +
              '请先在 CRM 补全客户（或到 ERP 开票）后再登记回款。',
          },
          400,
        );
      }
      const out = await createStandalonePayment({
        direction: '收款',
        amount: actual,
        currency,
        partner_id: `odoo:${pid}`,
        pay_date: payDate,
        method,
        notes: `外贸回款 ${orderNo}${stageLabel ? ' ' + stageLabel : ''}（订单未开票，按预收记账）`,
      });
      warnings.push(...(out.warnings ?? []));
      warnings.push('该订单在 Odoo 还没有发票，本次按「预收」记账；开票后请到 ERP 把该预收核销到发票上');
      const pay = out.data as { id?: string } | undefined;
      paymentRef = String(pay?.id ?? '');
    }
  } catch (err) {
    logger.error(
      { err: (err as Error).message?.slice(0, 300), orderNo },
      '[trade] 回款记账到 Odoo 失败',
    );
    return c.json(
      { error: `回款未记账，未登记：${(err as Error).message?.slice(0, 200)}` },
      502,
    );
  }

  // ── ② 记账成功后才落本地凭据（用 Odoo 的收款/发票号做追溯锚点） ──────────
  const db = getDb();
  const actualId = randomUUID();
  const tx = db.transaction(() => {
    db.prepare(
      `INSERT INTO trade_receivables (id, order_id, kind, stage, amount, currency,
        paid_at, status, remark, created_at, updated_at, odoo_payment_id, odoo_invoice_id)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      actualId,
      String(row.order_id),
      'actual',
      row.stage ? String(row.stage) : null,
      actual,
      currency,
      now(),
      'paid',
      `实收（计划 ${String(row.id)}${invoiceId ? `，核销发票 ${invoiceId}` : '，预收'}）`,
      now(),
      now(),
      paymentRef || null,
      invoiceId ? String(invoiceId) : null,
    );
    db.prepare(
      'UPDATE trade_receivables SET status = ?, paid_at = ?, updated_at = ? WHERE id = ?',
    ).run('paid', now(), now(), row.id);
  });
  tx();

  writeAudit({
    ownerUserId: String(row.order_owner),
    actorId: user.id,
    objectType: 'trade_receivable',
    objectId: String(row.id),
    action: 'pay',
    afterSummary: `${actual} ${currency}`,
  });
  writeOrderEvent(
    String(row.order_id),
    'receivable_paid',
    'pending',
    'paid',
    `回款实收 ${actual} ${currency}${
      booked === 'invoice' ? `（核销 Odoo 发票 #${invoiceId}）` : '（Odoo 预收，未开票）'
    }`,
    user.id,
  );
  return c.json({
    receivable: getDb()
      .prepare('SELECT * FROM trade_receivables WHERE id = ?')
      .get(row.id),
    odoo: {
      booked,
      invoice_id: invoiceId,
      payment_id: paymentRef,
      warnings,
    },
    warnings,
  });
});

// ── 单证 ─────────────────────────────────────────────────────────────────────

trade.post('/orders/:id/documents', async (c) => {
  const user = c.get('user') as AuthUser;
  const body = await c.req.json().catch(() => null);
  // docs/167 §4 B1-2：同物流 —— 纯 Odoo 单首次上传单证时补建挂载行
  const mount = await ensureFulfillmentMount(user, c.req.param('id'));
  if (!mount.ok) return c.json({ error: mount.error }, mount.status);
  const order = mount.row;
  const docType = String(body?.doc_type ?? '');
  const name = String(body?.name ?? '').trim();
  const fileRef = String(body?.file_ref ?? '');
  if (!docType) return c.json({ error: 'doc_type 必填' }, 400);
  if (!name) return c.json({ error: 'name 必填' }, 400);
  if (!/^(files\/[\w-]+|https?:\/\/)/.test(fileRef)) {
    return c.json(
      { error: 'file_ref 必须为受控文件引用（files/:id）或 http(s) 链接' },
      400,
    );
  }
  const id = randomUUID();
  getDb()
    .prepare(
      'INSERT INTO trade_order_documents (id, order_id, doc_type, name, file_ref, status, created_by, created_at) VALUES (?,?,?,?,?,?,?,?)',
    )
    .run(
      id,
      String(order.id),
      docType,
      name,
      fileRef,
      String(body?.status ?? 'draft'),
      user.id,
      now(),
    );
  writeOrderEvent(
    String(order.id),
    'document',
    null,
    null,
    `上传单证 ${docType}：${name}`,
    user.id,
  );
  return c.json(
    {
      document: getDb()
        .prepare('SELECT * FROM trade_order_documents WHERE id = ?')
        .get(id),
      order_id: String(order.id),
      mounted: mount.mounted,
    },
    201,
  );
});

trade.get('/orders/:id/documents', (c) => {
  const user = c.get('user') as AuthUser;
  const raw = c.req.param('id');
  // 纯 Odoo 单还没有挂载行 → 单证就是「没上传过」，返回空数组而不是 404
  //（原来 404「订单不存在」，语义不对：单存在，只是没有本地子行）
  if (/^so:\d+$/.test(raw)) {
    const hit = getDb()
      .prepare(
        `SELECT id FROM trade_sales_orders
          WHERE erp_order_id = ? AND deleted_at IS NULL LIMIT 1`,
      )
      .get(`odoo:${raw.slice(3)}`) as { id?: string } | undefined;
    if (!hit?.id) return c.json({ documents: [], _odoo_only: true });
  }
  const order = loadOwnedRow(user, 'trade_sales_orders', raw);
  if (!order) return c.json({ error: '订单不存在' }, 404);
  const docs = getDb()
    .prepare(
      'SELECT * FROM trade_order_documents WHERE order_id = ? ORDER BY created_at DESC',
    )
    .all(order.id);
  return c.json({ documents: docs });
});

export default trade;
