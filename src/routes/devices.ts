// 设备中心 REST API：配对码 / 设备列表 / 任务下发与取消
// 权限模型：admin 全部；member 仅自己名下设备（owner_user_id 隔离，与 CRM 私海一致）

import { Hono } from 'hono';
import { randomUUID } from 'node:crypto';

import type { Variables } from '../web-context.js';
import { authMiddleware } from '../middleware/auth.js';
import type { AuthUser } from '../types.js';
import { getDb, logAuthEvent } from '../db.js';
import { logger } from '../logger.js';
import {
  generateDevicePairingCode,
  deliverTask,
  cancelDeviceTask,
  isDeviceOnline,
} from '../device-hub.js';

// 注意：`app.route()` 会把子路由并入主 app 的 router，strict 跟随主 app（默认 true），
// 因此 `/api/devices` 只匹配不带尾斜杠的路径——前端调用一律不带尾斜杠。
const devices = new Hono<{ Variables: Variables }>();
devices.use('*', authMiddleware);

const now = () => new Date().toISOString();

/** admin 可操作任意设备，member 仅限自己名下 */
function canAccessDevice(
  user: AuthUser,
  device: Record<string, unknown>,
): boolean {
  return user.role === 'admin' || String(device.owner_user_id) === user.id;
}

function safeDeviceRow(row: Record<string, unknown>) {
  return { ...row, capability: parseCapability(row.capability) };
}

function parseCapability(value: unknown): string[] {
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

const TASK_REQUEST_TYPES = ['file_write', 'screenshot', 'gui_click', 'shell'];

// ---------------------------------------------------------------------------
// 配对码
// ---------------------------------------------------------------------------

/** 生成配对码：member 只能为本人生成；admin 可指定任何员工 */
devices.post('/pairing-code', async (c) => {
  const user = c.get('user') as AuthUser;
  let body: { owner_user_id?: string } = {};
  try {
    body = await c.req.json();
  } catch {
    /* 允许空 body */
  }
  let ownerUserId = user.id;
  if (user.role === 'admin' && body.owner_user_id) {
    ownerUserId = String(body.owner_user_id);
  }
  const owner = getDb()
    .prepare('SELECT id, username FROM users WHERE id = ? AND status = ?')
    .get(ownerUserId, 'active') as { id: string; username: string } | undefined;
  if (!owner) return c.json({ error: '指定员工账号不存在或已停用' }, 400);

  const result = generateDevicePairingCode(ownerUserId, user.username);
  logger.info(
    { owner: owner.username, by: user.username },
    'Device pairing code generated',
  );
  return c.json({
    ok: true,
    code: result.code,
    ttl_seconds: result.ttlSeconds,
    expires_at: result.expiresAt,
    owner_user_id: ownerUserId,
    owner_username: owner.username,
  });
});

// ---------------------------------------------------------------------------
// 数字员工 ↔ 设备绑定（staff_id 为前端预制标识，如 staff-3）
// 权限：admin 任意设备；member 仅可绑定/解绑自己名下设备
// 注意：Hono 按声明顺序匹配，静态路由必须声明在 /:id 参数路由之前
// ---------------------------------------------------------------------------

/** 绑定列表：admin 全部，member 仅自己名下设备 */
devices.get('/bindings', async (c) => {
  const user = c.get('user') as AuthUser;
  const db = getDb();
  const rows = (
    user.role === 'admin'
      ? db
          .prepare(
            `SELECT b.id, b.staff_id, b.device_id, d.name AS device_name,
                    d.status AS device_status, d.last_seen_at,
                    u.username AS owner_username, b.created_by, b.created_at
             FROM staff_device_bindings b
             JOIN devices d ON b.device_id = d.id
             LEFT JOIN users u ON d.owner_user_id = u.id
             ORDER BY b.created_at DESC`,
          )
          .all()
      : db
          .prepare(
            `SELECT b.id, b.staff_id, b.device_id, d.name AS device_name,
                    d.status AS device_status, d.last_seen_at,
                    u.username AS owner_username, b.created_by, b.created_at
             FROM staff_device_bindings b
             JOIN devices d ON b.device_id = d.id
             LEFT JOIN users u ON d.owner_user_id = u.id
             WHERE d.owner_user_id = ? ORDER BY b.created_at DESC`,
          )
          .all(user.id)
  ) as Array<Record<string, unknown>>;
  return c.json({ ok: true, bindings: rows });
});

/** 绑定设备到数字员工（幂等，重复绑定返回已有行） */
devices.post('/bindings', async (c) => {
  const user = c.get('user') as AuthUser;
  let body: { staff_id?: unknown; device_id?: unknown };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: '无效请求体' }, 400);
  }
  const staffId = String(body.staff_id || '');
  const deviceId = String(body.device_id || '');
  if (!/^staff-[a-z0-9-]{1,48}$/.test(staffId)) {
    return c.json({ error: 'staff_id 无效（格式 staff-{数字员工标识}）' }, 400);
  }
  const db = getDb();
  const device = db
    .prepare('SELECT * FROM devices WHERE id = ?')
    .get(deviceId) as Record<string, unknown> | undefined;
  if (!device) return c.json({ error: '设备不存在' }, 404);
  if (!canAccessDevice(user, device)) {
    return c.json({ error: '无权绑定该设备（仅可绑定自己名下设备）' }, 403);
  }
  db.prepare(
    'INSERT OR IGNORE INTO staff_device_bindings (id, staff_id, device_id, created_by) VALUES (?,?,?,?)',
  ).run(randomUUID(), staffId, deviceId, user.username);
  const binding = db
    .prepare(
      'SELECT * FROM staff_device_bindings WHERE staff_id = ? AND device_id = ?',
    )
    .get(staffId, deviceId) as Record<string, unknown>;
  logAuthEvent({
    event_type: 'device_staff_bound',
    username: String(device.owner_user_id),
    actor_username: user.username,
    details: { staff_id: staffId, device_id: deviceId },
  });
  return c.json({ ok: true, binding });
});

