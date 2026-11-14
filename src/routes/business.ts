// 数字员工业务模块路由：轻量 CRM / 项目管理 / 方案库 / 全局数据看板
// 内置数据、不对接外部系统；所有数据按 owner_user_id 隔离。
// 智能体运行统计从 usage_records / task_run_logs 自动汇总，不在此处落库。

import { Hono } from 'hono';
import { randomUUID } from 'node:crypto';

import type { Variables } from '../web-context.js';
import { authMiddleware } from '../middleware/auth.js';
import type { AuthUser } from '../types.js';
import { getDb } from '../db.js';
import { seedDemoBusinessData, seedDemoTodoData, seedDemoTradeData } from '../business-seed.js';
import { computeExpectedRecycleAt } from '../services/business/shared.js';
import { resolveUserOrg, crmCustomerLimitOf } from '../orgs/org-context.js';
import { logger } from '../logger.js';

const business = new Hono<{ Variables: Variables }>();
business.use('*', authMiddleware);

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

function rowToCustomer(row: Record<string, unknown>): Record<string, unknown> {
  return {
    ...row,
    tags: parseJsonArray(row.tags),
    attachments: parseJsonArray(row.attachments),
    decision_chain: parseJsonObjectArray(row.decision_chain),
    comm_records: parseJsonObjectArray(row.comm_records),
    stage_history: parseJsonObjectArray(row.stage_history),
  };
}

