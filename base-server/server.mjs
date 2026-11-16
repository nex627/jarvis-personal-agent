/**
 * 本地 DEV 智能底座 · 单进程服务
 *
 *   node base-server/server.mjs           # 默认 127.0.0.1:8787
 *   PORT=8791 node base-server/server.mjs
 *
 * 只有这一份进程：静态管理平台 + /admin/v1/*（底座自用） + /base-sdk/v1/*（产品契约）
 * 契约见 架构与迁移设计.md §13/§14，错误码见 §15。
 * 不引入任何第三方依赖（本机 node_modules 安装极慢；Node 24 自带 node:sqlite）。
 */
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { db, now, uid, one, all, run, balanceOf, visible, readableResource, parseJson } from './db.mjs';
import { callModel, modelStatus } from './model.mjs';
import * as billing from './billing.mjs';
import * as consoleAuth from './console.mjs';
import * as orgs from './orgs.mjs';
import * as embed from './embed.mjs';
import * as weave from './weave.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CONSOLE = path.join(root, 'console');
const PORT = Number(process.env.PORT || 8787);
// 默认只监听本机；容器内由 compose 显式设 HOST=0.0.0.0，端口仍只映射到 127.0.0.1
const HOST = process.env.HOST || '127.0.0.1';
const API = '/base-sdk/v1';
const ADMIN = '/admin/v1';
// 后台（平台管理端）独立身份域：/console/v1/auth/* 与 /console/v1/overview
const CONSOLE_API = '/console/v1';

/** mock 底座三模式：normal / insufficient_credits / base_down */
let mode = process.env.MOCK_MODE || 'normal';
const sessions = new Map();
const balanceCache = new Map();           // 60 秒本地缓存，配额校验不查库

// 后台身份域建表（sql/m5-console.sql 的等价 DDL）。放在启动期而不是 entrypoint，
// 是为了让已有数据卷的旧实例升级后直接可用，不必手工跑迁移。
consoleAuth.ensureConsoleSchema();
// 组织 = 群组（sql/m6-org-groups.sql 的等价 DDL）：同样放在启动期，
// 让已有数据卷的实例升级后直接可用。
orgs.ensureOrgSchema();
// 接入方应用（sql/m7-apps.sql）：可嵌入 SDK 的凭证与票据表。
embed.ensureEmbedSchema();
// M8（sql/m8-weave.sql）：能力 / 服务 / 绑定 / 提案 / 审核 六张新表 + 补列。
// 必须排在 ensureEmbedSchema() 之后 —— app_service_bindings 引用 apps.id。
weave.ensureWeaveSchema();

// ---------------------------------------------------------------- helpers
function send(res, status, obj, headers = {}) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(body);
}
const ok = (res, obj, headers) => send(res, 200, obj, headers);
function fail(res, status, code, reason) {
  // 底座异常一律返回结构化对象，绝不抛异常让产品白屏（契约 §12-4 / §15）
  send(res, status, { ok: false, code, reason: reason || code });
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
function cookieOf(req, name) {
  const raw = req.headers.cookie || '';
  for (const part of raw.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return null;
}
function currentUser(req) {
  // ── 后台会话优先（2026-11-14 前后台分家）────────────────────────────────
  // 后台账号只可能来自 /console/v1/auth/login，cookie 也是独立的一枚
  // （base_console_sid），与前台 base_sid 互不兑换：后台账号进不了用户端，
  // 前台账号也读不到 /admin/v1。
  //
  // 解析出来的身份故意做成「和前台一样的 user 形状」（role=admin +
  // org_id），这样 adminRoutes / sdkRoutes 里那些 org_id 隔离的 SQL 一行不用改，
  // 权限边界仍由 SQL 上的 org_id 硬扛。
  const consoleSess = consoleAuth.consoleSessionOf(cookieOf(req, consoleAuth.CONSOLE_COOKIE));
  if (consoleSess) {
    const a = consoleSess.account;
    // 平台账号可以按请求头切组织（界面上是顶栏那个组织切换器）；
    // 组织管理员钉死在 org_scope，给了 header 也不认。
    let orgId = a.role === 'platform'
      ? String(req.headers['x-console-org'] || consoleSess.org_id || '').trim()
      : a.org_scope;
    const active = orgId && one("SELECT name FROM tenants WHERE name = ? AND status = 'active'", orgId);
    if (!active) {
      orgId = a.role === 'platform'
        ? (one("SELECT name FROM tenants WHERE status = 'active' ORDER BY created_at LIMIT 1")?.name || null)
        : orgId || null;
    }
    return {
      user_id: `console_${a.id}`,
      username: a.username,
      role: 'admin',
      team_id: null,
      avatar_id: null,
      org_id: orgId,
      console: true,
      console_role: a.role,
    };
  }

  const sid = cookieOf(req, 'base_sid');
  const sess = sid ? sessions.get(sid) || null : null;
  if (!sess) return null;

  // ── 组织像群组之后，会话不再钉死在一个组织上 ────────────────────────────
  // 一个人可能在多个组织里，角色各不相同（在 A 组是群主、在 B 组只是成员）。
  // 前端切组时带 X-Base-Org，这里按**成员关系**重算本次请求的 org 与组内角色。
  // 不是成员（或已被移出 / 组织已解散）就忽略这个头，继续用会话里的主组织 ——
  // 也就是说改 header 拿不到任何额外权限。
  const wantOrg = String(req.headers['x-base-org'] || '').trim();
  if (wantOrg && wantOrg !== sess.org_id) {
    const m = orgs.membershipOf(wantOrg, sess.user_id);
    if (m && m.status === 'active' && m.org_status === 'active') {
      return {
        ...sess,
        org_id: wantOrg,
        org_role: m.role,
        // owner 在管理接口上等同 admin：群主对群有全部管理权。
        role: m.role === 'owner' ? 'admin' : m.role,
      };
    }
  }
  return sess;
}
function requireUser(req, res) {
  const u = currentUser(req);
  if (!u) { fail(res, 401, 'unauthenticated', '请先登录（DEV 环境用 /dev/login）'); return null; }
  return u;
}
function cachedBalance(orgId, userId) {
  const key = `${orgId}:${userId}`;
  const hit = balanceCache.get(key);
  if (hit && Date.now() - hit.at < 60_000) return hit.value;
  const value = balanceOf(orgId, userId);
  balanceCache.set(key, { value, at: Date.now() });
  return value;
}
function invalidateBalance(orgId, userId) {
  balanceCache.delete(`${orgId}:${userId}`);
}

/** 写一条流水。amount 语义沿用契约：正=消耗，负=冲正；库里存的是对余额的影响值。 */
function writeLedger({ orgId, userId, refId, consumedBy, productId, amount, qty = 1, unit = 'call',
                       kind = 'usage', rootRefId = null, parentRefId = null, note = null }) {
  const impact = -Number(amount);         // 消耗 1 → 存 -1；冲正 -1 → 存 +1
  const id = uid('led');
  run(`INSERT INTO ledger
       (id, ref_id, root_ref_id, parent_ref_id, org_id, charged_to, consumed_by,
        product_id, amount, unit, qty, kind, note, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    id, refId, rootRefId, parentRefId, orgId, userId, consumedBy, productId,
    impact, unit, qty, kind, note, now());
  invalidateBalance(orgId, userId);
  return id;
}

/**
 * 智能体调用核心：/agent 与 /avatar/dispatch 共用同一段实现。
 * 只返回结构化结果、不直接写 res —— 否则「直接调」和「分身转派」两条链路
 * 迟早会在配额、幂等、模型失败不扣钱这几点上漂移（契约 §13 / ADR-026）。
 * 计量口径不变：charged_to 从会话解出，模型失败写 model_calls.error 但不写 ledger。
 */
async function invokeAgent({ user, agent, input, refId, taskRef, parentRefId }) {
  const orgId = user.org_id;
  if (mode === 'insufficient_credits') {
    return { ok: false, status: 402, code: 'insufficient_credits', reason: '积分不足（DEV 模拟）' };
  }
  // 3 配额：60 秒本地缓存，不查库
  if (cachedBalance(orgId, user.user_id) < agent.price) {
    return { ok: false, status: 402, code: 'insufficient_credits', reason: '余额不足' };
  }
  const dup = one('SELECT id FROM ledger WHERE org_id = ? AND ref_id = ?', orgId, refId);
  if (dup) {
    return { ok: true, duplicate: true, payload: {
      ok: true, duplicate: true, ref_id: refId,
      credits: { balance: cachedBalance(orgId, user.user_id) },
    } };
  }

  // 4 调模型：唯一出口是 base-server/model.mjs，key 只在那一个文件里出现。
  //   提示词优先取 agent_profiles，其次 resources.summary；流程编排归产品侧，底座不越界。
  const profile = one('SELECT prompt FROM agent_profiles WHERE resource_id = ?', agent.id); // org_id 已由 resources 层校验
  let modelResult;
  try {
    modelResult = await callModel({
      system: profile?.prompt || agent.summary || `服务于产品 ${agent.product_id || '通用'}`,
      input: input ?? {},
      agentName: agent.name,
    });
  } catch (e) {
    // 模型没跑成 = 底座自身失败：结构化返回，且不记积分（没消耗就不该扣钱）。
    // 与 /usage 区分：/usage 是产品主动报账，成功即扣、不因业务结果回滚。
    const st = modelStatus();
    run(`INSERT INTO model_calls
         (id, ref_id, org_id, charged_to, agent_id, model, provider,
          latency_ms, status, error_code, created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      uid('mc'), refId, orgId, user.user_id, agent.id, st.model, st.provider,
      0, 'error', e.code || 'model_unavailable', now());
    return { ok: false, status: e.status || 503, code: e.code || 'model_unavailable',
             reason: e.reason || '模型调用失败' };
  }

  // 模型输出必须落成结构化 JSON；解析失败也要兜住，不能让产品侧拿到一段自然语言
  let result;
  try { result = JSON.parse(modelResult.text); }
  catch { result = { status: 'completed', text: modelResult.text }; }

  const output = {
    status: 'completed',
    agent: agent.name,
    action: input && typeof input === 'object' ? Object.keys(input) : [],
    payload: input ?? null,
    result,
    prompt_source: profile ? 'agent_profiles' : 'resources.summary',
    model: modelResult.model,
    provider: modelResult.provider,
    tokens: modelResult.usage,
    latency_ms: modelResult.latency_ms,
  };
  if (modelResult.provider === 'mock') {
    output.dev_note = '本地 mock：未调用真实模型，返回结构化 JSON 而非自然语言';
  }

  // 5 计量：token 明细进 M1 遥测表，积分进 ledger，两张表都只追加。
  //   生产环境这两步应异步入队并放进同一事务；本地 DEV 同步写以便立刻查账。
  run(`INSERT INTO model_calls
       (id, ref_id, org_id, charged_to, agent_id, model, provider,
        prompt_tokens, completion_tokens, total_tokens, latency_ms, status, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    uid('mc'), refId, orgId, user.user_id, agent.id, modelResult.model, modelResult.provider,
    modelResult.usage.prompt_tokens, modelResult.usage.completion_tokens,
    modelResult.usage.total_tokens, modelResult.latency_ms,
    modelResult.provider === 'mock' ? 'mock' : 'ok', now());

  // charged_to 由底座从会话解出，绝不接受产品传（冒烟会故意传错来验证）
  writeLedger({ orgId, userId: user.user_id, refId, consumedBy: agent.id,
                productId: agent.product_id || 'prod_platform', amount: agent.price,
                rootRefId: taskRef || refId, parentRefId: parentRefId || null,
                note: `调用 ${agent.name} · ${modelResult.model} · ${modelResult.usage.total_tokens} tokens` });

  return { ok: true, payload: {
    ok: true, ref_id: refId, output,
    usage: { amount: agent.price, unit: 'call', qty: 1, tokens: modelResult.usage.total_tokens },
    credits: { balance: cachedBalance(orgId, user.user_id) },
  } };
}

/** 分身调度链留痕：调用链每一跳都带 org / product / 耗时，出事一眼分责任（硬约束一 §3）。 */
function logDispatch({ refId, orgId, user, taskId, avatarId, agentId, productId,
                       status, errorCode, started }) {
  const id = uid('dr');
  run(`INSERT INTO dispatch_runs
       (id, ref_id, org_id, task_id, avatar_id, charged_to, agent_id, product_id,
        status, error_code, latency_ms, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    id, refId, orgId, taskId || null, avatarId, user.user_id, agentId, productId || null,
    status, errorCode || null, Date.now() - started, now());
  return id;
}

// ---------------------------------------------------------------- 智能层反向代理
//
// 上线形态下浏览器只访问一个 origin（base-server），但智能层的接口在
// happyclaw 引擎（另一个进程）。所以这里把 /api/* 与 /ws 原样转过去。
//
// 为什么不要求 nginx：单端口闭环能让「cookie 同源」这件事天然成立
// （happyclaw_session 与 base_sid 都挂在同一域名下），少一层配置就少一处
// 环境相关的坑。将来要上 nginx 也只是把它替换掉，接口契约不变。
const ENGINE_URL = (process.env.ENGINE_URL || '').trim();
const ENGINE = ENGINE_URL ? new URL(ENGINE_URL) : null;

function proxyToEngine(req, res) {
  const upstream = http.request({
    protocol: ENGINE.protocol,
    hostname: ENGINE.hostname,
    port: ENGINE.port || (ENGINE.protocol === 'https:' ? 443 : 80),
    path: req.url,
    method: req.method,
    headers: { ...req.headers, host: ENGINE.host },
  }, (up) => {
    res.writeHead(up.statusCode || 502, up.headers);
    up.pipe(res);
  });
  upstream.on('error', (err) => {
    if (!res.headersSent) fail(res, 502, 'engine_unavailable', `智能层引擎不可达：${err.message}`);
    else res.end();
  });
  req.pipe(upstream);
}

/** WebSocket 透传（智能层流式对话用）。不做协议解析，只做双向字节搬运。 */
function proxyUpgradeToEngine(req, socket, head) {
  if (!ENGINE) { socket.destroy(); return; }
  const up = net.connect(
    Number(ENGINE.port) || (ENGINE.protocol === 'https:' ? 443 : 80),
    ENGINE.hostname,
    () => {
      const lines = [`${req.method} ${req.url} HTTP/1.1`];
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        const name = req.rawHeaders[i];
        // Host 要改成引擎的，否则引擎按自己的 vhost 规则可能拒绝
        const value = name.toLowerCase() === 'host' ? ENGINE.host : req.rawHeaders[i + 1];
        lines.push(`${name}: ${value}`);
      }
      up.write(lines.join('\r\n') + '\r\n\r\n');
      if (head && head.length) up.write(head);
      socket.pipe(up);
      up.pipe(socket);
    },
  );
  up.on('error', () => socket.destroy());
  socket.on('error', () => up.destroy());
}

// ---------------------------------------------------------------- 静态资源
//
// 上线形态：基础底座**单端口**同时托管前端与接口。
// 这样浏览器视角只有一个 origin —— happyclaw 的登录 cookie（happyclaw_session）
// 和底座的会话 cookie（base_sid）天然同源，不需要反代做 cookie 透传，也不需要 CORS。
//
// 静态根优先级：
//   1) web/dist（构建产物，上线形态）—— 存在即为主站；
//   2) console/（DEV 演示壳，未构建前端时兜底，保证底座永远有页面可开）。
const WEB_DIST = process.env.WEB_DIST || path.join(root, 'web', 'dist');
const SPA_ROOT = fs.existsSync(path.join(WEB_DIST, 'index.html')) ? WEB_DIST : CONSOLE;
const IS_SPA = SPA_ROOT === WEB_DIST;

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
               '.mjs': 'text/javascript; charset=utf-8',
               '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
               '.map': 'application/json; charset=utf-8',
               '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
               '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
               '.webp': 'image/webp', '.gif': 'image/gif', '.avif': 'image/avif',
               '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf',
               '.otf': 'font/otf', '.wasm': 'application/wasm',
               '.txt': 'text/plain; charset=utf-8', '.webmanifest': 'application/manifest+json',
               '.mp3': 'audio/mpeg', '.mp4': 'video/mp4', '.pdf': 'application/pdf' };

function sendFile(res, file, headers = {}) {
  res.writeHead(200, {
    'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
    ...headers,
  });
  fs.createReadStream(file).pipe(res);
}

function serveStatic(req, res, pathname) {
  // 产品侧 SDK（/base-sdk/v1/base.js）始终由 console/ 提供，不随前端产物走
  if (pathname === API + '/base.js') {
    const sdk = path.join(CONSOLE, 'base.js');
    if (fs.existsSync(sdk)) { sendFile(res, sdk, { 'Cache-Control': 'no-store' }); return; }
    fail(res, 404, 'not_found', 'base.js');
    return;
  }

  // 可嵌入 SDK（/sdk/v1/embed.js）：外部产品「一行代码」引入的就是它。
  // 与 base.js 同样不随前端产物走，且必须 no-store —— 接入方缓存了旧版脚本，
  // 我们改协议他还在跑老代码，这种问题最难查。
  if (pathname === '/sdk/v1/embed.js') {
    const sdk = path.join(CONSOLE, 'embed.js');
    if (fs.existsSync(sdk)) {
      sendFile(res, sdk, {
        'Cache-Control': 'no-store',
        // 允许任意站点引用脚本：脚本本身不含任何密钥，凭证在 data-token 里
        'Access-Control-Allow-Origin': '*',
      });
      return;
    }
    fail(res, 404, 'not_found', 'embed.js');
    return;
  }

  let rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, '');
  const file = path.resolve(SPA_ROOT, rel);
  // 目录穿越防护：解析后必须仍在静态根内
  if (!file.startsWith(SPA_ROOT + path.sep) && file !== path.join(SPA_ROOT, 'index.html')) {
    fail(res, 403, 'forbidden', pathname);
    return;
  }

  if (fs.existsSync(file) && fs.statSync(file).isFile()) {
    // 带内容哈希的产物（vite 生成 assets/xxx-[hash].js）可长缓存；
    // 入口 HTML 必须不缓存，否则发版后用户拿到旧壳、引用已删除的旧 chunk。
    const hashed = /[-.][0-9a-zA-Z_]{8,}\.(js|css|woff2?|png|jpe?g|svg|webp)$/.test(rel);
    sendFile(res, file, {
      'Cache-Control': hashed ? 'public, max-age=31536000, immutable' : 'no-store',
    });
    return;
  }

  // SPA 路由回退：/admin/orgs、/chat 这类前端路由不是文件，交回 index.html 由 React Router 接管。
  if (IS_SPA && req.method === 'GET' && !path.extname(rel)) {
    sendFile(res, path.join(SPA_ROOT, 'index.html'), { 'Cache-Control': 'no-store' });
    return;
  }

  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('404');
}

