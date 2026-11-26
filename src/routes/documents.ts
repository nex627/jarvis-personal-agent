// ============================================================================
// 报关单证路由（T39 / docs/报关单证板块设计方案.md）
//   挂载点：/api/business/documents
//
//   设计要点：
//   - 单证可见性**继承订单可见性**（不新造规则）：以订单行做权限判定；
//   - 已签发/已归档不可直接改字段，变更走 POST /:id/reissue 生成新版本；
//   - 齐套检查是只读计算 + 落一份 trade_document_checks（供看板统计）；
//   - 生成件走服务端 HTML + @page 打印（复用报价单导出的范式，不引无头依赖），
//     落 trade_document_files 并以 files/<id> 挂成一条草稿单证。
// ============================================================================

import crypto from 'node:crypto';
import path from 'node:path';
import { Hono } from 'hono';
import type { Variables } from '../web-context.js';
import { authMiddleware } from '../middleware/auth.js';
import type { AuthUser } from '../types.js';
import { getDb } from '../db.js';
import { resolveUserOrg } from '../orgs/org-context.js';
// 【2026-11-07】数据范围：业务岗按负责人隔离，职能岗（单证/采购等）看全部
import { hasGlobalDataAccess } from '../orgs/data-scope.js';
import { nowIso } from '../services/business/shared.js';
import { odooCallKw } from '../services/odoo-client.js';
import { listOrders } from '../services/erp-odoo-orders.js';
import {
  assertTransitionAllowed,
  computeCompleteness,
  docTypeMap,
  effectiveReviewStatus,
  isEditable,
  isImmutable,
  listDocTypes,
  nextDocNo,
  persistCompleteness,
  readGeneratedFile,
  resolveChecklist,
  resolveDestCountry,
  runDocumentAlertsScan,
  statusLabel,
  storeGeneratedFile,
  writeDocumentEvent,
  type DocAction,
} from '../documents-core.js';

const documents = new Hono<{ Variables: Variables }>();
documents.use('*', authMiddleware);

const now = nowIso;

// ── 订单源（docs/104 §10.3）─────────────────────────────────────────────────
//
//   local（默认）  旧外贸站本地表 trade_sales_orders —— 行为一字不变
//   odoo           Odoo sale.order —— 底座工厂那套真源（测试服 318 单）
//
// 用环境变量切，不动表结构、不动状态机；两台机器的同一份镜像靠它区分行为。
const DOC_ORDER_SOURCE = (process.env.DOC_ORDER_SOURCE || 'local').trim().toLowerCase();
const ODOO_SOURCE = DOC_ORDER_SOURCE === 'odoo';

// ── 可见性（继承订单域） ────────────────────────────────────────────────────

interface OrderLite {
  id: string;
  owner_user_id: string;
  order_no: string | null;
  customer_id: string | null;
  currency: string | null;
  total_amount: number | null;
  delivery_term: string | null;
  ship_date: string | null;
  items: string | null;
  /** 以下三项只有 Odoo 源会填：客户名/目的国/订单状态 */
  customer_name?: string | null;
  destination?: string | null;
  order_status?: string | null;
}

/**
 * 按客户名在 Odoo 里搜客户 id（`odo:<lead_id>`）。
 *
 * 单证页的「按客户名搜订单」原来靠 `crm_customers.name LIKE`，本地客户表已删除
 * （docs/169），改为先在 Odoo 搜出候选客户，再用 `customer_id IN (...)` 过滤订单。
 * Odoo 不可用时返回空数组 —— 搜索退化为只按单号，不猜。
 */
async function odooCustomerIdsByName(q: string): Promise<string[]> {
  if (!q) return [];
  try {
    const { odooCallKw } = await import('../services/odoo-client.js');
    const rows = (await odooCallKw('crm.lead', 'search_read', [
      [['name', 'ilike', q]],
      ['id'],
    ], { limit: 200 })) as Array<Record<string, unknown>>;
    return rows
      .map((r) => Number(r.id))
      .filter((n) => Number.isFinite(n) && n > 0)
      .map((n) => `odo:${n}`);
  } catch {
    return [];
  }
}

/** Odoo 的 incoterm 可能是 "FOB" 也可能带描述，统一取前三位代码。 */
function incotermCode(raw: unknown): string | null {
  const s = String(raw ?? '').trim().toUpperCase();
  if (!s) return null;
  const m = s.match(/^([A-Z]{3})\b/);
  return m ? m[1] : s.slice(0, 3);
}

function loadOrder(id: string): OrderLite | null {
  const row = getDb()
    .prepare(
      `SELECT id, owner_user_id, order_no, customer_id, currency, total_amount,
              delivery_term, ship_date, items
       FROM trade_sales_orders WHERE id = ? AND deleted_at IS NULL`,
    )
    .get(String(id)) as OrderLite | undefined;
  return row ?? null;
}

/**
 * 从 Odoo 读一张订单，装配成单证域认识的形状。
 * id 允许带 `odoo:` 前缀（看板回传的 id 就是纯数字，两种都认）。
 */
async function loadOdooOrder(rawId: string): Promise<OrderLite | null> {
  const numeric = Number(String(rawId).replace(/^odoo:/i, ''));
  if (!Number.isFinite(numeric) || numeric <= 0) return null;
  try {
    const rows = await odooCallKw<Array<Record<string, unknown>>>('sale.order', 'read', [[numeric]], {
      fields: [
        'name', 'partner_id', 'incoterm', 'commitment_date', 'date_order',
        'currency_id', 'amount_total', 'order_line', 'state',
      ],
    });
    const so = rows?.[0];
    if (!so) return null;

    const partnerId = Array.isArray(so.partner_id) ? Number(so.partner_id[0]) : 0;
    const customerName = Array.isArray(so.partner_id) ? String(so.partner_id[1] ?? '') : '';
    let country: string | null = null;
    if (partnerId) {
      const p = (
        await odooCallKw<Array<Record<string, unknown>>>('res.partner', 'read', [[partnerId]], {
          fields: ['country_id'],
        })
      )?.[0];
      country = p && Array.isArray(p.country_id) ? String(p.country_id[1]) : null;
    }

    const lineIds = Array.isArray(so.order_line) ? so.order_line.map(Number).filter((n) => n > 0) : [];
    const lines = lineIds.length
      ? await odooCallKw<Array<Record<string, unknown>>>('sale.order.line', 'read', [lineIds], {
          fields: ['name', 'product_uom_qty', 'price_unit', 'price_subtotal', 'product_uom_id'],
        })
      : [];
    const items = lines.map((l) => ({
      name: String(l.name ?? '').trim(),
      qty: Number(l.product_uom_qty ?? 0),
      unit: Array.isArray(l.product_uom_id) ? String(l.product_uom_id[1]) : '',
      unit_price: Number(l.price_unit ?? 0),
      amount: Number(l.price_subtotal ?? 0),
    }));

    return {
      id: String(numeric),
      owner_user_id: '',
      order_no: String(so.name ?? '') || null,
      customer_id: null,
      customer_name: customerName || null,
      currency: Array.isArray(so.currency_id) ? String(so.currency_id[1]) : null,
      total_amount: so.amount_total == null ? null : Number(so.amount_total),
      delivery_term: incotermCode(so.incoterm),
      ship_date: so.commitment_date ? String(so.commitment_date).slice(0, 10) : null,
      items: JSON.stringify(items),
      destination: country,
      order_status: so.state ? String(so.state) : null,
    };
  } catch {
    return null;
  }
}

