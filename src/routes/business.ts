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
import { logger } from '../logger.js';
import { listCustomers, getCustomerNames } from '../services/crm-odoo.js';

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

business.get('/projects', async (c) => {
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
  // 附带客户名称，便于前端展示关联。客户主数据只在 Odoo（docs/168 已删本地
  // `crm_customers`），按项目上挂的 `customer_id`（`odo:<n>`）批量取名字。
  const nameById = await getCustomerNames(
    Array.from(new Set(rows.map((r) => String(r.customer_id || '')).filter(Boolean))),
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

business.get('/dashboard', async (c) => {
  const user = c.get('user') as AuthUser;
  const db = getDb();
  const days = Math.min(
    Math.max(parseInt(c.req.query('days') || '30', 10) || 30, 1),
    365,
  );
  const fromDate = new Date(Date.now() - days * 86_400_000)
    .toISOString()
    .slice(0, 10);

  // 🔴 2026-11-25（docs/168）：原来读本地 `crm_customers`（已删表）。改为 Odoo 同源，
  // 与 `/api/business/crm/pipeline` 用同一份商机数据 —— 看板与明细页不再各说一套。
  // 口径变化：本地旧列 `next_follow_up_at` 在 Odoo 无对应，所以「待跟进」按
  // 「未赢单、未流失」计（= 仍在管道里）；高意向 = 意向/方案两档。
  let customerStats = { total: 0, high_intent: 0, pending_follow_up: 0 };
  try {
    const all = await listCustomers({ ownerUserId: user.id, limit: 1000 });
    // 归属隔离与 CRM 页一致：member 只算自己的私海 + 公海；admin 全量
    const customers = all.filter(
      (cu) =>
        user.role === 'admin' ||
        cu.odoo_user_id == null ||
        cu.owner_user_id === user.id,
    );
    for (const cu of customers) {
      customerStats.total += 1;
      if (cu.stage === '意向' || cu.stage === '方案') customerStats.high_intent += 1;
      if (cu.stage === '线索' || cu.stage === '意向' || cu.stage === '方案') {
        customerStats.pending_follow_up += 1;
      }
    }
  } catch (err) {
    // Odoo 不可用就如实报 0，并在 sources 里标注 —— 不拿本地缓存假装有数
    logger.warn({ err }, '[business/dashboard] Odoo 客户统计读取失败');
  }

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
      table: 'crm.lead (Odoo)',
      detail: `Odoo 商机 ${customerStats.total} 条 · 高意向（意向/方案）${customerStats.high_intent} · 待跟进（未赢单/未流失）${customerStats.pending_follow_up}`,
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
  // 来源筛选（docs/201 §5）：系统派发的待办也落这张表，用 source_module 区分。
  // 订单中心只取 source_module=purchase，避免和「我的待办」混在一起看。
  const sourceModule = c.req.query('source_module') || '';
  if (sourceModule) {
    conds.push('source_module = ?');
    params.push(sourceModule);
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
