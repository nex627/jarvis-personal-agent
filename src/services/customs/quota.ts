// 数据额度账本（平台 / 租户 / 用户 三档）+ 查询审计
//
// 口径（可调常量，见 DEFAULT_LIMITS）：
//   platform  300 次/天
//   tenant     40 次/天
//   user       30 次/小时
//
// 时间窗落在 data_quota_daily.quota_date 上：
//   - platform / tenant 用 `YYYY-MM-DD`
//   - user 用 `YYYY-MM-DDTHH`
// 这样一张表就能同时承载日维度与小时维度，不必再做内存桶（进程重启会丢）。
//
// 并发安全：better-sqlite3 是同步 API，把「读-判-写」包在 db.transaction 里，
// 事务内不存在 await，因此两次调用不会交错；再加 UNIQUE(quota_date,scope,scope_id)
// + ON CONFLICT DO UPDATE 保证多进程下也不会超发。
//
// 审计：即使 cost=0 的本地查询也写 data_query_log（谁、什么时候、查了什么）。

import { randomUUID } from 'node:crypto';

import { getDb } from '../../db.js';

export type QuotaScope = 'platform' | 'tenant' | 'user';

/** 默认额度（可被调用方覆盖，便于将来做按租户配置） */
export const DEFAULT_LIMITS: Record<QuotaScope, number> = {
  platform: 300,
  tenant: 40,
  user: 30,
};

/** 默认租户标识（本项目单租户部署，多租户时由调用方传入） */
export const DEFAULT_TENANT_ID = 'default';

/** 时间窗键：platform/tenant 到天，user 到小时 */
export function quotaWindowKey(scope: QuotaScope, now: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  const ymd = `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
  if (scope === 'user') return `${ymd}T${p(now.getHours())}`;
  return ymd;
}

export interface QuotaConsumeInput {
  scope: QuotaScope;
  scopeId: string;
  /** 本次消耗点数（本地查询传 0，只记审计不扣额度） */
  cost?: number;
  /** 覆盖默认上限（多租户配置时用） */
  limit?: number;
  /** 审计字段 */
  endpoint?: string;
  target?: string;
  userId?: string | null;
  /** 注入时间便于测试 */
  now?: Date;
}

export interface QuotaConsumeResult {
  ok: boolean;
  reason?: 'quota_exceeded';
  used: number;
  limit: number;
  remaining: number;
  windowKey: string;
}

/**
 * 事务内消费额度：超限返回 `{ok:false, reason:'quota_exceeded'}`，不写 used。
 * 无论成功与否都写一条审计。
 */
export function tryConsume(input: QuotaConsumeInput): QuotaConsumeResult {
  const db = getDb();
  const cost = Math.max(0, Math.floor(input.cost ?? 1));
  const limit = Math.max(0, Math.floor(input.limit ?? DEFAULT_LIMITS[input.scope]));
  const windowKey = quotaWindowKey(input.scope, input.now ?? new Date());
  const scopeId = input.scopeId || '';

  const outcome = db.transaction((): QuotaConsumeResult => {
    const row = db
      .prepare(
        `SELECT id, used, limit_value FROM data_quota_daily
          WHERE quota_date = ? AND scope = ? AND scope_id = ?`,
      )
      .get(windowKey, input.scope, scopeId) as
      | { id: string; used: number; limit_value: number }
      | undefined;

    const used = row?.used ?? 0;
    // limit_value 以首次写入为准；上限变更时按新值重写（便于调额即时生效）
    const effectiveLimit = limit > 0 ? limit : (row?.limit_value ?? 0);

    if (cost > 0 && used + cost > effectiveLimit) {
      return {
        ok: false,
        reason: 'quota_exceeded',
        used,
        limit: effectiveLimit,
        remaining: Math.max(0, effectiveLimit - used),
        windowKey,
      };
    }

    db.prepare(
      `INSERT INTO data_quota_daily (id, quota_date, scope, scope_id, used, limit_value, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, datetime('now'))
       ON CONFLICT(quota_date, scope, scope_id) DO UPDATE SET
         used = data_quota_daily.used + ?,
         limit_value = ?,
         updated_at = datetime('now')`,
    ).run(
      randomUUID(),
      windowKey,
      input.scope,
      scopeId,
      cost,
      effectiveLimit,
      cost,
      effectiveLimit,
    );

    const next = used + cost;
    return {
      ok: true,
      used: next,
      limit: effectiveLimit,
      remaining: Math.max(0, effectiveLimit - next),
      windowKey,
    };
  })();

  writeQueryLog({
    windowKey,
    scope: input.scope,
    scopeId,
    endpoint: input.endpoint ?? '',
    target: input.target ?? null,
    cost,
    allowed: outcome.ok,
    reason: outcome.reason ?? null,
    userId: input.userId ?? null,
  });

  return outcome;
}

/** 写一条查询审计（失败不影响主流程） */
export function writeQueryLog(entry: {
  windowKey: string;
  scope: QuotaScope;
  scopeId: string;
  endpoint: string;
  target: string | null;
  cost: number;
  allowed: boolean;
  reason: string | null;
  userId: string | null;
}): void {
  try {
    getDb()
      .prepare(
        `INSERT INTO data_query_log
           (id, quota_date, scope, scope_id, endpoint, target, cost, allowed, reason, user_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        randomUUID(),
        entry.windowKey,
        entry.scope,
        entry.scopeId,
        entry.endpoint,
        entry.target,
        entry.cost,
        entry.allowed ? 1 : 0,
        entry.reason,
        entry.userId,
      );
  } catch {
    /* 审计失败不阻断查询 */
  }
}

