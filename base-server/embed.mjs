/**
 * 接入方应用（App）与可嵌入 SDK · P0 实现
 *
 * ── 这个文件解决什么问题 ────────────────────────────────────────────────
 * 外部产品（视频工坊这类）已有自己的前后端，要接入我们的智能层。它要的是：
 *
 *   1. 一行代码把我们的能力嵌进它自己的页面（<weave-todo> 等）；
 *   2. 不自己造账号，身份来自 WEAVE；
 *   3. 调用走我们的接口，产生的消耗记在它账上。
 *
 * 所以这里只做三件事：**发凭证、换票据、按票据读数据**。
 *
 * ── 凭证模型（四段式，OAuth authorization-code 的同构做法）───────────────
 *
 *   ① 产品页跳  GET /sdk/v1/authorize?app_id=…&redirect_uri=…
 *   ② WEAVE 确认已登录 → 生成一次性 code（60 秒）→ 302 回 redirect_uri?weave_code=…
 *   ③ 产品**服务端** POST /sdk/v1/token {app_id, app_secret, code} → 拿到 token（5 分钟）
 *   ④ 产品前端  <weave-todo data-token="…">  → SDK 带 Authorization: Bearer 调接口
 *
 *   为什么第 ③ 步必须在服务端：app_secret 一旦进前端，等于任何人都能冒充这个
 *   应用，凭证就没有意义了。这一条不可省。
 *
 * ── 边界 ──────────────────────────────────────────────────────────────────
 *   · token 只读、只能碰 /sdk/v1/embed/*，不能调 /admin/v1、不能调 /base-sdk/v1；
 *   · 每个查询都带 org_id —— 复用 M0 的租户隔离，不新造一套；
 *   · secret 只存 scrypt 哈希，明文只在创建那一刻返回一次，之后永远拿不到（只能重置）；
 *   · 跨域放行名单按应用配置（apps.origin_allow），默认只允许同源。
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { hashPassword, verifyPassword } from './console.mjs';
import { db, now, one, all, run, uid } from './db.mjs';

const GRANT_TTL_MS = 60 * 1000;           // 一次性 code 60 秒
const TOKEN_TTL_MS = 5 * 60 * 1000;       // 前端 token 5 分钟
const MAX_TODOS = 50;

// ---------------------------------------------------------------- 建表
// 与 sql/m7-apps.sql 保持一致。这里再 ensure 一次，是为了让「已有数据卷的旧实例」
// 升级后不必手工跑迁移 —— entrypoint 只在库不存在时才初始化。
export function ensureEmbedSchema() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS apps (
      id            TEXT PRIMARY KEY,
      org_id        TEXT NOT NULL,
      product_id    TEXT NOT NULL UNIQUE REFERENCES resources(id),
      slug          TEXT NOT NULL,
      name          TEXT NOT NULL,
      kind          TEXT NOT NULL DEFAULT 'external'
                    CHECK (kind IN ('external', 'internal')),
      secret_hash   TEXT NOT NULL,
      origin_allow  TEXT NOT NULL DEFAULT '[]',
      entry_url     TEXT,
      embed         TEXT NOT NULL DEFAULT '{}',
      status        TEXT NOT NULL DEFAULT 'active'
                    CHECK (status IN ('active', 'suspended')),
      created_by    TEXT NOT NULL,
      created_at    TEXT NOT NULL,
      UNIQUE (org_id, slug)
    );
    CREATE INDEX IF NOT EXISTS idx_apps_org ON apps(org_id);
    CREATE INDEX IF NOT EXISTS idx_apps_status ON apps(status);
    CREATE TABLE IF NOT EXISTS embed_grants (
      code          TEXT PRIMARY KEY,
      app_id        TEXT NOT NULL REFERENCES apps(id),
      user_id       TEXT NOT NULL,
      org_id        TEXT NOT NULL,
      redirect_uri  TEXT,
      expires_at    TEXT NOT NULL,
      used_at       TEXT,
      created_at    TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_grant_expires ON embed_grants(expires_at);
    CREATE TABLE IF NOT EXISTS embed_tokens (
      token         TEXT PRIMARY KEY,
      app_id        TEXT NOT NULL REFERENCES apps(id),
      user_id       TEXT NOT NULL,
      org_id        TEXT NOT NULL,
      expires_at    TEXT NOT NULL,
      created_at    TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_embed_token_expires ON embed_tokens(expires_at);
  `);
}

// ---------------------------------------------------------------- 应用
/**
 * 建应用。**同时建一行 resources(type='product')** —— 这是账本的前提：
 * ledger.consumed_by / product_id 都外键指向 resources(id)，App 若独立成表，
 * 它产生的消耗就挂不上账、也归不了类。
 *
 * 返回的 secret 是明文，只此一次。库里只有 scrypt 哈希。
 */
