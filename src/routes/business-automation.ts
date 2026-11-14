// 业务自动化层（§4.3）：一句话草案 → 校验 → dry-run → 审批 → 发布到现有
// scheduled_tasks 调度器 → 运行记录。执行复用现有调度器与 Agent Runner，
// 不新建队列或 cron 服务；自动化只能引用白名单业务步骤，不产生任意代码。
// 状态机（business_automations.status）：draft → pending_approval → published
// ⇄ paused → archived；审批记录单独立表，approve 只裁决审批单。

import { Hono } from 'hono';

import type { Variables } from '../web-context.js';
import { authMiddleware } from '../middleware/auth.js';
import type { AuthUser } from '../types.js';
import { getDb } from '../db.js';
import {
  computeNextRunForSchedule,
  notifyTaskSchedulerChanged,
} from '../task-scheduler.js';
import {
  nowIso,
  publicPoolCondition,
  randomUUID,
  writeAudit,
} from '../services/business/shared.js';
import {
  draftAutomationFromPrompt,
  isValidAutomationDefinition,
  isValidScheduleValue,
} from '../services/business/rules.js';

const automations = new Hono<{ Variables: Variables }>();
automations.use('*', authMiddleware);

const now = nowIso;

function safeParseJsonObject(value: unknown): unknown {
  if (value && typeof value === 'object') return value;
  if (typeof value === 'string' && value.trim()) {
    try {
      return JSON.parse(value);
    } catch {
      return value;
    }
  }
  return value;
}

function loadOwned(user: AuthUser, id: string): Record<string, unknown> | null {
  const row = getDb()
    .prepare(
      'SELECT * FROM business_automations WHERE id = ? AND deleted_at IS NULL',
    )
    .get(id) as Record<string, unknown> | undefined;
  if (!row) return null;
  if (user.role !== 'admin' && row.owner_user_id !== user.id) return null;
  return row;
}

/** 解析发布投递目标：创建者的 Home 工作区（registered_groups.is_home=1） */
function resolvePublishTarget(ownerUserId: string): {
  folder: string;
  jid: string;
} | null {
  const row = getDb()
    .prepare(
      `SELECT folder, jid FROM registered_groups
      WHERE created_by = ? AND deleted_at IS NULL
      ORDER BY is_home DESC, created_at ASC LIMIT 1`,
    )
    .get(ownerUserId) as { folder: string; jid: string } | undefined;
  return row ?? null;
}

/** 由 definition 生成调度器 agent prompt（结构化步骤 → 文本指令；红线内嵌）。
 *  同时嵌入 automation_id 并要求逐步调用 automation_log_step 上报（E1）：
 *  让 business_automation_step_runs 有真实写入方，运行详情可审计、可观测。 */
function buildAutomationPrompt(
  name: string,
  goal: string,
  definition: Record<string, unknown>,
  automationId: string,
): string {
  const steps = Array.isArray(definition.steps) ? definition.steps : [];
  const stepLines = (steps as Array<Record<string, unknown>>)
    .map(
      (s, i) =>
        `${i + 1}. [${String(s.tool)}] step_key=${String(s.key ?? '')} — ${String(s.description ?? s.key ?? '')}`,
    )
    .join('\n');
  const limits = definition.limits as Record<string, unknown> | undefined;
  return [
    `你正在执行业务自动化「${name}」（automation_id: ${automationId}）。`,
    `业务目标：${goal}`,
    '',
    '执行步骤：',
    stepLines,
    '',
    limits
      ? `限额：每日最多 ${String(limits.daily_max ?? 100)} 个动作，单批最多 ${String(limits.batch_size ?? 20)} 条。`
      : '',
    '执行红线（必须遵守）：',
    '- 只使用授权的业务工具（CRM 查询/认领、邮件入队、知识检索、待办创建、报表汇总）。',
    '- 任何批量外发（邮件等）只能生成方案并提交人审，不得直接发送。',
    '- 不得直接修改数据库、不得执行 shell、不得绕过审批流程。',
    '- 每完成（或跳过/失败）一个步骤，必须调用 automation_log_step 工具上报：',
    `  automation_id 固定为「${automationId}」，step_key 用上面各步骤的 step_key，`,
    '  status 取 success/failed/skipped，并用一句话写明本步骤输入与结果。',
    '- 结束时输出一段简明执行结果摘要（动作数、对象、异常）。',
  ]
    .filter(Boolean)
    .join('\n');
}

