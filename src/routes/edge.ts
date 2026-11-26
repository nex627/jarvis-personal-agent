/**
 * 端云协作域 API（/api/edge/*，authMiddleware）。
 *
 * T01 范围（骨架 + 恢复码票据全链路）：
 *   - POST /recovery/verify-ticket   成员客户端校验票据（30 分钟一次性）
 *   - POST /recovery/consume         票据核销 + 恢复审计落库
 *   - POST /outbox                   上行批量（scope 白名单 + 客户端事件 id 幂等）
 *   - POST /count-report             Q1 本地计数心跳（聚合数字无明细）
 *   - POST /status                   客户端本地库状态上报（观测）
 *   - GET  /switches                 组织开关只读（登录用户即可见，驱动客户端缓存）
 *
 * 数据红线：
 *   - 恢复码明文永不出现（本文件只见过 ticketId 与校验结果）；
 *   - outbox scope 白名单外整批 400（§8.2 代码级守卫）；
 *   - 积分/多席位挂钩点零改动。
 *
 * ── 为什么「没有调用方」也留着（2026-11-25 决策，docs/172）────────────────
 *
 * 这 16 个端点服务的是**端云协同私有化**这一交付形态：
 *   客户机房里放业务数据与本地库，云端只保留账号、许可证、恢复审批、远程开关。
 * 对应的分工是：
 *   - recovery/*        设备丢失或人员变更时，凭云端签发的票据**审批后**取回数据；
 *   - outbox / 计数 / 状态  端把动作与聚合计数上行（只报数字，不报明细）；
 *   - switches          云端下发的组织开关（客户端缓存）；
 *   - migrate/*         云端 ↔ 本地 的数据整体搬迁（客户从云版转私有化，或反之）；
 *   - doc/*             纯网页端没有桌面桥时，文档上云跑识别。
 *
 * 现状：目前**没有私有化客户**，所以上述链路全部零调用、相关表（edge_docs /
 * edge_client_status / outbox_events）均为 0 行。这是「预留未启用」，**不是死代码**。
 *
 * ⚠️ 不要因为「没人调」就删：这是私有化交付的现成配套。曾经有一次清理提议要删
 *   `migrate/*`（理由是客户已统一 Odoo、本地无客户副本），该理由只在「纯孤岛」
 *   形态下成立；一旦客户要求数据落自己机房，`migrate` 正是搬迁通道。
 *
 * 反过来，**纯孤岛私有化**（整套装客户机房、与云端不通信）不需要本文件任何端点 ——
 * 那时应当整段不挂载，而不是删代码。
 */

import { Hono } from 'hono';
import crypto from 'node:crypto';

import type { Variables } from '../web-context.js';
import { authMiddleware } from '../middleware/auth.js';
import type { AuthUser } from '../types.js';
import { getDb } from '../db.js';
import { resolveUserOrg } from '../orgs/org-context.js';
import { getSystemSettings } from '../runtime-config.js';
import { shanghaiDateKey } from '../credits/credit-config.js';

/** 上行事件 scope 白名单（§8.2：新增上行数据种类 = 改代码改文档） */
export const OUTBOX_SCOPES = [
  'share_action',
  'count_report',
  'recovery_audit',
  'chat_append',
  'task_result',
  'edge_status',
] as const;

export const edgeRoutes = new Hono<{ Variables: Variables }>();
edgeRoutes.use('*', authMiddleware);

function currentUser(c: any): AuthUser {
  return c.get('user') as AuthUser;
}

/** 当前用户组织上下文（无组织 = 个人版，恢复/开关接口不可用）。 */
function requireOrgOf(userId: string): { org_id: string } {
  const ctx = resolveUserOrg(userId);
  if (!ctx) throw new Error('NO_ORG_CONTEXT');
  return ctx;
}

// ── 恢复申请（成员本人提交；org_owner 在 /api/org/recovery-requests 审批签发） ──

