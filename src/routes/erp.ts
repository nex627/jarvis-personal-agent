// 外贸 ERP 模块路由：往来单位（客户/供应商）/ 产品 / 销售订单 / 发票
// 内置数据、不对接外部系统；可见性模型与 src/routes/business-crm.ts 的 CRM 客户模块保持一致
// （owner_user_id 归属 + tags 含「公海」标记 = 全员可见可认领）。

import { Hono } from 'hono';
import { randomUUID } from 'node:crypto';

import type { Variables } from '../web-context.js';
import { authMiddleware } from '../middleware/auth.js';
import type { AuthUser } from '../types.js';
import { getDb } from '../db.js';
import { resolveUserOrg, isMultiseatEnabled } from '../orgs/org-context.js';
import {
  canTransition,
  ERP_INVOICE_MANUAL_STATUSES,
  ERP_INVOICE_STATUS_FLOW,
  ERP_ORDER_MANUAL_STATUSES,
  ERP_ORDER_STATUS_FLOW,
} from '../services/business/rules.js';

const erp = new Hono<{ Variables: Variables }>();
erp.use('*', authMiddleware);

const now = () => new Date().toISOString();

function parseJsonArray(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(String);
  if (typeof value === 'string' && value.trim()) {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed.map(String) : [];
    } catch {
      return value
        .split(/[,，]/)
        .map((s) => s.trim())
        .filter(Boolean);
    }
  }
  return [];
}

function genRefNo(prefix: string): string {
  const d = new Date();
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  return `${prefix}-${ymd}-${randomUUID().slice(0, 6).toUpperCase()}`;
}

// ---------------------------------------------------------------------------
// 公海/私海 —— 与 crm_customers 完全一致的可见性模型，抽成通用小工具跨 4 张表复用
// ---------------------------------------------------------------------------

const PUBLIC_POOL_TAG = '公海';
const POOL_PUBLIC_SQL = `'%${PUBLIC_POOL_TAG}%'`;

function isInPublicPool(row: Record<string, unknown>): boolean {
  return parseJsonArray(row.tags).includes(PUBLIC_POOL_TAG);
}

function rowWithPool(
  row: Record<string, unknown>,
): Record<string, unknown> & { pool: 'public' | 'private' } {
  const tags = parseJsonArray(row.tags).filter((t) => t !== PUBLIC_POOL_TAG);
  return { ...row, tags, pool: isInPublicPool(row) ? 'public' : 'private' };
}

/** SQL 片段：admin 无限制；org_owner/org_manager 见本 org 全员；member 仅见公海 + 自己私海。alias 用于多表 JOIN 时限定列（如 'o.'）。 */
function visibilityClause(
  user: AuthUser,
  alias = '',
): { sql: string; params: unknown[] } {
  if (user.role === 'admin') return { sql: '', params: [] };
  // 【T11】组织管理视角：org_owner/org_manager 可见本 org 全部成员数据
  // （对齐 Trade 域 tradeListScope 模型；企业邮箱一人一个，邮箱域维持个人隔离不变）
  if (!isMultiseatEnabled()) {
    return {
      sql: `AND (${alias}tags LIKE ${POOL_PUBLIC_SQL} OR ${alias}owner_user_id = ?)`,
      params: [user.id],
    };
  }
  const ctx = resolveUserOrg(user.id);
  if (ctx && (ctx.org_role === 'org_owner' || ctx.org_role === 'org_manager')) {
    return {
      sql: `AND (${alias}tags LIKE ${POOL_PUBLIC_SQL} OR ${alias}owner_user_id IN (SELECT id FROM users WHERE org_id = ?))`,
      params: [ctx.org_id],
    };
  }
  return {
    sql: `AND (${alias}tags LIKE ${POOL_PUBLIC_SQL} OR ${alias}owner_user_id = ?)`,
    params: [user.id],
  };
}

function canReadRow(user: AuthUser, row: Record<string, unknown>): boolean {
  if (user.role === 'admin') return true;
  if (row.owner_user_id === user.id) return true;
  if (isInPublicPool(row)) return true;
  // 【T11】org_owner/org_manager 行级判定：owner 与本人同 org 即可见
  if (isMultiseatEnabled()) {
    const ctx = resolveUserOrg(user.id);
    if (ctx && (ctx.org_role === 'org_owner' || ctx.org_role === 'org_manager')) {
      const ownerOrg = getDb()
        .prepare('SELECT org_id FROM users WHERE id = ?')
        .get(String(row.owner_user_id)) as { org_id: string | null } | undefined;
      if (ownerOrg && ownerOrg.org_id === ctx.org_id) return true;
    }
  }
  return false;
}

function canWriteRow(user: AuthUser, row: Record<string, unknown>): boolean {
  return user.role === 'admin' || row.owner_user_id === user.id;
}

/** 认领 / 释放 / 分配 三个池操作，跨 4 张表共用（表结构里都有 owner_user_id + tags）。*/
function setPool(
  db: ReturnType<typeof getDb>,
  table: string,
  id: string,
  toPublic: boolean,
  newOwnerId?: string,
): Record<string, unknown> | null {
  const row = db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id) as
    | Record<string, unknown>
    | undefined;
  if (!row) return null;
  const tags = parseJsonArray(row.tags).filter((t) => t !== PUBLIC_POOL_TAG);
  if (toPublic) tags.push(PUBLIC_POOL_TAG);
  db.prepare(
    `UPDATE ${table} SET tags = ?, owner_user_id = ?, updated_at = ? WHERE id = ?`,
  ).run(
    JSON.stringify(tags),
    newOwnerId || String(row.owner_user_id),
    now(),
    id,
  );
  return db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id) as Record<
    string,
    unknown
  >;
}

function registerPoolRoutes(table: string, basePath: string, label: string) {
  erp.post(`${basePath}/:id/claim`, (c) => {
    const user = c.get('user') as AuthUser;
    const db = getDb();
    const row = db
      .prepare(`SELECT * FROM ${table} WHERE id = ?`)
      .get(c.req.param('id')) as Record<string, unknown> | undefined;
    if (!row || !isInPublicPool(row))
      return c.json({ error: `公海${label}不存在或已被认领` }, 404);
    const updated = setPool(db, table, c.req.param('id'), false, user.id);
    return c.json({ item: rowWithPool(updated!) });
  });

  erp.post(`${basePath}/:id/release`, (c) => {
    const user = c.get('user') as AuthUser;
    const db = getDb();
    const row = db
      .prepare(`SELECT * FROM ${table} WHERE id = ?`)
      .get(c.req.param('id')) as Record<string, unknown> | undefined;
    if (!row || isInPublicPool(row))
      return c.json({ error: `${label}已在公海` }, 400);
    if (!canWriteRow(user, row))
      return c.json({ error: `无权操作他人私海${label}` }, 403);
    const updated = setPool(db, table, c.req.param('id'), true);
    return c.json({ item: rowWithPool(updated!) });
  });

  erp.post(`${basePath}/:id/assign`, async (c) => {
    const user = c.get('user') as AuthUser;
    if (user.role !== 'admin')
      return c.json({ error: `仅管理员可分配${label}` }, 403);
    const body = await c.req.json();
    const targetUserId = String(body?.user_id || '');
    if (!targetUserId) return c.json({ error: '缺少目标用户 user_id' }, 400);
    const db = getDb();
    const target = db
      .prepare('SELECT id FROM users WHERE id = ?')
      .get(targetUserId);
    if (!target) return c.json({ error: '目标用户不存在' }, 404);
    const updated = setPool(db, table, c.req.param('id'), false, targetUserId);
    if (!updated) return c.json({ error: `${label}不存在` }, 404);
    return c.json({ item: rowWithPool(updated) });
  });
}

// ---------------------------------------------------------------------------
// 往来单位（客户 / 供应商）
// ---------------------------------------------------------------------------

const PARTNER_FIELDS = [
  'name',
  'partner_type',
  'contact_name',
  'contact_phone',
  'contact_email',
  'address',
  'country',
  'tax_no',
  'currency',
  'payment_terms',
  'bank_info',
  'notes',
  'tags',
  'is_demo',
] as const;

erp.get('/partners', (c) => {
  const user = c.get('user') as AuthUser;
  const q = (c.req.query('q') || '').trim();
  const partnerType = c.req.query('partner_type') || '';
  const pool = c.req.query('pool') || '';
  const db = getDb();
  const vis = visibilityClause(user);
  const rows = db
    .prepare(
      `SELECT * FROM erp_partners WHERE 1=1 ${vis.sql}
      ${partnerType ? 'AND partner_type = ?' : ''}
      ${pool ? `AND tags ${pool === 'public' ? 'LIKE' : 'NOT LIKE'} ${POOL_PUBLIC_SQL}` : ''}
      ${q ? 'AND (name LIKE ? OR contact_name LIKE ? OR tax_no LIKE ?)' : ''}
     ORDER BY updated_at DESC`,
    )
    .all(
      ...vis.params,
      ...(partnerType ? [partnerType] : []),
      ...(q ? [`%${q}%`, `%${q}%`, `%${q}%`] : []),
    ) as Record<string, unknown>[];
  return c.json({ partners: rows.map(rowWithPool) });
});