// ── 草案 / 校验 / dry-run ────────────────────────────────────────────────────

automations.post('/automations/draft-from-prompt', async (c) => {
  const body = await c.req.json().catch(() => null);
  const prompt = String(body?.prompt ?? '').trim();
  if (!prompt) return c.json({ error: 'prompt 必填' }, 400);
  if (prompt.length > 2000) return c.json({ error: 'prompt 过长' }, 400);
  return c.json({ draft: draftAutomationFromPrompt(prompt) });
});

automations.post('/automations/validate', async (c) => {
  const body = await c.req.json().catch(() => null);
  const result = isValidAutomationDefinition(body?.definition);
  if (!result.ok) return c.json({ valid: false, errors: result.errors }, 400);
  const errors: string[] = [];
  const triggerType = String(body?.trigger_type ?? 'schedule');
  if (!['schedule', 'manual'].includes(triggerType)) {
    errors.push('trigger_type 仅支持 schedule/manual');
  }
  if (triggerType === 'schedule') {
    const expr = String(body?.schedule_expr ?? '').trim();
    if (!expr || !isValidScheduleValue('cron', expr)) {
      errors.push('schedule_expr 必须为标准 5 段 cron 表达式');
    } else {
      try {
        computeNextRunForSchedule('cron', expr);
      } catch {
        errors.push('schedule_expr 无法计算出下次执行时间，请检查取值范围');
      }
    }
  }
  const timezone = String(body?.timezone ?? 'Asia/Shanghai');
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone });
  } catch {
    errors.push(`timezone "${timezone}" 不是有效的 IANA 时区`);
  }
  if (errors.length) return c.json({ valid: false, errors }, 400);
  return c.json({ valid: true, definition: result.value });
});

/** dry-run：按筛选条件统计预计命中客户数与抑制数（只读，不执行任何动作） */
automations.post('/automations/dry-run', async (c) => {
  const user = c.get('user') as AuthUser;
  const body = await c.req.json().catch(() => null);
  const filters =
    body?.filters && typeof body.filters === 'object' ? body.filters : {};
  const db = getDb();
  const conds: string[] = ['deleted_at IS NULL'];
  const params: unknown[] = [];
  // 归属隔离（E2）：统计口径与列表页一致 —— member 只见自己的私海 + 公海，
  // admin 才允许全量；避免借 dry-run 探测他人私海规模
  if (user.role !== 'admin') {
    conds.push(`(owner_user_id = ? OR ${publicPoolCondition()})`);
    params.push(user.id);
  }
  const pool = String((filters as Record<string, unknown>).pool ?? 'all');
  if (pool === 'public') conds.push(publicPoolCondition());
  if (pool === 'private') conds.push(`NOT ${publicPoolCondition()}`);
  if ((filters as Record<string, unknown>).country) {
    conds.push('region = ?');
    params.push(String((filters as Record<string, unknown>).country));
  }
  if ((filters as Record<string, unknown>).stage) {
    conds.push('stage = ?');
    params.push(String((filters as Record<string, unknown>).stage));
  }
  if ((filters as Record<string, unknown>).lifecycle_stage) {
    conds.push('lifecycle_stage = ?');
    params.push(String((filters as Record<string, unknown>).lifecycle_stage));
  }
  if ((filters as Record<string, unknown>).tag) {
    // 标签精确匹配：LIKE '%tag%' 会把「公海观察」误算进「公海」
    conds.push(
      'EXISTS (SELECT 1 FROM json_each(crm_customers.tags) WHERE json_each.value = ?)',
    );
    params.push(String((filters as Record<string, unknown>).tag));
  }
  const matched = db
    .prepare(
      `SELECT COUNT(*) AS n FROM crm_customers WHERE ${conds.join(' AND ')}`,
    )
    .get(...params) as { n: number };
  const suppressed = db
    .prepare(
      `SELECT COUNT(*) AS n FROM crm_customers
      WHERE ${conds.join(' AND ')} AND (do_not_contact = 1 OR unsubscribe_status NOT IN ('none'))`,
    )
    .get(...params) as { n: number };
  return c.json({
    estimated_customers: matched.n,
    suppressed_customers: suppressed.n,
    batch_size: Number((filters as Record<string, unknown>).batch_size ?? 20),
    note: 'dry-run 只读统计，未执行任何业务动作',
  });
});

// ── CRUD 与生命周期 ──────────────────────────────────────────────────────────

