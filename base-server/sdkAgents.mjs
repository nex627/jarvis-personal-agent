/**
 * 224：应用内智能体清单（`GET /sdk/v1/embed/agents`）
 *
 * 回答一个问题：**这个账号在这个应用里用的是哪个智能体，它挂没挂本应用的工具。**
 *   · 应用在 config/app-agents.json 里配了岗位智能体（如 social-growth → staff-linkedin）
 *     → 报那个岗位智能体，对话也落到它的专属会话（appAgent.mjs / sdkChat.mjs §③b）
 *   · 没配 → 退回账号 home 工作区背后的内置智能体（应用内对话原本的去处）
 *   · 工具 = 该账号 `data/mcp-servers/<owner>/servers.json` 里的 MCP 服务器（按应用 slug 匹配）
 *
 * 边界：不新建智能体、不写引擎业务数据（只做幂等的「开会话」）、不碰计费、不列别人的智能体。
 * 见 docs/224。
 */
import { resolveAppAgent } from './appAgent.mjs';

const SURFACE = '/sdk/v1/embed/agents';

/** 与 server.mjs / sdkChat.mjs 同口径：优先 Authorization，退化 ?token=。 */
function bearerOf(req, url) {
  const h = req.headers.authorization || req.headers.Authorization || '';
  const m = String(h).match(/^Bearer\s+(.+)$/i);
  if (m) return m[1].trim();
  const q = url.searchParams.get('token');
  return q ? q.trim() : '';
}

/** 应用 slug → 该应用在引擎里注册的 MCP 服务器 id（app_social_growth）。 */
const serverIdOf = (slug) => `app_${String(slug || '').replace(/-/g, '_')}`;

/** 这台服务器是不是本应用的：id 精确相等，或 url 以 /app/<slug>/mcp 结尾。 */
function isAppServer(entry, id, slug) {
  if (id === serverIdOf(slug)) return true;
  const url = String(entry?.url || '');
  return !!slug && url.replace(/\/+$/, '').endsWith(`/app/${slug}/mcp`);
}

export async function sdkAgentRoutes(req, res, pathname, url, ctx) {
  if (pathname !== SURFACE) return false;
  if (req.method !== 'GET') return false;

  const { embed, one, ENGINE, bridgeEngineSession, send } = ctx;
  const tok = embed.verifyToken(bearerOf(req, url));
  const app = tok ? embed.appById(tok.app_id) : null;
  const cors = embed.corsHeaders(req, app);

  if (!tok) { send(res, 401, { ok: false, code: 'unauthenticated', reason: '票据无效或已过期' }, cors); return true; }
  if (!tok.user_id || !tok.org_id) { send(res, 403, { ok: false, code: 'identity_missing', reason: '票据缺身份' }, cors); return true; }

  // 身份不信任票据里的角色（与 chat / invoke 同一口径）：现查 accounts，查不到 = 已不在该组织
  const acc = one(
    'SELECT username, role, team_id, avatar_resource_id FROM accounts WHERE tenant = ? AND user_id = ?',
    tok.org_id, tok.user_id,
  );
  if (!acc) { send(res, 403, { ok: false, code: 'identity_missing', reason: '用户非该组织成员' }, cors); return true; }

  if (!ENGINE) { send(res, 503, { ok: false, code: 'engine_unavailable', reason: '未配置 ENGINE_URL' }, cors); return true; }
  let pair = null;
  try {
    // org_id 必须带：桥的引擎账号名是 b_<org>_<user>，漏了会落到 b_org_* 这个不存在的镜像账号上，
    // 表现为"智能体对、工作区对、工具全空"（2026-11-28 实测踩过一次）。
    pair = await bridgeEngineSession({
      user_id: tok.user_id, org_id: tok.org_id, username: acc.username, role: acc.role || 'member',
    });
  } catch { pair = null; }
  if (!pair) { send(res, 503, { ok: false, code: 'engine_unavailable', reason: '换引擎会话失败' }, cors); return true; }

  // init 要透传：resolveAppAgent 可能 POST 建会话，缺 content-type 会让引擎解析不出 JSON（400）
  const eng = async (path, init = {}) => {
    try {
      const r = await fetch(new URL(path, ENGINE), {
        ...init,
        headers: { 'content-type': 'application/json', cookie: pair, ...(init.headers || {}) },
        signal: AbortSignal.timeout(20_000),
      });
      const data = await r.json().catch(() => null);
      return { ok: r.ok, status: r.status, data };
    } catch {
      return { ok: false, status: 0, data: null };
    }
  };

  const groupsRes = await eng('/api/groups');
  if (!groupsRes.ok) { send(res, 502, { ok: false, code: 'engine_error', reason: '读取会话失败' }, cors); return true; }
  const groups = (groupsRes.data && groupsRes.data.groups) || {};
  const homeJid = Object.keys(groups).find((jid) => groups[jid] && groups[jid].is_my_home)
    || Object.keys(groups).find((jid) => groups[jid] && groups[jid].kind === 'home');
  if (!homeJid) { send(res, 404, { ok: false, code: 'no_home', reason: '该账号在引擎里还没有工作台会话' }, cors); return true; }
  const home = groups[homeJid] || {};

  // 工具清单读不到不算失败：智能体照常返回，工具行标「未知」
  const mcpRes = await eng('/api/mcp-servers');
  const servers = (mcpRes.ok && Array.isArray(mcpRes.data?.servers)) ? mcpRes.data.servers : null;

  let tools = { mounted: false, server_id: serverIdOf(tok && app ? app.slug : ''), description: null, enabled: false, total_servers: servers ? servers.length : null, known: !!servers };
  if (servers) {
    for (const s of servers) {
      if (s && isAppServer(s, s.id, app && app.slug)) {
        tools = {
          mounted: true,
          server_id: s.id || tools.server_id,
          description: s.description || s.name || null,
          enabled: s.enabled !== false,
          total_servers: servers.length,
          known: true,
        };
        break;
      }
    }
  }

  // 应用配了岗位智能体（config/app-agents.json）→ 报它；没配才报工作台内置智能体。
  // 解析失败不报错：退回工作台智能体，页面照常可用（docs/224 §3）。
  let appAgent = null;
  try {
    appAgent = app ? await resolveAppAgent({ eng, slug: app.slug, appName: app.name, userId: tok.user_id }) : null;
  } catch { appAgent = null; }

  const agent = appAgent
    ? {
        id: appAgent.profileId,
        name: appAgent.name || home.name || '应用智能体',
        source: 'app',
        workspace: { jid: appAgent.jid, folder: appAgent.folder, name: null },
        avatar: appAgent.avatar,
        tools,
      }
    : {
        // profile 缺失时退化到工作区坐标，前端只用它做 key / 展示，不做寻址
        id: home.agent_profile_id || `workspace:${home.folder || homeJid}`,
        name: home.agent_profile_name || home.name || '工作台智能体',
        source: 'workspace',
        workspace: { jid: homeJid, folder: home.folder || null, name: home.name || null },
        avatar: {
          emoji: home.agent_profile_avatar_emoji || null,
          color: home.agent_profile_avatar_color || null,
          url: home.agent_profile_avatar_url || null,
        },
        tools,
      };

  send(res, 200, {
    ok: true,
    app: app ? { id: app.id, slug: app.slug, name: app.name } : null,
    agents: [agent],
  }, cors);
  return true;
}