erp.post('/partners', async (c) => {
  const user = c.get('user') as AuthUser;
  const body = await c.req.json();
  if (!body?.name) return c.json({ error: '往来单位名称必填' }, 400);
  const id = randomUUID();
  const db = getDb();
  db.prepare(
    `INSERT INTO erp_partners (
      id, owner_user_id, name, partner_type, contact_name, contact_phone,
      contact_email, address, country, tax_no, currency, payment_terms,
      bank_info, notes, tags, is_demo, created_at, updated_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    id,
    user.id,
    String(body.name),
    body.partner_type || '客户',
    body.contact_name || '',
    body.contact_phone || '',
    body.contact_email || '',
    body.address || '',
    body.country || '',
    body.tax_no || '',
    body.currency || 'USD',
    body.payment_terms || '',
    body.bank_info || '',
    body.notes || '',
    JSON.stringify(parseJsonArray(body.tags)),
    body.is_demo ? 1 : 0,
    now(),
    now(),
  );
  const row = db
    .prepare('SELECT * FROM erp_partners WHERE id = ?')
    .get(id) as Record<string, unknown>;
  return c.json({ partner: rowWithPool(row) }, 201);
});

erp.get('/partners/:id', (c) => {
  const user = c.get('user') as AuthUser;
  const row = getDb()
    .prepare('SELECT * FROM erp_partners WHERE id = ?')
    .get(c.req.param('id')) as Record<string, unknown> | undefined;
  if (!row || !canReadRow(user, row))
    return c.json({ error: '往来单位不存在' }, 404);
  return c.json({ partner: rowWithPool(row) });
});

erp.put('/partners/:id', async (c) => {
  const user = c.get('user') as AuthUser;
  const body = await c.req.json();
  const db = getDb();
  const existing = db
    .prepare('SELECT * FROM erp_partners WHERE id = ?')
    .get(c.req.param('id')) as Record<string, unknown> | undefined;
  if (!existing) return c.json({ error: '往来单位不存在' }, 404);
  if (!canWriteRow(user, existing))
    return c.json({ error: '无权编辑（仅本人或管理员可操作）' }, 403);
  const merged: Record<string, unknown> = { ...existing };
  for (const field of PARTNER_FIELDS) {
    if (body[field] !== undefined) merged[field] = body[field];
  }
  db.prepare(
    `UPDATE erp_partners SET name=?, partner_type=?, contact_name=?, contact_phone=?,
      contact_email=?, address=?, country=?, tax_no=?, currency=?, payment_terms=?,
      bank_info=?, notes=?, tags=?, is_demo=?, updated_at=?
     WHERE id=?`,
  ).run(
    String(merged.name),
    String(merged.partner_type ?? '客户'),
    String(merged.contact_name ?? ''),
    String(merged.contact_phone ?? ''),
    String(merged.contact_email ?? ''),
    String(merged.address ?? ''),
    String(merged.country ?? ''),
    String(merged.tax_no ?? ''),
    String(merged.currency ?? 'USD'),
    String(merged.payment_terms ?? ''),
    String(merged.bank_info ?? ''),
    String(merged.notes ?? ''),
    JSON.stringify(parseJsonArray(merged.tags)),
    merged.is_demo ? 1 : 0,
    now(),
    c.req.param('id'),
  );
  const row = db
    .prepare('SELECT * FROM erp_partners WHERE id = ?')
    .get(c.req.param('id')) as Record<string, unknown>;
  return c.json({ partner: rowWithPool(row) });
});

erp.delete('/partners/:id', (c) => {
  const user = c.get('user') as AuthUser;
  const db = getDb();
  const existing = db
    .prepare('SELECT * FROM erp_partners WHERE id = ?')
    .get(c.req.param('id')) as Record<string, unknown> | undefined;
  if (!existing) return c.json({ error: '往来单位不存在' }, 404);
  if (!canWriteRow(user, existing))
    return c.json({ error: '无权删除（仅本人或管理员可操作）' }, 403);
  const inUse = db
    .prepare(
      'SELECT COUNT(*) AS n FROM erp_orders WHERE partner_id = ? UNION ALL SELECT COUNT(*) FROM erp_invoices WHERE partner_id = ?',
    )
    .all(c.req.param('id'), c.req.param('id')) as { n: number }[];
  if (inUse.some((r) => r.n > 0)) {
    return c.json(
      { error: '该往来单位存在关联订单或发票，请先处理后再删除' },
      400,
    );
  }
  db.prepare('DELETE FROM erp_partners WHERE id = ?').run(c.req.param('id'));
  return c.json({ ok: true });
});

registerPoolRoutes('erp_partners', '/partners', '往来单位');

// ---------------------------------------------------------------------------
// 产品
// ---------------------------------------------------------------------------

const PRODUCT_FIELDS = [
  'sku',
  'name',
  'category',
  'unit',
  'hs_code',
  'spec',
  'std',
  'material',
  'pressure_class',
  'size_spec',
  'wall_sched',
  'facing',
  'net_weight_kg',
  'gross_weight_kg',
  'pack_volume_m3',
  'packing',
  'unit_price',
  'currency',
  'notes',
  'tags',
  'is_demo',
] as const;

// 结构化规格列：空串/undefined 统一存 NULL，避免脏数据干扰后续规格匹配与重量汇总。
function textOrNull(v: unknown): string | null {
  const s = (v == null ? '' : String(v)).trim();
  return s === '' ? null : s;
}
function numOrNull(v: unknown): number | null {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

erp.get('/products', (c) => {
  const user = c.get('user') as AuthUser;
  const q = (c.req.query('q') || '').trim();
  const category = c.req.query('category') || '';
  const pool = c.req.query('pool') || '';
  const db = getDb();
  const vis = visibilityClause(user);
  const rows = db
    .prepare(
      `SELECT * FROM erp_products WHERE 1=1 ${vis.sql}
      ${category ? 'AND category = ?' : ''}
      ${pool ? `AND tags ${pool === 'public' ? 'LIKE' : 'NOT LIKE'} ${POOL_PUBLIC_SQL}` : ''}
      ${q ? 'AND (name LIKE ? OR sku LIKE ? OR hs_code LIKE ?)' : ''}
     ORDER BY updated_at DESC`,
    )
    .all(
      ...vis.params,
      ...(category ? [category] : []),
      ...(q ? [`%${q}%`, `%${q}%`, `%${q}%`] : []),
    ) as Record<string, unknown>[];
  return c.json({ products: rows.map(rowWithPool) });
});

erp.post('/products', async (c) => {
  const user = c.get('user') as AuthUser;
  const body = await c.req.json();
  if (!body?.name) return c.json({ error: '产品名称必填' }, 400);
  if (!body?.sku) return c.json({ error: '产品编码(SKU)必填' }, 400);
  const id = randomUUID();
  const db = getDb();
  db.prepare(
    `INSERT INTO erp_products (
      id, owner_user_id, sku, name, category, unit, hs_code, spec,
      std, material, pressure_class, size_spec, wall_sched, facing,
      net_weight_kg, gross_weight_kg, pack_volume_m3, packing,
      unit_price, currency, notes, tags, is_demo, created_at, updated_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    id,
    user.id,
    String(body.sku),
    String(body.name),
    body.category || '',
    body.unit || '件',
    body.hs_code || '',
    body.spec || '',
    textOrNull(body.std),
    textOrNull(body.material),
    textOrNull(body.pressure_class),
    textOrNull(body.size_spec),
    textOrNull(body.wall_sched),
    textOrNull(body.facing),
    numOrNull(body.net_weight_kg),
    numOrNull(body.gross_weight_kg),
    numOrNull(body.pack_volume_m3),
    textOrNull(body.packing),
    Number(body.unit_price ?? 0),
    body.currency || 'USD',
    body.notes || '',
    JSON.stringify(parseJsonArray(body.tags)),
    body.is_demo ? 1 : 0,
    now(),
    now(),
  );
  const row = db
    .prepare('SELECT * FROM erp_products WHERE id = ?')
    .get(id) as Record<string, unknown>;
  return c.json({ product: rowWithPool(row) }, 201);
});

erp.get('/products/:id', (c) => {
  const user = c.get('user') as AuthUser;
  const row = getDb()
    .prepare('SELECT * FROM erp_products WHERE id = ?')
    .get(c.req.param('id')) as Record<string, unknown> | undefined;
  if (!row || !canReadRow(user, row))
    return c.json({ error: '产品不存在' }, 404);
  return c.json({ product: rowWithPool(row) });
});

erp.put('/products/:id', async (c) => {
  const user = c.get('user') as AuthUser;
  const body = await c.req.json();
  const db = getDb();
  const existing = db
    .prepare('SELECT * FROM erp_products WHERE id = ?')
    .get(c.req.param('id')) as Record<string, unknown> | undefined;
  if (!existing) return c.json({ error: '产品不存在' }, 404);
  if (!canWriteRow(user, existing))
    return c.json({ error: '无权编辑（仅本人或管理员可操作）' }, 403);
  const merged: Record<string, unknown> = { ...existing };
  for (const field of PRODUCT_FIELDS) {
    if (body[field] !== undefined) merged[field] = body[field];
  }
  db.prepare(
    `UPDATE erp_products SET sku=?, name=?, category=?, unit=?, hs_code=?, spec=?,
      std=?, material=?, pressure_class=?, size_spec=?, wall_sched=?, facing=?,
      net_weight_kg=?, gross_weight_kg=?, pack_volume_m3=?, packing=?,
      unit_price=?, currency=?, notes=?, tags=?, is_demo=?, updated_at=?
     WHERE id=?`,
  ).run(
    String(merged.sku),
    String(merged.name),
    String(merged.category ?? ''),
    String(merged.unit ?? '件'),
    String(merged.hs_code ?? ''),
    String(merged.spec ?? ''),
    textOrNull(merged.std),
    textOrNull(merged.material),
    textOrNull(merged.pressure_class),
    textOrNull(merged.size_spec),
    textOrNull(merged.wall_sched),
    textOrNull(merged.facing),
    numOrNull(merged.net_weight_kg),
    numOrNull(merged.gross_weight_kg),
    numOrNull(merged.pack_volume_m3),
    textOrNull(merged.packing),
    Number(merged.unit_price ?? 0),
    String(merged.currency ?? 'USD'),
    String(merged.notes ?? ''),
    JSON.stringify(parseJsonArray(merged.tags)),
    merged.is_demo ? 1 : 0,
    now(),
    c.req.param('id'),
  );
  const row = db
    .prepare('SELECT * FROM erp_products WHERE id = ?')
    .get(c.req.param('id')) as Record<string, unknown>;
  return c.json({ product: rowWithPool(row) });
});

erp.delete('/products/:id', (c) => {
  const user = c.get('user') as AuthUser;
  const db = getDb();
  const existing = db
    .prepare('SELECT * FROM erp_products WHERE id = ?')
    .get(c.req.param('id')) as Record<string, unknown> | undefined;
  if (!existing) return c.json({ error: '产品不存在' }, 404);
  if (!canWriteRow(user, existing))
    return c.json({ error: '无权删除（仅本人或管理员可操作）' }, 403);
  db.prepare('DELETE FROM erp_products WHERE id = ?').run(c.req.param('id'));
  return c.json({ ok: true });
});

registerPoolRoutes('erp_products', '/products', '产品');

// ---------------------------------------------------------------------------
// 产品批量导入（报价自动化的数据入口）
// 语义：同一 owner 下 SKU 相同即覆盖更新（以文件为准），否则新增；幂等可重跑。
// 前端按模板表头解析 CSV 并把行规范为英文键名后整批提交。
// ---------------------------------------------------------------------------

const PRODUCT_IMPORT_HEADERS =
  'SKU,名称,分类,计量单位,尺寸标准,压力等级,口径,壁厚系列,材质,密封面,单件净重kg,单件毛重kg,包装体积m3,包装方式,HS编码,规格描述,单价,币种,备注';

erp.get('/products/import-template', (c) => {
  const csv = [
    PRODUCT_IMPORT_HEADERS,
    'FL-WN-0080-A,对焊法兰 WN DN80,对焊法兰,件,ASME B16.5,Class 150,DN80,,A105,RF,3.9,4.4,0.006,免熏蒸木箱,73071100,WN RF DN80 CL150 A105,12.50,USD,示例行，导入前可删除',
    'FL-EL-0080-90,90E长半径弯头 DN80,对焊管件,件,ASME B16.9,Sch80,DN80,,A234 WPB,,2.1,2.6,0.004,免熏蒸纸箱,73079300,90E LR DN80 Sch80 WPB,9.80,USD,示例行，导入前可删除',
    '',
  ].join('\r\n');
  // BOM 让 Excel 直接双击打开不乱码
  return c.body('﻿' + csv, 200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition':
      'attachment; filename="erp-products-import-template.csv"',
  });
});

const IMPORT_LIMIT = 2000;

