/**
 * 主体映射（A1）：底座用户 ↔ Odoo 用户（docs/weave/66 号 §五 / §13）
 *
 * ── 这一层只解决一个问题 ──────────────────────────────────────────────────
 * 「底座里的这个人是谁」对上「Odoo 里的哪个 id」。没有它，scope=self 拼不出
 * `[["user_id","=",<odoo_uid>]]`，权限只能停在"组织"一档 —— 所以它排在
 * perm.mjs（策略/引擎）之前，是权限的**前置数据**，不是附属功能。
 *
 * ── 三条不写成开关就一定会犯的错 ─────────────────────────────────────────
 * 1. 匹配不到**不落行**。写一条"待定"行会让"看起来绑了其实没绑"，将来 scope=self
 *    拼出空集还找不到原因。失败要显式（和 NO_ROLE 一个思路）。
 * 2. 按用户名兜底**默认关**。测试库账号名恰好是 admin / hc.sales，按用户名自动绑
 *    会把普通成员一键绑到 Odoo 管理员头上 —— 那不是匹配成功，是把权限搞坏的最短路径。
 * 3. 同一组织内 odoo_uid **唯一**。两个人绑同一个 Odoo 用户，self 档会把两人的行
 *    混成一批，而且不报错 —— 这比绑错人更糟，因为它无法归因。
 *
 * 审计落 data/audit/<日期>/perm.jsonl（走 W2 统一总线，不另开一条流）。
 */
import { now, one, all, db } from './db.mjs';
import * as odoo from './connectors/odoo/index.mjs';
import * as audit from './audit.mjs';
import * as orgs from './orgs.mjs';
import { fail, statusOf, traceId as newTraceId } from './errors.mjs';

const PERM = '/base-sdk/v1/app/perm';
/** 候选列表一次最多拉多少：只是给人挑的，不是数据同步 */
const CANDIDATE_LIMIT = 200;

// ---------------------------------------------------------------- 建表 / 升级
function columnsOf(table) {
  return all(`PRAGMA table_info(${table})`).map((c) => c.name);
}

/**
 * 启动期自愈（与 orgs.mjs 的 ensureColumn 同款）：
 *   · accounts.email —— 邮箱匹配的第一数据源；accounts 是底座最老的表，
 *     加列走启动自愈比走一次性 ALTER 稳（101 老数据卷不会重跑迁移）。
 *   · odoo_user_map —— sql/m10a 是同一份 DDL；这里补一次是为了让
 *     "只更新镜像、没跑迁移"的部署也不会在第一个请求上炸。
 */
export function ensureIdentitySchema() {
  if (columnsOf('accounts').length && !columnsOf('accounts').includes('email')) {
    db.exec('ALTER TABLE accounts ADD COLUMN email TEXT');
  }
  // docs/238 M1：调用身份落在**引擎账号**上。这两列是引擎侧 users.id / username，
  // 不是平台身份；accounts 记它，是为了"授权时知道该桥到哪个引擎账号"，而不是再造一个。
  const acctCols = columnsOf('accounts');
  if (acctCols.length && !acctCols.includes('engine_user_id')) {
    db.exec('ALTER TABLE accounts ADD COLUMN engine_user_id TEXT');
  }
  if (acctCols.length && !acctCols.includes('engine_username')) {
    db.exec('ALTER TABLE accounts ADD COLUMN engine_username TEXT');
  }
  // 一个引擎账号只能出现在一行（docs/238 §4.3 方案 i：一个引擎身份只归属一个组织）。
  // 建索引失败不拖垮启动，但要吼一声：多半是存量已有重复绑定，得人工决定留哪行。
  try {
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS ux_accounts_engine_user
               ON accounts(engine_user_id) WHERE engine_user_id IS NOT NULL`);
  } catch (e) {
    console.warn('[identity] ux_accounts_engine_user 建索引失败，请检查 accounts 重复绑定：', e.message);
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS odoo_user_map (
      org_id      TEXT NOT NULL,
      user_id     TEXT NOT NULL,
      odoo_uid    INTEGER NOT NULL,
      odoo_login  TEXT NOT NULL,
      matched_by  TEXT NOT NULL CHECK (matched_by IN ('email', 'username', 'manual')),
      created_at  TEXT NOT NULL,
      PRIMARY KEY (org_id, user_id)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_odoo_map_org_uid ON odoo_user_map(org_id, odoo_uid);
    CREATE INDEX IF NOT EXISTS idx_odoo_map_uid ON odoo_user_map(odoo_uid);
  `);
}

