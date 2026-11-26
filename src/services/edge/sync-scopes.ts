/**
 * 同步作用域与云端静态加密挂钩（主设计 §3.3 + T03 任务行）。
 *
 *   Scope（本文件落地部分）：
 *     org_switches  云→端  即时（WS edge.config + 拉取兜底）
 *     chat_state    端→云  append-only（纯本地模式整行不落）
 *
 *   消息写路径挂钩（storeMessageDirect 后处理）：
 *     - 纯本地模式（client_orgs.pure_local_chat=1）→ 该行不落 messages
 *       （调用方传 localOnly 标记，本服务在 insert 前拦截）；
 *     - 常规模式 → content 加密进 enc_content（ODK seal），content 置空串；
 *       读路径按 enc_content 优先解密回填。
 *   共享池挂钩：已下线（本地客户表删除，客户主数据只在 Odoo，见 docs/169）。
 *
 *   红线：解密只发生在响应组装边界（row mapper），DB 落盘与日志零明文。
 */

import { getDb } from '../../db.js';
import { sealText, openText } from './org-crypto.js';

// ── 组织开关读取（多处复用） ─────────────────────────────────────────────────

export interface OrgEdgeSwitches {
  maskingEnabled: boolean;
  pureLocalChat: boolean;
  forceLocalVault: boolean;
  forceLocalVaultUntil: string | null;
  recoveryCodeRv: number;
}

export function readOrgEdgeSwitches(orgId: string): OrgEdgeSwitches {
  const row = getDb()
    .prepare(
      'SELECT masking_enabled, pure_local_chat, force_local_vault, force_local_vault_until, recovery_code_rv FROM client_orgs WHERE id = ?',
    )
    .get(orgId) as {
      masking_enabled: number; pure_local_chat: number;
      force_local_vault: number; force_local_vault_until: string | null;
      recovery_code_rv: number;
    } | undefined;
  if (!row) {
    return { maskingEnabled: false, pureLocalChat: false, forceLocalVault: false, forceLocalVaultUntil: null, recoveryCodeRv: 0 };
  }
  return {
    maskingEnabled: row.masking_enabled === 1,
    pureLocalChat: row.pure_local_chat === 1,
    forceLocalVault: row.force_local_vault === 1,
    forceLocalVaultUntil: row.force_local_vault_until,
    recoveryCodeRv: row.recovery_code_rv,
  };
}

/** 用户 → 组织上下文（空 = 个人版，加密/纯本地不适用） */
function orgIdOfUser(userId: string): string | null {
  const row = getDb().prepare('SELECT org_id FROM users WHERE id = ?').get(userId) as { org_id: string | null } | undefined;
  return row?.org_id ?? null;
}

// ── 聊天副本加密（messages.enc_content） ────────────────────────────────────

/** 消息行加密：enc_content=ODK seal，content 置空串（幂等：已有 enc 跳过） */
export function encryptMessageRow(orgId: string, msgRowId: string): void {
  const row = getDb().prepare('SELECT id, content, enc_content FROM messages WHERE id = ?').get(msgRowId) as
    | { id: string; content: string; enc_content: string | null }
    | undefined;
  if (!row || row.enc_content || !row.content) return;
  const sealed = sealText(orgId, row.content);
  getDb()
    .prepare('UPDATE messages SET enc_content = ?, content = ? WHERE id = ?')
    .run(sealed, '', msgRowId);
}

/** 消息行解密回填（读路径 row mapper 用；无 enc_content 原样返回 content） */
export function decryptMessageContent(orgId: string, row: { content: string; enc_content: string | null }): string {
  if (!row.enc_content) return row.content;
  try {
    return openText(orgId, row.enc_content);
  } catch {
    // ODK 异常（理论不可达）：保底返回空串并保留 enc——不抛错阻断消息列表
    return '';
  }
}

