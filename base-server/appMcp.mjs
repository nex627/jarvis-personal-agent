/**
 * 221：平台 ↔ 引擎 ↔ 应用 的工具调用凭证。
 *
 * 两段签名，目的不同，不能混用：
 *   1. org-ticket：平台签发，引擎带着调 MCP，平台反代验证 → 得组织身份。
 *   2. x-sanshi-sig：平台反代签发，应用验证 → 证明请求确实经过平台门禁。
 *
 * 应用直连 8903 时拿不到第二段时间签名，因此无法绕过组织门禁（docs/221 D2）。
 */
import crypto from 'node:crypto';
// 222：测试服/systemd 部署靠 secrets.mjs 运行时加载密钥（本地容器靠 env_file），
// 不能依赖 server.mjs 的 import 顺序 —— 模块自己确保密钥已就绪。
import { loadLocalSecrets } from './secrets.mjs';
loadLocalSecrets();

const TICKET_SECRET = String(process.env.TOOL_TICKET_SECRET || 'dev-tool-ticket-secret');
const APP_SECRET = String(process.env.APP_TOOL_SECRET || 'dev-app-tool-secret');
// docs/259 §4.1：24h → 30 天。24h 完全依赖「当天访问过平台页面」才续票，
// 连续几天只用应用页/对话就静默失效（2026-12-03→12-06 已实际发生）。
// 票只存在于引擎服务端配置，不在浏览器；生产若要求更严可改回 7 天并依赖 §4.2 的刷新点。
const TICKET_TTL_MS = 30 * 24 * 60 * 60 * 1000;

function b64u(obj) {
  return Buffer.from(JSON.stringify(obj)).toString('base64url');
}
function hmac(secret, data) {
  return crypto.createHmac('sha256', secret).update(data).digest('base64url');
}

/** 平台签票：只在 bridge 成功后、为用户下发 MCP server 时调用。 */
export function signOrgTicket({ orgId, userId, appId }) {
  if (!orgId || !userId || !appId) throw new Error('signOrgTicket 需要 orgId/userId/appId');
  const payload = {
    org_id: orgId,
    user_id: userId,
    app_id: appId,
    iat: Date.now(),
    exp: Date.now() + TICKET_TTL_MS,
    nonce: crypto.randomBytes(8).toString('hex'),
  };
  const body = b64u(payload);
  return `${body}.${hmac(TICKET_SECRET, body)}`;
}

/** 验平台票据；返回 payload 或 null。 */
export function verifyOrgTicket(token) {
  if (typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  const expect = hmac(TICKET_SECRET, body);
  if (sig.length !== expect.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expect))) return null;
  let payload;
  try { payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); }
  catch { return null; }
  if (!payload.org_id || !payload.user_id || !payload.app_id) return null;
  if (!payload.exp || Date.now() > payload.exp) return null;
  return payload;
}

/** 平台反代注入给应用的时间签名；应用用同一个 APP_SECRET 验。 */
export function signAppHeaders({ orgId, userId, appId, ts = Date.now() }) {
  return {
    'x-sanshi-org-id': orgId,
    'x-sanshi-user-id': userId,
    'x-sanshi-app-id': appId,
    'x-sanshi-ts': String(ts),
    'x-sanshi-sig': hmac(APP_SECRET, `${orgId}|${userId}|${appId}|${ts}`),
  };
}

/** 应用侧验证平台注入头（5 分钟内有效）。 */
export function verifyAppHeaders(headers, now = Date.now()) {
  const orgId = headers['x-sanshi-org-id'];
  const userId = headers['x-sanshi-user-id'];
  const appId = headers['x-sanshi-app-id'];
  const ts = Number(headers['x-sanshi-ts']);
  const sig = headers['x-sanshi-sig'];
  if (!orgId || !userId || !appId || !ts || !sig) return null;
  if (Math.abs(now - ts) > 5 * 60 * 1000) return null;
  const expect = hmac(APP_SECRET, `${orgId}|${userId}|${appId}|${ts}`);
  if (sig.length !== expect.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expect))) return null;
  return { orgId, userId, appId, ts };
}

/** 引擎侧的 MCP server id；引擎要求 ^[\w\-]+$ 且 ≠ happyclaw。 */
export function mcpServerId(slug) {
  // 连字符也折成下划线，契约约定 id 形如 app_social_growth（docs/221 §3.2）
  return `app_${String(slug).replace(/[^a-zA-Z0-9]/g, '_')}`;
}

/**
 * 下发本组织已启用应用的 MCP server 到引擎（221 S3）。
 *
 * 挂在 bridgeEngineSession 成功之后，不改桥本身（红线 2）。
 * 完全非阻塞：下发失败只记日志，不打断对话。
 */
const _synced = new Map(); // `${orgId}|${userId}|${appId}` -> at
const SYNC_TTL_MS = 5 * 60 * 1000;

export async function syncUserAppMcp({ engine, pair, user, enabledApps, mcpBaseUrl, log = () => {} }) {
  if (!engine || !pair || !user?.org_id || !enabledApps?.length) return;
  for (const app of enabledApps) {
    const key = `${user.org_id}|${user.user_id}|${app.id}`;
    const hit = _synced.get(key);
    if (hit && Date.now() - hit < SYNC_TTL_MS) continue;

    const id = mcpServerId(app.slug);
    const ticket = signOrgTicket({ orgId: user.org_id, userId: user.user_id, appId: app.id });
    const body = {
      id,
      type: 'http',
      url: `${mcpBaseUrl}/app/${app.slug}/mcp`,
      headers: { Authorization: `Bearer ${ticket}` },
      scope: 'user',
      description: `${app.name} 工具集（组织 ${user.org_id}）`,
      enabled: true,
    };
    try {
      const r = await fetch(new URL('/api/mcp-servers', engine), {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: pair },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(5000),
      });
      // 已存在 → PATCH 刷新票据与地址（引擎 POST 返回 409）
      let ok = r.ok;
      if (r.status === 409) {
        const p = await fetch(new URL(`/api/mcp-servers/${encodeURIComponent(id)}?source=user`, engine), {
          method: 'PATCH',
          headers: { 'content-type': 'application/json', cookie: pair },
          body: JSON.stringify({ url: body.url, headers: body.headers, enabled: true, description: body.description }),
          signal: AbortSignal.timeout(5000),
        });
        ok = p.ok;
      }
      if (ok) _synced.set(key, Date.now());
      else log(`[appMcp] 下发 ${id} 失败：HTTP ${r.status}`);
    } catch (e) {
      log(`[appMcp] 下发 ${id} 失败：${e.message}`);
    }
  }
}