// ---------------------------------------------------------------- 查询
/** 组织成员 + 绑定状态（第 0 步页签与验收脚本共用这一份口径） */
export function listBindings(orgId) {
  const rows = all(
    `SELECT a.user_id, a.username, a.role, a.email, a.is_active,
            COALESCE(a.status, 'active') AS member_status,
            m.odoo_uid, m.odoo_login, m.matched_by, m.created_at AS mapped_at
       FROM accounts a
       LEFT JOIN odoo_user_map m
              ON m.org_id = a.tenant AND m.user_id = a.user_id
      WHERE a.tenant = ?
      ORDER BY CASE WHEN m.odoo_uid IS NULL THEN 0 ELSE 1 END, a.username`,
    orgId,
  );
  const items = rows.map((r) => ({
    user_id: r.user_id,
    username: r.username,
    role: r.role,
    email: r.email || null,
    member_status: r.member_status,
    is_active: r.is_active,
    status: r.odoo_uid ? 'bound' : 'unmapped',
    odoo_uid: r.odoo_uid ?? null,
    odoo_login: r.odoo_login || null,
    matched_by: r.matched_by || null,
    mapped_at: r.mapped_at || null,
  }));
  const bound = items.filter((i) => i.status === 'bound').length;
  return { org_id: orgId, items, stats: { total: items.length, bound, unmapped: items.length - bound } };
}

/** 供后续 perm.resolveSubject 用：一条映射，没有就 null（**不**给默认值） */
export function odooUidOf(orgId, userId) {
  const row = one('SELECT odoo_uid, odoo_login, matched_by FROM odoo_user_map WHERE org_id = ? AND user_id = ?', orgId, userId);
  return row ? { uid: Number(row.odoo_uid), login: row.odoo_login, matchedBy: row.matched_by } : null;
}

/** Odoo 侧用户清单（只读，不落库）。q 同时匹配 login 与 name。 */
export async function odooCandidates({ q = '', limit = CANDIDATE_LIMIT } = {}) {
  const kw = String(q || '').trim();
  const domain = kw
    ? ['|', ['login', 'ilike', kw], ['name', 'ilike', kw], ['active', '=', true]]
    : [['active', '=', true]];
  const r = await odoo.search({
    model: 'res.users',
    domain,
    // email 是 res.users 的继承字段（_inherits → res.partner）：
    // Odoo 里 login 未必是邮箱（本机测试库就是 hc.sales / admin），但 partner 邮箱通常有。
    fields: ['id', 'login', 'name', 'email'],
    limit: Math.min(Number(limit) || CANDIDATE_LIMIT, CANDIDATE_LIMIT),
    order: 'id',
  });
  const taken = new Map(all('SELECT odoo_uid, user_id FROM odoo_user_map').map((x) => [Number(x.odoo_uid), x.user_id]));
  return (r.rows || []).map((u) => ({
    odoo_uid: u.id,
    login: u.login,
    name: u.name,
    email: u.email || null,
    bound_to: taken.get(Number(u.id)) || null,
  }));
}

// ---------------------------------------------------------------- 写
function auditOf({ kind, actor, orgId, userId, odooUid, code, traceId, meta }) {
  audit.audit({
    kind,
    trace_id: traceId || null,
    actor: audit.actorOf(actor),
    app: 'perm',
    cap: `odoo.bind`,
    row: odooUid != null ? `odoo:res.users:${odooUid}` : null,
    result: code ? 'denied' : 'ok',
    code: code || null,
    meta: { org_id: orgId, user_id: userId ?? null, ...(meta || {}) },
  });
}

function upsert(orgId, userId, odooUidNum, login, matchedBy) {
  db.prepare(
    `INSERT INTO odoo_user_map (org_id, user_id, odoo_uid, odoo_login, matched_by, created_at)
     VALUES (?,?,?,?,?,?)
     ON CONFLICT(org_id, user_id) DO UPDATE SET
       odoo_uid = excluded.odoo_uid,
       odoo_login = excluded.odoo_login,
       matched_by = excluded.matched_by,
       created_at = excluded.created_at`,
  ).run(orgId, userId, Number(odooUidNum), String(login || ''), matchedBy, now());
}