/** 订单源统一入口：odoo 优先，取不到再回落本地表（两个源 id 不冲突）。 */
async function resolveOrder(id: string): Promise<OrderLite | null> {
  if (ODOO_SOURCE) {
    const hit = await loadOdooOrder(id);
    if (hit) return hit;
  }
  return loadOrder(id);
}


/** 与 trade 域一致的读可见性：全局数据权限全见 / 本人 / org_owner·org_manager 见本组织 */
function canViewOrder(user: AuthUser, order: OrderLite): boolean {
  // Odoo 源：订单本身在 Odoo 侧按租户库 + 公司隔离，引擎不再按「本地订单负责人」二次判人
  // （Odoo 订单没有本地 owner，硬套会把所有人挡在外面）。
  if (ODOO_SOURCE && order.owner_user_id === '') return true;
  if (hasGlobalDataAccess(user)) return true;
  if (order.owner_user_id === user.id) return true;
  const ctx = resolveUserOrg(user.id);
  if (ctx && (ctx.org_role === 'org_owner' || ctx.org_role === 'org_manager')) {
    const owner = getDb()
      .prepare('SELECT org_id FROM users WHERE id = ?')
      .get(order.owner_user_id) as { org_id: string | null } | undefined;
    return !!owner && owner.org_id === ctx.org_id;
  }
  return false;
}

/** 写权限：本人 / 全局数据权限（职能岗要做单证后续动作）。组织管理员不改写他人单证 */
function canWriteOrder(user: AuthUser, order: OrderLite): boolean {
  if (ODOO_SOURCE && order.owner_user_id === '') return true;
  return hasGlobalDataAccess(user) || order.owner_user_id === user.id;
}

/** 审核权限：admin / 职能岗，或订单所有者（组织内具备订单管理权限的成员） */
function canReview(user: AuthUser, order: OrderLite): boolean {
  if (ODOO_SOURCE && order.owner_user_id === '') return true;
  if (hasGlobalDataAccess(user)) return true;
  if (order.owner_user_id === user.id) return true;
  const ctx = resolveUserOrg(user.id);
  return !!ctx && (ctx.org_role === 'org_owner' || ctx.org_role === 'org_manager');
}

function orderScopeSql(user: AuthUser): { sql: string; params: unknown[] } {
  if (hasGlobalDataAccess(user)) return { sql: '', params: [] };
  const ctx = resolveUserOrg(user.id);
  if (ctx && (ctx.org_role === 'org_owner' || ctx.org_role === 'org_manager')) {
    return {
      sql: ' AND o.owner_user_id IN (SELECT id FROM users WHERE org_id = ?)',
      params: [ctx.org_id],
    };
  }
  return { sql: ' AND o.owner_user_id = ?', params: [user.id] };
}

// ── 序列化 ──────────────────────────────────────────────────────────────────

