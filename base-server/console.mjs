/**
 * 后台（平台管理端）· 独立身份域
 *
 * ── 为什么要有这个文件 ────────────────────────────────────────────────────
 * 前后台是两套东西：
 *
 *   前台（用户端）  引擎 happyclaw 的账号，登录走 /api/auth/login，
 *                   用户在里面跟自己的智能体（产品老牛等）打交道。
 *                   底座只旁观，通过 /admin/v1/session 兑换一张 base_sid，
 *                   够用 /base-sdk/v1 计量就行。
 *
 *   后台（管理端）  三施自己人 / 客户组织管理员的运营账号，登录走
 *                   /console/v1/auth/login，密码在本表，会话是独立 cookie
 *                   （base_console_sid），**不与前台任何身份互相兑换**。
 *
 * 早先后台借用引擎 admin 账号，导致两件事混在一起：同一个登录页、同一套账号，
 * 普通成员只要被标成 admin 就能看见全平台组织名单。分开之后，前台账号再大也
 * 进不了后台，后台账号也看不到用户的聊天内容（它只碰业务层表）。
 *
 * ── 边界 ──────────────────────────────────────────────────────────────────
 *   · 密码用 scrypt + 随机 salt，库里只有 hash；
 *   · 会话落 SQLite（console_sessions），服务重启不掉线；
 *   · 平台账号（role=platform）可跨组织；组织管理员（role=org_admin）钉死在
 *     org_scope 上，切不了；
 *   · 登录失败做进程内限速（同一用户名 60 秒内 5 次失败锁 5 分钟）。
 */
import { randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import { db, now, one, all, run } from './db.mjs';

export const CONSOLE_COOKIE = 'base_console_sid';
const SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 后台会话 12 小时
const KEYLEN = 32;

// ---------------------------------------------------------------- 口令
export function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  const key = scryptSync(String(password), salt, KEYLEN).toString('hex');
  return `scrypt$${salt}$${key}`;
}

