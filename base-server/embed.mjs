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
// 与 sql/m7-apps.sql + m13-app-market.sql 保持一致。这里再 ensure 一次，是为了让
// 「已有数据卷的旧实例」升级后不必手工跑迁移 —— entrypoint 只在库不存在时才初始化。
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
      created_at    TEXT NOT NULL,
      engine_user_id TEXT,
      engine_username TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_grant_expires ON embed_grants(expires_at);
    CREATE TABLE IF NOT EXISTS embed_tokens (
      token         TEXT PRIMARY KEY,
      app_id        TEXT NOT NULL REFERENCES apps(id),
      user_id       TEXT NOT NULL,
      org_id        TEXT NOT NULL,
      expires_at    TEXT NOT NULL,
      created_at    TEXT NOT NULL,
      engine_user_id TEXT,
      engine_username TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_embed_token_expires ON embed_tokens(expires_at);
  `);

  // docs/238 M2：票据里带上**引擎身份**（调用身份），user_id 仍是平台身份（记账/todos/agent 解析都用它）。
  // 旧实例的这两张表由 m7 建，CREATE TABLE IF NOT EXISTS 不会补列，显式补一次。
  for (const t of ['embed_grants', 'embed_tokens']) {
    const c = all(`PRAGMA table_info(${t})`).map((x) => x.name);
    if (!c.includes('engine_user_id')) db.exec(`ALTER TABLE ${t} ADD COLUMN engine_user_id TEXT`);
    if (!c.includes('engine_username')) db.exec(`ALTER TABLE ${t} ADD COLUMN engine_username TEXT`);
  }

  // m13（docs/93 §二 铁律②）：归属挂在账号上。旧实例的 apps 由 m7 建，没有这一列；
  // CREATE TABLE IF NOT EXISTS 不会补列，所以这里显式补一次。
  // 说明：ORG 遗留列 org_id 保留（"创建时所属组织"），不参与任何判定——见 sql/m13 文件头。
  const cols = all('PRAGMA table_info(apps)').map((c) => c.name);
  if (!cols.includes('owner_user_id')) {
    db.exec('ALTER TABLE apps ADD COLUMN owner_user_id TEXT');
    db.exec('UPDATE apps SET owner_user_id = created_by WHERE owner_user_id IS NULL');
    db.exec('CREATE INDEX IF NOT EXISTS idx_apps_owner ON apps(owner_user_id)');
  }

  // m13（docs/93 §二 铁律③）：组织启用关系。与 app_members（组织内分人）严格分开。
  db.exec(`
    CREATE TABLE IF NOT EXISTS org_app_enables (
      org_id        TEXT NOT NULL,
      app_id        TEXT NOT NULL REFERENCES apps(id),
      status        TEXT NOT NULL DEFAULT 'pending'
                    CHECK (status IN ('pending', 'active', 'revoked')),
      requested_by  TEXT,
      requested_at  TEXT,
      enabled_by    TEXT,
      enabled_at    TEXT,
      revoked_by    TEXT,
      revoked_at    TEXT,
      note          TEXT,
      PRIMARY KEY (org_id, app_id)
    );
    CREATE INDEX IF NOT EXISTS idx_enables_org ON org_app_enables(org_id, status);
    CREATE INDEX IF NOT EXISTS idx_enables_app ON org_app_enables(app_id, status);
  `);

  // 平移：迁移前 apps.org_id 事实上就是"这家组织在用"，一律视为已开启。
  db.exec(`
    INSERT OR IGNORE INTO org_app_enables
      (org_id, app_id, status, requested_by, requested_at, enabled_by, enabled_at, note)
    SELECT org_id, id, 'active', created_by, created_at, created_by, created_at,
           'm13 平移自 apps.org_id'
      FROM apps
     WHERE org_id IS NOT NULL AND org_id <> ''
  `);
}

// ---------------------------------------------------------------- 应用
/**
 * 建应用。**同时建一行 resources(type='product')** —— 这是账本的前提：
 * ledger.consumed_by / product_id 都外键指向 resources(id)，App 若独立成表，
 * 它产生的消耗就挂不上账、也归不了类。
 *
 * 归属（docs/93 §二 铁律②）：`ownerUserId` = 维护人账号，可转交；平台保留所有权。
 * `orgId` 只是写进遗留列 org_id 记"创建时所属组织"，**不参与任何判定**。
 *
 * 返回的 secret 是明文，只此一次。库里只有 scrypt 哈希。
 */
export function createApp({ ownerUserId, orgId, slug, name, summary, entryUrl, originAllow, kind, createdBy, autoEnableOrgId }) {
  const cleanSlug = String(slug || '').trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]{1,30}$/.test(cleanSlug)) {
    return { error: 'bad_slug', reason: 'slug 只允许小写字母、数字、连字符，2~31 位' };
  }
  // 铁律①：一个应用只有一条记录。查重必须全局，不能带组织条件——
  // 一套代码只部署一次、只有一份 app_secret，同 slug 出现两条一定是错的。
  if (one('SELECT id FROM apps WHERE slug = ?', cleanSlug)) {
    return { error: 'slug_taken', reason: `${cleanSlug} 已被占用（应用全局唯一）` };
  }

  const owner = ownerUserId || createdBy || null;
  // 白名单归一化必须和 PATCH 走同一套：注册时填 `https://x.com/`（带尾斜杠）如果原样入库，
  // 比对用的是 `new URL(x).origin`（没有斜杠），结果永远不相等 —— 白名单看着填了，
  // 实际一条都匹配不上，报错却只说 "redirect_uri 不在白名单"，极难排查。
  const norm = normalizeOrigins(Array.isArray(originAllow) ? originAllow : []);
  if (norm.error) return norm;
  const appId = `app_${randomUUID().slice(0, 8)}`;
  const productId = uid('prod');
  const secret = `sk_${randomBytes(24).toString('hex')}`;
  const isInternal = kind === 'internal';

  run(
    `INSERT INTO resources
       (id, org_id, type, product_id, owner_id, name, summary, endpoint,
        visibility, price, origin, status, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    productId, orgId, 'product', null, owner, name,
    summary || `${name}（接入应用）`, entryUrl || null,
    'org', 0, isInternal ? 'internal' : 'partner', 'active', now(),
  );

  run(
    `INSERT INTO apps
       (id, org_id, owner_user_id, product_id, slug, name, kind, secret_hash, origin_allow,
        entry_url, embed, status, created_by, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    appId, orgId, owner, productId, cleanSlug, name, isInternal ? 'internal' : 'external',
    hashPassword(secret), JSON.stringify(norm.list),
    entryUrl || null, '{}', 'active', createdBy, now(),
  );

  // 注册不自动开启（铁律③：启用是平台的商务决定）。只有"自研直通"场景
  // （kind=internal，或演示页自动建的那个）才顺带开给自己，否则演示页握手会被拦。
  if (autoEnableOrgId) {
    setEnable({ orgId: autoEnableOrgId, appId, status: 'active', by: createdBy, note: '自研直通' });
  }

  return { app: appById(appId), secret };
}

const APP_COLS = `id, org_id, owner_user_id, product_id, slug, name, kind, origin_allow,
                  entry_url, embed, status, created_by, created_at`;

/**
 * 出参整形：`origin_allow` 在库里是 JSON 文本，接口上应该是数组。
 * 不整形的话，前端拿到 `"[]"` 这种字符串，`list.join()` 会得到 `[`、`]` 两个字符。
 * 内部调用（issueGrant / originAllowed）也走这里，所以 parseList 必须能收数组。
 */
function shapeApp(row) {
  if (!row) return row;
  return { ...row, origin_allow: parseList(row.origin_allow) };
}

export function appById(appId) {
  return shapeApp(one(`SELECT ${APP_COLS} FROM apps WHERE id = ?`, appId));
}

/** 按 slug 全局取（不再带组织）——应用是市场里的唯一商品，不是某家组织的私有物。 */
export function appBySlug(slug) {
  return shapeApp(one(`SELECT ${APP_COLS} FROM apps WHERE slug = ?`, slug));
}

/** 市场目录：所有应用。传 ownerUserId 则只看"我维护的"。 */
export function listApps({ ownerUserId } = {}) {
  // 带上"已开启几家组织"：平台一眼要能看出谁在用，不必逐个展开。
  const cols = `${APP_COLS.replace(/\s+/g, ' ')},
    (SELECT COUNT(*) FROM org_app_enables e
      WHERE e.app_id = apps.id AND e.status = 'active') AS enabled_orgs`;
  if (ownerUserId) {
    return all(
      `SELECT ${cols} FROM apps WHERE owner_user_id = ? ORDER BY created_at DESC`,
      ownerUserId,
    ).map(shapeApp);
  }
  return all(
    `SELECT ${cols} FROM apps ORDER BY created_at DESC`,
  ).map(shapeApp);
}

export function suspendApp(appId) {
  run("UPDATE apps SET status = 'suspended' WHERE id = ?", appId);
  return true;
}

/** 重置密钥：旧 secret 立即失效（只能换新 secret 再跑一次握手）。 */
export function rotateSecret(appId) {
  const app = one('SELECT id FROM apps WHERE id = ?', appId);
  if (!app) return null;
  const secret = `sk_${randomBytes(24).toString('hex')}`;
  run('UPDATE apps SET secret_hash = ? WHERE id = ?', hashPassword(secret), appId);
  return secret;
}

/** 转交维护人：账号离职/团队变更时用，应用与密钥都不动（docs/93 §二）。 */
export function transferOwner(appId, ownerUserId) {
  run('UPDATE apps SET owner_user_id = ? WHERE id = ?', ownerUserId || null, appId);
  return appById(appId);
}

/**
 * 上架后改资料（docs/93 §四①′，2026-11-19 16:10）。
 *
 * 只改显式传入的字段——用 `PATCH` 语义而不是"整条替换"，前端漏传的字段保持原样。
 * `origin_allow` 是必须反复改的字段（填错、加测试域、换 CDN、客户换域名），
 * 原来只有 INSERT 没有 UPDATE，等于注册那一下填错就永远错。
 *
 * **刻意不支持**：slug（外部系统已按它调接口）、id / product_id（账本外键）、
 * kind（决定 resources.origin 与计费归类）、summary（在 resources 表，跨表写易失真）。
 * 密钥走 rotateSecret——"旧密钥立即失效"与"其余字段不动"是两种语义，不混。
 */
export function updateApp(appId, patch = {}) {
  if (!one('SELECT id FROM apps WHERE id = ?', appId)) {
    return { error: 'not_found', reason: '应用不存在' };
  }

  const sets = [];
  const args = [];

  if (patch.name !== undefined) {
    const name = String(patch.name || '').trim();
    if (!name) return { error: 'bad_name', reason: '名称不能为空' };
    sets.push('name = ?'); args.push(name);
  }

  if (patch.entry_url !== undefined) {
    const raw = String(patch.entry_url || '').trim();
    if (!raw) {
      sets.push('entry_url = ?'); args.push(null);   // 允许清空
    } else {
      let u;
      try { u = new URL(raw); } catch { return { error: 'bad_entry_url', reason: `${raw} 不是合法地址` }; }
      if (!/^https?:$/.test(u.protocol)) return { error: 'bad_entry_url', reason: '只允许 http/https' };
      sets.push('entry_url = ?'); args.push(raw);
    }
  }

  if (patch.origin_allow !== undefined) {
    const norm = normalizeOrigins(patch.origin_allow);
    if (norm.error) return norm;
    sets.push('origin_allow = ?'); args.push(JSON.stringify(norm.list));
  }

  if (!sets.length) return { error: 'nothing_to_update', reason: '没有可改的字段' };

  run(`UPDATE apps SET ${sets.join(', ')} WHERE id = ?`, ...args, appId);
  return { app: appById(appId) };
}

/**
 * 来源白名单归一化：只收到 origin（协议+域名+端口），不收路径。
 * 因为比对时拿的就是 `new URL(x).origin` —— 存了路径也永远匹配不上，属于假配置。
 */
function normalizeOrigins(list) {
  if (!Array.isArray(list)) return { error: 'bad_origin_list', reason: 'origin_allow 必须是数组' };
  const out = [];
  for (const raw of list) {
    const v = String(raw || '').trim();
    if (!v) continue;
    if (v === '*') { out.push('*'); continue; }
    let u;
    try { u = new URL(v); } catch {
      return { error: 'bad_origin', reason: `「${v}」不是合法地址，要写成 https://xxx.com` };
    }
    if (!/^https?:$/.test(u.protocol)) {
      return { error: 'bad_origin', reason: `「${v}」协议不支持，只允许 http/https` };
    }
    if (u.pathname !== '/' || u.search || u.hash) {
      return { error: 'bad_origin', reason: `「${v}」只能填到域名，不要带路径或参数` };
    }
    out.push(u.origin);
  }
  if (out.includes('*') && out.length > 1) {
    return { error: 'bad_origin', reason: '填了 * 就不必再列具体域名' };
  }
  return { list: [...new Set(out)] };
}

// ---------------------------------------------------------------- 启用关系
/**
 * 组织启用关系（docs/93 §四②）：**平台决定、组织申请**。
 *
 * 这张表只回答一件事：这家组织能不能用这个应用。
 * "组织内谁能用"是另一件事，走 app_members。把两者混在一起，就会出现
 * "没人被授权 = 应用没开启"这种查不清的状态。
 */
export function enableStatus(orgId, appId) {
  return one('SELECT * FROM org_app_enables WHERE org_id = ? AND app_id = ?', orgId, appId) || null;
}

export function isAppEnabled(orgId, appId) {
  return enableStatus(orgId, appId)?.status === 'active';
}

/** 组织发起申请 → pending。已开启的不动（避免把 active 打回 pending）。 */
export function requestEnable({ orgId, appId, by, note }) {
  if (!one('SELECT id FROM apps WHERE id = ?', appId)) return { error: 'app_not_found' };
  const cur = enableStatus(orgId, appId);
  if (cur?.status === 'active') return { error: 'already_enabled', reason: '该组织已开启此应用' };
  run(
    `INSERT INTO org_app_enables (org_id, app_id, status, requested_by, requested_at, note)
     VALUES (?,?,'pending',?,?,?)
     ON CONFLICT(org_id, app_id) DO UPDATE SET
       status       = 'pending',
       requested_by = excluded.requested_by,
       requested_at = excluded.requested_at,
       note         = excluded.note`,
    orgId, appId, by || null, now(), note || null,
  );
  return { enable: enableStatus(orgId, appId) };
}

/** 平台开启 / 收回。status = 'active' | 'revoked'。 */
export function setEnable({ orgId, appId, status, by, note }) {
  if (!['active', 'revoked'].includes(status)) return { error: 'bad_status' };
  if (!one('SELECT id FROM apps WHERE id = ?', appId)) return { error: 'app_not_found' };
  const t = now();
  run(
    `INSERT INTO org_app_enables
       (org_id, app_id, status, enabled_by, enabled_at, revoked_by, revoked_at, note)
     VALUES (?,?,?,?,?,?,?,?)
     ON CONFLICT(org_id, app_id) DO UPDATE SET
       status     = excluded.status,
       enabled_by = CASE WHEN excluded.status = 'active'  THEN excluded.enabled_by ELSE org_app_enables.enabled_by END,
       enabled_at = CASE WHEN excluded.status = 'active'  THEN excluded.enabled_at ELSE org_app_enables.enabled_at END,
       revoked_by = CASE WHEN excluded.status = 'revoked' THEN excluded.revoked_by ELSE org_app_enables.revoked_by END,
       revoked_at = CASE WHEN excluded.status = 'revoked' THEN excluded.revoked_at ELSE org_app_enables.revoked_at END,
       note       = COALESCE(excluded.note, org_app_enables.note)`,
    orgId, appId, status,
    status === 'active' ? (by || null) : null,
    status === 'active' ? t : null,
    status === 'revoked' ? (by || null) : null,
    status === 'revoked' ? t : null,
    note || null,
  );
  return { enable: enableStatus(orgId, appId) };
}

/** 二选一：传 appId 看"这个应用开了哪些组织"，传 orgId 看"这家组织开了哪些应用"。 */
export function listEnables({ appId, orgId, status } = {}) {
  const where = [];
  const args = [];
  if (appId) { where.push('e.app_id = ?'); args.push(appId); }
  if (orgId) { where.push('e.org_id = ?'); args.push(orgId); }
  if (status) { where.push('e.status = ?'); args.push(status); }
  return all(
    `SELECT e.*, a.slug, a.name
       FROM org_app_enables e JOIN apps a ON a.id = e.app_id
      ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
      ORDER BY e.requested_at DESC`,
    ...args,
  );
}

/**
 * 组织视角的市场目录：市面上所有 active 应用 + 本组织的启用状态。
 * enable_status：none（没申请）/ pending（等审批）/ active（已开启）/ revoked（被收回）。
 */
export function marketFor(orgId) {
  return all(
    `SELECT a.id, a.slug, a.name, a.kind, a.entry_url, a.owner_user_id, a.created_at,
            COALESCE(e.status, 'none') AS enable_status,
            e.requested_at, e.enabled_at
       FROM apps a
       LEFT JOIN org_app_enables e
              ON e.app_id = a.id AND e.org_id = ?
      WHERE a.status = 'active'
      ORDER BY (e.status = 'active') DESC, a.created_at DESC`,
    orgId,
  );
}

// ---------------------------------------------------------------- 授权码
/**
 * 用户在 WEAVE 已登录的前提下，为某个应用签一张一次性 code。
 * redirect_uri 必须与应用的 origin_allow 对得上：见 originAllowed()。
 */
export function issueGrant({ appId, user, redirectUri, platformOrigin, engine }) {
  const app = appById(appId);
  if (!app) return { error: 'app_not_found' };
  if (app.status !== 'active') return { error: 'app_suspended', reason: '应用已停用' };
  // 判据从"应用属于哪家组织"改为"该组织是否开启了该应用"（docs/93 §四②）。
  // 应用不再有"所属组织"这回事：它属于市场，哪家组织能用由 org_app_enables 决定。
  if (!isAppEnabled(user.org_id, appId)) {
    return {
      error: 'app_not_enabled',
      reason: '你所在的组织尚未开启该应用，请先在应用市场提交启用申请',
    };
  }
  if (!originAllowed(app, redirectUri, platformOrigin)) {
    return { error: 'origin_denied', reason: `redirect_uri 不在白名单：${redirectUri || '(空)'}` };
  }

  const code = `wc_${randomBytes(20).toString('hex')}`;
  const expires = new Date(Date.now() + GRANT_TTL_MS).toISOString();
  run(
    `INSERT INTO embed_grants
       (code, app_id, user_id, org_id, redirect_uri, expires_at, used_at, created_at,
        engine_user_id, engine_username)
     VALUES (?,?,?,?,?,?,NULL,?,?,?)`,
    code, appId, user.user_id, user.org_id, redirectUri || null, expires, now(),
    engine?.id || null, engine?.username || null,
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
    `INSERT INTO embed_tokens
       (token, app_id, user_id, org_id, expires_at, created_at, engine_user_id, engine_username)
     VALUES (?,?,?,?,?,?,?,?)`,
    token, appId, g.user_id, g.org_id, expires, now(),
    g.engine_user_id || null, g.engine_username || null,
  );
  run('DELETE FROM embed_tokens WHERE expires_at < ?', now());
  return {
    token, expires_at: expires, user_id: g.user_id, org_id: g.org_id,
    engine_user_id: g.engine_user_id || null, engine_username: g.engine_username || null,
  };
}

/**
 * DEV 便捷通道：同源 + 已有登录态时直接签 token，跳过 code 交换。
 *
 * 为什么可以存在：同源请求本来就带着 base_sid 会话 cookie，服务端已经知道你是谁，
 * 再走一遍 code 只是把同一个事实写两遍。仅用于本地演示页与自家的第一方页面。
 * **跨域接入方必须走 authorize + token 两步**，否则 secret 就白设了。
 */
export function issueTokenDirect({ appId, user, engine }) {
  const app = appById(appId);
  if (!app) return { error: 'app_not_found' };
  if (app.status !== 'active') return { error: 'app_suspended' };
  if (!isAppEnabled(user.org_id, appId)) return { error: 'app_not_enabled' };
  const token = `wt_${randomBytes(32).toString('hex')}`;
  const expires = new Date(Date.now() + TOKEN_TTL_MS).toISOString();
  run(
    `INSERT INTO embed_tokens
       (token, app_id, user_id, org_id, expires_at, created_at, engine_user_id, engine_username)
     VALUES (?,?,?,?,?,?,?,?)`,
    token, appId, user.user_id, user.org_id, expires, now(),
    engine?.id || null, engine?.username || null,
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
            t.engine_user_id, t.engine_username,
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
  // docs/214 §1-2：票据只在「签发它的组织当前仍启用该应用」时有效。
  // 少了这一句，收回应用到 token 过期之间（TOKEN_TTL_MS）旧票据照样能进。
  const stillEnabled = one(
    "SELECT 1 FROM org_app_enables WHERE org_id = ? AND app_id = ? AND status = 'active'",
    row.org_id, row.app_id,
  );
  if (!stillEnabled) {
    run('DELETE FROM embed_tokens WHERE token = ?', raw);
    return null;
  }
  return row;
}

// 收文本也收数组：库里是 JSON 文本，整形后的出参是数组，两处都走这一个函数。
function parseList(json) {
  if (Array.isArray(json)) return json;
  try {
    const v = JSON.parse(json || '[]');
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

/** 白名单比对：拿 origin 比，不拿完整 URL 比 —— 路径千变万化，域名是稳定的。 */
export function originAllowed(app, url, platformOrigin) {
  // 不跳转就不存在开放重定向风险，不需要白名单。这一条是为了让
  // 「不带 redirect_uri 的调试调用」能走通，否则本地对握手要先去配白名单。
  if (!url) return true;
  let u;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  // 219 §9.10：同源反代应用的回调地址是平台自己的 /app/<slug>/ 前缀，
  // 不是外部域名，不该登记进 origin_allow（那只按 origin 判，放行等于放行平台任意路径）。
  // 仅在调用方显式传入 platformOrigin 时生效，且路径必须精确落在同一 slug 下。
  if (platformOrigin) {
    let po;
    try { po = new URL(platformOrigin).origin; } catch { po = null; }
    // 222：子路径部署（如 /base-test/）时回调是 /base-test/app/<slug>/...，
    // 用 indexOf 定位 '/app/<slug>/'，前面的外层段任意；根路径时为 0，行为不变。
    const marker = `/app/${app.slug}/`;
    const at = u.pathname.indexOf(marker);
    if (po && u.origin === po && at >= 0) return true;
  }
  const list = parseList(app.origin_allow);
  if (list.includes('*')) return true;
  // 白名单按 origin 比对，不是完整 URL。这里必须拿解析后的 u.origin；
  // 曾误写成未定义的 origin，导致所有带 redirect_uri 的授权 500（2026-12-02 实测）。
  return list.includes(u.origin);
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
  // 注意：不能再用 app.org_id 去数任务——应用不属于任何组织（docs/93 §二 铁律②）。
  // 这里给"开了几家组织"，才是市场视角下有意义的数。
  const orgRow = one(
    "SELECT COUNT(*) AS n FROM org_app_enables WHERE app_id = ? AND status = 'active'",
    app.id,
  );
  return {
    app: app.slug,
    status: app.status,
    live_tokens: Number(tokenRow?.n || 0),
    enabled_orgs: Number(orgRow?.n || 0),
  };
}