/** 纯本地模式判定（消息发送路径调用） */
export function isPureLocalChatForUser(userId: string): boolean {
  const orgId = orgIdOfUser(userId);
  if (!orgId) return false;
  return readOrgEdgeSwitches(orgId).pureLocalChat;
}

/** 消息落库后的加密挂钩（storeMessageDirect 尾部调用；local_only 行跳过） */
export function afterMessageStored(userId: string, msgRowId: string): void {
  const orgId = orgIdOfUser(userId);
  if (!orgId) return; // 个人版：不加密（一期口径；二期可按用户级开关扩展）
  const row = getDb().prepare('SELECT local_only FROM messages WHERE id = ?').get(msgRowId) as { local_only: number } | undefined;
  if (!row || row.local_only === 1) return;
  encryptMessageRow(orgId, msgRowId);
}

// ── 共享池加密：已下线 ───────────────────────────────────────────────────
//
// 🔴 2026-11-25（docs/169）：原来这里有一整套 "crm_customers 共享行敏感字段
//   seal/open + 盲索引"（`CRM_SENSITIVE_FIELDS` / `sealCrmSensitive` /
//   `openCrmSensitive` / `blindIdxForSearch`）。本地 `crm_customers` 已删除、
//   组织共享端点已在 docs/168 下线，四个函数全仓无调用方，整段删除 ——
//   客户敏感字段现在只存在 Odoo（访问控制由 Odoo 权限模型承担）。
//   注意：`org-crypto.ts` 的 `sealText` / `openText` 仍被消息加密使用，未动。

// ── D2：组织迁移状态（下迁只读防双写） ─────────────────────────────────────

export type OrgMigrateStatus = 'idle' | 'migrating' | 'completed' | 'rolled_back';

export function getOrgMigrateState(orgId: string): { status: OrgMigrateStatus; readOnlyFrom: string | null } {
  const row = getDb()
    .prepare('SELECT status, read_only_from FROM org_migrate_state WHERE org_id = ?')
    .get(orgId) as { status: OrgMigrateStatus; read_only_from: string | null } | undefined;
  return { status: row?.status ?? 'idle', readOnlyFrom: row?.read_only_from ?? null };
}

/** 迁移期云端私有数据只读判定（crm 写路径守卫：migrating 且行 owner 在迁移集） */
export function isOrgPrivateDataReadOnly(orgId: string): boolean {
  const { status, readOnlyFrom } = getOrgMigrateState(orgId);
  if (status !== 'migrating' || !readOnlyFrom) return false;
  return Date.now() >= new Date(readOnlyFrom).getTime();
}

export function setOrgMigrateState(
  orgId: string,
  status: OrgMigrateStatus,
  options?: { readOnlyFrom?: string | null; lastBatchCursor?: string; actorUserId?: string; action?: string; detail?: string },
): void {
  const now = new Date().toISOString();
  getDb()
    .prepare(
      `INSERT INTO org_migrate_state (org_id, status, started_at, completed_at, read_only_from, last_batch_cursor, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(org_id) DO UPDATE SET
         status = excluded.status,
         started_at = COALESCE(org_migrate_state.started_at, excluded.started_at),
         completed_at = CASE WHEN excluded.status IN ('completed','rolled_back') THEN excluded.updated_at ELSE org_migrate_state.completed_at END,
         read_only_from = COALESCE(excluded.read_only_from, org_migrate_state.read_only_from),
         last_batch_cursor = COALESCE(excluded.last_batch_cursor, org_migrate_state.last_batch_cursor),
         updated_at = excluded.updated_at`,
    )
    .run(
      orgId, status,
      status === 'idle' ? null : now,
      status === 'completed' || status === 'rolled_back' ? now : null,
      options?.readOnlyFrom ?? null,
      options?.lastBatchCursor ?? null,
      now,
    );
  if (options?.action) {
    getDb()
      .prepare('INSERT INTO org_migrate_events (org_id, action, detail, actor_user_id, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(orgId, options.action, options.detail ?? null, options.actorUserId ?? null, now);
  }
}
