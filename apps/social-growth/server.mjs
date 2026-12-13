#!/usr/bin/env node
/**
 * 社媒运营 · 独立智能应用（docs/207）
 *
 * 零依赖：node:http + node:sqlite（Node 22 内置）+ 静态 HTML。
 * 不 import 底座任何源码——身份走平台票据链，数据在自己库里，按 user_id 隔离。
 *
 * 端点（前端调用 /api/*）：
 *   accounts: GET / POST / DELETE /:id/test
 *   posts:    GET / POST / DELETE /:id / :id/{submit,approve,queue,cancel,publish-now,confirm-published}
 *   GET /dashboard  GET /suggestions
 *   POST /agent/invoke  —— 调平台智能体（服务端换票，secret 不出服务端）
 *
 * 环境变量（.env）：PORT / PLATFORM_BASE / APP_ID / APP_SECRET / APP_ORIGIN / PUBLIC_URL
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID, randomBytes, scryptSync, createCipheriv, createDecipheriv } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { verifyPlatformHeaders, handleMcpRpc } from './mcp.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
// 最小 .env 解析（不引依赖）
try {
  for (const line of fs.readFileSync(path.join(HERE, '.env'), 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
} catch { /* 本地开发可无 .env，用默认值 */ }

const PORT = Number(process.env.PORT || 8903);
const PLATFORM = String(process.env.PLATFORM_BASE || 'http://127.0.0.1:8787').replace(/\/+$/, '');
const APP_ID = process.env.APP_ID || '';
const APP_SECRET = process.env.APP_SECRET || '';
const PUBLIC_URL = String(process.env.PUBLIC_URL || `http://127.0.0.1:${PORT}`).replace(/\/+$/, '');

// ── 平台地址跟随「当前访问的 host」，不写死 ────────────────────────────────
// 平台登录态是 host 级 cookie：localhost 与 127.0.0.1 互不相认。
// 从哪个 host 进来，就必须用同一个 host 去授权/取历史，否则平台认不出你是谁，
// 表现出来就是「明明登录着，却被要求重新登录」。
// 端口不再硬拼：经平台反代时浏览器走标准 443/80，拼内网端口会连不上（见 platformFor）。
/**
 * 219 §9：反代下浏览器 Host 是平台的，应用自己的挂载前缀在 x-forwarded-prefix。
 * 不拼上它，redirect_uri 会落到平台根 /auth/callback（404），授权链断掉。
 * 直连 8903 时没有这个头，前缀为空 —— 调试行为完全不变。
 */
function appPrefix(req) {
  return String(req.headers['x-forwarded-prefix'] || '').replace(/\/+$/, '');
}
function reqOrigin(req) {
  const proto = String(req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim() || 'http';
  const host = String(req.headers.host || '').trim();
  return host ? `${proto}://${host}${appPrefix(req)}` : PUBLIC_URL;
}
function platformFor(req) {
  // 222：外层部署前缀（如 /base-test/）来自平台反代注入的 x-forwarded-prefix，
  // 形如 '/base-test/app/social-growth'，取 '/app/' 之前那段。根路径部署为空 → 行为不变。
  const fwd = String(req.headers['x-forwarded-prefix'] || '');
  const cut = fwd.indexOf('/app/');
  // 经平台反代时，浏览器看到的 host 就是平台的公网 host（走标准 443/80），
  // **绝不能再拼内网 PLAT_PORT** —— 否则会得到 https://host:8787，浏览器直接连不上，
  // 表现为 iframe 空白、/auth/start 跳转后 ERR_CONNECTION_CLOSED。
  if (cut >= 0) {
    const host = String(req.headers.host || '').trim();
    if (host) {
      const proto = String(
        req.headers['x-forwarded-proto'] || (host.includes(':') ? 'http' : 'https'),
      ).split(',')[0].trim() || 'https';
      return `${proto}://${host}${cut > 0 ? fwd.slice(0, cut) : ''}`;
    }
  }
  // 直连应用（8903 调试 / 容器内部服务名）：平台地址只能来自配置
  return PLATFORM;
}

// ── 数据库（独立 sqlite，按 user_id 隔离） ────────────────────────────────
const DB_FILE = process.env.DB_FILE || path.join(HERE, 'data', 'social.db');
fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });
const db = new DatabaseSync(DB_FILE);
db.exec(`
  CREATE TABLE IF NOT EXISTS social_accounts (
    id TEXT PRIMARY KEY, owner_user_id TEXT NOT NULL,
    platform TEXT NOT NULL DEFAULT 'linkedin', display_name TEXT NOT NULL, handle TEXT,
    status TEXT NOT NULL DEFAULT 'disconnected',
    token_cipher TEXT, token_iv TEXT, token_tag TEXT,
    auth_mode TEXT DEFAULT 'api', token_expires_at TEXT, oauth_state TEXT, follower_count INTEGER,
    note TEXT, extra_json TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_social_accounts_owner ON social_accounts(owner_user_id, status);
  CREATE TABLE IF NOT EXISTS social_posts (
    id TEXT PRIMARY KEY, owner_user_id TEXT NOT NULL, account_id TEXT,
    content TEXT NOT NULL, hashtags TEXT, language TEXT NOT NULL DEFAULT 'en',
    target_market TEXT, source_kind TEXT NOT NULL DEFAULT 'manual', source_note TEXT,
    status TEXT NOT NULL DEFAULT 'draft'
      CHECK (status IN ('draft','pending_approval','approved','queued','published','failed','canceled','awaiting_manual','browser_session_expired')),
    fail_reason TEXT, publish_channel TEXT DEFAULT 'manual',
    related_customer_id TEXT, awaiting_since TEXT,
    scheduled_at TEXT, published_at TEXT, post_url TEXT,
    created_by TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS app_audit (
    id TEXT PRIMARY KEY, owner_user_id TEXT NOT NULL, object_type TEXT NOT NULL,
    object_id TEXT NOT NULL, action TEXT NOT NULL, summary TEXT, created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS chat_sessions (
    id TEXT PRIMARY KEY, owner_user_id TEXT NOT NULL, title TEXT NOT NULL DEFAULT '新对话',
    agent_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_chat_sessions_owner ON chat_sessions(owner_user_id, updated_at);
  CREATE TABLE IF NOT EXISTS chat_messages (
    id TEXT PRIMARY KEY, session_id TEXT NOT NULL, owner_user_id TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('user','assistant')),
    content TEXT NOT NULL, created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_chat_messages_session ON chat_messages(session_id, created_at);
`);