export interface QuotaSnapshotItem {
  scope: QuotaScope;
  scopeId: string;
  used: number;
  limit: number;
  remaining: number;
  windowKey: string;
  /** 时间窗粒度，前端据此显示「今日/本小时」 */
  window: 'day' | 'hour';
}

/**
 * 今日额度快照：平台 / 租户 / 当前用户三档。
 * 只读，不消耗额度，也不写审计（快照本身不算数据查询）。
 */
export function getQuotaSnapshot(options?: {
  userId?: string | null;
  tenantId?: string;
  now?: Date;
}): { items: QuotaSnapshotItem[]; generatedAt: string } {
  const db = getDb();
  const now = options?.now ?? new Date();
  const userId = options?.userId ?? '';
  const tenantId = options?.tenantId ?? DEFAULT_TENANT_ID;

  const read = (scope: QuotaScope, scopeId: string): QuotaSnapshotItem => {
    const windowKey = quotaWindowKey(scope, now);
    const row = db
      .prepare(
        `SELECT used, limit_value FROM data_quota_daily
          WHERE quota_date = ? AND scope = ? AND scope_id = ?`,
      )
      .get(windowKey, scope, scopeId) as
      | { used: number; limit_value: number }
      | undefined;
    const limit = row?.limit_value || DEFAULT_LIMITS[scope];
    const used = row?.used ?? 0;
    return {
      scope,
      scopeId,
      used,
      limit,
      remaining: Math.max(0, limit - used),
      windowKey,
      window: scope === 'user' ? 'hour' : 'day',
    };
  };

  const items: QuotaSnapshotItem[] = [read('platform', 'global'), read('tenant', tenantId)];
  if (userId) items.push(read('user', userId));

  return { items, generatedAt: now.toISOString() };
}

/** 清理历史额度行（保留最近 N 天），供维护任务调用 */
export function pruneQuotaHistory(keepDays = 90): number {
  const cutoff = new Date(Date.now() - keepDays * 86_400_000)
    .toISOString()
    .slice(0, 10);
  const result = getDb()
    .prepare('DELETE FROM data_quota_daily WHERE quota_date < ?')
    .run(cutoff);
  return result.changes;
}