automations.get('/automations', (c) => {
  const user = c.get('user') as AuthUser;
  const status = c.req.query('status') || '';
  const conds: string[] = ['m.deleted_at IS NULL'];
  const params: unknown[] = [];
  if (user.role !== 'admin') {
    conds.push('m.owner_user_id = ?');
    params.push(user.id);
  }
  if (status) {
    conds.push('m.status = ?');
    params.push(status);
  }
  // 待审批记录里的 requester_id 是实际提交人：管理员可能代他人提交，
  // 前端据此做审批回避提示（最终仍由 approve 路由强制校验）。
  const rows = getDb()
    .prepare(
      `SELECT m.*, (
        SELECT a.requester_id FROM business_automation_approvals a
        WHERE a.automation_id = m.id AND a.kind = 'publish' AND a.status = 'pending'
        ORDER BY a.created_at DESC LIMIT 1
      ) AS pending_requester_id
      FROM business_automations m
      WHERE ${conds.join(' AND ')}
      ORDER BY m.updated_at DESC LIMIT 200`,
    )
    .all(...params);
  return c.json({ automations: rows });
});

automations.post('/automations', async (c) => {
  const user = c.get('user') as AuthUser;
  const body = await c.req.json().catch(() => null);
  const name = String(body?.name ?? '').trim();
  const goal = String(body?.goal ?? '').trim();
  if (!name || !goal) return c.json({ error: 'name 与 goal 必填' }, 400);
  const defResult = isValidAutomationDefinition(body?.definition);
  if (!defResult.ok) return c.json({ error: defResult.errors.join('; ') }, 400);
  const triggerType = String(body?.trigger_type ?? 'manual');
  const scheduleExpr = body?.schedule_expr ? String(body.schedule_expr) : null;
  if (triggerType === 'schedule') {
    if (!scheduleExpr || !isValidScheduleValue('cron', scheduleExpr)) {
      return c.json({ error: '定时自动化需要合法的 cron schedule_expr' }, 400);
    }
    // 创建时就按调度器同一口径算出下次执行，避免审批通过后发布才失败。
    try {
      computeNextRunForSchedule('cron', scheduleExpr);
    } catch {
      return c.json(
        { error: 'cron 无法计算出下次执行时间，请检查取值范围' },
        400,
      );
    }
  }
  const timezone = String(body?.timezone ?? 'Asia/Shanghai');
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone });
  } catch {
    return c.json({ error: '无效的 IANA 时区' }, 400);
  }
  const id = randomUUID();
  const db = getDb();
  const tx = db.transaction(() => {
    db.prepare(
      `INSERT INTO business_automations (
        id, owner_user_id, name, goal, trigger_type, schedule_expr, timezone,
        risk_level, status, current_version, created_by, created_at, updated_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      id,
      user.id,
      name,
      goal,
      triggerType,
      scheduleExpr,
      timezone,
      String(body?.risk_level ?? '中'),
      'draft',
      1,
      user.id,
      now(),
      now(),
    );
    db.prepare(
      'INSERT INTO business_automation_versions (id, automation_id, version_no, definition, created_by, created_at) VALUES (?,?,?,?,?,?)',
    ).run(randomUUID(), id, 1, JSON.stringify(defResult.value), user.id, now());
  });
  tx();
  writeAudit({
    ownerUserId: user.id,
    actorId: user.id,
    objectType: 'business_automation',
    objectId: id,
    action: 'create',
    afterSummary: name,
  });
  return c.json({ automation: loadOwned(user, id) }, 201);
});

automations.get('/automations/:id', (c) => {
  const user = c.get('user') as AuthUser;
  const row = loadOwned(user, c.req.param('id'));
  if (!row) return c.json({ error: '自动化不存在' }, 404);
  const versions = getDb()
    .prepare(
      'SELECT id, version_no, definition, created_at FROM business_automation_versions WHERE automation_id = ? ORDER BY version_no DESC',
    )
    .all(row.id)
    .map((v: Record<string, unknown>) => ({
      ...v,
      definition: safeParseJsonObject(v.definition),
    }));
  const approvals = getDb()
    .prepare(
      'SELECT * FROM business_automation_approvals WHERE automation_id = ? ORDER BY created_at DESC LIMIT 20',
    )
    .all(row.id);
  return c.json({ automation: row, versions, approvals });
});

automations.post('/automations/:id/submit', (c) => {
  const user = c.get('user') as AuthUser;
  const row = loadOwned(user, c.req.param('id'));
  if (!row) return c.json({ error: '自动化不存在' }, 404);
  if (row.status !== 'draft') {
    return c.json(
      { error: `仅草稿状态可提交审批（当前「${String(row.status)}」）` },
      400,
    );
  }
  const db = getDb();
  const tx = db.transaction(() => {
    db.prepare(
      'UPDATE business_automations SET status = ?, version = version + 1, updated_at = ? WHERE id = ?',
    ).run('pending_approval', now(), row.id);
    db.prepare(
      'INSERT INTO business_automation_approvals (id, automation_id, kind, status, requester_id, reason, created_at) VALUES (?,?,?,?,?,?,?)',
    ).run(
      randomUUID(),
      String(row.id),
      'publish',
      'pending',
      user.id,
      `发布自动化「${String(row.name)}」`,
      now(),
    );
  });
  tx();
  writeAudit({
    ownerUserId: String(row.owner_user_id),
    actorId: user.id,
    objectType: 'business_automation',
    objectId: String(row.id),
    action: 'submit_for_approval',
    afterSummary: String(row.name),
  });
  return c.json({ automation: loadOwned(user, String(row.id)) });
});

/** 审批只裁决审批单（§5：审批人不能是提交人） */
automations.post('/automations/:id/approve', async (c) => {
  const user = c.get('user') as AuthUser;
  const body = await c.req.json().catch(() => ({}));
  const decision = String(body?.decision ?? 'approved');
  if (!['approved', 'rejected'].includes(decision)) {
    return c.json({ error: 'decision 必须为 approved / rejected' }, 400);
  }
  if (user.role !== 'admin') return c.json({ error: '仅管理员可审批' }, 403);
  const row = loadOwned(user, c.req.param('id'));
  if (!row) return c.json({ error: '自动化不存在' }, 404);
  if (row.status !== 'pending_approval') {
    return c.json({ error: '该自动化不在待审批状态' }, 400);
  }
  const pending = getDb()
    .prepare(
      "SELECT * FROM business_automation_approvals WHERE automation_id = ? AND kind = 'publish' AND status = 'pending' ORDER BY created_at DESC LIMIT 1",
    )
    .get(row.id) as Record<string, unknown> | undefined;
  if (!pending) return c.json({ error: '未找到待审批记录' }, 404);
  if (pending.requester_id === user.id) {
    return c.json({ error: '审批人不能是提交人本人（审批回避）' }, 403);
  }
  getDb()
    .prepare(
      'UPDATE business_automation_approvals SET status = ?, approver_id = ?, decision_note = ?, decided_at = ? WHERE id = ?',
    )
    .run(
      decision,
      user.id,
      String(body?.decision_note ?? ''),
      now(),
      pending.id,
    );
  if (decision === 'rejected') {
    // 驳回：自动化退回草稿，可修改后重新提交
    getDb()
      .prepare(
        'UPDATE business_automations SET status = ?, version = version + 1, updated_at = ? WHERE id = ?',
      )
      .run('draft', now(), row.id);
  }
  writeAudit({
    ownerUserId: String(row.owner_user_id),
    actorId: user.id,
    objectType: 'business_automation',
    objectId: String(row.id),
    action: `approval:${decision}`,
    beforeSummary: String(pending.id),
    afterSummary: String(body?.decision_note ?? decision),
  });
  return c.json({ automation: loadOwned(user, String(row.id)) });
});

automations.post('/automations/:id/publish', (c) => {
  const user = c.get('user') as AuthUser;
  const row = loadOwned(user, c.req.param('id'));
  if (!row) return c.json({ error: '自动化不存在' }, 404);
  if (row.status !== 'pending_approval') {
    return c.json(
      { error: '自动化必须处于待审批状态且审批通过后才能发布' },
      400,
    );
  }
  const approval = getDb()
    .prepare(
      "SELECT id, status FROM business_automation_approvals WHERE automation_id = ? AND kind = 'publish' ORDER BY created_at DESC LIMIT 1",
    )
    .get(row.id) as { status: string } | undefined;
  if (!approval || approval.status !== 'approved') {
    return c.json({ error: '发布前必须先通过管理员审批' }, 400);
  }
  const version = getDb()
    .prepare(
      'SELECT definition FROM business_automation_versions WHERE automation_id = ? AND version_no = ?',
    )
    .get(row.id, row.current_version) as { definition: string } | undefined;
  if (!version) return c.json({ error: '自动化版本定义缺失' }, 500);
  const definition = JSON.parse(version.definition) as Record<string, unknown>;
  const target = resolvePublishTarget(String(row.owner_user_id));
  if (!target) {
    return c.json({ error: '发布失败：未找到该用户的工作区' }, 400);
  }
  const scheduleType = row.trigger_type === 'schedule' ? 'cron' : 'interval';
  // 手动触发的自动化也发布为调度任务，用一年 interval 占位、由 run-now 驱动
  const scheduleValue =
    row.trigger_type === 'schedule'
      ? String(row.schedule_expr)
      : String(365 * 24 * 3600 * 1000);
  let nextRun: string;
  try {
    nextRun = computeNextRunForSchedule(scheduleType, scheduleValue);
  } catch {
    return c.json({ error: '调度表达式非法，无法发布' }, 400);
  }
  const taskId = randomUUID();
  const db = getDb();
  const tx = db.transaction(() => {
    db.prepare(
      `INSERT INTO scheduled_tasks (
        id, group_folder, chat_jid, prompt, schedule_type, schedule_value,
        context_mode, execution_type, next_run, status, created_at, created_by
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      taskId,
      target.folder,
      target.jid,
      buildAutomationPrompt(
        String(row.name),
        String(row.goal),
        definition,
        String(row.id),
      ),
      scheduleType,
      scheduleValue,
      'isolated',
      'agent',
      nextRun,
      'active',
      now(),
      user.id,
    );
    db.prepare(
      'UPDATE business_automations SET status = ?, scheduled_task_id = ?, version = version + 1, updated_at = ? WHERE id = ?',
    ).run('published', taskId, now(), row.id);
  });
  tx();
  notifyTaskSchedulerChanged();
  writeAudit({
    ownerUserId: String(row.owner_user_id),
    actorId: user.id,
    objectType: 'business_automation',
    objectId: String(row.id),
    action: 'publish',
    afterSummary: `scheduled_task=${taskId} workspace=${target.folder}`,
  });
  return c.json({
    automation: loadOwned(user, String(row.id)),
    scheduled_task_id: taskId,
  });
});

