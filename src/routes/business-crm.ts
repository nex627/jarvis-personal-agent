// CRM 配置与跟进任务（公海策略 / 今日待办）。
// 挂载于 /api/business。
//
// 🔴 2026-11-25（docs/168）：本文件原来还带「统一时间线 / 转交审批 / 导入去重 /
//   关联对象 / 外贸档案 / 客户 360 时间线 / 看板改阶段 / 组织共享」共 16 个端点，
//   它们全部读本地 crm_customers —— 而客户已由 Odoo 承载（/api/business/crm/*），
//   这些端点既无人调用、又和 Odoo 版同路径双实现，已整段删除。
//   现在只剩两类东西：
//     ① 公海策略：**配置**（Odoo 无对应结构，落本地 crm_pool_policies），
//        管道/公海端点复用 services/business/pool-policy.ts 的同一函数（docs/166）；
//     ② 跟进任务：本地业务对象（crm_follow_ups），客户名走 Odoo 解析。

import { Hono } from 'hono';

import type { Variables } from '../web-context.js';
import { authMiddleware } from '../middleware/auth.js';
import type { AuthUser } from '../types.js';
import { getDb } from '../db.js';
import {
  nowIso,
  randomUUID,
  writeAudit,
} from '../services/business/shared.js';
import { ensurePoolPolicy } from '../services/business/pool-policy.js';
import { getCustomer, getCustomerNames } from '../services/crm-odoo.js';

const crm = new Hono<{ Variables: Variables }>();
crm.use('*', authMiddleware);

const now = nowIso;

// ── 公海策略 ─────────────────────────────────────────────────────────────────

crm.get('/pool-policy', (c) => {
  const user = c.get('user') as AuthUser;
  return c.json({ policy: ensurePoolPolicy(user.id) });
});

crm.patch('/pool-policy', async (c) => {
  const user = c.get('user') as AuthUser;
  if (user.role !== 'admin') {
    return c.json({ error: '仅管理员可修改公海策略' }, 403);
  }
  const body = await c.req.json().catch(() => null);
  const recycleDays = Number(body?.recycle_days ?? 30);
  const protectionDays = Number(body?.protection_days ?? 7);
  const maxHoldings = Number(body?.max_holdings ?? 50);
  const claimCooldownDays = Number(body?.claim_cooldown_days ?? 1);
  const autoRecycle = body?.auto_recycle_enabled === false ? 0 : 1;
  if (!(recycleDays >= 1 && recycleDays <= 365)) {
    return c.json({ error: 'recycle_days 必须在 1-365 之间' }, 400);
  }
  if (!(protectionDays >= 0 && protectionDays <= 90)) {
    return c.json({ error: 'protection_days 必须在 0-90 之间' }, 400);
  }
  if (!(maxHoldings >= 1 && maxHoldings <= 10000)) {
    return c.json({ error: 'max_holdings 必须在 1-10000 之间' }, 400);
  }
  if (!(claimCooldownDays >= 0 && claimCooldownDays <= 90)) {
    return c.json({ error: 'claim_cooldown_days 必须在 0-90 之间' }, 400);
  }
  ensurePoolPolicy(user.id);
  getDb()
    .prepare(
      `UPDATE crm_pool_policies SET recycle_days = ?, protection_days = ?,
      max_holdings = ?, claim_cooldown_days = ?, auto_recycle_enabled = ?,
      updated_by = ?, updated_at = ? WHERE owner_user_id = ?`,
    )
    .run(
      recycleDays,
      protectionDays,
      maxHoldings,
      claimCooldownDays,
      autoRecycle,
      user.id,
      now(),
      user.id,
    );
  writeAudit({
    ownerUserId: user.id,
    actorId: user.id,
    objectType: 'crm_pool_policy',
    objectId: user.id,
    action: 'update',
    afterSummary: JSON.stringify({
      recycleDays,
      protectionDays,
      maxHoldings,
      claimCooldownDays,
      autoRecycle,
    }),
  });
  // 🔴 docs/171 F7：保存策略**不执行回收**。回收由引擎定时器每小时扫一轮
  //   （`services/business/pool-recycle.ts`），也可手动 `POST /crm/pool/recycle-run`。
  //   这里恒返回 `reclaimed: 0` 是在说"本次请求没有回收任何单"，不是"回收了 0 个"。
  return c.json({
    policy: getDb()
      .prepare('SELECT * FROM crm_pool_policies WHERE owner_user_id = ?')
      .get(user.id),
    reclaimed: 0,
  });
});

/**
 * 手动跑一轮公海回收（docs/171 F7）。
 *
 * 默认 **dry-run**：只返回候选（谁、多久没动、按哪套策略、到期日），不写 Odoo。
 * 显式 `{ "dry_run": false }` 才真正把 `user_id` 置空 —— 这是写操作，必须显式。
 */
