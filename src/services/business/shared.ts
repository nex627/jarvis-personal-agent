// 外贸业务后端共享工具：审计留痕、客户时间线、幂等、凭据加解密。
// 隔离模型与 routes/business.ts 一致：owner_user_id 隔离，admin 旁路在路由层显式裁决。

import {
  createCipheriv,
  createDecipheriv,
  randomUUID,
  scryptSync,
  randomBytes,
} from 'node:crypto';

import { sessionSecret } from '../../config.js';
import { getDb } from '../../db.js';

export const nowIso = () => new Date().toISOString();

/**
 * 负责人 id → 显示名（一次查全表，列表里按行填）。
 *
 * 为什么不在前端拼「我 / 同事」：业务要按负责人筛选单据，列表上却看不出是哪个人，
 * 只能看到「同事」，等于筛选完还得逐单点开确认（2026-11-07 用户反馈）。
 * 显示名优先 display_name，其次 username，都没有就返回空串（前端显示「未分配」）。
 */
export function hcUserNames(): Map<string, string> {
  const map = new Map<string, string>();
  try {
    const rows = getDb()
      .prepare(
        `SELECT id, COALESCE(NULLIF(display_name, ''), username) AS name
           FROM users WHERE deleted_at IS NULL`,
      )
      .all() as Array<{ id: string; name: string | null }>;
    for (const r of rows) if (r.name) map.set(r.id, r.name);
  } catch {
    // 用户表读失败不影响列表主体：负责人留空，前端按「未分配」显示
  }
  return map;
}

export function parseJsonArray(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(String);
  if (typeof value === 'string' && value.trim()) {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed.map(String) : [];
    } catch {
      return [];
    }
  }
  return [];
}