automations.post('/automations/:id/pause', (c) => {
  const user = c.get('user') as AuthUser;
  const row = loadOwned(user, c.req.param('id'));
  if (!row) return c.json({ error: '自动化不存在' }, 404);
  if (row.status !== 'published') {
    return c.json({ error: '仅运行中的自动化可暂停' }, 400);
  }
  const db = getDb();
  const tx = db.transaction(() => {
    db.prepare(
      'UPDATE business_automations SET status = ?, updated_at = ? WHERE id = ?',
    ).run('paused', now(), row.id);
    if (row.scheduled_task_id) {
      db.prepare(
        "UPDATE scheduled_tasks SET status = 'paused', updated_at = ? WHERE id = ?",
      ).run(now(), row.scheduled_task_id);
    }
  });
  tx();
  notifyTaskSchedulerChanged();
  writeAudit({
    ownerUserId: String(row.owner_user_id),
    actorId: user.id,
    objectType: 'business_automation',
    objectId: String(row.id),
    action: 'pause',
    afterSummary: String(row.name),
  });
  return c.json({ automation: loadOwned(user, String(row.id)) });
});

automations.post('/automations/:id/resume', (c) => {
  const user = c.get('user') as AuthUser;
  const row = loadOwned(user, c.req.param('id'));
  if (!row) return c.json({ error: '自动化不存在' }, 404);
  if (row.status !== 'paused') {
    return c.json({ error: '仅已暂停的自动化可恢复' }, 400);
  }
  const db = getDb();
  const tx = db.transaction(() => {
    db.prepare(
      'UPDATE business_automations SET status = ?, updated_at = ? WHERE id = ?',
    ).run('published', now(), row.id);
    if (row.scheduled_task_id) {
      db.prepare(
        "UPDATE scheduled_tasks SET status = 'active', updated_at = ? WHERE id = ?",
      ).run(now(), row.scheduled_task_id);
    }
  });
  tx();
  notifyTaskSchedulerChanged();
  writeAudit({
    ownerUserId: String(row.owner_user_id),
    actorId: user.id,
    objectType: 'business_automation',
    objectId: String(row.id),
    action: 'resume',
    afterSummary: String(row.name),
  });
  return c.json({ automation: loadOwned(user, String(row.id)) });
});