crm.post('/crm/pool/recycle-run', async (c) => {
  const user = c.get('user') as AuthUser;
  if (user.role !== 'admin') {
    return c.json({ error: '仅管理员可触发公海回收' }, 403);
  }
  const body = await c.req.json().catch(() => ({}) as Record<string, unknown>);
  const dryRun = body?.dry_run !== false;
  // `now` 只给排障/验收重放用：到期判据是「write_date + 回收天数」，
  // 刚建的单永远不会到期，没有这个开关就无法验证写路径真的会回收。
  // admin-only + 默认 dry-run + 响应里回显实际使用的时点，避免被当成"正常跑"。
  let now: Date | undefined;
  if (body?.now !== undefined && body?.now !== null && body?.now !== '') {
    const t = Date.parse(String(body.now));
    if (!Number.isFinite(t)) {
      return c.json({ error: 'now 需要是 ISO 时间（如 2026-12-31T00:00:00Z）' }, 400);
    }
    now = new Date(t);
  }
  // `lead_ids` 同样只给排障/验收用：把范围限死在指定的几张单上，
  // 免得为了验证写路径把演示库里所有到期线索一起回收到公海。
  const onlyLeadIds = Array.isArray(body?.lead_ids)
    ? (body.lead_ids as unknown[])
        .map((v) => Number(v))
        .filter((n) => Number.isInteger(n) && n > 0)
    : undefined;
  try {
    const { runPoolRecycleScanOnce } = await import(
      '../services/business/pool-recycle.js'
    );
    const out = await runPoolRecycleScanOnce({ dryRun, now, onlyLeadIds });
    if ('running' in out) return c.json({ error: '回收任务正在运行，请稍后重试' }, 409);
    return c.json({ ...out, now: (now ?? new Date()).toISOString() });
  } catch (e) {
    return c.json({ error: `回收扫描失败：${(e as Error).message}` }, 502);
  }
});

// ── 跟进任务（今日待办 / 逾期提醒；事件写统一时间线供客户 360 聚合）────────────

const FOLLOW_UP_OPEN = '待跟进';
const FOLLOW_UP_DONE = '已完成';
const FOLLOW_UP_CANCELLED = '已取消';

/** 跟进任务 owner 隔离：member 仅自己创建的任务，admin 全见（与 CRM 隔离模型一致） */
function followUpScope(user: AuthUser): { sql: string; params: unknown[] } {
  return user.role === 'admin'
    ? { sql: '', params: [] }
    : { sql: ' AND f.owner_user_id = ?', params: [user.id] };
}