/** 解除绑定：本人设备或 admin */
devices.delete('/bindings/:id', async (c) => {
  const user = c.get('user') as AuthUser;
  const db = getDb();
  const b = db
    .prepare('SELECT * FROM staff_device_bindings WHERE id = ?')
    .get(c.req.param('id')) as Record<string, unknown> | undefined;
  if (!b) return c.json({ error: '绑定不存在' }, 404);
  const device = db
    .prepare('SELECT * FROM devices WHERE id = ?')
    .get(String(b.device_id)) as Record<string, unknown> | undefined;
  if (!device || !canAccessDevice(user, device)) {
    return c.json({ error: '无权解除该绑定（仅可操作自己名下设备）' }, 403);
  }
  db.prepare('DELETE FROM staff_device_bindings WHERE id = ?').run(
    String(b.id),
  );
  logAuthEvent({
    event_type: 'device_staff_unbound',
    username: String(device.owner_user_id),
    actor_username: user.username,
    details: { staff_id: String(b.staff_id), device_id: String(b.device_id) },
  });
  return c.json({ ok: true });
});

// ---------------------------------------------------------------------------
// 设备列表 / 详情 / 更新 / 解绑
// ---------------------------------------------------------------------------

devices.get('/', async (c) => {
  const user = c.get('user') as AuthUser;
  const db = getDb();
  const rows = (
    user.role === 'admin'
      ? db
          .prepare(
            `SELECT d.*, u.username AS owner_username
             FROM devices d LEFT JOIN users u ON d.owner_user_id = u.id
             ORDER BY d.created_at DESC`,
          )
          .all()
      : db
          .prepare(
            `SELECT d.*, u.username AS owner_username
             FROM devices d LEFT JOIN users u ON d.owner_user_id = u.id
             WHERE d.owner_user_id = ? ORDER BY d.created_at DESC`,
          )
          .all(user.id)
  ) as Record<string, unknown>[];
  return c.json({ ok: true, devices: rows.map(safeDeviceRow) });
});

devices.get('/:id', async (c) => {
  const user = c.get('user') as AuthUser;
  const row = getDb()
    .prepare(
      `SELECT d.*, u.username AS owner_username
       FROM devices d LEFT JOIN users u ON d.owner_user_id = u.id
       WHERE d.id = ?`,
    )
    .get(c.req.param('id')) as Record<string, unknown> | undefined;
  if (!row) return c.json({ error: '设备不存在' }, 404);
  if (!canAccessDevice(user, row))
    return c.json({ error: '无权查看该设备' }, 403);
  return c.json({ ok: true, device: safeDeviceRow(row) });
});