function shapeDoc(row: Record<string, unknown>): Record<string, unknown> {
  const types = docTypeMap();
  const code = String(row.doc_type ?? '');
  const meta = (() => {
    try {
      const parsed = JSON.parse(String(row.meta_json ?? '{}')) as unknown;
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  })();
  return {
    ...row,
    meta,
    review_status: effectiveReviewStatus(row as never),
    doc_type_name: types.get(code)?.name ?? code,
    issued: effectiveReviewStatus(row as never) === 'issued',
  };
}

async function loadDoc(user: AuthUser, id: string): Promise<{
  row: Record<string, unknown>;
  order: OrderLite;
} | null> {
  const row = getDb()
    .prepare('SELECT * FROM trade_order_documents WHERE id = ? AND deleted_at IS NULL')
    .get(String(id)) as Record<string, unknown> | undefined;
  if (!row) return null;
  const order = await resolveOrder(String(row.order_id));
  if (!order || !canViewOrder(user, order)) return null;
  return { row, order };
}

// ── 字典 / 清单 ─────────────────────────────────────────────────────────────

documents.get('/types', (c) => {
  const includeInactive = c.req.query('include_inactive') === '1';
  const rows = listDocTypes({ includeInactive }).map((row) => ({
    ...row,
    required_fields: (() => {
      try {
        const parsed = JSON.parse(row.required_fields_json) as unknown;
        return Array.isArray(parsed) ? parsed.map(String) : [];
      } catch {
        return [];
      }
    })(),
    active: Number(row.active) === 1,
  }));
  return c.json({ types: rows });
});

documents.get('/checklists', (c) => {
  const incoterm = c.req.query('incoterm') ?? c.req.query('trade_term') ?? '';
  const country = c.req.query('country') ?? '';
  const rows = getDb()
    .prepare('SELECT * FROM trade_document_checklists WHERE active = 1 ORDER BY name ASC')
    .all() as Array<Record<string, unknown>>;
  const resolved = resolveChecklist(incoterm, country);
  return c.json({
    checklists: rows.map((row) => ({
      ...row,
      required: (() => {
        try {
          const parsed = JSON.parse(String(row.required_json ?? '[]')) as unknown;
          return Array.isArray(parsed) ? parsed.map(String) : [];
        } catch {
          return [];
        }
      })(),
    })),
    resolved,
  });
});

// ── 列表（单证中心） ────────────────────────────────────────────────────────

documents.get('/', async (c) => {
  const user = c.get('user') as AuthUser;
  const q = c.req.query();
  const scope = orderScopeSql(user);
  const conds: string[] = ['d.deleted_at IS NULL', 'o.deleted_at IS NULL'];
  const params: unknown[] = [...scope.params];
  // 可见性条件必须进 WHERE（scope.sql 以 ' AND ' 开头，去掉前缀后作为独立条件）
  if (scope.sql) conds.push(scope.sql.replace(/^\s*AND\s+/i, ''));

  const reviewStatus = String(q.review_status ?? q.status ?? '').trim();
  if (reviewStatus && reviewStatus !== 'all') {
    conds.push("COALESCE(NULLIF(d.review_status,''), 'draft') = ?");
    params.push(reviewStatus);
  }
  if (q.order_id) {
    conds.push('d.order_id = ?');
    params.push(String(q.order_id));
  }
  if (q.customer_id) {
    conds.push('d.customer_id = ?');
    params.push(String(q.customer_id));
  }
  if (q.doc_type) {
    conds.push('d.doc_type = ?');
    params.push(String(q.doc_type));
  }
  if (q.expiring_in) {
    const days = Number(q.expiring_in);
    if (Number.isFinite(days) && days > 0) {
      conds.push("d.expires_at IS NOT NULL AND d.expires_at <> '' AND date(d.expires_at) <= date('now', ?)");
      params.push(`+${Math.trunc(days)} days`);
    }
  }
  if (q.ship_from) {
    conds.push('date(o.ship_date) >= date(?)');
    params.push(String(q.ship_from));
  }
  if (q.ship_to) {
    conds.push('date(o.ship_date) <= date(?)');
    params.push(String(q.ship_to));
  }
  if (q.q) {
    conds.push('(d.name LIKE ? OR d.doc_no LIKE ? OR o.order_no LIKE ?)');
    const like = `%${String(q.q)}%`;
    params.push(like, like, like);
  }
  // 已被新版本替代的旧版默认不显示（可用 include_superseded=1 看历史）
  if (q.include_superseded !== '1') conds.push('d.superseded_by IS NULL');

  const pageSize = Math.min(200, Math.max(1, Number(q.page_size ?? 50) || 50));
  const page = Math.max(1, Number(q.page ?? 1) || 1);
  const offset = (page - 1) * pageSize;

  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
  const totalRow = getDb()
    .prepare(
      `SELECT COUNT(*) AS n FROM trade_order_documents d
       JOIN trade_sales_orders o ON o.id = d.order_id
       ${where}`,
    )
    .get(...params) as { n: number };

  const rows = getDb()
    .prepare(
      `SELECT d.*, o.order_no AS order_no, o.currency AS order_currency,
              o.total_amount AS order_amount, o.ship_date AS ship_date
       FROM trade_order_documents d
       JOIN trade_sales_orders o ON o.id = d.order_id
       ${where}
       ORDER BY COALESCE(d.updated_at, d.created_at) DESC
       LIMIT ? OFFSET ?`,
    )
    .all(...params, pageSize, offset) as Array<Record<string, unknown>>;

  // 🔴 2026-11-25（docs/169）：客户名原来 LEFT JOIN 本地 crm_customers（表已删）。
  //   改为按单据上的 customer_id 批量向 Odoo 要名字；Odoo 不可用时名字为 null，
  //   列表照常返回（不因读不到名字整页失败）。
  const { getCustomerNames } = await import('../services/crm-odoo.js');
  const nameById = await getCustomerNames(
    Array.from(new Set(rows.map((r) => String(r.customer_id || '')).filter(Boolean))),
  );

  return c.json({
    documents: rows.map((r) =>
      shapeDoc({
        ...r,
        customer_name: nameById.get(String(r.customer_id || '')) ?? null,
      }),
    ),
    total: Number(totalRow?.n ?? 0),
    page,
    page_size: pageSize,
  });
});

/** 单证中心顶部四个数字卡 */
documents.get('/stats', (c) => {
  const user = c.get('user') as AuthUser;
  const scope = orderScopeSql(user);
  const rows = getDb()
    .prepare(
      `SELECT COALESCE(NULLIF(d.review_status,''), 'draft') AS st,
              COUNT(*) AS n,
              SUM(CASE WHEN d.expires_at IS NOT NULL AND d.expires_at <> ''
                        AND date(d.expires_at) BETWEEN date('now') AND date('now','+30 days')
                       THEN 1 ELSE 0 END) AS expiring,
              SUM(CASE WHEN strftime('%Y-%m', COALESCE(d.issued_at, d.updated_at, d.created_at)) = strftime('%Y-%m','now')
                        AND COALESCE(NULLIF(d.review_status,''),'draft') = 'issued'
                       THEN 1 ELSE 0 END) AS issued_this_month
       FROM trade_order_documents d
       JOIN trade_sales_orders o ON o.id = d.order_id
       WHERE d.deleted_at IS NULL AND o.deleted_at IS NULL AND d.superseded_by IS NULL ${scope.sql}
       GROUP BY st`,
    )
    .all(...scope.params) as Array<{ st: string; n: number; expiring: number; issued_this_month: number }>;

  const byStatus: Record<string, number> = {};
  let expiring = 0;
  let issuedThisMonth = 0;
  for (const row of rows) {
    byStatus[String(row.st)] = Number(row.n);
    expiring += Number(row.expiring ?? 0);
    issuedThisMonth += Number(row.issued_this_month ?? 0);
  }

  // 齐套缺口票数：订单有必备清单但 score<100
  const orders = getDb()
    .prepare(
      `SELECT o.id, o.owner_user_id, o.order_no, o.delivery_term, o.ship_date,
              o.currency, o.total_amount, o.customer_id
       FROM trade_sales_orders o
       WHERE o.deleted_at IS NULL ${scope.sql}`,
    )
    .all(...scope.params) as Array<Record<string, unknown>>;
  let gaps = 0;
  for (const order of orders) {
    const result = computeCompleteness(order as never);
    if (result.required.length > 0 && result.score < 100) gaps += 1;
  }

  return c.json({
    pending_review: byStatus.pending_review ?? 0,
    expiring_30d: expiring,
    checklist_gaps: gaps,
    issued_this_month: issuedThisMonth,
    by_status: byStatus,
  });
});

/** 提醒列表（与 org_alerts 同源，kind='trade_document'） */
documents.get('/alerts', (c) => {
  const user = c.get('user') as AuthUser;
  const rows = getDb()
    .prepare(
      `SELECT * FROM org_alerts
       WHERE kind = 'trade_document' AND resolved_at IS NULL
         AND (org_id = ? OR ? = 1)
       ORDER BY created_at DESC LIMIT 100`,
    )
    .all(user.id, user.role === 'admin' ? 1 : 0) as Array<Record<string, unknown>>;
  return c.json({ alerts: rows });
});

// ── 订单齐套看板（docs/104 §10.3）───────────────────────────────────────────
//
// 为什么需要它：`/documents` 原来的主体是「按单证分组」，而 trade_order_documents
// 现在是 0 行 —— 换掉订单源也还是空页。真正的业务问题是「这 318 单里，哪些缺件」，
// 所以这里以**订单**为主键，逐单跑 computeCompleteness，返回缺什么、齐套几分。
//
// 只读：不落 trade_document_checks，不改订单状态；写库仍走 POST /orders/:id/check。
documents.get('/board', async (c) => {
  const user = c.get('user') as AuthUser;
  const q = String(c.req.query('q') ?? '').trim();
  const limit = Math.min(500, Math.max(1, Number(c.req.query('limit') ?? 200) || 200));

  let orders: OrderLite[] = [];
  if (ODOO_SOURCE) {
    const list = await listOrders({ q: q || undefined, limit });
    // OrderEngine 的 id 形如 "odoo:729"（engine id 前缀），直接 Number() 会得到 NaN，
    // 目的国就整批丢失 —— 这里必须先剥前缀再转数字。
    const odooNum = (v: unknown): number => Number(String(v ?? '').replace(/^odoo:/i, ''));
    const partnerIds = [
      ...new Set(list.map((o) => odooNum(o.partner_id)).filter((n) => Number.isFinite(n) && n > 0)),
    ];
    const countryMap = new Map<number, string>();
    if (partnerIds.length) {
      const rows = await odooCallKw<Array<Record<string, unknown>>>('res.partner', 'read', [partnerIds], {
        fields: ['country_id'],
      });
      for (const r of rows) {
        const cid = Number(r.id);
        const country = Array.isArray(r.country_id) ? String(r.country_id[1] ?? '') : '';
        if (country) countryMap.set(cid, country);
      }
    }
    orders = list.map((o) => ({
      id: String(o.id),
      owner_user_id: '',
      order_no: o.order_no || null,
      customer_id: null,
      customer_name: o.partner_name || null,
      currency: o.currency || null,
      total_amount: o.total_amount ?? null,
      delivery_term: incotermCode(o.incoterm),
      ship_date: o.delivery_date ? String(o.delivery_date).slice(0, 10) : null,
      items: JSON.stringify(o.lines ?? []),
      destination: countryMap.get(odooNum(o.partner_id)) || null,
      order_status: o.status || null,
    }));
  } else {
    // 🔴 2026-11-25（docs/169）：本地 crm_customers 已删除（本分支是「本地单」降级路径，
    //   当前 `DOC_ORDER_SOURCE=odoo`，走不到这里；保留它是因为改环境变量就能启用）。
    //   客户名改为取回后用 Odoo 批量解析；按客户名搜索改成「先在 Odoo 搜客户 id →
    //   `customer_id IN (...)`」，Odoo 不可用时退化为只按单号搜。
    //   目的国原先取客户表的 region 列，本地已无此数据 —— 置 null 并在齐套判定里
    //   按「未指定目的国」处理，不编造。
    const scope = orderScopeSql(user);
    const like = q ? `%${q}%` : '%';
    const matchedIds = q ? await odooCustomerIdsByName(q) : [];
    const nameCond = matchedIds.length
      ? ` OR o.customer_id IN (${matchedIds.map(() => '?').join(',')})`
      : '';
    orders = getDb()
      .prepare(
        `SELECT o.id, o.owner_user_id, o.order_no, o.customer_id, o.currency,
                o.total_amount, o.delivery_term, o.ship_date, o.items
         FROM trade_sales_orders o
         WHERE o.deleted_at IS NULL ${scope.sql}
           AND (o.order_no LIKE ?${nameCond})
         ORDER BY o.ship_date IS NULL, o.ship_date ASC
         LIMIT ?`,
      )
      .all(...scope.params, like, ...matchedIds, limit) as OrderLite[];
    const { getCustomerNames } = await import('../services/crm-odoo.js');
    const nameById = await getCustomerNames(
      Array.from(new Set(orders.map((o) => String(o.customer_id || '')).filter(Boolean))),
    );
    orders = orders.map((o) => ({
      ...o,
      customer_name: nameById.get(String(o.customer_id || '')) ?? null,
      destination: null,
    }));
  }

  const board = orders.map((order) => {
    const check = computeCompleteness(order as never);
    return {
      order_id: String(order.id),
      order_no: order.order_no,
      customer_name: order.customer_name ?? null,
      destination: resolveDestCountry(order as never),
      delivery_term: order.delivery_term,
      ship_date: order.ship_date,
      currency: order.currency,
      total_amount: order.total_amount,
      order_status: order.order_status ?? null,
      score: check.score,
      required: check.required,
      issued: check.issued,
      missing: check.missing,
      checklist_names: check.checklist_names,
      issues: check.issues.slice(0, 4).map((i) => ({
        type: i.type,
        severity: i.severity,
        message: i.message,
      })),
    };
  });

  // 缺口大的在前，同分按船期近的在前（没船期的排最后）
  board.sort((a, b) => {
    const byScore = a.score - b.score;
    if (byScore !== 0) return byScore;
    return String(a.ship_date ?? '9999-12-31').localeCompare(String(b.ship_date ?? '9999-12-31'));
  });

  return c.json({
    source: ODOO_SOURCE ? 'odoo' : 'local',
    total: board.length,
    gaps: board.filter((row) => row.required.length > 0 && row.score < 100).length,
    orders: board,
  });
});

documents.post('/alerts/scan', (c) => {
  const user = c.get('user') as AuthUser;
  if (user.role !== 'admin') return c.json({ error: '仅管理员可手动触发扫描' }, 403);
  return c.json({ result: runDocumentAlertsScan() });
});

documents.post('/alerts/:id/resolve', (c) => {
  const user = c.get('user') as AuthUser;
  const info = getDb()
    .prepare(
      `UPDATE org_alerts SET resolved_at = ? WHERE id = ? AND (org_id = ? OR ? = 1)`,
    )
    .run(now(), Number(c.req.param('id')), user.id, user.role === 'admin' ? 1 : 0);
  if (Number(info.changes ?? 0) === 0) return c.json({ error: '提醒不存在' }, 404);
  return c.json({ ok: true });
});

// ── 组织抬头档案（发票/装箱单用） ──────────────────────────────────────────

function currentOrgId(user: AuthUser): string {
  const ctx = resolveUserOrg(user.id);
  if (ctx?.org_id) return String(ctx.org_id);
  const row = getDb()
    .prepare('SELECT org_id FROM users WHERE id = ?')
    .get(user.id) as { org_id: string | null } | undefined;
  return String(row?.org_id ?? user.id);
}

documents.get('/org-profile', (c) => {
  const user = c.get('user') as AuthUser;
  const orgId = currentOrgId(user);
  const row = getDb()
    .prepare('SELECT * FROM org_doc_profiles WHERE org_id = ?')
    .get(orgId) as Record<string, unknown> | undefined;
  return c.json({
    profile: row
      ? {
          ...row,
          bank: (() => {
            try {
              const parsed = JSON.parse(String(row.bank_json ?? '{}')) as unknown;
              return parsed && typeof parsed === 'object' ? parsed : {};
            } catch {
              return {};
            }
          })(),
        }
      : null,
    org_id: orgId,
  });
});

documents.put('/org-profile', async (c) => {
  const user = c.get('user') as AuthUser;
  const body = await c.req.json().catch(() => null);
  const orgId = currentOrgId(user);
  const ctx = resolveUserOrg(user.id);
  const canEditOrgProfile =
    user.role === 'admin' ||
    !ctx ||
    ctx.org_role === 'org_owner' ||
    ctx.org_role === 'org_manager';
  if (!canEditOrgProfile) {
    return c.json({ error: '只有组织管理员可以维护抬头档案' }, 403);
  }
  const bank = body?.bank && typeof body.bank === 'object' ? body.bank : {};
  getDb()
    .prepare(
      `INSERT INTO org_doc_profiles
         (org_id, company_name_en, address_en, tel, email, bank_json, signatory, updated_by, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?)
       ON CONFLICT(org_id) DO UPDATE SET
         company_name_en = excluded.company_name_en,
         address_en = excluded.address_en,
         tel = excluded.tel,
         email = excluded.email,
         bank_json = excluded.bank_json,
         signatory = excluded.signatory,
         updated_by = excluded.updated_by,
         updated_at = excluded.updated_at`,
    )
    .run(
      orgId,
      String(body?.company_name_en ?? ''),
      String(body?.address_en ?? ''),
      String(body?.tel ?? ''),
      String(body?.email ?? ''),
      JSON.stringify(bank),
      String(body?.signatory ?? ''),
      user.id,
      now(),
    );
  return c.json({ ok: true, org_id: orgId });
});

// ── 单证 CRUD ───────────────────────────────────────────────────────────────

const FILE_REF_RE = /^(files\/[\w-]+|https?:\/\/)/;

documents.post('/', async (c) => {
  const user = c.get('user') as AuthUser;
  const body = await c.req.json().catch(() => null);
  const orderId = String(body?.order_id ?? '').trim();
  const order = await resolveOrder(orderId);
  if (!order || !canViewOrder(user, order)) return c.json({ error: '订单不存在' }, 404);
  if (!canWriteOrder(user, order)) return c.json({ error: '无权限操作该订单' }, 403);

  const types = docTypeMap();
  const docType = String(body?.doc_type ?? '').trim();
  if (!docType) return c.json({ error: 'doc_type 必填' }, 400);
  const type = types.get(docType);
  if (!type) return c.json({ error: `未知单证类型：${docType}` }, 400);
  if (Number(type.active) !== 1) {
    return c.json({ error: `单证类型「${type.name}」已停用，不能新建` }, 400);
  }
  const name = String(body?.name ?? '').trim() || type.name;
  const fileRef = body?.file_ref === undefined || body?.file_ref === null
    ? ''
    : String(body.file_ref);
  if (fileRef && !FILE_REF_RE.test(fileRef)) {
    return c.json(
      { error: 'file_ref 必须为受控文件引用（files/:id）或 http(s) 链接' },
      400,
    );
  }
  const meta =
    body?.meta && typeof body.meta === 'object' ? (body.meta as Record<string, unknown>) : {};
  const id = crypto.randomUUID();
  const docNo = String(body?.doc_no ?? '').trim() || nextDocNo(String(order.order_no ?? ''), docType);
  const docDate = String(body?.doc_date ?? '').trim() || now().slice(0, 10);

  getDb()
    .prepare(
      `INSERT INTO trade_order_documents
         (id, order_id, doc_type, name, file_ref, status, created_by, created_at,
          customer_id, doc_no, doc_date, issuer, issued_at, expires_at, review_status,
          reviewed_by, reviewed_at, reject_reason, meta_json, local_only, version,
          superseded_by, updated_at, deleted_at, legacy_doc_type)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      id,
      order.id,
      docType,
      name,
      fileRef,
      'draft',
      user.id,
      now(),
      order.customer_id ?? null,
      docNo,
      docDate,
      String(body?.issuer ?? ''),
      null,
      body?.expires_at ? String(body.expires_at) : null,
      'draft',
      null,
      null,
      null,
      JSON.stringify(meta),
      0,
      1,
      null,
      now(),
      null,
      null,
    );

  writeDocumentEvent({
    documentId: id,
    orderId: order.id,
    action: 'create',
    fromStatus: null,
    toStatus: 'draft',
    note: `新建单证 ${type.name}（${docNo}）`,
    actorId: user.id,
  });
  writeOrderEventSafe(order.id, user.id, `上传单证 ${type.name}：${name}`);

  return c.json(
    { document: shapeDoc(getDb().prepare('SELECT * FROM trade_order_documents WHERE id = ?').get(id) as Record<string, unknown>) },
    201,
  );
});

documents.patch('/:id', async (c) => {
  const user = c.get('user') as AuthUser;
  const found = await loadDoc(user, c.req.param('id'));
  if (!found) return c.json({ error: '单证不存在' }, 404);
  if (!canWriteOrder(user, found.order)) return c.json({ error: '无权限修改该单证' }, 403);
  const status = effectiveReviewStatus(found.row as never);
  if (isImmutable(status)) {
    return c.json(
      { error: `单证已「${statusLabel(status)}」，不可直接修改；请使用「重新签发」生成新版本` },
      400,
    );
  }
  if (!isEditable(status)) {
    return c.json(
      { error: `单证当前为「${statusLabel(status)}」，仅草稿或已驳回可修改` },
      400,
    );
  }
  const body = await c.req.json().catch(() => null);
  const patch: string[] = [];
  const params: unknown[] = [];
  const setIf = (column: string, value: unknown): void => {
    if (value === undefined) return;
    patch.push(`${column} = ?`);
    params.push(value);
  };
  setIf('doc_no', body?.doc_no === undefined ? undefined : String(body.doc_no));
  setIf('doc_date', body?.doc_date === undefined ? undefined : String(body.doc_date));
  setIf('issuer', body?.issuer === undefined ? undefined : String(body.issuer));
  setIf(
    'expires_at',
    body?.expires_at === undefined ? undefined : body.expires_at ? String(body.expires_at) : null,
  );
  setIf('name', body?.name === undefined ? undefined : String(body.name).trim() || found.row.name);
  if (body?.file_ref !== undefined) {
    const fileRef = String(body.file_ref ?? '');
    if (fileRef && !FILE_REF_RE.test(fileRef)) {
      return c.json(
        { error: 'file_ref 必须为受控文件引用（files/:id）或 http(s) 链接' },
        400,
      );
    }
    setIf('file_ref', fileRef || null);
  }
  if (body?.meta !== undefined) {
    const meta = body.meta && typeof body.meta === 'object' ? body.meta : {};
    setIf('meta_json', JSON.stringify(meta));
  }
  if (patch.length === 0) return c.json({ error: '没有可更新的字段' }, 400);
  patch.push('updated_at = ?');
  params.push(now());
  params.push(String(found.row.id));
  getDb()
    .prepare(`UPDATE trade_order_documents SET ${patch.join(', ')} WHERE id = ?`)
    .run(...params);

  writeDocumentEvent({
    documentId: String(found.row.id),
    orderId: found.order.id,
    action: 'update',
    fromStatus: status,
    toStatus: status,
    note: `修改单证字段：${patch.map((p) => p.split(' = ')[0]).filter((c) => c !== 'updated_at').join('、')}`,
    actorId: user.id,
  });
  return c.json({
    document: shapeDoc(
      getDb().prepare('SELECT * FROM trade_order_documents WHERE id = ?').get(String(found.row.id)) as Record<string, unknown>,
    ),
  });
});

/** 状态机流转：submit / approve / reject / archive / reopen */
documents.post('/:id/transition', async (c) => {
  const user = c.get('user') as AuthUser;
  const found = await loadDoc(user, c.req.param('id'));
  if (!found) return c.json({ error: '单证不存在' }, 404);
  if (!canWriteOrder(user, found.order)) return c.json({ error: '无权限操作该单证' }, 403);
  const body = await c.req.json().catch(() => null);
  const action = String(body?.action ?? '').trim() as DocAction;
  if (!['submit', 'approve', 'reject', 'archive', 'reopen'].includes(action)) {
    return c.json({ error: 'action 必须为 submit/approve/reject/archive/reopen' }, 400);
  }
  // 审核/归档需要审核权限
  if ((action === 'approve' || action === 'reject') && !canReview(user, found.order)) {
    return c.json({ error: '无审核权限（需订单管理权限）' }, 403);
  }
  const from = effectiveReviewStatus(found.row as never);
  const verdict = assertTransitionAllowed(from, action);
  if (!verdict.ok) return c.json({ error: verdict.error }, 400);

  const note = String(body?.note ?? body?.reason ?? '').trim();
  if (action === 'reject' && !note) {
    return c.json({ error: '驳回必须填写理由' }, 400);
  }

  const to = verdict.to;
  const sets = ['review_status = ?', 'updated_at = ?'];
  const params: unknown[] = [to, now()];
  if (to === 'issued') {
    sets.push('issued_at = ?', 'reviewed_by = ?', 'reviewed_at = ?', 'reject_reason = NULL');
    params.push(now(), user.id, now());
  }
  if (to === 'rejected') {
    sets.push('reviewed_by = ?', 'reviewed_at = ?', 'reject_reason = ?');
    params.push(user.id, now(), note);
  }
  if (to === 'archived') {
    sets.push('reviewed_by = ?', 'reviewed_at = ?');
    params.push(user.id, now());
  }
  // 兼容旧字段：status 与 review_status 对齐（旧接口读 status）
  sets.push('status = ?');
  params.push(to);
  params.push(String(found.row.id));
  getDb()
    .prepare(`UPDATE trade_order_documents SET ${sets.join(', ')} WHERE id = ?`)
    .run(...params);

  writeDocumentEvent({
    documentId: String(found.row.id),
    orderId: found.order.id,
    action,
    fromStatus: from,
    toStatus: to,
    note: note || null,
    actorId: user.id,
  });
  writeOrderEventSafe(
    found.order.id,
    user.id,
    `单证${statusLabel(from)}→${statusLabel(to)}：${String(found.row.name ?? '')}${note ? `（${note}）` : ''}`,
  );

  return c.json({
    document: shapeDoc(
      getDb().prepare('SELECT * FROM trade_order_documents WHERE id = ?').get(String(found.row.id)) as Record<string, unknown>,
    ),
  });
});

/** 重新签发：生成新版本，旧版本转 superseded 且 superseded_by 指向新版本 */
documents.post('/:id/reissue', async (c) => {
  const user = c.get('user') as AuthUser;
  const found = await loadDoc(user, c.req.param('id'));
  if (!found) return c.json({ error: '单证不存在' }, 404);
  if (!canWriteOrder(user, found.order)) return c.json({ error: '无权限操作该单证' }, 403);
  const body = await c.req.json().catch(() => null);
  const from = effectiveReviewStatus(found.row as never);
  if (from === 'superseded') {
    return c.json({ error: '该版本已被新版本替代，不能再次重新签发' }, 400);
  }
  const db = getDb();
  const newId = crypto.randomUUID();
  const nextVersion = Number(found.row.version ?? 1) + 1;
  const docNo = String(body?.doc_no ?? '').trim()
    || nextDocNo(String(found.order.order_no ?? ''), String(found.row.doc_type));
  const meta = body?.meta && typeof body.meta === 'object'
    ? body.meta
    : (() => {
        try {
          const parsed = JSON.parse(String(found.row.meta_json ?? '{}')) as unknown;
          return parsed && typeof parsed === 'object' ? parsed : {};
        } catch {
          return {};
        }
      })();

  db.transaction(() => {
    db.prepare(
      `INSERT INTO trade_order_documents
         (id, order_id, doc_type, name, file_ref, status, created_by, created_at,
          customer_id, doc_no, doc_date, issuer, issued_at, expires_at, review_status,
          reviewed_by, reviewed_at, reject_reason, meta_json, local_only, version,
          superseded_by, updated_at, deleted_at, legacy_doc_type)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      newId,
      String(found.row.order_id),
      String(found.row.doc_type),
      String(body?.name ?? found.row.name ?? ''),
      body?.file_ref === undefined ? found.row.file_ref : String(body.file_ref ?? ''),
      'draft',
      user.id,
      now(),
      found.row.customer_id ?? null,
      docNo,
      String(body?.doc_date ?? now().slice(0, 10)),
      String(body?.issuer ?? found.row.issuer ?? ''),
      null,
      body?.expires_at === undefined ? found.row.expires_at ?? null : String(body.expires_at ?? ''),
      'draft',
      null,
      null,
      null,
      JSON.stringify(meta),
      Number(found.row.local_only ?? 0),
      nextVersion,
      null,
      now(),
      null,
      found.row.legacy_doc_type ?? null,
    );
    db.prepare(
      `UPDATE trade_order_documents
       SET review_status = 'superseded', superseded_by = ?, updated_at = ?
       WHERE id = ?`,
    ).run(newId, now(), String(found.row.id));
  })();

  writeDocumentEvent({
    documentId: String(found.row.id),
    orderId: found.order.id,
    action: 'resign',
    fromStatus: from,
    toStatus: 'superseded',
    note: `重新签发：v${Number(found.row.version ?? 1)} → v${nextVersion}（新版本 ${newId}）`,
    actorId: user.id,
  });
  writeDocumentEvent({
    documentId: newId,
    orderId: found.order.id,
    action: 'create',
    fromStatus: null,
    toStatus: 'draft',
    note: `由 v${Number(found.row.version ?? 1)} 重新签发生成（${docNo}）`,
    actorId: user.id,
  });

  return c.json(
    {
      document: shapeDoc(
        getDb().prepare('SELECT * FROM trade_order_documents WHERE id = ?').get(newId) as Record<string, unknown>,
      ),
      superseded_id: String(found.row.id),
      version: nextVersion,
    },
    201,
  );
});

