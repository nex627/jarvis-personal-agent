/**
 * 219 §9：同源子路径反代  /app/<slug>/*  →  应用自己的地址。
 *
 * 这是「在平台里给应用开一个门」，不是把应用搬进平台：
 *   · 应用自己的端口（如 8903）保持原样，AI / 开发者照常直连调试；
 *   · 反代只负责剥前缀 + 门禁 + 头改写，应用代码不需要知道自己在被反代。
 *
 * 门禁前移到入口：org_app_enables 非 active → 403，请求到不了应用层。
 * 这是 214/217 里「关闭应用即失效」第一次成为物理事实。
 *
 * 核心 server.mjs 只挂 2 行（handle / handleUpgrade），其余全在本文件。
 */
import http from 'node:http';
import https from 'node:https';
import { appBySlug, isAppEnabled } from './embed.mjs';
import { verifyOrgTicket, signAppHeaders } from './appMcp.mjs';

const PREFIX = '/app/';
const TIMEOUT_MS = 30_000;

/**
 * 222：外层部署前缀（测试服 `/base-test/`）。平台内部收到的 pathname 已被 nginx
 * strip 成 `/app/<slug>/...`，但生成的跳转地址/写给应用的挂载前缀必须带外层段，
 * 否则浏览器跳到平台根、应用拼的 redirect_uri 落 404。
 * nginx 需 `proxy_set_header X-Forwarded-Prefix /base-test;`；根路径部署无此头 → ''。
 */
function outerPrefix(req) {
  const raw = String(req.headers['x-forwarded-prefix'] || '').split(',')[0].trim();
  return raw && raw !== '/' ? raw.replace(/\/+$/, '') : '';
}

function send(res, status, code, reason) {
  const body = JSON.stringify({ error: code, reason });
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  });
  res.end(body);
}

/** 拆出 slug 与剥掉前缀后的子路径。子路径一定以 / 开头。 */
function split(pathname) {
  const rest = pathname.slice(PREFIX.length);
  const slash = rest.indexOf('/');
  const slug = slash < 0 ? rest : rest.slice(0, slash);
  const sub = slash < 0 ? '' : rest.slice(slash);
  return { slug, sub };
}