export function verifyPassword(password, stored) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, hex] = parts;
  try {
    const got = scryptSync(String(password), salt, KEYLEN);
    const want = Buffer.from(hex, 'hex');
    return got.length === want.length && timingSafeEqual(got, want);
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- 建表
// 表结构同时登记在 sql/m5-console.sql；这里再 ensure 一次，是为了让「已有数据卷
// 的旧实例」升级后不必手工跑迁移 —— entrypoint 只在库不存在时才初始化。
export function ensureConsoleSchema() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS console_accounts (
      id            TEXT PRIMARY KEY,
      username      TEXT NOT NULL UNIQUE,
      pw_hash       TEXT NOT NULL,
      display_name  TEXT,
      role          TEXT NOT NULL DEFAULT 'org_admin'
                    CHECK (role IN ('platform', 'org_admin')),
      org_scope     TEXT,
      status        TEXT NOT NULL DEFAULT 'active'
                    CHECK (status IN ('active', 'disabled')),
      created_at    TEXT NOT NULL,
      last_login_at TEXT
    );
    CREATE TABLE IF NOT EXISTS console_sessions (
      sid        TEXT PRIMARY KEY,
      account_id TEXT NOT NULL REFERENCES console_accounts(id),
      org_id     TEXT,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_console_sess_account ON console_sessions(account_id);
    CREATE INDEX IF NOT EXISTS idx_console_sess_expires ON console_sessions(expires_at);
  `);
}

// ---------------------------------------------------------------- 账号
export function findConsoleAccount(username) {
  return one(
    'SELECT id, username, pw_hash, display_name, role, org_scope, status, last_login_at FROM console_accounts WHERE username = ?',
    String(username || '').trim(),
  );
}

export function listConsoleAccounts() {
  // 只列平台运营（2026-11-14 第二轮）。历史上那批 org_admin 后台账号已经停用，
  // 它们不该再出现在「后台账号」名单里 —— 那张表回答的是「谁能进这个后台」，
  // 而答案现在只有一种人。行保留在库里（审计用），只是不展示。
  return all(
    "SELECT id, username, display_name, role, org_scope, status, created_at, last_login_at FROM console_accounts WHERE role = 'platform' ORDER BY username",
  );
}

export function createConsoleAccount({ username, password, displayName, role, orgScope }) {
  const id = `ca_${randomUUID().slice(0, 8)}`;
  run(
    `INSERT INTO console_accounts (id, username, pw_hash, display_name, role, org_scope, status, created_at)
     VALUES (?,?,?,?,?,?,?,?)`,
    id,
    String(username).trim(),
    hashPassword(password),
    displayName || username,
    role === 'platform' ? 'platform' : 'org_admin',
    orgScope || null,
    'active',
    now(),
  );
  return id;
}

export function setConsolePassword(accountId, password) {
  run('UPDATE console_accounts SET pw_hash = ? WHERE id = ?', hashPassword(password), accountId);
}

/** 账号可管理的组织清单：平台账号看全部在册租户，组织管理员只看自己那一个。 */
export function orgsOfConsoleAccount(account) {
  if (!account) return [];
  if (account.role === 'platform') {
    return all(
      "SELECT name AS org_id, display_name FROM tenants WHERE status = 'active' ORDER BY display_name",
    );
  }
  return all(
    "SELECT name AS org_id, display_name FROM tenants WHERE name = ? AND status = 'active'",
    account.org_scope,
  );
}

// ---------------------------------------------------------------- 会话
const failures = new Map(); // key: ip|username -> { count, lockedUntil }

export function consoleThrottleKey(ip, username) {
  return `${ip || '-'}|${String(username || '').trim().toLowerCase()}`;
}

export function isConsoleLocked(key) {
  const f = failures.get(key);
  return !!f && f.lockedUntil > Date.now();
}

export function noteConsoleFailure(key) {
  const f = failures.get(key) || { count: 0, lockedUntil: 0 };
  f.count += 1;
  if (f.count >= 5) {
    f.lockedUntil = Date.now() + 5 * 60_000;
    f.count = 0;
  }
  failures.set(key, f);
}

export function clearConsoleFailures(key) {
  failures.delete(key);
}

export function createConsoleSession(accountId, orgId) {
  const sid = `cs_${randomBytes(24).toString('hex')}`;
  const expires = new Date(Date.now() + SESSION_TTL_MS).toISOString();
  run(
    'INSERT INTO console_sessions (sid, account_id, org_id, created_at, expires_at) VALUES (?,?,?,?,?)',
    sid,
    accountId,
    orgId || null,
    now(),
    expires,
  );
  // 顺手清过期会话，免得表一直长
  run('DELETE FROM console_sessions WHERE expires_at < ?', now());
  return sid;
}

export function consoleSessionOf(sid) {
  if (!sid) return null;
  const row = one(
    `SELECT s.sid, s.org_id, s.expires_at,
            a.id, a.username, a.display_name, a.role, a.org_scope, a.status
       FROM console_sessions s
       JOIN console_accounts a ON a.id = s.account_id
      WHERE s.sid = ?`,
    sid,
  );
  if (!row) return null;
  if (new Date(row.expires_at).getTime() < Date.now()) {
    run('DELETE FROM console_sessions WHERE sid = ?', sid);
    return null;
  }
  if (row.status !== 'active') return null;
  return {
    org_id: row.org_id || null,
    account: {
      id: row.id,
      username: row.username,
      display_name: row.display_name,
      role: row.role,
      org_scope: row.org_scope,
    },
  };
}

export function rememberConsoleOrg(sid, orgId) {
  run('UPDATE console_sessions SET org_id = ? WHERE sid = ?', orgId, sid);
}

export function destroyConsoleSession(sid) {
  if (sid) run('DELETE FROM console_sessions WHERE sid = ?', sid);
}

export function touchConsoleLogin(accountId) {
  run('UPDATE console_accounts SET last_login_at = ? WHERE id = ?', now(), accountId);
}

export function consoleSessionCookie(sid) {
  return `${CONSOLE_COOKIE}=${sid}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`;
}

export function consoleClearCookie() {
  return `${CONSOLE_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}