export function createApp({ orgId, slug, name, summary, entryUrl, originAllow, kind, createdBy }) {
  const cleanSlug = String(slug || '').trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]{1,30}$/.test(cleanSlug)) {
    return { error: 'bad_slug', reason: 'slug 只允许小写字母、数字、连字符，2~31 位' };
  }
  if (one('SELECT id FROM apps WHERE org_id = ? AND slug = ?', orgId, cleanSlug)) {
    return { error: 'slug_taken', reason: `${cleanSlug} 已被占用` };
  }

  const appId = `app_${randomUUID().slice(0, 8)}`;
  const productId = uid('prod');
  const secret = `sk_${randomBytes(24).toString('hex')}`;
  const isInternal = kind === 'internal';

  run(
    `INSERT INTO resources
       (id, org_id, type, product_id, owner_id, name, summary, endpoint,
        visibility, price, origin, status, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    productId, orgId, 'product', null, createdBy, name,
    summary || `${name}（接入应用）`, entryUrl || null,
    'org', 0, isInternal ? 'internal' : 'partner', 'active', now(),
  );

  run(
    `INSERT INTO apps
       (id, org_id, product_id, slug, name, kind, secret_hash, origin_allow,
        entry_url, embed, status, created_by, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    appId, orgId, productId, cleanSlug, name, isInternal ? 'internal' : 'external',
    hashPassword(secret), JSON.stringify(Array.isArray(originAllow) ? originAllow : []),
    entryUrl || null, '{}', 'active', createdBy, now(),
  );

  return { app: appById(appId), secret };
}

const APP_COLS = `id, org_id, product_id, slug, name, kind, origin_allow, entry_url,
                  embed, status, created_by, created_at`;

export function appById(appId) {
  return one(`SELECT ${APP_COLS} FROM apps WHERE id = ?`, appId);
}

export function appBySlug(orgId, slug) {
  return one(`SELECT ${APP_COLS} FROM apps WHERE org_id = ? AND slug = ?`, orgId, slug);
}

export function listApps(orgId) {
  return all(
    `SELECT ${APP_COLS} FROM apps WHERE org_id = ? ORDER BY created_at DESC`, orgId,
  );
}

export function suspendApp(orgId, appId) {
  run("UPDATE apps SET status = 'suspended' WHERE org_id = ? AND id = ?", orgId, appId);
  return true;
}

/** 重置密钥：旧 secret 立即失效（只能换新 secret 再跑一次握手）。 */
export function rotateSecret(orgId, appId) {
  const app = one('SELECT id FROM apps WHERE org_id = ? AND id = ?', orgId, appId);
  if (!app) return null;
  const secret = `sk_${randomBytes(24).toString('hex')}`;
  run('UPDATE apps SET secret_hash = ? WHERE id = ?', hashPassword(secret), appId);
  return secret;
}

// ---------------------------------------------------------------- 授权码
/**
 * 用户在 WEAVE 已登录的前提下，为某个应用签一张一次性 code。
 * redirect_uri 必须与应用的 origin_allow 对得上：见 originAllowed()。
 */
export function issueGrant({ appId, user, redirectUri }) {
  const app = appById(appId);
  if (!app) return { error: 'app_not_found' };
  if (app.status !== 'active') return { error: 'app_suspended', reason: '应用已停用' };
  // 只能替自己所属组织签 —— 组织边界在签票据这一层就卡住，不指望下游再判
  if (user.org_id !== app.org_id) return { error: 'org_mismatch', reason: '你不在该应用所属组织' };
  if (!originAllowed(app, redirectUri)) {
    return { error: 'origin_denied', reason: `redirect_uri 不在白名单：${redirectUri || '(空)'}` };
  }

  const code = `wc_${randomBytes(20).toString('hex')}`;
  const expires = new Date(Date.now() + GRANT_TTL_MS).toISOString();
  run(
    `INSERT INTO embed_grants (code, app_id, user_id, org_id, redirect_uri, expires_at, used_at, created_at)
     VALUES (?,?,?,?,?,?,NULL,?)`,
    code, appId, user.user_id, user.org_id, redirectUri || null, expires, now(),
  );
  run('DELETE FROM embed_grants WHERE expires_at < ?', now());
  return { code, expires_at: expires, app };
}