/** 本地日期（服务器时区），与 due_at 的 'YYYY-MM-DD' 存储口径一致 */
function todayStr(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function isValidDueDate(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

// 汇总：今日待办 / 逾期 / 未完成总数（CRM 提醒条、驾驶舱共用口径）
crm.get('/follow-ups/summary', (c) => {
  const user = c.get('user') as AuthUser;
  const scope = followUpScope(user);
  const today = todayStr();
  const row = getDb()
    .prepare(
      `SELECT
        COALESCE(SUM(CASE WHEN f.status = '${FOLLOW_UP_OPEN}' AND f.due_at = ? THEN 1 ELSE 0 END), 0) AS due_today,
        COALESCE(SUM(CASE WHEN f.status = '${FOLLOW_UP_OPEN}' AND f.due_at IS NOT NULL AND f.due_at < ? THEN 1 ELSE 0 END), 0) AS overdue,
        COALESCE(SUM(CASE WHEN f.status = '${FOLLOW_UP_OPEN}' THEN 1 ELSE 0 END), 0) AS open_total
      FROM crm_follow_ups f WHERE 1=1${scope.sql}`,
    )
    .get(today, today, ...scope.params) as {
    due_today: number;
    overdue: number;
    open_total: number;
  };
  return c.json({ today, ...row });
});

// 列表：支持 status / customer_id / due=today|overdue 过滤；待跟进在前、按到期日升序
crm.get('/follow-ups', async (c) => {
  const user = c.get('user') as AuthUser;
  const scope = followUpScope(user);
  const status = c.req.query('status');
  const customerId = c.req.query('customer_id');
  const due = c.req.query('due');
  const limit = Math.min(Number(c.req.query('limit')) || 200, 500);
  const today = todayStr();

  const conds: string[] = [];
  const params: unknown[] = [];
  if (status && [FOLLOW_UP_OPEN, FOLLOW_UP_DONE, FOLLOW_UP_CANCELLED].includes(status)) {
    conds.push('f.status = ?');
    params.push(status);
  }
  if (customerId) {
    conds.push('f.customer_id = ?');
    params.push(customerId);
  }
  if (due === 'today') {
    conds.push(`f.status = '${FOLLOW_UP_OPEN}' AND f.due_at = ?`);
    params.push(today);
  } else if (due === 'overdue') {
    conds.push(
      `f.status = '${FOLLOW_UP_OPEN}' AND f.due_at IS NOT NULL AND f.due_at < ?`,
    );
    params.push(today);
  }
  const where = conds.length ? ` AND ${conds.join(' AND ')}` : '';
  const rows = getDb()
    .prepare(
      `SELECT f.* FROM crm_follow_ups f
      WHERE 1=1${scope.sql}${where}
      ORDER BY CASE WHEN f.status = '${FOLLOW_UP_OPEN}' THEN 0 ELSE 1 END, f.due_at ASC, f.created_at DESC
      LIMIT ?`,
    )
    .all(...scope.params, ...params, limit) as Array<Record<string, unknown>>;
  // 客户名从 Odoo 批量取（不再 JOIN 本地 crm_customers，该表已按 docs/168 删除）。
  // Odoo 不可用时名字为空串 —— 任务本身仍然列出，不因读不到名字而整页失败。
  const nameById = await getCustomerNames(
    Array.from(new Set(rows.map((r) => String(r.customer_id || '')).filter(Boolean))),
  );
  return c.json({
    follow_ups: rows.map((r) => ({
      ...r,
      customer_name: nameById.get(String(r.customer_id)) ?? null,
    })),
    today,
  });
});

// 新建：客户必须当前用户可见；owner_user_id 记创建人（谁建谁负责跟进）
crm.post('/follow-ups', async (c) => {
  const user = c.get('user') as AuthUser;
  const body = await c.req.json().catch(() => ({}) as Record<string, unknown>);
  const customerId = String(body.customer_id ?? '');
  const title = String(body.title ?? '').trim();
  if (!customerId || !title) {
    return c.json({ error: '客户与任务内容必填' }, 400);
  }
  const dueAt = body.due_at == null || body.due_at === '' ? null : body.due_at;
  if (dueAt !== null && !isValidDueDate(dueAt)) {
    return c.json({ error: '到期日期格式应为 YYYY-MM-DD' }, 400);
  }
  // 客户在 Odoo 里必须存在（本地 crm_customers 已删，客户主数据只在 Odoo）
  const customer = await getCustomer(customerId);
  if (!customer) return c.json({ error: '客户不存在' }, 404);

  const db = getDb();
  const id = randomUUID();
  db.prepare(
    `INSERT INTO crm_follow_ups (id, owner_user_id, customer_id, title, due_at, status, remark, created_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    user.id,
    customerId,
    title,
    dueAt,
    FOLLOW_UP_OPEN,
    body.remark ? String(body.remark) : null,
    user.id,
  );
  writeAudit({
    ownerUserId: user.id,
    actorId: user.id,
    objectType: 'crm_follow_up',
    objectId: id,
    action: 'create',
    afterSummary: title,
  });
  const row = db.prepare('SELECT * FROM crm_follow_ups WHERE id = ?').get(id);
  return c.json({ follow_up: row }, 201);
});

// 加载一条当前用户可操作的任务（owner 本人或 admin）；不存在统一 404
function loadOwnedFollowUp(
  user: AuthUser,
  id: string,
): Record<string, unknown> | null {
  const row = getDb()
    .prepare('SELECT * FROM crm_follow_ups WHERE id = ?')
    .get(id) as Record<string, unknown> | undefined;
  if (!row) return null;
  if (user.role !== 'admin' && row.owner_user_id !== user.id) return null;
  return row;
}

// 完成
crm.post('/follow-ups/:id/complete', (c) => {
  const user = c.get('user') as AuthUser;
  const row = loadOwnedFollowUp(user, c.req.param('id'));
  if (!row) return c.json({ error: '任务不存在' }, 404);
  if (row.status !== FOLLOW_UP_OPEN) {
    return c.json({ error: '任务已关闭' }, 409);
  }
  getDb()
    .prepare(
      `UPDATE crm_follow_ups SET status = ?, done_at = ?, updated_at = ? WHERE id = ?`,
    )
    .run(FOLLOW_UP_DONE, now(), now(), row.id);
  return c.json({ ok: true });
});

// 取消（软关闭，保留记录）
crm.delete('/follow-ups/:id', (c) => {
  const user = c.get('user') as AuthUser;
  const row = loadOwnedFollowUp(user, c.req.param('id'));
  if (!row) return c.json({ error: '任务不存在' }, 404);
  if (row.status !== FOLLOW_UP_OPEN) {
    return c.json({ error: '任务已关闭' }, 409);
  }
  getDb()
    .prepare(`UPDATE crm_follow_ups SET status = ?, updated_at = ? WHERE id = ?`)
    .run(FOLLOW_UP_CANCELLED, now(), row.id);
  return c.json({ ok: true });
});


export default crm;