/**
 * 自动匹配（幂等，可重复跑）
 *   manual 不覆盖；email 命中优先；username 只在 byUsername 显式开启时才用。
 * 命中不到的人**不落行**，原样进 unmatched 让人工处理。
 */
export async function autoMatch({ orgId, actor, byUsername = false, traceId }) {
  const accs = all(
    `SELECT user_id, username, email FROM accounts
      WHERE tenant = ? AND COALESCE(status, 'active') = 'active' AND COALESCE(is_active, 1) = 1`,
    orgId,
  );
  const remote = await odooCandidates({ limit: CANDIDATE_LIMIT });
  // 两个索引：login 与 partner 邮箱。Odoo 里 login 未必是邮箱（本机测试库是 hc.sales）。
  const byLogin = new Map();
  const byEmail = new Map();
  for (const u of remote) {
    const l = String(u.login || '').toLowerCase();
    if (l && !byLogin.has(l)) byLogin.set(l, u);
    const e = String(u.email || '').toLowerCase();
    if (e && !byEmail.has(e)) byEmail.set(e, u);
  }
  const existing = new Map(all('SELECT user_id, matched_by FROM odoo_user_map WHERE org_id = ?', orgId).map((r) => [r.user_id, r]));
  // uid → 当前占用者（跨组织也算，反查只为避免同组织冲突，但保留全局视图便于提示）
  const taken = new Map();
  for (const r of all('SELECT org_id, user_id, odoo_uid FROM odoo_user_map')) {
    if (r.org_id === orgId) taken.set(Number(r.odoo_uid), r.user_id);
  }

  const out = { matched: [], skipped_manual: [], unmatched: [], conflicts: [] };
  for (const a of accs) {
    const cur = existing.get(a.user_id);
    if (cur && cur.matched_by === 'manual') { out.skipped_manual.push(a.user_id); continue; }

    const emailKey = String(a.email || '').trim().toLowerCase();
    let hit = emailKey ? (byEmail.get(emailKey) || byLogin.get(emailKey) || null) : null;
    let how = hit ? 'email' : null;
    if (!hit && byUsername) {
      hit = byLogin.get(String(a.username || '').toLowerCase()) || null;
      if (hit) how = 'username';
    }
    if (!hit) { out.unmatched.push(a.user_id); continue; }

    const holder = taken.get(Number(hit.odoo_uid));
    if (holder && holder !== a.user_id) {
      out.conflicts.push({ user_id: a.user_id, odoo_uid: hit.odoo_uid, odoo_login: hit.login, held_by: holder });
      continue;
    }
    upsert(orgId, a.user_id, hit.odoo_uid, hit.login, how);
    taken.set(Number(hit.odoo_uid), a.user_id);
    out.matched.push({ user_id: a.user_id, odoo_uid: hit.odoo_uid, odoo_login: hit.login, matched_by: how });
  }

  auditOf({
    kind: 'auto_match', actor, orgId, traceId,
    meta: { by_username: !!byUsername, matched: out.matched.length, unmatched: out.unmatched.length, conflicts: out.conflicts.length, skipped_manual: out.skipped_manual.length },
  });
  return out;
}
/**
 * 懒匹配：单个用户在**第一次被鉴权**时按邮箱试一次（66 号 §14.0）。
 *
 * 这是「身份对应由系统完成」的落点 —— 没有任何人需要在前台挑账号。
 * 命中即落库当缓存；不命中返回原因（NO_EMAIL / NO_MATCH / TAKEN），不写任何行。
 * 失败**不抛**：调用方据此给出「缺邮箱 / 业务系统里没有这个邮箱」，而不是让人去找账号。
 */