/**
 * 用 code 换 token。必须带 app_secret —— 这是整条链上唯一一次「服务端到服务端」。
 * code 一次性：用过即置 used_at，重放直接拒。
 */
export function redeemGrant({ appId, code, secret }) {
  const app = appById(appId);
  if (!app) return { error: 'app_not_found' };
  if (app.status !== 'active') return { error: 'app_suspended' };
  // secret_hash 故意不在 APP_COLS 里（app 对象会直接回给管理接口），需要时单独取。
  const hash = one('SELECT secret_hash FROM apps WHERE id = ?', app.id)?.secret_hash;
  if (!verifyPassword(String(secret || ''), hash)) {
    return { error: 'bad_secret', reason: 'app_secret 不正确' };
  }

  const g = one('SELECT * FROM embed_grants WHERE code = ? AND app_id = ?', String(code || ''), appId);
  if (!g) return { error: 'bad_code', reason: '授权码不存在' };
  if (g.used_at) return { error: 'code_used', reason: '授权码已被使用，请重新走 authorize' };
  if (new Date(g.expires_at).getTime() < Date.now()) {
    run('DELETE FROM embed_grants WHERE code = ?', g.code);
    return { error: 'code_expired', reason: '授权码已过期（60 秒）' };
  }

  run('UPDATE embed_grants SET used_at = ? WHERE code = ?', now(), g.code);  const token = `wt_${randomBytes(32).toString('hex')}`;
  const expires = new Date(Date.now() + TOKEN_TTL_MS).toISOString();
  run(
    `INSERT INTO embed_tokens (token, app_id, user_id, org_id, expires_at, created_at)
     VALUES (?,?,?,?,?,?)`,
    token, appId, g.user_id, g.org_id, expires, now(),
  );
  run('DELETE FROM embed_tokens WHERE expires_at < ?', now());
  return { token, expires_at: expires, user_id: g.user_id, org_id: g.org_id };
}

/**
 * DEV 便捷通道：同源 + 已有登录态时直接签 token，跳过 code 交换。
 *
 * 为什么可以存在：同源请求本来就带着 base_sid 会话 cookie，服务端已经知道你是谁，
 * 再走一遍 code 只是把同一个事实写两遍。仅用于本地演示页与自家的第一方页面。
 * **跨域接入方必须走 authorize + token 两步**，否则 secret 就白设了。
 */
export function issueTokenDirect({ appId, user }) {
  const app = appById(appId);
  if (!app) return { error: 'app_not_found' };
  if (app.status !== 'active') return { error: 'app_suspended' };
  if (user.org_id !== app.org_id) return { error: 'org_mismatch' };
  const token = `wt_${randomBytes(32).toString('hex')}`;
  const expires = new Date(Date.now() + TOKEN_TTL_MS).toISOString();
  run(
    `INSERT INTO embed_tokens (token, app_id, user_id, org_id, expires_at, created_at)
     VALUES (?,?,?,?,?,?)`,
    token, appId, user.user_id, user.org_id, expires, now(),
  );
  run('DELETE FROM embed_tokens WHERE expires_at < ?', now());
  return { token, expires_at: expires };
}

// ---------------------------------------------------------------- 校验
export function verifyToken(token) {
  const raw = String(token || '').replace(/^Bearer\s+/i, '').trim();
  if (!raw) return null;
  const row = one(
    `SELECT t.token, t.app_id, t.user_id, t.org_id, t.expires_at,
            a.slug, a.name, a.status, a.origin_allow
       FROM embed_tokens t JOIN apps a ON a.id = t.app_id
      WHERE t.token = ?`,
    raw,
  );
  if (!row) return null;
  if (new Date(row.expires_at).getTime() < Date.now()) {
    run('DELETE FROM embed_tokens WHERE token = ?', raw);
    return null;
  }
  if (row.status !== 'active') return null;
  return row;
}