automations.post('/automations/:id/archive', (c) => {
  const user = c.get('user') as AuthUser;
  const row = loadOwned(user, c.req.param('id'));
  if (!row) return c.json({ error: '自动化不存在' }, 404);
  if (
    !['published', 'paused', 'draft', 'pending_approval'].includes(
      String(row.status),
    )
  ) {
    return c.json({ error: '该自动化已归档' }, 400);
  }
  const db = getDb();
  const tx = db.transaction(() => {
    db.prepare(
      'UPDATE business_automations SET status = ?, updated_at = ? WHERE id = ?',
    ).run('archived', now(), row.id);
    if (row.scheduled_task_id) {
      db.prepare(
        "UPDATE scheduled_tasks SET status = 'paused', deleted_at = ?, updated_at = ? WHERE id = ?",
      ).run(now(), now(), row.scheduled_task_id);
    }
  });
  tx();
  notifyTaskSchedulerChanged();
  writeAudit({
    ownerUserId: String(row.owner_user_id),
    actorId: user.id,
    objectType: 'business_automation',
    objectId: String(row.id),
    action: 'archive',
    afterSummary: String(row.name),
  });
  return c.json({ automation: loadOwned(user, String(row.id)) });
});

automations.post('/automations/:id/run-now', (c) => {
  const user = c.get('user') as AuthUser;
  const row = loadOwned(user, c.req.param('id'));
  if (!row) return c.json({ error: '自动化不存在' }, 404);
  if (!row.scheduled_task_id) {
    return c.json({ error: '自动化尚未发布到调度器' }, 400);
  }
  if (!['published'].includes(String(row.status))) {
    return c.json({ error: '仅运行中的自动化可立即执行' }, 400);
  }
  // 立即执行：把 next_run 提前到当前时间，由现有调度器循环自然拉起
  const info = getDb()
    .prepare(
      "UPDATE scheduled_tasks SET next_run = ?, status = 'active', updated_at = ? WHERE id = ? AND deleted_at IS NULL",
    )
    .run(now(), now(), row.scheduled_task_id);
  if (info.changes === 0) {
    return c.json({ error: '关联调度任务不存在或已被删除' }, 404);
  }
  notifyTaskSchedulerChanged();
  writeAudit({
    ownerUserId: String(row.owner_user_id),
    actorId: user.id,
    objectType: 'business_automation',
    objectId: String(row.id),
    action: 'run_now',
    afterSummary: String(row.name),
  });
  return c.json({ ok: true, note: '已请求调度器立即执行' });
});