/**
 * 软删（P0-4④）：只置 deleted_at，不物理删文件，审计可见。
 * 已签发的单证也允许软删（作废场景），但必须留痕。
 */
documents.delete('/:id', async (c) => {
  const user = c.get('user') as AuthUser;
  const found = await loadDoc(user, c.req.param('id'));
  if (!found) return c.json({ error: '单证不存在' }, 404);
  if (!canWriteOrder(user, found.order)) return c.json({ error: '无权限删除该单证' }, 403);
  const from = effectiveReviewStatus(found.row as never);
  getDb()
    .prepare('UPDATE trade_order_documents SET deleted_at = ?, updated_at = ? WHERE id = ?')
    .run(now(), now(), String(found.row.id));
  writeDocumentEvent({
    documentId: String(found.row.id),
    orderId: found.order.id,
    action: 'delete',
    fromStatus: from,
    toStatus: 'deleted',
    note: '软删单证（文件保留，审计可见）',
    actorId: user.id,
  });
  return c.json({ ok: true });
});

// ── 齐套检查 ────────────────────────────────────────────────────────────────

documents.get('/orders/:orderId/check', async (c) => {
  const user = c.get('user') as AuthUser;
  const order = await resolveOrder(c.req.param('orderId'));
  if (!order || !canViewOrder(user, order)) return c.json({ error: '订单不存在' }, 404);
  return c.json({ check: computeCompleteness(order as never), dest_country: resolveDestCountry(order) });
});

