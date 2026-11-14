// 双节点架构：设备中心（本地设备 Runner 的云端控制面）
// - 配对码（8 位 / 5 分钟 / 单次使用，复用 telegram-pairing 模式）
// - 设备连接管理：Token 认证（SHA-256 哈希存储）、心跳、在线/离线判定
// - 任务投递：在线直接下发，离线入库排队（device_tasks.queued），上线自动补发
// - 安全：能力白名单（file_write/screenshot/gui_click 默认，shell 需 admin 开启）、
//   下发权限按 owner_user_id 隔离（admin 全部 / member 仅自己）

import crypto from 'node:crypto';

import { WebSocket } from 'ws';

import { getDb, logAuthEvent } from './db.js';
import { logger } from './logger.js';
import { runForEachTenant } from './tenant-jobs.js';
import { runWithTenant } from './tenant-context.js';
import { TenantMap } from './tenant-collections.js';

// ---------------------------------------------------------------------------
// 配对码
// ---------------------------------------------------------------------------

const PAIR_TTL_MS = 5 * 60 * 1000; // 5 分钟
const CODE_LENGTH = 8;

interface PairingEntry {
  ownerUserId: string; // 设备将绑定到的员工（member）账号
  createdBy: string; // 谁生成的配对码
  expiresAt: number; // epoch ms
}

// code → entry
// 8 位码（40 bit）撞的概率极低，但配对码属于凭据类：单桶时 B 若猜中 A 的码，
// 会消费掉 A 的码并撞上「本库没有该 userId」的报错。按租户分桶后彻底消除。
const pairingCodes = new TenantMap<PairingEntry>();
// `${ownerUserId}` → code（每个员工一个有效配对码，重新生成覆盖旧码）
const ownerCodes = new Map<string, string>();

function randomCode(): string {
  // 去掉易混淆字符（0/O、1/I）提高手工输入容错
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const limit = 256 - (256 % chars.length);
  let result = '';
  while (result.length < CODE_LENGTH) {
    const byte = crypto.randomBytes(1)[0];
    if (byte < limit) result += chars[byte % chars.length];
  }
  return result;
}

export function generateDevicePairingCode(
  ownerUserId: string,
  createdBy: string,
): { code: string; ttlSeconds: number; expiresAt: number } {
  // 撤销该 owner 之前的未使用码
  const prev = ownerCodes.get(ownerUserId);
  if (prev) pairingCodes.delete(prev);

  let code: string;
  do {
    code = randomCode();
  } while (pairingCodes.has(code));

  const expiresAt = Date.now() + PAIR_TTL_MS;
  pairingCodes.set(code, { ownerUserId, createdBy, expiresAt });
  ownerCodes.set(ownerUserId, code);
  return { code, ttlSeconds: PAIR_TTL_MS / 1000, expiresAt };
}

export function verifyDevicePairingCode(
  code: string,
): { ownerUserId: string; createdBy: string } | null {
  const entry = pairingCodes.get(code.toUpperCase());
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    pairingCodes.delete(code.toUpperCase());
    const key = ownerCodes.get(entry.ownerUserId);
    if (key === code.toUpperCase()) ownerCodes.delete(entry.ownerUserId);
    return null;
  }
  pairingCodes.delete(code.toUpperCase());
  const key = ownerCodes.get(entry.ownerUserId);
  if (key === code.toUpperCase()) ownerCodes.delete(entry.ownerUserId);
  return { ownerUserId: entry.ownerUserId, createdBy: entry.createdBy };
}

// ---------------------------------------------------------------------------
// 设备 Token
// ---------------------------------------------------------------------------

export function newDeviceToken(): string {
  return crypto.randomBytes(32).toString('hex');
}

export function hashDeviceToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function getDeviceByTokenHash(tokenHash: string) {
  return getDb()
    .prepare('SELECT * FROM devices WHERE token_hash = ?')
    .get(tokenHash) as Record<string, unknown> | undefined;
}

// ---------------------------------------------------------------------------
// 连接管理（在线映射 + 任务投递）
// ---------------------------------------------------------------------------

const deviceSockets = new Map<string, WebSocket>();

export function isDeviceOnline(deviceId: string): boolean {
  return deviceSockets.has(deviceId);
}

export function sendToDevice(deviceId: string, msg: object): boolean {
  const ws = deviceSockets.get(deviceId);
  if (!ws || ws.readyState !== WebSocket.OPEN) return false;
  try {
    ws.send(JSON.stringify(msg));
    return true;
  } catch (err) {
    logger.error({ deviceId, err }, 'Failed to send task to device');
    return false;
  }
}

