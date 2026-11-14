/**
 * 延迟任务服务（T04 / P0-5）：
 *   - 运行位置标记：scheduled_tasks.run_location（cloud=云端执行 / device=本机执行）；
 *   - 离线 deferred：run_location=device 且设备离线 → 任务错过周期时记 deferred
 *     （catchup 策略 last/all），等设备上线补跑；
 *   - 连续 3 次告警：同任务连续 3 个周期 deferred → org_alerts 告警组织管理员；
 *   - 计费口径（红线）：运行位置 ≠ 是否计费——只看是否实际调 AI（云端执行走既有
 *     计量；本机执行零 AI 调用零计费）。
 *
 *   与既有机器的关系：device-hub 的 device_tasks 队列管「单次任务投递」；
 *   本服务管「周期任务错过补跑」的调度语义（ occurrence 幂等 + catchup 策略）。
 */

import { getDb } from '../../db.js';
import { isDeviceOnline, sendToDevice } from '../../device-hub.js';

export type RunLocation = 'cloud' | 'device';
export type CatchupPolicy = 'last' | 'all';

/** 设保表：org_alerts（幂等建表；T04） */
export function ensureOrgAlertsTable(): void {
  getDb().exec(`
    CREATE TABLE IF NOT EXISTS org_alerts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      org_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      title TEXT NOT NULL,
      detail TEXT,
      dedup_key TEXT,
      created_at TEXT NOT NULL,
      resolved_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_org_alerts_org ON org_alerts(org_id, kind, created_at);
    CREATE INDEX IF NOT EXISTS idx_org_alerts_dedup ON org_alerts(dedup_key) WHERE dedup_key IS NOT NULL;
  `);
}

// ── 任务的设备绑定（运行位置= device 时的目标设备） ─────────────────────────

/** 用户的主设备（最近在线/最后活跃；无设备返回 null） */
export function primaryDeviceOf(userId: string): { id: string; name: string; online: boolean } | null {
  const row = getDb()
    .prepare('SELECT id, name FROM devices WHERE owner_user_id = ? ORDER BY last_seen_at DESC LIMIT 1')
    .get(userId) as { id: string; name: string } | undefined;
  if (!row) return null;
  return { id: row.id, name: row.name, online: isDeviceOnline(row.id) };
}

// ── 周期到期处理（task-scheduler 钩子调用） ────────────────────────────────

export interface DeferOutcome {
  action: 'dispatch_now' | 'deferred' | 'cloud_fallback' | 'no_device';
  deferredStreak?: number;
  alertRaised?: boolean;
}

/**
 * 周期任务到期时的运行位置决策（task-scheduler 在派发前调用）：
 *   - cloud（默认）→ dispatch_now（走原云端执行路径）；
 *   - device + 在线 → dispatch_now（投 task.assign 到设备，回执 task_result）；
 *   - device + 离线 → deferred（记 task_defer_log；连续 ≥3 → org_alerts 告警）。
 * occurrenceKey 幂等：同周期只 defer 一次。
 */
export function handleScheduledDue(options: {
  taskId: string;
  taskRunId: string;
  ownerUserId: string;
  runLocation: RunLocation;
  occurrenceKey: string;
  taskPayload: Record<string, unknown>;
}): DeferOutcome {
  if (options.runLocation !== 'device') return { action: 'dispatch_now' };

  const device = primaryDeviceOf(options.ownerUserId);
  if (!device) return { action: 'cloud_fallback' }; // 无绑定设备：回落云端（不丢任务）

  if (device.online) {
    // 在线直发：task.assign（设备回执 task_result → recordDeviceTaskResult）
    const sent = sendToDevice(device.id, {
      type: 'task.assign',
      taskId: options.taskRunId,
      kind: String(options.taskPayload.kind ?? 'file_write'),
      payload: options.taskPayload,
      deliveryMode: 'normal',
    });
    if (sent) return { action: 'dispatch_now' };
    // 发送失败（socket 竞态刚掉线）：按离线 defer 处理
    const streakFallback = deferOnce(options.taskId, options.taskRunId, options.occurrenceKey, 'offline_device');
    return { action: 'deferred', deferredStreak: streakFallback };
  }

  // 离线：defer（幂等：同 occurrence_key 已记录则不重复计次）
  const streak = deferOnce(options.taskId, options.taskRunId, options.occurrenceKey, 'offline_device');
  const alertRaised = streak >= 3 ? raiseStreakAlert(options.taskId, options.ownerUserId, streak) : false;
  return { action: 'deferred', deferredStreak: streak, alertRaised };
}