/** Rewrite 上游的 302 Location 与 Set-Cookie Path，让它们留在 /app/<slug>/ 下。 */
function rewriteHeaders(headers, slug, outer = '') {
  const out = { ...headers };
  const base = outer + PREFIX + slug;
  if (typeof out.location === 'string' && out.location.startsWith('/') && !out.location.startsWith(base + '/')) {
    out.location = base + out.location;
  }
  if (out['set-cookie']) {
    out['set-cookie'] = out['set-cookie'].map((c) =>
      c.replace(/;\s*Path=\//i, `; Path=${base}/`));
  }
  return out;
}

/**
 * 反代目标：容器里用服务名（APP_PROXY_TARGETS），宿主机直连用库里的 entry_url。
 * 这样同一份代码在开发态连 localhost:8903、在 compose 里连 social-growth:8903。
 */
function proxyTargets() {
  try { return JSON.parse(process.env.APP_PROXY_TARGETS || '{}'); } catch { return {}; }
}

function upstreamTarget(app) {
  const raw = proxyTargets()[app.slug] || app.entry_url;
  if (!raw) return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return u;
  } catch {
    return null;
  }
}

/**
 * 处理一条 /app/<slug>/* 请求。返回 true = 已处理（含 401/403/404/502）。
 * user 由 server.mjs 传进来（currentUser(req)，未登录为 null），本文件不碰会话表。
 */
export async function handle(req, res, pathname, url, user) {
  if (!pathname.startsWith(PREFIX)) return false;

  const { slug, sub } = split(pathname);
  if (!slug) { send(res, 404, 'app_not_found', '缺少应用 slug'); return true; }

  const app = appBySlug(slug);
  if (!app || app.status !== 'active') {
    send(res, 404, 'app_not_found', `应用不存在或未上架：${slug}`);
    return true;
  }
  // 221 S2：/mcp 是引擎调工具的通道，不带浏览器会话。
  // 验平台签发的 org-ticket → 查组织门禁 → 注入带时间签名的身份头。
  // 这一步必须在 user 检查之前 —— 引擎没有 base_sid，但有票据。
  const isMcp = sub === '/mcp';
  let mcpIdentity = null;
  if (isMcp) {
    const auth = String(req.headers.authorization || '');
    const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    const ticket = verifyOrgTicket(token);
    if (!ticket) { send(res, 401, 'invalid_ticket', '工具调用票据无效或已过期'); return true; }
    if (ticket.app_id !== app.id) { send(res, 403, 'ticket_app_mismatch', '票据与应用不匹配'); return true; }
    if (!isAppEnabled(ticket.org_id, app.id)) {
      send(res, 403, 'app_not_enabled', `组织未开启应用：${app.name}`);
      return true;
    }
    mcpIdentity = ticket;
  } else {
    if (!user) { send(res, 401, 'unauthenticated', '请先登录平台'); return true; }
    // 平台账号不得进入组织应用（docs/236 M5）：它没有组织成员身份，
    // 放进来只会拿到一个能点但拿不到票据的空壳，不如直接拒。
    if (user.console) {
      send(res, 403, 'console_identity_rejected', '平台账号不能进入组织应用；请用该组织成员账号登录');
      return true;
    }
    if (!isAppEnabled(user.org_id, app.id)) {
      send(res, 403, 'app_not_enabled', `组织未开启应用：${app.name}`);
      return true;
    }
  }

  const target = upstreamTarget(app);
  if (!target) { send(res, 502, 'app_no_entry', '应用未配置可代理的地址'); return true; }

  // /app/slug 不带尾斜时，相对资源路径会解析到平台根 —— 必须 302 补斜
  const outer = outerPrefix(req); // 222：测试服 /base-test/，根路径部署为 ''
  if (!sub) {
    const loc = outer + PREFIX + slug + '/' + (url.search || '');
    res.writeHead(302, { location: loc, 'cache-control': 'no-store' });
    res.end();
    return true;
  }

  // ★ 保留浏览器原始 Host：应用靠 Host 反推平台地址（server.mjs 的 platformFor）。
  //   改成目标 host 会让它算出 http://social-growth:8787，聊天/授权全断。
  //   应用不按 Host 做虚拟路由，所以原样透传是安全的。
  const headers = {
    ...req.headers,
    'x-forwarded-host': String(req.headers.host || ''),
    // 应用靠这个前缀拼 redirect_uri / 302 Location，否则授权回调会跳到平台根而 404。
    // 222：带外层部署段（测试服 /base-test/app/social-growth），根路径部署行为不变。
    'x-forwarded-prefix': outer + PREFIX + slug,
  };
  if (mcpIdentity) {
    // 浏览器会话不能作为工具调用凭证；只把平台验过的组织身份传给应用。
    delete headers.cookie;
    Object.assign(headers, signAppHeaders({
      orgId: mcpIdentity.org_id, userId: mcpIdentity.user_id, appId: mcpIdentity.app_id,
    }));
  }

  const mod = target.protocol === 'https:' ? https : http;
  const upstream = mod.request({
    protocol: target.protocol,
    hostname: target.hostname,
    port: target.port || undefined,
    path: sub + (url.search || ''),
    method: req.method,
    headers,
  }, (up) => {
    res.writeHead(up.statusCode || 502, rewriteHeaders(up.headers, slug, outer));
    up.pipe(res);
  });

  upstream.setTimeout(TIMEOUT_MS, () => {
    upstream.destroy(new Error(`app proxy timeout (${TIMEOUT_MS}ms)`));
  });
  upstream.on('error', (err) => {
    if (!res.headersSent) send(res, 502, 'app_unavailable', `应用不可达：${err.message}`);
    else res.destroy();
  });
  req.pipe(upstream);
  return true;
}

/**
 * WebSocket 升级（HMR 穿透）。平台 server.on('upgrade') 里调本函数。
 * ws 握手带同源 cookie，但 HMR 是开发期能力，只验应用存在，不重复做门禁。
 */
export function handleUpgrade(req, socket, head) {
  let pathname = '';
  try { pathname = new URL(req.url || '/', 'http://localhost').pathname; } catch { return false; }
  if (!pathname.startsWith(PREFIX)) return false;

  const { slug, sub } = split(pathname);
  const app = appBySlug(slug);
  const target = app && upstreamTarget(app);
  if (!target) { socket.destroy(); return true; }

  const mod = target.protocol === 'https:' ? https : http;
  const up = mod.request({
    protocol: target.protocol,
    hostname: target.hostname,
    port: target.port || undefined,
    path: sub || '/',
    method: 'GET',
    headers: { ...req.headers, host: target.host, upgrade: 'websocket', connection: 'Upgrade' },
  });
  up.on('upgrade', (res, upSocket, upHead) => {
    const headers = [
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
    ];
    if (res.headers['sec-websocket-protocol']) headers.push(`Sec-WebSocket-Protocol: ${res.headers['sec-websocket-protocol']}`);
    socket.write(headers.join('\r\n') + '\r\n\r\n');
    if (upHead.length) socket.write(upHead);
    if (head.length) upSocket.write(head);
    upSocket.pipe(socket);
    socket.pipe(upSocket);
  });
  up.on('error', () => socket.destroy());
  up.end();
  return true;
}
