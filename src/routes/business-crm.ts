// CRM 后端补齐（§4.1）：联系人、统一时间线、转交审批、公海策略、导入去重、
// 关联对象汇总、外贸档案扩展列。挂载于 /api/business。
// 隔离与可见性模型与 routes/business.ts 一致：公海全员可见；私海 admin 全见、
// member 仅自己；资源不存在一律 404 隐藏。

import { Hono } from 'hono';

import type { Variables } from '../web-context.js';
import { authMiddleware } from '../middleware/auth.js';
import type { AuthUser } from '../types.js';
import { getDb } from '../db.js';
import {
  nowIso,
  randomUUID,
  writeAudit,
  writeTimeline,
  runPoolRecycleIfNeeded,
  VersionConflictError,
  assertVersionedUpdate,
} from '../services/business/shared.js';
import {
  dedupeKeyOf,
  LIFECYCLE_STAGES,
  normalizeLifecycleStage,
} from '../services/business/rules.js';
import {
  resolveUserOrg,
  isMultiseatEnabled,
  crmCustomerLimitOf,
} from '../orgs/org-context.js';

const crm = new Hono<{ Variables: Variables }>();
crm.use('*', authMiddleware);

const now = nowIso;

const PUBLIC_POOL_TAG = '公海';

/**
 * 加载当前用户可见的客户；不存在或不可见统一 404。
 * 可见路径（P0-10 多席位 + 2026-10-23 管理视角）：
 * ① admin 全见 ② 公海 tag ③ owner 本人 ④ org_shared=1 且同 org
 * ⑤ 【2026-10-23 用户拍板】org_owner/org_manager 无条件可见本 org 全部客户
 *   （含成员私有客户——"公司管理账号都能看"；注释中旧红线作废）
 */
function loadVisibleCustomer(
  user: AuthUser,
  id: string,
): Record<string, unknown> | null {
  const row = getDb()
    .prepare('SELECT * FROM crm_customers WHERE id = ? AND deleted_at IS NULL')
    .get(id) as Record<string, unknown> | undefined;
  if (!row) return null;
  if (user.role === 'admin') return row;
  if (String(row.tags ?? '').includes(PUBLIC_POOL_TAG)) return row;
  if (row.owner_user_id === user.id) return row;
  // ⑤ 组织管理视角：org_owner/org_manager 无条件可见本 org 全部客户
  if (isMultiseatEnabled()) {
    const ctx = resolveUserOrg(user.id);
    if (ctx && (ctx.org_role === 'org_owner' || ctx.org_role === 'org_manager')) {
      const ownerOrg = getDb()
        .prepare('SELECT org_id FROM users WHERE id = ?')
        .get(String(row.owner_user_id)) as
        | { org_id: string | null }
        | undefined;
      if (ownerOrg && ownerOrg.org_id === ctx.org_id) return row;
    }
  }
  // ④ 组织共享池：org_shared=1 且客户 owner 与请求者同 org 且组织共享开关开
  if (Number(row.org_shared || 0) === 1) {
    const ctx = resolveUserOrg(user.id);
    if (ctx) {
      const ownerOrg = getDb()
        .prepare('SELECT org_id FROM users WHERE id = ?')
        .get(String(row.owner_user_id)) as
        | { org_id: string | null }
        | undefined;
      if (ownerOrg && ownerOrg.org_id === ctx.org_id) {
        const sharing = getDb()
          .prepare('SELECT crm_sharing_enabled FROM client_orgs WHERE id = ?')
          .get(ctx.org_id) as { crm_sharing_enabled: number } | undefined;
        if (sharing && sharing.crm_sharing_enabled === 1) return row;
      }
    }
  }
  return null;
}

// ── 联系人 ───────────────────────────────────────────────────────────────────

crm.get('/customers/:id/contacts', (c) => {
  const user = c.get('user') as AuthUser;
  const customer = loadVisibleCustomer(user, c.req.param('id'));
  if (!customer) return c.json({ error: '客户不存在' }, 404);
  const rows = getDb()
    .prepare(
      'SELECT * FROM crm_contacts WHERE customer_id = ? AND deleted_at IS NULL ORDER BY is_primary DESC, created_at ASC',
    )
    .all(customer.id);
  return c.json({ contacts: rows });
});