automations.get('/automations/:id/runs', (c) => {
  const user = c.get('user') as AuthUser;
  const row = loadOwned(user, c.req.param('id'));
  if (!row) return c.json({ error: '自动化不存在' }, 404);
  if (!row.scheduled_task_id) return c.json({ runs: [], step_runs: [] });
  const runs = getDb()
    .prepare(
      'SELECT * FROM task_runs WHERE task_id = ? ORDER BY scheduled_for DESC LIMIT 50',
    )
    .all(row.scheduled_task_id);
  const stepRuns = getDb()
    .prepare(
      'SELECT * FROM business_automation_step_runs WHERE automation_id = ? ORDER BY created_at DESC LIMIT 200',
    )
    .all(row.id);
  return c.json({ runs, step_runs: stepRuns });
});

automations.get('/automation-runs/:runId', (c) => {
  const user = c.get('user') as AuthUser;
  const run = getDb()
    .prepare('SELECT * FROM task_runs WHERE id = ?')
    .get(c.req.param('runId')) as Record<string, unknown> | undefined;
  if (!run) return c.json({ error: '运行记录不存在' }, 404);
  // 隔离：通过 run 所属任务反查 automation 归属
  const automation = getDb()
    .prepare(
      'SELECT * FROM business_automations WHERE scheduled_task_id = ? AND deleted_at IS NULL',
    )
    .get(run.task_id) as Record<string, unknown> | undefined;
  if (!automation) return c.json({ error: '运行记录不存在' }, 404);
  if (user.role !== 'admin' && automation.owner_user_id !== user.id) {
    return c.json({ error: '运行记录不存在' }, 404);
  }
  const logs = getDb()
    .prepare(
      'SELECT * FROM task_run_logs WHERE task_id = ? ORDER BY run_at DESC LIMIT 20',
    )
    .all(run.task_id);
  const stepRuns = getDb()
    .prepare(
      'SELECT * FROM business_automation_step_runs WHERE task_run_id = ? ORDER BY created_at ASC',
    )
    .all(run.id);
  return c.json({
    run,
    automation: { id: automation.id, name: automation.name },
    logs,
    step_runs: stepRuns,
  });
});

export default automations;