export async function tryAutoBind({ orgId, userId, actor, traceId }) {
  const acc = one('SELECT user_id, username, email FROM accounts WHERE tenant = ? AND user_id = ?', orgId, userId);
  if (!acc) return { ok: false, code: 'NOT_MEMBER' };

  const cached = odooUidOf(orgId, userId);
  if (cached) return { ok: true, ...cached, cached: true };

  const emailKey = String(acc.email || '').trim().toLowerCase();
  if (!emailKey) {
    auditOf({ kind: 'auto_match', actor, orgId, userId, traceId, meta: { lazy: true, outcome: 'NO_EMAIL' } });
    return { ok: false, code: 'NO_EMAIL' };
  }

  let remote;
  try {
    remote = await odooCandidates({ limit: CANDIDATE_LIMIT });
  } catch {
    return { ok: false, code: 'ODOO_DOWN' };
  }
  // 先比 partner 邮箱、再比 login：Odoo 里 login 未必是邮箱形态（本机就是 hc.sales）
  const hit = remote.find((u) => String(u.email || '').toLowerCase() === emailKey)
    || remote.find((u) => String(u.login || '').toLowerCase() === emailKey)
    || null;

  if (!hit) {
    auditOf({ kind: 'auto_match', actor, orgId, userId, traceId, meta: { lazy: true, outcome: 'NO_MATCH' } });
    return { ok: false, code: 'NO_MATCH' };
  }
  if (hit.bound_to && hit.bound_to !== userId) {
    auditOf({ kind: 'auto_match', actor, orgId, userId, odooUid: hit.odoo_uid, traceId, meta: { lazy: true, outcome: 'TAKEN', held_by: hit.bound_to } });
    return { ok: false, code: 'TAKEN', heldBy: hit.bound_to };
  }

  upsert(orgId, userId, hit.odoo_uid, hit.login, 'email');
  auditOf({
    kind: 'auto_match', actor, orgId, userId, odooUid: hit.odoo_uid, traceId,
    meta: { lazy: true, outcome: 'MATCHED', matched_by: 'email', odoo_login: hit.login },
  });
  return { ok: true, uid: Number(hit.odoo_uid), login: hit.login, matchedBy: 'email', cached: false };
}

/** 手工绑定：uid 必须在 Odoo 真实存在，且同组织内没被别人占用 */
export async function bindManual({ orgId, userId, odooUid, actor, traceId }) {
  const acc = one('SELECT user_id, username FROM accounts WHERE tenant = ? AND user_id = ?', orgId, userId);
  if (!acc) {
    auditOf({ kind: 'grant', actor, orgId, userId, odooUid, code: 'BAD_ROW_REF', traceId });
    return fail('BAD_ROW_REF', { message: '这个成员不在该组织里', traceId });
  }

  const uid = Number(odooUid);
  if (!Number.isInteger(uid) || uid <= 0) {
    auditOf({ kind: 'grant', actor, orgId, userId, odooUid: null, code: 'INVALID_VALUE', traceId });
    return fail('INVALID_VALUE', { message: 'odoo_uid 必须是正整数', traceId });
  }

  let hit = null;
  try {
    const r = await odoo.read({ model: 'res.users', ids: [uid], fields: ['id', 'login', 'name', 'active'] });
    hit = (r.rows || [])[0] || null;
  } catch (e) {
    return fail('ODOO_DOWN', { message: '业务底座暂时不可用，无法校验 Odoo 账号', traceId });
  }
  if (!hit || hit.active === false) {
    auditOf({ kind: 'grant', actor, orgId, userId, odooUid: uid, code: 'ODOO_USER_NOT_FOUND', traceId });
    return fail('ODOO_USER_NOT_FOUND', { traceId });
  }

  const other = one(
    'SELECT user_id FROM odoo_user_map WHERE org_id = ? AND odoo_uid = ? AND user_id <> ?',
    orgId, uid, userId,
  );
  if (other) {
    const who = one('SELECT username FROM accounts WHERE tenant = ? AND user_id = ?', orgId, other.user_id);
    auditOf({ kind: 'grant', actor, orgId, userId, odooUid: uid, code: 'ODOO_UID_TAKEN', traceId, meta: { held_by: other.user_id } });
    return fail('ODOO_UID_TAKEN', {
      traceId,
      message: `该 Odoo 账号已被 ${who?.username || other.user_id} 绑定`,
      extra: { held_by: other.user_id, held_by_username: who?.username || null },
    });
  }

  upsert(orgId, userId, uid, hit.login, 'manual');
  auditOf({ kind: 'grant', actor, orgId, userId, odooUid: uid, traceId, meta: { matched_by: 'manual', odoo_login: hit.login } });
  return {
    ok: true,
    item: { user_id: userId, username: acc.username, odoo_uid: uid, odoo_login: hit.login, matched_by: 'manual', status: 'bound' },
  };
}