// ---------------------------------------------------------------- DEV 专用（不进产品契约）
async function devRoutes(req, res, pathname) {
  if (pathname === '/dev/login' && req.method === 'POST') {
    const body = await readBody(req);
    const orgId = body.org_id || 'sanshi';
    const acc = one(`SELECT user_id, username, role, team_id, avatar_resource_id
                       FROM accounts
                      WHERE tenant = ? AND username = ? AND is_active = 1 /* org_id = tenant */`,
      orgId, body.username);
    if (!acc || !acc.user_id) { fail(res, 401, 'unauthenticated', '账号不存在或未初始化，先跑 seed-dev.mjs'); return true; }
    const sid = randomUUID();
    const user = {
      user_id: acc.user_id, username: acc.username, role: acc.role || 'member',
      team_id: acc.team_id || null, avatar_id: acc.avatar_resource_id || null, org_id: orgId,
    };
    sessions.set(sid, user);
    ok(res, { ok: true, user }, { 'Set-Cookie': `base_sid=${sid}; Path=/; HttpOnly; SameSite=Lax` });
    return true;
  }
  if (pathname === '/dev/logout' && req.method === 'POST') {
    const sid = cookieOf(req, 'base_sid');
    if (sid) sessions.delete(sid);
    ok(res, { ok: true }, { 'Set-Cookie': 'base_sid=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax' });
    return true;
  }
  if (pathname === '/dev/whoami') {
    ok(res, { user: currentUser(req), mode, model: modelStatus() });
    return true;
  }
  if (pathname === '/dev/mode') {
    if (req.method === 'POST') {
      const body = await readBody(req);
      if (!['normal', 'insufficient_credits', 'base_down'].includes(body.mode)) {
        fail(res, 400, 'bad_mode'); return true;
      }
      mode = body.mode;
    }
    ok(res, { mode });
    return true;
  }
  return false;
}

// ------------------------------------------- 会话兑换（方案 A：登录一次，两边都活）
//
// 背景：accounts 表**没有密码列** —— 底座不自己认证人，它信任「上游已认证的身份」。
// 所以登录动作只在 happyclaw 引擎做一次（/api/auth/login），成功后前端调本端点，
// 用引擎已认证的 username 换一张底座会话票据（base_sid cookie），业务层 /admin/v1 就有身份了。
//
// 安全边界（按部署阶段递进，不靠一张嘴说「内网」）：
//   1) 配了 BASE_EXCHANGE_KEY → 必须带 X-Base-Exchange-Key 且相等，否则 401；
//      适合「web 与底座不同源 / 公网可达」的部署。
//   2) 没配 → 只在 base-server 处于 DEV 模式（无 BASE_EXCHANGE_KEY）时放行，
//      启动日志会打警告；生产必须配 key。
//   3) 账号必须在 accounts 表且在册（is_active=1），否则 403 —— 不能让随便一个
//      字符串变成底座身份。
//
// 注意：sessions 仍是进程内存（重启失效）。对「管理后台」这个量级够用；
// 换成持久化 store 是后续项，不在本次范围。
async function sessionExchange(req, res) {
  const body = await readBody(req);
  let orgId = String(body.org_id || 'sanshi').trim();
  const username = String(body.username || '').trim();
  if (!orgId || !username) {
    fail(res, 400, 'bad_request', 'org_id 与 username 均为必填');
    return true;
  }

  // M4 身份映射：引擎组织 id → 底座租户名。
  // 前端登录时手里只有引擎的 org_id（形如 org_1794627191210_ca7c8f61），
  // 那是引擎的主键，不是底座租户名。不先映射就拿它当 tenant 去查/建，
  // 会凭空长出「accounts 里有、tenants 里没有」的孤儿租户 —— 这正是
  // 「组织管理」统计显示 0 而列表列出 8 个的根因。
  const mapped = one(
    'SELECT name FROM tenants WHERE engine_org_id = ? AND status = ? /* org_id 映射 */',
    orgId, 'active');
  if (mapped) orgId = mapped.name;

  // 兜底：只允许落在在册租户上。任何字符串都不该在底座凭空变成组织。
  if (!one("SELECT name FROM tenants WHERE name = ? AND status = 'active'", orgId)) {
    fail(res, 403, 'unknown_org', `组织 ${orgId} 未在底座在册，请先在「组织管理」登记后再登录`);
    return true;
  }

  const exchangeKey = process.env.BASE_EXCHANGE_KEY;
  if (exchangeKey) {
    if (String(req.headers['x-base-exchange-key'] || '') !== exchangeKey) {
      fail(res, 401, 'bad_exchange_key', 'X-Base-Exchange-Key 缺失或不匹配');
      return true;
    }
  } else if (process.env.BASE_TRUST_UPSTREAM === 'off') {
    // 显式关掉上游信任：连 DEV 免签也不允许，只能走 keyed 模式
    fail(res, 401, 'exchange_disabled', '未配置 BASE_EXCHANGE_KEY，且已禁用上游信任');
    return true;
  }

  let acc = one(
    `SELECT user_id, username, role, team_id, avatar_resource_id
       FROM accounts
      WHERE tenant = ? AND username = ? AND is_active = 1 /* org_id = tenant */`,
    orgId,
    username,
  );

  // 首次登录自动对齐（BASE_AUTO_PROVISION，默认开）：
  // 身份的真相源在 happyclaw 引擎（users 表），底座不该再要求人手工开通一遍。
  // 引擎里能登录的人，第一次进管理后台时在这里落一条底座账号（含分身 + 初始额度流水）。
  // 关掉的方式：BASE_AUTO_PROVISION=off（此时未开通的账号一律 403）。
  if (!acc && process.env.BASE_AUTO_PROVISION !== 'off') {
    const upstreamRole = String(body.role || '').toLowerCase();
    const role = upstreamRole === 'admin' ? 'admin' : 'member';
    try {
      createAccount(orgId, username, role, null);
      console.log(`[provision] 首次登录自动开通底座账号 ${orgId}/${username} (${role})`);
    } catch (err) {
      fail(res, 500, 'provision_failed', `自动开通账号失败：${err.message}`);
      return true;
    }
    acc = one(
      `SELECT user_id, username, role, team_id, avatar_resource_id
         FROM accounts
        WHERE tenant = ? AND username = ? AND is_active = 1 /* org_id = tenant */`,
      orgId,
      username,
    );
  }

  if (!acc || !acc.user_id) {
    fail(res, 403, 'account_not_provisioned', `底座没有账号 ${orgId}/${username}，先在「账号管理」开通`);
    return true;
  }

  // 角色对齐（2026-11-14）：身份的真相源是引擎 users.role，底座这份是投影。
  // 为什么要每次兑换都对齐：前台「组织管理」入口的开关就是 role=admin，
  // 如果底座里的角色停在开通那一刻，管理员被降级/升职后两侧就会打架
  // （菜单给了入口、接口 403，或者反过来）。
  // 只在 body 显式带了 role 时才动 —— 不带就沿用库里那份，不猜。
  const upstreamRole = String(body.role || '').toLowerCase();
  if (upstreamRole === 'admin' || upstreamRole === 'member' || upstreamRole === 'viewer') {
    // owner 是「这个组的创建者」这个事实，不由引擎角色推导。
    // 否则群主登录一次（引擎里他只是普通用户）就被降成 member，自己的群管不了。
    if (acc.role === 'owner') {
      // 保持原样
    } else if (upstreamRole !== acc.role) {
      run('UPDATE accounts SET role = ? WHERE tenant = ? AND user_id = ? /* org_id = tenant */',
        upstreamRole, orgId, acc.user_id);
      console.log(`[align] 角色对齐 ${orgId}/${username}: ${acc.role} → ${upstreamRole}`);
      acc.role = upstreamRole;
    }
  }

  const sid = randomUUID();
  const user = {
    user_id: acc.user_id,
    username: acc.username,
    // 管理接口只认「管不管得动」：owner 与 admin 等价；组内原始角色另存 org_role，
    // 前端按它决定显示「群主 / 管理员 / 成员」。
    role: acc.role === 'owner' ? 'admin' : (acc.role || 'member'),
    org_role: acc.role || 'member',
    team_id: acc.team_id || null,
    avatar_id: acc.avatar_resource_id || null,
    org_id: orgId,
  };
  sessions.set(sid, user);
  ok(res, { ok: true, user, trust: exchangeKey ? 'keyed' : 'dev-unkeyed' }, {
    'Set-Cookie': `base_sid=${sid}; Path=/; HttpOnly; SameSite=Lax`,
  });
  return true;
}