export function markDeviceOnline(deviceId: string, ws: WebSocket): void {
  const existing = deviceSockets.get(deviceId);
  if (existing && existing !== ws) {
    try {
      existing.close(4000, 'replaced');
    } catch {
      /* ignore */
    }
  }
  deviceSockets.set(deviceId, ws);
  getDb()
    .prepare('UPDATE devices SET status = ?, last_seen_at = ?, updated_at = ? WHERE id = ?')
    .run('online', new Date().toISOString(), new Date().toISOString(), deviceId);
}

export function markDeviceOffline(deviceId: string): void {
  const ws = deviceSockets.get(deviceId);
  if (ws) {
    // 连接仍在（比如只是 close 事件竞态），交给 close 回调处理
    return;
  }
  getDb()
    .prepare('UPDATE devices SET status = ?, updated_at = ? WHERE id = ?')
    .run('offline', new Date().toISOString(), deviceId);
}

/** 心跳计时器：>40s 未收到心跳的在线设备判定离线 */
const HEARTBEAT_MAX_AGE_MS = 40 * 1000;
export function startDeviceHeartbeatSweep(): void {
  setInterval(() => {
    // 库级隔离：devices 表在每个租户库里各有一份，必须逐租户扫描。
    runForEachTenant('device-heartbeat-sweep', () => {
      try {
        const stale = getDb()
          .prepare(
            "SELECT id FROM devices WHERE status = 'online' AND (last_seen_at IS NULL OR last_seen_at < ?)",
          )
          .all(new Date(Date.now() - HEARTBEAT_MAX_AGE_MS).toISOString()) as Array<{
          id: string;
        }>;
        for (const row of stale) {
          if (isDeviceOnline(row.id)) continue; // 仍在映射且刚续过心跳，跳过
          getDb()
            .prepare('UPDATE devices SET status = ?, updated_at = ? WHERE id = ?')
            .run('offline', new Date().toISOString(), row.id);
          logger.info(
            { deviceId: row.id },
            'Device heartbeat expired, marked offline',
          );
        }
      } catch (err) {
        logger.error({ err }, 'Device heartbeat sweep failed');
      }
    });

    // 排队/已下发但超过 24h 无回执的任务自动作废（风险#3 对策，防止无限悬置）
    runForEachTenant('device-task-ttl-sweep', () => {
      try {
        const staleTasks = getDb()
          .prepare(
            "SELECT id FROM device_tasks WHERE status IN ('queued', 'assigned') AND created_at < ?",
          )
          .all(new Date(Date.now() - DEVICE_TASK_TTL_MS).toISOString()) as Array<{ id: string }>;
        if (staleTasks.length > 0) {
          const expireStmt = getDb().prepare(
            `UPDATE device_tasks SET status = 'expired', result = ?, finished_at = ?, updated_at = ?
             WHERE id = ? AND status IN ('queued', 'assigned')`,
          );
          for (const t of staleTasks) {
            expireStmt.run(
              JSON.stringify({ reason: '排队超过 24 小时未执行，自动作废' }),
              new Date().toISOString(),
              new Date().toISOString(),
              t.id,
            );
            logger.info(
              { taskId: t.id },
              'Device task expired (queued > 24h, no result)',
            );
          }
        }
      } catch (err) {
        logger.error({ err }, 'Device task TTL sweep failed');
      }
    });
  }, 30 * 1000).unref();
}

/** 设备任务 TTL：排队/已下发但 24h 无回执 → 作废 */
const DEVICE_TASK_TTL_MS = 24 * 60 * 60 * 1000;

// ---------------------------------------------------------------------------
// 任务投递 / 结果回执
// ---------------------------------------------------------------------------