documents.post('/orders/:orderId/check', async (c) => {
  const user = c.get('user') as AuthUser;
  const order = await resolveOrder(c.req.param('orderId'));
  if (!order || !canViewOrder(user, order)) return c.json({ error: '订单不存在' }, 404);
  return c.json({ check: persistCompleteness(order as never, user.id) });
});

// ── 生成：商业发票 / 装箱单 ─────────────────────────────────────────────────

function esc(value: unknown): string {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function fmtMoney(value: unknown, currency: string): string {
  return `${Number(value ?? 0).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })} ${currency}`;
}

function parseItems(raw: string | null): Array<Record<string, unknown>> {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as Array<Record<string, unknown>>) : [];
  } catch {
    return [];
  }
}

interface OrgProfileLike {
  company_name_en?: string | null;
  address_en?: string | null;
  tel?: string | null;
  email?: string | null;
  signatory?: string | null;
  bank?: Record<string, unknown>;
}

const PRINT_STYLE = `
  @page { size: A4; margin: 16mm; }
  * { box-sizing: border-box; }
  body { font-family: "Helvetica Neue", Arial, "Microsoft YaHei", sans-serif;
         color: #1a1a1a; font-size: 12px; margin: 0; }
  h1 { font-size: 20px; margin: 0 0 4px; letter-spacing: 1px; }
  .muted { color: #666; }
  .head { display: flex; justify-content: space-between; gap: 24px;
          border-bottom: 2px solid #1a1a1a; padding-bottom: 10px; }
  .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; margin: 14px 0; }
  .box { border: 1px solid #d8d2c8; border-radius: 6px; padding: 8px 10px; }
  .box h2 { font-size: 11px; text-transform: uppercase; margin: 0 0 6px; color: #666; }
  table { width: 100%; border-collapse: collapse; margin-top: 8px; }
  th, td { border: 1px solid #d8d2c8; padding: 6px 8px; text-align: left; }
  th { background: #f6f2ea; font-size: 11px; }
  td.num, th.num { text-align: right; white-space: nowrap; }
  tfoot td { font-weight: bold; background: #fbf8f2; }
  .note { margin-top: 14px; font-size: 11px; color: #8a4b00; }
  .sign { margin-top: 28px; display: flex; justify-content: space-between; }
  .sign div { width: 45%; border-top: 1px solid #999; padding-top: 6px; font-size: 11px; }
`;