/** 更新设备：name / confirm_mode / confirm_enabled 本人或 admin；shell_enabled 仅 admin */
devices.patch('/:id', async (c) => {
  const user = c.get('user') as AuthUser;
  let body: {
    name?: unknown;
    shell_enabled?: unknown;
    confirm_enabled?: unknown;
    confirm_mode?: unknown;
  } = {};
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: '无效请求体' }, 400);
  }
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM devices WHERE id = ?')
    .get(c.req.param('id')) as Record<string, unknown> | undefined;
  if (!row) return c.json({ error: '设备不存在' }, 404);
  if (!canAccessDevice(user, row))
    return c.json({ error: '无权修改该设备' }, 403);

  const sets: string[] = [];
  const params: unknown[] = [];
  if (typeof body.name === 'string' && body.name.trim()) {
    sets.push('name = ?');
    params.push(body.name.trim().slice(0, 64));
  }
  if (typeof body.confirm_enabled === 'boolean') {
    sets.push('confirm_enabled = ?');
    params.push(body.confirm_enabled ? 1 : 0);
  }
  // 本机确认档位：0=严格确认 1=按需确认(5分钟同类型免弹) 2=完全放开
  if (
    typeof body.confirm_mode === 'number' &&
    [0, 1, 2].includes(body.confirm_mode)
  ) {
    sets.push('confirm_mode = ?');
    params.push(body.confirm_mode);
  }
  if (typeof body.shell_enabled === 'boolean') {
    if (user.role !== 'admin') {
      return c.json({ error: 'shell 能力仅管理员可开启' }, 403);
    }
    sets.push('shell_enabled = ?');
    params.push(body.shell_enabled ? 1 : 0);
  }
  if (!sets.length) return c.json({ error: '没有可更新的字段' }, 400);

  sets.push('updated_at = ?');
  params.push(now());
  // 设备页也能改档位，所以这里必须回写「设备 owner 的账号偏好」——否则聊天里那个下拉
  // 会显示旧值，两边打架（账号偏好是唯一入口，任何写档位的路径都得落到它上面）。
  //   - 写的是 row.owner_user_id 的偏好，不是操作者：admin 改别人的设备时不能改到自己头上；
  //   - 只写 users 那一列，不调 setUserConfirmMode()：那个函数会把 owner 名下所有设备
  //     一起改掉，而这里只动了当前这一台，不能顺手把别的设备也改了。
  const nextConfirmMode =
    typeof body.confirm_mode === 'number' && [0, 1, 2].includes(body.confirm_mode)
      ? body.confirm_mode
      : null;
  const ownerUserId =
    typeof row.owner_user_id === 'string' ? row.owner_user_id : '';
  const applyDeviceUpdate = db.transaction(() => {
    db.prepare(`UPDATE devices SET ${sets.join(', ')} WHERE id = ?`).run(
      ...params,
      String(row.id),
    );
    if (nextConfirmMode !== null && ownerUserId) {
      db.prepare(
        'UPDATE users SET confirm_mode = ?, updated_at = ? WHERE id = ?',
      ).run(nextConfirmMode, now(), ownerUserId);
    }
  });
  applyDeviceUpdate();
  logAuthEvent({
    event_type: 'device_updated',
    username: String(row.owner_user_id),
    actor_username: user.username,
    details: { device_id: String(row.id), fields: sets },
  });
  const updated = db
    .prepare('SELECT * FROM devices WHERE id = ?')
    .get(String(row.id)) as Record<string, unknown>;
  return c.json({ ok: true, device: safeDeviceRow(updated) });
});

/** 解绑（移除）设备：本人或 admin */
devices.delete('/:id', async (c) => {
  const user = c.get('user') as AuthUser;
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM devices WHERE id = ?')
    .get(c.req.param('id')) as Record<string, unknown> | undefined;
  if (!row) return c.json({ error: '设备不存在' }, 404);
  if (!canAccessDevice(user, row))
    return c.json({ error: '无权移除该设备' }, 403);

  db.prepare(
    "UPDATE device_tasks SET status = 'canceled', finished_at = ?, updated_at = ? WHERE device_id = ? AND status IN ('queued','assigned')",
  ).run(now(), now(), String(row.id));
  db.prepare('DELETE FROM devices WHERE id = ?').run(String(row.id));
  logAuthEvent({
    event_type: 'device_detached',
    username: String(row.owner_user_id),
    actor_username: user.username,
    details: { device_id: String(row.id), device_name: String(row.name) },
  });
  return c.json({ ok: true });
});

// ---------------------------------------------------------------------------
// 任务下发 / 查询 / 取消
// ---------------------------------------------------------------------------