/** 记一次 defer（occurrence 幂等；返回连续 defer 次数） */
export function deferOnce(taskId: string, taskRunId: string, occurrenceKey: string, reason: string): number {
  ensureOrgAlertsTable();
  const db = getDb();
  const now = new Date().toISOString();
  const dup = db
    .prepare('SELECT 1 FROM task_defer_log WHERE task_id = ? AND occurrence_key = ?')
    .get(taskId, occurrenceKey);
  if (dup) {
    // 已记录：返回现有连续计数
    const row = db.prepare('SELECT streak FROM task_defer_streaks WHERE task_id = ?').get(taskId) as { streak: number } | undefined;
    return Number(row?.streak ?? 1);
  }
  db.prepare(
    'INSERT INTO task_defer_log (task_id, task_run_id, occurrence_key, reason, created_at) VALUES (?, ?, ?, ?, ?)',
  ).run(taskId, taskRunId, occurrenceKey, reason, now);
  db.exec(`
    CREATE TABLE IF NOT EXISTS task_defer_streaks (
      task_id TEXT PRIMARY KEY,
      streak INTEGER NOT NULL DEFAULT 0,
      last_deferred_at TEXT
    );
  `);
  db.prepare(
    `INSERT INTO task_defer_streaks (task_id, streak, last_deferred_at) VALUES (?, 1, ?)
     ON CONFLICT(task_id) DO UPDATE SET streak = task_defer_streaks.streak + 1, last_deferred_at = excluded.last_deferred_at`,
  ).run(taskId, now);
  const row = db.prepare('SELECT streak FROM task_defer_streaks WHERE task_id = ?').get(taskId) as { streak: number };
  return row.streak;
}

/** 连续 3 次告警（dedup：同任务同 streak 只报一次；resolved 由管理端处理） */
export function raiseStreakAlert(taskId: string, ownerUserId: string, streak: number): boolean {
  ensureOrgAlertsTable();
  const orgRow = getDb()
    .prepare('SELECT org_id FROM users WHERE id = ?')
    .get(ownerUserId) as { org_id: string | null } | undefined;
  if (!orgRow?.org_id) return false;
  const dedupKey = `defer_streak:${taskId}:${streak}`;
  const dup = getDb().prepare('SELECT 1 FROM org_alerts WHERE dedup_key = ?').get(dedupKey);
  if (dup) return false;
  getDb()
    .prepare(
      'INSERT INTO org_alerts (org_id, kind, title, detail, dedup_key, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run(
      orgRow.org_id,
      'deferred_task_streak',
      '本机执行的任务连续多次未执行',
      `任务已连续 ${streak} 个周期在本机未执行（设备离线）。请提醒成员开启电脑并登录客户端，或把该任务改回云端执行。`,
      dedupKey,
      new Date().toISOString(),
    );
  return true;
}

// ── 设备上线补跑（device-hub markDeviceOnline 后调用） ─────────────────────

/**
 * 补跑设备离线期间错过的周期任务：
 *   last=只补最近一次（默认）；all=全部补跑。
 * 返回补跑投递数。
 */
export function catchUpDeferredTasks(deviceId: string, policy: CatchupPolicy = 'last'): number {
  ensureOrgAlertsTable();
  const db = getDb();
  const device = db.prepare('SELECT owner_user_id FROM devices WHERE id = ?').get(deviceId) as { owner_user_id: string } | undefined;
  if (!device) return 0;

  const rows = db
    .prepare(
      `SELECT dl.id AS defer_id, dl.task_id, dl.task_run_id, dl.occurrence_key,
              st.run_location
       FROM task_defer_log dl
       JOIN scheduled_tasks st ON st.id = dl.task_id
       JOIN devices d ON d.owner_user_id = st.created_by
       WHERE d.id = ? AND dl.replayed_at IS NULL
       ORDER BY dl.created_at ${policy === 'last' ? 'DESC' : 'ASC'}`,
    )
    .all(deviceId) as Array<{ defer_id: number; task_id: string; task_run_id: string; occurrence_key: string; run_location: string }>;

  const targets = policy === 'last' ? rows.slice(0, 1) : rows;
  let dispatched = 0;
  const now = new Date().toISOString();
  for (const row of targets) {
    if (row.run_location !== 'device') continue;
    const sent = sendToDevice(deviceId, {
      type: 'task.assign',
      taskId: row.task_run_id,
      kind: 'file_write',
      payload: { catchupOf: row.task_run_id, occurrenceKey: row.occurrence_key },
      deliveryMode: 'missed',
      catchup: policy,
      occurrenceKey: row.occurrence_key,
    });
    if (sent) {
      db.prepare('UPDATE task_defer_log SET replayed_at = ? WHERE id = ?').run(now, row.defer_id);
      dispatched += 1;
    }
  }
  // 成功补跑 → 连续计数清零
  if (dispatched > 0) {
    db.prepare('UPDATE task_defer_streaks SET streak = 0 WHERE task_id IN (SELECT task_id FROM task_defer_log WHERE replayed_at IS NOT NULL)').run();
  }
  return dispatched;
}