function renderInvoiceHtml(input: {
  order: OrderLite;
  customerName: string;
  profile: OrgProfileLike;
  docNo: string;
  docDate: string;
  items: Array<Record<string, unknown>>;
  originCountry: string;
}): string {
  const currency = String(input.order.currency ?? 'USD');
  const rows = input.items
    .map((item, index) => {
      const qty = Number(item.qty ?? item.quantity ?? 0);
      const price = Number(item.price ?? item.unit_price ?? 0);
      return `<tr>
        <td class="num">${index + 1}</td>
        <td>${esc(item.name ?? item.product ?? '')}</td>
        <td>${esc(item.hs ?? item.hs_code ?? '')}</td>
        <td class="num">${qty}</td>
        <td class="num">${fmtMoney(price, currency)}</td>
        <td class="num">${fmtMoney(qty * price, currency)}</td>
      </tr>`;
    })
    .join('');
  const total = Number(input.order.total_amount ?? 0);
  const hsSet = Array.from(
    new Set(
      input.items
        .map((item) => String(item.hs ?? item.hs_code ?? '').trim())
        .filter(Boolean),
    ),
  );
  return `<!doctype html><html lang="en"><head><meta charset="utf-8" />
<title>Commercial Invoice ${esc(input.docNo)}</title><style>${PRINT_STYLE}</style></head>
<body>
  <div class="head">
    <div>
      <h1>COMMERCIAL INVOICE</h1>
      <div class="muted">${esc(input.profile.company_name_en || '（请在单证中心维护组织抬头）')}</div>
      <div class="muted">${esc(input.profile.address_en ?? '')}</div>
      <div class="muted">${esc(input.profile.tel ?? '')} ${esc(input.profile.email ?? '')}</div>
    </div>
    <div style="text-align:right">
      <div><b>Invoice No.</b> ${esc(input.docNo)}</div>
      <div><b>Date</b> ${esc(input.docDate)}</div>
      <div><b>Order</b> ${esc(input.order.order_no ?? '')}</div>
      <div><b>Incoterm</b> ${esc(input.order.delivery_term ?? '')}</div>
    </div>
  </div>
  <div class="grid">
    <div class="box"><h2>Buyer</h2><div>${esc(input.customerName)}</div></div>
    <div class="box"><h2>Payment / Origin</h2>
      <div>Currency: ${esc(currency)}</div>
      <div>Origin country: ${esc(input.originCountry)}</div>
      <div>HS codes: ${esc(hsSet.join(', ') || '-')}</div>
    </div>
  </div>
  <table>
    <thead><tr><th class="num">#</th><th>Description</th><th>HS Code</th>
      <th class="num">Qty</th><th class="num">Unit Price</th><th class="num">Amount</th></tr></thead>
    <tbody>${rows || '<tr><td colspan="6" class="muted">（订单没有明细行）</td></tr>'}</tbody>
    <tfoot><tr><td colspan="5">TOTAL</td><td class="num">${fmtMoney(total, currency)}</td></tr></tfoot>
  </table>
  <div class="sign">
    <div>${esc(input.profile.signatory ?? '')}<br/>Authorized Signature</div>
    <div>Beneficiary Bank: ${esc(String(input.profile.bank?.bank_name ?? ''))}<br/>
      A/C: ${esc(String(input.profile.bank?.account_no ?? ''))}<br/>
      SWIFT: ${esc(String(input.profile.bank?.swift ?? ''))}</div>
  </div>
  <p class="note">本单证由系统按订单数据生成，请核对后签发；未签发前不具正式效力。</p>
</body></html>`;
}