function parseJsonObjectArray(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) return value as Record<string, unknown>[];
  if (typeof value === 'string' && value.trim()) {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

// ── 跟进/逾期口径（单一真相源，服务端 stats 与 dashboard 共用）─────────────
// 约定：已成交（落地/续约/成交签约）与搁置流失的客户不再计入跟进与逾期预警。

/** 已成交客户：生命周期落地/续约，或销售阶段成交签约 */
function isWonCustomer(r: Record<string, unknown>): boolean {
  return (
    ['落地', '续约'].includes(String(r.lifecycle_stage || '')) ||
    r.stage === '成交签约'
  );
}

/** 不再计入跟进/预警的客户：已成交 + 搁置流失 */
function isWonOrClosedCustomer(r: Record<string, unknown>): boolean {
  return isWonCustomer(r) || r.stage === '搁置流失';
}

/** 跟进已逾期：有下次跟进时间且早于 today（YYYY-MM-DD），且未成交/未搁置 */
function isOverdueCustomer(r: Record<string, unknown>, today: string): boolean {
  return (
    !!r.next_follow_up_at &&
    String(r.next_follow_up_at).slice(0, 10) < today &&
    !isWonOrClosedCustomer(r)
  );
}

function rowToProject(row: Record<string, unknown>) {
  return {
    ...row,
    attachments: parseJsonArray(row.attachments),
    task_list: parseJsonArray(row.task_list),
    proposal_ids: parseJsonArray(row.proposal_ids),
  };
}

function rowToProposal(row: Record<string, unknown>) {
  return { ...row, tags: parseJsonArray(row.tags) };
}

// ---------------------------------------------------------------------------
// CRM 客户
// ---------------------------------------------------------------------------
// 公海/私海模型（不改表结构）：tags 含「公海」标记 = 公海客户（全员可见可认领），
// 无标记 = 私海（admin 可见全部，member 仅见自己）。

const PUBLIC_POOL_TAG = '公海';

/** SQL 片段：tags（JSON 文本）包含公海标记 */
const POOL_PUBLIC_SQL = `'%${PUBLIC_POOL_TAG}%'`;

function isInPublicPool(row: Record<string, unknown>): boolean {
  return parseJsonArray(row.tags).includes(PUBLIC_POOL_TAG);
}

/** 过滤 tags 中的池标记后再返回业务标签 */
function rowToCustomerWithPool(
  row: Record<string, unknown>,
): Record<string, unknown> & { pool: 'public' | 'private' } {
  const tags = parseJsonArray(row.tags).filter((t) => t !== PUBLIC_POOL_TAG);
  return {
    ...rowToCustomer(row),
    tags,
    pool: isInPublicPool(row) ? 'public' : 'private',
  };
}

const CUSTOMER_FIELDS = [
  'name',
  'company_type',
  'industry',
  'region',
  'contact_name',
  'contact_title',
  'contact_phone',
  'source',
  'stage',
  'intent_product',
  'budget_estimate',
  'key_requirements',
  'follow_up_records',
  'next_follow_up_at',
  'tags',
  'attachments',
  'is_demo',
  // 360° 全景档案扩展
  'business_profile',
  'risk_notes_360',
  'competitor_info',
  'intent_level',
  'lifecycle_stage',
] as const;

/** 对象数组字段（决策链 / 沟通纪要 / 阶段时序）— 存 JSON 字符串 */
const CUSTOMER_JSON_FIELDS = [
  'decision_chain',
  'comm_records',
  'stage_history',
] as const;

// 首次访问自动注入演示种子数据 —— 2026-09-11 停用：演示数据已按拍板清空，
// 避免真实使用期表为空时自动再生演示数据。保留函数壳以免改动各调用点。
function ensureDemoSeeded(_userId: string) {}

business.get('/crm/customers', (c) => {
  const user = c.get('user') as AuthUser;
  const q = (c.req.query('q') || '').trim();
  const stage = c.req.query('stage') || '';
  const pool = c.req.query('pool') || ''; // public | private
  const trashed = c.req.query('trashed') === '1'; // 回收站视图：仅软删客户
  ensureDemoSeeded(user.id);
  const db = getDb();
  // 可见性：admin = 全部公海 + 所有用户私海；member = 全部公海 + 自己私海
  //         + 组织共享池（P0-10：org_shared=1 且同 org 且组织共享开关开）
  // 【2026-10-23 用户拍板】org_owner/org_manager（公司管理账号）= 本 org 全部客户
  //         （含成员私有客户——"公司管理账号都能看"；与 loadVisibleCustomer 第⑤条同步）
  const orgCtx = resolveUserOrg(user.id);
  let orgSharedSql = '';
  const orgSharedParams: unknown[] = [];
  if (orgCtx) {
    const sharing = db
      .prepare('SELECT crm_sharing_enabled FROM client_orgs WHERE id = ?')
      .get(orgCtx.org_id) as { crm_sharing_enabled: number } | undefined;
    if (sharing && sharing.crm_sharing_enabled === 1) {
      orgSharedSql = ` OR (org_shared = 1 AND owner_user_id IN (SELECT id FROM users WHERE org_id = ?))`;
      orgSharedParams.push(orgCtx.org_id);
    }
  }
  // 组织管理视角：org_owner/org_manager 全量本 org（无 tags/owner 限制）
  let orgManagerSql = '';
  const orgManagerParams: unknown[] = [];
  if (orgCtx && (orgCtx.org_role === 'org_owner' || orgCtx.org_role === 'org_manager')) {
    orgManagerSql = ` OR owner_user_id IN (SELECT id FROM users WHERE org_id = ?)`;
    orgManagerParams.push(orgCtx.org_id);
  }
  const visibility =
    user.role === 'admin'
      ? ''
      : `AND (tags LIKE ${POOL_PUBLIC_SQL} OR owner_user_id = ?${orgSharedSql}${orgManagerSql})`;
  const visParams: unknown[] =
    user.role === 'admin' ? [] : [user.id, ...orgSharedParams, ...orgManagerParams];
  // 删除态：普通视图排除软删；回收站视图仅软删（且仅本人/管理员可见范围内的）
  const deletedCond = trashed ? 'deleted_at IS NOT NULL' : 'deleted_at IS NULL';
  // 安全上限：前端本地筛选依赖全量，1000 条封顶防失控（超出部分提示分批过滤）
  const LIMIT_SQL = 'LIMIT 1000';
  let rows: Record<string, unknown>[];
  if (q || stage || pool) {
    rows = db
      .prepare(
        `SELECT * FROM crm_customers WHERE 1=1 AND ${deletedCond} ${visibility}
        ${stage ? 'AND stage = ?' : ''}
        ${pool ? `AND tags ${pool === 'public' ? 'LIKE' : 'NOT LIKE'} ${POOL_PUBLIC_SQL}` : ''}
        ${q ? 'AND (name LIKE ? OR contact_name LIKE ? OR industry LIKE ? OR region LIKE ?)' : ''}
       ORDER BY updated_at DESC ${LIMIT_SQL}`,
      )
      .all(
        ...visParams,
        ...(stage ? [stage] : []),
        ...(q ? [`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`] : []),
      ) as Record<string, unknown>[];
  } else {
    rows = db
      .prepare(
        `SELECT * FROM crm_customers WHERE 1=1 AND ${deletedCond} ${visibility} ORDER BY updated_at DESC ${LIMIT_SQL}`,
      )
      .all(...visParams) as Record<string, unknown>[];
  }
  // 归属人显示名：admin 全量视图需要区分客户在谁名下（普通用户只看公海+自己，附带无碍）
  const ownerIds = Array.from(
    new Set(
      rows
        .map((r) =>
          String((r as { owner_user_id?: string }).owner_user_id || ''),
        )
        .filter(Boolean),
    ),
  );
  const ownerNameById = new Map(
    ownerIds.length
      ? (
          db
            .prepare(
              `SELECT id, COALESCE(NULLIF(display_name, ''), username) AS owner_name
             FROM users WHERE id IN (${ownerIds.map(() => '?').join(',')})`,
            )
            .all(...ownerIds) as Array<{ id: string; owner_name: string }>
        ).map((u) => [u.id, u.owner_name])
      : [],
  );
  const customers = rows.map(
    (
      r,
    ): Record<string, unknown> & {
      pool: 'public' | 'private';
      owner_name: string;
    } => ({
      ...rowToCustomerWithPool(r),
      owner_name:
        ownerNameById.get(
          String((r as { owner_user_id?: string }).owner_user_id || ''),
        ) || '',
    }),
  );
  // 看板指标（按可见范围统计；可见性已由 SQL 过滤，此为防御性二次过滤）
  const today = now().slice(0, 10);
  const scope = (r: Record<string, unknown> & { pool?: string }) =>
    user.role === 'admin' ||
    r.owner_user_id === user.id ||
    r.pool === 'public' ||
    Number(r.org_shared || 0) === 1;
  const visible = customers.filter(scope);
  const stats = {
    publicTotal: visible.filter((r) => r.pool === 'public').length,
    privateTotal: visible.filter((r) => r.pool === 'private').length,
    newLeads: visible.filter(
      (r) => (r.lifecycle_stage || '线索') === '线索' || r.stage === '初步接触',
    ).length,
    pendingFollowUp: visible.filter(
      (r) => !!r.next_follow_up_at && !isOverdueCustomer(r, today),
    ).length,
    intentCustomers: visible.filter((r) =>
      ['意向', '方案', '洽谈'].includes(String(r.lifecycle_stage || '')),
    ).length,
    wonCustomers: visible.filter((r) => isWonCustomer(r)).length,
    overdueWarnings: visible.filter((r) => isOverdueCustomer(r, today)).length,
  };
  // 回收站视图不产出经营指标（被删客户不应计入任何统计）
  if (trashed) {
    return c.json({ customers: rows.map(rowToCustomerWithPool), stats: null });
  }
  return c.json({ customers, stats });
});

business.post('/crm/customers', async (c) => {
  const user = c.get('user') as AuthUser;
  // 员工也可新建客户：归属自己（默认私海），后续可释放回公海
  const body = await c.req.json();
  if (!body?.name) return c.json({ error: '客户名称必填' }, 400);
  // P0-9②：免费版 CRM 50 客户上限（按组织维度计数）
  {
    const ctx = resolveUserOrg(user.id);
    if (ctx) {
      const limit = crmCustomerLimitOf(ctx.plan);
      if (limit !== -1) {
        const count = (
          getDb()
            .prepare(
              `SELECT COUNT(*) AS n FROM crm_customers c
               JOIN users u ON u.id = c.owner_user_id
               WHERE c.deleted_at IS NULL AND u.org_id = ?`,
            )
            .get(ctx.org_id) as { n: number }
        ).n;
        if (count >= limit) {
          return c.json(
            {
              error: `免费体验版最多可管理 ${limit} 个客户，升级标准版后客户数量不限`,
            },
            403,
          );
        }
      }
    }
  }
  const id = randomUUID();
  const db = getDb();
  db.prepare(
    `INSERT INTO crm_customers (
      id, owner_user_id, name, company_type, industry, region,
      contact_name, contact_title, contact_phone, source, stage,
      intent_product, budget_estimate, key_requirements,
      follow_up_records, next_follow_up_at, tags, attachments, is_demo,
      business_profile, risk_notes_360, competitor_info,
      intent_level, deal_probability, lifecycle_stage,
      created_at, updated_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    id,
    user.id,
    String(body.name),
    body.company_type || '其他',
    body.industry || '',
    body.region || '',
    body.contact_name || '',
    body.contact_title || '',
    body.contact_phone || '',
    body.source || '',
    body.stage || '初步接触',
    body.intent_product || 'AI智能体部署',
    body.budget_estimate || '',
    body.key_requirements || '',
    body.follow_up_records || '',
    body.next_follow_up_at || '',
    JSON.stringify(parseJsonArray(body.tags)),
    JSON.stringify(parseJsonArray(body.attachments)),
    body.is_demo ? 1 : 0,
    body.business_profile || '',
    body.risk_notes_360 || '',
    body.competitor_info || '',
    body.intent_level || '中',
    Math.max(0, Math.min(100, Number(body.deal_probability ?? 50))),
    body.lifecycle_stage || '线索',
    now(),
    now(),
  );
  const row = db
    .prepare('SELECT * FROM crm_customers WHERE id = ?')
    .get(id) as Record<string, unknown>;
  return c.json({ customer: rowToCustomer(row) }, 201);
});

business.get('/crm/customers/:id', (c) => {
  const user = c.get('user') as AuthUser;
  const row = getDb()
    .prepare('SELECT * FROM crm_customers WHERE id = ?')
    .get(c.req.param('id')) as Record<string, unknown> | undefined;
  if (!row) return c.json({ error: '客户不存在' }, 404);
  // 可见性：公海全员可见；私海 admin 全见、member 仅自己；组织共享池同 org 可见
  let orgSharedVisible = false;
  if (Number(row.org_shared || 0) === 1) {
    const ctx = resolveUserOrg(user.id);
    if (ctx) {
      const ownerOrg = getDb()
        .prepare('SELECT org_id FROM users WHERE id = ?')
        .get(String(row.owner_user_id)) as
        | { org_id: string | null }
        | undefined;
      const sharing = getDb()
        .prepare('SELECT crm_sharing_enabled FROM client_orgs WHERE id = ?')
        .get(ctx.org_id) as { crm_sharing_enabled: number } | undefined;
      orgSharedVisible =
        !!ownerOrg &&
        ownerOrg.org_id === ctx.org_id &&
        !!sharing &&
        sharing.crm_sharing_enabled === 1;
    }
  }
  const allowed =
    isInPublicPool(row) ||
    user.role === 'admin' ||
    row.owner_user_id === user.id ||
    orgSharedVisible;
  if (!allowed) return c.json({ error: '客户不存在' }, 404);
  return c.json({ customer: rowToCustomerWithPool(row) });
});

// ── 公海/私海操作 ──────────────────────────────────────────────────────────

/** 重写 tags（保留/移除公海标记），同时刷新归属与公海回收时钟 */
function setCustomerPool(
  db: ReturnType<typeof getDb>,
  id: string,
  toPublic: boolean,
  newOwnerId?: string,
): Record<string, unknown> | null {
  const row = db.prepare('SELECT * FROM crm_customers WHERE id = ?').get(id) as
    | Record<string, unknown>
    | undefined;
  // 软删客户不可认领/释放/转移
  if (!row || row.deleted_at) return null;
  const tags = parseJsonArray(row.tags).filter((t) => t !== PUBLIC_POOL_TAG);
  if (toPublic) tags.push(PUBLIC_POOL_TAG);
  const ownerId = newOwnerId || String(row.owner_user_id);
  // 认领进私海：记录认领时间并按新 owner 的公海策略物化预计回收时间（回收依据）；
  // 退回公海：清空认领时钟、刷新入池时间
  const claimedAt = toPublic ? null : now();
  const expectedRecycleAt = toPublic ? null : computeExpectedRecycleAt(ownerId);
  const poolEnteredAt = toPublic ? now() : null;
  db.prepare(
    'UPDATE crm_customers SET tags = ?, owner_user_id = ?, claimed_at = ?, expected_recycle_at = ?, pool_entered_at = ?, updated_at = ? WHERE id = ?',
  ).run(
    JSON.stringify(tags),
    ownerId,
    claimedAt,
    expectedRecycleAt,
    poolEnteredAt,
    now(),
    id,
  );
  return db
    .prepare('SELECT * FROM crm_customers WHERE id = ?')
    .get(id) as Record<string, unknown>;
}

// 认领：公海 → 自己私海（member/admin 均可）
business.post('/crm/customers/:id/claim', (c) => {
  const user = c.get('user') as AuthUser;
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM crm_customers WHERE id = ?')
    .get(c.req.param('id')) as Record<string, unknown> | undefined;
  if (!row || !isInPublicPool(row)) {
    return c.json({ error: '公海客户不存在或已被认领' }, 404);
  }
  const updated = setCustomerPool(db, c.req.param('id'), false, user.id);
  if (!updated) return c.json({ error: '客户不存在或已被删除' }, 404);
  return c.json({ customer: rowToCustomerWithPool(updated) });
});

// 释放：私海 → 公海（仅 owner 或 admin）
business.post('/crm/customers/:id/release', (c) => {
  const user = c.get('user') as AuthUser;
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM crm_customers WHERE id = ?')
    .get(c.req.param('id')) as Record<string, unknown> | undefined;
  if (!row || isInPublicPool(row))
    return c.json({ error: '客户已在公海' }, 400);
  if (row.owner_user_id !== user.id && user.role !== 'admin') {
    return c.json({ error: '无权操作他人私海客户' }, 403);
  }
  const updated = setCustomerPool(db, c.req.param('id'), true);
  if (!updated) return c.json({ error: '客户不存在或已被删除' }, 404);
  return c.json({ customer: rowToCustomerWithPool(updated) });
});

// 转移：admin 将客户分配给指定用户（转入其私海）
business.post('/crm/customers/:id/assign', async (c) => {
  const user = c.get('user') as AuthUser;
  if (user.role !== 'admin')
    return c.json({ error: '仅管理员可分配客户' }, 403);
  const body = await c.req.json();
  const targetUserId = String(body?.user_id || '');
  if (!targetUserId) return c.json({ error: '缺少目标用户 user_id' }, 400);
  const db = getDb();
  const target = db
    .prepare('SELECT id FROM users WHERE id = ?')
    .get(targetUserId);
  if (!target) return c.json({ error: '目标用户不存在' }, 404);
  const updated = setCustomerPool(db, c.req.param('id'), false, targetUserId);
  if (!updated) return c.json({ error: '客户不存在' }, 404);
  return c.json({ customer: rowToCustomerWithPool(updated) });
});

business.put('/crm/customers/:id', async (c) => {
  const user = c.get('user') as AuthUser;
  const body = await c.req.json();
  const db = getDb();
  const existing = db
    .prepare('SELECT * FROM crm_customers WHERE id = ?')
    .get(c.req.param('id')) as Record<string, unknown> | undefined;
  if (!existing) return c.json({ error: '客户不存在' }, 404);
  if (existing.deleted_at)
    return c.json({ error: '客户已删除，请先恢复' }, 404);
  // 可编辑：admin 任意客户；员工仅自己的客户（含自己释放到公海的）
  const canEdit =
    user.role === 'admin' || String(existing.owner_user_id) === user.id;
  if (!canEdit)
    return c.json({ error: '无权编辑该客户（仅本人或管理员可操作）' }, 403);

  const merged: Record<string, unknown> = { ...existing };
  for (const field of CUSTOMER_FIELDS) {
    if (body[field] !== undefined) merged[field] = body[field];
  }
  // 360° JSON 字段（决策链/沟通纪要）：现在允许编辑与回写（此前仅演示数据能写入）
  for (const field of CUSTOMER_JSON_FIELDS) {
    if (body[field] !== undefined) merged[field] = body[field];
  }
  // 生命周期阶段变更时追加流转时序
  const stageChanged =
    body.lifecycle_stage !== undefined &&
    String(body.lifecycle_stage) !== String(existing.lifecycle_stage ?? '线索');
  const history = parseJsonObjectArray(existing.stage_history);
  if (stageChanged) {
    history.push({
      stage: String(body.lifecycle_stage),
      at: now(),
      note: body.stage_change_note || '',
    });
    merged.stage_history = history;
  }
  db.prepare(
    `UPDATE crm_customers SET name=?, company_type=?, industry=?, region=?,
      contact_name=?, contact_title=?, contact_phone=?, source=?, stage=?,
      intent_product=?, budget_estimate=?, key_requirements=?,
      follow_up_records=?, next_follow_up_at=?, tags=?, attachments=?,
      is_demo=?,
      business_profile=?, risk_notes_360=?, competitor_info=?,
      decision_chain=?, comm_records=?,
      intent_level=?, deal_probability=?, lifecycle_stage=?, stage_history=?,
      updated_at=? WHERE id=?`,
  ).run(
    String(merged.name),
    String(merged.company_type ?? '其他'),
    String(merged.industry ?? ''),
    String(merged.region ?? ''),
    String(merged.contact_name ?? ''),
    String(merged.contact_title ?? ''),
    String(merged.contact_phone ?? ''),
    String(merged.source ?? ''),
    String(merged.stage ?? '初步接触'),
    String(merged.intent_product ?? 'AI智能体部署'),
    String(merged.budget_estimate ?? ''),
    String(merged.key_requirements ?? ''),
    String(merged.follow_up_records ?? ''),
    String(merged.next_follow_up_at ?? ''),
    JSON.stringify(parseJsonArray(merged.tags)),
    JSON.stringify(parseJsonArray(merged.attachments)),
    merged.is_demo ? 1 : 0,
    String(merged.business_profile ?? ''),
    String(merged.risk_notes_360 ?? ''),
    String(merged.competitor_info ?? ''),
    JSON.stringify(parseJsonObjectArray(merged.decision_chain)),
    JSON.stringify(parseJsonObjectArray(merged.comm_records)),
    String(merged.intent_level ?? '中'),
    Math.max(0, Math.min(100, Number(merged.deal_probability ?? 50))),
    String(merged.lifecycle_stage ?? '线索'),
    JSON.stringify(parseJsonObjectArray(merged.stage_history)),
    now(),
    c.req.param('id'),
  );
  const row = db
    .prepare('SELECT * FROM crm_customers WHERE id = ?')
    .get(c.req.param('id')) as Record<string, unknown>;
  return c.json({ customer: rowToCustomer(row) });
});

business.delete('/crm/customers/:id', (c) => {
  const user = c.get('user') as AuthUser;
  const db = getDb();
  const existing = db
    .prepare('SELECT * FROM crm_customers WHERE id = ?')
    .get(c.req.param('id')) as Record<string, unknown> | undefined;
  if (!existing) return c.json({ error: '客户不存在' }, 404);
  if (existing.deleted_at) return c.json({ error: '客户已删除' }, 400);
  // 可删除：admin 任意客户；员工仅自己的客户
  const canDelete =
    user.role === 'admin' || String(existing.owner_user_id) === user.id;
  if (!canDelete)
    return c.json({ error: '无权删除该客户（仅本人或管理员可操作）' }, 403);
  // 软删除：保留数据与项目/方案引用，可从回收站恢复（不再物理删除）
  const ts = now();
  db.prepare(
    'UPDATE crm_customers SET deleted_at = ?, updated_at = ? WHERE id = ?',
  ).run(ts, ts, c.req.param('id'));
  return c.json({ ok: true });
});

// 恢复：软删客户还原（admin 或原 owner）
business.post('/crm/customers/:id/restore', (c) => {
  const user = c.get('user') as AuthUser;
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM crm_customers WHERE id = ?')
    .get(c.req.param('id')) as Record<string, unknown> | undefined;
  if (!row || !row.deleted_at)
    return c.json({ error: '客户未删除或不存在' }, 404);
  if (row.owner_user_id !== user.id && user.role !== 'admin') {
    return c.json({ error: '无权恢复该客户（仅本人或管理员可操作）' }, 403);
  }
  db.prepare(
    'UPDATE crm_customers SET deleted_at = NULL, updated_at = ? WHERE id = ?',
  ).run(now(), c.req.param('id'));
  const updated = db
    .prepare('SELECT * FROM crm_customers WHERE id = ?')
    .get(c.req.param('id')) as Record<string, unknown>;
  return c.json({ customer: rowToCustomerWithPool(updated) });
});

// ---------------------------------------------------------------------------
// 项目管理
// ---------------------------------------------------------------------------

const PROJECT_FIELDS = [
  'name',
  'customer_id',
  'stage',
  'owner_person',
  'plan_start',
  'plan_end',
  'deliverables',
  'status',
  'acceptance_milestones',
  'risk_notes',
  'attachments',
  'task_list',
  'proposal_ids',
  'is_demo',
] as const;

business.get('/projects', (c) => {
  const user = c.get('user') as AuthUser;
  const q = (c.req.query('q') || '').trim();
  const status = c.req.query('status') || '';
  // 管理员可见全部项目（只读）——「派了什么活、底下完成得怎么样」对老板可见；
  // 普通用户仍只见自己的项目。
  const seeAll = user.role === 'admin';
  const ownerCond = seeAll ? '' : 'WHERE owner_user_id = ?';
  const db = getDb();
  let rows: Record<string, unknown>[];
  if (q || status) {
    rows = db
      .prepare(
        `SELECT * FROM biz_projects ${ownerCond} ${ownerCond ? 'AND' : 'WHERE'}
        ${status ? 'status = ?' : ''}
        ${status && q ? 'AND' : ''}
        ${q ? '(name LIKE ? OR owner_person LIKE ?)' : ''}
       ORDER BY updated_at DESC`,
      )
      .all(
        ...(status && q
          ? [...(seeAll ? [] : [user.id]), status, `%${q}%`, `%${q}%`]
          : status
            ? [...(seeAll ? [] : [user.id]), status]
            : q
              ? [...(seeAll ? [] : [user.id]), `%${q}%`, `%${q}%`]
              : [user.id]),
      ) as Record<string, unknown>[];
  } else {
    rows = db
      .prepare(
        `SELECT * FROM biz_projects ${ownerCond} ORDER BY updated_at DESC`,
      )
      .all(...(seeAll ? [] : [user.id])) as Record<string, unknown>[];
  }
  // 附带客户名称，便于前端展示关联（管理员全量视图跨归属人解析）
  const customers = seeAll
    ? db
        .prepare('SELECT id, name FROM crm_customers WHERE deleted_at IS NULL')
        .all()
    : db
        .prepare('SELECT id, name FROM crm_customers WHERE owner_user_id = ?')
        .all(user.id);
  const nameById = new Map(
    (customers as Array<{ id: string; name: string }>).map((cu) => [
      cu.id,
      cu.name,
    ]),
  );
  // 归属人显示名（管理员视图区分项目在谁名下）
  const ownerIds = Array.from(
    new Set(rows.map((r) => String(r.owner_user_id || '')).filter(Boolean)),
  );
  const ownerNameById = new Map(
    ownerIds.length
      ? (
          db
            .prepare(
              `SELECT id, COALESCE(NULLIF(display_name, ''), username) AS owner_name
             FROM users WHERE id IN (${ownerIds.map(() => '?').join(',')})`,
            )
            .all(...ownerIds) as Array<{ id: string; owner_name: string }>
        ).map((u) => [u.id, u.owner_name])
      : [],
  );
  // 项目维度待办统计：列表上直接看「这单派了几项活、完成几项」
  const projectIds = rows.map((r) => String(r.id));
  const todoStats = new Map<
    string,
    { open: number; done: number; total: number }
  >();
  if (projectIds.length) {
    const statRows = db
      .prepare(
        `SELECT ref_id, COUNT(*) AS total,
        SUM(CASE WHEN status IN ('done','approved') THEN 1 ELSE 0 END) AS done
      FROM biz_todos
      WHERE source_module = 'project'
        AND ref_id IN (${projectIds.map(() => '?').join(',')})
       GROUP BY ref_id`,
      )
      .all(...projectIds) as Array<{
      ref_id: string;
      total: number;
      done: number;
    }>;
    for (const s of statRows) {
      const total = Number(s.total) || 0;
      const done = Number(s.done) || 0;
      todoStats.set(String(s.ref_id), { total, done, open: total - done });
    }
  }
  return c.json({
    projects: rows.map((row) => ({
      ...rowToProject(row),
      customer_name: row.customer_id
        ? nameById.get(String(row.customer_id)) || null
        : null,
      owner_name: ownerNameById.get(String(row.owner_user_id || '')) || '',
      todo_total: todoStats.get(String(row.id))?.total || 0,
      todo_open: todoStats.get(String(row.id))?.open || 0,
    })),
    scope: seeAll ? 'all' : 'mine',
  });
});

business.post('/projects', async (c) => {
  const user = c.get('user') as AuthUser;
  const body = await c.req.json();
  if (!body?.name) return c.json({ error: '项目名称必填' }, 400);
  const id = randomUUID();
  const db = getDb();
  db.prepare(
    `INSERT INTO biz_projects (
      id, owner_user_id, name, customer_id, stage, owner_person,
      plan_start, plan_end, deliverables, status, acceptance_milestones,
      risk_notes, attachments, task_list, proposal_ids, is_demo,
      created_at, updated_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    id,
    user.id,
    String(body.name),
    body.customer_id || null,
    body.stage || '启动准备',
    body.owner_person || '',
    body.plan_start || '',
    body.plan_end || '',
    body.deliverables || '',
    body.status || '进行中',
    body.acceptance_milestones || '',
    body.risk_notes || '',
    JSON.stringify(parseJsonArray(body.attachments)),
    JSON.stringify(parseJsonArray(body.task_list)),
    JSON.stringify(parseJsonArray(body.proposal_ids)),
    body.is_demo ? 1 : 0,
    now(),
    now(),
  );
  const row = db
    .prepare('SELECT * FROM biz_projects WHERE id = ?')
    .get(id) as Record<string, unknown>;
  return c.json({ project: rowToProject(row) }, 201);
});

business.get('/projects/:id', (c) => {
  const user = c.get('user') as AuthUser;
  const db = getDb();
  // 管理员只读可见全部项目；普通用户仍限本人
  const row = (
    user.role === 'admin'
      ? db
          .prepare('SELECT * FROM biz_projects WHERE id = ?')
          .get(c.req.param('id'))
      : db
          .prepare(
            'SELECT * FROM biz_projects WHERE id = ? AND owner_user_id = ?',
          )
          .get(c.req.param('id'), user.id)
  ) as Record<string, unknown> | undefined;
  if (!row) return c.json({ error: '项目不存在' }, 404);
  const ownerName = row.owner_user_id
    ? (
        db
          .prepare(
            `SELECT COALESCE(NULLIF(display_name, ''), username) AS owner_name
           FROM users WHERE id = ?`,
          )
          .get(row.owner_user_id) as { owner_name?: string } | undefined
      )?.owner_name || ''
    : '';
  return c.json({ project: { ...rowToProject(row), owner_name: ownerName } });
});

/** 项目名下待办聚合：立项拆活的「安排了什么、干得怎么样」一站式视图 */
business.get('/projects/:id/todos', (c) => {
  const user = c.get('user') as AuthUser;
  const db = getDb();
  // 与项目详情同一访问边界：admin 全部可读，普通用户限本人项目
  const proj = (
    user.role === 'admin'
      ? db
          .prepare('SELECT id FROM biz_projects WHERE id = ?')
          .get(c.req.param('id'))
      : db
          .prepare(
            'SELECT id FROM biz_projects WHERE id = ? AND owner_user_id = ?',
          )
          .get(c.req.param('id'), user.id)
  ) as { id: string } | undefined;
  if (!proj) return c.json({ error: '项目不存在' }, 404);
  const rows = db
    .prepare(
      `SELECT * FROM biz_todos WHERE source_module = 'project' AND ref_id = ?
     ORDER BY CASE status WHEN 'open' THEN 0 ELSE 1 END, due_at ASC, created_at DESC`,
    )
    .all(proj.id) as Record<string, unknown>[];
  const involvedIds = Array.from(
    new Set(
      rows
        .flatMap((r) => [
          String(r.owner_user_id || ''),
          String(r.created_by || ''),
        ])
        .filter(Boolean),
    ),
  );
  const nameById = new Map(
    involvedIds.length
      ? (
          db
            .prepare(
              `SELECT id, COALESCE(NULLIF(display_name, ''), username) AS name
             FROM users WHERE id IN (${involvedIds.map(() => '?').join(',')})`,
            )
            .all(...involvedIds) as Array<{ id: string; name: string }>
        ).map((u) => [u.id, u.name])
      : [],
  );
  const todos = rows.map((r) => ({
    ...todoWithRefName(r),
    owner_name: nameById.get(String(r.owner_user_id || '')) || '',
    creator_name: nameById.get(String(r.created_by || '')) || '',
    overdue:
      Boolean(r.due_at) &&
      String(r.due_at) < now() &&
      String(r.status) === 'open',
  }));
  const done = rows.filter(
    (r) => String(r.status) === 'done' || String(r.status) === 'approved',
  ).length;
  const overdueCount = rows.filter(
    (r) =>
      Boolean(r.due_at) &&
      String(r.due_at) < now() &&
      String(r.status) === 'open',
  ).length;
  return c.json({
    todos,
    stats: {
      total: todos.length,
      done,
      open: todos.length - done,
      overdue: overdueCount,
    },
  });
});

business.put('/projects/:id', async (c) => {
  const user = c.get('user') as AuthUser;
  const body = await c.req.json();
  const db = getDb();
  const existing = db
    .prepare('SELECT * FROM biz_projects WHERE id = ? AND owner_user_id = ?')
    .get(c.req.param('id'), user.id) as Record<string, unknown> | undefined;
  if (!existing) return c.json({ error: '项目不存在' }, 404);

  const merged: Record<string, unknown> = { ...existing };
  for (const field of PROJECT_FIELDS) {
    if (body[field] !== undefined) merged[field] = body[field];
  }
  db.prepare(
    `UPDATE biz_projects SET name=?, customer_id=?, stage=?, owner_person=?,
      plan_start=?, plan_end=?, deliverables=?, status=?,
      acceptance_milestones=?, risk_notes=?, attachments=?, task_list=?,
      proposal_ids=?, is_demo=?, updated_at=? WHERE id=? AND owner_user_id=?`,
  ).run(
    String(merged.name),
    (merged.customer_id as string) || null,
    String(merged.stage ?? '启动准备'),
    String(merged.owner_person ?? ''),
    String(merged.plan_start ?? ''),
    String(merged.plan_end ?? ''),
    String(merged.deliverables ?? ''),
    String(merged.status ?? '进行中'),
    String(merged.acceptance_milestones ?? ''),
    String(merged.risk_notes ?? ''),
    JSON.stringify(parseJsonArray(merged.attachments)),
    JSON.stringify(parseJsonArray(merged.task_list)),
    JSON.stringify(parseJsonArray(merged.proposal_ids)),
    merged.is_demo ? 1 : 0,
    now(),
    c.req.param('id'),
    user.id,
  );
  const row = db
    .prepare('SELECT * FROM biz_projects WHERE id = ?')
    .get(c.req.param('id')) as Record<string, unknown>;
  return c.json({ project: rowToProject(row) });
});

business.delete('/projects/:id', (c) => {
  const user = c.get('user') as AuthUser;
  const db = getDb();
  const result = db
    .prepare('DELETE FROM biz_projects WHERE id = ? AND owner_user_id = ?')
    .run(c.req.param('id'), user.id);
  if (result.changes === 0) return c.json({ error: '项目不存在' }, 404);
  db.prepare(
    'UPDATE biz_proposals SET related_project_id = NULL WHERE related_project_id = ? AND owner_user_id = ?',
  ).run(c.req.param('id'), user.id);
  return c.json({ ok: true });
});

// ---------------------------------------------------------------------------
// 方案库
// ---------------------------------------------------------------------------

const PROPOSAL_FIELDS = [
  'name',
  'industry',
  'customer_type',
  'version',
  'content',
  'quote',
  'tags',
  'related_project_id',
  'related_customer_id',
  'file_path',
  'is_demo',
] as const;

business.get('/proposals', (c) => {
  const user = c.get('user') as AuthUser;
  const q = (c.req.query('q') || '').trim();
  const industry = c.req.query('industry') || '';
  const db = getDb();
  let rows: Record<string, unknown>[];
  if (q || industry) {
    rows = db
      .prepare(
        `SELECT * FROM biz_proposals WHERE owner_user_id = ?
        ${industry ? 'AND industry = ?' : ''}
        ${q ? 'AND (name LIKE ? OR content LIKE ? OR tags LIKE ?)' : ''}
       ORDER BY updated_at DESC`,
      )
      .all(
        ...(industry && q
          ? [user.id, industry, `%${q}%`, `%${q}%`, `%${q}%`]
          : industry
            ? [user.id, industry]
            : q
              ? [user.id, `%${q}%`, `%${q}%`, `%${q}%`]
              : [user.id]),
      ) as Record<string, unknown>[];
  } else {
    rows = db
      .prepare(
        'SELECT * FROM biz_proposals WHERE owner_user_id = ? ORDER BY updated_at DESC',
      )
      .all(user.id) as Record<string, unknown>[];
  }
  return c.json({ proposals: rows.map(rowToProposal) });
});

business.post('/proposals', async (c) => {
  const user = c.get('user') as AuthUser;
  const body = await c.req.json();
  if (!body?.name) return c.json({ error: '方案名称必填' }, 400);
  const id = randomUUID();
  const db = getDb();
  db.prepare(
    `INSERT INTO biz_proposals (
      id, owner_user_id, name, industry, customer_type, version,
      content, quote, tags, related_project_id, related_customer_id,
      file_path, is_demo, created_at, updated_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    id,
    user.id,
    String(body.name),
    body.industry || '',
    body.customer_type || '',
    body.version || 'V1.0',
    body.content || '',
    body.quote || '',
    JSON.stringify(parseJsonArray(body.tags)),
    body.related_project_id || null,
    body.related_customer_id || null,
    body.file_path || '',
    body.is_demo ? 1 : 0,
    now(),
    now(),
  );
  const row = db
    .prepare('SELECT * FROM biz_proposals WHERE id = ?')
    .get(id) as Record<string, unknown>;
  return c.json({ proposal: rowToProposal(row) }, 201);
});

business.get('/proposals/:id', (c) => {
  const user = c.get('user') as AuthUser;
  const row = getDb()
    .prepare('SELECT * FROM biz_proposals WHERE id = ? AND owner_user_id = ?')
    .get(c.req.param('id'), user.id) as Record<string, unknown> | undefined;
  if (!row) return c.json({ error: '方案不存在' }, 404);
  return c.json({ proposal: rowToProposal(row) });
});

business.put('/proposals/:id', async (c) => {
  const user = c.get('user') as AuthUser;
  const body = await c.req.json();
  const db = getDb();
  const existing = db
    .prepare('SELECT * FROM biz_proposals WHERE id = ? AND owner_user_id = ?')
    .get(c.req.param('id'), user.id) as Record<string, unknown> | undefined;
  if (!existing) return c.json({ error: '方案不存在' }, 404);

  const merged: Record<string, unknown> = { ...existing };
  for (const field of PROPOSAL_FIELDS) {
    if (body[field] !== undefined) merged[field] = body[field];
  }
  db.prepare(
    `UPDATE biz_proposals SET name=?, industry=?, customer_type=?, version=?,
      content=?, quote=?, tags=?, related_project_id=?, related_customer_id=?,
      file_path=?, is_demo=?, updated_at=? WHERE id=? AND owner_user_id=?`,
  ).run(
    String(merged.name),
    String(merged.industry ?? ''),
    String(merged.customer_type ?? ''),
    String(merged.version ?? 'V1.0'),
    String(merged.content ?? ''),
    String(merged.quote ?? ''),
    JSON.stringify(parseJsonArray(merged.tags)),
    (merged.related_project_id as string) || null,
    (merged.related_customer_id as string) || null,
    String(merged.file_path ?? ''),
    merged.is_demo ? 1 : 0,
    now(),
    c.req.param('id'),
    user.id,
  );
  const row = db
    .prepare('SELECT * FROM biz_proposals WHERE id = ?')
    .get(c.req.param('id')) as Record<string, unknown>;
  return c.json({ proposal: rowToProposal(row) });
});

business.delete('/proposals/:id', (c) => {
  const user = c.get('user') as AuthUser;
  const result = getDb()
    .prepare('DELETE FROM biz_proposals WHERE id = ? AND owner_user_id = ?')
    .run(c.req.param('id'), user.id);
  if (result.changes === 0) return c.json({ error: '方案不存在' }, 404);
  return c.json({ ok: true });
});

// ---------------------------------------------------------------------------
// 全局数据看板（业务价值视角）
// ---------------------------------------------------------------------------

business.get('/dashboard', (c) => {
  const user = c.get('user') as AuthUser;
  const db = getDb();
  const days = Math.min(
    Math.max(parseInt(c.req.query('days') || '30', 10) || 30, 1),
    365,
  );
  const fromDate = new Date(Date.now() - days * 86_400_000)
    .toISOString()
    .slice(0, 10);

  // 口径与 CRM 页 stats 保持一致（isWonCustomer/isOverdueCustomer）：
  // 高意向 = 意向/方案/洽谈；待跟进 = 未排期 或 已逾期（不含成交/落地/续约/搁置流失）
  const customerStats = db
    .prepare(
      `SELECT
       COUNT(*) AS total,
       SUM(CASE WHEN lifecycle_stage IN ('意向','方案','洽谈') THEN 1 ELSE 0 END) AS high_intent,
       SUM(CASE WHEN lifecycle_stage NOT IN ('落地','续约') AND stage NOT IN ('成交签约','搁置流失') AND (
         next_follow_up_at IS NULL OR next_follow_up_at = '' OR SUBSTR(next_follow_up_at, 1, 10) < :today
       ) THEN 1 ELSE 0 END) AS pending_follow_up
     FROM crm_customers WHERE owner_user_id = :uid`,
    )
    .get({ uid: user.id, today: now().slice(0, 10) }) as Record<string, number>;

  const projectStats = db
    .prepare(
      `SELECT
       COUNT(*) AS total,
       SUM(CASE WHEN status = '已交付' OR stage = '已上线' THEN 1 ELSE 0 END) AS delivered,
       SUM(CASE WHEN status = '进行中' THEN 1 ELSE 0 END) AS ongoing
     FROM biz_projects WHERE owner_user_id = ?`,
    )
    .get(user.id) as Record<string, number>;

  // 智能体运行统计：从 usage_records 汇总逻辑运行数；人工工时按每次运行
  // 平均节省 0.5 小时估算（业务口径，非 token 口径）。
  const agentStats = db
    .prepare(
      `SELECT
       COUNT(DISTINCT event_id) AS run_count
     FROM usage_records
     WHERE user_id = ? AND usage_date >= ? AND event_id IS NOT NULL`,
    )
    .get(user.id, fromDate) as Record<string, number>;

  // 按日聚合最近 N 天的智能体任务量，用于趋势图
  const daily = db
    .prepare(
      `SELECT usage_date AS date, COUNT(DISTINCT event_id) AS runs
     FROM usage_records
     WHERE user_id = ? AND usage_date >= ? AND event_id IS NOT NULL
     GROUP BY usage_date ORDER BY usage_date`,
    )
    .all(user.id, fromDate) as Array<{ date: string; runs: number }>;

  const runCount = agentStats.run_count || 0;

  // 统计来源明细（管理员模式查看；演示模式前端不展示）
  const sources = [
    {
      key: 'crm',
      label: 'CRM 客户数据',
      table: 'crm_customers',
      detail: `共 ${customerStats.total || 0} 条客户记录 · 高意向（意向/方案/洽谈）${customerStats.high_intent || 0} · 待跟进（未排期或逾期）${customerStats.pending_follow_up || 0}`,
    },
    {
      key: 'projects',
      label: '项目管理数据',
      table: 'biz_projects',
      detail: `共 ${projectStats.total || 0} 个项目 · 进行中 ${projectStats.ongoing || 0} · 已交付/上线 ${projectStats.delivered || 0}`,
    },
    {
      key: 'agent',
      label: '智能体运行统计',
      table: 'usage_records / usage_events',
      detail: `${fromDate} 起 ${runCount} 次任务运行 · 节省工时按每次运行平均 0.5 小时估算`,
    },
  ];

  return c.json({
    window: { days, from: fromDate },
    metrics: {
      projectTotal: projectStats.total || 0,
      projectDelivered: projectStats.delivered || 0,
      projectOngoing: projectStats.ongoing || 0,
      customerTotal: customerStats.total || 0,
      pendingFollowUp: customerStats.pending_follow_up || 0,
      highIntent: customerStats.high_intent || 0,
      savedLaborHours: Math.round(runCount * 0.5),
      agentTaskTotal: runCount,
    },
    daily,
    sources,
  });
});

// ---------------------------------------------------------------------------
// 待办事项中心
// ---------------------------------------------------------------------------

const TODO_KINDS = ['work', 'approval', 'notice'] as const;

function rowToTodo(row: Record<string, unknown>) {
  return { ...row };
}

/** 智能排序：紧急置顶 → 高价值客户优先 → 逾期标红（排序靠前）→ 截止时间临近 */
const PRIORITY_WEIGHT: Record<string, number> = {
  urgent: 0,
  high: 1,
  normal: 2,
  low: 3,
};

function todoSortKey(row: Record<string, unknown>): (string | number)[] {
  const priority = PRIORITY_WEIGHT[String(row.priority || 'normal')] ?? 2;
  const highValue = String(row.customer_value || '').includes('高') ? 0 : 1;
  const dueAt = String(row.due_at || '9999');
  const overdue = dueAt < now() ? 0 : 1; // 逾期排前
  return [priority, highValue, overdue, dueAt];
}

function ensureTodoSeeded(_userId: string) {
  // 2026-09-11 停用：演示待办自动补种随演示数据清空一并停用
}

business.get('/todos', (c) => {
  const user = c.get('user') as AuthUser;
  ensureTodoSeeded(user.id);
  const kind = c.req.query('kind') || '';
  const status = c.req.query('status') || 'open';
  // scope: mine=与我相关（我负责的+我派出的）| created=我派出的 | all=全员视图（仅管理员）
  const requested = c.req.query('scope') || 'mine';
  const scope: 'mine' | 'created' | 'all' =
    requested === 'all' && user.role === 'admin'
      ? 'all'
      : requested === 'created'
        ? 'created'
        : 'mine';
  const db = getDb();
  const conds: string[] = [];
  const params: unknown[] = [];
  if (scope === 'created') {
    conds.push('created_by = ?');
    params.push(user.id);
  } else if (scope !== 'all') {
    conds.push('(owner_user_id = ? OR created_by = ?)');
    params.push(user.id, user.id);
  }
  if (kind) {
    conds.push('kind = ?');
    params.push(kind);
  }
  if (status) {
    conds.push('status = ?');
    params.push(status);
  }
  let rows = db
    .prepare(
      `SELECT * FROM biz_todos
      ${conds.length ? `WHERE ${conds.join(' AND ')}` : ''}
     ORDER BY updated_at DESC`,
    )
    .all(...params) as Record<string, unknown>[];
  // 智能排序（见 todoSortKey 规则）
  rows = [...rows].sort((a, b) => {
    const ka = todoSortKey(a);
    const kb = todoSortKey(b);
    for (let i = 0; i < ka.length; i++) {
      if (ka[i] < kb[i]) return -1;
      if (ka[i] > kb[i]) return 1;
    }
    return 0;
  });
  // 负责人/派发人显示名（派活视图要能看出谁的活、谁派的）
  const involvedIds = Array.from(
    new Set(
      rows
        .flatMap((r) => [
          String(r.owner_user_id || ''),
          String(r.created_by || ''),
        ])
        .filter(Boolean),
    ),
  );
  const nameById = new Map(
    involvedIds.length
      ? (
          db
            .prepare(
              `SELECT id, COALESCE(NULLIF(display_name, ''), username) AS owner_name
             FROM users WHERE id IN (${involvedIds.map(() => '?').join(',')})`,
            )
            .all(...involvedIds) as Array<{ id: string; owner_name: string }>
        ).map((u) => [u.id, u.owner_name])
      : [],
  );
  const isOverdue = (r: Record<string, unknown>) =>
    r.due_at ? String(r.due_at) < now() : false;
  // 关联项目名（source_module=project 时 ref_id 指向 biz_projects）
  const projectIds = Array.from(
    new Set(
      rows
        .filter((r) => String(r.source_module || '') === 'project' && r.ref_id)
        .map((r) => String(r.ref_id)),
    ),
  );
  const projectNameById = new Map(
    projectIds.length
      ? (
          db
            .prepare(
              `SELECT id, name FROM biz_projects WHERE id IN (${projectIds.map(() => '?').join(',')})`,
            )
            .all(...projectIds) as Array<{ id: string; name: string }>
        ).map((p) => [p.id, p.name])
      : [],
  );
  return c.json({
    todos: rows.map((r) => ({
      ...rowToTodo(r),
      owner_name: nameById.get(String(r.owner_user_id || '')) || '',
      creator_name: nameById.get(String(r.created_by || '')) || '',
      ref_name:
        String(r.source_module || '') === 'project'
          ? projectNameById.get(String(r.ref_id || '')) || null
          : null,
    })),
    overdueIds: rows.filter(isOverdue).map((r) => String(r.id)),
    scope,
  });
});

/** 内部同事简表：派活/指派下拉用，只暴露 id 与显示名 */
business.get('/colleagues', (c) => {
  const rows = getDb()
    .prepare(
      `SELECT id, username, COALESCE(NULLIF(display_name, ''), username) AS name
     FROM users WHERE deleted_at IS NULL ORDER BY name`,
    )
    .all() as Array<{ id: string; username: string; name: string }>;
  return c.json({ colleagues: rows });
});

/** 单条待办附带关联项目名（与列表视图装饰一致，避免本地合并后丢显示） */
function todoWithRefName(row: Record<string, unknown>) {
  if (String(row.source_module || '') !== 'project' || !row.ref_id) {
    return { ...rowToTodo(row), ref_name: null };
  }
  const p = getDb()
    .prepare('SELECT name FROM biz_projects WHERE id = ?')
    .get(row.ref_id) as { name?: string } | undefined;
  return { ...rowToTodo(row), ref_name: p?.name || null };
}

business.post('/todos', async (c) => {
  const user = c.get('user') as AuthUser;
  const body = await c.req.json();
  if (!body?.title) return c.json({ error: '标题必填' }, 400);
  const db = getDb();
  // 派活：assign_to 传同事的用户名或 ID 时，待办落进对方列表；created_by 留痕给派单人
  const assignKey =
    typeof body.assign_to === 'string' ? body.assign_to.trim() : '';
  let ownerId = user.id;
  if (assignKey) {
    const target = db
      .prepare(
        'SELECT id FROM users WHERE (id = ? OR username = ?) AND deleted_at IS NULL',
      )
      .get(assignKey, assignKey) as { id: string } | undefined;
    if (!target) return c.json({ error: '被指派的同事不存在' }, 400);
    ownerId = target.id;
  }
  // 关联项目（选填）：项目必须存在；普通用户只能关联自己的项目
  let refId = typeof body.ref_id === 'string' ? body.ref_id.trim() : '';
  if (refId) {
    const proj = db
      .prepare('SELECT owner_user_id FROM biz_projects WHERE id = ?')
      .get(refId) as { owner_user_id?: string } | undefined;
    if (!proj || (user.role !== 'admin' && proj.owner_user_id !== user.id)) {
      return c.json({ error: '关联的项目不存在或无权限' }, 400);
    }
  } else {
    refId = '';
  }
  const id = randomUUID();
  db.prepare(
    `INSERT INTO biz_todos (
      id, owner_user_id, created_by, kind, title, detail, source_module, ref_id,
      priority, due_at, customer_value, is_demo, created_at, updated_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    id,
    ownerId,
    user.id,
    TODO_KINDS.includes(body.kind) ? body.kind : 'work',
    String(body.title),
    body.detail || '',
    refId ? 'project' : body.source_module || '',
    refId,
    body.priority || 'normal',
    body.due_at || '',
    body.customer_value || '',
    0,
    now(),
    now(),
  );
  const row = db
    .prepare('SELECT * FROM biz_todos WHERE id = ?')
    .get(id) as Record<string, unknown>;
  return c.json({ todo: todoWithRefName(row) }, 201);
});

business.put('/todos/:id', async (c) => {
  const user = c.get('user') as AuthUser;
  const body = await c.req.json();
  const db = getDb();
  // 执行人（负责人）、派发人、管理员都可改；无关用户不可见即 404
  const existing = (
    user.role === 'admin'
      ? db
          .prepare('SELECT * FROM biz_todos WHERE id = ?')
          .get(c.req.param('id'))
      : db
          .prepare(
            'SELECT * FROM biz_todos WHERE id = ? AND (owner_user_id = ? OR created_by = ?)',
          )
          .get(c.req.param('id'), user.id, user.id)
  ) as Record<string, unknown> | undefined;
  if (!existing) return c.json({ error: '待办不存在' }, 404);
  const merged = { ...existing, ...body };
  db.prepare(
    `UPDATE biz_todos SET kind=?, title=?, detail=?, status=?, priority=?,
      due_at=?, customer_value=?, remark=?, updated_at=?
     WHERE id=?`,
  ).run(
    merged.kind,
    merged.title,
    merged.detail,
    merged.status,
    merged.priority,
    merged.due_at,
    merged.customer_value,
    merged.remark || '',
    now(),
    c.req.param('id'),
  );
  const row = db
    .prepare('SELECT * FROM biz_todos WHERE id = ?')
    .get(c.req.param('id')) as Record<string, unknown>;
  return c.json({ todo: todoWithRefName(row) });
});

/** 审批处理：approve / reject，支持备注 */
business.post('/todos/:id/approve', async (c) => {
  const user = c.get('user') as AuthUser;
  const action = c.req.query('action') === 'reject' ? 'rejected' : 'approved';
  const body = await c.req.json().catch(() => ({}));
  const db = getDb();
  // 审批项落在谁的列表里谁处理；管理员可代处理
  const existing = (
    user.role === 'admin'
      ? db
          .prepare("SELECT id FROM biz_todos WHERE id = ? AND kind='approval'")
          .get(c.req.param('id'))
      : db
          .prepare(
            "SELECT id FROM biz_todos WHERE id = ? AND kind='approval' AND owner_user_id = ?",
          )
          .get(c.req.param('id'), user.id)
  ) as { id: string } | undefined;
  if (!existing) return c.json({ error: '审批项不存在' }, 404);
  db.prepare(
    'UPDATE biz_todos SET status=?, remark=?, updated_at=? WHERE id=?',
  ).run(action, body?.remark || '', now(), c.req.param('id'));
  const row = db
    .prepare('SELECT * FROM biz_todos WHERE id = ?')
    .get(c.req.param('id')) as Record<string, unknown>;
  return c.json({ todo: todoWithRefName(row) });
});

business.delete('/todos/:id', (c) => {
  const user = c.get('user') as AuthUser;
  const result = getDb()
    .prepare(
      'DELETE FROM biz_todos WHERE id = ? AND (owner_user_id = ? OR created_by = ?)',
    )
    .run(c.req.param('id'), user.id, user.id);
  if (result.changes === 0 && user.role === 'admin') {
    const fallback = getDb()
      .prepare('DELETE FROM biz_todos WHERE id = ?')
      .run(c.req.param('id'));
    if (fallback.changes === 0) return c.json({ error: '待办不存在' }, 404);
    return c.json({ ok: true });
  }
  if (result.changes === 0) return c.json({ error: '待办不存在' }, 404);
  return c.json({ ok: true });
});

// ---------------------------------------------------------------------------
// 演示种子数据
// ---------------------------------------------------------------------------

business.post('/seed-demo', async (c) => {
  const user = c.get('user') as AuthUser;
  const force = c.req.query('force') === '1';
  try {
    const result = seedDemoBusinessData(user.id, force);
    seedDemoTodoData(user.id, force);
    const trade = seedDemoTradeData(user.id, force);
    return c.json({ ...result, trade });
  } catch (err) {
    logger.error({ err }, 'seed demo business data failed');
    return c.json({ error: '种子数据写入失败' }, 500);
  }
});

export default business;