edgeRoutes.post('/recovery/request', async (c) => {
  const user = currentUser(c);
  const body = (await c.req.json().catch(() => ({}))) as {
    deviceId?: string;
    deviceName?: string;
    note?: string;
  };
  if (!body.deviceId) return c.json({ error: '缺少设备标识' }, 400);
  let orgId: string;
  try {
    orgId = requireOrgOf(user.id).org_id;
  } catch {
    return c.json({ error: '个人版账号无组织上下文' }, 403);
  }
  // 同设备已有 pending/issued 申请则幂等返回（成员重复点击不堆积申请卡）
  const existing = getDb()
    .prepare(
      `SELECT id FROM recovery_requests
       WHERE org_id = ? AND user_id = ? AND device_id = ? AND status IN ('pending','issued')
       ORDER BY created_at DESC LIMIT 1`,
    )
    .get(orgId, user.id, body.deviceId) as { id: string } | undefined;
  if (existing) return c.json({ ok: true, requestId: existing.id, duplicated: true });

  const id = `rr_${crypto.randomBytes(12).toString('hex')}`;
  const now = new Date().toISOString();
  getDb()
    .prepare(
      `INSERT INTO recovery_requests (id, org_id, user_id, device_id, device_name, status, note, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
    )
    .run(id, orgId, user.id, body.deviceId, body.deviceName ?? null, body.note ?? null, now, now);
  return c.json({ ok: true, requestId: id });
});

/** GET /recovery/my-requests → 成员本人申请状态（等待页轮询）。 */
edgeRoutes.get('/recovery/my-requests', (c) => {
  const user = currentUser(c);
  const rows = getDb()
    .prepare(
      `SELECT id, device_id, device_name, status, note, created_at, updated_at FROM recovery_requests
       WHERE user_id = ? ORDER BY created_at DESC LIMIT 20`,
    )
    .all(user.id);
  return c.json({ items: rows });
});

// ── 恢复凭证（D4：默认 30 分钟、云端可配置、同申请可重签） ─────────────────

export function recoveryTicketTtlMinutes(): number {
  return getSystemSettings().recoveryTicketTtlMinutes;
}

/** 签发凭证（org.ts 的签发端点调用；此处纯函数便于单测）。 */
export function issueRecoveryTicket(options: {
  orgId: string;
  targetUserId: string;
  deviceId: string;
  requestId: string | null;
  issuedBy: string;
  ttlMinutes?: number;
}): { ticketId: string; expiresAt: string } {
  const ttl = options.ttlMinutes ?? recoveryTicketTtlMinutes();
  const ticketId = `rt_${crypto.randomBytes(16).toString('hex')}`;
  const now = new Date();
  const expiresAt = new Date(now.getTime() + ttl * 60_000).toISOString();
  getDb()
    .prepare(
      `INSERT INTO recovery_tickets (id, org_id, target_user_id, device_id, request_id, expires_at, issued_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      ticketId,
      options.orgId,
      options.targetUserId,
      options.deviceId,
      options.requestId,
      expiresAt,
      options.issuedBy,
      now.toISOString(),
    );
  // 同申请旧凭证全部立即失效（D4 一键重签语义：新凭证签出 = 旧凭证吊销）
  if (options.requestId) {
    getDb()
      .prepare(
        `UPDATE recovery_tickets SET revoked_at = ?
         WHERE request_id = ? AND id != ? AND used_at IS NULL AND revoked_at IS NULL`,
      )
      .run(now.toISOString(), options.requestId, ticketId);
  }
  return { ticketId, expiresAt };
}

/** 校验凭证（未过期 / 未使用 / 未吊销 / 归属匹配）。 */
export function verifyRecoveryTicket(options: {
  ticketId: string;
  userId: string;
  deviceId?: string;
}): { valid: boolean; reason?: 'expired' | 'used' | 'not_found' | 'revoked' | 'user_mismatch' } {
  const row = getDb()
    .prepare('SELECT * FROM recovery_tickets WHERE id = ?')
    .get(options.ticketId) as
    | {
        org_id: string; target_user_id: string; device_id: string;
        expires_at: string; used_at: string | null; revoked_at: string | null;
      }
    | undefined;
  if (!row) return { valid: false, reason: 'not_found' };
  if (row.revoked_at) return { valid: false, reason: 'revoked' };
  if (row.used_at) return { valid: false, reason: 'used' };
  if (new Date(row.expires_at).getTime() <= Date.now()) return { valid: false, reason: 'expired' };
  if (row.target_user_id !== options.userId) return { valid: false, reason: 'user_mismatch' };
  if (options.deviceId && row.device_id !== options.deviceId) return { valid: false, reason: 'user_mismatch' };
  return { valid: true };
}

/** 核销凭证 + 写审计（成功/失败都留痕）。 */
export function consumeRecoveryTicket(options: {
  ticketId: string;
  userId: string;
  deviceId: string;
  result: 'success' | 'wrong_code' | 'ticket_invalid';
}): boolean {
  const row = getDb()
    .prepare('SELECT org_id FROM recovery_tickets WHERE id = ?')
    .get(options.ticketId) as { org_id: string } | undefined;
  const now = new Date().toISOString();
  if (row && options.result === 'success') {
    getDb()
      .prepare('UPDATE recovery_tickets SET used_at = ? WHERE id = ? AND used_at IS NULL')
      .run(now, options.ticketId);
    if (options.ticketId.startsWith('rt_')) {
      const requestId = (
        getDb().prepare('SELECT request_id FROM recovery_tickets WHERE id = ?').get(options.ticketId) as
          { request_id: string | null }
      )?.request_id;
      if (requestId) {
        getDb()
          .prepare("UPDATE recovery_requests SET status = 'used', updated_at = ? WHERE id = ?")
          .run(now, requestId);
      }
    }
  }
  getDb()
    .prepare(
      `INSERT INTO recovery_audit (org_id, user_id, device_id, recovery_code_rv, result, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(
      row?.org_id ?? '',
      options.userId,
      options.deviceId,
      currentOrgRecoveryRv(row?.org_id ?? ''),
      options.result,
      now,
    );
  return true;
}

function currentOrgRecoveryRv(orgId: string): number {
  if (!orgId) return 0;
  const row = getDb().prepare('SELECT recovery_code_rv FROM client_orgs WHERE id = ?').get(orgId) as
    | { recovery_code_rv: number }
    | undefined;
  return Number(row?.recovery_code_rv ?? 0);
}

// ── HTTP 端点 ───────────────────────────────────────────────────────────────

/** POST /recovery/verify-ticket —— 成员客户端恢复前校验。 */
edgeRoutes.post('/recovery/verify-ticket', async (c) => {
  const user = currentUser(c);
  const body = (await c.req.json().catch(() => ({}))) as { ticketId?: string; deviceId?: string };
  if (!body.ticketId) return c.json({ valid: false, reason: 'not_found', message: '缺少凭证号' }, 400);
  const result = verifyRecoveryTicket({
    ticketId: body.ticketId,
    userId: user.id,
    deviceId: body.deviceId,
  });
  if (!result.valid) {
    const messages: Record<string, string> = {
      expired: '这张凭证已过期（有效 30 分钟）。请让您的组织负责人在"恢复申请"里重新签发一张，您不用再提交申请。',
      used: '这张凭证已被使用（凭证为一次性）。如需再次恢复，请重新申请。',
      revoked: '这张凭证已失效（已被重新签发替代）。请向您的组织负责人索要最新凭证。',
      not_found: '凭证不存在，请核对凭证号。',
      user_mismatch: '凭证与当前账号不匹配，请确认使用本人凭证。',
    };
    return c.json({ valid: false, reason: result.reason, message: messages[result.reason ?? 'not_found'] }, 403);
  }
  const row = getDb()
    .prepare('SELECT org_id, target_user_id, device_id FROM recovery_tickets WHERE id = ?')
    .get(body.ticketId) as { org_id: string; target_user_id: string; device_id: string } | undefined;
  return c.json({
    valid: true,
    orgId: row?.org_id,
    targetUserId: row?.target_user_id,
    deviceId: row?.device_id,
    recoveryCodeRv: currentOrgRecoveryRv(row?.org_id ?? ''),
  });
});

/** POST /recovery/consume —— 恢复结果上报（票据核销 + 审计）。 */
edgeRoutes.post('/recovery/consume', async (c) => {
  const user = currentUser(c);
  const body = (await c.req.json().catch(() => ({}))) as {
    ticketId?: string;
    deviceId?: string;
    result?: 'success' | 'wrong_code' | 'ticket_invalid';
  };
  if (!body.ticketId || !body.result) return c.json({ error: '参数不完整' }, 400);
  consumeRecoveryTicket({
    ticketId: body.ticketId,
    userId: user.id,
    deviceId: body.deviceId ?? '',
    result: body.result,
  });
  return c.json({ ok: true });
});

// ── outbox 上行（scope 白名单 + 幂等） ─────────────────────────────────────

edgeRoutes.post('/outbox', async (c) => {
  const user = currentUser(c);
  const body = (await c.req.json().catch(() => ({}))) as {
    events?: Array<{ id: string; scope: string; payload?: Record<string, unknown> }>;
  };
  const events = Array.isArray(body.events) ? body.events : [];
  if (events.length === 0) return c.json({ error: '事件列表为空' }, 400);

  // 白名单外整批拒绝（§8.2：不可配置绕过）
  const invalid = events.filter((e) => !(OUTBOX_SCOPES as readonly string[]).includes(e.scope));
  if (invalid.length > 0) {
    return c.json(
      { error: `存在不允许的上行数据类型：${[...new Set(invalid.map((e) => e.scope))].join(', ')}` },
      400,
    );
  }

  let orgId = '';
  try {
    orgId = requireOrgOf(user.id).org_id;
  } catch {
    return c.json({ error: '个人版账号无组织上下文' }, 403);
  }

  const accepted: string[] = [];
  const rejected: Array<{ id: string; reason: string }> = [];
  const now = new Date().toISOString();
  const insert = getDb().prepare(
    `INSERT OR IGNORE INTO outbox_events (id, org_id, user_id, scope, payload, received_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );
  for (const event of events) {
    if (!event.id || typeof event.id !== 'string' || event.id.length > 128) {
      rejected.push({ id: String(event.id ?? ''), reason: '事件 id 非法' });
      continue;
    }
    const info = insert.run(
      event.id,
      orgId,
      user.id,
      event.scope,
      JSON.stringify(event.payload ?? {}),
      now,
    );
    if (info.changes === 1) {
      accepted.push(event.id);
      handleOutboxEvent(event.scope, event.payload ?? {}, orgId, user.id, now);
    } else {
      accepted.push(event.id); // 幂等：重复受理视为成功（不重复处理）
    }
  }
  return c.json({ accepted, rejected });
});

/**
 * 受理即处理（同步小事务；T03 sync 完善后可改异步批量）。
 * T01 只落地三类：计数心跳 / 恢复审计冗余（本地已写 recovery_audit，这里双写防
 * outbox 丢失）/ 状态观测。share/chat/task 由 T03/T04 接管。
 */
function handleOutboxEvent(
  scope: string,
  payload: Record<string, unknown>,
  orgId: string,
  userId: string,
  now: string,
): void {
  if (scope === 'count_report') {
    const dateKey = String(payload.dateKey ?? shanghaiDateKey());
    const count = Number(payload.localPrivateCount ?? 0);
    if (!Number.isFinite(count) || count < 0) return;
    getDb()
      .prepare(
        `INSERT INTO local_count_report (org_id, user_id, date_key, local_private_count, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(org_id, user_id, date_key)
         DO UPDATE SET local_private_count = excluded.local_private_count, updated_at = excluded.updated_at`,
      )
      .run(orgId, userId, dateKey, Math.floor(count), now);
  }
  // recovery_audit：payload 含 ticketId/result/deviceName —— 双写主表
  if (scope === 'recovery_audit') {
    const ticketId = String(payload.ticketId ?? '');
    const result = String(payload.result ?? '');
    if (ticketId && ['success', 'wrong_code', 'ticket_invalid'].includes(result)) {
      consumeRecoveryTicket({
        ticketId,
        userId,
        deviceId: String(payload.deviceId ?? ''),
        result: result as 'success' | 'wrong_code' | 'ticket_invalid',
      });
    }
  }
}

// ── Q1 计数直报（客户端 sync 未就绪时的简化通道；与 outbox 同幂等表） ──────

edgeRoutes.post('/count-report', async (c) => {
  const user = currentUser(c);
  const body = (await c.req.json().catch(() => ({}))) as { localPrivateCount?: number };
  const count = Number(body.localPrivateCount ?? NaN);
  if (!Number.isFinite(count) || count < 0) return c.json({ error: '计数非法' }, 400);
  let orgId: string;
  try {
    orgId = requireOrgOf(user.id).org_id;
  } catch {
    return c.json({ error: '个人版账号无组织上下文' }, 403);
  }
  const now = new Date().toISOString();
  getDb()
    .prepare(
      `INSERT INTO local_count_report (org_id, user_id, date_key, local_private_count, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(org_id, user_id, date_key)
       DO UPDATE SET local_private_count = excluded.local_private_count, updated_at = excluded.updated_at`,
    )
    .run(orgId, user.id, shanghaiDateKey(), Math.floor(count), now);
  return c.json({ ok: true });
});

// ── 客户端状态上报（观测；增量设计 §9.2：带 clientVersion/platform） ────────

edgeRoutes.post('/status', async (c) => {
  const user = currentUser(c);
  const body = (await c.req.json().catch(() => ({}))) as {
    health?: string;
    capacityBytes?: number;
    clientVersion?: string;
    platform?: string;
  };
  let orgId: string;
  try {
    orgId = requireOrgOf(user.id).org_id;
  } catch {
    return c.json({ error: '个人版账号无组织上下文' }, 403);
  }
  getDb()
    .prepare(
      `INSERT OR REPLACE INTO edge_client_status (org_id, user_id, health, capacity_bytes, client_version, platform, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      orgId,
      user.id,
      String(body.health ?? 'unknown').slice(0, 32),
      Math.max(0, Math.floor(Number(body.capacityBytes ?? 0))),
      String(body.clientVersion ?? '').slice(0, 32),
      String(body.platform ?? '').slice(0, 32),
      new Date().toISOString(),
    );
  return c.json({ ok: true });
});

// ── 组织开关只读（登录成员即可：客户端缓存数据源） ─────────────────────────

edgeRoutes.get('/switches', (c) => {
  const user = currentUser(c);
  try {
    const orgId = requireOrgOf(user.id).org_id;
    const row = getDb()
      .prepare('SELECT masking_enabled, pure_local_chat, force_local_vault, force_local_vault_until, recovery_code_rv FROM client_orgs WHERE id = ?')
      .get(orgId) as { masking_enabled: number; pure_local_chat: number; force_local_vault: number; force_local_vault_until: string | null; recovery_code_rv: number };
    return c.json({
      maskingEnabled: row.masking_enabled === 1,
      pureLocalChat: row.pure_local_chat === 1,
      forceLocalVault: row.force_local_vault === 1,
      forceLocalVaultUntil: row.force_local_vault_until,
      recoveryCodeRv: row.recovery_code_rv,
    });
  } catch {
    return c.json({ maskingEnabled: false, pureLocalChat: false, forceLocalVault: false, forceLocalVaultUntil: null, recoveryCodeRv: 0, personal: true });
  }
});

// ── T03：同步入口（org_switches 下行；shared_pool/task_meta 由后续迭代扩 scope） ──

import { readOrgEdgeSwitches } from '../services/edge/sync-scopes.js';

edgeRoutes.get('/sync', (c) => {
  const user = currentUser(c);
  let orgId: string;
  try {
    orgId = requireOrgOf(user.id).org_id;
  } catch {
    return c.json({ error: '个人版账号无组织上下文' }, 403);
  }
  const scopesParam = String(c.req.query('scopes') ?? 'org_switches');
  const scopes = scopesParam.split(',').map((s) => s.trim()).filter(Boolean);
  const cursorsParam = String(c.req.query('cursors') ?? '{}');
  let clientCursors: Record<string, string> = {};
  try {
    clientCursors = JSON.parse(cursorsParam) as Record<string, string>;
  } catch {
    clientCursors = {};
  }
  const deltas: Record<string, unknown> = {};
  const cursors: Record<string, string> = {};
  const nowIso = new Date().toISOString();

  if (scopes.includes('org_switches')) {
    deltas.org_switches = readOrgEdgeSwitches(orgId);
    cursors.org_switches = nowIso;
  }

  // 【T04】shared_pool 下行 —— 🔴 2026-11-25（docs/168）：本地 `crm_customers` 已删除，
  //   组织共享池没有本地数据可下发了。契约字段保留（客户端不在线时按空数组处理），
  //   等 C2（edge 整段是否下线）拍板后再决定是删 scope 还是改读 Odoo。
  if (scopes.includes('shared_pool')) {
    deltas.shared_pool = { rows: [] };
    cursors.shared_pool = clientCursors.shared_pool ?? nowIso;
  }

  // 【T04】task_meta 下行：本人在组织的延迟任务定义（云权威；含 deferred 状态下推）
  if (scopes.includes('task_meta')) {
    const cursor = clientCursors.task_meta ?? null;
    const rows = getDb()
      .prepare(
        `SELECT id, prompt, schedule_type, schedule_value, run_location, catchup_policy,
                status, next_run, last_deferred_at, updated_at
         FROM scheduled_tasks
         WHERE created_by = ? AND deleted_at IS NULL
           AND (? IS NULL OR updated_at > ?)
         ORDER BY updated_at LIMIT 100`,
      )
      .all(user.id, cursor, cursor ?? '') as Array<Record<string, unknown>>;
    // 附：未补跑的 defer 记录（客户端展示「N 次执行已排期」）
    const deferred = getDb()
      .prepare(
        `SELECT dl.task_id, dl.occurrence_key, dl.reason, dl.created_at
         FROM task_defer_log dl
         JOIN scheduled_tasks st ON st.id = dl.task_id
         WHERE st.created_by = ? AND dl.replayed_at IS NULL
         ORDER BY dl.created_at DESC LIMIT 50`,
      )
      .all(user.id) as Array<Record<string, unknown>>;
    deltas.task_meta = { rows, deferred };
    cursors.task_meta = rows.length > 0
      ? String(rows[rows.length - 1].updated_at)
      : (cursor ?? nowIso);
  }

  return c.json({
    cursors,
    deltas,
    serverTime: nowIso,
  });
});

// ── T03（D2）：网页端本机库状态判定（设备绑定 + edge_client_status 聚合） ────

edgeRoutes.get('/local-vault/status', (c) => {
  const user = currentUser(c);
  try {
    const orgId = requireOrgOf(user.id).org_id;
    // ① 设备绑定（device-hub devices 表按 owner）
    const device = getDb()
      .prepare('SELECT status, last_seen FROM devices WHERE owner_user_id = ? ORDER BY last_seen DESC LIMIT 1')
      .get(user.id) as { status: string; last_seen: string | null } | undefined;
    // ② 客户端状态上报（edge_client_status）
    const report = getDb()
      .prepare('SELECT health, client_version, updated_at FROM edge_client_status WHERE org_id = ? AND user_id = ?')
      .get(orgId, user.id) as { health: string; client_version: string | null; updated_at: string } | undefined;
    const switches = readOrgEdgeSwitches(orgId);
    return c.json({
      forceLocalVault: switches.forceLocalVault,
      forceLocalVaultUntil: switches.forceLocalVaultUntil,
      devicePaired: device?.status === 'online' || device?.status === 'offline_paired' || device?.status === 'paired',
      lastDeviceSeen: device?.last_seen ?? null,
      clientReportedHealth: report?.health ?? null,
      clientVersion: report?.client_version ?? null,
      clientReportedAt: report?.updated_at ?? null,
      vaultEnabled: report?.health === 'ok',
    });
  } catch {
    return c.json({ forceLocalVault: false, vaultEnabled: false, personal: true });
  }
});

// ── T03（D2）：云端私有数据下迁接口（分批 + 只读 + 断点 + 回执 + 回滚） ─────

import {
  getOrgMigrateState,
  setOrgMigrateState,
  isOrgPrivateDataReadOnly,
} from '../services/edge/sync-scopes.js';
import { sealText } from '../services/edge/org-crypto.js';

/**
 * GET /migrate/batch —— 客户端断点拉取本人私有数据（分批密文下发）。
 *   scope：private_docs（客户已统一 Odoo，private_customers 已下线，docs/169）
 *   cursor：行 id 游标（null=从头）；batchSize 默认 50。
 *   首次调用自动置组织 migrating + read_only_from（防双写）。
 *   响应 rows 为 ODK seal 密文行（客户端收到后落本地库再解——云端到端全程密文）。
 */
/**
 * 端云下迁的 scope 表。
 *
 * 🔴 2026-11-25（docs/169）：`private_customers` 已摘除 —— 本地 `crm_customers` 表删除，
 *   客户主数据统一在 Odoo，桌面端没有"云端客户要拉到本地"这回事了。
 *   客户端若还按旧 scope 调用，`/migrate/batch` 会返回 400 并说明原因
 *   （不静默返回空批 —— 那会让客户端以为"迁完了"，实际什么都没做）。
 */
const MIGRATE_BATCH_SELECTS: Record<string, {
  base: string;
  sensitive: string[];
  ackTable: string;
  ackColumn: string;
}> = {
  private_docs: {
    base: `SELECT id, org_id, user_id, kind, file_name, size_bytes, sha256, cipher_path, created_at
           FROM edge_docs WHERE user_id = ? AND migrated_local = 0`,
    sensitive: [], // 文件本体已是密文（cipher_path 指向密文文件）；元数据无敏感列
    ackTable: 'edge_docs',
    ackColumn: 'migrated_local',
  },
};

edgeRoutes.get('/migrate/batch', (c) => {
  const user = currentUser(c);
  // 🔴 2026-11-25（docs/169）：scope 判定放在组织校验之前 —— 已下线的 scope
  //   无论账号是不是组织版，都该得到「这个 scope 没了」的明确答复，
  //   而不是先撞一个 403 让人以为是权限问题。
  const earlyScope = String(c.req.query('scope') ?? 'private_docs');
  if (earlyScope === 'private_customers') {
    return c.json(
      {
        error:
          '客户数据统一存在云端 Odoo，本地不再保留客户副本，无需下迁（docs/169）；请改用 scope=private_docs',
        code: 'scope_retired',
      },
      400,
    );
  }
  let orgId: string;
  try {
    orgId = requireOrgOf(user.id).org_id;
  } catch {
    return c.json({ error: '个人版账号无组织上下文' }, 403);
  }
  const state = getOrgMigrateState(orgId);
  if (state.status === 'completed') {
    return c.json({ done: true, reason: 'completed', rows: [], nextCursor: null });
  }
  if (state.status === 'rolled_back') {
    return c.json({ error: '迁移已回滚，请重新发起' }, 409);
  }
  if (state.status === 'idle') {
    setOrgMigrateState(orgId, 'migrating', {
      readOnlyFrom: new Date().toISOString(),
      actorUserId: user.id,
      action: 'start',
      detail: '客户端发起下迁，云端私有数据置只读',
    });
  }

  const scope = earlyScope;
  const selector = MIGRATE_BATCH_SELECTS[scope];
  if (!selector) {
    return c.json({ error: `未知迁移范围：${scope}（仅支持 private_docs）` }, 400);
  }
  const cursor = c.req.query('cursor');
  const batchSize = Math.max(1, Math.min(200, Number(c.req.query('batchSize') ?? 50) || 50));

  const rows = (
    cursor
      ? getDb().prepare(`${selector.base} AND id > ? ORDER BY id LIMIT ?`).all(user.id, cursor, batchSize)
      : getDb().prepare(`${selector.base} ORDER BY id LIMIT ?`).all(user.id, batchSize)
  ) as Array<Record<string, unknown>>;

  // 行级 seal：敏感列替换为密文（结构列保持明文便于客户端直接建行）
  const sealedRows = rows.map((row) => {
    const out: Record<string, unknown> = { ...row };
    for (const field of selector.sensitive) {
      out[field] = typeof row[field] === 'string' && row[field] ? sealText(orgId, row[field]) : null;
    }
    return out;
  });

  const nextCursor = rows.length === batchSize ? String(rows[rows.length - 1].id) : null;
  setOrgMigrateState(orgId, 'migrating', { lastBatchCursor: nextCursor ?? undefined });
  return c.json({
    scope,
    done: nextCursor === null,
    rows: sealedRows,
    nextCursor,
    readOnly: isOrgPrivateDataReadOnly(orgId),
  });
});

/** POST /migrate/complete —— 客户端确认全部批次落库 → 云端收尾（tombstone 敏感列置空 + 保留行）。 */
edgeRoutes.post('/migrate/complete', async (c) => {
  const user = currentUser(c);
  let orgId: string;
  try {
    orgId = requireOrgOf(user.id).org_id;
  } catch {
    return c.json({ error: '个人版账号无组织上下文' }, 403);
  }
  const state = getOrgMigrateState(orgId);
  if (state.status !== 'migrating') {
    return c.json({ error: '迁移未在进行中' }, 409);
  }
  // 该用户全部未迁移行清零校验（三 scope 合计；有遗漏则拒绝完成——客户端断点未走完）
  const countOf = (sql: string, ...params: unknown[]): number =>
    (getDb().prepare(sql).get(...params) as { n: number }).n;
  // 🔴 2026-11-25（docs/169）：只剩 `private_docs` 一个 scope（客户已统一 Odoo），
  //   剩余量与组织内剩余量都只统计 `edge_docs`。
  const remaining = countOf(
    'SELECT COUNT(*) AS n FROM edge_docs WHERE user_id = ? AND migrated_local = 0',
    user.id,
  );
  if (remaining > 0) {
    return c.json({ error: `尚有 ${remaining} 行未确认迁移（请继续拉取）` }, 409);
  }
  // 组织内全部成员完成 → 整体 completed（恢复可写）
  const orgRemaining = countOf(
    `SELECT COUNT(*) AS n FROM edge_docs d JOIN users u ON u.id = d.user_id
     WHERE u.org_id = ? AND d.migrated_local = 0`,
    orgId,
  );
  setOrgMigrateState(orgId, orgRemaining === 0 ? 'completed' : 'migrating', {
    actorUserId: user.id,
    action: 'member_complete',
    detail: `成员完成迁移；组织剩余未迁移 ${orgRemaining} 行`,
  });
  return c.json({ ok: true, orgCompleted: orgRemaining === 0 });
});

/** POST /migrate/ack —— 单批回执（置 migrated_local=1；重试幂等）。scope 与 batch 一致。 */
edgeRoutes.post('/migrate/ack', async (c) => {
  const user = currentUser(c);
  const body = (await c.req.json().catch(() => ({}))) as { ids?: string[]; scope?: string };
  if (!Array.isArray(body.ids) || body.ids.length === 0) return c.json({ error: '参数不完整' }, 400);
  const scope = body.scope ?? 'private_docs';
  if (scope === 'private_customers') {
    return c.json(
      {
        error: '客户数据统一存在云端 Odoo，本地无客户副本可回执（docs/169）',
        code: 'scope_retired',
      },
      400,
    );
  }
  let affected = 0;
  const stmt = getDb().prepare('UPDATE edge_docs SET migrated_local = 1 WHERE id = ? AND user_id = ?');
  for (const id of body.ids) affected += stmt.run(String(id), user.id).changes;
  return c.json({ ok: true, affected, scope });
});

/** POST /migrate/rollback —— 整批回滚重迁（敏感列从备份恢复由后台任务；此处置状态 + 行标记复位）。 */
edgeRoutes.post('/migrate/rollback', async (c) => {
  const user = currentUser(c);
  let orgId: string;
  try {
    orgId = requireOrgOf(user.id).org_id;
  } catch {
    return c.json({ error: '个人版账号无组织上下文' }, 403);
  }
  const state = getOrgMigrateState(orgId);
  if (state.status === 'completed') {
    return c.json({ error: '迁移已完成，无法回滚（数据已 tombstone）' }, 409);
  }
  getDb()
    .prepare('UPDATE edge_docs SET migrated_local = 0 WHERE user_id = ?')
    .run(user.id);
  setOrgMigrateState(orgId, 'rolled_back', {
    actorUserId: user.id,
    action: 'rollback',
    detail: '客户端回滚，已迁移行标记复位（敏感列恢复走后台备份任务）',
  });
  return c.json({ ok: true });
});

// ── D1 云端文档管道（T02b）：网页/手机上传 → 同源裁剪 → 片段 ────────────────

import { runDocPipeline, confirmServerFragments } from '../services/edge/doc-pipeline.js';

/** 上传大小上限（与既有 files 路由口径一致；防滥用） */
const DOC_PIPELINE_MAX_BYTES = 25 * 1024 * 1024;

/**
 * POST /doc/pipeline —— multipart 上传（file + instruction + budgetTokens）。
 * 返回片段预览（与客户端 DocumentAiPreview 同构；网页端复用同一组件）。
 * ★ 文件本体只进本管道：ODK 加密落盘，片段外的内容绝不进响应。
 */
edgeRoutes.post('/doc/pipeline', async (c) => {
  const user = currentUser(c);
  let orgId: string;
  try {
    orgId = requireOrgOf(user.id).org_id;
  } catch {
    return c.json({ error: '个人版账号无组织上下文' }, 403);
  }
  const form = await c.req.formData().catch(() => null);
  if (!form) return c.json({ error: '请求需为 multipart 表单' }, 400);
  const file = form.get('file');
  if (!(file instanceof File)) return c.json({ error: '缺少文件' }, 400);
  if (file.size <= 0) return c.json({ error: '文件为空' }, 400);
  if (file.size > DOC_PIPELINE_MAX_BYTES) {
    return c.json({ error: '文件超过 25MB 上限（本地桌面端无此限制）' }, 413);
  }
  const instruction = String(form.get('instruction') ?? '').slice(0, 500);
  const budgetTokens = Math.max(256, Math.min(32768, Number(form.get('budgetTokens') ?? 4096) || 4096));

  const buffer = Buffer.from(await file.arrayBuffer());
  try {
    const result = await runDocPipeline({
      orgId, userId: user.id, fileName: file.name, buffer, instruction, budgetTokens,
    });
    if (result.kind === 'unsupported') {
      return c.json({ kind: 'unsupported', error: result.error }, 422);
    }
    return c.json(result);
  } catch (err) {
    return c.json({ error: `文档处理失败：${(err as Error).message.slice(0, 160)}` }, 500);
  }
});

/** POST /doc/confirm —— 确认片段 → 发送载荷（前端将其作为消息内容发往既有 /api/messages） */
edgeRoutes.post('/doc/confirm', async (c) => {
  const user = currentUser(c);
  let orgId: string;
  try {
    orgId = requireOrgOf(user.id).org_id;
  } catch {
    return c.json({ error: '个人版账号无组织上下文' }, 403);
  }
  const body = (await c.req.json().catch(() => ({}))) as { docId?: string; indexes?: number[] };
  if (!body.docId || !Array.isArray(body.indexes)) return c.json({ error: '参数不完整' }, 400);
  // 归属校验（只能确认本组织文档）
  const owner = getDb()
    .prepare('SELECT org_id FROM edge_docs WHERE id = ?')
    .get(body.docId) as { org_id: string } | undefined;
  if (!owner || owner.org_id !== orgId) return c.json({ error: '文档不存在' }, 404);
  try {
    const payload = confirmServerFragments(orgId, body.docId, body.indexes);
    return c.json({ sealedPayload: payload });
  } catch (err) {
    return c.json({ error: (err as Error).message }, 409);
  }
});