function renderPackingListHtml(input: {
  order: OrderLite;
  customerName: string;
  profile: OrgProfileLike;
  docNo: string;
  docDate: string;
  items: Array<Record<string, unknown>>;
  overrides: Record<string, unknown>;
}): string {
  const rows = input.items
    .map((item, index) => {
      const qty = Number(item.qty ?? item.quantity ?? 0);
      const cartons = Number(item.cartons ?? 1) || 1;
      const gross = Number(item.gross_weight ?? 0);
      const net = Number(item.net_weight ?? 0);
      const volume = Number(item.volume ?? 0);
      return `<tr>
        <td class="num">${index + 1}</td>
        <td>${esc(item.name ?? item.product ?? '')}</td>
        <td class="num">${qty}</td>
        <td class="num">${cartons}</td>
        <td class="num">${net ? net.toFixed(2) : '-'}</td>
        <td class="num">${gross ? gross.toFixed(2) : '-'}</td>
        <td class="num">${volume ? volume.toFixed(3) : '-'}</td>
      </tr>`;
    })
    .join('');
  const sum = (key: string): number =>
    Number(input.overrides[key] ?? input.items.reduce((acc, item) => acc + Number(item[key] ?? 0), 0));
  const cartons = sum('cartons') || input.items.reduce((acc, i) => acc + (Number(i.cartons ?? 1) || 1), 0);
  const gross = sum('gross_weight');
  const net = sum('net_weight');
  const volume = sum('volume');
  const marks = String(input.overrides.marks ?? input.order.order_no ?? '');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8" />
<title>Packing List ${esc(input.docNo)}</title><style>${PRINT_STYLE}</style></head>
<body>
  <div class="head">
    <div>
      <h1>PACKING LIST</h1>
      <div class="muted">${esc(input.profile.company_name_en || '（请在单证中心维护组织抬头）')}</div>
      <div class="muted">${esc(input.profile.address_en ?? '')}</div>
    </div>
    <div style="text-align:right">
      <div><b>P/L No.</b> ${esc(input.docNo)}</div>
      <div><b>Date</b> ${esc(input.docDate)}</div>
      <div><b>Order</b> ${esc(input.order.order_no ?? '')}</div>
    </div>
  </div>
  <div class="grid">
    <div class="box"><h2>Consignee</h2><div>${esc(input.customerName)}</div></div>
    <div class="box"><h2>Shipping Marks</h2><div>${esc(marks)}</div></div>
  </div>
  <table>
    <thead><tr><th class="num">#</th><th>Description</th><th class="num">Qty</th>
      <th class="num">Cartons</th><th class="num">N.W.(kg)</th><th class="num">G.W.(kg)</th>
      <th class="num">CBM</th></tr></thead>
    <tbody>${rows || '<tr><td colspan="7" class="muted">（订单没有明细行）</td></tr>'}</tbody>
    <tfoot><tr><td colspan="3">TOTAL</td>
      <td class="num">${cartons}</td>
      <td class="num">${net ? net.toFixed(2) : '-'}</td>
      <td class="num">${gross ? gross.toFixed(2) : '-'}</td>
      <td class="num">${volume ? volume.toFixed(3) : '-'}</td></tr></tfoot>
  </table>
  <p class="note">箱数/毛重/净重/体积可按实际装箱手改后重新生成；本单证由系统按订单数据生成，请核对后签发。</p>
</body></html>`;
}

documents.post('/orders/:orderId/generate', async (c) => {
  const user = c.get('user') as AuthUser;
  const order = await resolveOrder(c.req.param('orderId'));
  if (!order || !canViewOrder(user, order)) return c.json({ error: '订单不存在' }, 404);
  if (!canWriteOrder(user, order)) return c.json({ error: '无权限操作该订单' }, 403);
  const body = await c.req.json().catch(() => null);
  const kind = String(body?.kind ?? body?.type ?? '').trim();
  const docType = kind === 'invoice' || kind === 'commercial_invoice'
    ? 'commercial_invoice'
    : kind === 'packing_list'
      ? 'packing_list'
      : '';
  if (!docType) return c.json({ error: "kind 必须为 invoice 或 packing_list" }, 400);

  // 🔴 2026-11-25（docs/169）：客户资料改从 Odoo 取（本地 crm_customers 已删除）。
  //   渲染只用到买方名称（缺失时下面会 push warning，不阻断生成）；
  //   `region` 仍按 Odoo 客户对象带出，仅供抬头参考，缺了不影响单证。
  let customer:
    | { name: string | null; region: string | null; contact_name: string | null }
    | undefined;
  if (order.customer_id) {
    const { getCustomer } = await import('../services/crm-odoo.js');
    const cust = await getCustomer(order.customer_id);
    if (cust) {
      customer = {
        name: cust.name || null,
        region: cust.region || null,
        contact_name: cust.contact_name || null,
      };
    }
  }
  const orgId = currentOrgId(user);
  const profileRow = getDb()
    .prepare('SELECT * FROM org_doc_profiles WHERE org_id = ?')
    .get(orgId) as Record<string, unknown> | undefined;
  const profile: OrgProfileLike = {
    company_name_en: profileRow?.company_name_en ? String(profileRow.company_name_en) : null,
    address_en: profileRow?.address_en ? String(profileRow.address_en) : null,
    tel: profileRow?.tel ? String(profileRow.tel) : null,
    email: profileRow?.email ? String(profileRow.email) : null,
    signatory: profileRow?.signatory ? String(profileRow.signatory) : null,
    bank: (() => {
      try {
        const parsed = JSON.parse(String(profileRow?.bank_json ?? '{}')) as unknown;
        return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
      } catch {
        return {};
      }
    })(),
  };

  // 生成前校验：抬头/买方信息缺失要提示（不静默输出空格子）
  const warnings: string[] = [];
  if (!profile.company_name_en) warnings.push('组织抬头（英文公司名）未维护，请在单证中心补全');
  if (!customer?.name) warnings.push('订单缺客户信息，买方名称将为空');

  const items = parseItems(order.items);
  const docNo = nextDocNo(String(order.order_no ?? ''), docType);
  const docDate = now().slice(0, 10);
  const originCountry = String(body?.origin_country ?? 'China');
  const html =
    docType === 'commercial_invoice'
      ? renderInvoiceHtml({
          order,
          customerName: String(customer?.name ?? ''),
          profile,
          docNo,
          docDate,
          items,
          originCountry,
        })
      : renderPackingListHtml({
          order,
          customerName: String(customer?.name ?? ''),
          profile,
          docNo,
          docDate,
          items,
          overrides: (body?.overrides && typeof body.overrides === 'object'
            ? body.overrides
            : {}) as Record<string, unknown>,
        });

  const stored = storeGeneratedFile({
    kind: docType,
    fileName: `${docNo}.html`,
    html,
    createdBy: user.id,
  });

  const types = docTypeMap();
  const meta =
    docType === 'commercial_invoice'
      ? {
          amount: Number(order.total_amount ?? 0),
          currency: String(order.currency ?? 'USD'),
          incoterm: String(order.delivery_term ?? ''),
          origin_country: originCountry,
          buyer: String(customer?.name ?? ''),
          seller: String(profile.company_name_en ?? ''),
          generated: true,
        }
      : {
          cartons: Number(body?.overrides?.cartons ?? 0),
          marks: String(body?.overrides?.marks ?? order.order_no ?? ''),
          generated: true,
        };

  const id = crypto.randomUUID();
  getDb()
    .prepare(
      `INSERT INTO trade_order_documents
         (id, order_id, doc_type, name, file_ref, status, created_by, created_at,
          customer_id, doc_no, doc_date, issuer, issued_at, expires_at, review_status,
          reviewed_by, reviewed_at, reject_reason, meta_json, local_only, version,
          superseded_by, updated_at, deleted_at, legacy_doc_type)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      id,
      order.id,
      docType,
      `${types.get(docType)?.name ?? docType} ${docNo}`,
      stored.fileRef,
      'draft',
      user.id,
      now(),
      order.customer_id ?? null,
      docNo,
      docDate,
      'us',
      null,
      null,
      'draft',
      null,
      null,
      null,
      JSON.stringify(meta),
      0,
      1,
      null,
      now(),
      null,
      null,
    );

  writeDocumentEvent({
    documentId: id,
    orderId: order.id,
    action: 'create',
    fromStatus: null,
    toStatus: 'draft',
    note: `按订单生成${docType === 'commercial_invoice' ? '商业发票' : '装箱单'}（${docNo}）`,
    actorId: user.id,
  });

  return c.json(
    {
      document: shapeDoc(
        getDb().prepare('SELECT * FROM trade_order_documents WHERE id = ?').get(id) as Record<string, unknown>,
      ),
      file_id: stored.id,
      file_ref: stored.fileRef,
      size_bytes: stored.sizeBytes,
      print_url: `/api/business/documents/files/${stored.id}`,
      warnings,
    },
    201,
  );
});