/** 填/改邮箱：邮箱是自动匹配的输入，管理员不给填就永远匹配不上 */
export function setMemberEmail({ orgId, userId, email, actor, traceId }) {
  const acc = one('SELECT user_id, username, email FROM accounts WHERE tenant = ? AND user_id = ?', orgId, userId);
  if (!acc) {
    auditOf({ kind: 'grant', actor, orgId, userId, code: 'BAD_ROW_REF', traceId, meta: { field: 'email' } });
    return fail('BAD_ROW_REF', { message: '这个成员不在该组织里', traceId });
  }
  const val = String(email == null ? '' : email).trim();
  if (val && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val)) {
    auditOf({ kind: 'grant', actor, orgId, userId, code: 'INVALID_VALUE', traceId, meta: { field: 'email' } });
    return fail('INVALID_VALUE', { message: '邮箱格式不正确', traceId });
  }
  db.prepare('UPDATE accounts SET email = ? WHERE tenant = ? AND user_id = ?').run(val || null, orgId, userId);
  auditOf({
    kind: 'grant', actor, orgId, userId, traceId,
    meta: { field: 'email', from: acc.email || null, to: val || null },
  });
  return { ok: true, item: { user_id: userId, username: acc.username, email: val || null } };
}

/** 解绑：manual 也能解（人有离职、有换号） */export function unbind({ orgId, userId, actor, traceId }) {
  const row = one('SELECT odoo_uid, odoo_login, matched_by FROM odoo_user_map WHERE org_id = ? AND user_id = ?', orgId, userId);
  if (!row) {
    auditOf({ kind: 'unbind', actor, orgId, userId, code: 'MAP_NOT_FOUND', traceId });
    return fail('MAP_NOT_FOUND', { traceId });
  }
  db.prepare('DELETE FROM odoo_user_map WHERE org_id = ? AND user_id = ?').run(orgId, userId);
  auditOf({
    kind: 'unbind', actor, orgId, userId, odooUid: row.odoo_uid, traceId,
    meta: { matched_by: row.matched_by, odoo_login: row.odoo_login },
  });
  return { ok: true, removed: { user_id: userId, odoo_uid: Number(row.odoo_uid), odoo_login: row.odoo_login } };
}

// ---------------------------------------------------------------- 路由
function send(res, status, obj, headers = {}) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(JSON.stringify(obj));
}
function readBody(req) {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (c) => { raw += c; if (raw.length > 1e6) req.destroy(); });
    req.on('end', () => {
      try { resolve(raw ? JSON.parse(raw) : {}); } catch { resolve({}); }
    });
  });
}
/** 错误形状与工厂端点一致（W2 envelope），前端一套解析 */
function sendRaw(res, status, obj, headers = {}) {
  send(res, status, obj, headers);
  return true;
}

/** 组织管理员判定：平台运营亦可；普通成员一律 403（身份是**组内身份**） */
export function canAdminOrg(orgId, user) {
  if (user.console_role === 'platform') return { ok: true, via: 'console' };
  const mm = orgs.membershipOf(orgId, user.user_id);
  if (!mm) return { ok: false, code: 'FORBIDDEN', message: '你不在这个组织里' };
  if (mm.status !== 'active' || mm.org_status !== 'active') {
    return { ok: false, code: 'FORBIDDEN', message: '你的成员身份不在启用状态' };
  }
  if (!orgs.ORG_ADMIN_ROLES.has(mm.role)) {
    return { ok: false, code: 'FORBIDDEN', message: '只有群主 / 管理员可以管理应用角色' };
  }
  return { ok: true, via: 'org' };
}

/**
 * 挂载点：/base-sdk/v1/app/perm/*（66 号 §13.5）
 * 返回 true 表示已处理。放在 factoryRoutes 之前（路径不重叠，但同属应用平台面）。
 *
 * trace_id：一次请求一个，响应头 / 响应体 / 审计三处同值 —— 与工厂端点同口径
 * （67 号 §一的那条铁律，不因为是管理端点就打折）。
 */
