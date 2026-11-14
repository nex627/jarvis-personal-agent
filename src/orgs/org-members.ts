/**
 * 组织成员管理：席位邀请、停用/复活、渠道重分配、CRM 共享开关。
 *
 * 红线：
 * - 席位两道校验：建码时 + 注册事务内（org 原子复核，防并发超卖）。
 * - 不可停用 org_owner 本人。
 * - 复活前置 checkSeatAvailable（席位可能已被新人占用，Q8）。
 * - 一切操作 logBillingAudit（org_ 前缀）或 org_plan_events 留痕。
 * - transferMemberTasks 为 P1-3 预留（空实现 + TODO，本期不交付）。
 */

import crypto from 'node:crypto';

import {
  getDb,
  getUserById,
  logBillingAudit,
  updateUserFields,
} from '../db.js';
import {
  checkSeatAvailable,
  invalidateOrgContextCache,
  getOrgById,
} from './org-context.js';
import { invalidateUserBillingCache } from '../billing.js';

const READ_ONLY_GRACE_MS = 90 * 86_400_000;

function nowIso(): string {
  return new Date().toISOString();
}

/** 停用成员（席位即时释放；不可停用 org_owner 本人）。 */
export function deactivateMember(
  orgId: string,
  userId: string,
  actorId: string,
  reason?: string,
): void {
  const org = getOrgById(orgId);
  if (!org) throw new Error('组织不存在');
  if (userId === org.owner_user_id) {
    throw new Error('不能停用组织管理员本人');
  }
  const target = getUserById(userId);
  if (!target || target.org_id !== orgId) {
    throw new Error('该成员不属于本组织');
  }
  if (target.status !== 'active') {
    throw new Error('该成员已处于停用状态');
  }
  updateUserFields(userId, {
    status: 'disabled',
    disable_reason: reason || '组织管理员停用',
  });
  invalidateOrgContextCache(userId);
  invalidateUserBillingCache(userId);
  logBillingAudit('org_member_deactivated', userId, actorId, {
    orgId,
    reason: reason ?? null,
  });
}

/** 复活成员（Q8：disabled 未满 90 天可恢复；前置席位校验）。 */
export function reactivateMember(
  orgId: string,
  userId: string,
  actorId: string,
): void {
  const org = getOrgById(orgId);
  if (!org) throw new Error('组织不存在');
  const target = getUserById(userId);
  if (!target || target.org_id !== orgId) {
    throw new Error('该成员不属于本组织');
  }
  if (target.status !== 'disabled') {
    throw new Error('该成员不在停用状态');
  }
  // 90 天数据保留窗口判定（按 updated_at 近似停用时刻）
  const disabledAt = Date.parse(target.updated_at);
  if (Number.isFinite(disabledAt) && Date.now() - disabledAt > READ_ONLY_GRACE_MS) {
    throw new Error('停用超过 90 天，数据已过保留期，无法复活');
  }
  // 席位可能已被新人占用
  const seat = checkSeatAvailable(orgId);
  if (!seat.available) {
    throw new Error(
      `组织席位已满（${seat.used}/${seat.limit}），请先释放席位或升级版本`,
    );
  }
  updateUserFields(userId, { status: 'active', disable_reason: null });
  invalidateOrgContextCache(userId);
  invalidateUserBillingCache(userId);
  logBillingAudit('org_member_reactivated', userId, actorId, { orgId });
}

/** 渠道账号重分配（org_owner 域：账号属本组织、目标为本组织 active 成员）。 */
export function reassignChannelAccount(
  orgId: string,
  accountId: string,
  targetUserId: string,
  actorId: string,
): void {
  const db = getDb();
  const account = db
    .prepare('SELECT * FROM channel_accounts WHERE id = ?')
    .get(accountId) as Record<string, unknown> | undefined;
  if (!account) throw new Error('渠道账号不存在');
  // 账号属本组织（当前 owner 是本组织成员）
  const currentOwner = String(account.owner_user_id);
  const ownerRow = db
    .prepare('SELECT org_id FROM users WHERE id = ?')
    .get(currentOwner) as { org_id: string | null } | undefined;
  if (!ownerRow || ownerRow.org_id !== orgId) {
    throw new Error('该渠道账号不属于本组织');
  }
  // 目标为本组织 active 成员
  const target = db
    .prepare(
      'SELECT id, status FROM users WHERE id = ? AND org_id = ?',
    )
    .get(targetUserId, orgId) as { id: string; status: string } | undefined;
  if (!target || target.status !== 'active') {
    throw new Error('目标成员不存在或不在可用状态');
  }
  db.prepare(
    'UPDATE channel_accounts SET owner_user_id = ?, updated_at = ? WHERE id = ?',
  ).run(targetUserId, nowIso(), accountId);
  logBillingAudit('org_channel_reassigned', targetUserId, actorId, {
    orgId,
    accountId,
    fromUserId: currentOwner,
  });
}

