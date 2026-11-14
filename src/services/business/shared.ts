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
import { isDueForRecycle } from './rules.js';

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

// ── 客户时间线（§4.1：邮件/电话/备注/任务/报价/订单/归属变化/自动化统一记录）──

export interface TimelineInput {
  customerId: string;
  ownerUserId: string;
  eventType: string;
  summary: string;
  detail?: string | null;
  refModule?: string | null;
  refId?: string | null;
  operatorKind?: 'user' | 'agent' | 'automation' | 'system';
  createdBy?: string | null;
}

export function writeTimeline(input: TimelineInput): void {
  getDb()
    .prepare(
      `INSERT INTO crm_timeline_events (
        id, customer_id, owner_user_id, event_type, summary, detail,
        ref_module, ref_id, operator_kind, created_by, created_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      randomUUID(),
      input.customerId,
      input.ownerUserId,
      input.eventType,
      input.summary,
      input.detail ?? null,
      input.refModule ?? null,
      input.refId ?? null,
      input.operatorKind || 'user',
      input.createdBy ?? null,
      nowIso(),
    );
}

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

/** 公海自动回收（§4.1）：私海持有超过回收天数的客户移回公海。
 *  由业务访问触发、每自然日最多执行一次的懒回收；复用现有调度语义（不新建
 *  cron 服务）：首个触达 CRM 列表/看板的请求执行。
 *  回收时点单一真相源是 rules.isDueForRecycle：claimed_at/pool_entered_at +
 *  该客户 owner 的策略（recycle_days/protection_days）；expected_recycle_at
 *  只是认领时的物化预计算，缺失时按 claimed_at 兜底，两条路都能到期回收。 */
export function runPoolRecycleIfNeeded(ownerUserId: string): number {
  const db = getDb();
  const stateKey = `crm_pool_recycle_${ownerUserId}`;
  const today = nowIso().slice(0, 10);
  const last = db
    .prepare('SELECT value FROM router_state WHERE key = ?')
    .get(stateKey) as { value?: string } | undefined;
  if (last?.value === today) return 0;
  db.prepare(
    `INSERT INTO router_state (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  ).run(stateKey, today);
  // 逐个启用了自动回收的策略执行：策略按 owner 一人一行，谁的客户用谁的策略
  const policies = db
    .prepare('SELECT * FROM crm_pool_policies WHERE auto_recycle_enabled = 1')
    .all() as Array<Record<string, unknown>>;
  const nowMs = Date.now();
  let recycled = 0;
  for (const policy of policies) {
    const policyOwnerId = String(policy.owner_user_id);
    const candidates = db
      .prepare(
        `SELECT id, name, owner_user_id, tags, claimed_at, pool_entered_at, expected_recycle_at
        FROM crm_customers
        WHERE deleted_at IS NULL AND owner_user_id = ?
         AND (expected_recycle_at IS NOT NULL OR claimed_at IS NOT NULL OR pool_entered_at IS NOT NULL)`,
      )
      .all(policyOwnerId) as Array<{
      id: string;
      name: string;
      owner_user_id: string;
      tags: string;
      claimed_at: string | null;
      pool_entered_at: string | null;
      expected_recycle_at: string | null;
    }>;
    for (const row of candidates) {
      if (!isDueForRecycle(row, policy, nowMs)) continue;
      const tags = parseJsonArray(row.tags);
      if (tags.includes('公海')) continue;
      tags.push('公海');
      const tx = db.transaction(() => {
        db.prepare(
          `UPDATE crm_customers
          SET tags = ?, owner_user_id = ?, claimed_at = NULL,
              expected_recycle_at = NULL, pool_entered_at = ?, version = version + 1,
              updated_at = ?
          WHERE id = ?`,
        ).run(
          JSON.stringify(tags),
          row.owner_user_id,
          nowIso(),
          nowIso(),
          row.id,
        );
      });
      tx();
      writeTimeline({
        customerId: row.id,
        ownerUserId: row.owner_user_id,
        eventType: 'ownership',
        summary: '超过公海回收期限，自动移回公海',
        operatorKind: 'system',
      });
      writeAudit({
        ownerUserId: row.owner_user_id,
        actorId: 'system',
        actorKind: 'system',
        objectType: 'customer',
        objectId: row.id,
        action: 'pool_auto_recycle',
        afterSummary: row.name,
      });
      recycled += 1;
    }
  }
  return recycled;
}

/** 认领进私海时按该 owner 的公海策略物化预计回收时间；未启用策略返回 NULL。 */
export function computeExpectedRecycleAt(ownerUserId: string): string | null {
  const policy = getDb()
    .prepare('SELECT * FROM crm_pool_policies WHERE owner_user_id = ?')
    .get(ownerUserId) as Record<string, unknown> | undefined;
  if (!policy || !policy.auto_recycle_enabled) return null;
  const days = Math.max(
    Number(policy.recycle_days) || 30,
    Number(policy.protection_days) || 0,
  );
  return new Date(Date.now() + days * 86_400_000).toISOString();
}

/** 公海判定的精确 SQL 片段（tags 为 JSON 数组字符串）：标签必须精确等于「公海」，
 *  避免 LIKE '%公海%' 把「非公海」「公海观察」误判进来。alias 传表别名或空串。 */
export function publicPoolCondition(alias = ''): string {
  const col = alias ? `${alias}.tags` : 'crm_customers.tags';
  return `EXISTS (SELECT 1 FROM json_each(${col}) WHERE json_each.value = '公海')`;
}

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
