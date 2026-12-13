/**
 * 外部智能应用 · 对话转发（/sdk/v1/embed/chat*）
 *
 * 为什么有这个文件（docs/212）：
 *   SDK 票据只能碰 /sdk/v1/embed/*，而真正的对话能力在引擎（/api/messages）。
 *   底座本来就有到引擎的服务间桥（server.mjs 的 bridgeEngineSession）——
 *   票据换到底座 user，再用 b_<org>_<user> 换一张引擎会话，就能调引擎既有接口。
 *   所以这里不实现对话，只做「认证 + 转发 + 整形」。
 *
 * 边界（写下来免得后来人误会）：
 *   · 引擎 src/ 一行不改，只调用它已有的 /api/groups 与 /api/messages
 *   · 身份是**引擎账号本身**（docs/238）：票据里带 engine_username，按它桥；
 *     平台 user_id 只管成员校验与记账，不再用来现算 b_<org>_<user> 的影子名
 *   · 计费：不经过 invokeAgent，ledger 不记账、积分不扣 —— 对外售卖前必须补
 *   · v1 非流式：/api/messages 只回受理回执，助手回复靠轮询消息表拿到，整段返回
 */
import { resolveAppAgent } from './appAgent.mjs';

const WAIT_MS = 90_000;   // 等助手回复的上限（首次可能要起容器）
const POLL_MS = 800;
const HISTORY_LIMIT = 40;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const SYSTEM_SENDER = '__system__';
const AGENT_SENDER = 'happyclaw-agent';

/** 引擎消息 → 应用消息。role 口径：系统内置 agent 发出的算 assistant，其余算 user。 */
function mapMessage(m) {
  if (!m) return null;
  return {
    id: m.id,
    role: m.sender === AGENT_SENDER ? 'assistant' : 'user',
    content: String(m.content || ''),
    sender_name: m.sender_name || null,
    created_at: m.timestamp || m.created_at || null,
  };
}