export async function routes(req, res, pathname, user) {
  if (!pathname.startsWith(PERM)) return false;
  const m = req.method;
  const tid = newTraceId();

  const sendErr = (env) => {
    env.error.trace_id = tid;
    return sendRaw(res, statusOf(env.error.code), env, { 'X-Trace-Id': tid });
  };
  const sendOk = (obj) => sendRaw(res, 200, { ok: true, trace_id: tid, ...obj }, { 'X-Trace-Id': tid });

  const needOrg = (orgId) => String(orgId || user.org_id || '').trim();
  const gate = (orgId, write) => {
    const v = canAdminOrg(orgId, user);
    if (v.ok) return null;
    auditOf({
      kind: 'deny', actor: user, orgId, code: 'FORBIDDEN',
      traceId: tid, meta: { path: pathname, method: m, write: !!write },
    });
    return fail('FORBIDDEN', { message: v.message, traceId: tid });
  };

  // ── 绑定状态 ────────────────────────────────────────────────────────────
  if (pathname === PERM + '/odoo-map' && m === 'GET') {
    const url = new URL(req.url, 'http://localhost');
    const orgId = needOrg(url.searchParams.get('org_id'));
    if (!orgId) return sendErr(fail('BAD_REQUEST', { message: '缺少 org_id' }));
    const denied = gate(orgId, false);
    if (denied) return sendErr(denied);
    return sendOk(listBindings(orgId));
  }

  // ── Odoo 候选账号（只读，不落库）────────────────────────────────────────
  if (pathname === PERM + '/odoo-candidates' && m === 'GET') {
    const url = new URL(req.url, 'http://localhost');
    const orgId = needOrg(url.searchParams.get('org_id'));
    if (!orgId) return sendErr(fail('BAD_REQUEST', { message: '缺少 org_id' }));
    const denied = gate(orgId, false);
    if (denied) return sendErr(denied);
    try {
      const items = await odooCandidates({ q: url.searchParams.get('q') || '', limit: url.searchParams.get('limit') });
      return sendOk({ items });
    } catch (e) {
      console.error('[perm] 候选账号读取失败:', e.message);
      return sendErr(fail('ODOO_DOWN', { message: '业务底座暂时不可用' }));
    }
  }

  // ── 自动匹配 ────────────────────────────────────────────────────────────
  if (pathname === PERM + '/odoo-auto' && m === 'POST') {
    const b = await readBody(req);
    const orgId = needOrg(b.org_id);
    if (!orgId) return sendErr(fail('BAD_REQUEST', { message: '缺少 org_id' }));
    const denied = gate(orgId, true);
    if (denied) return sendErr(denied);
    try {
      const out = await autoMatch({ orgId, actor: user, byUsername: !!b.by_username, traceId: tid });
      return sendOk(out);
    } catch (e) {
      console.error('[perm] 自动匹配失败:', e.message);
      return sendErr(fail('ODOO_DOWN', { message: '业务底座暂时不可用，稍后再试' }));
    }
  }

  // ── 手工绑定 ────────────────────────────────────────────────────────────
  if (pathname === PERM + '/odoo-bind' && m === 'POST') {
    const b = await readBody(req);
    const orgId = needOrg(b.org_id);
    if (!orgId) return sendErr(fail('BAD_REQUEST', { message: '缺少 org_id' }));
    const denied = gate(orgId, true);
    if (denied) return sendErr(denied);
    const out = await bindManual({ orgId, userId: b.user_id, odooUid: b.odoo_uid, actor: user, traceId: tid });
    if (out.error) return sendErr(out);
    return sendOk(out);
  }

  // ── 成员邮箱（邮箱匹配的输入口）─────────────────────────────────────────
  if (pathname === PERM + '/member-email' && m === 'POST') {
    const b = await readBody(req);
    const orgId = needOrg(b.org_id);
    if (!orgId) return sendErr(fail('BAD_REQUEST', { message: '缺少 org_id' }));
    const denied = gate(orgId, true);
    if (denied) return sendErr(denied);
    const out = setMemberEmail({ orgId, userId: b.user_id, email: b.email, actor: user, traceId: tid });
    if (out.error) return sendErr(out);
    return sendOk(out);
  }

  // ── 解绑 ────────────────────────────────────────────────────────────────
  if (pathname === PERM + '/odoo-unbind' && m === 'POST') {
    const b = await readBody(req);
    const orgId = needOrg(b.org_id);
    if (!orgId) return sendErr(fail('BAD_REQUEST', { message: '缺少 org_id' }));
    const denied = gate(orgId, true);
    if (denied) return sendErr(denied);
    const out = unbind({ orgId, userId: b.user_id, actor: user, traceId: tid });
    if (out.error) return sendErr(out);
    return sendOk(out);
  }

  return sendErr(fail('BAD_REQUEST', { message: `未知的权限端点：${m} ${pathname}` }));
}

