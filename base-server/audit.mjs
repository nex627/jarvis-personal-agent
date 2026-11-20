/**
 * 统一审计流（docs/weave/67 号 §一）
 *
 * 一条流同时承担四件事：合规（谁看了/改了）、安全（越权留痕）、计量（日后扣积分）、
 * 流转（68 号跨应用链路）。所以 schema 一次定死，改它等于改所有下游。
 *
 * 落点：data/audit/<YYYY-MM-DD>/<app>.jsonl —— append-only，按天切分，权限 600。
 * 单日单应用超 64MB 自动滚到 <app>.2.jsonl，避免单文件过大扫不动。
 *
 * 铁律：
 *   1. 所有写入口只许调本模块，不许自己拼 JSON 写文件
 *   2. 读按「请求」记一条（不是按行），行数进 meta.count
 *   3. 被拒的请求必须记，result="denied" + code
 *   4. 审计失败不阻塞业务，但必须打 error 日志（否则等于静默丢审计）
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// AUDIT_DIR 可覆盖：副本演练（临时端口实例）不该往真实审计流里写字
const AUDIT_DIR = process.env.AUDIT_DIR
  ? path.resolve(process.env.AUDIT_DIR)
  : path.join(ROOT, 'data', 'audit');

/** 单文件滚动阈值 */
const MAX_FILE_BYTES = 64 * 1024 * 1024;
/** 保留天数（A6：只写不清理会打满磁盘） */
const KEEP_DAYS = Number(process.env.AUDIT_KEEP_DAYS || 30);

const SAFE_APP = /^[a-z0-9_-]+$/;

/** 本地时区的 YYYY-MM-DD（审计按人看的日历切，用本地时区） */
function dayKey(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** ISO 时间带本地偏移，便于与其他系统对账 */
function isoNow(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  const oh = p(Math.floor(Math.abs(off) / 60));
  const om = p(Math.abs(off) % 60);
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${String(d.getMilliseconds()).padStart(3, '0')}${sign}${oh}:${om}`;
}

function appDir(app) {
  const safe = SAFE_APP.test(String(app || '')) ? String(app) : 'unknown';
  return path.join(AUDIT_DIR, dayKey(), `${safe}.jsonl`);
}

/** 当前该写哪个文件（超阈值就换序号） */
function targetFile(app) {
  const base = appDir(app);
  try {
    const st = fs.statSync(base);
    if (st.size < MAX_FILE_BYTES) return base;
    let n = 2;
    for (;;) {
      const alt = base.replace(/\.jsonl$/, `.${n}.jsonl`);
      if (!fs.existsSync(alt)) return alt;
      if (fs.statSync(alt).size < MAX_FILE_BYTES) return alt;
      n += 1;
    }
  } catch {
    return base;
  }
}

/** 写一条。补 ts / trace_id，失败不抛。 */
export function audit(event) {
  try {
    const file = targetFile(event.app);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const row = {
      ts: event.ts || isoNow(),
      trace_id: event.trace_id || null,
      correlation_id: event.correlation_id || null,
      kind: event.kind || 'read',
      actor: event.actor || { user_id: 'unknown', org_id: 'unknown', via: 'web' },
      app: event.app || 'unknown',
      cap: event.cap || null,
      row: event.row || null,
      patch: event.patch || null,
      result: event.result || 'ok',
      code: event.code || null,
      ms: typeof event.ms === 'number' ? event.ms : null,
      meta: event.meta || null,
    };
    fs.appendFileSync(file, JSON.stringify(row) + '\n', 'utf8');
    // 600：内部审计含金额/客户名，不做脱敏但要限权（Windows 上 chmod 语义有限，忽略失败）
    try { fs.chmodSync(file, 0o600); } catch { /* noop */ }
    return true;
  } catch (e) {
    console.error('[audit] 写入失败:', e.message);
    return false;
  }
}

/** 统一构造 actor 段 */
export function actorOf(user, via = 'web') {
  return {
    user_id: (user && (user.user_id || user.id)) || 'unknown',
    org_id: (user && (user.org_id || user.tenant)) || 'unknown',
    via,
  };
}

/** 读：一次请求一条，行数进 meta.count */
export function auditRead({ user, app, cap, count, ms, traceId, correlationId, via = 'web', meta }) {
  return audit({
    trace_id: traceId, correlation_id: correlationId, kind: 'read',
    actor: actorOf(user, via), app, cap,
    result: 'ok', ms,
    meta: { ...(meta || {}), count: count ?? null },
  });
}

/** 写：patch 记 canonical 的 from/to，不记完整对象。create 用 kind:'create'（新建不是覆盖，别混在 write 里） */
export function auditWrite({ user, app, cap, row, patch, result = 'ok', code, ms, traceId, correlationId, via = 'web', meta, kind = 'write' }) {
  return audit({
    trace_id: traceId, correlation_id: correlationId, kind: kind,
    actor: actorOf(user, via), app, cap, row, patch,
    result, code, ms, meta,
  });
}

/** 拒绝：越权探测必须留痕 */
export function auditDeny({ user, app, cap, code, row, kind = 'deny', ms, traceId, meta }) {
  return audit({
    trace_id: traceId, kind,
    actor: actorOf(user), app, cap, row,
    result: 'denied', code, ms, meta,
  });
}

/** 导出单独记（行数与筛选条件，导出比写入更危险） */
export function auditExport({ user, app, cap, count, filter, traceId }) {
  return audit({
    trace_id: traceId, kind: 'export',
    actor: actorOf(user), app, cap,
    result: 'ok', meta: { count, filter: filter || null },
  });
}

/**
 * A6 审计轮转：启动时清理超期日期目录。
 * 只删 data/audit 下形如 YYYY-MM-DD 的目录，其他一律不碰。
 */
export function rotate({ keepDays = KEEP_DAYS, now = new Date() } = {}) {
  let removed = 0;
  try {
    if (!fs.existsSync(AUDIT_DIR)) return { removed: 0 };
    const cutoff = new Date(now.getTime() - keepDays * 86400_000);
    const cutoffKey = dayKey(cutoff);
    for (const name of fs.readdirSync(AUDIT_DIR)) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(name)) continue;
      if (name >= cutoffKey) continue; // 字符串比较对 YYYY-MM-DD 成立
      const p = path.join(AUDIT_DIR, name);
      fs.rmSync(p, { recursive: true, force: true });
      removed += 1;
    }
  } catch (e) {
    console.error('[audit] 轮转失败:', e.message);
  }
  return { removed, keepDays };
}

/** 供验收/排障：读今天某应用的最近 n 条 */
export function tail(app, n = 50) {
  try {
    const file = appDir(app);
    if (!fs.existsSync(file)) return [];
    const lines = fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean);
    return lines.slice(-n).map((l) => JSON.parse(l));
  } catch {
    return [];
  }
}

export const paths = { AUDIT_DIR, dayKey, isoNow };