// 幂等迁移：老库补齐所有列（docs/208 §2.8 九态 + 三路线），再建索引
{
  const ensureCols = (table, cols) => {
    const have = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));
    for (const [col, ddl] of cols) {
      if (!have.has(col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${ddl}`);
    }
  };
  ensureCols('social_accounts', [
    ['platform', "TEXT NOT NULL DEFAULT 'linkedin'"], ['handle', 'TEXT'],
    ['status', "TEXT NOT NULL DEFAULT 'disconnected'"],
    ['token_cipher', 'TEXT'], ['token_iv', 'TEXT'], ['token_tag', 'TEXT'],
    ['auth_mode', "TEXT DEFAULT 'api'"], ['token_expires_at', 'TEXT'],
    ['oauth_state', 'TEXT'], ['follower_count', 'INTEGER'],
    ['note', 'TEXT'], ['extra_json', 'TEXT'],
    ['created_at', 'TEXT NOT NULL DEFAULT \'\''], ['updated_at', 'TEXT NOT NULL DEFAULT \'\''],
  ]);
  ensureCols('social_posts', [
    ['account_id', 'TEXT'], ['hashtags', 'TEXT'], ['language', "TEXT DEFAULT 'en'"],
    ['target_market', 'TEXT'], ['related_customer_id', 'TEXT'],
    ['source_kind', "TEXT DEFAULT 'manual'"], ['source_note', 'TEXT'],
    ['fail_reason', 'TEXT'], ['publish_channel', "TEXT DEFAULT 'manual'"], ['awaiting_since', 'TEXT'],
    ['scheduled_at', 'TEXT'], ['published_at', 'TEXT'], ['post_url', 'TEXT'],
    ['created_by', 'TEXT'], ['created_at', 'TEXT NOT NULL DEFAULT \'\''], ['updated_at', 'TEXT NOT NULL DEFAULT \'\''],
  ]);
  // 索引在所有列就位后再建（旧库缺 scheduled_at 时不能在首段建）
  db.exec('CREATE INDEX IF NOT EXISTS idx_social_posts_owner ON social_posts(owner_user_id, status, scheduled_at)');
}

const now = () => new Date().toISOString();
const POST_COLS = `id, account_id, content, hashtags, language, target_market, source_kind,
  source_note, status, fail_reason, scheduled_at, published_at, post_url, created_at, updated_at`;
function accountView(r) {
  if (!r) return null;
  const { token_cipher, token_iv, token_tag, ...rest } = r;
  return rest;
}
function audit(userId, type, id, action, summary) {
  db.prepare(`INSERT INTO app_audit VALUES (?,?,?,?,?,?,?)`).run(randomUUID(), userId, type, id, action, summary ?? null, now());
}
function encrypt(plain) {
  const iv = randomBytes(12);
  const key = scryptSync(APP_SECRET || 'dev-only-secret', 'social-growth-credential', 32);
  const c = createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return { cipher: `v1:${enc.toString('base64')}`, iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64') };
}

function decrypt(payload) {
  if (!payload || !payload.cipher || !payload.iv || !payload.tag) return null;
  try {
    const [prefix, body] = payload.cipher.split(':');
    if (prefix !== 'v1' || !body) return null;
    const key = scryptSync(APP_SECRET || 'dev-only-secret', 'social-growth-credential', 32);
    const d = createDecipheriv('aes-256-gcm', key, Buffer.from(payload.iv, 'base64'));
    d.setAuthTag(Buffer.from(payload.tag, 'base64'));
    return Buffer.concat([d.update(Buffer.from(body, 'base64')), d.final()]).toString('utf8');
  } catch { return null; }
}

// ── 票据链会话（MVP：内存；生产可换 sqlite） ──────────────────────────────
const sessions = new Map();
function cookie(req, key) {
  for (const part of (req.headers.cookie || '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === key) return decodeURIComponent(v.join('='));
  }
  return '';
}
function session(req) {
  const sid = cookie(req, 'sg_sid');
  const s = sid && sessions.get(sid);
  if (!s || s.expiresAt < Date.now()) return null;
  return { sid, ...s };
}
const json = (res, code, body) => {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
};
async function sdk(token, p, init) {
  const r = await fetch(PLATFORM + p, {
    ...init,
    headers: { ...(init?.headers || {}), authorization: `Bearer ${token}` },
  }).catch(() => null);
  const data = r ? await r.json().catch(() => ({})) : {};
  return { status: r?.status ?? 502, data };
}

// ── 状态机（与原模块一致） ──────────────────────────────────────────────
const TRANSITIONS = {
  draft: ['pending_approval', 'canceled'],
  pending_approval: ['approved', 'draft', 'canceled'],
  approved: ['queued', 'canceled'],
  queued: ['published', 'failed', 'canceled'],
  published: [], failed: ['queued', 'canceled'], canceled: ['draft'],
  awaiting_manual: ['published', 'canceled'],
};
function transition(userId, id, next) {
  const row = db.prepare('SELECT * FROM social_posts WHERE id=? AND owner_user_id=?').get(id, userId);
  if (!row) return { ok: false, status: 404, error: '内容不存在' };
  if (!(TRANSITIONS[row.status] || []).includes(next)) return { ok: false, status: 400, error: `不允许从 ${row.status} 变更为 ${next}` };
  db.prepare('UPDATE social_posts SET status=?, updated_at=? WHERE id=?').run(next, now(), id);
  return { ok: true };
}

// ── 路由 ─────────────────────────────────────────────────────────────────
async function handleApi(req, res, p, url, s) {
  const method = req.method;
  const body = async () => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    try { return JSON.parse(raw || '{}'); } catch { return {}; }
  };
  const uid = s.userId;

  if (p === '/api/me' && method === 'GET') return json(res, 200, { ok: true, user_id: uid, org_id: s.orgId });

  // 对话页嵌入地址（docs/214）：iframe 的 host 必须与该页面的 host 一致。
  // 平台 cookie 按 host 隔离，若应用在 localhost、iframe 指向 127.0.0.1，
  // 平台会认为没有登录态并显示登录页。所以 host 取自浏览器发的 Host，
  // 只把端口换成平台端口（PLATFORM_BASE 的端口）。
  if (p === '/api/embed/chat' && method === 'GET') {
    // 与授权同源：地址跟随当前访问 host，iframe 才带得上平台的登录态。
    // 224 试过深链 `/chat/<folder>`：平台工作台会按"自己的用户"重解析会话，
    // 不认 SDK 侧新建的应用会话，落成空白对话（2026-11-28 实测），故保持不带 folder。
    return json(res, 200, { ok: true, url: `${platformFor(req)}/chat?embed=1` });
  }

  // 账号
  if (p === '/api/accounts' && method === 'GET') {
    const rows = db.prepare('SELECT * FROM social_accounts WHERE owner_user_id=? ORDER BY created_at DESC').all(uid);
    return json(res, 200, { accounts: rows.map(accountView) });
  }
  if (p === '/api/accounts' && method === 'POST') {
    const b = await body();
    const name = String(b.display_name || '').trim();
    if (!name) return json(res, 400, { error: '账号名称必填' });
    const id = randomUUID();
    const token = String(b.access_token || '').trim();
    const enc = token ? encrypt(token) : null;
    db.prepare(`INSERT INTO social_accounts
      (id,owner_user_id,platform,display_name,handle,status,token_cipher,token_iv,token_tag,note,extra_json,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      id, uid, String(b.platform || 'linkedin').trim() || 'linkedin', name,
      String(b.handle || '').trim() || null, token ? 'connected' : 'disconnected',
      enc?.cipher ?? null, enc?.iv ?? null, enc?.tag ?? null,
      String(b.note || '').trim() || null,
      b.extra && typeof b.extra === 'object' ? JSON.stringify(b.extra) : null, now(), now(),
    );
    audit(uid, 'social_account', id, 'create', `社媒账号 ${name}`);
    return json(res, 201, { account: accountView(db.prepare('SELECT * FROM social_accounts WHERE id=?').get(id)) });
  }
  let m = /^\/api\/accounts\/([^/]+)\/test$/.exec(p);
  if (m && method === 'POST') {
    const row = db.prepare('SELECT * FROM social_accounts WHERE id=? AND owner_user_id=?').get(m[1], uid);
    if (!row) return json(res, 404, { error: '账号不存在' });
    const has = Boolean(row.token_cipher);
    return json(res, 200, { ok: has, status: has ? 'connected' : 'disconnected',
      message: has ? 'Token 已配置（发布通道接入后即可投递）' : '尚未配置 Access Token' });
  }
  m = /^\/api\/accounts\/([^/]+)$/.exec(p);
  if (m && method === 'DELETE') {
    const row = db.prepare('SELECT * FROM social_accounts WHERE id=? AND owner_user_id=?').get(m[1], uid);
    if (!row) return json(res, 404, { error: '账号不存在' });
    db.prepare('DELETE FROM social_accounts WHERE id=?').run(m[1]);
    db.prepare(`UPDATE social_posts SET status='draft', account_id=NULL, updated_at=? WHERE account_id=? AND owner_user_id=?`).run(now(), m[1], uid);
    audit(uid, 'social_account', m[1], 'delete', `社媒账号 ${row.display_name}`);
    return json(res, 200, { ok: true });
  }

  // 内容日历
  if (p === '/api/posts' && method === 'GET') {
    const status = String(url.searchParams.get('status') || '').trim();
    const rows = status
      ? db.prepare(`SELECT ${POST_COLS} FROM social_posts WHERE owner_user_id=? AND status=? ORDER BY COALESCE(scheduled_at,created_at) DESC LIMIT 500`).all(uid, status)
      : db.prepare(`SELECT ${POST_COLS} FROM social_posts WHERE owner_user_id=? ORDER BY COALESCE(scheduled_at,created_at) DESC LIMIT 500`).all(uid);
    return json(res, 200, { posts: rows });
  }
  if (p === '/api/posts' && method === 'POST') {
    const b = await body();
    const content = String(b.content || '').trim();
    if (!content) return json(res, 400, { error: '内容不能为空' });
    const id = randomUUID();
    db.prepare(`INSERT INTO social_posts
      (id,owner_user_id,account_id,content,hashtags,language,target_market,source_kind,source_note,status,scheduled_at,created_by,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,'draft',?,?,?,?)`).run(
      id, uid, String(b.account_id || '').trim() || null, content,
      String(b.hashtags || '').trim() || null, String(b.language || 'en').trim() || 'en',
      String(b.target_market || '').trim() || null, String(b.source_kind || 'manual').trim() || 'manual',
      String(b.source_note || '').trim() || null, String(b.scheduled_at || '').trim() || null, uid, now(), now(),
    );
    return json(res, 201, { post: db.prepare(`SELECT ${POST_COLS} FROM social_posts WHERE id=?`).get(id) });
  }
  m = /^\/api\/posts\/([^/]+)$/.exec(p);
  if (m && method === 'DELETE') {
    const row = db.prepare('SELECT id FROM social_posts WHERE id=? AND owner_user_id=?').get(m[1], uid);
    if (!row) return json(res, 404, { error: '内容不存在' });
    db.prepare('DELETE FROM social_posts WHERE id=?').run(m[1]);
    return json(res, 200, { ok: true });
  }
  m = /^\/api\/posts\/([^/]+)\/(submit|approve|queue|cancel)$/.exec(p);
  if (m && method === 'POST') {
    const map = { submit: 'pending_approval', approve: 'approved', queue: 'queued', cancel: 'canceled' };
    if (map[m[2]] === 'queued') {
      const row = db.prepare('SELECT account_id FROM social_posts WHERE id=? AND owner_user_id=?').get(m[1], uid);
      if (!row) return json(res, 404, { error: '内容不存在' });
      if (!row.account_id) return json(res, 400, { error: '请先选择发布账号' });
    }
    const r = transition(uid, m[1], map[m[2]]);
    return json(res, r.ok ? 200 : r.status, r.ok ? { ok: true } : { error: r.error });
  }
  m = /^\/api\/posts\/([^/]+)\/publish-now$/.exec(p);
  if (m && method === 'POST') {
    const row = db.prepare('SELECT * FROM social_posts WHERE id=? AND owner_user_id=?').get(m[1], uid);
    if (!row) return json(res, 404, { error: '帖子不存在' });
    if (!['draft', 'approved', 'queued', 'awaiting_manual'].includes(row.status)) return json(res, 400, { error: `当前状态「${row.status}」不可一键发布` });
    const tags = String(row.hashtags || '').split(/[\s,]+/).filter(Boolean).map(t => t.startsWith('#') ? t : `#${t}`).join(' ');
    return json(res, 200, { content: tags ? `${row.content}\n\n${tags}` : row.content,
      shareUrl: 'https://www.linkedin.com/feed/?shareActive=true',
      instructions: '全文已复制；LinkedIn 发帖页将打开；粘贴发布后回这里点「标记已发布」' });
  }
  m = /^\/api\/posts\/([^/]+)\/confirm-published$/.exec(p);
  if (m && method === 'POST') {
    const row = db.prepare('SELECT id FROM social_posts WHERE id=? AND owner_user_id=?').get(m[1], uid);
    if (!row) return json(res, 404, { error: '帖子不存在' });
    const b = await body();
    db.prepare(`UPDATE social_posts SET status='published', published_at=?, post_url=COALESCE(?,post_url), publish_channel='manual', updated_at=? WHERE id=?`)
      .run(now(), String(b.postUrl || '').trim() || null, now(), m[1]);
    audit(uid, 'social_post', m[1], 'confirm_published', '手动发布完成回执');
    return json(res, 200, { ok: true });
  }

  if (p === '/api/dashboard' && method === 'GET') {
    const count = (st) => db.prepare('SELECT COUNT(*) n FROM social_posts WHERE owner_user_id=? AND status=?').get(uid, st).n;
    return json(res, 200, { totals: { draft: count('draft'), pending: count('pending_approval'), queued: count('queued'), published: count('published'), failed: count('failed') } });
  }
  if (p === '/api/suggestions' && method === 'GET') {
    // 独立服务不读底座 customs_buyer_signals；建议留空，不造假数据。
    return json(res, 200, { suggestions: [] });
  }
  // ── 路线 A：官方 API（verify / token / oauth）──────────────────────────
  m = /^\/api\/accounts\/([^/]+)\/verify$/.exec(p);
  if (m && method === 'POST') {
    const row = db.prepare('SELECT * FROM social_accounts WHERE id=? AND owner_user_id=?').get(m[1], uid);
    if (!row) return json(res, 404, { error: '账号不存在' });
    const token = decrypt(row);
    if (!token) return json(res, 200, { ok: false, error: '尚未配置 Access Token' });
    try {
      const r = await fetch('https://api.linkedin.com/v2/userinfo', {
        headers: { Authorization: `Bearer ${token}`, 'LinkedIn-Version': '202401' },
        signal: AbortSignal.timeout(15_000),
      });
      if (r.status === 401) {
        db.prepare("UPDATE social_accounts SET status='expired', updated_at=? WHERE id=?").run(now(), m[1]);
        return json(res, 200, { ok: false, error: '令牌无效或已过期' });
      }
      if (!r.ok) return json(res, 200, { ok: false, error: `LinkedIn 响应异常（HTTP ${r.status}）` });
      const info = await r.json();
      db.prepare("UPDATE social_accounts SET status='connected', updated_at=? WHERE id=?").run(now(), m[1]);
      return json(res, 200, { ok: true, name: info.name, avatarUrl: info.picture });
    } catch (e) {
      return json(res, 200, { ok: false, error: `网络异常：${e.message}` });
    }
  }
  m = /^\/api\/accounts\/([^/]+)\/token$/.exec(p);
  if (m && method === 'POST') {
    const row = db.prepare('SELECT id FROM social_accounts WHERE id=? AND owner_user_id=?').get(m[1], uid);
    if (!row) return json(res, 404, { error: '账号不存在' });
    const b = await body();
    const token = String(b.accessToken || '').trim();
    if (!token) return json(res, 400, { error: 'accessToken 必填' });
    const enc = encrypt(token);
    const expiresAt = new Date(Date.now() + Math.max(1, Number(b.expiresInDays || 60)) * 86400_000).toISOString();
    db.prepare("UPDATE social_accounts SET token_cipher=?, token_iv=?, token_tag=?, status='connected', auth_mode='api', token_expires_at=?, updated_at=? WHERE id=?")
      .run(enc.cipher, enc.iv, enc.tag, expiresAt, now(), m[1]);
    return json(res, 200, { ok: true, expiresAt });
  }
  m = /^\/api\/accounts\/([^/]+)\/oauth\/start$/.exec(p);
  if (m && method === 'GET') {
    const row = db.prepare('SELECT id FROM social_accounts WHERE id=? AND owner_user_id=?').get(m[1], uid);
    if (!row) return json(res, 404, { error: '账号不存在' });
    const clientId = process.env.LINKEDIN_CLIENT_ID || '';
    if (!clientId) return json(res, 400, { error: '部署未配置 LINKEDIN_CLIENT_ID（标准 OAuth 模式不可用）' });
    const state = randomUUID();
    db.prepare('UPDATE social_accounts SET oauth_state=?, updated_at=? WHERE id=?').run(state, now(), m[1]);
    const u = new URL('https://www.linkedin.com/oauth/v2/authorization');
    u.searchParams.set('response_type', 'code');
    u.searchParams.set('client_id', clientId);
    u.searchParams.set('redirect_uri', `${PUBLIC_URL}/api/accounts/oauth/callback`);
    u.searchParams.set('state', state);
    u.searchParams.set('scope', 'openid profile email w_member_social');
    return json(res, 200, { authorizeUrl: u.toString() });
  }
  if (p === '/api/accounts/oauth/callback' && method === 'GET') {
    const code = String(url.searchParams.get('code') || '');
    const state = String(url.searchParams.get('state') || '');
    if (!code || !state) return json(res, 400, { error: '缺少 code/state' });
    const row = db.prepare('SELECT * FROM social_accounts WHERE oauth_state=?').get(state);
    if (!row) return json(res, 400, { error: 'state 无效或已过期' });
    const clientId = process.env.LINKEDIN_CLIENT_ID || '';
    const clientSecret = process.env.LINKEDIN_CLIENT_SECRET || '';
    if (!clientId || !clientSecret) return json(res, 500, { error: '部署未配置 LinkedIn 客户端凭据' });
    try {
      const tr = await fetch('https://www.linkedin.com/oauth/v2/accessToken', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'authorization_code', code,
          redirect_uri: `${PUBLIC_URL}/api/accounts/oauth/callback`, client_id: clientId, client_secret: clientSecret }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!tr.ok) return json(res, 502, { error: `换 token 失败（HTTP ${tr.status}）` });
      const tb = await tr.json();
      if (!tb.access_token) return json(res, 502, { error: '响应缺少 access_token' });
      const enc = encrypt(tb.access_token);
      const expiresAt = new Date(Date.now() + (tb.expires_in || 5_184_000) * 1000).toISOString();
      db.prepare("UPDATE social_accounts SET token_cipher=?, token_iv=?, token_tag=?, status='connected', auth_mode='api', token_expires_at=?, oauth_state=NULL, updated_at=? WHERE id=?")
        .run(enc.cipher, enc.iv, enc.tag, expiresAt, now(), row.id);
      return json(res, 200, { ok: true });
    } catch (e) {
      return json(res, 502, { error: `授权异常：${e.message}` });
    }
  }

  // ── 路线 B：浏览器（内核未装 → 降级，不伪造发布）────────────────────────
  m = /^\/api\/accounts\/([^/]+)\/browser-session$/.exec(p);
  if (m && method === 'POST') {
    const row = db.prepare('SELECT id FROM social_accounts WHERE id=? AND owner_user_id=?').get(m[1], uid);
    if (!row) return json(res, 404, { error: '账号不存在' });
    const b = await body();
    const liAt = String(b.liAt || '').trim();
    if (!/^[\w-]{100,}$/.test(liAt)) return json(res, 400, { error: 'li_at 格式不像有效会话（应为 100+ 位随机串）' });
    const enc = encrypt(liAt);
    db.prepare("UPDATE social_accounts SET token_cipher=?, token_iv=?, token_tag=?, status='connected', auth_mode='browser', updated_at=? WHERE id=?")
      .run(enc.cipher, enc.iv, enc.tag, now(), m[1]);
    audit(uid, 'social_account', m[1], 'browser_session', '上传 li_at 会话');
    return json(res, 200, { ok: true, riskNotice: '浏览器通道有封号风险：默认每天≤2条、发布需截图确认、随机延迟 30-120 秒。请知悉风险后使用。' });
  }
  m = /^\/api\/posts\/([^/]+)\/browser-prepare$/.exec(p);
  if (m && method === 'POST') {
    return json(res, 400, { ok: false, needsBrowserInstall: true, error: '独立应用未安装浏览器内核，路线 B 不可用；请改用路线 C（手动发布）或路线 A（官方 API）' });
  }
  m = /^\/api\/posts\/([^/]+)\/browser-confirm$/.exec(p);
  if (m && method === 'POST') {
    return json(res, 400, { ok: false, needsBrowserInstall: true, error: '无可用预览会话（浏览器内核未安装）' });
  }
  m = /^\/api\/posts\/([^/]+)\/browser-cancel$/.exec(p);
  if (m && method === 'POST') return json(res, 200, { ok: true });

  if (p === '/api/agent/invoke' && method === 'POST') {
    const b = await body();
    const input = String(b.input || '').trim();
    if (!input) return json(res, 400, { error: '写点东西再提交' });
    const agentId = String(b.agentId || process.env.DEFAULT_AGENT_ID || '');
    if (!agentId) return json(res, 400, { error: '未配置智能体（DEFAULT_AGENT_ID）' });
    const r = await sdk(s.token, `/sdk/v1/embed/agent/${encodeURIComponent(agentId)}/invoke`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ input, ref_id: `social-${randomUUID().slice(0, 8)}` }),
    });
    if (r.status === 401) { sessions.delete(s.sid); return json(res, 401, { error: '票据已过期，请重新进入' }); }
    return json(res, r.status, r.data);
  }

  // ── 应用内对话（docs/212）：转发平台 SDK 对话端点，不再自建会话/拼历史 ──
  // 会话 = 该账号在工作台里的 home 会话；历史、记忆、工具全在引擎里，应用不存一份。
  const chatFail = (r) => {
    if (r.status === 401) { sessions.delete(s.sid); return json(res, 401, { error: '票据已过期，请重新进入' }); }
    return json(res, r.status === 200 ? 502 : r.status, { error: r.data?.reason || r.data?.code || '对话服务不可用' });
  };
  // 引擎的会话名是 b_<org>_<user> Home 这类内部命名，不给客户看
  const chatTitle = (t) => (!t || /^b_.+\sHome$/i.test(t) ? '工作台对话' : String(t));

  // ── 应用内智能体（docs/224）：不新建、不硬编码，问平台「我这个账号能用哪个智能体」。 ──
  if (p === '/api/agents' && method === 'GET') {
    const r = await sdk(s.token, '/sdk/v1/embed/agents');
    if (r.status !== 200 || !r.data?.ok) return chatFail(r);
    return json(res, 200, r.data);
  }

  if (p === '/api/chat/sessions' && method === 'GET') {
    const r = await sdk(s.token, '/sdk/v1/embed/chat');
    if (r.status !== 200 || !r.data?.ok) return chatFail(r);
    return json(res, 200, {
      sessions: [{ id: r.data.chat_jid, title: chatTitle(r.data.title), agent_id: r.data.agent_kind || 'engine', created_at: null, updated_at: null }],
    });
  }
  if (p === '/api/chat/sessions' && method === 'POST') {
    const r = await sdk(s.token, '/sdk/v1/embed/chat');
    if (r.status !== 200 || !r.data?.ok) return chatFail(r);
    return json(res, 200, { id: r.data.chat_jid, title: chatTitle(r.data.title) });
  }
  let cm;
  if ((cm = /^\/api\/chat\/([^/]+)\/messages$/.exec(p)) && method === 'GET') {
    const r = await sdk(s.token, '/sdk/v1/embed/chat/messages?limit=60');
    if (r.status !== 200 || !r.data?.ok) return chatFail(r);
    return json(res, 200, {
      messages: (r.data.messages || [])
        .map((x) => ({ role: x.role, content: x.content, created_at: x.created_at }))
        .sort((a, b) => String(a.created_at || '').localeCompare(String(b.created_at || ''))),
    });
  }
  if ((cm = /^\/api\/chat\/([^/]+)\/messages$/.exec(p)) && method === 'POST') {
    const b = await body();
    const input = String(b.content || '').trim();
    if (!input) return json(res, 400, { error: '写点东西再发送' });
    const r = await sdk(s.token, '/sdk/v1/embed/chat/messages', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: input }),
    });
    if (r.status !== 200 || !r.data?.ok) return chatFail(r);
    return json(res, 200, { user: input, assistant: r.data.assistant?.content || '' });
  }
  if ((cm = /^\/api\/chat\/([^/]+)$/.exec(p)) && method === 'DELETE') {
    return json(res, 400, { error: '这是平台工作台会话，不能在应用内删除' });
  }
  return json(res, 404, { error: 'not_found' });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', PUBLIC_URL);
  const p = url.pathname;

  if (p === '/health' && req.method === 'GET') return json(res, 200, { ok: true, app: 'social-growth' });
  if (p === '/auth/start') {
    const target = `${platformFor(req)}/sdk/v1/authorize?app_id=${encodeURIComponent(APP_ID)}&redirect_uri=${encodeURIComponent(reqOrigin(req) + '/auth/callback')}`;
    res.writeHead(302, { location: target, 'cache-control': 'no-store' }); return res.end();
  }
  if (p === '/auth/callback') {
    const code = url.searchParams.get('weave_code') || '';
    if (!code) { res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' }); return res.end('缺 weave_code'); }
    // 服务端换票走内网服务名（PLATFORM_BASE）：浏览器 Host 是 127.0.0.1:8787，
    // 在容器里 fetch 它等于访问应用自己，表现为 network_error。浏览器跳转才用 platformFor(req)。
    const r = await fetch(`${PLATFORM}/sdk/v1/embed/token`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ app_id: APP_ID, code, app_secret: APP_SECRET }),
    }).catch(() => null);
    const data = r ? await r.json().catch(() => ({})) : {};
    if (!r || !r.ok || !data.token) {
      res.writeHead(400, { 'content-type': 'text/html; charset=utf-8' });
      return res.end(`<meta charset="utf-8"><p>换票失败：${data.code || 'network_error'} — ${data.reason || ''}</p><p><a href="${appPrefix(req)}/auth/start">重试</a></p>`);
    }
    const sid = randomUUID();
    sessions.set(sid, { token: data.token, expiresAt: Date.now() + Math.max(30, (data.expires_in || 300) - 10) * 1000,
      orgId: data.org_id, userId: data.user_id || data.userId || 'unknown' });
    res.writeHead(302, { location: `${appPrefix(req)}/`, 'set-cookie': `sg_sid=${sid}; Path=/; HttpOnly; SameSite=Lax; Max-Age=1800`, 'cache-control': 'no-store' });
    return res.end();
  }
  // 221 S4：MCP 端点。身份来自平台反代签名头，不走 sg_sid 会话。
  // 直连 8903/mcp 没有签名 → 401，工具调用无法绕过组织门禁。
  if (p === '/mcp' && req.method === 'POST') {
    const ident = verifyPlatformHeaders(req.headers);
    if (!ident) return json(res, 401, { jsonrpc: '2.0', error: { code: -32001, message: 'invalid_platform_signature' } });
    let raw = '';
    for await (const chunk of req) raw += chunk;
    let rpc;
    try { rpc = JSON.parse(raw || '{}'); } catch { rpc = {}; }
    const out = handleMcpRpc(rpc, { db, userId: ident.userId, POST_COLS, now });
    return json(res, 200, out);
  }
  if (p === '/logout') {
    sessions.delete(cookie(req, 'sg_sid'));
    res.writeHead(302, { location: `${appPrefix(req)}/`, 'set-cookie': 'sg_sid=; Path=/; Max-Age=0' }); return res.end();
  }
  if (p.startsWith('/api/')) {
    const s = session(req);
    if (!s) return json(res, 401, { ok: false, code: 'relogin', reason: '会话不存在或已过期，请从工作台重新进入' });
    try { return await handleApi(req, res, p, url, s); }
    catch (e) { return json(res, 500, { error: String(e?.message || e) }); }
  }
  // 静态文件（Vite 产物在 public/assets/*、public/fonts/*；防目录穿越）
  {
    const safe = p === '/' ? '/index.html' : p;
    // 允许多段路径，但每段只能是安全字符，且禁止 .. 与绝对路径逃逸
    if (/^\/(?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+$/.test(safe) && !safe.includes('..')) {
      const file = path.join(HERE, 'public', safe);
      if (file.startsWith(path.join(HERE, 'public')) && fs.existsSync(file) && fs.statSync(file).isFile()) {
        const ext = path.extname(file).toLowerCase();
        const types = {
          '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
          '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
          '.woff2': 'font/woff2', '.woff': 'font/woff', '.ico': 'image/x-icon',
        };
        const type = types[ext] || 'application/octet-stream';
        const charset = /^(text\/|application\/json)/.test(type) ? '; charset=utf-8' : '';
        res.writeHead(200, { 'content-type': type + charset, 'cache-control': 'no-store' });
        return res.end(fs.readFileSync(file));
      }
    }
  }
  // SPA 回退：页面路由（/social/posts/:id 等）刷新时返回 index.html，由 React Router 接管。
  // 只回退 GET 且 Accept 含 text/html 的请求；API / 静态资源缺失仍返回 JSON 404。
  if (req.method === 'GET' && String(req.headers.accept || '').includes('text/html')) {
    const indexFile = path.join(HERE, 'public', 'index.html');
    if (fs.existsSync(indexFile)) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      return res.end(fs.readFileSync(indexFile));
    }
  }
  return json(res, 404, { error: 'not_found' });
});

server.listen(PORT, () => console.log(`社媒运营独立应用已启动 :${PORT}  平台=${PLATFORM}  回调=${PUBLIC_URL}/auth/callback`));