export function deliverTask(task: Record<string, unknown>): boolean {
  const deviceId = String(task.device_id);
  // R2（2026-10-21 QA）：投递前校验设备能力白名单——设计意图是
  // "设备声明了某能力，云端才投递对应任务"；配对时已静默过滤非法声明，
  // 这里是最后一道闸：设备库里的 capability 不含目标 kind 就不投。
  const device = getDb()
    .prepare('SELECT capability FROM devices WHERE id = ?')
    .get(deviceId) as { capability: string | null } | undefined;
  const kind = String(task.request_type || '');
  let allowed: string[] = [];
  try {
    allowed = JSON.parse(String(device?.capability || '[]')) as string[];
  } catch {
    allowed = [];
  }
  if (device && !allowed.includes(kind)) {
    getDb()
      .prepare(
        "UPDATE device_tasks SET status = 'rejected', updated_at = ? WHERE id = ?",
      )
      .run(new Date().toISOString(), String(task.id));
    insertOrgAlertIfConfigured(
      deviceId,
      kind,
      `任务 ${String(task.id)} 类型 ${kind} 超出设备能力白名单，已拒绝投递`,
    );
    logger.warn(
      { deviceId, taskId: String(task.id), kind, allowed },
      'deliverTask rejected: capability not declared',
    );
    return false;
  }
  const sent = sendToDevice(deviceId, {
    type: 'task_assign',
    taskId: task.id,
    request_type: task.request_type,
    payload: JSON.parse(String(task.payload || '{}')),
  });
  if (sent) {
    getDb()
      .prepare(
        "UPDATE device_tasks SET status = 'assigned', assigned_at = ?, updated_at = ? WHERE id = ?",
      )
      .run(new Date().toISOString(), new Date().toISOString(), String(task.id));
  }
  return sent;
}

/** 能力拒绝留痕：org_alerts（幂等建表；defer-service 同结构）。 */
function insertOrgAlertIfConfigured(
  deviceId: string,
  kind: string,
  message: string,
): void {
  try {
    const db = getDb();
    db.exec(`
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
    `);
    const owner = db
      .prepare('SELECT owner_user_id FROM devices WHERE id = ?')
      .get(deviceId) as { owner_user_id: string } | undefined;
    if (!owner) return;
    db.prepare(
      `INSERT INTO org_alerts (org_id, kind, title, detail, dedup_key, created_at)
       VALUES (?, 'capability_reject', ?, ?, ?, ?)`,
    ).run(
      owner.owner_user_id,
      `设备能力白名单拒绝（${kind}）`,
      message,
      `capability_reject:${deviceId}:${kind}`,
      new Date().toISOString(),
    );
  } catch {
    // 留痕失败不阻塞投递主流程
  }
}

/** 设备上线后补发该设备排队中的任务 */
export function dispatchQueuedTasks(deviceId: string): void {
  const tasks = getDb()
    .prepare(
      "SELECT * FROM device_tasks WHERE device_id = ? AND status IN ('queued') ORDER BY created_at ASC",
    )
    .all(deviceId) as Record<string, unknown>[];
  for (const task of tasks) {
    deliverTask(task);
  }
}

export function cancelDeviceTask(taskId: string): boolean {
  const db = getDb();
  const task = db
    .prepare('SELECT * FROM device_tasks WHERE id = ?')
    .get(taskId) as Record<string, unknown> | undefined;
  if (!task || ['success', 'failed', 'timeout', 'canceled'].includes(String(task.status))) {
    return false;
  }
  db.prepare(
    "UPDATE device_tasks SET status = 'canceled', finished_at = ?, updated_at = ? WHERE id = ?",
  ).run(new Date().toISOString(), new Date().toISOString(), taskId);
  sendToDevice(String(task.device_id), { type: 'task_cancel', taskId });
  return true;
}

/** Runner 回执：task_result {taskId, ok, output, error} */
export function recordDeviceTaskResult(
  taskId: string,
  ok: boolean,
  output: unknown,
  error?: string,
): void {
  const db = getDb();
  const task = db
    .prepare('SELECT * FROM device_tasks WHERE id = ?')
    .get(taskId) as Record<string, unknown> | undefined;
  if (!task) return;
  const status = ok ? 'success' : 'failed';
  db.prepare(
    "UPDATE device_tasks SET status = ?, result = ?, finished_at = ?, updated_at = ? WHERE id = ?",
  ).run(
    status,
    JSON.stringify(error ? { ok, error, output } : { ok, output }),
    new Date().toISOString(),
    new Date().toISOString(),
    taskId,
  );
}

// ---------------------------------------------------------------------------
// 设备 WebSocket 首次认证协议
// ---------------------------------------------------------------------------

const AUTH_TIMEOUT_MS = 15 * 1000;

/**
 * Runner 连接处理：
 * 1) 15s 内必须完成 pair（配对码）或 auth（Token）消息，否则关闭
 * 2) pair: 校验配对码 → 创建设备行（存 Token 哈希）→ 返回 device_id + token（仅此一次）
 * 3) auth: 校验 Token → 进入设备循环（heartbeat / task_result）
 * 4) 连接断开 → 标记离线；排队任务待下次上线补发
 *
 * @param tenantId 该连接所属租户。WS 事件不继承握手时的 ALS 上下文，所以每一帧
 *   都必须在 runWithTenant 内处理，否则 `getDb()` 在 SaaS 下抛
 *   TenantContextMissingError。private 下传 undefined，行为与历史一致。
 */