/** 组织 CRM 共享策略开关（org 级；成员个人仍需主动共享各自客户）。 */
export function setCrmSharing(
  orgId: string,
  enabled: boolean,
  actorId: string,
): void {
  const db = getDb();
  db.prepare(
    'UPDATE client_orgs SET crm_sharing_enabled = ?, updated_at = ? WHERE id = ?',
  ).run(enabled ? 1 : 0, nowIso(), orgId);
  invalidateOrgContextCache();
  logBillingAudit('org_crm_sharing_changed', actorId, actorId, {
    orgId,
    enabled,
  });
}

/**
 * 任务转移（P1-3 预留）：本期仅空实现，不交付。
 * TODO(P1-3)：将该成员的定时任务转给指定成员，转移后任务照常运行、
 * 消耗记新归属名下；与"数据保留 90 天"窗口衔接。
 */
export function transferMemberTasks(
  _orgId: string,
  _fromUserId: string,
  _toUserId: string,
  _actorId: string,
): void {
  throw new Error('任务转移功能将在后续版本提供');
}

/** 生成组织成员邀请码（org_owner 域；第二道席位校验在注册事务内）。 */
export function createMemberInvite(
  orgId: string,
  actorId: string,
  options: { expiresInDays?: number } = {},
): string {
  const org = getOrgById(orgId);
  if (!org) throw new Error('组织不存在');
  // 第一道席位校验（建码时）
  const seat = checkSeatAvailable(orgId);
  if (!seat.available) {
    throw new Error(
      `组织席位已满（${seat.used}/${seat.limit}），无法邀请新成员。可升级版本或增购席位提升上限`,
    );
  }
  const code = `ORG${crypto.randomBytes(8).toString('hex').toUpperCase()}`;
  const expiresAt =
    options.expiresInDays && options.expiresInDays > 0
      ? new Date(Date.now() + options.expiresInDays * 86_400_000).toISOString()
      : null;
  getDb()
    .prepare(
      `INSERT INTO invite_codes (code, created_by, role, permissions, max_uses, used_count, expires_at, created_at, org_id, org_kind)
       VALUES (?, ?, 'member', '[]', 1, 0, ?, ?, ?, NULL)`,
    )
    .run(code, actorId, expiresAt, nowIso(), orgId);
  logBillingAudit('org_member_invited', actorId, actorId, {
    orgId,
    code: code.slice(0, 6) + '...',
    seatUsed: seat.used,
    seatLimit: seat.limit,
  });
  return code;
}

/** 免费体验邀请码（仅平台超管可发起，Q6；注册建单人 free 组织）。 */
export function createFreeTrialInvite(
  actorId: string,
  options: { expiresInDays?: number } = {},
): string {
  const code = `FREE${crypto.randomBytes(7).toString('hex').toUpperCase()}`;
  const expiresAt =
    options.expiresInDays && options.expiresInDays > 0
      ? new Date(Date.now() + options.expiresInDays * 86_400_000).toISOString()
      : null;
  getDb()
    .prepare(
      `INSERT INTO invite_codes (code, created_by, role, permissions, max_uses, used_count, expires_at, created_at, org_id, org_kind)
       VALUES (?, ?, 'member', '[]', 1, 0, ?, ?, NULL, 'free_trial')`,
    )
    .run(code, actorId, expiresAt, nowIso());
  logBillingAudit('org_member_invited', actorId, actorId, {
    kind: 'free_trial',
    code: code.slice(0, 6) + '...',
  });
  return code;
}