export async function sdkChatRoutes(req, res, pathname, url, ctx) {
  const { embed, one, ENGINE, bridgeEngineSession, send, readBody } = ctx;

  if (pathname !== '/sdk/v1/embed/chat' && pathname !== '/sdk/v1/embed/chat/messages') return false;

  const m = req.method;
  if (!(m === 'GET' || m === 'POST')) return false;
  if (m === 'POST' && pathname !== '/sdk/v1/embed/chat/messages') return false;

  // ── ① 认票 ────────────────────────────────────────────────────────────
  const tok = embed.verifyToken(bearerOf(req, url));
  const cors = embed.corsHeaders(req, tok && embed.appById(tok.app_id));
  if (!tok) { send(res, 401, { ok: false, code: 'unauthenticated', reason: '票据无效或已过期' }, cors); return true; }
  if (!tok.user_id || !tok.org_id) {
    send(res, 403, { ok: false, code: 'identity_missing', reason: '票据缺身份' }, cors); return true;
  }

  // 身份不信任票据里的角色（与 invoke 同一口径）：现查 accounts，查不到=已不在该组织
  const acc = one(
    'SELECT username, role, team_id, avatar_resource_id, engine_user_id FROM accounts WHERE tenant = ? AND user_id = ?',
    tok.org_id, tok.user_id,
  );
  if (!acc) { send(res, 403, { ok: false, code: 'identity_missing', reason: '用户非该组织成员' }, cors); return true; }

  // docs/238：票据里的引擎身份必须仍是这条成员行的绑定对象（防串号）。
  // 组织把这个成员停用/改绑后，旧票据立刻失效。
  if (tok.engine_user_id && acc.engine_user_id && acc.engine_user_id !== tok.engine_user_id) {
    send(res, 403, { ok: false, code: 'identity_missing', reason: '身份已变更，请重新授权' }, cors);
    return true;
  }

  // 平台身份不得对话（docs/236 M4）。上面按 accounts 现查通常已挡住 console_*，
  // 这里再判前缀：万一哪天 console_ 身份被写进 accounts，这是最后一道闸。
  if (String(tok.user_id).startsWith('console_')) {
    send(res, 403, { ok: false, code: 'console_identity_rejected', reason: '平台身份不能对话' }, cors);
    return true;
  }

  const user = {
    user_id: tok.user_id, username: acc.username, org_id: tok.org_id,
    role: acc.role || 'member', team_id: acc.team_id || null, avatar_id: acc.avatar_resource_id || null,
  };

  // ── ② 换引擎会话 ──────────────────────────────────────────────────────
  // docs/238：调用身份用**引擎账号本身**。票据里有 engine_username 就按它桥，
  // 并明确 sendRole:false —— 桥的是引擎已有账号，送 role 会把人家角色/执行模式改掉（§4.2）。
  // 没有 engine_username 的旧票据才回落到镜像名，等 5 分钟票据过期即自然消失。
  if (!ENGINE) { send(res, 503, { ok: false, code: 'engine_unavailable', reason: '未配置 ENGINE_URL' }, cors); return true; }
  let pair = null;
  try {
    pair = await bridgeEngineSession(user, tok.engine_username
      ? { engineUsername: tok.engine_username, sendRole: false }
      : {});
  } catch { pair = null; }
  if (!pair) { send(res, 503, { ok: false, code: 'engine_unavailable', reason: '换引擎会话失败' }, cors); return true; }

  const eng = async (path, init = {}) => {
    const r = await fetch(new URL(path, ENGINE), {
      ...init,
      headers: { 'content-type': 'application/json', cookie: pair, ...(init.headers || {}) },
      signal: AbortSignal.timeout(20_000),
    });
    const data = await r.json().catch(() => null);
    return { ok: r.ok, status: r.status, data };
  };

  // ── ③ 找到这个人的 home 会话（引擎按人建好的，不新建）────────────────────
  const groupsRes = await eng('/api/groups');
  if (!groupsRes.ok) {
    send(res, 502, { ok: false, code: 'engine_error', reason: '读取会话失败' }, cors); return true;
  }
  const groups = (groupsRes.data && groupsRes.data.groups) || {};
  const homeJid = Object.keys(groups).find((jid) => groups[jid] && groups[jid].is_my_home)
    || Object.keys(groups).find((jid) => groups[jid] && groups[jid].kind === 'home');
  if (!homeJid) {
    send(res, 404, { ok: false, code: 'no_home', reason: '该账号在引擎里还没有工作台会话' }, cors); return true;
  }
  const home = groups[homeJid];

  // ── ③b 应用专属智能体（docs/224）────────────────────────────────────────
  // 应用在 config/app-agents.json 里指定了岗位智能体时，对话落到**这个应用自己的会话**，
  // 不占用也不改变用户个人工作台（引擎禁止把 home 换成岗位智能体）。
  // 解析失败一律回落到 home：宁可退回原来的行为，也不能让对话打不开。
  let chatJid = homeJid;
  let chatName = home.name || '对话';
  let chatFolder = home.folder || null;
  try {
    const appRow = embed.appById(tok.app_id);
    const spec = appRow
      ? await resolveAppAgent({ eng, slug: appRow.slug, appName: appRow.name, userId: tok.user_id })
      : null;
    if (spec && spec.jid) {
      chatJid = spec.jid;
      chatName = spec.name || chatName;
      chatFolder = spec.folder || chatFolder;
    }
  } catch { /* 回落 home */ }

  const listMessages = async (limit) => {
    const r = await eng(`/api/groups/${encodeURIComponent(chatJid)}/messages?limit=${limit}`);
    if (!r.ok || !r.data) return null;
    return Array.isArray(r.data.messages) ? r.data.messages : [];
  };

  // ── ④ GET /chat：会话坐标 ──────────────────────────────────────────────
  if (pathname === '/sdk/v1/embed/chat' && m === 'GET') {
    // chat_folder 给应用做深链（平台 /chat/:folder 才能直接落到这个会话）
    send(res, 200, { ok: true, chat_jid: chatJid, chat_folder: chatFolder, title: chatName, agent_kind: 'engine' }, cors);
    return true;
  }

  // ── ⑤ GET /chat/messages：历史 ─────────────────────────────────────────
  if (pathname === '/sdk/v1/embed/chat/messages' && m === 'GET') {
    const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || HISTORY_LIMIT, 1), 200);
    const raw = await listMessages(limit);
    if (raw === null) { send(res, 502, { ok: false, code: 'engine_error', reason: '读取历史失败' }, cors); return true; }
    const messages = raw
      .filter((x) => x.sender !== SYSTEM_SENDER)
      .map(mapMessage)
      .filter(Boolean)
      // 引擎按时间倒序返回，对外统一成先后顺序
      .sort((a, b) => String(a.created_at || '').localeCompare(String(b.created_at || '')));
    send(res, 200, { ok: true, chat_jid: chatJid, messages }, cors);
    return true;
  }

  // ── ⑥ POST /chat/messages：发一轮，等回复 ──────────────────────────────
  const body = await readBody(req);
  const content = String((body && body.content) || '').trim();
  if (!content) { send(res, 400, { ok: false, code: 'empty_content', reason: '写点东西再发送' }, cors); return true; }

  const before = await listMessages(20);
  if (before === null) { send(res, 502, { ok: false, code: 'engine_error', reason: '读取会话失败' }, cors); return true; }
  const seen = new Set(before.map((x) => x.id));

  const posted = await eng('/api/messages', {
    method: 'POST',
    body: JSON.stringify({ chatJid, content }),
  });
  if (!posted.ok) {
    const reason = (posted.data && (posted.data.error || posted.data.reason)) || '发送失败';
    send(res, posted.status === 401 ? 502 : 502, { ok: false, code: 'engine_reject', reason: String(reason) }, cors);
    return true;
  }

  const t0 = Date.now();
  while (Date.now() - t0 < WAIT_MS) {
    await sleep(POLL_MS);
    const cur = await listMessages(20);
    if (cur === null) continue;
    const fresh = cur.filter((x) => !seen.has(x.id));

    const bad = fresh.find((x) => x.sender === SYSTEM_SENDER && /^agent_error/.test(String(x.content || '')));
    if (bad) {
      send(res, 502, { ok: false, code: 'engine_error', reason: String(bad.content || '').slice(0, 300) }, cors);
      return true;
    }
    const reply = fresh.find((x) => x.sender === AGENT_SENDER && String(x.content || '').trim());
    if (reply) {
      const mine = fresh.find((x) => x.sender !== AGENT_SENDER && x.sender !== SYSTEM_SENDER);
      send(res, 200, { ok: true, chat_jid: chatJid, user: mapMessage(mine), assistant: mapMessage(reply) }, cors);
      return true;
    }
  }

  send(res, 504, { ok: false, code: 'timeout', reason: '智能体还在生成，稍后刷新即可' }, cors);
  return true;
}

/** 与 server.mjs 里 bearerOf 同口径：优先 Authorization，退化 ?token=。 */
function bearerOf(req, url) {
  const h = req.headers.authorization;
  if (h) return h;
  const q = url.searchParams.get('token');
  return q ? `Bearer ${q}` : '';
}