export function parseJsonObjectArray(
  value: unknown,
): Record<string, unknown>[] {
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

// ── 审计（§5：敏感动作必须可审计）──────────────────────────────────────────

export interface AuditInput {
  ownerUserId: string;
  actorId: string;
  actorKind?: 'user' | 'agent' | 'automation' | 'system';
  objectType: string;
  objectId: string;
  action: string;
  beforeSummary?: string | null;
  afterSummary?: string | null;
}

export function writeAudit(input: AuditInput): void {
  getDb()
    .prepare(
      `INSERT INTO biz_audit_log (
        id, owner_user_id, actor_id, actor_kind, object_type, object_id,
        action, before_summary, after_summary, created_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      randomUUID(),
      input.ownerUserId,
      input.actorId,
      input.actorKind || 'user',
      input.objectType,
      input.objectId,
      input.action,
      input.beforeSummary ?? null,
      input.afterSummary ?? null,
      nowIso(),
    );
}

// ── 客户时间线：已下线 ──────────────────────────────────────────────────
//
// 🔴 2026-11-25（docs/169）：原来这里有 `TimelineInput` + `writeTimeline()`
//   （写 `crm_timeline_events`），全仓 14 处调用。但这张表**只写不读** ——
//   唯一的读端点 `GET /crm/customers/:id/timeline(360)` 是硬编码空数组的空壳。
//   客户主数据已统一 Odoo，业务动作留痕由 `writeAudit`（biz_audit_log）承担，
//   这条「按客户聚合的时间线」没有任何消费方，整段删除。
//   若将来要做客户 360 时间线，正确做法是读 Odoo `mail.message`，不是本地再存一份。

// ── 幂等（§5：导入/认领/转订单/发送/触发/状态流转支持幂等键）────────────────

/** 按幂等键查已存在记录；命中则直接返回既有对象，避免重复创建。 */
export function findByIdempotencyKey(
  table: string,
  ownerUserId: string,
  key: unknown,
): Record<string, unknown> | null {
  if (!key || typeof key !== 'string') return null;
  const row = getDb()
    .prepare(
      `SELECT * FROM ${table} WHERE owner_user_id = ? AND idempotency_key = ?`,
    )
    .get(ownerUserId, key) as Record<string, unknown> | undefined;
  return row ?? null;
}

// ── 凭据加解密（§4.4：SMTP 密码必须加密存储，接口不回传）───────────────────
// 密钥从 sessionSecret()（按租户）派生（scrypt），AES-256-GCM；密文/iv/tag 三元组落库。

const CIPHER_PREFIX = 'v1';

function deriveCredentialKey(): Buffer {
  return scryptSync(sessionSecret(), 'happyclaw-mail-credential', 32);
}

export function encryptSecret(plain: string): {
  cipher: string;
  iv: string;
  tag: string;
} {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', deriveCredentialKey(), iv);
  const encrypted = Buffer.concat([
    cipher.update(plain, 'utf8'),
    cipher.final(),
  ]);
  return {
    cipher: `${CIPHER_PREFIX}:${encrypted.toString('base64')}`,
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
  };
}

export function decryptSecret(payload: {
  cipher?: string | null;
  iv?: string | null;
  tag?: string | null;
}): string | null {
  if (!payload.cipher || !payload.iv || !payload.tag) return null;
  const [prefix, body] = payload.cipher.split(':');
  if (prefix !== CIPHER_PREFIX || !body) return null;
  try {
    const decipher = createDecipheriv(
      'aes-256-gcm',
      deriveCredentialKey(),
      Buffer.from(payload.iv, 'base64'),
    );
    decipher.setAuthTag(Buffer.from(payload.tag, 'base64'));
    return Buffer.concat([
      decipher.update(Buffer.from(body, 'base64')),
      decipher.final(),
    ]).toString('utf8');
  } catch {
    return null;
  }
}

// ── 通用行修饰 ──────────────────────────────────────────────────────────────

export function withParsedJsonArrays<T extends Record<string, unknown>>(
  row: T,
  fields: string[],
): T & Record<string, unknown> {
  const out: Record<string, unknown> = { ...row };
  for (const field of fields) out[field] = parseJsonArray(row[field]);
  return out as T & Record<string, unknown>;
}

// ── 公海回收：已下线 ────────────────────────────────────────────────────
//
// 🔴 2026-11-25（docs/169）：原来这里有 `runPoolRecycleIfNeeded()`（按策略把本地
//   `crm_customers` 行标成公海）、`computeExpectedRecycleAt()`、`publicPoolCondition()`。
//   客户主数据已统一 Odoo（公海 = `crm.lead.user_id` 为空），本地这三段：
//     · 表删了以后 SELECT 直接抛错（被调用方 catch 成 warn）；
//     · 即便不抛错，本地 0 行也永远是「候选 0 条」，从切 Odoo 起就没回收过任何人；
//     · `computeExpectedRecycleAt` 的返回值在唯一调用点被丢弃（纯多余计算）。
//   因此整组删除。真正要做「到期自动移回公海」，应写 Odoo 的 `user_id=false`
//   （可参考 routes/business-crm-odoo.ts 的 release 端点），属新功能，已记台账 F7。
//
//   `crm_pool_policies`（配置表）与其读写端点保留 —— Odoo 没有策略概念。

// ── 乐观锁（§5：核心对象 version 冲突返回明确错误，不静默覆盖）──────────────
// 约定：UPDATE 语句以 `AND version = ?` 收尾；changes === 0 即版本冲突或已删除。

export class VersionConflictError extends Error {
  constructor(message = '数据已被他人修改（版本冲突），请刷新后重试') {
    super(message);
    this.name = 'VersionConflictError';
  }
}

/** 校验 versioned UPDATE 结果；请求带 expectedVersion 而 changes === 0 → 冲突 */
export function assertVersionedUpdate(
  changes: number,
  expectedVersion: unknown,
): void {
  if (typeof expectedVersion === 'number' && changes === 0) {
    throw new VersionConflictError();
  }
}

export { randomUUID };