erp.post('/products/import', async (c) => {
  const user = c.get('user') as AuthUser;
  const body = await c.req.json();
  const rows = Array.isArray(body?.rows) ? (body.rows as unknown[]) : [];
  if (rows.length === 0) return c.json({ error: '没有可导入的数据行' }, 400);
  if (rows.length > IMPORT_LIMIT)
    return c.json({ error: `单次最多导入 ${IMPORT_LIMIT} 行` }, 400);
  const db = getDb();
  const inserted: string[] = [];
  const updated: string[] = [];
  const skipped: { sku: string; reason: string }[] = [];
  const findBySku = db.prepare(
    'SELECT * FROM erp_products WHERE owner_user_id = ? AND sku = ?',
  );
  const insertStmt = db.prepare(
    `INSERT INTO erp_products (
      id, owner_user_id, sku, name, category, unit, hs_code, spec,
      std, material, pressure_class, size_spec, wall_sched, facing,
      net_weight_kg, gross_weight_kg, pack_volume_m3, packing,
      unit_price, currency, notes, tags, is_demo, created_at, updated_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  );
  const updateStmt = db.prepare(
    `UPDATE erp_products SET name=?, category=?, unit=?, hs_code=?, spec=?,
      std=?, material=?, pressure_class=?, size_spec=?, wall_sched=?, facing=?,
      net_weight_kg=?, gross_weight_kg=?, pack_volume_m3=?, packing=?,
      unit_price=?, currency=?, notes=?, updated_at=?
     WHERE id=?`,
  );
  const ts = now();
  db.transaction(() => {
    rows.forEach((raw, idx) => {
      const row = (raw ?? {}) as Record<string, unknown>;
      const sku = String(row.sku ?? '').trim();
      const name = String(row.name ?? '').trim();
      if (!sku || !name) {
        skipped.push({
          sku: sku || `第 ${idx + 1} 行`,
          reason: 'SKU 与名称必填',
        });
        return;
      }
      const common = [
        row.category || '',
        row.unit || '件',
        row.hs_code || '',
        row.spec || '',
        textOrNull(row.std),
        textOrNull(row.material),
        textOrNull(row.pressure_class),
        textOrNull(row.size_spec),
        textOrNull(row.wall_sched),
        textOrNull(row.facing),
        numOrNull(row.net_weight_kg),
        numOrNull(row.gross_weight_kg),
        numOrNull(row.pack_volume_m3),
        textOrNull(row.packing),
        Number(row.unit_price ?? 0),
        row.currency || 'USD',
        row.notes || '',
      ];
      const existing = findBySku.get(user.id, sku) as
        | Record<string, unknown>
        | undefined;
      if (existing) {
        if (!canWriteRow(user, existing)) {
          skipped.push({ sku, reason: '无权编辑（非本人产品）' });
          return;
        }
        updateStmt.run(String(name), ...common, ts, existing.id);
        updated.push(sku);
      } else {
        insertStmt.run(
          randomUUID(),
          user.id,
          sku,
          String(name),
          ...common,
          JSON.stringify(parseJsonArray(row.tags)),
          0,
          ts,
          ts,
        );
        inserted.push(sku);
      }
    });
  })();
  return c.json({
    inserted: inserted.length,
    updated: updated.length,
    skipped,
  });
});

// ---------------------------------------------------------------------------
// 供应商价格台账（报价按件，销售价锚定供应商报价）
// 价格梳理 = 追加带生效区间的新报价记录，不改历史，保证每个报价可追溯到当时进价。
// ---------------------------------------------------------------------------

erp.get('/supplier-prices', (c) => {
  const user = c.get('user') as AuthUser;
  const productId = c.req.query('product_id') || '';
  const db = getDb();
  const vis = visibilityClause(user, 's.');
  const rows = db
    .prepare(
      `SELECT s.*, p.name AS partner_name,
              pr.name AS product_name, pr.sku AS product_sku
       FROM erp_supplier_prices s
       LEFT JOIN erp_partners p ON p.id = s.partner_id
       LEFT JOIN erp_products pr ON pr.id = s.product_id
       WHERE 1=1 ${vis.sql}
       ${productId ? 'AND s.product_id = ?' : ''}
       ORDER BY s.updated_at DESC`,
    )
    .all(...vis.params, ...(productId ? [productId] : [])) as Record<
    string,
    unknown
  >[];
  return c.json({ prices: rows });
});

erp.post('/supplier-prices', async (c) => {
  const user = c.get('user') as AuthUser;
  const body = await c.req.json();
  const price = Number(body?.unit_price);
  if (!Number.isFinite(price))
    return c.json({ error: '单价必填（数字）' }, 400);
  const id = randomUUID();
  const db = getDb();
  db.prepare(
    `INSERT INTO erp_supplier_prices (
      id, owner_user_id, partner_id, product_id, sku, spec_text, currency,
      unit_price, valid_from, valid_until, source, notes, tags, is_demo,
      created_at, updated_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    id,
    user.id,
    textOrNull(body.partner_id),
    textOrNull(body.product_id),
    textOrNull(body.sku),
    textOrNull(body.spec_text),
    body.currency || 'CNY',
    price,
    textOrNull(body.valid_from),
    textOrNull(body.valid_until),
    textOrNull(body.source),
    textOrNull(body.notes),
    JSON.stringify(parseJsonArray(body.tags)),
    body.is_demo ? 1 : 0,
    now(),
    now(),
  );
  const row = db
    .prepare('SELECT * FROM erp_supplier_prices WHERE id = ?')
    .get(id) as Record<string, unknown>;
  return c.json({ price: row }, 201);
});

const SUPPLIER_PRICE_FIELDS = [
  'partner_id',
  'product_id',
  'sku',
  'spec_text',
  'currency',
  'unit_price',
  'valid_from',
  'valid_until',
  'source',
  'notes',
  'tags',
  'is_demo',
] as const;

/** 编辑价格记录：主要用于价格梳理时给旧价「封口」（设置 valid_until）。 */
erp.put('/supplier-prices/:id', async (c) => {
  const user = c.get('user') as AuthUser;
  const body = await c.req.json();
  const db = getDb();
  const existing = db
    .prepare('SELECT * FROM erp_supplier_prices WHERE id = ?')
    .get(c.req.param('id')) as Record<string, unknown> | undefined;
  if (!existing) return c.json({ error: '价格记录不存在' }, 404);
  if (!canWriteRow(user, existing))
    return c.json({ error: '无权编辑（仅本人或管理员可操作）' }, 403);
  const merged: Record<string, unknown> = { ...existing };
  for (const field of SUPPLIER_PRICE_FIELDS) {
    if (body[field] !== undefined) merged[field] = body[field];
  }
  db.prepare(
    `UPDATE erp_supplier_prices SET partner_id=?, product_id=?, sku=?, spec_text=?,
      currency=?, unit_price=?, valid_from=?, valid_until=?, source=?, notes=?,
      tags=?, is_demo=?, updated_at=?
     WHERE id=?`,
  ).run(
    textOrNull(merged.partner_id),
    textOrNull(merged.product_id),
    textOrNull(merged.sku),
    textOrNull(merged.spec_text),
    String(merged.currency || 'CNY'),
    Number(merged.unit_price ?? 0),
    textOrNull(merged.valid_from),
    textOrNull(merged.valid_until),
    textOrNull(merged.source),
    textOrNull(merged.notes),
    JSON.stringify(parseJsonArray(merged.tags)),
    merged.is_demo ? 1 : 0,
    now(),
    c.req.param('id'),
  );
  const row = db
    .prepare('SELECT * FROM erp_supplier_prices WHERE id = ?')
    .get(c.req.param('id')) as Record<string, unknown>;
  return c.json({ price: row });
});

erp.delete('/supplier-prices/:id', (c) => {
  const user = c.get('user') as AuthUser;
  const db = getDb();
  const existing = db
    .prepare('SELECT * FROM erp_supplier_prices WHERE id = ?')
    .get(c.req.param('id')) as Record<string, unknown> | undefined;
  if (!existing) return c.json({ error: '价格记录不存在' }, 404);
  if (!canWriteRow(user, existing))
    return c.json({ error: '无权删除（仅本人或管理员可操作）' }, 403);
  db.prepare('DELETE FROM erp_supplier_prices WHERE id = ?').run(
    c.req.param('id'),
  );
  return c.json({ ok: true });
});

// ---------------------------------------------------------------------------
// 规格解析器 —— 「ASME B16.5 WN RF Class150 2" A105」→ 结构化行业字段
// 只做识别，不做猜测：识别不到的字段返回空串，由人工确认后入库。
// ---------------------------------------------------------------------------

type SpecPatternValue = string | ((m: RegExpMatchArray) => string);
const SPEC_STD_PATTERNS: [RegExp, SpecPatternValue][] = [
  [/ASME\s?B16\.5|ANSI\s?B16\.5/i, 'ASME B16.5'],
  [/ASME\s?B16\.9|ANSI\s?B16\.9/i, 'ASME B16.9'],
  [/ASME\s?B16\.47|ANSI\s?B16\.47/i, 'ASME B16.47'],
  [/ASME\s?B16\.11|ANSI\s?B16\.11/i, 'ASME B16.11'],
  [/MSS\s?SP-?44/i, 'MSS SP-44'],
  [/EN\s?1092-?1?/i, 'EN 1092-1'],
  [/EN\s?10253-?[12]?/i, 'EN 10253'],
  [/GB\/?T\s?9119/i, 'GB/T 9119'],
  [/GB\/?T\s?9124/i, 'GB/T 9124'],
  [/GB\/?T\s?12459/i, 'GB/T 12459'],
  [/JIS\s?B2220/i, 'JIS B2220'],
];

const SPEC_MATERIAL_PATTERNS: [RegExp, SpecPatternValue][] = [
  [
    /A182\s?F(304L?|316L?|321|347|51|55|60)\b/i,
    (m) => `A182 F${m[1].toUpperCase()}`,
  ],
  [/A350\s?LF2?\b/i, 'A350 LF2'],
  [/A694\s?F(42|46|48|52|56|60|65|70)\b/i, (m) => `A694 F${m[1]}`],
  [/A234\s?WP(B|C|304L?|316L?)\b/i, (m) => `A234 WP${m[1].toUpperCase()}`],
  [/A403\s?WP(304L?|316L?|321|347)\b/i, (m) => `A403 WP${m[1].toUpperCase()}`],
  [/A105\b/i, 'A105'],
  [/\bWCB\b/i, 'WCB'],
  [/\bLCB\b/i, 'LCB'],
  [/P250GH\b/i, 'P250GH'],
  [/S235JR?\b/i, 'S235JR'],
  [/S355JR?\b/i, 'S355JR'],
  [/C22\.8\b/i, 'C22.8'],
  [/16Mn\b/i, '16Mn'],
  [/Q345B\b/i, 'Q345B'],
  [/\b20#\b/, '20#'],
  [
    /\b(304L?|316L?|321|347)\b(?!\s?(L|H)?\s?不锈钢)/i,
    (m) => m[1].toUpperCase(),
  ],
  [/SS(304L?|316L?)\b/i, (m) => m[1].toUpperCase()],
];

const SPEC_TYPE_PATTERNS: [RegExp, SpecPatternValue][] = [
  [/\bWN\b/i, '对焊 WN'],
  [/\bSO\b/i, '板式平焊 SO'],
  [/\bSW\b/i, '承插焊 SW'],
  [/\bTH\b/i, '螺纹 TH'],
  [/\bBL\b/i, '盲板 BL'],
  [/\bLJ\b/i, '松套 LJ'],
  [/\b90E?\b|\bLR\b/i, '弯头 90E'],
  [/\b45E\b/i, '弯头 45E'],
  [/\bTEE\b|\bEQ\b/i, '三通 TEE'],
  [/\bRED\b|\bCONC\b|\bECC\b/i, '异径管 RED'],
  [/\bCAP\b/i, '管帽 CAP'],
];

export function parseSpecText(raw: unknown): Record<string, string> {
  const text = String(raw ?? '')
    .replace(/[，,；;]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const out: Record<string, string> = {
    std: '',
    pressure_class: '',
    size_spec: '',
    wall_sched: '',
    material: '',
    facing: '',
    product_type: '',
  };
  if (!text) return out;
  for (const [re, value] of SPEC_STD_PATTERNS) {
    const m = text.match(re);
    if (m) {
      out.std = typeof value === 'string' ? value : value(m);
      break;
    }
  }
  const cls =
    text.match(/\bClass\s?(\d{1,4})\b/i) ||
    text.match(/\b(\d{2,4})\s?(?:#|LBS|LB)\b/i);
  if (cls) out.pressure_class = `Class ${cls[1]}`;
  else {
    const pn = text.match(/\bPN\s?(\d{1,3})\b/i);
    if (pn) out.pressure_class = `PN${pn[1]}`;
    else {
      const k = text.match(/\b(\d{1,2})\s?K\b/i);
      if (k) out.pressure_class = `${k[1]}K`;
    }
  }
  const dn = text.match(/\bDN\s?(\d{2,3})\b/i);
  const nps = text.match(/\bNPS\s?(\d{1,2}(?:\.\d)?)\b/i);
  const inch = text.match(/\b(\d{1,2}(?:\.\d{1,2})?)\s?(?:"|″|''|INCH\b)/i);
  if (dn) out.size_spec = `DN${dn[1]}`;
  else if (nps) out.size_spec = `${nps[1]}"`;
  else if (inch) out.size_spec = `${inch[1]}"`;
  const sch = text.match(/\bSch\s?(\d{1,3}|STD|XS|XXS)\b/i);
  if (sch) {
    const v = sch[1].toUpperCase();
    out.wall_sched = /^\d+$/.test(v) ? `Sch${Number(v)}` : v;
  }
  for (const [re, value] of SPEC_MATERIAL_PATTERNS) {
    const m = text.match(re);
    if (m) {
      out.material = typeof value === 'string' ? value : value(m);
      break;
    }
  }
  const facing = text.match(/\b(RF|FF|RTJ|RJ|MFM|TG)\b/i);
  if (facing)
    out.facing =
      facing[1].toUpperCase() === 'RJ' ? 'RTJ' : facing[1].toUpperCase();
  for (const [re, value] of SPEC_TYPE_PATTERNS) {
    if (re.test(text)) {
      out.product_type = value as string;
      break;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// 供应商价格台账取价 —— 报价引擎的成本来源
// 同一产品多条有效报价时取最低进价（同价取生效日新），保证口径确定可复算。
// ---------------------------------------------------------------------------

function effectiveSupplierPrice(
  db: ReturnType<typeof getDb>,
  user: AuthUser,
  productId: string,
  onDate: string,
): Record<string, unknown> | null {
  const vis = visibilityClause(user, 's.');
  return (
    (db
      .prepare(
        `SELECT s.* FROM erp_supplier_prices s
       WHERE s.product_id = ?
        AND (s.valid_from IS NULL OR s.valid_from = '' OR s.valid_from <= ?)
        AND (s.valid_until IS NULL OR s.valid_until = '' OR s.valid_until >= ?)
        ${vis.sql}
       ORDER BY s.unit_price ASC, COALESCE(s.valid_from, '') DESC, s.updated_at DESC
       LIMIT 1`,
      )
      .get(productId, onDate, onDate, ...vis.params) as
      | Record<string, unknown>
      | undefined) || null
  );
}

/** 进价折算到报价币种：rate 固定语义 = 1 报价币种 = rate 人民币。 */
function costToQuoteCurrency(
  cost: number,
  costCurrency: string,
  quoteCurrency: string,
  rate: number,
): number {
  const c = Number(cost || 0);
  if (!Number.isFinite(c) || c <= 0) return 0;
  if (costCurrency === quoteCurrency) return c;
  if (costCurrency === 'CNY' && rate > 0) return c / rate;
  return c; // 其他币种组合不做自动折算，保持进价原样并提示人工确认
}

function round2(n: number): number {
  return Math.round(Number(n || 0) * 100) / 100;
}

// ---------------------------------------------------------------------------
// 报价单（含明细行）—— 报价按件；重量/体积仅用于运费与装箱
// ---------------------------------------------------------------------------

const QUOTE_STATUSES = ['草稿', '已发送', '已成交', '已失效', '已转订单'];

interface QuoteLineInput {
  product_id?: string | null;
  product_name?: string;
  qty?: number;
  unit?: string;
  unit_price?: number; // 给了即视为手工价；不给则按台账进价 × (1+加价率) 折算
}

/**
 * 覆盖式重写报价明细：按产品主数据快照规格/重量/体积；apply_ledger=true 时
 * 从供应商价格台账取现行最低进价并按加价率折算售价。
 */
function replaceQuotationLines(
  db: ReturnType<typeof getDb>,
  user: AuthUser,
  quotation: Record<string, unknown>,
  lines: unknown,
  opts: { applyLedger?: boolean; onDate?: string } = {},
): { missing: string[] } {
  const quotationId = String(quotation.id);
  db.prepare('DELETE FROM erp_quotation_lines WHERE quotation_id = ?').run(
    quotationId,
  );
  const arr = Array.isArray(lines) ? (lines as QuoteLineInput[]) : [];
  const applyLedger = opts.applyLedger !== false;
  const onDate = opts.onDate || now().slice(0, 10);
  const currency = String(quotation.currency || 'USD');
  const rate = Number(quotation.exchange_rate ?? 7.2) || 7.2;
  const markup = Number(quotation.markup_percent ?? 18) || 0;
  const stmt = db.prepare(
    `INSERT INTO erp_quotation_lines (
      id, quotation_id, product_id, product_name, spec_text, std, material,
      unit, qty, unit_cost, cost_currency, unit_price,
      line_gross_weight_kg, line_pack_volume_m3, sort_order, created_at, updated_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  );
  const missing: string[] = [];
  arr.forEach((line, idx) => {
    const qty = Number(line?.qty ?? 0);
    let name = String(line?.product_name || '').trim();
    let unit = String(line?.unit || '件');
    let unitCost = 0;
    let costCurrency = 'CNY';
    let unitPrice = Number(line?.unit_price ?? NaN);
    let grossKg: number | null = null;
    let volumeM3: number | null = null;
    let specText = '';
    let std = '';
    let material = '';
    const productId = line?.product_id ? String(line.product_id) : null;
    let product: Record<string, unknown> | undefined;
    if (productId) {
      product = db
        .prepare('SELECT * FROM erp_products WHERE id = ?')
        .get(productId) as Record<string, unknown> | undefined;
    }
    if (product) {
      name = name || String(product.name);
      unit = line?.unit ? String(line.unit) : String(product.unit || '件');
      std = String(product.std ?? '');
      material = String(product.material ?? '');
      specText = [
        product.std,
        product.pressure_class,
        product.size_spec,
        product.wall_sched,
        product.material,
        product.facing,
      ]
        .filter((v) => v != null && v !== '')
        .join(' ');
      grossKg = (product.gross_weight_kg ?? product.net_weight_kg) as
        | number
        | null;
      volumeM3 = product.pack_volume_m3 as number | null;
      if (applyLedger || !Number.isFinite(unitPrice)) {
        const price = effectiveSupplierPrice(db, user, productId!, onDate);
        if (price) {
          unitCost = Number(price.unit_price ?? 0);
          costCurrency = String(price.currency || 'CNY');
          unitPrice = round2(
            costToQuoteCurrency(unitCost, costCurrency, currency, rate) *
              (1 + markup / 100),
          );
        } else {
          missing.push(name || productId!);
          if (!Number.isFinite(unitPrice)) unitPrice = 0;
        }
      }
    } else {
      if (!Number.isFinite(unitPrice)) unitPrice = 0;
      if (applyLedger) missing.push(name || `第 ${idx + 1} 行`);
    }
    stmt.run(
      randomUUID(),
      quotationId,
      productId,
      name,
      specText,
      std,
      material,
      unit,
      qty,
      unitCost,
      costCurrency,
      round2(Number.isFinite(unitPrice) ? unitPrice : 0),
      round2(qty * Number(grossKg ?? 0)),
      round2(qty * Number(volumeM3 ?? 0)),
      idx,
      now(),
      now(),
    );
  });
  syncQuotationTotals(db, quotationId);
  return { missing };
}

/** 明细合计 + 运费 → 主表总金额；重量/体积由明细汇总。 */
function syncQuotationTotals(
  db: ReturnType<typeof getDb>,
  quotationId: string,
): void {
  const agg = db
    .prepare(
      `SELECT COALESCE(SUM(qty * unit_price), 0) AS goods,
              COALESCE(SUM(line_gross_weight_kg), 0) AS weight,
              COALESCE(SUM(line_pack_volume_m3), 0) AS volume
       FROM erp_quotation_lines WHERE quotation_id = ?`,
    )
    .get(quotationId) as { goods: number; weight: number; volume: number };
  const head = db
    .prepare('SELECT freight_amount FROM erp_quotations WHERE id = ?')
    .get(quotationId) as { freight_amount: number | null } | undefined;
  if (!head) return;
  db.prepare(
    `UPDATE erp_quotations SET total_amount=?, total_gross_weight_kg=?,
      total_pack_volume_m3=?, updated_at=? WHERE id=?`,
  ).run(
    round2(Number(agg.goods) + Number(head.freight_amount ?? 0)),
    round2(Number(agg.weight)),
    round2(Number(agg.volume)),
    now(),
    quotationId,
  );
}

function getQuotationWithLines(
  db: ReturnType<typeof getDb>,
  id: string,
): Record<string, unknown> | null {
  const row = db
    .prepare(
      `SELECT q.*, p.name AS partner_name, p.country AS partner_country,
              p.contact_name AS partner_contact, p.payment_terms AS partner_payment_terms
       FROM erp_quotations q
       LEFT JOIN erp_partners p ON p.id = q.partner_id
       WHERE q.id = ?`,
    )
    .get(id) as Record<string, unknown> | undefined;
  if (!row) return null;
  const lines = db
    .prepare(
      'SELECT * FROM erp_quotation_lines WHERE quotation_id = ? ORDER BY sort_order ASC',
    )
    .all(id) as Record<string, unknown>[];
  return { ...rowWithPool(row), lines };
}

const QUOTE_FIELDS = [
  'partner_id',
  'quote_date',
  'valid_until',
  'incoterm',
  'port_loading',
  'port_destination',
  'currency',
  'exchange_rate',
  'markup_percent',
  'freight_amount',
  'payment_terms',
  'lead_time',
  'status',
  'notes',
  'tags',
  'is_demo',
] as const;

erp.get('/quotations', (c) => {
  const user = c.get('user') as AuthUser;
  const q = (c.req.query('q') || '').trim();
  const status = c.req.query('status') || '';
  const pool = c.req.query('pool') || '';
  const db = getDb();
  const vis = visibilityClause(user, 'q.');
  const rows = db
    .prepare(
      `SELECT q.*, p.name AS partner_name,
        (SELECT COUNT(*) FROM erp_quotation_lines l WHERE l.quotation_id = q.id) AS line_count
     FROM erp_quotations q
     LEFT JOIN erp_partners p ON p.id = q.partner_id
     WHERE 1=1 ${vis.sql}
      ${status ? 'AND q.status = ?' : ''}
      ${pool ? `AND q.tags ${pool === 'public' ? 'LIKE' : 'NOT LIKE'} ${POOL_PUBLIC_SQL}` : ''}
      ${q ? 'AND (q.quote_no LIKE ? OR p.name LIKE ?)' : ''}
     ORDER BY q.updated_at DESC`,
    )
    .all(
      ...vis.params,
      ...(status ? [status] : []),
      ...(q ? [`%${q}%`, `%${q}%`] : []),
    ) as Record<string, unknown>[];
  return c.json({ quotations: rows.map(rowWithPool) });
});

erp.post('/quotations/price-preview', async (c) => {
  const user = c.get('user') as AuthUser;
  const body = await c.req.json();
  const ids = Array.isArray(body?.product_ids)
    ? (body.product_ids as unknown[]).map(String).slice(0, 500)
    : [];
  const currency = String(body?.currency || 'USD');
  const rate = Number(body?.exchange_rate ?? 7.2) || 7.2;
  const markup = Number(body?.markup_percent ?? 18) || 0;
  const onDate = String(body?.on_date || now().slice(0, 10));
  const db = getDb();
  const items = ids.map((pid) => {
    const product = db
      .prepare('SELECT id, name FROM erp_products WHERE id = ?')
      .get(pid) as { id: string; name: string } | undefined;
    const price = effectiveSupplierPrice(db, user, pid, onDate);
    const cost = price ? Number(price.unit_price ?? 0) : 0;
    const costCurrency = price ? String(price.currency || 'CNY') : 'CNY';
    return {
      product_id: pid,
      product_name: product?.name || '',
      has_price: !!price,
      unit_cost: cost,
      cost_currency: costCurrency,
      valid_from: price ? (price.valid_from as string | null) : null,
      valid_until: price ? (price.valid_until as string | null) : null,
      supplier_name: (() => {
        if (!price?.partner_id) return null;
        const p = db
          .prepare('SELECT name FROM erp_partners WHERE id = ?')
          .get(String(price.partner_id)) as { name: string } | undefined;
        return p?.name || null;
      })(),
      unit_price: price
        ? round2(
            costToQuoteCurrency(cost, costCurrency, currency, rate) *
              (1 + markup / 100),
          )
        : 0,
    };
  });
  return c.json({ items });
});

erp.post('/quotations', async (c) => {
  const user = c.get('user') as AuthUser;
  const body = await c.req.json();
  if (!Array.isArray(body?.lines) || body.lines.length === 0)
    return c.json({ error: '报价至少需要一行明细' }, 400);
  const db = getDb();
  const id = randomUUID();
  db.prepare(
    `INSERT INTO erp_quotations (
      id, owner_user_id, quote_no, partner_id, quote_date, valid_until,
      incoterm, port_loading, port_destination, currency, exchange_rate,
      markup_percent, freight_amount, payment_terms, lead_time, status,
      notes, tags, is_demo, created_at, updated_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    id,
    user.id,
    String(body.quote_no || genRefNo('QT')),
    textOrNull(body.partner_id),
    String(body.quote_date || now().slice(0, 10)),
    textOrNull(body.valid_until),
    textOrNull(body.incoterm),
    textOrNull(body.port_loading),
    textOrNull(body.port_destination),
    String(body.currency || 'USD'),
    Number(body.exchange_rate ?? 7.2) || 7.2,
    Number(body.markup_percent ?? 18) || 0,
    Number(body.freight_amount ?? 0) || 0,
    textOrNull(body.payment_terms),
    textOrNull(body.lead_time),
    QUOTE_STATUSES.includes(String(body.status)) ? String(body.status) : '草稿',
    textOrNull(body.notes),
    JSON.stringify(parseJsonArray(body.tags)),
    body.is_demo ? 1 : 0,
    now(),
    now(),
  );
  const quotation = db
    .prepare('SELECT * FROM erp_quotations WHERE id = ?')
    .get(id) as Record<string, unknown>;
  const { missing } = replaceQuotationLines(db, user, quotation, body.lines);
  return c.json({ quotation: getQuotationWithLines(db, id), missing }, 201);
});

erp.get('/quotations/:id', (c) => {
  const user = c.get('user') as AuthUser;
  const db = getDb();
  const raw = db
    .prepare('SELECT * FROM erp_quotations WHERE id = ?')
    .get(c.req.param('id')) as Record<string, unknown> | undefined;
  if (!raw || !canReadRow(user, raw))
    return c.json({ error: '报价单不存在' }, 404);
  return c.json({ quotation: getQuotationWithLines(db, c.req.param('id')) });
});

erp.put('/quotations/:id', async (c) => {
  const user = c.get('user') as AuthUser;
  const body = await c.req.json();
  const db = getDb();
  const existing = db
    .prepare('SELECT * FROM erp_quotations WHERE id = ?')
    .get(c.req.param('id')) as Record<string, unknown> | undefined;
  if (!existing) return c.json({ error: '报价单不存在' }, 404);
  if (!canWriteRow(user, existing))
    return c.json({ error: '无权编辑（仅本人或管理员可操作）' }, 403);
  const merged: Record<string, unknown> = { ...existing };
  for (const field of QUOTE_FIELDS) {
    if (body[field] !== undefined) merged[field] = body[field];
  }
  db.prepare(
    `UPDATE erp_quotations SET partner_id=?, quote_date=?, valid_until=?,
      incoterm=?, port_loading=?, port_destination=?, currency=?, exchange_rate=?,
      markup_percent=?, freight_amount=?, payment_terms=?, lead_time=?, status=?,
      notes=?, tags=?, is_demo=?, updated_at=?
     WHERE id=?`,
  ).run(
    textOrNull(merged.partner_id),
    String(merged.quote_date ?? ''),
    textOrNull(merged.valid_until),
    textOrNull(merged.incoterm),
    textOrNull(merged.port_loading),
    textOrNull(merged.port_destination),
    String(merged.currency ?? 'USD'),
    Number(merged.exchange_rate ?? 7.2) || 7.2,
    Number(merged.markup_percent ?? 18) || 0,
    Number(merged.freight_amount ?? 0) || 0,
    textOrNull(merged.payment_terms),
    textOrNull(merged.lead_time),
    String(merged.status ?? '草稿'),
    textOrNull(merged.notes),
    JSON.stringify(parseJsonArray(merged.tags)),
    merged.is_demo ? 1 : 0,
    now(),
    c.req.param('id'),
  );
  if (body.lines !== undefined) {
    const quotation = db
      .prepare('SELECT * FROM erp_quotations WHERE id = ?')
      .get(c.req.param('id')) as Record<string, unknown>;
    const { missing } = replaceQuotationLines(db, user, quotation, body.lines, {
      applyLedger: body.apply_ledger !== false,
    });
    const fresh = getQuotationWithLines(db, c.req.param('id'));
    return c.json({ quotation: fresh, missing });
  }
  syncQuotationTotals(db, c.req.param('id'));
  return c.json({ quotation: getQuotationWithLines(db, c.req.param('id')) });
});

/** 按台账重算：现行最低进价 × (1+加价率) ÷ 汇率，覆盖明细售价并重算总金额。 */
erp.post('/quotations/:id/reprice', async (c) => {
  const user = c.get('user') as AuthUser;
  const body = await c.req.json().catch(() => ({}));
  const db = getDb();
  const existing = db
    .prepare('SELECT * FROM erp_quotations WHERE id = ?')
    .get(c.req.param('id')) as Record<string, unknown> | undefined;
  if (!existing) return c.json({ error: '报价单不存在' }, 404);
  if (!canWriteRow(user, existing))
    return c.json({ error: '无权操作（仅本人或管理员可操作）' }, 403);
  const patch: Record<string, unknown> = {};
  if (body?.markup_percent !== undefined)
    patch.markup_percent = body.markup_percent;
  if (body?.exchange_rate !== undefined)
    patch.exchange_rate = body.exchange_rate;
  if (Object.keys(patch).length) {
    db.prepare(
      'UPDATE erp_quotations SET markup_percent=?, exchange_rate=?, updated_at=? WHERE id=?',
    ).run(
      Number(patch.markup_percent ?? existing.markup_percent ?? 18) || 0,
      Number(patch.exchange_rate ?? existing.exchange_rate ?? 7.2) || 7.2,
      now(),
      c.req.param('id'),
    );
  }
  const quotation = db
    .prepare('SELECT * FROM erp_quotations WHERE id = ?')
    .get(c.req.param('id')) as Record<string, unknown>;
  const lines = db
    .prepare(
      'SELECT * FROM erp_quotation_lines WHERE quotation_id = ? ORDER BY sort_order ASC',
    )
    .all(c.req.param('id')) as Record<string, unknown>[];
  const { missing } = replaceQuotationLines(
    db,
    user,
    quotation,
    lines.map((l) => ({
      product_id: l.product_id,
      product_name: l.product_name,
      unit: l.unit,
      qty: Number(l.qty ?? 0),
    })),
  );
  return c.json({
    quotation: getQuotationWithLines(db, c.req.param('id')),
    missing,
  });
});

/** 一键转销售订单：明细 + 运费行落入 erp_orders/erp_order_lines，报价单置为已转订单。 */
erp.post('/quotations/:id/convert', async (c) => {
  const user = c.get('user') as AuthUser;
  const db = getDb();
  const quote = db
    .prepare('SELECT * FROM erp_quotations WHERE id = ?')
    .get(c.req.param('id')) as Record<string, unknown> | undefined;
  if (!quote || !canReadRow(user, quote))
    return c.json({ error: '报价单不存在' }, 404);
  if (!canWriteRow(user, quote))
    return c.json({ error: '无权操作（仅本人或管理员可操作）' }, 403);
  if (quote.converted_order_id)
    return c.json({ error: '该报价单已转订单，请勿重复转换' }, 400);
  const lines = db
    .prepare(
      'SELECT * FROM erp_quotation_lines WHERE quotation_id = ? ORDER BY sort_order ASC',
    )
    .all(c.req.param('id')) as Record<string, unknown>[];
  if (lines.length === 0)
    return c.json({ error: '报价单没有明细行，无法转订单' }, 400);
  const orderId = randomUUID();
  const orderLines = lines
    .filter((l) => Number(l.qty ?? 0) > 0)
    .map((l) => ({
      product_id: (l.product_id as string | null) || null,
      product_name: String(l.product_name || ''),
      qty: Number(l.qty ?? 0),
      unit_price: Number(l.unit_price ?? 0),
    }));
  const freight = Number(quote.freight_amount ?? 0);
  if (freight > 0)
    orderLines.push({
      product_id: null,
      product_name: `运费 Freight（${String(quote.incoterm || '')}）`,
      qty: 1,
      unit_price: freight,
    });
  db.prepare(
    `INSERT INTO erp_orders (
      id, owner_user_id, order_no, partner_id, order_date, delivery_date,
      incoterm, currency, status, total_amount, notes, tags, is_demo,
      created_at, updated_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    orderId,
    String(quote.owner_user_id),
    genRefNo('SO'),
    textOrNull(quote.partner_id),
    now().slice(0, 10),
    '',
    textOrNull(quote.incoterm),
    String(quote.currency || 'USD'),
    '已确认',
    Number(quote.total_amount ?? 0),
    `由报价单 ${String(quote.quote_no)} 转入`,
    String(quote.tags || '[]'),
    quote.is_demo ? 1 : 0,
    now(),
    now(),
  );
  replaceOrderLines(db, orderId, orderLines);
  db.prepare('UPDATE erp_orders SET total_amount = ? WHERE id = ?').run(
    Number(quote.total_amount ?? 0),
    orderId,
  );
  db.prepare(
    "UPDATE erp_quotations SET status='已转订单', converted_order_id=?, updated_at=? WHERE id=?",
  ).run(orderId, now(), c.req.param('id'));
  return c.json({
    order: getOrderWithLines(db, orderId),
    quotation: getQuotationWithLines(db, c.req.param('id')),
  });
});

erp.delete('/quotations/:id', (c) => {
  const user = c.get('user') as AuthUser;
  const db = getDb();
  const existing = db
    .prepare('SELECT * FROM erp_quotations WHERE id = ?')
    .get(c.req.param('id')) as Record<string, unknown> | undefined;
  if (!existing) return c.json({ error: '报价单不存在' }, 404);
  if (!canWriteRow(user, existing))
    return c.json({ error: '无权删除（仅本人或管理员可操作）' }, 403);
  if (existing.converted_order_id)
    return c.json({ error: '已转订单的报价单不能删除（订单已生效）' }, 400);
  db.prepare('DELETE FROM erp_quotation_lines WHERE quotation_id = ?').run(
    c.req.param('id'),
  );
  db.prepare('DELETE FROM erp_quotations WHERE id = ?').run(c.req.param('id'));
  return c.json({ ok: true });
});

function csvCell(v: unknown): string {
  const s = String(v ?? '');
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** 中英文对照报价单 CSV（Excel 可直接打开；PDF 用前端打印视图生成）。 */
erp.get('/quotations/:id/export.csv', (c) => {
  const user = c.get('user') as AuthUser;
  const db = getDb();
  const quote = getQuotationWithLines(db, c.req.param('id')) as Record<
    string,
    unknown
  > | null;
  if (!quote || !canReadRow(user, quote))
    return c.json({ error: '报价单不存在' }, 404);
  const lines = (quote.lines || []) as Record<string, unknown>[];
  const terms = [
    quote.incoterm,
    quote.port_loading
      ? `${quote.port_loading} → ${quote.port_destination || ''}`
      : '',
  ]
    .filter(Boolean)
    .join(' ');
  const rows: string[] = [];
  rows.push(`报价单 / QUOTATION,,`);
  rows.push(`报价单号,Quote No.,${csvCell(quote.quote_no)}`);
  rows.push(
    `客户,Customer,${csvCell(`${quote.partner_name || ''} ${quote.partner_country || ''}`.trim())}`,
  );
  rows.push(`日期,Date,${csvCell(quote.quote_date)}`);
  rows.push(`有效期,Valid Until,${csvCell(quote.valid_until)}`);
  rows.push(`贸易条款,Terms,${csvCell(terms)}`);
  rows.push(`币种,Currency,${csvCell(quote.currency)}`);
  rows.push(
    `汇率,Exchange Rate,1 ${csvCell(quote.currency)} = ${csvCell(quote.exchange_rate)} CNY`,
  );
  rows.push(`,,`);
  rows.push(
    `序号 No.,品名 Description,规格 Spec,标准 Std,材质 Material,单位 Unit,数量 Qty,单价 Unit Price,金额 Amount`,
  );
  lines.forEach((l, i) => {
    rows.push(
      [
        i + 1,
        csvCell(l.product_name),
        csvCell(l.spec_text),
        csvCell(l.std),
        csvCell(l.material),
        csvCell(l.unit),
        Number(l.qty ?? 0),
        Number(l.unit_price ?? 0).toFixed(2),
        (Number(l.qty ?? 0) * Number(l.unit_price ?? 0)).toFixed(2),
      ].join(','),
    );
  });
  if (Number(quote.freight_amount ?? 0) > 0)
    rows.push(
      `,, Freight 运费,,,,, ,${Number(quote.freight_amount).toFixed(2)}`,
    );
  rows.push(`总计,Total,,,,,, ,${Number(quote.total_amount ?? 0).toFixed(2)}`);
  rows.push(
    `总毛重,Total Gross Weight,${csvCell(quote.total_gross_weight_kg)} kg`,
  );
  rows.push(`总体积,Total Volume,${csvCell(quote.total_pack_volume_m3)} m3`);
  rows.push(`付款条件,Payment Terms,${csvCell(quote.payment_terms)}`);
  rows.push(`交货期,Delivery Time,${csvCell(quote.lead_time)}`);
  rows.push(`备注,Notes,${csvCell(quote.notes)}`);
  return c.body('﻿' + rows.join('\r\n'), 200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="${encodeURIComponent(
      String(quote.quote_no || 'quotation'),
    )}.csv"`,
  });
});

registerPoolRoutes('erp_quotations', '/quotations', '报价单');

// ---------------------------------------------------------------------------
// 规格解析（供前端「粘贴规格自动识别」）
// ---------------------------------------------------------------------------

erp.post('/spec/parse', async (c) => {
  const user = c.get('user') as AuthUser;
  const body = await c.req.json();
  const text = String(body?.text || '');
  const parsed = parseSpecText(text);
  const db = getDb();
  const vis = visibilityClause(user);
  const products = db
    .prepare(
      `SELECT * FROM erp_products WHERE 1=1 ${vis.sql} ORDER BY updated_at DESC LIMIT 500`,
    )
    .all(...vis.params) as Record<string, unknown>[];
  let best: { score: number; product: Record<string, unknown> } | null = null;
  for (const p of products) {
    let score = 0;
    for (const field of [
      'std',
      'pressure_class',
      'size_spec',
      'wall_sched',
      'material',
      'facing',
    ]) {
      const pv = String(p[field] ?? '').trim();
      if (
        parsed[field] &&
        pv &&
        parsed[field].toUpperCase() === pv.toUpperCase()
      )
        score += 1;
    }
    if (!best || score > best.score) best = { score, product: p };
  }
  const matched = best && best.score >= 2 ? rowWithPool(best.product) : null;
  return c.json({ parsed, matched_product: matched });
});

// ---------------------------------------------------------------------------
// 销售订单（含明细行）
// ---------------------------------------------------------------------------

interface OrderLineInput {
  product_id?: string;
  product_name: string;
  qty: number;
  unit_price: number;
}

function computeLineAmount(line: OrderLineInput): number {
  return (
    Math.round(Number(line.qty || 0) * Number(line.unit_price || 0) * 100) / 100
  );
}

function replaceOrderLines(
  db: ReturnType<typeof getDb>,
  orderId: string,
  lines: unknown,
): number {
  db.prepare('DELETE FROM erp_order_lines WHERE order_id = ?').run(orderId);
  const arr = Array.isArray(lines) ? (lines as OrderLineInput[]) : [];
  let total = 0;
  const stmt = db.prepare(
    `INSERT INTO erp_order_lines (
      id, order_id, product_id, product_name, qty, unit_price, amount,
      sort_order, created_at, updated_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?)`,
  );
  arr.forEach((line, idx) => {
    if (!line?.product_name) return;
    const amount = computeLineAmount(line);
    total += amount;
    stmt.run(
      randomUUID(),
      orderId,
      line.product_id || null,
      String(line.product_name),
      Number(line.qty || 0),
      Number(line.unit_price || 0),
      amount,
      idx,
      now(),
      now(),
    );
  });
  return Math.round(total * 100) / 100;
}

function getOrderWithLines(db: ReturnType<typeof getDb>, id: string) {
  const row = db.prepare('SELECT * FROM erp_orders WHERE id = ?').get(id) as
    | Record<string, unknown>
    | undefined;
  if (!row) return null;
  const lines = db
    .prepare(
      'SELECT * FROM erp_order_lines WHERE order_id = ? ORDER BY sort_order ASC',
    )
    .all(id) as Record<string, unknown>[];
  return { ...rowWithPool(row), lines };
}

erp.get('/orders', (c) => {
  const user = c.get('user') as AuthUser;
  const q = (c.req.query('q') || '').trim();
  const status = c.req.query('status') || '';
  const pool = c.req.query('pool') || '';
  const db = getDb();
  const vis = visibilityClause(user, 'o.');
  const rows = db
    .prepare(
      `SELECT o.*, p.name AS partner_name FROM erp_orders o
     LEFT JOIN erp_partners p ON p.id = o.partner_id
     WHERE 1=1 ${vis.sql}
      ${status ? 'AND o.status = ?' : ''}
      ${pool ? `AND o.tags ${pool === 'public' ? 'LIKE' : 'NOT LIKE'} ${POOL_PUBLIC_SQL}` : ''}
      ${q ? 'AND (o.order_no LIKE ? OR p.name LIKE ?)' : ''}
     ORDER BY o.updated_at DESC`,
    )
    .all(
      ...vis.params,
      ...(status ? [status] : []),
      ...(q ? [`%${q}%`, `%${q}%`] : []),
    ) as Record<string, unknown>[];
  return c.json({ orders: rows.map(rowWithPool) });
});

erp.post('/orders', async (c) => {
  const user = c.get('user') as AuthUser;
  const body = await c.req.json();
  if (!body?.partner_id) return c.json({ error: '请选择往来单位' }, 400);
  if (!body?.order_date) return c.json({ error: '订单日期必填' }, 400);
  const db = getDb();
  const partner = db
    .prepare('SELECT id FROM erp_partners WHERE id = ?')
    .get(body.partner_id);
  if (!partner) return c.json({ error: '往来单位不存在' }, 404);
  // 新建订单只能从白名单初始状态进入；「已发货/已完成」必须走销售出库产生（C2）
  const initialStatus = String(body.status || '草稿');
  if (
    !(ERP_ORDER_MANUAL_STATUSES as readonly string[]).includes(initialStatus)
  ) {
    return c.json(
      {
        error: `订单初始状态不允许为「${initialStatus}」；发货请使用销售出库接口`,
      },
      400,
    );
  }
  const id = randomUUID();
  db.prepare(
    `INSERT INTO erp_orders (
      id, owner_user_id, order_no, partner_id, order_date, delivery_date,
      incoterm, currency, status, total_amount, notes, tags, is_demo,
      created_at, updated_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    id,
    user.id,
    body.order_no || genRefNo('SO'),
    String(body.partner_id),
    String(body.order_date),
    body.delivery_date || '',
    body.incoterm || '',
    body.currency || 'USD',
    initialStatus,
    0,
    body.notes || '',
    JSON.stringify(parseJsonArray(body.tags)),
    body.is_demo ? 1 : 0,
    now(),
    now(),
  );
  const total = replaceOrderLines(db, id, body.lines);
  db.prepare('UPDATE erp_orders SET total_amount = ? WHERE id = ?').run(
    total,
    id,
  );
  return c.json({ order: getOrderWithLines(db, id) }, 201);
});

erp.get('/orders/:id', (c) => {
  const user = c.get('user') as AuthUser;
  const db = getDb();
  const raw = db
    .prepare('SELECT * FROM erp_orders WHERE id = ?')
    .get(c.req.param('id')) as Record<string, unknown> | undefined;
  if (!raw || !canReadRow(user, raw))
    return c.json({ error: '订单不存在' }, 404);
  return c.json({ order: getOrderWithLines(db, c.req.param('id')) });
});

erp.put('/orders/:id', async (c) => {
  const user = c.get('user') as AuthUser;
  const body = await c.req.json();
  const db = getDb();
  const existing = db
    .prepare('SELECT * FROM erp_orders WHERE id = ?')
    .get(c.req.param('id')) as Record<string, unknown> | undefined;
  if (!existing) return c.json({ error: '订单不存在' }, 404);
  if (!canWriteRow(user, existing))
    return c.json({ error: '无权编辑（仅本人或管理员可操作）' }, 403);
  const currentStatus = String(existing.status ?? '草稿');
  // 状态机白名单（C2）：「已发货/已完成」只能由销售出库接口产生（该接口会写库存
  // 流水），手工改状态不得绕过扣减；已发货后订单不可再回退或任意改状态。
  if (body.status !== undefined) {
    const target = String(body.status);
    if (
      !(ERP_ORDER_MANUAL_STATUSES as readonly string[]).includes(target) ||
      !canTransition(ERP_ORDER_STATUS_FLOW, currentStatus, target)
    ) {
      return c.json(
        {
          error: `订单状态不允许从「${currentStatus}」改为「${target}」；发货请使用销售出库接口`,
        },
        400,
      );
    }
  }
  // 已出库的订单明细不能再改：改行不会追溯已产生的出库流水，会造成账实不符
  if (
    body.lines !== undefined &&
    ['已发货', '已完成'].includes(currentStatus)
  ) {
    return c.json(
      { error: '订单已发货/已完成，明细已出库，不能再修改明细行' },
      400,
    );
  }
  const merged: Record<string, unknown> = { ...existing };
  for (const field of [
    'order_no',
    'partner_id',
    'order_date',
    'delivery_date',
    'incoterm',
    'currency',
    'status',
    'notes',
    'tags',
    'is_demo',
  ] as const) {
    if (body[field] !== undefined) merged[field] = body[field];
  }
  db.prepare(
    `UPDATE erp_orders SET order_no=?, partner_id=?, order_date=?, delivery_date=?,
      incoterm=?, currency=?, status=?, notes=?, tags=?, is_demo=?, updated_at=?
     WHERE id=?`,
  ).run(
    String(merged.order_no),
    String(merged.partner_id),
    String(merged.order_date),
    String(merged.delivery_date ?? ''),
    String(merged.incoterm ?? ''),
    String(merged.currency ?? 'USD'),
    String(merged.status ?? '草稿'),
    String(merged.notes ?? ''),
    JSON.stringify(parseJsonArray(merged.tags)),
    merged.is_demo ? 1 : 0,
    now(),
    c.req.param('id'),
  );
  if (body.lines !== undefined) {
    const total = replaceOrderLines(db, c.req.param('id'), body.lines);
    db.prepare('UPDATE erp_orders SET total_amount = ? WHERE id = ?').run(
      total,
      c.req.param('id'),
    );
  }
  return c.json({ order: getOrderWithLines(db, c.req.param('id')) });
});

erp.delete('/orders/:id', (c) => {
  const user = c.get('user') as AuthUser;
  const db = getDb();
  const existing = db
    .prepare('SELECT * FROM erp_orders WHERE id = ?')
    .get(c.req.param('id')) as Record<string, unknown> | undefined;
  if (!existing) return c.json({ error: '订单不存在' }, 404);
  if (!canWriteRow(user, existing))
    return c.json({ error: '无权删除（仅本人或管理员可操作）' }, 403);
  // 引用检查（C1，与采购单删除同一策略）：已有出入库流水、关联发票或发票收款
  // 的订单不允许直接删除，否则库存台账与应收台账会留下无源孤儿数据
  const inUse = db
    .prepare(
      `SELECT COUNT(*) AS n FROM erp_stock_moves WHERE ref_type = 'sales' AND ref_id = ?
       UNION ALL SELECT COUNT(*) FROM erp_invoices WHERE order_id = ?
       UNION ALL SELECT COUNT(*) FROM erp_payments WHERE invoice_id IN (SELECT id FROM erp_invoices WHERE order_id = ?)`,
    )
    .all(c.req.param('id'), c.req.param('id'), c.req.param('id')) as {
    n: number;
  }[];
  if (inUse.some((r) => r.n > 0)) {
    return c.json(
      { error: '该订单已有出入库流水或关联发票/收款，请先处理后再删除' },
      400,
    );
  }
  db.prepare('DELETE FROM erp_order_lines WHERE order_id = ?').run(
    c.req.param('id'),
  );
  db.prepare('DELETE FROM erp_orders WHERE id = ?').run(c.req.param('id'));
  db.prepare('UPDATE erp_invoices SET order_id = NULL WHERE order_id = ?').run(
    c.req.param('id'),
  );
  return c.json({ ok: true });
});

registerPoolRoutes('erp_orders', '/orders', '订单');

// ---------------------------------------------------------------------------
// 发票（含明细行）
// ---------------------------------------------------------------------------

function replaceInvoiceLines(
  db: ReturnType<typeof getDb>,
  invoiceId: string,
  lines: unknown,
): number {
  db.prepare('DELETE FROM erp_invoice_lines WHERE invoice_id = ?').run(
    invoiceId,
  );
  const arr = Array.isArray(lines) ? (lines as OrderLineInput[]) : [];
  let total = 0;
  const stmt = db.prepare(
    `INSERT INTO erp_invoice_lines (
      id, invoice_id, product_id, product_name, qty, unit_price, amount,
      sort_order, created_at, updated_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?)`,
  );
  arr.forEach((line, idx) => {
    if (!line?.product_name) return;
    const amount = computeLineAmount(line);
    total += amount;
    stmt.run(
      randomUUID(),
      invoiceId,
      line.product_id || null,
      String(line.product_name),
      Number(line.qty || 0),
      Number(line.unit_price || 0),
      amount,
      idx,
      now(),
      now(),
    );
  });
  return Math.round(total * 100) / 100;
}

function getInvoiceWithLines(db: ReturnType<typeof getDb>, id: string) {
  const row = db.prepare('SELECT * FROM erp_invoices WHERE id = ?').get(id) as
    | Record<string, unknown>
    | undefined;
  if (!row) return null;
  const lines = db
    .prepare(
      'SELECT * FROM erp_invoice_lines WHERE invoice_id = ? ORDER BY sort_order ASC',
    )
    .all(id) as Record<string, unknown>[];
  return { ...rowWithPool(row), lines };
}

erp.get('/invoices', (c) => {
  const user = c.get('user') as AuthUser;
  const q = (c.req.query('q') || '').trim();
  const status = c.req.query('status') || '';
  const pool = c.req.query('pool') || '';
  const db = getDb();
  const vis = visibilityClause(user, 'i.');
  const rows = db
    .prepare(
      `SELECT i.*, p.name AS partner_name FROM erp_invoices i
     LEFT JOIN erp_partners p ON p.id = i.partner_id
     WHERE 1=1 ${vis.sql}
      ${status ? 'AND i.status = ?' : ''}
      ${pool ? `AND i.tags ${pool === 'public' ? 'LIKE' : 'NOT LIKE'} ${POOL_PUBLIC_SQL}` : ''}
      ${q ? 'AND (i.invoice_no LIKE ? OR p.name LIKE ?)' : ''}
     ORDER BY i.updated_at DESC`,
    )
    .all(
      ...vis.params,
      ...(status ? [status] : []),
      ...(q ? [`%${q}%`, `%${q}%`] : []),
    ) as Record<string, unknown>[];
  return c.json({ invoices: rows.map(rowWithPool) });
});

erp.post('/invoices', async (c) => {
  const user = c.get('user') as AuthUser;
  const body = await c.req.json();
  if (!body?.partner_id) return c.json({ error: '请选择往来单位' }, 400);
  if (!body?.invoice_date) return c.json({ error: '开票日期必填' }, 400);
  const db = getDb();
  const partner = db
    .prepare('SELECT id FROM erp_partners WHERE id = ?')
    .get(body.partner_id);
  if (!partner) return c.json({ error: '往来单位不存在' }, 404);

  let lines = body.lines;
  // 从订单生成发票：未显式传 lines 且给了 order_id 时，复制订单明细
  if (lines === undefined && body.order_id) {
    const orderLines = db
      .prepare(
        'SELECT product_id, product_name, qty, unit_price FROM erp_order_lines WHERE order_id = ? ORDER BY sort_order ASC',
      )
      .all(body.order_id) as OrderLineInput[];
    lines = orderLines;
  }

  const id = randomUUID();
  db.prepare(
    `INSERT INTO erp_invoices (
      id, owner_user_id, invoice_no, order_id, partner_id, invoice_date, due_date,
      currency, status, total_amount, paid_amount, notes, tags, is_demo,
      created_at, updated_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    id,
    user.id,
    body.invoice_no || genRefNo('INV'),
    body.order_id || null,
    String(body.partner_id),
    String(body.invoice_date),
    body.due_date || '',
    body.currency || 'USD',
    body.status || '未付款',
    0,
    0,
    body.notes || '',
    JSON.stringify(parseJsonArray(body.tags)),
    body.is_demo ? 1 : 0,
    now(),
    now(),
  );
  const total = replaceInvoiceLines(db, id, lines);
  db.prepare('UPDATE erp_invoices SET total_amount = ? WHERE id = ?').run(
    total,
    id,
  );
  return c.json({ invoice: getInvoiceWithLines(db, id) }, 201);
});

erp.get('/invoices/:id', (c) => {
  const user = c.get('user') as AuthUser;
  const db = getDb();
  const raw = db
    .prepare('SELECT * FROM erp_invoices WHERE id = ?')
    .get(c.req.param('id')) as Record<string, unknown> | undefined;
  if (!raw || !canReadRow(user, raw))
    return c.json({ error: '发票不存在' }, 404);
  return c.json({ invoice: getInvoiceWithLines(db, c.req.param('id')) });
});

erp.put('/invoices/:id', async (c) => {
  const user = c.get('user') as AuthUser;
  const body = await c.req.json();
  const db = getDb();
  const existing = db
    .prepare('SELECT * FROM erp_invoices WHERE id = ?')
    .get(c.req.param('id')) as Record<string, unknown> | undefined;
  if (!existing) return c.json({ error: '发票不存在' }, 404);
  if (!canWriteRow(user, existing))
    return c.json({ error: '无权编辑（仅本人或管理员可操作）' }, 403);
  const currentStatus = String(existing.status ?? '未付款');
  // 发票状态由收款台账自动推进；手工只允许未付款/部分付款 → 已作废，
  // 不得手改「部分付款/已付清」绕过台账（C2）
  if (body.status !== undefined) {
    const target = String(body.status);
    if (
      !(ERP_INVOICE_MANUAL_STATUSES as readonly string[]).includes(target) ||
      !canTransition(ERP_INVOICE_STATUS_FLOW, currentStatus, target)
    ) {
      return c.json(
        {
          error: `发票状态不允许从「${currentStatus}」改为「${target}」；付款状态由收款记录自动核算`,
        },
        400,
      );
    }
  }
  const merged: Record<string, unknown> = { ...existing };
  for (const field of [
    'invoice_no',
    'order_id',
    'partner_id',
    'invoice_date',
    'due_date',
    'currency',
    'status',
    'notes',
    'tags',
    'is_demo',
  ] as const) {
    if (body[field] !== undefined) merged[field] = body[field];
  }
  db.prepare(
    `UPDATE erp_invoices SET invoice_no=?, order_id=?, partner_id=?, invoice_date=?,
      due_date=?, currency=?, status=?, notes=?, tags=?, is_demo=?, updated_at=?
     WHERE id=?`,
  ).run(
    String(merged.invoice_no),
    merged.order_id || null,
    String(merged.partner_id),
    String(merged.invoice_date),
    String(merged.due_date ?? ''),
    String(merged.currency ?? 'USD'),
    String(merged.status ?? '未付款'),
    String(merged.notes ?? ''),
    JSON.stringify(parseJsonArray(merged.tags)),
    merged.is_demo ? 1 : 0,
    now(),
    c.req.param('id'),
  );
  if (body.lines !== undefined) {
    const total = replaceInvoiceLines(db, c.req.param('id'), body.lines);
    db.prepare('UPDATE erp_invoices SET total_amount = ? WHERE id = ?').run(
      total,
      c.req.param('id'),
    );
  }
  return c.json({ invoice: getInvoiceWithLines(db, c.req.param('id')) });
});

/** 记录一笔收款：写入收付款台账，并由台账重算 paid_amount（达到总额自动置为已付清）。 */
erp.post('/invoices/:id/payment', async (c) => {
  const user = c.get('user') as AuthUser;
  const body = await c.req.json();
  const amount = Number(body?.amount ?? 0);
  if (!(amount > 0)) return c.json({ error: '收款金额必须大于 0' }, 400);
  const db = getDb();
  const existing = db
    .prepare('SELECT * FROM erp_invoices WHERE id = ?')
    .get(c.req.param('id')) as Record<string, unknown> | undefined;
  if (!existing) return c.json({ error: '发票不存在' }, 404);
  if (!canWriteRow(user, existing))
    return c.json({ error: '无权操作（仅本人或管理员可操作）' }, 403);
  if (String(existing.status) === '已作废')
    return c.json({ error: '发票已作废，不能再收款' }, 400);
  // 币种必须与发票一致（C3）：paid_amount 是不带币种的单一金额，混入其他币种
  // 会让「已付清」判定失真
  const invoiceCurrency = String(existing.currency || 'USD');
  if (body?.currency && String(body.currency) !== invoiceCurrency) {
    return c.json(
      {
        error: `收款币种（${String(body.currency)}）与发票币种（${invoiceCurrency}）不一致，请勿混币种核销`,
      },
      400,
    );
  }
  insertPayment(db, user, {
    direction: '收款',
    partner_id: String(existing.partner_id),
    invoice_id: String(existing.id),
    amount,
    currency: invoiceCurrency,
    pay_date: String(body?.pay_date || now().slice(0, 10)),
    method: body?.method ? String(body.method) : '',
    ref_no: body?.ref_no ? String(body.ref_no) : '',
    notes: body?.notes ? String(body.notes) : '',
  });
  syncInvoicePaidFromLedger(db, String(existing.id));
  return c.json({ invoice: getInvoiceWithLines(db, c.req.param('id')) });
});

erp.delete('/invoices/:id', (c) => {
  const user = c.get('user') as AuthUser;
  const db = getDb();
  const existing = db
    .prepare('SELECT * FROM erp_invoices WHERE id = ?')
    .get(c.req.param('id')) as Record<string, unknown> | undefined;
  if (!existing) return c.json({ error: '发票不存在' }, 404);
  if (!canWriteRow(user, existing))
    return c.json({ error: '无权删除（仅本人或管理员可操作）' }, 403);
  db.prepare('DELETE FROM erp_invoice_lines WHERE invoice_id = ?').run(
    c.req.param('id'),
  );
  db.prepare('DELETE FROM erp_invoices WHERE id = ?').run(c.req.param('id'));
  return c.json({ ok: true });
});

registerPoolRoutes('erp_invoices', '/invoices', '发票');

// ---------------------------------------------------------------------------
// 收付款台账 —— 发票收款 / 采购付款的单一事实来源
// 发票与采购单的 paid_amount 均由本表推导（幂等重算），增删流水不产生漂移。
// ---------------------------------------------------------------------------

function insertPayment(
  db: ReturnType<typeof getDb>,
  user: AuthUser,
  input: {
    direction: '收款' | '付款';
    partner_id?: string | null;
    invoice_id?: string | null;
    purchase_id?: string | null;
    amount: number;
    currency: string;
    pay_date: string;
    method?: string;
    ref_no?: string;
    notes?: string;
  },
): string {
  const id = randomUUID();
  db.prepare(
    `INSERT INTO erp_payments (
      id, owner_user_id, direction, partner_id, invoice_id, purchase_id,
      amount, currency, pay_date, method, ref_no, notes, tags, created_at, updated_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    id,
    user.id,
    input.direction,
    input.partner_id || null,
    input.invoice_id || null,
    input.purchase_id || null,
    input.amount,
    input.currency,
    input.pay_date,
    input.method || '',
    input.ref_no || '',
    input.notes || '',
    '[]',
    now(),
    now(),
  );
  return id;
}

/** 由台账重算发票 paid_amount 与付款状态（只累计与发票同币种的流水，C3）。 */
function syncInvoicePaidFromLedger(
  db: ReturnType<typeof getDb>,
  invoiceId: string,
): void {
  const row = db
    .prepare('SELECT total_amount, currency FROM erp_invoices WHERE id = ?')
    .get(invoiceId) as
    | { total_amount: number | null; currency: string | null }
    | undefined;
  if (!row) return;
  const currency = String(row.currency || 'USD');
  const agg = db
    .prepare(
      'SELECT COALESCE(SUM(CASE WHEN currency = ? THEN amount ELSE 0 END), 0) AS paid FROM erp_payments WHERE invoice_id = ?',
    )
    .get(currency, invoiceId) as { paid: number };
  const paid = Math.round(Number(agg.paid) * 100) / 100;
  const total = Number(row.total_amount ?? 0);
  const status =
    paid >= total && total > 0 ? '已付清' : paid > 0 ? '部分付款' : '未付款';
  db.prepare(
    'UPDATE erp_invoices SET paid_amount=?, status=?, updated_at=? WHERE id=?',
  ).run(paid, status, now(), invoiceId);
}

/** 由台账重算采购单 paid_amount 与付款状态（字段语义与发票一致，只累计同币种，C3）。 */
function syncPurchasePaidFromLedger(
  db: ReturnType<typeof getDb>,
  purchaseId: string,
): void {
  const row = db
    .prepare(
      'SELECT total_amount, currency FROM erp_purchase_orders WHERE id = ?',
    )
    .get(purchaseId) as
    | { total_amount: number | null; currency: string | null }
    | undefined;
  if (!row) return;
  const currency = String(row.currency || 'USD');
  const agg = db
    .prepare(
      'SELECT COALESCE(SUM(CASE WHEN currency = ? THEN amount ELSE 0 END), 0) AS paid FROM erp_payments WHERE purchase_id = ?',
    )
    .get(currency, purchaseId) as { paid: number };
  const paid = Math.round(Number(agg.paid) * 100) / 100;
  db.prepare(
    'UPDATE erp_purchase_orders SET paid_amount=?, updated_at=? WHERE id=?',
  ).run(paid, now(), purchaseId);
}

erp.get('/payments', (c) => {
  const user = c.get('user') as AuthUser;
  const direction = c.req.query('direction') || '';
  const invoiceId = c.req.query('invoice_id') || '';
  const purchaseId = c.req.query('purchase_id') || '';
  const partnerId = c.req.query('partner_id') || '';
  const db = getDb();
  const vis = visibilityClause(user, 'pay.');
  const rows = db
    .prepare(
      `SELECT pay.*, p.name AS partner_name, i.invoice_no, po.order_no AS purchase_no
     FROM erp_payments pay
     LEFT JOIN erp_partners p ON p.id = pay.partner_id
     LEFT JOIN erp_invoices i ON i.id = pay.invoice_id
     LEFT JOIN erp_purchase_orders po ON po.id = pay.purchase_id
     WHERE 1=1 ${vis.sql}
      ${direction ? 'AND pay.direction = ?' : ''}
      ${invoiceId ? 'AND pay.invoice_id = ?' : ''}
      ${purchaseId ? 'AND pay.purchase_id = ?' : ''}
      ${partnerId ? 'AND pay.partner_id = ?' : ''}
     ORDER BY pay.pay_date DESC, pay.created_at DESC
     LIMIT 500`,
    )
    .all(
      ...vis.params,
      ...(direction ? [direction] : []),
      ...(invoiceId ? [invoiceId] : []),
      ...(purchaseId ? [purchaseId] : []),
      ...(partnerId ? [partnerId] : []),
    ) as Record<string, unknown>[];
  return c.json({ payments: rows.map(rowWithPool) });
});

/** 记一笔收款/付款：可关联发票（收款）或采购单（付款），也可作为独立流水。 */
erp.post('/payments', async (c) => {
  const user = c.get('user') as AuthUser;
  const body = await c.req.json();
  const direction = body?.direction === '付款' ? '付款' : '收款';
  const amount = Number(body?.amount ?? 0);
  if (!(amount > 0)) return c.json({ error: '金额必须大于 0' }, 400);
  const invoiceId = body?.invoice_id ? String(body.invoice_id) : null;
  const purchaseId = body?.purchase_id ? String(body.purchase_id) : null;
  if (invoiceId && purchaseId)
    return c.json({ error: '一笔收付款只能关联发票或采购单之一' }, 400);

  const db = getDb();
  let partnerId = body?.partner_id ? String(body.partner_id) : null;
  let currency = String(body?.currency || 'USD');
  if (invoiceId) {
    const inv = db
      .prepare('SELECT * FROM erp_invoices WHERE id = ?')
      .get(invoiceId) as Record<string, unknown> | undefined;
    if (!inv) return c.json({ error: '发票不存在' }, 404);
    if (!canWriteRow(user, inv))
      return c.json({ error: '无权操作他人私海发票' }, 403);
    if (String(inv.status) === '已作废')
      return c.json({ error: '发票已作废，不能再收款' }, 400);
    partnerId = partnerId || String(inv.partner_id);
    // 币种必须与父单一致（C3）：paid_amount 按父单币种重算，混币种会污染核销
    currency = String(inv.currency || 'USD');
    if (body?.currency && String(body.currency) !== currency) {
      return c.json(
        {
          error: `收款币种（${String(body.currency)}）与发票币种（${currency}）不一致，请勿混币种核销`,
        },
        400,
      );
    }
  } else if (purchaseId) {
    const po = db
      .prepare('SELECT * FROM erp_purchase_orders WHERE id = ?')
      .get(purchaseId) as Record<string, unknown> | undefined;
    if (!po) return c.json({ error: '采购单不存在' }, 404);
    if (!canWriteRow(user, po))
      return c.json({ error: '无权操作他人私海采购单' }, 403);
    partnerId = partnerId || String(po.partner_id);
    currency = String(po.currency || 'USD');
    if (body?.currency && String(body.currency) !== currency) {
      return c.json(
        {
          error: `付款币种（${String(body.currency)}）与采购单币种（${currency}）不一致，请勿混币种核销`,
        },
        400,
      );
    }
    if (direction !== '付款')
      return c.json({ error: '关联采购单的流水应为「付款」' }, 400);
  }

  const id = insertPayment(db, user, {
    direction,
    partner_id: partnerId,
    invoice_id: invoiceId,
    purchase_id: purchaseId,
    amount,
    currency,
    pay_date: String(body?.pay_date || now().slice(0, 10)),
    method: body?.method ? String(body.method) : '',
    ref_no: body?.ref_no ? String(body.ref_no) : '',
    notes: body?.notes ? String(body.notes) : '',
  });
  if (invoiceId) syncInvoicePaidFromLedger(db, invoiceId);
  if (purchaseId) syncPurchasePaidFromLedger(db, purchaseId);
  const row = db
    .prepare('SELECT * FROM erp_payments WHERE id = ?')
    .get(id) as Record<string, unknown>;
  return c.json({ payment: rowWithPool(row) }, 201);
});

/** 撤销一笔收付款：仅本人或管理员；删除后重算关联单据的 paid_amount。 */
erp.delete('/payments/:id', (c) => {
  const user = c.get('user') as AuthUser;
  const db = getDb();
  const existing = db
    .prepare('SELECT * FROM erp_payments WHERE id = ?')
    .get(c.req.param('id')) as Record<string, unknown> | undefined;
  if (!existing) return c.json({ error: '收付款记录不存在' }, 404);
  if (!canWriteRow(user, existing))
    return c.json({ error: '无权删除（仅本人或管理员可操作）' }, 403);
  db.prepare('DELETE FROM erp_payments WHERE id = ?').run(c.req.param('id'));
  if (existing.invoice_id)
    syncInvoicePaidFromLedger(db, String(existing.invoice_id));
  if (existing.purchase_id)
    syncPurchasePaidFromLedger(db, String(existing.purchase_id));
  return c.json({ ok: true });
});

// ---------------------------------------------------------------------------
// 采购订单（含明细行 + 入库）
// ---------------------------------------------------------------------------

function replacePurchaseLines(
  db: ReturnType<typeof getDb>,
  orderId: string,
  lines: unknown,
): number {
  // 保留已入库数量：编辑明细时按 product_id（退化为品名）把旧行的 received_qty 结转过来
  const previous = db
    .prepare(
      'SELECT product_id, product_name, received_qty FROM erp_purchase_order_lines WHERE order_id = ?',
    )
    .all(orderId) as {
    product_id: string | null;
    product_name: string;
    received_qty: number;
  }[];
  const carried = new Map<string, number[]>();
  for (const prev of previous) {
    const key = prev.product_id || prev.product_name;
    const list = carried.get(key) || [];
    list.push(Number(prev.received_qty || 0));
    carried.set(key, list);
  }

  db.prepare('DELETE FROM erp_purchase_order_lines WHERE order_id = ?').run(
    orderId,
  );
  const arr = Array.isArray(lines) ? (lines as OrderLineInput[]) : [];
  let total = 0;
  const stmt = db.prepare(
    `INSERT INTO erp_purchase_order_lines (
      id, order_id, product_id, product_name, qty, received_qty, unit_price, amount,
      sort_order, created_at, updated_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
  );
  arr.forEach((line, idx) => {
    if (!line?.product_name) return;
    const amount = computeLineAmount(line);
    total += amount;
    const key = line.product_id || line.product_name;
    const received = Math.min(
      carried.get(key)?.shift() || 0,
      Number(line.qty || 0),
    );
    stmt.run(
      randomUUID(),
      orderId,
      line.product_id || null,
      String(line.product_name),
      Number(line.qty || 0),
      received,
      Number(line.unit_price || 0),
      amount,
      idx,
      now(),
      now(),
    );
  });
  return Math.round(total * 100) / 100;
}

function getPurchaseWithLines(db: ReturnType<typeof getDb>, id: string) {
  const row = db
    .prepare('SELECT * FROM erp_purchase_orders WHERE id = ?')
    .get(id) as Record<string, unknown> | undefined;
  if (!row) return null;
  const lines = db
    .prepare(
      'SELECT * FROM erp_purchase_order_lines WHERE order_id = ? ORDER BY sort_order ASC',
    )
    .all(id) as Record<string, unknown>[];
  return { ...rowWithPool(row), lines };
}

/** 写一条出入库流水（采购入库 / 销售出库 / 手动调整共用）。 */
function insertStockMove(
  db: ReturnType<typeof getDb>,
  user: AuthUser,
  input: {
    product_id: string | null;
    move_type: '入库' | '出库' | '调整';
    qty: number;
    move_date: string;
    ref_type?: string;
    ref_id?: string | null;
    ref_no?: string;
    note?: string;
  },
): void {
  db.prepare(
    `INSERT INTO erp_stock_moves (
      id, owner_user_id, product_id, move_type, qty, move_date,
      ref_type, ref_id, ref_no, note, tags, created_at, updated_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    randomUUID(),
    user.id,
    input.product_id,
    input.move_type,
    input.qty,
    input.move_date,
    input.ref_type || 'manual',
    input.ref_id || null,
    input.ref_no || '',
    input.note || '',
    '[]',
    now(),
    now(),
  );
}

erp.get('/purchase-orders', (c) => {
  const user = c.get('user') as AuthUser;
  const q = (c.req.query('q') || '').trim();
  const status = c.req.query('status') || '';
  const pool = c.req.query('pool') || '';
  const db = getDb();
  const vis = visibilityClause(user, 'po.');
  const rows = db
    .prepare(
      `SELECT po.*, p.name AS partner_name FROM erp_purchase_orders po
     LEFT JOIN erp_partners p ON p.id = po.partner_id
     WHERE 1=1 ${vis.sql}
      ${status ? 'AND po.status = ?' : ''}
      ${pool ? `AND po.tags ${pool === 'public' ? 'LIKE' : 'NOT LIKE'} ${POOL_PUBLIC_SQL}` : ''}
      ${q ? 'AND (po.order_no LIKE ? OR p.name LIKE ?)' : ''}
     ORDER BY po.updated_at DESC`,
    )
    .all(
      ...vis.params,
      ...(status ? [status] : []),
      ...(q ? [`%${q}%`, `%${q}%`] : []),
    ) as Record<string, unknown>[];
  return c.json({ purchase_orders: rows.map(rowWithPool) });
});

erp.post('/purchase-orders', async (c) => {
  const user = c.get('user') as AuthUser;
  const body = await c.req.json();
  if (!body?.partner_id) return c.json({ error: '请选择供应商' }, 400);
  if (!body?.order_date) return c.json({ error: '下单日期必填' }, 400);
  const db = getDb();
  const partner = db
    .prepare('SELECT id, partner_type FROM erp_partners WHERE id = ?')
    .get(body.partner_id) as
    | { id: string; partner_type: string | null }
    | undefined;
  if (!partner) return c.json({ error: '往来单位不存在' }, 404);
  if (!String(partner.partner_type || '').includes('供应商'))
    return c.json({ error: '采购单的往来单位需为供应商' }, 400);
  const id = randomUUID();
  db.prepare(
    `INSERT INTO erp_purchase_orders (
      id, owner_user_id, order_no, partner_id, order_date, expected_date,
      currency, status, total_amount, notes, tags, is_demo, created_at, updated_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    id,
    user.id,
    body.order_no || genRefNo('PO'),
    String(body.partner_id),
    String(body.order_date),
    body.expected_date || '',
    body.currency || 'USD',
    body.status || '草稿',
    0,
    body.notes || '',
    JSON.stringify(parseJsonArray(body.tags)),
    body.is_demo ? 1 : 0,
    now(),
    now(),
  );
  const total = replacePurchaseLines(db, id, body.lines);
  db.prepare(
    'UPDATE erp_purchase_orders SET total_amount = ? WHERE id = ?',
  ).run(total, id);
  return c.json({ purchase_order: getPurchaseWithLines(db, id) }, 201);
});

erp.get('/purchase-orders/:id', (c) => {
  const user = c.get('user') as AuthUser;
  const db = getDb();
  const raw = db
    .prepare('SELECT * FROM erp_purchase_orders WHERE id = ?')
    .get(c.req.param('id')) as Record<string, unknown> | undefined;
  if (!raw || !canReadRow(user, raw))
    return c.json({ error: '采购单不存在' }, 404);
  return c.json({
    purchase_order: getPurchaseWithLines(db, c.req.param('id')),
  });
});

erp.put('/purchase-orders/:id', async (c) => {
  const user = c.get('user') as AuthUser;
  const body = await c.req.json();
  const db = getDb();
  const existing = db
    .prepare('SELECT * FROM erp_purchase_orders WHERE id = ?')
    .get(c.req.param('id')) as Record<string, unknown> | undefined;
  if (!existing) return c.json({ error: '采购单不存在' }, 404);
  if (!canWriteRow(user, existing))
    return c.json({ error: '无权编辑（仅本人或管理员可操作）' }, 403);
  const merged: Record<string, unknown> = { ...existing };
  for (const field of [
    'order_no',
    'partner_id',
    'order_date',
    'expected_date',
    'currency',
    'status',
    'notes',
    'tags',
    'is_demo',
  ] as const) {
    if (body[field] !== undefined) merged[field] = body[field];
  }
  db.prepare(
    `UPDATE erp_purchase_orders SET order_no=?, partner_id=?, order_date=?, expected_date=?,
      currency=?, status=?, notes=?, tags=?, is_demo=?, updated_at=?
     WHERE id=?`,
  ).run(
    String(merged.order_no),
    String(merged.partner_id),
    String(merged.order_date),
    String(merged.expected_date ?? ''),
    String(merged.currency ?? 'USD'),
    String(merged.status ?? '草稿'),
    String(merged.notes ?? ''),
    JSON.stringify(parseJsonArray(merged.tags)),
    merged.is_demo ? 1 : 0,
    now(),
    c.req.param('id'),
  );
  if (body.lines !== undefined) {
    const total = replacePurchaseLines(db, c.req.param('id'), body.lines);
    db.prepare(
      'UPDATE erp_purchase_orders SET total_amount = ? WHERE id = ?',
    ).run(total, c.req.param('id'));
  }
  return c.json({
    purchase_order: getPurchaseWithLines(db, c.req.param('id')),
  });
});

/** 采购入库：按明细行生成入库流水，全部入库后单据置为已完成。body.lines 可指定部分入库数量。 */
erp.post('/purchase-orders/:id/receive', async (c) => {
  const user = c.get('user') as AuthUser;
  const body = await c.req.json().catch(() => ({}));
  const db = getDb();
  const po = db
    .prepare('SELECT * FROM erp_purchase_orders WHERE id = ?')
    .get(c.req.param('id')) as Record<string, unknown> | undefined;
  if (!po || !canReadRow(user, po))
    return c.json({ error: '采购单不存在' }, 404);
  if (!canWriteRow(user, po))
    return c.json({ error: '无权操作（仅本人或管理员可操作）' }, 403);
  if (['已完成', '已取消'].includes(String(po.status)))
    return c.json({ error: '该采购单已结束，不能再入库' }, 400);

  const lines = db
    .prepare(
      'SELECT * FROM erp_purchase_order_lines WHERE order_id = ? ORDER BY sort_order ASC',
    )
    .all(c.req.param('id')) as Record<string, unknown>[];
  if (lines.length === 0)
    return c.json({ error: '采购单没有明细行，无法入库' }, 400);

  const wanted = new Map<string, number>();
  for (const l of Array.isArray(body?.lines) ? body.lines : []) {
    if (l?.line_id) wanted.set(String(l.line_id), Number(l.qty ?? 0));
  }
  const moveDate = String(body?.move_date || now().slice(0, 10));
  let receivedAny = false;
  let allReceived = true;
  for (const line of lines) {
    const remaining = Number(line.qty ?? 0) - Number(line.received_qty ?? 0);
    if (remaining <= 0) continue;
    const qty = wanted.size
      ? Math.min(Math.max(wanted.get(String(line.id)) ?? 0, 0), remaining)
      : remaining;
    if (!(qty > 0)) {
      allReceived = false;
      continue;
    }
    insertStockMove(db, user, {
      product_id: (line.product_id as string | null) || null,
      move_type: '入库',
      qty,
      move_date: moveDate,
      ref_type: 'purchase',
      ref_id: String(po.id),
      ref_no: String(po.order_no),
      note: `采购入库 ${String(po.order_no)}`,
    });
    db.prepare(
      'UPDATE erp_purchase_order_lines SET received_qty = received_qty + ?, updated_at = ? WHERE id = ?',
    ).run(qty, now(), String(line.id));
    receivedAny = true;
    if (Number(line.received_qty ?? 0) + qty < Number(line.qty ?? 0))
      allReceived = false;
  }
  if (!receivedAny) return c.json({ error: '没有可入库的数量' }, 400);
  db.prepare(
    'UPDATE erp_purchase_orders SET status = ?, updated_at = ? WHERE id = ?',
  ).run(allReceived ? '已完成' : '已入库', now(), c.req.param('id'));
  return c.json({
    purchase_order: getPurchaseWithLines(db, c.req.param('id')),
  });
});

erp.delete('/purchase-orders/:id', (c) => {
  const user = c.get('user') as AuthUser;
  const db = getDb();
  const existing = db
    .prepare('SELECT * FROM erp_purchase_orders WHERE id = ?')
    .get(c.req.param('id')) as Record<string, unknown> | undefined;
  if (!existing) return c.json({ error: '采购单不存在' }, 404);
  if (!canWriteRow(user, existing))
    return c.json({ error: '无权删除（仅本人或管理员可操作）' }, 403);
  const inUse = db
    .prepare(
      "SELECT COUNT(*) AS n FROM erp_stock_moves WHERE ref_type = 'purchase' AND ref_id = ? UNION ALL SELECT COUNT(*) FROM erp_payments WHERE purchase_id = ?",
    )
    .all(c.req.param('id'), c.req.param('id')) as { n: number }[];
  if (inUse.some((r) => r.n > 0)) {
    return c.json(
      { error: '该采购单已有入库流水或付款记录，请先处理后再删除' },
      400,
    );
  }
  db.prepare('DELETE FROM erp_purchase_order_lines WHERE order_id = ?').run(
    c.req.param('id'),
  );
  db.prepare('DELETE FROM erp_purchase_orders WHERE id = ?').run(
    c.req.param('id'),
  );
  return c.json({ ok: true });
});

registerPoolRoutes('erp_purchase_orders', '/purchase-orders', '采购单');

// ---------------------------------------------------------------------------
// 销售出库 —— 订单发货时按明细行生成出库流水
// ---------------------------------------------------------------------------

erp.post('/orders/:id/ship', async (c) => {
  const user = c.get('user') as AuthUser;
  const body = await c.req.json().catch(() => ({}));
  const db = getDb();
  const order = db
    .prepare('SELECT * FROM erp_orders WHERE id = ?')
    .get(c.req.param('id')) as Record<string, unknown> | undefined;
  if (!order || !canReadRow(user, order))
    return c.json({ error: '订单不存在' }, 404);
  if (!canWriteRow(user, order))
    return c.json({ error: '无权操作（仅本人或管理员可操作）' }, 403);
  if (['已发货', '已完成', '已取消'].includes(String(order.status)))
    return c.json({ error: '该订单已发货或已结束，不能重复出库' }, 400);
  // 幂等双保险（C2）：状态可能被历史数据/导入置回未发货，但流水已存在时
  // 以库存台账为准拒绝重复扣减
  const moved = db
    .prepare(
      "SELECT COUNT(*) AS n FROM erp_stock_moves WHERE ref_type = 'sales' AND ref_id = ?",
    )
    .get(c.req.param('id')) as { n: number };
  if (moved.n > 0)
    return c.json(
      { error: '该订单已存在出库流水，不能重复出库；如需重发请先撤销原流水' },
      400,
    );

  const lines = db
    .prepare(
      'SELECT * FROM erp_order_lines WHERE order_id = ? ORDER BY sort_order ASC',
    )
    .all(c.req.param('id')) as Record<string, unknown>[];
  if (lines.length === 0)
    return c.json({ error: '订单没有明细行，无法出库' }, 400);

  const moveDate = String(body?.move_date || now().slice(0, 10));
  for (const line of lines) {
    insertStockMove(db, user, {
      product_id: (line.product_id as string | null) || null,
      move_type: '出库',
      qty: Number(line.qty ?? 0),
      move_date: moveDate,
      ref_type: 'sales',
      ref_id: String(order.id),
      ref_no: String(order.order_no),
      note: `销售出库 ${String(order.order_no)}`,
    });
  }
  db.prepare(
    'UPDATE erp_orders SET status = ?, updated_at = ? WHERE id = ?',
  ).run('已发货', now(), c.req.param('id'));
  return c.json({ order: getOrderWithLines(db, c.req.param('id')) });
});

// ---------------------------------------------------------------------------
// 库存 —— 流水 + 实时聚合余额
// ---------------------------------------------------------------------------

const MOVE_TYPES = ['入库', '出库', '调整'];

erp.get('/stock', (c) => {
  const user = c.get('user') as AuthUser;
  const q = (c.req.query('q') || '').trim();
  const db = getDb();
  const productVis = visibilityClause(user, 'p.');
  const moveVis = visibilityClause(user, 'm.');
  const rows = db
    .prepare(
      `SELECT p.id AS product_id, p.sku, p.name AS product_name, p.unit,
       COALESCE(SUM(CASE m.move_type WHEN '入库' THEN m.qty WHEN '出库' THEN -m.qty ELSE m.qty END), 0) AS stock_qty
     FROM erp_products p
     LEFT JOIN erp_stock_moves m ON m.product_id = p.id ${moveVis.sql}
     WHERE 1=1 ${productVis.sql}
      ${q ? 'AND (p.name LIKE ? OR p.sku LIKE ?)' : ''}
     GROUP BY p.id ORDER BY p.updated_at DESC`,
    )
    .all(
      ...moveVis.params,
      ...productVis.params,
      ...(q ? [`%${q}%`, `%${q}%`] : []),
    ) as Record<string, unknown>[];
  return c.json({
    stock: rows.map((r) => ({
      product_id: r.product_id,
      sku: r.sku,
      product_name: r.product_name,
      unit: r.unit,
      stock_qty: Number(r.stock_qty ?? 0),
    })),
  });
});

erp.get('/stock/moves', (c) => {
  const user = c.get('user') as AuthUser;
  const productId = c.req.query('product_id') || '';
  const moveType = c.req.query('move_type') || '';
  const db = getDb();
  const vis = visibilityClause(user, 'm.');
  const rows = db
    .prepare(
      `SELECT m.*, p.name AS product_name, p.sku FROM erp_stock_moves m
     LEFT JOIN erp_products p ON p.id = m.product_id
     WHERE 1=1 ${vis.sql}
      ${productId ? 'AND m.product_id = ?' : ''}
      ${moveType ? 'AND m.move_type = ?' : ''}
     ORDER BY m.move_date DESC, m.created_at DESC
     LIMIT 500`,
    )
    .all(
      ...vis.params,
      ...(productId ? [productId] : []),
      ...(moveType ? [moveType] : []),
    ) as Record<string, unknown>[];
  return c.json({ moves: rows.map(rowWithPool) });
});

/** 手动出入库/盘点调整。 */
erp.post('/stock/moves', async (c) => {
  const user = c.get('user') as AuthUser;
  const body = await c.req.json();
  const moveType = String(body?.move_type || '');
  if (!MOVE_TYPES.includes(moveType))
    return c.json({ error: 'move_type 必须为 入库/出库/调整' }, 400);
  const qty = Number(body?.qty ?? 0);
  if (!(qty > 0)) return c.json({ error: '数量必须大于 0' }, 400);
  const db = getDb();
  const product = db
    .prepare('SELECT * FROM erp_products WHERE id = ?')
    .get(String(body?.product_id || '')) as Record<string, unknown> | undefined;
  if (!product) return c.json({ error: '产品不存在' }, 404);
  if (!canWriteRow(user, product))
    return c.json({ error: '无权操作他人私海产品' }, 403);
  insertStockMove(db, user, {
    product_id: String(product.id),
    move_type: moveType as '入库' | '出库' | '调整',
    qty,
    move_date: String(body?.move_date || now().slice(0, 10)),
    ref_type: 'manual',
    note: body?.note ? String(body.note) : '',
  });
  return c.json({ ok: true }, 201);
});

/** 撤销一条流水（误操作修正）。仅本人或管理员。 */
erp.delete('/stock/moves/:id', (c) => {
  const user = c.get('user') as AuthUser;
  const db = getDb();
  const existing = db
    .prepare('SELECT * FROM erp_stock_moves WHERE id = ?')
    .get(c.req.param('id')) as Record<string, unknown> | undefined;
  if (!existing) return c.json({ error: '流水不存在' }, 404);
  if (!canWriteRow(user, existing))
    return c.json({ error: '无权删除（仅本人或管理员可操作）' }, 403);
  db.prepare('DELETE FROM erp_stock_moves WHERE id = ?').run(c.req.param('id'));
  return c.json({ ok: true });
});

// ---------------------------------------------------------------------------
// 经营总览 —— 与列表一致的可见性过滤，金额按币种分组
// ---------------------------------------------------------------------------

erp.get('/stats', (c) => {
  const user = c.get('user') as AuthUser;
  const db = getDb();
  const today = now().slice(0, 10);
  const month = today.slice(0, 7);
  const orderVis = visibilityClause(user, 'o.');
  const invoiceVis = visibilityClause(user, 'i.');
  const poVis = visibilityClause(user, 'po.');
  const moveVis = visibilityClause(user, 'm.');

  const salesMonth = db
    .prepare(
      `SELECT o.currency, SUM(o.total_amount) AS amount FROM erp_orders o
     WHERE 1=1 ${orderVis.sql} AND o.status != '已取消' AND o.order_date LIKE ?
     GROUP BY o.currency ORDER BY amount DESC`,
    )
    .all(...orderVis.params, `${month}-%`) as {
    currency: string;
    amount: number;
  }[];

  const receivable = db
    .prepare(
      `SELECT i.currency, SUM(i.total_amount - i.paid_amount) AS amount FROM erp_invoices i
     WHERE 1=1 ${invoiceVis.sql} AND i.status != '已作废' AND i.total_amount > i.paid_amount
     GROUP BY i.currency ORDER BY amount DESC`,
    )
    .all(...invoiceVis.params) as { currency: string; amount: number }[];

  const payable = db
    .prepare(
      `SELECT po.currency, SUM(po.total_amount - po.paid_amount) AS amount FROM erp_purchase_orders po
     WHERE 1=1 ${poVis.sql} AND po.status != '已取消' AND po.total_amount > po.paid_amount
     GROUP BY po.currency ORDER BY amount DESC`,
    )
    .all(...poVis.params) as { currency: string; amount: number }[];

  const ordersByStatus = db
    .prepare(
      `SELECT o.status, COUNT(*) AS count FROM erp_orders o
     WHERE 1=1 ${orderVis.sql} GROUP BY o.status ORDER BY count DESC`,
    )
    .all(...orderVis.params) as { status: string; count: number }[];

  const overdueInvoices = (
    db
      .prepare(
        `SELECT COUNT(*) AS n FROM erp_invoices i
     WHERE 1=1 ${invoiceVis.sql} AND i.status IN ('未付款','部分付款')
      AND i.due_date != '' AND i.due_date < ?`,
      )
      .all(...invoiceVis.params, today) as { n: number }[]
  ).reduce((sum, r) => sum + Number(r.n || 0), 0);

  const stockSummary = db
    .prepare(
      `SELECT COUNT(DISTINCT m.product_id) AS products,
       SUM(CASE WHEN m.move_date LIKE ? THEN 1 ELSE 0 END) AS moves_month
     FROM erp_stock_moves m WHERE 1=1 ${moveVis.sql}`,
    )
    .get(...moveVis.params, `${month}-%`) as {
    products: number;
    moves_month: number | null;
  };

  const topCustomers = db
    .prepare(
      `SELECT o.partner_id, p.name AS partner_name, o.currency, SUM(o.total_amount) AS amount
     FROM erp_orders o LEFT JOIN erp_partners p ON p.id = o.partner_id
     WHERE 1=1 ${orderVis.sql} AND o.status != '已取消' AND o.order_date LIKE ?
     GROUP BY o.partner_id, o.currency ORDER BY amount DESC LIMIT 5`,
    )
    .all(...orderVis.params, `${today.slice(0, 4)}-%`) as {
    partner_id: string;
    partner_name: string | null;
    currency: string;
    amount: number;
  }[];

  return c.json({
    sales_month: salesMonth.map((r) => ({
      currency: r.currency,
      amount: Number(r.amount ?? 0),
    })),
    receivable: receivable.map((r) => ({
      currency: r.currency,
      amount: Number(r.amount ?? 0),
    })),
    payable: payable.map((r) => ({
      currency: r.currency,
      amount: Number(r.amount ?? 0),
    })),
    orders_by_status: ordersByStatus.map((r) => ({
      status: r.status,
      count: Number(r.count ?? 0),
    })),
    overdue_invoices: overdueInvoices,
    stock: {
      product_count: Number(stockSummary.products ?? 0),
      move_count_month: Number(stockSummary.moves_month ?? 0),
    },
    top_customers: topCustomers.map((r) => ({
      partner_id: r.partner_id,
      partner_name: r.partner_name || '未知客户',
      currency: r.currency,
      amount: Number(r.amount ?? 0),
    })),
  });
});

export default erp;