export function handleDeviceSocket(ws: WebSocket, tenantId?: string): void {
  let deviceId: string | null = null;
  const authTimer = setTimeout(() => {
    ws.close(4001, 'auth timeout');
  }, AUTH_TIMEOUT_MS);

  const send = (msg: object) => {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  };

  // 同上：提取成具名函数，让 ws.on 只负责「进租户 + 调用」。
  const handleDeviceMessage = (raw: unknown): void => {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(String(raw));
    } catch {
      send({ type: 'error', error: 'invalid json' });
      return;
    }

    // ── 配对 ──
    if (msg.type === 'pair') {
      const code = String(msg.code || '').trim().toUpperCase();
      const entry = verifyDevicePairingCode(code);
      if (!entry) {
        send({ type: 'pair_result', ok: false, error: '配对码无效或已过期' });
        return;
      }
      const db = getDb();
      const owner = db
        .prepare('SELECT id, username FROM users WHERE id = ? AND status = ?')
        .get(entry.ownerUserId, 'active') as { id: string; username: string } | undefined;
      if (!owner) {
        send({ type: 'pair_result', ok: false, error: '绑定的员工账号不存在或已停用' });
        return;
      }
      const deviceIdNew = crypto.randomUUID();
      const token = newDeviceToken();
      const name = String(msg.device_name || `${owner.username}-电脑`).slice(0, 64);
      const claimed = Array.isArray(msg.capability)
        ? msg.capability.map((c) => String(c))
        : [];
      // 能力白名单：只接受白名单内的能力声明
      // 【T04】扩展端云分工能力：local_vault（本地加密库）/ preprocess（本地解析）
      // / deferred_task（延迟任务执行）——设备声明后云端才投递对应任务
      const ALLOWED = ['file_write', 'screenshot', 'gui_click', 'shell', 'local_vault', 'preprocess', 'deferred_task'];
      const capability = claimed.filter((c) => ALLOWED.includes(c));
      const base = ['file_write', 'screenshot', 'gui_click'];
      const finalCapability = Array.from(new Set([...capability, ...base]));
      db.prepare(
        `INSERT INTO devices (
          id, name, owner_user_id, capability, shell_enabled, confirm_enabled,
          token_hash, status, last_seen_at, paired_at, created_by,
          created_at, updated_at
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      ).run(
        deviceIdNew,
        name,
        owner.id,
        JSON.stringify(finalCapability),
        0, // shell 默认关闭
        1, // 试运行期本机确认弹窗默认开
        hashDeviceToken(token),
        'offline',
        null,
        new Date().toISOString(),
        entry.createdBy,
        new Date().toISOString(),
        new Date().toISOString(),
      );
      logger.info({ deviceId: deviceIdNew, owner: owner.username }, 'Device paired');
      try {
        logAuthEvent({
          event_type: 'device_paired',
          username: owner.username,
          actor_username: entry.createdBy,
          details: { device_id: deviceIdNew, device_name: name },
        });
      } catch {
        /* 审计失败不阻断配对 */
      }
      send({
        type: 'pair_result',
        ok: true,
        device_id: deviceIdNew,
        name,
        token,
        grace_note: 'Token 只返回一次，请保存到本机配置并用于后续连接认证',
      });
      return;
    }

    // ── Token 认证 ──
    if (msg.type === 'auth') {
      const token = String(msg.token || '');
      if (!token) {
        send({ type: 'auth_result', ok: false, error: '缺少 token' });
        ws.close(4003, 'no token');
        return;
      }
      const row = getDeviceByTokenHash(hashDeviceToken(token));
      if (!row) {
        send({ type: 'auth_result', ok: false, error: 'Token 无效' });
        ws.close(4003, 'invalid token');
        return;
      }
      deviceId = String(row.id);
      clearTimeout(authTimer);
      markDeviceOnline(deviceId, ws);
      logger.info({ deviceId }, 'Device authenticated & online');
      send({
        type: 'auth_result',
        ok: true,
        config: {
          confirm_enabled: row.confirm_enabled === 1,
          confirm_mode: Number(row.confirm_mode ?? 0),
          shell_enabled: row.shell_enabled === 1,
          capability: JSON.parse(String(row.capability || '[]') || '[]'),
        },
      });
      dispatchQueuedTasks(deviceId);
      // 【T04】设备上线：补跑离线期间错过的周期任务（catchup 策略按任务配置：
      // 任一待补跑任务为 all → 全量补跑；否则 last 只补最近一次）
      try {
        const { catchUpDeferredTasks } = require('./services/edge/defer-service.js') as typeof import('./services/edge/defer-service.js');
        const hasAll = !!getDb()
          .prepare(
            `SELECT 1 FROM task_defer_log dl
             JOIN scheduled_tasks st ON st.id = dl.task_id
             JOIN devices d ON d.owner_user_id = st.created_by
             WHERE d.id = ? AND dl.replayed_at IS NULL AND st.catchup_policy = 'all' LIMIT 1`,
          )
          .get(deviceId);
        const caught = catchUpDeferredTasks(deviceId, hasAll ? 'all' : 'last');
        if (caught > 0) {
          logger.info({ deviceId, caught }, 'Deferred tasks caught up on device online');
        }
      } catch (err) {
        logger.warn({ deviceId, err }, 'catchUpDeferredTasks failed (non-fatal)');
      }
      return;
    }

    // ── 已认证消息 ──
    if (!deviceId) {
      send({ type: 'error', error: 'unauthorized: pair or auth first' });
      return;
    }
    if (msg.type === 'heartbeat') {
      getDb()
        .prepare('UPDATE devices SET last_seen_at = ?, updated_at = ? WHERE id = ?')
        .run(new Date().toISOString(), new Date().toISOString(), deviceId);
      return;
    }
    if (msg.type === 'task_result') {
      const taskId = String(msg.taskId || '');
      if (taskId) {
        recordDeviceTaskResult(taskId, msg.ok === true, msg.output, String(msg.error || ''));
        logger.info({ deviceId, taskId, ok: msg.ok }, 'Device task result received');
      }
      return;
    }

    // ── 【T04】端云分工 edge 消息分支 ──
    // edge.config：组织开关即时推送（客户端拉取兜底走 GET /api/edge/sync）
    if (msg.type === 'edge.config_sync') {
      // 客户端请求当前开关快照（拉取兜底通道；WS 主动推送由 org 开关变更触发）
      try {
        const { readOrgEdgeSwitches } = require('./services/edge/sync-scopes.js') as typeof import('./services/edge/sync-scopes.js');
        const deviceRow = getDb()
          .prepare('SELECT owner_user_id FROM devices WHERE id = ?')
          .get(deviceId) as { owner_user_id: string } | undefined;
        const ownerRow = deviceRow
          ? (getDb()
              .prepare('SELECT org_id FROM users WHERE id = ?')
              .get(deviceRow.owner_user_id) as { org_id: string | null } | undefined)
          : undefined;
        if (ownerRow?.org_id) {
          const switches = readOrgEdgeSwitches(ownerRow.org_id);
          send({
            t: 'edge.config',
            masking_enabled: switches.maskingEnabled,
            pure_local_chat: switches.pureLocalChat,
            force_local_vault: switches.forceLocalVault,
            recovery_rv: switches.recoveryCodeRv,
          });
        } else {
          send({ t: 'error', error: 'edge.config_sync: 设备归属用户无组织上下文' });
        }
      } catch (err) {
        send({ t: 'error', error: `edge.config_sync 失败：${(err as Error).message}` });
      }
      return;
    }

    // 未知消息兜底（T04 修复陷阱①：此前静默忽略，客户端无从得知消息未受理）
    logger.warn({ deviceId, type: String(msg.type) }, 'Device sent unknown message type');
    send({ t: 'error', error: `未知消息类型：${String(msg.type)}` });
  };

  ws.on('message', (raw) => {
    if (tenantId === undefined) {
      handleDeviceMessage(raw);
      return;
    }
    runWithTenant(tenantId, () => handleDeviceMessage(raw));
  });

  ws.on('close', () => {
    clearTimeout(authTimer);
    if (deviceId) {
      // 仅当这次连接仍是当前连接时标记离线
      if (deviceSockets.get(deviceId) === ws) {
        deviceSockets.delete(deviceId);
        const markOffline = () =>
          getDb()
            .prepare('UPDATE devices SET status = ?, updated_at = ? WHERE id = ?')
            .run('offline', new Date().toISOString(), deviceId);
        if (tenantId === undefined) markOffline();
        else runWithTenant(tenantId, markOffline);
        logger.info({ deviceId }, 'Device disconnected, marked offline');
      }
    }
  });

  ws.on('error', (err) => {
    logger.warn({ err }, 'Device socket error');
  });
}