/** 下发任务：在线立即投递，离线入队等上线补发 */
devices.post('/tasks', async (c) => {
  const user = c.get('user') as AuthUser;
  let body: {
    device_id?: unknown;
    request_type?: unknown;
    payload?: unknown;
    chat_jid?: unknown;
  };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: '无效请求体' }, 400);
  }
  const deviceId = String(body.device_id || '');
  const requestType = String(body.request_type || '');
  if (!deviceId) return c.json({ error: '缺少 device_id' }, 400);
  if (!TASK_REQUEST_TYPES.includes(requestType)) {
    return c.json(
      { error: `request_type 仅支持: ${TASK_REQUEST_TYPES.join('/')}` },
      400,
    );
  }
  const payload =
    typeof body.payload === 'object' && body.payload !== null
      ? body.payload
      : {};
  if (typeof body.payload === 'string' && body.payload.trim()) {
    try {
      const parsed: unknown = JSON.parse(body.payload);
      if (parsed && typeof parsed === 'object') Object.assign(payload, parsed);
    } catch {
      return c.json({ error: 'payload 必须是 JSON 对象' }, 400);
    }
  }

  const db = getDb();
  const device = db
    .prepare('SELECT * FROM devices WHERE id = ?')
    .get(deviceId) as Record<string, unknown> | undefined;
  if (!device) return c.json({ error: '设备不存在' }, 404);
  if (!canAccessDevice(user, device))
    return c.json({ error: '无权向该设备下发任务' }, 403);

  // shell 任务：设备 shell_enabled 必须开启（开启动作仅 admin，发起侧放开给设备本人）
  if (requestType === 'shell') {
    if (device.shell_enabled !== 1)
      return c.json({ error: '该设备未开启 shell 能力' }, 403);
  }

  const taskId = randomUUID();
  db.prepare(
    `INSERT INTO device_tasks (id, device_id, chat_jid, request_type, payload, status, created_by, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?)`,
  ).run(
    taskId,
    deviceId,
    typeof body.chat_jid === 'string' ? body.chat_jid : null,
    requestType,
    JSON.stringify(payload),
    'queued',
    user.username,
    now(),
    now(),
  );

  let delivered = false;
  if (isDeviceOnline(deviceId)) {
    delivered = deliverTask(
      db
        .prepare('SELECT * FROM device_tasks WHERE id = ?')
        .get(taskId) as Record<string, unknown>,
    );
  }
  logAuthEvent({
    event_type: 'device_task_created',
    username: String(device.owner_user_id),
    actor_username: user.username,
    details: {
      task_id: taskId,
      device_id: deviceId,
      request_type: requestType,
      delivered,
    },
  });
  logger.info(
    { taskId, deviceId, requestType, delivered },
    'Device task created',
  );
  return c.json({
    ok: true,
    task_id: taskId,
    delivered,
    status: delivered ? 'assigned' : 'queued',
  });
});

/** 设备任务列表（按设备） */
devices.get('/:id/tasks', async (c) => {
  const user = c.get('user') as AuthUser;
  const db = getDb();
  const device = db
    .prepare('SELECT * FROM devices WHERE id = ?')
    .get(c.req.param('id')) as Record<string, unknown> | undefined;
  if (!device) return c.json({ error: '设备不存在' }, 404);
  if (!canAccessDevice(user, device))
    return c.json({ error: '无权查看该设备任务' }, 403);
  const limit = Math.min(Number(c.req.query('limit')) || 100, 500);
  const rows = db
    .prepare(
      'SELECT * FROM device_tasks WHERE device_id = ? ORDER BY created_at DESC LIMIT ?',
    )
    .all(String(device.id), limit) as Record<string, unknown>[];
  return c.json({ ok: true, tasks: rows });
});

/** 任务详情 */
devices.get('/tasks/:taskId', async (c) => {
  const user = c.get('user') as AuthUser;
  const db = getDb();
  const task = db
    .prepare(
      `SELECT t.*, u.username AS owner_username
       FROM device_tasks t
       JOIN devices d ON t.device_id = d.id
       LEFT JOIN users u ON d.owner_user_id = u.id
       WHERE t.id = ?`,
    )
    .get(c.req.param('taskId')) as Record<string, unknown> | undefined;
  if (!task) return c.json({ error: '任务不存在' }, 404);
  const device = db
    .prepare('SELECT owner_user_id FROM devices WHERE id = ?')
    .get(String(task.device_id)) as { owner_user_id: string } | undefined;
  if (
    device &&
    !canAccessDevice(user, { owner_user_id: device.owner_user_id })
  ) {
    return c.json({ error: '无权查看该任务' }, 403);
  }
  return c.json({ ok: true, task });
});

/** 取消任务（queued / assigned 状态可取消） */
devices.post('/tasks/:taskId/cancel', async (c) => {
  const user = c.get('user') as AuthUser;
  const db = getDb();
  const task = db
    .prepare('SELECT * FROM device_tasks WHERE id = ?')
    .get(c.req.param('taskId')) as Record<string, unknown> | undefined;
  if (!task) return c.json({ error: '任务不存在' }, 404);
  const device = db
    .prepare('SELECT * FROM devices WHERE id = ?')
    .get(String(task.device_id)) as Record<string, unknown> | undefined;
  if (!device || !canAccessDevice(user, device)) {
    return c.json({ error: '无权取消该任务' }, 403);
  }
  if (!cancelDeviceTask(String(task.id))) {
    return c.json({ error: '任务已结束，无法取消' }, 400);
  }
  logAuthEvent({
    event_type: 'device_task_canceled',
    username: String(device.owner_user_id),
    actor_username: user.username,
    details: { task_id: String(task.id), device_id: String(device.id) },
  });
  return c.json({ ok: true });
});

export default devices;