/** 生成件下载（浏览器直接打印为 PDF） */
documents.get('/files/:fileId', async (c) => {
  const user = c.get('user') as AuthUser;
  const fileId = String(c.req.param('fileId'));
  const file = readGeneratedFile(fileId);
  if (!file) return c.json({ error: '文件不存在' }, 404);
  // 可见性：必须能看见引用该文件的单证
  const doc = getDb()
    .prepare('SELECT order_id FROM trade_order_documents WHERE file_ref = ? LIMIT 1')
    .get(`files/${fileId}`) as { order_id: string } | undefined;
  if (doc) {
    const order = await resolveOrder(doc.order_id);
    if (!order || !canViewOrder(user, order)) return c.json({ error: '文件不存在' }, 404);
  } else if (!hasGlobalDataAccess(user)) {
    return c.json({ error: '文件不存在' }, 404);
  }
  return c.body(file.content, 200, {
    'content-type': file.mime,
    'content-disposition': `inline; filename="${encodeURIComponent(path.basename(file.fileName))}"`,
  });
});

// ── 内部工具 ────────────────────────────────────────────────────────────────

/** 写订单时间线事件（失败不阻断单证主流程） */
function writeOrderEventSafe(orderId: string, actorId: string, summary: string): void {
  try {
    getDb()
      .prepare(
        `INSERT INTO trade_order_events
           (id, order_id, event_type, from_status, to_status, summary, operator_id, created_at)
         VALUES (?,?,?,?,?,?,?,?)`,
      )
      .run(crypto.randomUUID(), orderId, 'document', null, null, summary, actorId, now());
  } catch {
    /* 时间线写入失败不影响单证操作 */
  }
}

export default documents;