crm.post('/customers/:id/contacts', async (c) => {
  const user = c.get('user') as AuthUser;
  const customer = loadVisibleCustomer(user, c.req.param('id'));
  if (!customer) return c.json({ error: '客户不存在' }, 404);
  const body = await c.req.json().catch(() => null);
  const name = String(body?.name ?? '').trim();
  if (!name) return c.json({ error: '联系人姓名必填' }, 400);
  const id = randomUUID();
  const db = getDb();
  const tx = db.transaction(() => {
    const existing = db
      .prepare(
        'SELECT COUNT(*) AS n FROM crm_contacts WHERE customer_id = ? AND deleted_at IS NULL',
      )
      .get(customer.id) as { n: number };
    const isPrimary = body?.is_primary === true || existing.n === 0;
    if (isPrimary) {
      db.prepare(
        'UPDATE crm_contacts SET is_primary = 0 WHERE customer_id = ?',
      ).run(customer.id);
    }
    db.prepare(
      `INSERT INTO crm_contacts (
        id, customer_id, owner_user_id, name, title, email, phone, language,
        is_primary, notes, created_by, created_at, updated_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      id,
      String(customer.id),
      String(customer.owner_user_id),
      name,
      String(body?.title ?? ''),
      String(body?.email ?? ''),
      String(body?.phone ?? ''),
      String(body?.language ?? ''),
      isPrimary ? 1 : 0,
      String(body?.notes ?? ''),
      user.id,
      now(),
      now(),
    );
  });
  tx();
  writeAudit({
    ownerUserId: String(customer.owner_user_id),
    actorId: user.id,
    objectType: 'crm_contact',
    objectId: id,
    action: 'create',
    afterSummary: `${name} @ ${String(customer.name)}`,
  });
  return c.json(
    {
      contact: getDb()
        .prepare('SELECT * FROM crm_contacts WHERE id = ?')
        .get(id),
    },
    201,
  );
});

crm.patch('/contacts/:cid', async (c) => {
  const user = c.get('user') as AuthUser;
  const contact = getDb()
    .prepare('SELECT * FROM crm_contacts WHERE id = ? AND deleted_at IS NULL')
    .get(c.req.param('cid')) as Record<string, unknown> | undefined;
  if (!contact) return c.json({ error: '联系人不存在' }, 404);
  const customer = loadVisibleCustomer(user, String(contact.customer_id));
  if (!customer) return c.json({ error: '联系人不存在' }, 404);
  const body = await c.req.json().catch(() => null);
  const allowed = ['name', 'title', 'email', 'phone', 'language', 'notes'];
  const sets: string[] = ['updated_at = ?'];
  const params: unknown[] = [now()];
  for (const k of allowed) {
    if (body?.[k] !== undefined) {
      sets.push(`${k} = ?`);
      params.push(String(body[k]));
    }
  }
  if (body?.is_primary === true) {
    getDb()
      .prepare('UPDATE crm_contacts SET is_primary = 0 WHERE customer_id = ?')
      .run(contact.customer_id);
    sets.push('is_primary = 1');
  }
  params.push(contact.id);
  getDb()
    .prepare(`UPDATE crm_contacts SET ${sets.join(', ')} WHERE id = ?`)
    .run(...params);
  return c.json({
    contact: getDb()
      .prepare('SELECT * FROM crm_contacts WHERE id = ?')
      .get(contact.id),
  });
});

crm.delete('/contacts/:cid', (c) => {
  const user = c.get('user') as AuthUser;
  const contact = getDb()
    .prepare('SELECT * FROM crm_contacts WHERE id = ? AND deleted_at IS NULL')
    .get(c.req.param('cid')) as Record<string, unknown> | undefined;
  if (!contact) return c.json({ error: '联系人不存在' }, 404);
  const customer = loadVisibleCustomer(user, String(contact.customer_id));
  if (!customer) return c.json({ error: '联系人不存在' }, 404);
  getDb()
    .prepare(
      'UPDATE crm_contacts SET deleted_at = ?, updated_at = ? WHERE id = ?',
    )
    .run(now(), now(), contact.id);
  writeAudit({
    ownerUserId: String(customer.owner_user_id),
    actorId: user.id,
    objectType: 'crm_contact',
    objectId: String(contact.id),
    action: 'delete',
    beforeSummary: String(contact.name),
  });
  return c.json({ ok: true });
});

// ── 统一时间线 ───────────────────────────────────────────────────────────────

crm.get('/customers/:id/timeline', (c) => {
  const user = c.get('user') as AuthUser;
  const customer = loadVisibleCustomer(user, c.req.param('id'));
  if (!customer) return c.json({ error: '客户不存在' }, 404);
  const type = c.req.query('type') || '';
  const page = Math.max(1, Number(c.req.query('page') ?? 1) || 1);
  const pageSize = Math.min(
    100,
    Math.max(1, Number(c.req.query('page_size') ?? 50) || 50),
  );
  const conds: string[] = ['customer_id = ?'];
  const params: unknown[] = [customer.id];
  if (type) {
    conds.push('event_type = ?');
    params.push(type);
  }
  const total = getDb()
    .prepare(
      `SELECT COUNT(*) AS n FROM crm_timeline_events WHERE ${conds.join(' AND ')}`,
    )
    .get(...params) as { n: number };
  const rows = getDb()
    .prepare(
      `SELECT * FROM crm_timeline_events WHERE ${conds.join(' AND ')} ORDER BY created_at DESC LIMIT ? OFFSET ?`,
    )
    .all(...params, pageSize, (page - 1) * pageSize);
  return c.json({ events: rows, total: total.n, page, page_size: pageSize });
});

const MANUAL_TIMELINE_TYPES = ['note', 'email', 'call', 'task', 'visit'];

crm.post('/customers/:id/timeline', async (c) => {
  const user = c.get('user') as AuthUser;
  const customer = loadVisibleCustomer(user, c.req.param('id'));
  if (!customer) return c.json({ error: '客户不存在' }, 404);
  const body = await c.req.json().catch(() => null);
  const eventType = String(body?.event_type ?? body?.type ?? 'note');
  if (!MANUAL_TIMELINE_TYPES.includes(eventType)) {
    return c.json(
      { error: `event_type 仅支持 ${MANUAL_TIMELINE_TYPES.join('/')}` },
      400,
    );
  }
  const summary = String(body?.summary ?? '').trim();
  if (!summary) return c.json({ error: 'summary 必填' }, 400);
  writeTimeline({
    customerId: String(customer.id),
    ownerUserId: String(customer.owner_user_id),
    eventType,
    summary,
    detail: body?.detail ? String(body.detail) : null,
    refModule: 'manual',
    operatorKind: 'user',
    createdBy: user.id,
  });
  return c.json({ ok: true }, 201);
});

// ── 转交审批 ─────────────────────────────────────────────────────────────────

crm.get('/transfer-requests', (c) => {
  const user = c.get('user') as AuthUser;
  const db = getDb();
  const rows =
    user.role === 'admin'
      ? db
          .prepare(
            `SELECT r.*, cu.name AS customer_name FROM crm_transfer_requests r
            LEFT JOIN crm_customers cu ON cu.id = r.customer_id
            ORDER BY r.created_at DESC LIMIT 100`,
          )
          .all()
      : db
          .prepare(
            `SELECT r.*, cu.name AS customer_name FROM crm_transfer_requests r
            LEFT JOIN crm_customers cu ON cu.id = r.customer_id
            WHERE r.from_user_id = ? OR r.to_user_id = ?
            ORDER BY r.created_at DESC LIMIT 100`,
          )
          .all(user.id, user.id);
  return c.json({ requests: rows });
});

crm.post('/customers/:id/transfer', async (c) => {
  const user = c.get('user') as AuthUser;
  const customer = loadVisibleCustomer(user, c.req.param('id'));
  if (!customer) return c.json({ error: '客户不存在' }, 404);
  const body = await c.req.json().catch(() => null);
  const toUserId = String(body?.to_user_id ?? '').trim();
  if (!toUserId) return c.json({ error: 'to_user_id 必填' }, 400);
  if (toUserId === customer.owner_user_id) {
    return c.json({ error: '目标归属与当前归属相同' }, 400);
  }
  const targetUser = getDb()
    .prepare('SELECT id FROM users WHERE id = ? AND deleted_at IS NULL')
    .get(toUserId);
  if (!targetUser) return c.json({ error: '目标用户不存在' }, 404);
  const pending = getDb()
    .prepare(
      "SELECT id FROM crm_transfer_requests WHERE customer_id = ? AND status = 'pending'",
    )
    .get(customer.id);
  if (pending) return c.json({ error: '该客户已有待处理的转交申请' }, 409);
  const id = randomUUID();
  getDb()
    .prepare(
      `INSERT INTO crm_transfer_requests (
        id, customer_id, owner_user_id, from_user_id, to_user_id, reason,
        status, created_by, created_at, updated_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      id,
      String(customer.id),
      String(customer.owner_user_id),
      String(customer.owner_user_id),
      toUserId,
      String(body?.reason ?? ''),
      'pending',
      user.id,
      now(),
      now(),
    );
  writeAudit({
    ownerUserId: String(customer.owner_user_id),
    actorId: user.id,
    objectType: 'crm_transfer_request',
    objectId: id,
    action: 'create',
    afterSummary: `${String(customer.name)} → ${toUserId}`,
  });
  return c.json(
    {
      request: getDb()
        .prepare('SELECT * FROM crm_transfer_requests WHERE id = ?')
        .get(id),
    },
    201,
  );
});

/** 审批转交：事务内锁客户行校验归属仍等于 from，再改归属与申请状态（§5） */
function decideTransferRequest(
  user: AuthUser,
  requestId: string,
  decision: 'approved' | 'rejected',
  decisionNote: string,
): { error: string; status: 400 | 403 | 404 | 409 } | { ok: true } {
  if (user.role !== 'admin')
    return { error: '仅管理员可审批转交', status: 403 };
  const req = getDb()
    .prepare('SELECT * FROM crm_transfer_requests WHERE id = ?')
    .get(requestId) as Record<string, unknown> | undefined;
  if (!req) return { error: '转交申请不存在', status: 404 };
  if (req.status !== 'pending') {
    return { error: `申请已处理（${String(req.status)}）`, status: 400 };
  }
  const db = getDb();
  try {
    const tx = db.transaction(() => {
      const customer = db
        .prepare('SELECT * FROM crm_customers WHERE id = ?')
        .get(req.customer_id) as Record<string, unknown> | undefined;
      if (!customer || customer.owner_user_id !== req.from_user_id) {
        // 归属已变化：申请自动失效（不回滚审批留痕）
        db.prepare(
          "UPDATE crm_transfer_requests SET status = 'canceled', decision_note = ?, decided_at = ?, updated_at = ? WHERE id = ?",
        ).run('客户归属已变化，申请自动失效', now(), now(), req.id);
        throw new Error('CUSTOMER_MOVED');
      }
      if (decision === 'approved') {
        db.prepare(
          `UPDATE crm_customers SET owner_user_id = ?, claimed_at = ?,
          expected_recycle_at = NULL, pool_entered_at = NULL,
          version = version + 1, updated_at = ? WHERE id = ?`,
        ).run(req.to_user_id, now(), now(), customer.id);
        writeTimeline({
          customerId: String(customer.id),
          ownerUserId: String(req.to_user_id),
          eventType: 'ownership',
          summary: `客户由 ${String(req.from_user_id)} 转交给 ${String(req.to_user_id)}（转交审批通过）`,
          operatorKind: 'user',
          createdBy: user.id,
        });
      }
      db.prepare(
        'UPDATE crm_transfer_requests SET status = ?, approver_id = ?, decision_note = ?, decided_at = ?, updated_at = ? WHERE id = ?',
      ).run(decision, user.id, decisionNote, now(), now(), req.id);
      writeAudit({
        ownerUserId: String(
          decision === 'approved' ? req.to_user_id : req.from_user_id,
        ),
        actorId: user.id,
        objectType: 'crm_transfer_request',
        objectId: String(req.id),
        action: decision,
        beforeSummary: String(customer?.name ?? ''),
        afterSummary: decisionNote || decision,
      });
    });
    tx();
  } catch (e) {
    if (e instanceof Error && e.message === 'CUSTOMER_MOVED') {
      return { error: '客户归属已变化，申请自动失效', status: 409 };
    }
    throw e;
  }
  return { ok: true };
}

crm.post('/transfer-requests/:id/approve', async (c) => {
  const user = c.get('user') as AuthUser;
  const body = await c.req.json().catch(() => ({}));
  const r = decideTransferRequest(
    user,
    c.req.param('id'),
    'approved',
    String(body?.decision_note ?? ''),
  );
  if ('error' in r) return c.json({ error: r.error }, r.status);
  return c.json({ ok: true });
});

crm.post('/transfer-requests/:id/reject', async (c) => {
  const user = c.get('user') as AuthUser;
  const body = await c.req.json().catch(() => ({}));
  const r = decideTransferRequest(
    user,
    c.req.param('id'),
    'rejected',
    String(body?.decision_note ?? ''),
  );
  if ('error' in r) return c.json({ error: r.error }, r.status);
  return c.json({ ok: true });
});

// ── 公海策略 ─────────────────────────────────────────────────────────────────

function ensurePoolPolicy(ownerUserId: string): Record<string, unknown> {
  const db = getDb();
  let row = db
    .prepare('SELECT * FROM crm_pool_policies WHERE owner_user_id = ?')
    .get(ownerUserId) as Record<string, unknown> | undefined;
  if (!row) {
    db.prepare(
      `INSERT INTO crm_pool_policies (
        id, owner_user_id, recycle_days, protection_days, max_holdings,
        claim_cooldown_days, auto_recycle_enabled, updated_by, updated_at
      ) VALUES (?,?,?,?,?,?,?,?,?)`,
    ).run(randomUUID(), ownerUserId, 30, 7, 50, 1, 1, ownerUserId, now());
    row = db
      .prepare('SELECT * FROM crm_pool_policies WHERE owner_user_id = ?')
      .get(ownerUserId) as Record<string, unknown>;
  }
  return row;
}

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
  // 策略变更后立即触发一次回收评估（懒执行、日限频由 shared 层控制）
  const reclaimed = runPoolRecycleIfNeeded(user.id);
  return c.json({
    policy: getDb()
      .prepare('SELECT * FROM crm_pool_policies WHERE owner_user_id = ?')
      .get(user.id),
    reclaimed,
  });
});

// ── 导入去重 ─────────────────────────────────────────────────────────────────

interface ImportRow {
  name: string;
  region: string;
  industry: string;
  stage: string;
  contact_name: string;
  contact_phone: string;
  contact_email: string;
  tags: string[];
}

/** 现有客户的去重键：电话 → 主联系人邮箱 → 名称|区域（与 dedupeKeyOf 同优先级） */
function buildExistingKeyMap(): Map<string, Record<string, unknown>> {
  const db = getDb();
  const customers = db
    .prepare(
      'SELECT id, name, region, contact_phone, contact_email FROM crm_customers WHERE deleted_at IS NULL',
    )
    .all() as Array<Record<string, unknown>>;
  // crm_customers 无 contact_email 列时退回主联系人邮箱
  const hasEmailCol = (() => {
    try {
      db.prepare('SELECT contact_email FROM crm_customers LIMIT 1').get();
      return true;
    } catch {
      return false;
    }
  })();
  const primaryEmails = new Map<string, string>();
  if (!hasEmailCol) {
    const contacts = db
      .prepare(
        "SELECT customer_id, email FROM crm_contacts WHERE deleted_at IS NULL AND is_primary = 1 AND email != ''",
      )
      .all() as Array<{ customer_id: string; email: string }>;
    for (const ct of contacts) primaryEmails.set(ct.customer_id, ct.email);
  }
  const map = new Map<string, Record<string, unknown>>();
  for (const cu of customers) {
    const key = dedupeKeyOf({
      contact_phone: cu.contact_phone as string | null,
      email: hasEmailCol
        ? (cu.contact_email as string | null)
        : (primaryEmails.get(String(cu.id)) ?? null),
      name: cu.name as string | null,
      region: cu.region as string | null,
    });
    if (key && !map.has(key)) map.set(key, cu);
  }
  return map;
}

crm.post('/customers/import', async (c) => {
  const user = c.get('user') as AuthUser;
  const body = await c.req.json().catch(() => null);
  const rows = Array.isArray(body?.customers) ? body.customers : [];
  if (!rows.length) return c.json({ error: 'customers 数组为空' }, 400);
  if (rows.length > 500) return c.json({ error: '单批最多 500 条' }, 400);
  // P0-9②：免费版 CRM 50 客户上限（按组织维度，非 dry_run 时拦截）
  if (!body?.dry_run) {
    const limitError = crmCustomerLimitError(user);
    if (limitError) return c.json({ error: limitError }, 403);
  }
  const dryRun = body?.dry_run === true;
  const mode = String(body?.mode ?? 'skip');
  if (!['skip', 'overwrite'].includes(mode)) {
    return c.json({ error: 'mode 必须为 skip / overwrite' }, 400);
  }
  const idempotencyKey = body?.idempotency_key
    ? String(body.idempotency_key)
    : null;
  // 幂等：同 owner + 同 key 的导入只执行一次，重放返回上次结果（biz_audit_log）
  if (idempotencyKey) {
    const prev = getDb()
      .prepare(
        "SELECT after_summary FROM biz_audit_log WHERE owner_user_id = ? AND object_type = 'import' AND object_id = ? ORDER BY created_at DESC LIMIT 1",
      )
      .get(user.id, idempotencyKey) as { after_summary?: string } | undefined;
    if (prev?.after_summary) {
      try {
        return c.json({ ...JSON.parse(prev.after_summary), replayed: true });
      } catch {
        // 落库摘要损坏则按新导入继续
      }
    }
  }
  const db = getDb();
  const parsed: ImportRow[] = [];
  const invalid: Array<{ index: number; reason: string }> = [];
  (rows as Array<Record<string, unknown>>).forEach((r, i) => {
    const name = String(r?.name ?? '').trim();
    if (!name) {
      invalid.push({ index: i, reason: '缺少 name' });
      return;
    }
    parsed.push({
      name,
      region: String(r?.region ?? r?.country ?? ''),
      industry: String(r?.industry ?? ''),
      stage: String(r?.stage ?? '初步接触'),
      contact_name: String(r?.contact_name ?? ''),
      contact_phone: String(r?.contact_phone ?? ''),
      contact_email: String(r?.contact_email ?? ''),
      tags: Array.isArray(r?.tags) ? r.tags.map(String) : [],
    });
  });
  const existingKeys = buildExistingKeyMap();
  const seen = new Set<string>();
  const toCreate: Array<{ row: ImportRow; key: string | null }> = [];
  const toUpdate: Array<{ row: ImportRow; existing: Record<string, unknown> }> =
    [];
  const skipped: Array<{ index: number; name: string; reason: string }> = [];
  parsed.forEach((r, i) => {
    const key = dedupeKeyOf({
      contact_phone: r.contact_phone,
      email: r.contact_email,
      name: r.name,
      region: r.region,
    });
    const hit = key ? existingKeys.get(key) : undefined;
    if (hit) {
      if (mode === 'overwrite') toUpdate.push({ row: r, existing: hit });
      else skipped.push({ index: i, name: r.name, reason: '与现有客户重复' });
      return;
    }
    if (key && seen.has(key)) {
      skipped.push({ index: i, name: r.name, reason: '批内重复' });
      return;
    }
    if (key) seen.add(key);
    toCreate.push({ row: r, key });
  });
  if (dryRun) {
    return c.json({
      dry_run: true,
      total: rows.length,
      valid: parsed.length,
      invalid,
      would_create: toCreate.length,
      would_update: toUpdate.length,
      would_skip: skipped.length,
      skipped_sample: skipped.slice(0, 20),
    });
  }
  const createdIds: string[] = [];
  const tx = db.transaction(() => {
    for (const { row: r } of toCreate) {
      const id = randomUUID();
      const tags = [PUBLIC_POOL_TAG, ...r.tags];
      db.prepare(
        `INSERT INTO crm_customers (
          id, owner_user_id, name, industry, region, contact_name,
          contact_phone, source, stage, tags, lifecycle_stage, source_import,
          pool_entered_at, version, created_at, updated_at
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,1,?,?)`,
      ).run(
        id,
        user.id,
        r.name,
        r.industry,
        r.region,
        r.contact_name,
        r.contact_phone,
        'import',
        r.stage,
        JSON.stringify(tags),
        r.stage,
        idempotencyKey ?? 'batch',
        now(),
        now(),
        now(),
      );
      if (r.contact_name || r.contact_email || r.contact_phone) {
        db.prepare(
          `INSERT INTO crm_contacts (
            id, customer_id, owner_user_id, name, email, phone, is_primary,
            created_by, created_at, updated_at
          ) VALUES (?,?,?,?,?,?,1,?,?,?)`,
        ).run(
          randomUUID(),
          id,
          user.id,
          r.contact_name || r.contact_email || r.contact_phone,
          r.contact_email,
          r.contact_phone,
          user.id,
          now(),
          now(),
        );
      }
      writeTimeline({
        customerId: id,
        ownerUserId: user.id,
        eventType: 'import',
        summary: `导入建档：${r.name}`,
        operatorKind: 'user',
        createdBy: user.id,
      });
      createdIds.push(id);
    }
    for (const { row: r, existing } of toUpdate) {
      db.prepare(
        `UPDATE crm_customers SET industry = ?, region = ?, contact_name = ?,
        contact_phone = ?, stage = ?, version = version + 1, updated_at = ?
        WHERE id = ?`,
      ).run(
        r.industry || existing.industry,
        r.region || existing.region,
        r.contact_name || existing.contact_name,
        r.contact_phone || existing.contact_phone,
        r.stage || existing.stage,
        now(),
        existing.id,
      );
    }
  });
  tx();
  const result = {
    total: rows.length,
    created: createdIds.length,
    updated: toUpdate.length,
    skipped: skipped.length,
    invalid: invalid.length,
    skipped_sample: skipped.slice(0, 20),
  };
  writeAudit({
    ownerUserId: user.id,
    actorId: user.id,
    objectType: 'import',
    objectId: idempotencyKey ?? randomUUID(),
    action: 'import_result',
    afterSummary: JSON.stringify(result),
  });
  return c.json(result);
});

crm.post('/customers/dedupe-preview', async (c) => {
  const user = c.get('user') as AuthUser;
  void user;
  const body = await c.req.json().catch(() => null);
  const rows = Array.isArray(body?.customers) ? body.customers : [];
  const existingKeys = buildExistingKeyMap();
  const seen = new Set<string>();
  let dupExisting = 0;
  let dupBatch = 0;
  let fresh = 0;
  for (const r of rows as Array<Record<string, unknown>>) {
    const name = String(r?.name ?? '').trim();
    if (!name) continue;
    const key = dedupeKeyOf({
      contact_phone: String(r?.contact_phone ?? ''),
      email: String(r?.contact_email ?? ''),
      name,
      region: String(r?.region ?? r?.country ?? ''),
    });
    if (key && existingKeys.has(key)) dupExisting += 1;
    else if (key && seen.has(key)) dupBatch += 1;
    else fresh += 1;
    if (key) seen.add(key);
  }
  return c.json({
    total: rows.length,
    dup_existing: dupExisting,
    dup_batch: dupBatch,
    fresh,
  });
});

// ── 关联对象汇总（客户 360°）────────────────────────────────────────────────

crm.get('/customers/:id/relations', (c) => {
  const user = c.get('user') as AuthUser;
  const customer = loadVisibleCustomer(user, c.req.param('id'));
  if (!customer) return c.json({ error: '客户不存在' }, 404);
  const db = getDb();
  const cid = String(customer.id);
  const contacts = db
    .prepare(
      'SELECT id, name, title, email, phone, language, is_primary FROM crm_contacts WHERE customer_id = ? AND deleted_at IS NULL ORDER BY is_primary DESC',
    )
    .all(cid);
  const inquiries = db
    .prepare(
      'SELECT id, inquiry_no, title, status, created_at FROM trade_inquiries WHERE customer_id = ? AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 20',
    )
    .all(cid);
  const quotations = db
    .prepare(
      'SELECT id, quotation_no, total_amount, currency, status, created_at FROM trade_quotations WHERE customer_id = ? AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 20',
    )
    .all(cid);
  const orders = db
    .prepare(
      'SELECT id, order_no, total_amount, currency, status, created_at FROM trade_sales_orders WHERE customer_id = ? AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 20',
    )
    .all(cid);
  const mails = db
    .prepare(
      'SELECT id, subject, direction, status, created_at FROM mail_messages WHERE customer_id = ? ORDER BY created_at DESC LIMIT 20',
    )
    .all(cid);
  const todos = db
    .prepare(
      "SELECT id, title, kind, status, due_at FROM biz_todos WHERE ref_id = ? AND status NOT IN ('done','approved','rejected') ORDER BY created_at DESC LIMIT 20",
    )
    .all(cid);
  const knowledge = db
    .prepare(
      `SELECT k.id, k.title, k.type FROM knowledge_relations r
      JOIN knowledge_items k ON k.id = r.item_id AND k.deleted_at IS NULL
      WHERE r.object_type = 'customer' AND r.object_id = ? LIMIT 20`,
    )
    .all(cid);
  const timelineCount = db
    .prepare(
      'SELECT COUNT(*) AS n FROM crm_timeline_events WHERE customer_id = ?',
    )
    .get(cid) as { n: number };
  return c.json({
    contacts,
    inquiries,
    quotations,
    orders,
    mails,
    todos,
    knowledge,
    timeline_count: timelineCount.n,
  });
});

// ── 外贸档案扩展列（乐观锁）─────────────────────────────────────────────────

crm.patch('/customers/:id/trade-profile', async (c) => {
  const user = c.get('user') as AuthUser;
  const customer = loadVisibleCustomer(user, c.req.param('id'));
  if (!customer) return c.json({ error: '客户不存在' }, 404);
  const body = await c.req.json().catch(() => null);
  const expectedVersion = Number(body?.version ?? customer.version);
  if (!Number.isInteger(expectedVersion) || expectedVersion < 1) {
    return c.json({ error: 'version 必须为正整数' }, 400);
  }
  const changes: Record<string, string | number> = {};
  for (const k of [
    'business_profile',
    'risk_notes_360',
    'competitor_info',
    'intent_level',
    'lifecycle_stage',
    'contact_basis',
    'decision_chain',
    'comm_records',
  ]) {
    if (body?.[k] !== undefined) changes[k] = String(body[k]);
  }
  if (body?.deal_probability !== undefined) {
    const p = Number(body.deal_probability);
    if (!Number.isInteger(p) || p < 0 || p > 100) {
      return c.json({ error: 'deal_probability 必须为 0-100 的整数' }, 400);
    }
    changes.deal_probability = p;
  }
  if (body?.unsubscribe_status !== undefined) {
    const v = String(body.unsubscribe_status);
    if (!['none', 'unsubscribed', 'complained'].includes(v)) {
      return c.json(
        { error: 'unsubscribe_status 必须为 none/unsubscribed/complained' },
        400,
      );
    }
    changes.unsubscribe_status = v;
  }
  if (body?.do_not_contact !== undefined) {
    changes.do_not_contact = body.do_not_contact ? 1 : 0;
  }
  if (!Object.keys(changes).length) {
    return c.json({ error: '没有可更新的字段' }, 400);
  }
  const db = getDb();
  let updated: Record<string, unknown>;
  try {
    const tx = db.transaction(() => {
      const sets = Object.keys(changes)
        .map((k) => `${k} = ?`)
        .join(', ');
      const info = db
        .prepare(
          `UPDATE crm_customers SET ${sets}, version = version + 1, updated_at = ?
          WHERE id = ? AND version = ? AND deleted_at IS NULL`,
        )
        .run(...Object.values(changes), now(), customer.id, expectedVersion);
      assertVersionedUpdate(info.changes, expectedVersion);
    });
    tx();
    updated = db
      .prepare('SELECT * FROM crm_customers WHERE id = ?')
      .get(customer.id) as Record<string, unknown>;
  } catch (e) {
    if (e instanceof VersionConflictError) {
      return c.json({ error: '客户已被他人修改，请刷新后重试' }, 409);
    }
    throw e;
  }
  writeAudit({
    ownerUserId: String(customer.owner_user_id),
    actorId: user.id,
    objectType: 'crm_customer',
    objectId: String(customer.id),
    action: 'trade_profile_update',
    afterSummary: Object.keys(changes).join(','),
  });
  return c.json({ customer: updated });
});

// ── 客户 360 聚合时间线：CRM 事件 + 跟进任务 + 询盘/报价/订单/实收/邮件触达 ──

interface Timeline360Event {
  id: string;
  kind: string;
  summary: string;
  detail: string | null;
  amount: number | null;
  currency: string | null;
  status: string | null;
  at: string;
}

crm.get('/customers/:id/timeline360', (c) => {
  const user = c.get('user') as AuthUser;
  const customer = loadVisibleCustomer(user, c.req.param('id'));
  if (!customer) return c.json({ error: '客户不存在' }, 404);
  const customerId = String(customer.id);
  const db = getDb();
  const limit = Math.min(Number(c.req.query('limit')) || 100, 300);
  // 交易类单据跟随创建者隔离：member 仅见自己的，admin 全见
  const tradeOwner =
    user.role === 'admin'
      ? { sql: '', params: [] as unknown[] }
      : { sql: ' AND t.owner_user_id = ?', params: [user.id] };

  const events: Timeline360Event[] = [];

  // 统一时间线事件（手动记录/AI 生成/自动化/阶段变更/归属变更/导入等）
  const crmEvents = db
    .prepare(
      'SELECT id, event_type, summary, detail, created_at FROM crm_timeline_events WHERE customer_id = ? ORDER BY created_at DESC LIMIT ?',
    )
    .all(customerId, limit) as Array<{
    id: string;
    event_type: string;
    summary: string;
    detail: string | null;
    created_at: string;
  }>;
  for (const r of crmEvents) {
    events.push({
      id: r.id,
      kind: `crm_${r.event_type}`,
      summary: r.summary,
      detail: r.detail,
      amount: null,
      currency: null,
      status: null,
      at: r.created_at,
    });
  }

  // 跟进任务
  const followUps = db
    .prepare(
      'SELECT id, title, status, due_at, created_at FROM crm_follow_ups WHERE customer_id = ? ORDER BY created_at DESC LIMIT ?',
    )
    .all(customerId, limit) as Array<{
    id: string;
    title: string;
    status: string;
    due_at: string | null;
    created_at: string;
  }>;
  for (const r of followUps) {
    events.push({
      id: r.id,
      kind: 'follow_up',
      summary: `跟进任务：${r.title}`,
      detail: r.due_at ? `到期 ${r.due_at}` : null,
      amount: null,
      currency: null,
      status: r.status,
      at: r.created_at,
    });
  }

  // 询盘
  const inquiries = db
    .prepare(
      `SELECT t.id, t.inquiry_no, t.title, t.status, t.currency, t.created_at FROM trade_inquiries t
      WHERE t.customer_id = ? AND t.deleted_at IS NULL${tradeOwner.sql}
      ORDER BY t.created_at DESC LIMIT ?`,
    )
    .all(customerId, ...tradeOwner.params, limit) as Array<{
    id: string;
    inquiry_no: string;
    title: string;
    status: string;
    currency: string;
    created_at: string;
  }>;
  for (const r of inquiries) {
    events.push({
      id: r.id,
      kind: 'inquiry',
      summary: `询盘 ${r.inquiry_no}`,
      detail: r.title,
      amount: null,
      currency: r.currency,
      status: r.status,
      at: r.created_at,
    });
  }

  // 报价单
  const quotations = db
    .prepare(
      `SELECT t.id, t.quotation_no, t.total_amount, t.currency, t.status, t.created_at FROM trade_quotations t
      WHERE t.customer_id = ? AND t.deleted_at IS NULL${tradeOwner.sql}
      ORDER BY t.created_at DESC LIMIT ?`,
    )
    .all(customerId, ...tradeOwner.params, limit) as Array<{
    id: string;
    quotation_no: string;
    total_amount: number;
    currency: string;
    status: string;
    created_at: string;
  }>;
  for (const r of quotations) {
    events.push({
      id: r.id,
      kind: 'quotation',
      summary: `报价单 ${r.quotation_no}`,
      detail: null,
      amount: r.total_amount,
      currency: r.currency,
      status: r.status,
      at: r.created_at,
    });
  }

  // 销售订单
  const orders = db
    .prepare(
      `SELECT t.id, t.order_no, t.total_amount, t.currency, t.status, t.created_at FROM trade_sales_orders t
      WHERE t.customer_id = ? AND t.deleted_at IS NULL${tradeOwner.sql}
      ORDER BY t.created_at DESC LIMIT ?`,
    )
    .all(customerId, ...tradeOwner.params, limit) as Array<{
    id: string;
    order_no: string;
    total_amount: number;
    currency: string;
    status: string;
    created_at: string;
  }>;
  for (const r of orders) {
    events.push({
      id: r.id,
      kind: 'order',
      summary: `销售订单 ${r.order_no}`,
      detail: null,
      amount: r.total_amount,
      currency: r.currency,
      status: r.status,
      at: r.created_at,
    });
  }

  // 实收回款（挂在客户订单上的 actual 记录）
  const payments = db
    .prepare(
      `SELECT r.id, r.amount, r.currency, r.paid_at, o.order_no FROM trade_receivables r
      JOIN trade_sales_orders o ON o.id = r.order_id
      WHERE o.customer_id = ? AND r.kind = 'actual' AND o.deleted_at IS NULL${tradeOwner.sql}
      ORDER BY r.paid_at DESC LIMIT ?`,
    )
    .all(customerId, ...tradeOwner.params, limit) as Array<{
    id: string;
    amount: number;
    currency: string;
    paid_at: string | null;
    order_no: string;
  }>;
  for (const r of payments) {
    events.push({
      id: r.id,
      kind: 'payment',
      summary: `实收回款（${r.order_no}）`,
      detail: null,
      amount: r.amount,
      currency: r.currency,
      status: null,
      at: r.paid_at || '',
    });
  }

  // 开发信/邮件触达（已发送）
  const mails = db
    .prepare(
      `SELECT r.id, r.sent_at, r.status, cs.name AS campaign_name, cs.subject FROM mail_campaign_recipients r
      JOIN mail_campaigns cs ON cs.id = r.campaign_id
      WHERE r.customer_id = ? AND r.sent_at IS NOT NULL
      ORDER BY r.sent_at DESC LIMIT ?`,
    )
    .all(customerId, limit) as Array<{
    id: string;
    sent_at: string;
    status: string;
    campaign_name: string;
    subject: string | null;
  }>;
  for (const r of mails) {
    events.push({
      id: r.id,
      kind: 'mail',
      summary: `邮件触达：${r.subject || r.campaign_name}`,
      detail: null,
      amount: null,
      currency: null,
      status: r.status,
      at: r.sent_at,
    });
  }

  // 一对一沟通邮件（非活动）：收发记录 + 首次打开。member 仅见自己的邮件，
  // 与活动触达（全员可见的触达事实）区分。
  const mailOwner =
    user.role === 'admin'
      ? { sql: '', params: [] as unknown[] }
      : { sql: ' AND m.owner_user_id = ?', params: [user.id] };
  const oneToOneMails = db
    .prepare(
      `SELECT m.id, m.subject, m.snippet, m.status, m.sent_at, m.created_at,
      (SELECT MIN(e.occurred_at) FROM mail_delivery_events e WHERE e.message_id = m.id AND e.event_type = 'opened') AS opened_at
      FROM mail_messages m WHERE m.customer_id = ? AND m.campaign_id IS NULL${mailOwner.sql}
      ORDER BY m.created_at DESC LIMIT ?`,
    )
    .all(customerId, ...mailOwner.params, limit) as Array<{
    id: string;
    subject: string | null;
    snippet: string | null;
    status: string;
    sent_at: string | null;
    created_at: string;
    opened_at: string | null;
  }>;
  for (const r of oneToOneMails) {
    events.push({
      id: r.id,
      kind: 'email',
      summary: `一对一邮件：${r.subject || '（无主题）'}`,
      detail: r.opened_at
        ? `客户已打开（${r.opened_at.slice(0, 16).replace('T', ' ')}）`
        : r.snippet,
      amount: null,
      currency: null,
      status: r.status,
      at: r.sent_at || r.created_at,
    });
  }

  events.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  return c.json({
    events: events.slice(0, limit),
    total: events.length,
    customer_name: customer.name,
  });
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
crm.get('/follow-ups', (c) => {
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
      `SELECT f.*, c.name AS customer_name FROM crm_follow_ups f
      LEFT JOIN crm_customers c ON c.id = f.customer_id
      WHERE 1=1${scope.sql}${where}
      ORDER BY CASE WHEN f.status = '${FOLLOW_UP_OPEN}' THEN 0 ELSE 1 END, f.due_at ASC, f.created_at DESC
      LIMIT ?`,
    )
    .all(...scope.params, ...params, limit);
  return c.json({ follow_ups: rows, today });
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
  const customer = loadVisibleCustomer(user, customerId);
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
  writeTimeline({
    customerId,
    ownerUserId: String(customer.owner_user_id),
    eventType: 'task',
    summary: `新建跟进任务：${title}`,
    detail: dueAt ? `到期 ${dueAt}` : null,
    refModule: 'crm_follow_up',
    refId: id,
    operatorKind: 'user',
    createdBy: user.id,
  });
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
  writeTimeline({
    customerId: String(row.customer_id),
    ownerUserId: String(row.owner_user_id),
    eventType: 'task',
    summary: `完成跟进任务：${String(row.title)}`,
    refModule: 'crm_follow_up',
    refId: String(row.id),
    operatorKind: 'user',
    createdBy: user.id,
  });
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
  writeTimeline({
    customerId: String(row.customer_id),
    ownerUserId: String(row.owner_user_id),
    eventType: 'task',
    summary: `取消跟进任务：${String(row.title)}`,
    refModule: 'crm_follow_up',
    refId: String(row.id),
    operatorKind: 'user',
    createdBy: user.id,
  });
  return c.json({ ok: true });
});

// ── 商机管道看板（批三）：7 段生命周期分列 + 停滞预警 ────────────────────────

const STAGNANT_DAYS = 14;

/** 管道客户范围：排除公海与已删除；member 仅自己的私海客户 */
function pipelineScope(user: AuthUser): { sql: string; params: unknown[] } {
  const base = ' AND c.deleted_at IS NULL AND NOT ' + publicPoolConditionCs('c');
  return user.role === 'admin'
    ? { sql: base, params: [] }
    : { sql: base + ' AND c.owner_user_id = ?', params: [user.id] };
}

/** publicPoolCondition 的本文件别名封装（rules 里的实现要求表别名） */
function publicPoolConditionCs(alias: string): string {
  return `EXISTS (SELECT 1 FROM json_each(${alias}.tags) WHERE json_each.value = '公海')`;
}

crm.get('/pipeline', (c) => {
  const user = c.get('user') as AuthUser;
  const scope = pipelineScope(user);
  const cutoff = new Date(
    Date.now() - STAGNANT_DAYS * 86_400_000,
  ).toISOString();
  const rows = getDb()
    .prepare(
      `SELECT c.id, c.name, c.region, c.lifecycle_stage, c.stage, c.intent_level,
      c.deal_probability, c.intent_product, c.updated_at, c.tags,
      (SELECT MAX(e.created_at) FROM crm_timeline_events e WHERE e.customer_id = c.id) AS last_event_at
      FROM crm_customers c WHERE 1=1${scope.sql}
      ORDER BY c.updated_at DESC LIMIT 500`,
    )
    .all(...scope.params) as Array<Record<string, unknown>>;
  const isPool = (r: Record<string, unknown>) =>
    String(r.tags ?? '').includes(PUBLIC_POOL_TAG);
  const stages = LIFECYCLE_STAGES.map((stage) => ({
    stage,
    customers: [] as Array<Record<string, unknown>>,
  }));
  let stagnantCount = 0;
  for (const r of rows) {
    if (isPool(r)) continue;
    const lastActivity = [r.updated_at, r.last_event_at]
      .filter(Boolean)
      .sort()
      .pop() as string | undefined;
    const stagnant = Boolean(lastActivity && lastActivity <= cutoff);
    if (stagnant) stagnantCount += 1;
    const bucket = stages.find((s) => s.stage === r.lifecycle_stage);
    const { tags: _tags, ...rest } = r;
    void _tags;
    (bucket ?? stages[0]).customers.push({ ...rest, stagnant });
  }
  return c.json({
    stages,
    stagnant_count: stagnantCount,
    stagnant_days: STAGNANT_DAYS,
    cutoff,
  });
});

/** 看板拖拽改阶段：校验 7 段口径、追加流转历史、写统一时间线 */
crm.patch('/customers/:id/stage', async (c) => {
  const user = c.get('user') as AuthUser;
  const customer = loadVisibleCustomer(user, c.req.param('id'));
  if (!customer) return c.json({ error: '客户不存在' }, 404);
  if (
    user.role !== 'admin' &&
    String(customer.owner_user_id) !== user.id
  ) {
    return c.json({ error: '仅客户归属人或管理员可调整阶段' }, 403);
  }
  const body = await c.req.json().catch(() => null);
  const nextStage = normalizeLifecycleStage(body?.stage);
  const oldStage = String(customer.lifecycle_stage ?? '') || '线索';
  if (nextStage === oldStage) return c.json({ ok: true, unchanged: true });
  const db = getDb();
  let history: unknown[] = [];
  try {
    const parsed = JSON.parse(String(customer.stage_history ?? '[]')) as unknown;
    if (Array.isArray(parsed)) history = parsed;
  } catch {
    history = [];
  }
  history.push({ stage: nextStage, at: now(), note: '管道看板拖拽' });
  const tx = db.transaction(() => {
    db.prepare(
      `UPDATE crm_customers SET lifecycle_stage = ?, stage_history = ?,
      version = version + 1, updated_at = ? WHERE id = ? AND deleted_at IS NULL`,
    ).run(nextStage, JSON.stringify(history), now(), customer.id);
    writeTimeline({
      customerId: String(customer.id),
      ownerUserId: String(customer.owner_user_id),
      eventType: 'stage',
      summary: `阶段流转：${oldStage} → ${nextStage}`,
      refModule: 'crm',
      refId: String(customer.id),
      operatorKind: 'user',
      createdBy: user.id,
    });
  });
  tx();
  writeAudit({
    ownerUserId: String(customer.owner_user_id),
    actorId: user.id,
    objectType: 'crm_customer',
    objectId: String(customer.id),
    action: 'stage_change',
    beforeSummary: oldStage,
    afterSummary: nextStage,
  });
  const updated = db
    .prepare('SELECT * FROM crm_customers WHERE id = ?')
    .get(customer.id) as Record<string, unknown>;
  return c.json({ customer: updated });
});

// ── 公海策略可视化（批三）：规则 + 持有量 + 回收倒计时 ──────────────────────

crm.get('/pool/strategy', (c) => {
  const user = c.get('user') as AuthUser;
  const db = getDb();
  const policy = ensurePoolPolicy(user.id);
  const nowMs = Date.now();
  const soonCutoff = new Date(nowMs + 7 * 86_400_000).toISOString();
  const ownerSql = user.role === 'admin' ? '' : ' AND c.owner_user_id = ?';
  const ownerParams = user.role === 'admin' ? [] : [user.id];
  const holdings = db
    .prepare(
      `SELECT COUNT(*) AS n FROM crm_customers c
      WHERE c.deleted_at IS NULL AND NOT ${publicPoolConditionCs('c')}${ownerSql}`,
    )
    .get(...ownerParams) as { n: number };
  const poolTotal = db
    .prepare(
      `SELECT COUNT(*) AS n FROM crm_customers c
      WHERE c.deleted_at IS NULL AND ${publicPoolConditionCs('c')}`,
    )
    .get() as { n: number };
  const countdown = db
    .prepare(
      `SELECT c.id, c.name, c.lifecycle_stage, c.owner_user_id, c.expected_recycle_at,
      u.display_name AS owner_name FROM crm_customers c
      LEFT JOIN users u ON u.id = c.owner_user_id
      WHERE c.deleted_at IS NULL AND c.expected_recycle_at IS NOT NULL
      AND NOT ${publicPoolConditionCs('c')}${ownerSql}
      ORDER BY c.expected_recycle_at ASC LIMIT 50`,
    )
    .all(...ownerParams) as Array<Record<string, unknown>>;
  const overdue = countdown.filter(
    (r) => String(r.expected_recycle_at) <= new Date(nowMs).toISOString(),
  );
  const upcoming = countdown.filter(
    (r) =>
      String(r.expected_recycle_at) > new Date(nowMs).toISOString() &&
      String(r.expected_recycle_at) <= soonCutoff,
  );
  return c.json({
    policy,
    holdings: holdings.n,
    pool_total: poolTotal.n,
    upcoming,
    overdue,
    auto_recycle_enabled: Boolean(policy.auto_recycle_enabled),
  });
});

// ── 组织共享池（P0-10：默认私有，可主动共享；共享池留在组织）─────────────

/**
 * 免费版 50 客户上限校验（P0-9②）：创建/导入路径共用。
 * 多席位开启且 org plan=free 时按组织维度计数（组织内全部未删客户）。
 */
function crmCustomerLimitError(user: AuthUser): string | null {
  const ctx = resolveUserOrg(user.id);
  if (!ctx) return null;
  const limit = crmCustomerLimitOf(ctx.plan);
  if (limit === -1) return null;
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
    return `免费体验版最多可管理 ${limit} 个客户，升级标准版后客户数量不限`;
  }
  return null;
}

/** POST /customers/:id/share → 共享我的客户到组织共享池（受组织开关约束）。 */
crm.post('/customers/:id/share', (c) => {
  const user = c.get('user') as AuthUser;
  const customer = loadVisibleCustomer(user, c.req.param('id'));
  if (!customer) return c.json({ error: '客户不存在' }, 404);
  if (String(customer.owner_user_id) !== user.id) {
    return c.json({ error: '仅客户归属人可共享' }, 403);
  }
  const ctx = resolveUserOrg(user.id);
  if (!ctx) return c.json({ error: '组织功能未启用' }, 403);
  const sharing = getDb()
    .prepare('SELECT crm_sharing_enabled FROM client_orgs WHERE id = ?')
    .get(ctx.org_id) as { crm_sharing_enabled: number } | undefined;
  if (!sharing || sharing.crm_sharing_enabled !== 1) {
    return c.json({ error: '组织已关闭客户共享功能，请联系组织管理员开启' }, 403);
  }
  getDb()
    .prepare('UPDATE crm_customers SET org_shared = 1, updated_at = ? WHERE id = ?')
    .run(now(), String(customer.id));
  writeAudit({
    ownerUserId: String(customer.owner_user_id),
    actorId: user.id,
    objectType: 'crm_customer',
    objectId: String(customer.id),
    action: 'org_share',
    afterSummary: `共享到组织池：${String(customer.name)}`,
  });
  return c.json({ ok: true, shared: true });
});

/** DELETE /customers/:id/share → 取消共享（仅客户 owner 本人）。 */
crm.delete('/customers/:id/share', (c) => {
  const user = c.get('user') as AuthUser;
  const customer = loadVisibleCustomer(user, c.req.param('id'));
  if (!customer) return c.json({ error: '客户不存在' }, 404);
  if (String(customer.owner_user_id) !== user.id) {
    return c.json({ error: '仅客户归属人可取消共享' }, 403);
  }
  getDb()
    .prepare('UPDATE crm_customers SET org_shared = 0, updated_at = ? WHERE id = ?')
    .run(now(), String(customer.id));
  writeAudit({
    ownerUserId: String(customer.owner_user_id),
    actorId: user.id,
    objectType: 'crm_customer',
    objectId: String(customer.id),
    action: 'org_unshare',
    afterSummary: `取消组织共享：${String(customer.name)}`,
  });
  return c.json({ ok: true, shared: false });
});

export default crm;