function parseList(json) {
  try {
    const v = JSON.parse(json || '[]');
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

/** 白名单比对：拿 origin 比，不拿完整 URL 比 —— 路径千变万化，域名是稳定的。 */
export function originAllowed(app, url) {
  // 不跳转就不存在开放重定向风险，不需要白名单。这一条是为了让
  // 「不带 redirect_uri 的调试调用」能走通，否则本地对握手要先去配白名单。
  if (!url) return true;
  let origin;
  try {
    origin = new URL(url).origin;
  } catch {
    return false;
  }
  const list = parseList(app.origin_allow);
  if (list.includes('*')) return true;
  return list.includes(origin);
}

/** CORS 头：只有白名单里的域才回 Access-Control-Allow-Origin，不对的就当没听见。 */
export function corsHeaders(req, app) {
  const origin = req.headers.origin;
  if (!origin) return {};
  const list = parseList(app?.origin_allow);
  const allowed = list.includes('*') || list.includes(origin);
  if (!allowed) return {};
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Headers': 'authorization, content-type',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Max-Age': '600',
    Vary: 'Origin',
  };
}

/**
 * 预检专用：OPTIONS 请求没有 body，拿不到 app_id，只能按 Origin 反查全网应用。
 * 应用数量是个位数，全表扫一遍比让第三方卡在预检上划算。
 */
export function corsForOrigin(origin) {
  if (!origin) return {};
  let hit = false;
  for (const row of all("SELECT origin_allow FROM apps WHERE status = 'active'")) {
    const list = parseList(row.origin_allow);
    if (list.includes('*') || list.includes(origin)) { hit = true; break; }
  }
  if (!hit) return {};
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Headers': 'authorization, content-type',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Max-Age': '600',
    Vary: 'Origin',
  };
}

// ---------------------------------------------------------------- 数据
/**
 * 待办：口径与 /base-sdk/v1/tasks/mine 完全一致 —— 按 avatar_id 汇聚，
 * 不管派给人还是派给产品，人的全部活都在一处。
 *
 * 这里不新写一套 SQL 逻辑，是为了让「嵌进来的待办」和「工作台里的待办」
 * 永远是同一份数据。两边不一致的 SDK 没人敢用。
 */
export function todosFor(orgId, userId, limit) {
  const n = Math.min(Math.max(Number(limit) || 10, 1), MAX_TODOS);
  // 注意列名：accounts 里叫 avatar_resource_id，会话对象上才叫 avatar_id。
  const avatar = one('SELECT avatar_resource_id FROM accounts WHERE user_id = ?', userId)
    ?.avatar_resource_id || null;
  return all(
    `SELECT id, title, type, requester, assignee, avatar_id, status, updated_at
       FROM tasks
      WHERE org_id = ? AND (assignee = ? OR (avatar_id IS NOT NULL AND avatar_id = ?))
      ORDER BY updated_at DESC
      LIMIT ?`,
    orgId, userId, avatar, n,
  );
}

export function statsFor(orgId, userId) {
  // 口径必须和 todosFor 一字不差：只看 assignee 会漏掉"派给我的分身"的活，
  // 结果就是待办列了 5 条、概览全是 0 —— 这种自相矛盾比数字错更伤信任。
  const avatar = one('SELECT avatar_resource_id FROM accounts WHERE user_id = ?', userId)
    ?.avatar_resource_id || null;
  const row = one(
    `SELECT
       COUNT(*) AS total,
       SUM(CASE WHEN status = 'open'   THEN 1 ELSE 0 END) AS open,
       SUM(CASE WHEN status = 'doing'  THEN 1 ELSE 0 END) AS doing,
       SUM(CASE WHEN status = 'waiting_human' THEN 1 ELSE 0 END) AS waiting,
       SUM(CASE WHEN status = 'done'   THEN 1 ELSE 0 END) AS done
     FROM tasks
      WHERE org_id = ? AND (assignee = ? OR (avatar_id IS NOT NULL AND avatar_id = ?))`,
    orgId, userId, avatar,
  );
  return {
    total: Number(row?.total || 0),
    open: Number(row?.open || 0),
    doing: Number(row?.doing || 0),
    waiting: Number(row?.waiting || 0),
    done: Number(row?.done || 0),
  };
}

/** 应用自己的健康状态：给接入方自查用（握手通了没、票据还有多久）。 */
export function appHealth(app) {
  const tokenRow = one(
    "SELECT COUNT(*) AS n FROM embed_tokens WHERE app_id = ? AND expires_at > ?",
    app.id, now(),
  );
  const todoRow = one(
    "SELECT COUNT(*) AS n FROM tasks WHERE org_id = ?", app.org_id,
  );
  return {
    app: app.slug,
    status: app.status,
    live_tokens: Number(tokenRow?.n || 0),
    org_tasks: Number(todoRow?.n || 0),
  };
}