/** 建账号即自动分配分身 + 发初始额度（需求 §3）。
 *  界面没有「修改余额」入口：初始额度也是一条 append-only 流水。 */
function createAccount(orgId, username, role, teamId, opts = {}) {
  // 组织像群组之后，「同一个人」在不同组织里是同一份身份：user_id 复用，
  // 组内角色各自一份（accounts 一行 = 一段成员关系）。不传 userId 才新建。
  const userId = opts.userId || orgs.personIdOf(username) || uid('u');
  run(`INSERT INTO accounts
       (tenant, username, pw_hash, role, is_active, user_id, avatar_resource_id,
        team_id, register_status, joined_at, status, invited_by)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    orgId, username, null, role, 1, userId, null, teamId, 'active', now(),
    'active', opts.invitedBy || null);

  // 分身是本人待办的唯一汇聚点：所有任务都带 avatar_id
  const avatarId = uid('res_avatar');
  run(`INSERT INTO resources
       (id, org_id, type, product_id, owner_id, name, summary, visibility, price, origin, status, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    avatarId, orgId, 'avatar', null, userId, `${username} 的分身`,
    '本人专属：接活、派活、待办汇聚', 'private', 0, 'internal', 'active', now());
  run('UPDATE accounts SET avatar_resource_id = ? WHERE tenant = ? AND user_id = ? /* org_id = tenant */',
    avatarId, orgId, userId);

  // consumed_by 指向本组织内刚创建的分身，避免跨组织引用
  run(`INSERT INTO ledger
       (id, ref_id, org_id, charged_to, consumed_by, product_id, amount, unit, qty, kind, note, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    uid('led'), `grant:${orgId}:${userId}`, orgId, userId, avatarId, 'prod_platform',
    100, 'point', 1, 'grant', 'DEV 初始额度', now());
  invalidateBalance(orgId, userId);
  return { user_id: userId, avatar_id: avatarId, role };
}

// ---------------------------------------------------------------- 后台身份域（/console/v1）
//
// 这一组端点是**后台自己的登录口**，与前台（引擎 /api/auth/login）没有任何关系：
//   · 前台账号 = happyclaw users；后台账号 = console_accounts
//   · 前台 cookie = base_sid（兑换来的）；后台 cookie = base_console_sid（密码换来的）
// 分开的理由见 base-server/console.mjs 顶部注释。
async function consoleRoutes(req, res, pathname) {
  const m = req.method;

  // 登录：用户名 + 密码 → base_console_sid
  if (pathname === CONSOLE_API + '/auth/login' && m === 'POST') {
    const b = await readBody(req);
    const username = String(b.username || '').trim();
    const password = String(b.password || '');
    if (!username || !password) {
      fail(res, 400, 'bad_request', '用户名与密码均为必填');
      return true;
    }
    const throttleKey = consoleAuth.consoleThrottleKey(req.socket.remoteAddress, username);
    if (consoleAuth.isConsoleLocked(throttleKey)) {
      fail(res, 429, 'too_many_attempts', '尝试次数过多，请 5 分钟后再试');
      return true;
    }
    const acc = consoleAuth.findConsoleAccount(username);
    const pwOk = !!acc && consoleAuth.verifyPassword(password, acc.pw_hash);
    if (!acc || !pwOk) {
      consoleAuth.noteConsoleFailure(throttleKey);
      // 不区分「账号不存在」与「密码错误」，避免探测后台账号
      fail(res, 401, 'bad_credentials', '账号或密码不正确');
      return true;
    }
    consoleAuth.clearConsoleFailures(throttleKey);

    // 密码对上了，才谈得上「你能不能进」——顺序很重要：
    // 先验密码再谈角色，否则组织管理员拿对自己的密码来试，只会被告知
    // 「账号或密码不正确」，他会以为密码错了，一直重试。
    if (acc.status !== 'active') {
      fail(res, 403, 'account_disabled', '该后台账号已停用，请联系平台运营');
      return true;
    }

    // 后台只收平台运营（2026-11-14，第二轮修正）。
    // 组织管理员属于**前台**用户：他们在用户端里管自己组织的人和额度，
    // 不需要也不应该再拿一个后台账号。这条既挡住误用，也让「后台」这个
    // 概念保持干净 —— 进得来这里的，就是能看见所有客户组织的人。
    if (acc.role !== 'platform') {
      fail(res, 403, 'platform_only',
        '后台只对平台运营开放；组织管理员请从用户端登录（/login）');
      return true;
    }

    const orgs = consoleAuth.orgsOfConsoleAccount(acc);
    const orgId = acc.role === 'platform'
      ? (String(b.org_id || '').trim() || orgs[0]?.org_id || null)
      : acc.org_scope;
    const sid = consoleAuth.createConsoleSession(acc.id, orgId);
    consoleAuth.touchConsoleLogin(acc.id);
    ok(res, {
      ok: true,
      account: {
        id: acc.id, username: acc.username, display_name: acc.display_name,
        role: acc.role, org_scope: acc.org_scope,
      },
      orgs,
      current_org: orgId,
    }, { 'Set-Cookie': consoleAuth.consoleSessionCookie(sid) });
    return true;
  }

  if (pathname === CONSOLE_API + '/auth/logout' && m === 'POST') {
    consoleAuth.destroyConsoleSession(cookieOf(req, consoleAuth.CONSOLE_COOKIE));
    ok(res, { ok: true }, { 'Set-Cookie': consoleAuth.consoleClearCookie() });
    return true;
  }

  if (pathname === CONSOLE_API + '/auth/me' && m === 'GET') {
    const s = consoleAuth.consoleSessionOf(cookieOf(req, consoleAuth.CONSOLE_COOKIE));
    if (!s) { fail(res, 401, 'console_unauthenticated', '后台未登录'); return true; }
    const user = currentUser(req);
    ok(res, {
      ok: true,
      account: s.account,
      orgs: consoleAuth.orgsOfConsoleAccount(s.account),
      current_org: user?.org_id || null,
    });
    return true;
  }

  // 自助改密：后台账号自己管自己的口令，不经过平台超管
  if (pathname === CONSOLE_API + '/auth/password' && m === 'POST') {
    const s = consoleAuth.consoleSessionOf(cookieOf(req, consoleAuth.CONSOLE_COOKIE));
    if (!s) { fail(res, 401, 'console_unauthenticated', '后台未登录'); return true; }
    const b = await readBody(req);
    const current = String(b.current_password || '');
    const next = String(b.new_password || '');
    if (next.length < 8) { fail(res, 400, 'weak_password', '新密码至少 8 位'); return true; }
    const acc = consoleAuth.findConsoleAccount(s.account.username);
    if (!acc || !consoleAuth.verifyPassword(current, acc.pw_hash)) {
      fail(res, 403, 'bad_password', '当前密码不正确');
      return true;
    }
    consoleAuth.setConsolePassword(acc.id, next);
    ok(res, { ok: true });
    return true;
  }

  if (pathname === CONSOLE_API + '/orgs' && m === 'GET') {
    const s = consoleAuth.consoleSessionOf(cookieOf(req, consoleAuth.CONSOLE_COOKIE));
    if (!s) { fail(res, 401, 'console_unauthenticated', '后台未登录'); return true; }
    if (s.account.role !== 'platform') {
      ok(res, { ok: true, items: consoleAuth.orgsOfConsoleAccount(s.account) });
      return true;
    }
    // 平台视角看全部：审核状态、加入方式、人数，都要能一眼看到（否则没法治理）
    ok(res, { ok: true, items: all(
      `SELECT t.name AS org_id, t.display_name, t.status, t.created_at,
              t.join_policy, t.review_status, t.created_by, t.review_note,
              t.dissolved_at, t.dissolve_reason,
              (SELECT COUNT(*) FROM accounts a WHERE a.tenant = t.name AND a.status = 'active') AS members
         FROM tenants t ORDER BY t.created_at`) });
    return true;
  }

  // ── 平台治理：审核 / 解散组织 ──────────────────────────────────────────
  // 「自由创建」的对价是平台能事后治理：组织建完立刻可用，但会进审核队列；
  // 驳回不解散（人还能用，只是被标记），解散才是停掉整个群。
  const reviewMatch = pathname.match(/^\/console\/v1\/orgs\/([^/]+)\/review$/);
  if (reviewMatch && m === 'POST') {
    const s = consoleAuth.consoleSessionOf(cookieOf(req, consoleAuth.CONSOLE_COOKIE));
    if (!s) { fail(res, 401, 'console_unauthenticated', '后台未登录'); return true; }
    if (s.account.role !== 'platform') { fail(res, 403, 'forbidden', '只有平台运营可以审核组织'); return true; }
    const org = orgs.getOrg(reviewMatch[1]);
    if (!org) { fail(res, 404, 'org_not_found'); return true; }
    const b = await readBody(req);
    if (b.decision !== 'approve' && b.decision !== 'reject') {
      fail(res, 400, 'bad_decision', 'decision 只支持 approve / reject'); return true;
    }
    ok(res, { ok: true, org: orgs.reviewOrg(org.org_id, b.decision, b.note, s.account.username) });
    return true;
  }
  const dissolveMatch = pathname.match(/^\/console\/v1\/orgs\/([^/]+)\/dissolve$/);
  if (dissolveMatch && m === 'POST') {
    const s = consoleAuth.consoleSessionOf(cookieOf(req, consoleAuth.CONSOLE_COOKIE));
    if (!s) { fail(res, 401, 'console_unauthenticated', '后台未登录'); return true; }
    if (s.account.role !== 'platform') { fail(res, 403, 'forbidden', '只有平台运营可以解散组织'); return true; }
    const org = orgs.getOrg(dissolveMatch[1]);
    if (!org) { fail(res, 404, 'org_not_found'); return true; }
    if (org.status === 'dissolved') { fail(res, 409, 'already_dissolved', '该组织已解散'); return true; }
    const b = await readBody(req);
    ok(res, { ok: true, org: orgs.dissolveOrg(org.org_id, b.reason, s.account.username) });
    return true;
  }

  // ── 后台账号管理（只有平台运营能看/能加）────────────────────────────────
  // 客户组织管理员看不到这一组：后台账号是「谁能进管理端」的名单，属于平台侧。
  const consoleSession = () => consoleAuth.consoleSessionOf(cookieOf(req, consoleAuth.CONSOLE_COOKIE));
  const platformOnly = (sess, res2) => {
    if (sess.account.role === 'platform') return true;
    fail(res2, 403, 'forbidden', '只有平台运营账号可以管理后台账号');
    return false;
  };

  if (pathname === CONSOLE_API + '/accounts' && m === 'GET') {
    const s = consoleSession();
    if (!s) { fail(res, 401, 'console_unauthenticated', '后台未登录'); return true; }
    if (!platformOnly(s, res)) return true;
    ok(res, { ok: true, items: consoleAuth.listConsoleAccounts() });
    return true;
  }
  if (pathname === CONSOLE_API + '/accounts' && m === 'POST') {
    const s = consoleSession();
    if (!s) { fail(res, 401, 'console_unauthenticated', '后台未登录'); return true; }
    if (!platformOnly(s, res)) return true;
    const b = await readBody(req);
    const username = String(b.username || '').trim();
    const password = String(b.password || '');
    if (!/^[a-z0-9_.-]{3,32}$/i.test(username)) {
      fail(res, 400, 'bad_username', '用户名 3-32 位，允许字母/数字/下划线/点/连字符');
      return true;
    }
    if (password.length < 8) { fail(res, 400, 'weak_password', '密码至少 8 位'); return true; }
    if (consoleAuth.findConsoleAccount(username)) {
      fail(res, 409, 'duplicate', '该后台账号已存在'); return true;
    }
    // 2026-11-14 第二轮：后台账号只可能是平台运营。
    // 组织管理员走前台（他们本身就是引擎里的 role=admin 用户），
    // 这里不再提供「组织管理员」这个选项 —— 那种账号连登录都会被拒。
    const role = 'platform';
    const id = consoleAuth.createConsoleAccount({
      username, password,
      displayName: String(b.display_name || '').trim() || username,
      role,
      orgScope: null,
    });
    ok(res, { ok: true, id });
    return true;
  }
  const consoleAccMatch = pathname.match(/^\/console\/v1\/accounts\/([^/]+)$/);
  if (consoleAccMatch && m === 'PATCH') {
    const s = consoleSession();
    if (!s) { fail(res, 401, 'console_unauthenticated', '后台未登录'); return true; }
    if (!platformOnly(s, res)) return true;
    const b = await readBody(req);
    const target = one('SELECT id, role FROM console_accounts WHERE id = ?', consoleAccMatch[1]);
    if (!target) { fail(res, 404, 'not_found', '后台账号不存在'); return true; }
    // 不许把自己停用/降级，否则平台会失联
    if (target.id === s.account.id && (b.status === 'disabled' || b.role === 'org_admin')) {
      fail(res, 400, 'self_lockout', '不能停用或降级当前登录的账号'); return true;
    }
    if (b.password) {
      if (String(b.password).length < 8) { fail(res, 400, 'weak_password', '密码至少 8 位'); return true; }
      consoleAuth.setConsolePassword(target.id, String(b.password));
    }
    if (b.status) {
      run('UPDATE console_accounts SET status = ? WHERE id = ?',
        b.status === 'disabled' ? 'disabled' : 'active', target.id);
    }
    if (b.display_name !== undefined) {
      run('UPDATE console_accounts SET display_name = ? WHERE id = ?', String(b.display_name) || '', target.id);
    }
    if (b.status === 'disabled') {
      run('DELETE FROM console_sessions WHERE account_id = ?', target.id);
    }
    ok(res, { ok: true });
    return true;
  }

  // 平台总览：跨组织视角，只有后台看得到（前台 /admin/v1/overview 仍是单组织口径）
  if (pathname === CONSOLE_API + '/overview' && m === 'GET') {
    const s = consoleAuth.consoleSessionOf(cookieOf(req, consoleAuth.CONSOLE_COOKIE));
    if (!s) { fail(res, 401, 'console_unauthenticated', '后台未登录'); return true; }
    const scope = s.account.role === 'platform' ? null : s.account.org_scope;
    const orgs = all(
      `SELECT t.name AS org_id, t.display_name, t.status, t.created_at,
              (SELECT COUNT(*) FROM accounts a WHERE a.tenant = t.name) AS accounts,
              (SELECT COUNT(*) FROM resources r WHERE r.org_id = t.name AND r.status = 'active') AS resources,
              (SELECT COUNT(*) FROM tasks k WHERE k.org_id = t.name) AS tasks,
              (SELECT COALESCE(SUM(l.amount), 0) FROM ledger l WHERE l.org_id = t.name) AS credits
         FROM tenants t
        WHERE t.status = 'active' ${scope ? 'AND t.name = ?' : ''}
        ORDER BY t.display_name`,
      ...(scope ? [scope] : []),
    );
    const sum = (key) => orgs.reduce((n, o) => n + Number(o[key] || 0), 0);
    ok(res, {
      ok: true,
      scope: scope || 'platform',
      counts: {
        orgs: orgs.length,
        accounts: sum('accounts'),
        resources: sum('resources'),
        tasks: sum('tasks'),
        credits: sum('credits'),
        console_accounts: one('SELECT COUNT(*) AS n FROM console_accounts WHERE status = ?', 'active').n,
        model_calls: one('SELECT COUNT(*) AS n FROM model_calls').n,
      },
      orgs,
    });
    return true;
  }

  return false;
}

// ---------------------------------------------------------------- 组织（群组）
//
// 模型（2026-11-14 第三轮修正，见 base-server/orgs.mjs 顶部）：
//   人 → 一个身份，可以属于 0..N 个组织；组织 → 群组，谁都能建、能邀请、能申请。
//   组内角色 owner/admin/member/viewer 是**关系属性**，不是人的层级。
//   平台只做治理（审核 / 解散），日常管理归群主。
//
// 这一组端点对**任何已登录的前台用户**开放（包括还没有组织的人）——
// 「自由创建、加入」的前提就是它不能要求你先是个管理员。
async function groupRoutes(req, res, pathname, user) {
  const m = req.method;
  const P = API + '/orgs';

  const memberOf = (orgId) => orgs.membershipOf(orgId, user.user_id);
  const canManage = (orgId) => {
    if (user.console_role === 'platform') return true;
    const mm = memberOf(orgId);
    return !!mm && mm.status === 'active' && mm.org_status === 'active'
      && orgs.ORG_ADMIN_ROLES.has(mm.role);
  };
  const denyManage = (orgId) => {
    const mm = memberOf(orgId);
    if (!mm) fail(res, 403, 'not_a_member', '你不在这个组织里');
    else if (mm.status !== 'active') fail(res, 403, 'member_not_active', '你的成员身份不在启用状态');
    else fail(res, 403, 'org_admin_required', '只有群主 / 管理员可以管理这个组织');
  };

  // ── 我的组织 ────────────────────────────────────────────────────────────
  if (pathname === API + '/my-orgs' && m === 'GET') {
    const items = orgs.listMyOrgs(user.user_id).map((o) => ({
      ...o,
      is_admin: orgs.ORG_ADMIN_ROLES.has(o.role),
    }));
    ok(res, { ok: true, items });
    return true;
  }

  // ── 建组织（建群）──────────────────────────────────────────────────────
  if (pathname === P && m === 'POST') {
    const b = await readBody(req);
    let orgId = String(b.org_id || '').trim().toLowerCase();
    if (!orgId) orgId = `g_${randomUUID().slice(0, 8)}`;
    if (!/^[a-z0-9_-]{2,32}$/.test(orgId)) {
      fail(res, 400, 'bad_org_id', '组织标识只允许小写字母/数字/_-'); return true;
    }
    if (!orgs.orgSlugFree(orgId)) {
      fail(res, 409, 'duplicate', '这个组织标识已被占用'); return true;
    }
    const displayName = String(b.display_name || '').trim();
    if (!displayName) { fail(res, 400, 'missing_name', '组织名称必填'); return true; }

    const org = orgs.insertOrg({
      orgId,
      displayName,
      description: b.description,
      joinPolicy: b.join_policy,
      createdBy: user.username,
      // 自由创建 ≠ 无人管：建完即可用，同时进平台的审核队列。
      // 平台驳回或解散是**事后**的治理动作，不该卡住人先用起来。
      reviewStatus: 'pending',
    });
    // 建的人就是群主。user_id 复用本人 —— 换组不换身份，账本和待办才串得上。
    createAccount(orgId, user.username, 'owner', null, { userId: user.user_id });
    ok(res, { ok: true, org, role: 'owner' });
    return true;
  }

  // ── 用邀请码加入 ───────────────────────────────────────────────────────
  if (pathname === P + '/join' && m === 'POST') {
    const b = await readBody(req);
    const checked = orgs.inviteUsable(b.code);
    if (checked.error) {
      const msg = {
        invite_not_found: '邀请码不存在',
        invite_revoked: '邀请码已被撤销',
        invite_used_up: '邀请码已用完',
        invite_expired: '邀请码已过期',
        org_unavailable: '组织已解散或不可用',
      }[checked.error];
      fail(res, 400, checked.error, msg);
      return true;
    }
    const { invite, org } = checked;
    const exist = memberOf(org.org_id);
    if (exist && exist.status === 'active') {
      fail(res, 409, 'already_member', '你已经是这个组织的成员'); return true;
    }
    if (exist) {
      // 曾经退出 / 被停用：恢复成员身份，角色按新邀请走
      orgs.setMemberStatus(org.org_id, user.user_id, 'active');
      orgs.setMemberRole(org.org_id, user.user_id, invite.role);
    } else {
      createAccount(org.org_id, user.username, invite.role, null,
        { userId: user.user_id, invitedBy: invite.created_by });
    }
    orgs.consumeInvite(invite.code);
    ok(res, { ok: true, org_id: org.org_id, role: invite.role });
    return true;
  }

  // ── 申请 / 直接加入 ────────────────────────────────────────────────────
  const applyMatch = pathname.match(/^\/base-sdk\/v1\/orgs\/([^/]+)\/apply$/);
  if (applyMatch && m === 'POST') {
    const orgId = applyMatch[1];
    const org = orgs.getOrg(orgId);
    if (!org || org.status !== 'active') { fail(res, 404, 'org_not_found'); return true; }
    const exist = memberOf(orgId);
    if (exist && exist.status === 'active') { fail(res, 409, 'already_member', '你已经是这个组织的成员'); return true; }
    if (exist && exist.status === 'suspended') { fail(res, 403, 'member_suspended', '你已被该组织停用，请联系群主'); return true; }

    const b = await readBody(req);
    if (org.join_policy === 'invite') {
      fail(res, 403, 'invite_only', '该组织只接受邀请加入，请向群主索取邀请码');
      return true;
    }
    if (org.join_policy === 'open') {
      if (exist) orgs.setMemberStatus(orgId, user.user_id, 'active');
      else createAccount(orgId, user.username, 'member', null, { userId: user.user_id });
      ok(res, { ok: true, org_id: orgId, role: 'member', joined: true });
      return true;
    }
    // apply：进审批队列，群主在「申请」里处理
    if (orgs.pendingRequestOf(orgId, user.user_id)) {
      ok(res, { ok: true, org_id: orgId, pending: true, duplicate: true });
      return true;
    }
    const r = orgs.createJoinRequest({ orgId, userId: user.user_id, username: user.username, note: b.note });
    ok(res, { ok: true, org_id: orgId, request_id: r.id, pending: true });
    return true;
  }

  const leaveMatch = pathname.match(/^\/base-sdk\/v1\/orgs\/([^/]+)\/leave$/);
  if (leaveMatch && m === 'POST') {
    const orgId = leaveMatch[1];
    const mm = memberOf(orgId);
    if (!mm) { fail(res, 404, 'not_a_member'); return true; }
    if (mm.role === 'owner') {
      // 群主退出 = 群没人负责。要么先把别人升成 owner，要么让平台解散。
      fail(res, 409, 'owner_must_transfer', '群主不能直接退出：请先把一位成员设为群主，或申请平台解散');
      return true;
    }
    orgs.setMemberStatus(orgId, user.user_id, 'left');
    ok(res, { ok: true });
    return true;
  }

  // ── 组织详情 / 设置（群主）──────────────────────────────────────────────
  const orgMatch = pathname.match(/^\/base-sdk\/v1\/orgs\/([^/]+)$/);
  if (orgMatch && m === 'GET') {
    const orgId = orgMatch[1];
    const mm = memberOf(orgId);
    if (!mm) { fail(res, 403, 'not_a_member'); return true; }
    ok(res, { ok: true, org: orgs.getOrg(orgId), me: { role: mm.role, status: mm.status } });
    return true;
  }
  if (orgMatch && m === 'PATCH') {
    const orgId = orgMatch[1];
    if (!canManage(orgId)) { denyManage(orgId); return true; }
    const b = await readBody(req);
    const org = orgs.updateOrg(orgId, {
      displayName: b.display_name,
      description: b.description,
      joinPolicy: b.join_policy,
    });
    ok(res, { ok: true, org });
    return true;
  }

  // ── 成员 ────────────────────────────────────────────────────────────────
  const membersMatch = pathname.match(/^\/base-sdk\/v1\/orgs\/([^/]+)\/members$/);
  if (membersMatch && m === 'GET') {
    const orgId = membersMatch[1];
    if (!canManage(orgId)) { denyManage(orgId); return true; }
    ok(res, { ok: true, items: orgs.listMembers(orgId) });
    return true;
  }
  const memberMatch = pathname.match(/^\/base-sdk\/v1\/orgs\/([^/]+)\/members\/([^/]+)$/);
  if (memberMatch && (m === 'PATCH' || m === 'DELETE')) {
    const [, orgId, targetUserId] = memberMatch;
    if (!canManage(orgId)) { denyManage(orgId); return true; }
    const target = one(
      'SELECT user_id, username, role FROM accounts WHERE tenant = ? AND user_id = ?', orgId, targetUserId);
    if (!target) { fail(res, 404, 'member_not_found'); return true; }
    if (target.role === 'owner' && targetUserId !== user.user_id) {
      fail(res, 403, 'cannot_touch_owner', '不能改动群主'); return true;
    }
    if (m === 'DELETE') {
      if (targetUserId === user.user_id) {
        fail(res, 400, 'use_leave', '退出请走「退出组织」'); return true;
      }
      orgs.setMemberStatus(orgId, targetUserId, 'left');
      ok(res, { ok: true }); return true;
    }
    const b = await readBody(req);
    try {
      if (b.role !== undefined && targetUserId !== user.user_id) {
        // 群主只能经由 /transfer 原子转让产生。如果这里放行 role='owner'，
        // 就会出现两个 owner：而「群主不能直接退出」这条校验依赖唯一性，
        // 一旦破了，两个人谁都退不出去（[07 P0-3]）。
        if (b.role === 'owner') {
          fail(res, 409, 'use_transfer_endpoint',
            '设群主请走 POST /orgs/:id/transfer（事务内降原群主），不要直接改角色');
          return true;
        }
        orgs.setMemberRole(orgId, targetUserId, b.role);
      }
      if (b.status === 'active' || b.status === 'suspended' || b.status === 'left') {
        orgs.setMemberStatus(orgId, targetUserId, b.status);
      }
    } catch (e) { fail(res, 400, 'bad_member_update', e.message); return true; }
    ok(res, { ok: true });
    return true;
  }

  // ── 群主转让（必须原子，见 orgs.transferOwner 的注释）────────────────────
  const transferMatch = pathname.match(/^\/base-sdk\/v1\/orgs\/([^/]+)\/transfer$/);
  if (transferMatch && m === 'POST') {
    const orgId = transferMatch[1];
    if (!canManage(orgId)) { denyManage(orgId); return true; }
    const b = await readBody(req);
    try {
      const r = orgs.transferOwner(orgId, user.user_id, String(b.to_user_id || '').trim());
      ok(res, { ok: true, ...r });
    } catch (e) {
      const status =
        e.code === 'owner_transfer_target_missing' ? 404 :
        e.code === 'owner_transfer_from_not_owner' ? 403 :
        e.code === 'owner_transfer_from_missing' ? 404 : 400;
      fail(res, status, e.code || 'owner_transfer_failed', e.message);
    }
    return true;
  }

  // ── 邀请码 ──────────────────────────────────────────────────────────────
  const invitesMatch = pathname.match(/^\/base-sdk\/v1\/orgs\/([^/]+)\/invites$/);
  if (invitesMatch && (m === 'GET' || m === 'POST')) {
    const orgId = invitesMatch[1];
    if (!canManage(orgId)) { denyManage(orgId); return true; }
    if (m === 'GET') { ok(res, { ok: true, items: orgs.listInvites(orgId) }); return true; }
    const b = await readBody(req);
    const inv = orgs.createInvite({
      orgId,
      role: b.role,
      maxUses: b.max_uses,
      ttlHours: b.ttl_hours === 0 ? 0 : (Number(b.ttl_hours) || 72),
      createdBy: user.username,
    });
    ok(res, { ok: true, invite: inv });
    return true;
  }
  const inviteMatch = pathname.match(/^\/base-sdk\/v1\/orgs\/([^/]+)\/invites\/([^/]+)$/);
  if (inviteMatch && m === 'DELETE') {
    const [, orgId, code] = inviteMatch;
    if (!canManage(orgId)) { denyManage(orgId); return true; }
    orgs.revokeInvite(orgId, code);
    ok(res, { ok: true }); return true;
  }

  // ── 加入申请（群主审批）──────────────────────────────────────────────────
  const reqsMatch = pathname.match(/^\/base-sdk\/v1\/orgs\/([^/]+)\/join-requests$/);
  if (reqsMatch && m === 'GET') {
    const orgId = reqsMatch[1];
    if (!canManage(orgId)) { denyManage(orgId); return true; }
    ok(res, { ok: true, items: orgs.listJoinRequests(orgId, 'pending') });
    return true;
  }
  const reqMatch = pathname.match(/^\/base-sdk\/v1\/orgs\/([^/]+)\/join-requests\/([^/]+)\/decide$/);
  if (reqMatch && m === 'POST') {
    const [, orgId, requestId] = reqMatch;
    if (!canManage(orgId)) { denyManage(orgId); return true; }
    const jr = orgs.getJoinRequest(requestId);
    if (!jr || jr.org_id !== orgId) { fail(res, 404, 'request_not_found'); return true; }
    if (jr.status !== 'pending') { fail(res, 409, 'already_decided', '这条申请已处理过'); return true; }
    const b = await readBody(req);
    const approve = b.decision === 'approve';
    orgs.decideJoinRequest(requestId, b.decision, user.username);
    if (approve) {
      const exist = orgs.membershipOf(orgId, jr.user_id);
      if (exist) orgs.setMemberStatus(orgId, jr.user_id, 'active');
      else createAccount(orgId, jr.username, 'member', null, {
        userId: jr.user_id, invitedBy: user.username,
      });
    }
    ok(res, { ok: true, status: approve ? 'approved' : 'rejected' });
    return true;
  }

  return false;
}

// ---------------------------------------------------------------- 管理接口（底座控制台自用）
async function adminRoutes(req, res, pathname, user) {
  const m = req.method;

  if (pathname === ADMIN + '/overview' && m === 'GET') {
    const orgId = user.org_id;
    const counts = {
      orgs: one('SELECT COUNT(*) AS n FROM tenants WHERE name = ? /* org_id */', orgId).n,
      accounts: one('SELECT COUNT(*) AS n FROM accounts WHERE tenant = ? /* org_id = tenant */', orgId).n,
      agents: one("SELECT COUNT(*) AS n FROM resources WHERE org_id = ? AND type = 'agent'", orgId).n,
      products: one("SELECT COUNT(*) AS n FROM resources WHERE org_id = ? AND type = 'product'", orgId).n,
      tasks: one('SELECT COUNT(*) AS n FROM tasks WHERE org_id = ?', orgId).n,
      ledger: one('SELECT COUNT(*) AS n FROM ledger WHERE org_id = ?', orgId).n,
      balance: cachedBalance(orgId, user.user_id),
    };
    ok(res, { ok: true, counts, mode, model: modelStatus() });
    return true;
  }

  if (pathname === ADMIN + '/orgs' && m === 'GET') {
    // 读权限（2026-11-14 修）：平台在组织之上，但这个视角只属于平台管理员。
    // 原先无条件返回 tenants 全表，任何登录用户（含 role=member 的普通成员）
    // 都能看到全平台组织名单——实测外贸小郭（member）确可读。现改为：
    //   · 平台管理员（role=admin）：看全部平级组织
    //   · 其他任何角色：只看到自己所属组织，看不到别人的存在
    if (user.console_role === 'platform') {
      ok(res, { ok: true, items: all('SELECT name AS org_id, display_name, status, created_at FROM tenants ORDER BY name') });
    } else {
      ok(res, { ok: true, items: all(
        'SELECT name AS org_id, display_name, status, created_at FROM tenants WHERE name = ? /* org_id */', user.org_id) });
    }
    return true;
  }
  if (pathname === ADMIN + '/orgs' && m === 'POST') {
    // 开组织 = 在平台之上再开一个平台，只有平台运营能开；客户组织管理员不行。
    if (user.console_role !== 'platform') {
      fail(res, 403, 'forbidden', '只有平台运营账号可以新建组织');
      return true;
    }
    const b = await readBody(req);
    const orgId = String(b.org_id || '').trim();
    if (!/^[a-z0-9_-]{2,32}$/.test(orgId)) { fail(res, 400, 'bad_org_id', '组织标识只允许小写字母/数字/_-'); return true; }
    if (one('SELECT name FROM tenants WHERE name = ? /* org_id */', orgId)) {
      fail(res, 409, 'duplicate', '组织已存在'); return true;
    }
    run('INSERT INTO tenants (name, display_name, status, created_at) VALUES (?,?,?,?)',
      orgId, String(b.display_name || orgId), 'active', now());
    run('INSERT OR IGNORE INTO permissions (tenant, engine_base) VALUES (?,?)', orgId, 'local-dev');
    // 新组织自动带一个超管账号，否则建完组织没人能登录进去（先建组织再加人也支持）
    const admin = createAccount(orgId, 'dev_admin', 'admin', null);
    ok(res, { ok: true, org_id: orgId, status: 'active', admin_user_id: admin.user_id });
    return true;
  }

  if (pathname === ADMIN + '/accounts' && m === 'GET') {
    const orgId = user.org_id;
    // 读权限（2026-11-14 修）：账号名单也是管理数据。
    // 原先只按租户过滤，同组织的普通成员能看到同事的账号清单。现改为：
    //   · 平台管理员 / 组织管理员：本组织全部账号
    //   · 普通成员：只有自己那一条
    if (user.role !== 'admin') {
      ok(res, { ok: true, items: all(
        `SELECT user_id, username, role, team_id, avatar_resource_id, is_active, register_status
           FROM accounts WHERE tenant = ? AND username = ? /* org_id = tenant */`, orgId, user.username) });
      return true;
    }
    ok(res, { ok: true, items: all(
      `SELECT user_id, username, role, team_id, avatar_resource_id, is_active, register_status
         FROM accounts WHERE tenant = ? ORDER BY username /* org_id = tenant */`, orgId) });
    return true;
  }
  if (pathname === ADMIN + '/accounts' && m === 'POST') {
    // 写权限（2026-11-14 修）：原无角色校验，普通成员可给自己组织加账号。
    // 加账号 = 加人进来分资源，属于管理动作，只给管理员。
    if (user.role !== 'admin') {
      fail(res, 403, 'forbidden', '只有管理员可以新建账号');
      return true;
    }
    const b = await readBody(req);
    const orgId = b.org_id || user.org_id;
    // 跨组织建账号是平台运营的动作；组织管理员只能给自己组织加人。
    if (orgId !== user.org_id && user.console_role !== 'platform') {
      fail(res, 403, 'forbidden', '只能在本人所属组织内新建账号');
      return true;
    }
    const username = String(b.username || '').trim();
    if (!/^[a-z0-9_-]{2,32}$/.test(username)) { fail(res, 400, 'bad_username'); return true; }
    if (!one('SELECT name FROM tenants WHERE name = ? /* org_id */', orgId)) {
      fail(res, 400, 'org_not_found'); return true;
    }
    if (one('SELECT username FROM accounts WHERE tenant = ? AND username = ? /* org_id = tenant */', orgId, username)) {
      fail(res, 409, 'duplicate', '账号已存在'); return true;
    }
    const role = ['admin', 'member', 'viewer'].includes(b.role) ? b.role : 'member';
    const created = createAccount(orgId, username, role, b.team_id || null);
    ok(res, { ok: true, ...created });
    return true;
  }
  const accMatch = pathname.match(/^\/admin\/v1\/accounts\/([^/]+)$/);
  if (accMatch && m === 'PATCH') {
    // 写权限（2026-11-14 修）：改角色 / 停用账号同样属于管理动作。
    if (user.role !== 'admin') {
      fail(res, 403, 'forbidden', '只有管理员可以修改账号');
      return true;
    }
    const b = await readBody(req);
    const fields = [], values = [];
    if (['admin', 'member', 'viewer'].includes(b.role)) { fields.push('role = ?'); values.push(b.role); }
    if (b.team_id !== undefined) { fields.push('team_id = ?'); values.push(b.team_id || null); }
    if (b.is_active !== undefined) { fields.push('is_active = ?'); values.push(b.is_active ? 1 : 0); }
    if (!fields.length) { fail(res, 400, 'no_change'); return true; }
    run(`UPDATE accounts SET ${fields.join(', ')} WHERE tenant = ? AND user_id = ? /* org_id = tenant */`,
      ...values, user.org_id, accMatch[1]);
    const row = one('SELECT user_id, username, role, team_id, is_active FROM accounts WHERE tenant = ? AND user_id = ? /* org_id = tenant */',
      user.org_id, accMatch[1]);
    ok(res, { ok: true, account: row });
    return true;
  }

  if (pathname === ADMIN + '/ledger' && m === 'GET') {
    ok(res, { ok: true, items: all(
      `SELECT id, ref_id, root_ref_id, charged_to, consumed_by, product_id,
              amount, kind, unit, qty, created_at
         FROM ledger WHERE org_id = ? ORDER BY created_at DESC, id DESC LIMIT 100`, user.org_id) });
    return true;
  }
  if (pathname === ADMIN + '/model-calls' && m === 'GET') {
    // 计量明细（M1）：token 是遥测，不是账本；余额仍只由 ledger 求和得出
    ok(res, { ok: true, model: modelStatus(), items: all(
      `SELECT id, ref_id, agent_id, model, provider, prompt_tokens, completion_tokens,
              total_tokens, latency_ms, status, error_code, created_at
         FROM model_calls WHERE org_id = ? ORDER BY created_at DESC, id DESC LIMIT 50`,
      user.org_id) });
    return true;
  }
  if (pathname === ADMIN + '/billing/report' && m === 'GET') {
    // 计费适配层（M3）：从已计量的 model_calls 读时派生 token 成本，不改账本。
    // 返回「固定单价已扣」与「token 应计」两份数，让计量 vs 计费的口径差一眼可见。
    const url = new URL(req.url, 'http://localhost');
    const from = url.searchParams.get('from') || null;
    const to = url.searchParams.get('to') || null;
    ok(res, { ok: true, report: billing.billingReport(user.org_id, { from, to }) });
    return true;
  }
  if (pathname === ADMIN + '/tasks' && m === 'GET') {
    // M4：多带承接方与交付回填几列。过滤条件（org_id = 本组织）一字未动 ——
    // 派单方看到的仍然只是「自己派出去的活」，只是现在能看见派给谁、对方回了什么。
    ok(res, { ok: true, items: all(
      `SELECT t.id, t.title, t.type, t.requester, t.assignee, t.avatar_id, t.status,
              t.flow_ref, t.updated_at, t.deadline,
              t.assignee_org_id, t.result_note, t.dispatched_at, t.accepted_at,
              t.accepted_by, t.delivered_by, t.delivered_at,
              (SELECT display_name FROM tenants WHERE name = t.assignee_org_id) AS assignee_org_name
         FROM tasks t WHERE t.org_id = ? ORDER BY t.created_at DESC`, user.org_id) });
    return true;
  }
  if (pathname === ADMIN + '/dispatch-runs' && m === 'GET') {
    // 调度链：org / product / 耗时 / 状态一次看全，出事能立刻分责任（硬约束一 §3）
    ok(res, { ok: true, items: all(
      `SELECT id, ref_id, org_id, task_id, avatar_id, charged_to, agent_id,
              product_id, status, error_code, latency_ms, created_at
         FROM dispatch_runs WHERE org_id = ? ORDER BY created_at DESC, id DESC LIMIT 50`,
      user.org_id) });
    return true;
  }

  // ------------------------------------------------------------ 跨组织派活（M4）
  // 边界：跨组织只发生在任务单这一个实体上，且只有 assignee_org_id 一个维度。
  // 派发方读自己的 org_id（旧端点），承接方读 assignee_org_id（下面这组新端点），
  // 两边都不越界读对方的其它数据 —— 资源、账号、积分仍然各自隔离。

  // 可派单对象：除自己以外的在册组织，附带各自待办数
  if (pathname === ADMIN + '/peer-orgs' && m === 'GET') {
    // 可派单组织（2026-11-14 修）：原先把 tenants 全表掏给任何登录用户，
    // 等于把平台上有哪些客户全报给了一个普通成员。
    // 口径改为：
    //   · 平台运营（console）：全部在册组织（要派给谁自己挑）
    //   · 组织管理员 / 普通成员：只列出「与本组织已有任务往来」的组织。
    //     这是刻意的：客户不该从下拉框里看到平台上还有哪些其它客户，
    //     那是一份客户名单。新合作关系由平台运营建立（首单可以由平台代派），
    //     之后双方才在彼此的可选范围里。
    if (user.console_role === 'platform') {
      ok(res, { ok: true, items: all(
        `SELECT t.name AS org_id, t.display_name,
                (SELECT COUNT(*) FROM tasks k
                  WHERE k.assignee_org_id = t.name AND k.status IN ('open','doing')) AS pending
           FROM tenants t
          WHERE t.status = 'active' AND t.name != ?
          ORDER BY t.display_name`, user.org_id) });
      return true;
    }
    ok(res, { ok: true, items: all(
      `SELECT t.name AS org_id, t.display_name,
              (SELECT COUNT(*) FROM tasks k
                WHERE k.assignee_org_id = t.name AND k.status IN ('open','doing')) AS pending
         FROM tenants t
        WHERE t.status = 'active' AND t.name != ?
          AND EXISTS (SELECT 1 FROM tasks k2
                       WHERE (k2.org_id = ? AND k2.assignee_org_id = t.name)
                          OR (k2.org_id = t.name AND k2.assignee_org_id = ?))
        ORDER BY t.display_name`, user.org_id, user.org_id, user.org_id) });
    return true;
  }

  // 派单收件箱：别的组织派给本组织的活
  if (pathname === ADMIN + '/tasks/inbound' && m === 'GET') {
    ok(res, { ok: true, items: all(
      `SELECT k.id, k.title, k.type, k.status, k.deadline, k.result_note,
              k.org_id AS from_org_id,
              (SELECT display_name FROM tenants WHERE name = k.org_id) AS from_org_name,
              k.requester, k.assignee, k.created_at, k.dispatched_at,
              k.accepted_at, k.accepted_by, k.delivered_by, k.delivered_at, k.updated_at
         FROM tasks k
        WHERE k.assignee_org_id = ?
        ORDER BY CASE k.status WHEN 'open' THEN 0 WHEN 'doing' THEN 1 ELSE 2 END,
                 k.created_at DESC`, user.org_id) });
    return true;
  }

  // 派单给外部组织
  if (pathname === ADMIN + '/tasks/dispatch' && m === 'POST') {
    if (user.role !== 'admin') {
      fail(res, 403, 'forbidden', '只有管理员可以对外派单');
      return true;
    }
    const b = await readBody(req);
    const toOrg = String(b.to_org_id || '').trim();
    const title = String(b.title || '').trim();
    if (!toOrg || !title) { fail(res, 400, 'missing_fields', 'to_org_id 与 title 必填'); return true; }
    if (toOrg === user.org_id) { fail(res, 400, 'bad_target', '目标不能是自己；组织内派活请走任务接口'); return true; }
    const target = one('SELECT name, display_name FROM tenants WHERE name = ? AND status = ?', toOrg, 'active');
    if (!target) { fail(res, 404, 'org_not_found', '目标组织不存在或已停用'); return true; }

    const id = uid('task');
    run(`INSERT INTO tasks
         (id, org_id, title, type, requester, assignee, avatar_id, status,
          deadline, result_ref, order_ref, root_ref_id, flow_ref, created_at, updated_at,
          assignee_org_id, dispatched_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      id, user.org_id, title, b.type || 'generic', user.user_id,
      b.assignee || ('org:' + toOrg), b.avatar_id || user.avatar_id, 'open',
      b.deadline || null, null, null, id, b.flow_ref || null, now(), now(),
      toOrg, now());
    ok(res, { ok: true, id, to_org_id: toOrg, to_org_name: target.display_name, status: 'open' });
    return true;
  }

  // 承接 / 交付 / 拒接 —— 只认 assignee_org_id，碰不到别人家的任务
  const inboundMatch = pathname.match(/^\/admin\/v1\/tasks\/([^/]+)\/(accept|deliver|reject)$/);
  if (inboundMatch && m === 'POST') {
    const taskId = inboundMatch[1];
    const action = inboundMatch[2];
    const t = one(
      `SELECT id, title, status FROM tasks WHERE id = ? AND assignee_org_id = ?`,
      taskId, user.org_id);
    if (!t) { fail(res, 404, 'not_found', '任务不存在，或不是派给本组织的'); return true; }

    const b = await readBody(req);

    if (action === 'accept') {
      if (t.status !== 'open') { fail(res, 409, 'bad_state', '只有待承接的任务能接'); return true; }
      // 30 号 G1 / P8：责任列必须真落库，且存 user_id（与 owner_id / created_by 同口径）。
      // assignee 仍保留 username 作展示，两者不再互相覆盖。
      const at = now();
      run(`UPDATE tasks SET status = ?, accepted_at = ?, accepted_by = ?, assignee = ?, updated_at = ?
            WHERE id = ? AND assignee_org_id = ?`,
        'doing', at, user.user_id, user.username, at, taskId, user.org_id);
      const row = one('SELECT accepted_by, accepted_at FROM tasks WHERE id = ?', taskId);
      ok(res, { ok: true, id: taskId, status: 'doing', accepted_by: row.accepted_by, accepted_at: row.accepted_at });
      return true;
    }

    if (action === 'reject') {
      if (t.status === 'done') { fail(res, 409, 'bad_state', '已交付的任务不能拒接'); return true; }
      run(`UPDATE tasks SET status = ?, result_note = ?, updated_at = ?
            WHERE id = ? AND assignee_org_id = ?`,
        'rejected', String(b.note || '未说明原因'), now(), taskId, user.org_id);
      ok(res, { ok: true, id: taskId, status: 'rejected' });
      return true;
    }

    // deliver：交付即 done，result_note 是对方写回来的交付说明
    // 30 号 G1 / P8：交付人独立留痕，响应从库里回读，不再现算假值。
    if (t.status === 'done') { fail(res, 409, 'duplicate', '任务已交付'); return true; }
    const at = now();
    run(`UPDATE tasks SET status = ?, result_note = ?, delivered_by = ?, delivered_at = ?, updated_at = ?
          WHERE id = ? AND assignee_org_id = ?`,
      'done', String(b.note || ''), user.user_id, at, at, taskId, user.org_id);
    const row = one('SELECT delivered_by, delivered_at FROM tasks WHERE id = ?', taskId);
    ok(res, { ok: true, id: taskId, status: 'done', delivered_by: row.delivered_by, delivered_at: row.delivered_at });
    return true;
  }

  return false;
}

// ---------------------------------------------------------------- 接入方应用 / 可嵌入 SDK
//
// 这一组是**给外部产品的浏览器**用的，不是给我们自己的前端用的。它和 /base-sdk/v1 的
// 根本区别在于身份来源：
//
//   /base-sdk/v1/*   同源，靠 cookie（base_sid）认出「你」，产品代码跑在我们的域里
//   /sdk/v1/*        可能是任意第三方的域，cookie 带不过来（跨站不带 SameSite=Lax），
//                    所以只认票据（Authorization: Bearer），票据 5 分钟过期
//
// 由此带来三条必须守住的线：
//   ① 票据只能读 /sdk/v1/embed/*，摸不到 /admin、/base-sdk；
//   ② token 只能由产品**服务端**用 app_secret 换，secret 永不进前端；
//   ③ 每个查询都带 org_id，复用 M0 的租户隔离，不新造一套权限模型。
//
// 因为要认票据而不是 cookie，整组路由必须排在 requireUser 之前 —— 否则第三方
// 页面第一次调用就被 401 挡死，一行代码永远不会生效。

const SDK_V1 = '/sdk/v1';

function redirect(res, location, headers = {}) {
  res.writeHead(302, { Location: location, 'Cache-Control': 'no-store', ...headers });
  res.end();
}

/** 票据取用：优先 Authorization 头；轮询等场景允许退化成 ?token=（仅 http 内网可用）。 */
function bearerOf(req, url) {
  const h = req.headers.authorization;
  if (h) return h;
  const q = url.searchParams.get('token');
  return q ? `Bearer ${q}` : '';
}

async function embedPublicRoutes(req, res, pathname, url) {
  const m = req.method;

  // 演示页：它扮演「接入方的产品」，本身不属于 SDK 契约的一部分。
  if (pathname === SDK_V1 + '/demo' && m === 'GET') {
    const f = path.join(CONSOLE, 'embed-demo.html');
    if (fs.existsSync(f)) { sendFile(res, f, { 'Cache-Control': 'no-store' }); return true; }
    fail(res, 404, 'not_found', 'embed-demo.html');
    return true;
  }

  // 演示页的引导：页面上已有登录 cookie，这里顺手确保 app 存在并签一张票。
  // 只有「页面就托管在我们域」时才成立，真实外部产品走 authorize + 服务端换 token。
  if (pathname === SDK_V1 + '/embed/demo-boot' && m === 'GET') {
    const u = currentUser(req);
    if (!u) { fail(res, 401, 'unauthenticated', '请先在 WEAVE 登录'); return true; }
    const slug = url.searchParams.get('slug') || 'reel';
    let app = embed.appBySlug(u.org_id, slug);
    if (!app) {
      const made = embed.createApp({
        orgId: u.org_id, slug, name: '横竖屏视频工坊',
        summary: '演示用接入应用：智能体 + 视频工具 = 一个产品',
        createdBy: u.user_id,
      });
      if (made.error) { fail(res, 400, made.error, made.reason); return true; }
      app = made.app;
    }
    const t = embed.issueTokenDirect({ appId: app.id, user: u });
    if (t.error) { fail(res, 400, t.error, t.reason); return true; }
    ok(res, {
      ok: true, token: t.token, app_id: app.id,
      who: u.username || u.user_id, org_id: u.org_id,
    });
    return true;
  }

  // 预检：跨域页面先发 OPTIONS。这里没有 body，拿不到 app_id，只能按 Origin 反查。
  if (m === 'OPTIONS' && pathname.startsWith(SDK_V1 + '/embed/')) {
    res.writeHead(204, embed.corsForOrigin(req.headers.origin));
    res.end();
    return true;
  }

  // ① 授权跳转 —— 浏览器带着我们的登录态来，签一张 60 秒的一次性 code 回产品。
  //    未登录就先送回前台登录页，登完再回来（next 保留完整意图）。
  if (pathname === SDK_V1 + '/authorize' && m === 'GET') {
    const appId = url.searchParams.get('app_id') || '';
    const redirectUri = url.searchParams.get('redirect_uri') || '';
    const u = currentUser(req);
    if (!u) {
      const next = encodeURIComponent(req.url);
      redirect(res, `/login?next=${next}`);
      return true;
    }
    const r = embed.issueGrant({ appId, user: u, redirectUri });
    if (r.error) { fail(res, 400, r.error, r.reason); return true; }
    // 不给 redirect_uri 时直接回 JSON —— 调试握手用，别拿它上生产
    if (!redirectUri) {
      ok(res, { ok: true, code: r.code, expires_in: 60, next: '把它交给你的服务端换 token' });
      return true;
    }
    const sep = redirectUri.includes('?') ? '&' : '?';
    redirect(res, redirectUri + sep + 'weave_code=' + encodeURIComponent(r.code));
    return true;
  }

  // ② 换票据 —— 产品服务端调用，无 cookie、无 CORS 依赖。整条链上唯一用 secret 的一步。
  if (pathname === SDK_V1 + '/embed/token' && m === 'POST') {
    const b = await readBody(req);
    const appId = String(b.app_id || '');
    const cors = embed.corsHeaders(req, embed.appById(appId));
    const r = embed.redeemGrant({ appId, code: b.code, secret: b.app_secret });
    if (r.error) {
      send(res, r.error === 'bad_secret' ? 401 : 400,
        { ok: false, code: r.error, reason: r.reason || r.error }, cors);
      return true;
    }
    send(res, 200, {
      ok: true, token: r.token, expires_in: 300, org_id: r.org_id, user_id: r.user_id,
    }, cors);
    return true;
  }

  // ③ 同源直签 —— 第一方页面（或本地演示页）已经有 cookie 会话，再走一遍 code 是把
  //    同一个事实写两遍。跨域接入方**不能**用这条：它带不来我们的 cookie。
  if (pathname === SDK_V1 + '/embed/ticket' && m === 'GET') {
    const appId = url.searchParams.get('app_id') || '';
    const u = currentUser(req);
    if (!u) { fail(res, 401, 'unauthenticated', '先登录 WEAVE'); return true; }
    // 必须同源：有 Origin 且与 Host 不一致 = 跨域页面在借用户的 cookie，拒掉
    const origin = req.headers.origin;
    if (origin && origin !== `${req.headers['x-forwarded-proto'] || 'http'}://${req.headers.host}`
        && origin !== `https://${req.headers.host}`) {
      fail(res, 403, 'cross_origin_denied', '跨域请走 /sdk/v1/authorize + /sdk/v1/embed/token');
      return true;
    }
    const r = embed.issueTokenDirect({ appId, user: u });
    if (r.error) { fail(res, 400, r.error, r.reason); return true; }
    ok(res, { ok: true, token: r.token, expires_in: 300 });
    return true;
  }

  // ④ 数据面：只读、只认票据、只碰 embed 命名空间
  const isData = pathname === SDK_V1 + '/embed/tasks/mine'
    || pathname === SDK_V1 + '/embed/stats'
    || pathname === SDK_V1 + '/embed/health';
  if (isData && m === 'GET') {
    const tok = embed.verifyToken(bearerOf(req, url));
    const cors = embed.corsHeaders(req, tok);
    if (!tok) {
      send(res, 401, { ok: false, code: 'unauthenticated', reason: '票据无效或已过期' }, cors);
      return true;
    }
    // 品牌名由服务端下发（07 P1-16）：组件只渲染接口值，不硬编码品牌词。
    const brand = weave.brandName();
    if (pathname === SDK_V1 + '/embed/tasks/mine') {
      const limit = url.searchParams.get('limit');
      send(res, 200, { ok: true, brand, items: embed.todosFor(tok.org_id, tok.user_id, limit) }, cors);
      return true;
    }
    if (pathname === SDK_V1 + '/embed/stats') {
      send(res, 200, { ok: true, brand, stats: embed.statsFor(tok.org_id, tok.user_id) }, cors);
      return true;
    }
    send(res, 200, { ok: true, brand, ...embed.appHealth(embed.appById(tok.app_id)) }, cors);
    return true;
  }

  return false;
}

// 应用管理：走 /admin/v1，因此落在 requireUser + 管理员检查之后（平台运营或组织管理员）。
async function embedAdminRoutes(req, res, pathname, user) {
  const m = req.method;
  const orgId = user.org_id;

  if (pathname === ADMIN + '/apps' && m === 'GET') {
    ok(res, { ok: true, items: embed.listApps(orgId) });
    return true;
  }

  if (pathname === ADMIN + '/apps' && m === 'POST') {
    const b = await readBody(req);
    if (!b.name || !b.slug) { fail(res, 400, 'missing_fields', 'name 与 slug 必填'); return true; }
    const r = embed.createApp({
      orgId,
      slug: b.slug,
      name: String(b.name).trim(),
      summary: b.summary,
      entryUrl: b.entry_url,
      originAllow: Array.isArray(b.origin_allow) ? b.origin_allow : [],
      kind: b.kind,
      createdBy: user.user_id,
    });
    if (r.error) { fail(res, 400, r.error, r.reason); return true; }
    // secret 只在这里出现一次。之后任何接口都拿不到明文，只能重置。
    ok(res, {
      ok: true, app: r.app, app_secret: r.secret,
      note: 'app_secret 只返回这一次，请立刻存到你的服务端配置里',
    });
    return true;
  }

  const rotate = pathname.match(/^\/admin\/v1\/apps\/([^/]+)\/secret$/);
  if (rotate && m === 'POST') {
    const secret = embed.rotateSecret(orgId, rotate[1]);
    if (!secret) { fail(res, 404, 'not_found', '应用不存在'); return true; }
    ok(res, { ok: true, app_secret: secret, note: '旧密钥已立即失效' });
    return true;
  }

  const suspend = pathname.match(/^\/admin\/v1\/apps\/([^/]+)\/suspend$/);
  if (suspend && m === 'POST') {
    embed.suspendApp(orgId, suspend[1]);
    ok(res, { ok: true, id: suspend[1], status: 'suspended' });
    return true;
  }

  // 30 号 G3 / P3：createApp 把 product 行的 visibility 写死 'org'，
  // 导致 submitApp 永远走免审分支。这里给创建人一个「升档」入口，
  // 只改 resources.visibility，状态仍由 submit / review 管，既有接入方零影响。
  const visMatch = pathname.match(/^\/admin\/v1\/apps\/([^/]+)\/visibility$/);
  if (visMatch && m === 'PATCH') {
    const b = await readBody(req);
    const vis = String(b.visibility || '').trim();
    if (!['private', 'shared', 'team', 'org', 'platform'].includes(vis)) {
      fail(res, 400, 'bad_visibility', '只有 private/shared/team/org/platform 五档'); return true;
    }
    const app = one('SELECT id, product_id FROM apps WHERE id = ? AND org_id = ?', visMatch[1], orgId);
    // 跨组织一律 404，不泄露应用是否存在
    if (!app) { fail(res, 404, 'not_found', '应用不存在'); return true; }
    if (vis === 'platform' && !weave.schemaStatus().visibility_platform) {
      fail(res, 409, 'schema_migration_required', 'platform 档需先执行 node scripts/migrate-m8.mjs --apply');
      return true;
    }
    run('UPDATE resources SET visibility = ? WHERE id = ? AND org_id = ?', vis, app.product_id, orgId);
    ok(res, { ok: true, id: app.id, product_id: app.product_id, visibility: vis });
    return true;
  }

  return false;
}

// ---------------------------------------------------------------- 产品契约 /base-sdk/v1/*
async function sdkRoutes(req, res, pathname, user) {
  const m = req.method;
  const orgId = user.org_id;

  // 后台账号在 SDK 面只读：可以看资源、可以上架/修改注册表，但不代客户消费积分。
  // 否则 ledger 里会冒出 charged_to=console_xxx 的流水，账就记不到真人头上了。
  if (user.console && (
    pathname.startsWith(API + '/agent/') ||
    pathname === API + '/avatar/dispatch' ||
    pathname === API + '/usage'
  )) {
    fail(res, 403, 'console_readonly', '后台账号不代客户消费积分；调试请在用户端进行');
    return true;
  }

  if (pathname === API + '/me' && m === 'GET') {
    const org = one('SELECT name AS org_id, display_name FROM tenants WHERE name = ? /* org_id */', orgId);
    ok(res, {
      user: { id: user.user_id, name: user.username, role: user.role },
      org: { id: orgId, name: org?.display_name || orgId },
      teams: user.team_id ? [{ id: user.team_id, name: user.team_id }] : [],
      credits: { balance: cachedBalance(orgId, user.user_id) },
      avatar_id: user.avatar_id,
    });
    return true;
  }

  // 31 号 C 节：平台目录（跨组织检索，只读）。
  // 刻意不动下面的 /resources —— 那是「本组织资源列表」，放宽 org 过滤会把
  // 跨组织数据混进所有既有页面，破坏语义与越权边界。这里另开一个入口。
  // 口径 C2：资源本身 active 且 visibility=platform；若该 product 行被 apps
  // 引用，还要求关联 app 也是 active（审核通过），review/draft/rejected 不对外。
  // 口径 C3：只返回摘要白名单，不含 endpoint / credential_ref / shared_with / owner_id。
  if (pathname === API + '/platform/resources' && m === 'GET') {
    const items = all(
      `SELECT r.id, r.org_id, r.type, r.name, r.summary, r.price, r.status, r.created_at
         FROM resources r
        WHERE r.visibility = 'platform' AND r.status = 'active'
          AND NOT EXISTS (
            SELECT 1 FROM apps a WHERE a.product_id = r.id AND a.status <> 'active'
          )
        ORDER BY r.created_at, r.id`,
    );
    ok(res, { ok: true, items });
    return true;
  }

  if (pathname === API + '/resources' && m === 'GET') {
    const sp = new URL(req.url, 'http://localhost').searchParams;
    const type = sp.get('type');
    // 30 号 G4：支持 owner=mine 按创建人列举；不传该参数时行为逐字不变。
    const mine = sp.get('owner') === 'mine';
    const mineSql = mine ? ' AND owner_id = ?' : '';
    const mineArgs = mine ? [user.user_id] : [];
    const COLS = `SELECT id, org_id, type, product_id, owner_id, name, summary, endpoint,
                    visibility, shared_with, price, status, created_at`;
    const rows = type
      ? all(`${COLS} FROM resources WHERE org_id = ? AND status = 'active' AND type = ?${mineSql} ORDER BY name`,
        orgId, type, ...mineArgs)
      : all(`${COLS} FROM resources WHERE org_id = ? AND status = 'active'${mineSql} ORDER BY type, name`,
        orgId, ...mineArgs);
    ok(res, { ok: true, items: rows.filter((r) => visible(r, user)) });
    return true;
  }

  if (pathname === API + '/register' && m === 'POST') {
    const b = await readBody(req);
    const type = b.type || 'agent';
    // 30 号 G4 / P10：分身也是可登记资源，一人可有多行；只有 tool 才写 tools 表。
    if (!['agent', 'tool', 'kb', 'avatar'].includes(type)) {
      fail(res, 400, 'bad_type', '产品侧可注册 agent / tool / kb / avatar'); return true;
    }
    const vis = b.visibility || 'team';
    if (!['private', 'shared', 'team', 'org', 'platform'].includes(vis)) {
      fail(res, 400, 'bad_visibility', '只有 private/shared/team/org/platform 五档'); return true;
    }
    // 30 号 G2 / P4：platform 档需先跑破坏性迁移，否则 INSERT 会撞 CHECK 变成 500 HTML。
    if (vis === 'platform' && !weave.schemaStatus().visibility_platform) {
      fail(res, 409, 'schema_migration_required', 'platform 档需先执行 node scripts/migrate-m8.mjs --apply');
      return true;
    }
    const id = uid(type === 'agent' ? 'agent' : type);
    run(`INSERT INTO resources
         (id, org_id, type, product_id, owner_id, name, summary, endpoint,
          visibility, shared_with, price, origin, status, created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      id, orgId, type, b.product_id || null, user.user_id, String(b.name || '未命名').trim(),
      b.summary || null, b.endpoint || null, vis,
      b.shared_with ? JSON.stringify(b.shared_with) : null, Number(b.price) || 0,
      'internal', 'active', now());
    if (type === 'tool') {
      run(`INSERT INTO tools (resource_id, entry, params_schema, timeout_ms, runtime, created_by, created_at)
           VALUES (?,?,?,?,?,?,?)`, id, b.entry || 'mock://tool',
        b.params_schema ? JSON.stringify(b.params_schema) : null, 30000, 'mcp', user.user_id, now());
    }
    ok(res, { ok: true, id, status: 'active' });
    return true;
  }

  const agentMatch = pathname.match(/^\/base-sdk\/v1\/agent\/([^/]+)$/);
  if (agentMatch && m === 'POST') {
    const body = await readBody(req);
    // 1 鉴权（requireUser 已做） 2 授权：org 边界 + 四档可见性 + 状态
    const agent = readableResource(orgId, agentMatch[1], ['agent'], user);
    if (!agent) { fail(res, 403, 'forbidden', '智能体不存在、已下架或当前账号不可见'); return true; }
    const out = await invokeAgent({
      user, agent, input: body.input,
      refId: body.ref_id || uid('ref'),
      taskRef: body.task_ref || body.root_ref_id || null,
      parentRefId: body.parent_ref_id || null,
    });
    if (!out.ok) { fail(res, out.status, out.code, out.reason); return true; }
    ok(res, out.payload);
    return true;
  }

  // P2 分身调度：任务 → 本人分身 → 可见的产品智能体 → 调用 → 计量 → 留痕
  // 契约只加不改：/agent 原样保留，产品不经分身也能直接调智能体（ADR-004）
  if (pathname === API + '/avatar/dispatch' && m === 'POST') {
    const b = await readBody(req);
    const refId = b.ref_id || uid('dref');
    const started = Date.now();
    const dupRun = one('SELECT id, status, task_id FROM dispatch_runs WHERE org_id = ? AND ref_id = ?', orgId, refId);
    if (dupRun) {
      ok(res, { ok: true, duplicate: true, ref_id: refId, task_id: dupRun.task_id,
                credits: { balance: cachedBalance(orgId, user.user_id) } });
      return true;
    }

    // 分身是本人专属：不许冒充别人的分身派活，责任必须落在具体的人身上
    const avatarId = b.avatar_id || user.avatar_id;
    if (!avatarId || avatarId !== user.avatar_id) {
      fail(res, 403, 'forbidden', '只能由本人分身发起调度');
      return true;
    }

    let taskId = b.task_id || null;
    let task = null;
    if (taskId) {
      task = one(`SELECT id, title, type, assignee, avatar_id, status
                    FROM tasks WHERE org_id = ? AND id = ?`, orgId, taskId);
      if (!task) { fail(res, 404, 'not_found', '任务不存在或不在当前组织'); return true; }
      if (task.avatar_id && task.avatar_id !== avatarId && user.role !== 'admin') {
        fail(res, 403, 'forbidden', '该任务不属于当前分身'); return true;
      }
      if (task.status === 'done') { fail(res, 409, 'duplicate', '任务已完成'); return true; }
    }

    const agentId = b.agent_id || b.assignee || task?.assignee || null;
    if (!agentId) { fail(res, 400, 'missing_fields', '缺 agent_id / assignee'); return true; }
    const agent = readableResource(orgId, agentId, ['agent'], user);
    if (!agent) {
      logDispatch({ refId, orgId, user, taskId, avatarId, agentId, productId: null,
                    status: 'forbidden', errorCode: 'forbidden', started });
      fail(res, 403, 'forbidden', '智能体不存在、已下架或当前账号不可见');
      return true;
    }

    if (!taskId) {
      taskId = uid('task');
      run(`INSERT INTO tasks
           (id, org_id, title, type, requester, assignee, avatar_id, status,
            deadline, result_ref, order_ref, root_ref_id, flow_ref, created_at, updated_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        taskId, orgId, String(b.title || '分身调度任务'), b.type || 'generic',
        user.user_id, agent.id, avatarId, 'open', b.deadline || null, null, null,
        taskId, b.flow_ref || null, now(), now());
    }
    run('UPDATE tasks SET status = ?, updated_at = ? WHERE org_id = ? AND id = ?',
      'doing', now(), orgId, taskId);

    const out = await invokeAgent({
      user, agent, refId, taskRef: taskId, parentRefId: null,
      input: b.input ?? { task_id: taskId, title: b.title || task?.title || '' },
    });
    const base = { refId, orgId, user, taskId, avatarId,
                   agentId: agent.id, productId: agent.product_id, started };

    if (out.duplicate) {
      logDispatch({ ...base, status: 'duplicate' });
      ok(res, { ok: true, duplicate: true, ref_id: refId, task_id: taskId,
                credits: out.payload.credits });
      return true;
    }
    if (!out.ok) {
      // 降级：模型/配额失败不扣积分，任务转人工节点等人接手，绝不静默失败
      run('UPDATE tasks SET status = ?, updated_at = ? WHERE org_id = ? AND id = ?',
        'waiting_human', now(), orgId, taskId);
      const st = out.code === 'insufficient_credits' ? 'insufficient_credits' : 'model_error';
      const runId = logDispatch({ ...base, status: st, errorCode: out.code });
      send(res, out.status, {
        ok: false, code: out.code, reason: out.reason,
        ref_id: refId, task_id: taskId, task_status: 'waiting_human',
        dispatch: { id: runId, latency_ms: Date.now() - started, status: st },
      });
      return true;
    }

    run('UPDATE tasks SET status = ?, result_ref = ?, updated_at = ? WHERE org_id = ? AND id = ?',
      'done', refId, now(), orgId, taskId);
    const runId = logDispatch({ ...base, status: 'ok' });
    ok(res, {
      ok: true, ref_id: refId, task_id: taskId, avatar_id: avatarId,
      agent_id: agent.id, product_id: agent.product_id || null, task_status: 'done',
      output: out.payload.output, usage: out.payload.usage, credits: out.payload.credits,
      dispatch: { id: runId, latency_ms: Date.now() - started, status: 'ok' },
    });
    return true;
  }

  if (pathname === API + '/usage' && m === 'POST') {
    const b = await readBody(req);
    if (!b.ref_id || !b.consumed_by) { fail(res, 400, 'missing_fields'); return true; }
    const dup = one('SELECT id FROM ledger WHERE org_id = ? AND ref_id = ?', orgId, b.ref_id);
    if (dup) {
      ok(res, { ok: true, duplicate: true, balance: cachedBalance(orgId, user.user_id) });
      return true;
    }
    const r = one('SELECT id, product_id FROM resources WHERE org_id = ? AND id = ?', orgId, b.consumed_by);
    if (!r) { fail(res, 403, 'forbidden', 'consumed_by 必须是已注册资源'); return true; }
    // 成功即扣，不因业务结果回滚；要退由产品侧再发一条负数流水冲正
    writeLedger({ orgId, userId: user.user_id, refId: b.ref_id, consumedBy: r.id,
                  productId: r.product_id || 'prod_platform', amount: Number(b.amount) || 0,
                  qty: Number(b.qty) || 1, unit: b.unit || 'call',
                  kind: Number(b.amount) < 0 ? 'refund' : 'usage',
                  rootRefId: b.root_ref_id || b.ref_id, note: b.note || null });
    ok(res, { ok: true, duplicate: false, balance: cachedBalance(orgId, user.user_id) });
    return true;
  }

  if (pathname === API + '/tasks' && m === 'POST') {
    const b = await readBody(req);
    if (!b.title || !b.assignee) { fail(res, 400, 'missing_fields'); return true; }
    const id = uid('task');
    run(`INSERT INTO tasks
         (id, org_id, title, type, requester, assignee, avatar_id, status,
          deadline, result_ref, order_ref, root_ref_id, flow_ref, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      id, orgId, b.title, b.type || 'generic', user.user_id, b.assignee,
      b.avatar_id || user.avatar_id, 'open', b.deadline || null, null, null,
      id, b.flow_ref || null, now(), now());
    ok(res, { ok: true, id, status: 'open' });
    return true;
  }
  const taskMatch = pathname.match(/^\/base-sdk\/v1\/tasks\/([^/]+)$/);
  if (taskMatch && m === 'PATCH') {
    const b = await readBody(req);
    const allowed = ['open', 'doing', 'waiting_human', 'done', 'rejected'];
    if (!allowed.includes(b.status)) { fail(res, 400, 'bad_status', '状态只允许五档'); return true; }
    run('UPDATE tasks SET status = ?, result_ref = ?, updated_at = ? WHERE org_id = ? AND id = ?',
      b.status, b.result_ref || null, now(), orgId, taskMatch[1]);
    ok(res, { ok: true, id: taskMatch[1], status: b.status });
    return true;
  }
  if (pathname === API + '/tasks/mine' && m === 'GET') {
    // 待办按 avatar_id 汇聚：不管派给人还是派给产品，人的全部活都在这里
    ok(res, { ok: true, items: all(
      `SELECT id, title, type, requester, assignee, avatar_id, status, updated_at
         FROM tasks WHERE org_id = ? AND (avatar_id = ? OR assignee = ?)
        ORDER BY updated_at DESC`, orgId, user.avatar_id, user.user_id) });
    return true;
  }

  // ── 发起方回读（56 号 §五 / 缺口 N1）────────────────────────────────────
  // 与 /tasks/mine 严格互补：mine = 派给我的，sent = 我发出的。
  // 不依赖分身：requester 是 user_id，跨平台唯一，所以只用 org_id + requester。
  if (pathname === API + '/tasks/sent' && m === 'GET') {
    const q = new URL(req.url, 'http://localhost').searchParams;
    const wantRequester = q.get('requester');
    if (wantRequester && wantRequester !== user.user_id) {
      fail(res, 403, 'task_not_requester', '只能查自己发出的任务');
      return true;
    }
    const status = q.get('status');
    if (status && !['open', 'doing', 'waiting_human', 'done', 'rejected'].includes(status)) {
      fail(res, 400, 'bad_status', '状态只允许五档');
      return true;
    }
    const limit = Math.min(Math.max(Number(q.get('limit')) || 50, 1), 200);
    const cursor = q.get('cursor') || null;   // 上一页最后一条的 updated_at
    const rows = all(
      `SELECT id, title, type, requester, assignee, avatar_id, status, result_ref,
              flow_ref, created_at, updated_at
         FROM tasks
        WHERE org_id = ? AND requester = ?
        ${status ? 'AND status = ?' : ''}
        ${cursor ? 'AND updated_at < ?' : ''}
        ORDER BY updated_at DESC
        LIMIT ?`,
      orgId, user.user_id,
      ...(status ? [status] : []),
      ...(cursor ? [cursor] : []),
      limit);
    ok(res, {
      ok: true,
      items: rows.map((r) => ({
        id: r.id,
        title: r.title,
        type: r.type,
        assignee: r.assignee,
        avatar_id: r.avatar_id,
        status: r.status,
        // 只给引用不展开正文 —— 正文受 52 号 L2 脱敏约束（52 已挂起）
        result_ref: r.result_ref,
        // 服务形态声明列未落地（M 阶段），首版恒 null：null = 未声明，不是"全自动"
        mode: null,
        origin_flow_id: r.flow_ref,
        created_at: r.created_at,
        finished_at: r.status === 'done' ? r.updated_at : null,
      })),
      next_cursor: rows.length === limit ? rows[rows.length - 1].updated_at : null,
    });
    return true;
  }
  return false;
}

// ---------------------------------------------------------------- 主分发
const server = http.createServer(async (req, res) => {
  const pathname = new URL(req.url, 'http://localhost').pathname;
  try {
    // 智能层接口先走代理 —— 必须排在静态兜底之前，
    // 否则 /api/xxx 会被 SPA fallback 当成前端路由返回 index.html。
    if (pathname === '/api' || pathname.startsWith('/api/') || pathname === '/ws' || pathname.startsWith('/ws/')) {
      if (ENGINE) { proxyToEngine(req, res); return; }
      fail(res, 503, 'engine_not_configured',
        '智能层引擎未接入：设置 ENGINE_URL=http://127.0.0.1:3001（或你的 happyclaw 引擎地址）后重启');
      return;
    }

    // 外部产品接入面（/sdk/v1/*）必须排在静态兜底之前，也必须排在 requireUser 之前：
    //   · 它认的是票据不是 cookie，走 requireUser 会被 401 挡死；
    //   · /sdk/v1/authorize 是 GET 且无扩展名，否则会被 SPA fallback 吞成 index.html。
    // embed.js 例外 —— 那是个静态文件，交给下面的 serveStatic。
    if (pathname.startsWith(SDK_V1) && pathname !== SDK_V1 + '/embed.js') {
      if (await embedPublicRoutes(req, res, pathname, new URL(req.url, 'http://localhost'))) return;
      fail(res, 404, 'not_found', pathname);
      return;
    }

    // 静态页面与 DEV 开关不受 base_down 影响 —— 这就是「底座挂了页面照常开」
    if (req.method === 'GET' && (pathname === API + '/base.js' ||
        pathname === SDK_V1 + '/embed.js' ||
        (!pathname.startsWith(API) && !pathname.startsWith(ADMIN) &&
         !pathname.startsWith(CONSOLE_API) && !pathname.startsWith('/dev/')))) {
      serveStatic(req, res, pathname);
      return;
    }
    if (pathname.startsWith('/dev/')) { if (await devRoutes(req, res, pathname)) return; }

    if (mode === 'base_down' &&
        (pathname.startsWith(API) || pathname.startsWith(ADMIN) || pathname.startsWith(CONSOLE_API))) {
      fail(res, 503, 'base_unavailable', 'DEV 模拟：底座不可用，产品应降级而不是白屏');
      return;
    }
    // 后台身份域：登录/登出/自助改密/平台总览。**排在 requireUser 之前** ——
    // 它本身就是「从无后台会话到有后台会话」那一步。
    if (pathname.startsWith(CONSOLE_API)) {
      if (await consoleRoutes(req, res, pathname)) return;
      // M8 后台注册表：能力只读 + 下架 / 服务全字段 / 应用审核
      if (await weave.consoleRoutes(req, res, pathname)) return;
      fail(res, 404, 'not_found', pathname);
      return;
    }
    // 会话兑换必须排在 requireUser 之前 —— 它本身就是「从无会话到有会话」的那一步。
    if (pathname === ADMIN + '/session' && req.method === 'POST') {
      if (await sessionExchange(req, res)) return;
    }
    if (pathname === ADMIN + '/session/logout' && req.method === 'POST') {
      const sid = cookieOf(req, 'base_sid');
      if (sid) sessions.delete(sid);
      ok(res, { ok: true }, { 'Set-Cookie': 'base_sid=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax' });
      return;
    }

    const user = requireUser(req, res);
    if (!user) return;
    // ── 前后台分家（2026-11-14，第二轮修正）──────────────────────────────
    // 边界不是「前后台」，而是**三个身份层级**：
    //
    //   平台运营   console 会话（role=platform）→ 可跨组织：开户、后台账号、巡检
    //   组织管理员 前台会话 + accounts.role=admin  → 只在本组织内管理
    //   普通成员   前台会话 + role=member/viewer   → 不碰管理接口
    //
    // 所以 /admin/v1 收两种调用者：平台运营（console）和组织管理员（前台）。
    // 普通成员一律 403 —— 这是小郭那几次追问真正要的那道墙。
    if (pathname.startsWith(ADMIN) && !user.console && user.role !== 'admin') {
      fail(res, 403, 'org_admin_required',
        '管理接口只对平台运营与组织管理员开放；普通成员请使用工作台');
      return;
    }
    if (await groupRoutes(req, res, pathname, user)) return;
    if (await embedAdminRoutes(req, res, pathname, user)) return;
    // M8 前台注册表与主动式提案；放在 sdkRoutes 之前，路径不重叠
    if (await weave.sdkRoutes(req, res, pathname, user)) return;
    if (await sdkRoutes(req, res, pathname, user)) return;
    if (await adminRoutes(req, res, pathname, user)) return;
    fail(res, 404, 'not_found', pathname);
  } catch (err) {
    // 任何异常都转成结构化错误，不让产品侧拿到 500 HTML
    console.error('[DEV]', err);
    fail(res, 500, 'internal_error', err.message);
  }
});

server.on('upgrade', (req, socket, head) => {
  if (req.url && (req.url.startsWith('/ws') || req.url.startsWith('/api/'))) {
    proxyUpgradeToEngine(req, socket, head);
    return;
  }
  socket.destroy();
});

server.listen(PORT, HOST, () => {
  const m = modelStatus();
  console.log(`sanshi-base · DEV · 智能底座  http://${HOST}:${PORT}/`);
  console.log(`mode=${mode}  db=mock-only  host=${HOST}`);
  console.log(`web=${IS_SPA ? WEB_DIST : CONSOLE + '（web/dist 不存在，用 DEV 演示壳）'}`);
  console.log(`model=${m.provider}/${m.model}  key=${m.key_hint || '未配置'}${m.degraded ? '  degraded=' + m.degraded : ''}`);
  if (process.env.BASE_EXCHANGE_KEY) {
    console.log('session=/admin/v1/session  trust=keyed（X-Base-Exchange-Key 已启用）');
  } else {
    console.log('session=/admin/v1/session  trust=DEV 免签 ⚠️  生产部署必须设 BASE_EXCHANGE_KEY');
  }
  console.log(ENGINE
    ? `engine=${ENGINE_URL}（/api 与 /ws 已代理到智能层）`
    : 'engine=未接入  ⚠️  /api 将返回 503，智能层功能不可用（设 ENGINE_URL 解决）');
});

process.on('SIGINT', () => { db.close(); process.exit(0); });
