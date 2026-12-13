#!/usr/bin/env node
/**
 * 贾维斯 · 智能应用 MVP v1（docs/CR-021 §10）
 *
 * 零依赖：node:http + 静态 HTML。不 import 底座任何源码。
 * 身份走平台票据链（授权 code → 5 分钟 token → 应用会话），数据不落本地。
 *
 * 端点：
 *   GET  /health          健康检查
 *   GET  /auth/start      跳平台授权（同 host）
 *   GET  /auth/callback   code 换 token，发 jarvis_sid
 *   GET  /logout          清会话
 *   GET  /api/me          当前账号（user_id / org_id）
 *   POST /mcp                 MCP JSON-RPC（平台反代专用，签名校验）
 *   GET|POST /api/records     成长记录（四域）
 *   GET|POST /api/goals       目标
 *   GET|POST /api/tasks       助理待办
 *   GET  /api/chat/info       会话坐标（chat_jid / title，缓存 5 分钟）
 *   GET  /api/chat/messages   历史消息（透传平台）
 *   POST /api/chat/send       发一条（立即 202，不等平台 90s 轮询）
 *   GET  /api/embed/chat      【v1 遗留】平台对话地址，v2 自建界面后不再使用
 *
 * 环境变量（.env）：PORT / PLATFORM_BASE / PLATFORM_PUBLIC / APP_ID / APP_SECRET / APP_ORIGIN / PUBLIC_URL
 *                   APP_TOOL_SECRET（MCP 验签，须与底座一致）
 *
 * PLATFORM_BASE  = 服务端内网地址（换票 / 调 SDK），容器里用 127.0.0.1:8787
 * PLATFORM_PUBLIC = 浏览器侧平台地址（跳授权），线上填 https://erp.sanshiai.com/base-test。
 *                  两者必须分开：浏览器跳到内网地址必挂；服务端 fetch 公网地址会绕回自己。
 *                  不设时回落到旧行为（本地同机 localhost 可用）。
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { handleMcpRpc, verifyPlatformHeaders } from './mcp.mjs';
import { TABLES, insertRow, listRows } from './data-store.mjs';
import {
  createApp, listApps, getApp, appCounts, addField,
  listAppRows, getAppRow, insertAppRow, updateAppRow, deleteAppRow,
} from './app-store.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
try {
  const envFile = path.join(HERE, '.env');
  for (const line of fs.readFileSync(envFile, 'utf8').split('\n')) {
    const m = /^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
} catch { /* 本地开发可无 .env，用默认值 */ }

const PORT = Number(process.env.PORT || 8904);
const PLATFORM = String(process.env.PLATFORM_BASE || 'http://localhost:8787').replace(/\/+$/, '');
const PLATFORM_PUBLIC = String(process.env.PLATFORM_PUBLIC || '').replace(/\/+$/, '');
const APP_ID = process.env.APP_ID || '';
const APP_SECRET = process.env.APP_SECRET || '';
const PUBLIC_URL = String(process.env.PUBLIC_URL || `http://localhost:${PORT}`).replace(/\/+$/, '');

/**
 * 平台地址跟随「当前访问的 host」：平台登录态是 host 级 cookie，
 * localhost 与 127.0.0.1 互不相认。直连调试用 PLATFORM_BASE；
 * 经平台反代时用浏览器 host + x-forwarded-prefix 前缀。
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
  // docs/240 B0：线上浏览器必须跳到公网平台地址，不能跳 PLATFORM_BASE（内网）。
  if (PLATFORM_PUBLIC) return PLATFORM_PUBLIC;
  const fwd = String(req.headers['x-forwarded-prefix'] || '');
  const cut = fwd.indexOf('/app/');
  if (cut >= 0) {
    const host = String(req.headers.host || '').trim();
    if (host) {
      const proto = String(
        req.headers['x-forwarded-proto'] || (host.includes(':') ? 'http' : 'https'),
      ).split(',')[0].trim() || 'https';
      return `${proto}://${host}${cut > 0 ? fwd.slice(0, cut) : ''}`;
    }
  }
  return PLATFORM;
}

// ── 会话（MVP：内存；token 5 分钟，发凭据时留 10 秒安全余量） ──────────
const sessions = new Map();
function cookie(req, key) {
  for (const part of (req.headers.cookie || '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === key) return decodeURIComponent(v.join('='));
  }
  return '';
}
function session(req) {
  const sid = cookie(req, 'jarvis_sid');
  const s = sid && sessions.get(sid);
  if (!s || s.expiresAt < Date.now()) return null;
  return { sid, ...s };
}
const json = (res, code, body) => {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
};

/** docs/265 §4：错误码 → HTTP 状态。业务错误不返回 500。 */
const APP_ERR_STATUS = {
  APP_NOT_FOUND: 404,
  ROW_NOT_FOUND: 404,
  SCHEMA_INVALID: 400,
  FIELD_TYPE_UNKNOWN: 400,
  FIELD_REQUIRED: 400,
  FIELD_OPTION_INVALID: 400,
  REF_NOT_FOUND: 400,
  APP_SCHEMA_CONFLICT: 409,
  // docs/267：改定义（加字段）
  APP_READONLY: 403,   // 内置应用（owner 为 NULL）
  APP_FORBIDDEN: 403,  // 别人的应用
  FIELD_EXISTS: 409,   // 字段重名
  SCHEMA_DRIFT: 409,   // 定义与物理表不一致
};
const appFail = (res, e) => json(res, APP_ERR_STATUS[e?.code] || 500, {
  ok: false, code: e?.code || 'internal_error', reason: String(e?.message || e),
});
async function sdk(token, p, init) {
  const r = await fetch(PLATFORM + p, {
    ...init,
    headers: { ...(init?.headers || {}), authorization: `Bearer ${token}` },
  }).catch(() => null);
  const data = r ? await r.json().catch(() => ({})) : {};
  return { status: r?.status ?? 502, data };
}

/** 读 JSON 请求体（体积上限 32KB，够一条消息）。 */
function readJson(req, limit = 32 * 1024) {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (c) => {
      raw += c;
      if (raw.length > limit) { raw = ''; req.destroy(); resolve({}); }
    });
    req.on('end', () => { try { resolve(JSON.parse(raw || '{}')); } catch { resolve({}); } });
    req.on('error', () => resolve({}));
  });
}

/**
 * 会话坐标：chat_jid 对同一账号是稳定的，缓存 5 分钟，省掉每轮一次往返。
 * 缓存挂在 session 上，换票/重登自然失效。
 */
const INFO_TTL_MS = 5 * 60_000;
async function chatInfo(s) {
  if (s.chat && s.chat.at + INFO_TTL_MS > Date.now()) return { ok: true, data: s.chat.data };
  const r = await sdk(s.token, '/sdk/v1/embed/chat');
  if (r.status !== 200 || !r.data?.ok) return { ok: false, status: r.status, data: r.data };
  const data = { chat_jid: r.data.chat_jid, title: r.data.title || null };
  s.chat = { at: Date.now(), data };
  return { ok: true, data };
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', PUBLIC_URL);
  const p = url.pathname;

  if (p === '/health' && req.method === 'GET') return json(res, 200, { ok: true, app: 'jarvis' });

  // ── T3：MCP 通道。不带浏览器会话，只认平台反代注入的签名头 ──────────────
  if (p === '/mcp' && req.method === 'POST') {
    const ident = verifyPlatformHeaders(req.headers);
    if (!ident) {
      return json(res, 401, { ok: false, code: 'invalid_signature', reason: '签名缺失/无效或已过期，请从平台调用' });
    }
    if (APP_ID && ident.appId !== APP_ID) {
      return json(res, 403, { ok: false, code: 'app_not_enabled', reason: '应用未对该组织开启' });
    }
    try {
      const body = await readJson(req);
      return json(res, 200, handleMcpRpc(body, ident));
    } catch (e) {
      return json(res, 500, { ok: false, code: 'tool_execution_failed', reason: String(e?.message || e) });
    }
  }

  if (p === '/auth/start') {
    if (!APP_ID) return json(res, 500, { error: '未配置 APP_ID' });
    const target = `${platformFor(req)}/sdk/v1/authorize?app_id=${encodeURIComponent(APP_ID)}&redirect_uri=${encodeURIComponent(reqOrigin(req) + '/auth/callback')}`;
    res.writeHead(302, { location: target, 'cache-control': 'no-store' });
    return res.end();
  }
  if (p === '/auth/callback') {
    const code = url.searchParams.get('weave_code') || '';
    if (!code) { res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' }); return res.end('缺 weave_code'); }
    // 换票走内网 PLATFORM_BASE：浏览器 Host 可能是平台域名，在容器里 fetch 它等于访问自己。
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
    sessions.set(sid, {
      token: data.token,
      expiresAt: Date.now() + Math.max(30, (data.expires_in || 300) - 10) * 1000,
      orgId: data.org_id,
      userId: data.user_id || data.userId || 'unknown',
    });
    res.writeHead(302, {
      location: `${appPrefix(req)}/`,
      'set-cookie': `jarvis_sid=${sid}; Path=/; HttpOnly; SameSite=Lax; Max-Age=1800`,
      'cache-control': 'no-store',
    });
    return res.end();
  }
  if (p === '/logout') {
    sessions.delete(cookie(req, 'jarvis_sid'));
    res.writeHead(302, { location: `${appPrefix(req)}/`, 'set-cookie': 'jarvis_sid=; Path=/; Max-Age=0' });
    return res.end();
  }

  if (p.startsWith('/api/')) {
    const s = session(req);
    if (!s) return json(res, 401, { ok: false, code: 'relogin', reason: '会话不存在或已过期，请从工作台重新进入' });
    try {
      if (p === '/api/me' && req.method === 'GET') {
        return json(res, 200, { ok: true, user_id: s.userId, org_id: s.orgId });
      }

      // ── docs/265：AnyApp。定义全局、数据按 (org_id,user_id) 隔离 ────────
      if (p === '/api/apps' && req.method === 'GET') {
        const list = listApps(s.orgId, s.userId).map((a) => ({
          ...a, counts: appCounts(s.orgId, s.userId, a.id),
        }));
        return json(res, 200, { ok: true, apps: list });
      }
      if (p === '/api/apps' && req.method === 'POST') {
        try {
          const schema = createApp(s.orgId, s.userId, await readJson(req));
          return json(res, 201, { ok: true, app: { id: schema.id, title: schema.title, icon: schema.icon, home: schema.home } });
        } catch (e) { return appFail(res, e); }
      }

      // docs/267：改定义——加字段（后端同步物理列 + 定义 + 视图，前端 0 行）
      const fieldMatch = /^\/api\/apps\/([a-z][a-z0-9_]{1,31})\/fields$/.exec(p);
      if (fieldMatch) {
        if (req.method !== 'POST') {
          return json(res, 405, { ok: false, code: 'method_not_allowed', reason: '加字段只支持 POST' });
        }
        try {
          const body = await readJson(req);
          const out = addField(s.orgId, s.userId, fieldMatch[1],
            String(body?.entity || ''), body?.field || body);
          return json(res, 201, { ok: true, ...out });
        } catch (e) { return appFail(res, e); }
      }

      const appMatch = /^\/api\/apps\/([a-z][a-z0-9_]{1,31})(\/rows(?:\/([^/]+))?)?$/.exec(p);
      if (appMatch) {
        const key = appMatch[1];
        const rowsPath = appMatch[2] || '';
        const rowId = appMatch[3] ? decodeURIComponent(appMatch[3]) : '';
        const entity = url.searchParams.get('entity') || '';
        try {
          if (!rowsPath && req.method === 'GET') {
            return json(res, 200, { ok: true, app: getApp(s.orgId, s.userId, key) });
          }
          if (rowsPath && !rowId) {
            if (req.method === 'GET') {
              return json(res, 200, {
                ok: true,
                rows: listAppRows(s.orgId, s.userId, key, {
                  entity, limit: url.searchParams.get('limit'), order: url.searchParams.get('order'),
                }),
              });
            }
            if (req.method === 'POST') {
              const body = await readJson(req);
              const row = insertAppRow(s.orgId, s.userId, key, {
                entity: body?.entity || entity, data: body?.data || body,
              });
              return json(res, 201, { ok: true, row });
            }
          }
          if (rowsPath && rowId) {
            if (req.method === 'GET') {
              return json(res, 200, { ok: true, row: getAppRow(s.orgId, s.userId, key, entity, rowId) });
            }
            if (req.method === 'PATCH') {
              return json(res, 200, { ok: true, row: updateAppRow(s.orgId, s.userId, key, entity, rowId, await readJson(req)) });
            }
            if (req.method === 'DELETE') {
              deleteAppRow(s.orgId, s.userId, key, entity, rowId);
              return json(res, 200, { ok: true, deleted: true });
            }
          }
          return json(res, 405, { ok: false, code: 'method_not_allowed', reason: '不支持的方法' });
        } catch (e) { return appFail(res, e); }
      }

      // ── T4：应用自有数据三表（强制按 org_id + user_id 隔离） ───────────
      const dataTable = /^\/api\/(records|goals|tasks)$/.exec(p)?.[1];
      if (dataTable) {
        const cfg = TABLES[dataTable];
        if (req.method === 'GET') {
          const opts = { limit: url.searchParams.get('limit') || 100 };
          for (const key of cfg.filters) opts[key] = url.searchParams.get(key) || undefined;
          return json(res, 200, { ok: true, rows: listRows(dataTable, s.orgId, s.userId, opts) });
        }
        if (req.method === 'POST') {
          const body = await readJson(req);
          for (const key of cfg.required) {
            if (!String(body?.[key] ?? '').trim()) {
              return json(res, 400, { ok: false, code: 'missing_field', reason: `${key} 必填` });
            }
          }
          try {
            const row = insertRow(dataTable, s.orgId, s.userId, body);
            return json(res, 201, { ok: true, row });
          } catch (e) {
            return json(res, 400, { ok: false, code: 'invalid_payload', reason: String(e?.message || e) });
          }
        }
        return json(res, 405, { ok: false, code: 'method_not_allowed', reason: '仅支持 GET / POST' });
      }

      // ── v2 自建对话界面 ────────────────────────────────────────────────
      if (p === '/api/chat/info' && req.method === 'GET') {
        const r = await chatInfo(s);
        if (!r.ok) {
          if (r.status === 401) { sessions.delete(s.sid); return json(res, 401, { ok: false, code: 'relogin', reason: '票据已过期，请重新进入' }); }
          return json(res, r.status === 200 ? 502 : r.status, {
            ok: false, code: r.data?.code || 'engine_error', reason: r.data?.reason || '会话服务不可用',
          });
        }
        return json(res, 200, { ok: true, ...r.data });
      }
      if (p === '/api/chat/messages' && req.method === 'GET') {
        const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 40, 1), 200);
        const r = await sdk(s.token, `/sdk/v1/embed/chat/messages?limit=${limit}`);
        if (r.status === 401) { sessions.delete(s.sid); return json(res, 401, { ok: false, code: 'relogin', reason: '票据已过期，请重新进入' }); }
        if (r.status !== 200 || !r.data?.ok) {
          return json(res, r.status === 200 ? 502 : r.status, {
            ok: false, code: r.data?.code || 'engine_error', reason: r.data?.reason || '读取历史失败',
          });
        }
        return json(res, 200, { ok: true, chat_jid: r.data.chat_jid, messages: r.data.messages || [] });
      }
      if (p === '/api/chat/send' && req.method === 'POST') {
        const body = await readJson(req);
        const content = String((body && body.content) || '').trim();
        if (!content) return json(res, 400, { ok: false, code: 'empty_content', reason: '写点东西再发送' });
        if (content.length > 8000) return json(res, 400, { ok: false, code: 'too_long', reason: '消息太长了，拆开说' });
        // 平台侧 POST 是阻塞式（最长 90s 轮询助手回复）。这里只做「受理」：
        // 不 await，让它自己跑完；助手回复由前端轮询 /api/chat/messages 取。
        sdk(s.token, '/sdk/v1/embed/chat/messages', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ content }),
        }).catch(() => {});
        return json(res, 202, { ok: true, accepted: true });
      }
      if (p === '/api/embed/chat' && req.method === 'GET') {
        // 224 实测：深链 /chat/<folder> 会按平台账号重解析成空白会话，故不带 folder。
        return json(res, 200, { ok: true, url: `${platformFor(req)}/chat?embed=1` });
      }
      // 应用会话存在性验证（MVP 不转发消息，只验证平台侧会话可建）
      if (p === '/api/chat/session' && req.method === 'GET') {
        const r = await sdk(s.token, '/sdk/v1/embed/chat');
        if (r.status === 401) { sessions.delete(s.sid); return json(res, 401, { error: '票据已过期，请重新进入' }); }
        if (r.status !== 200 || !r.data?.ok) {
          return json(res, r.status === 200 ? 502 : r.status, { error: r.data?.reason || r.data?.code || '会话服务不可用' });
        }
        return json(res, 200, { ok: true, chat_jid: r.data.chat_jid, title: r.data.title || null });
      }
      return json(res, 404, { error: 'not_found' });
    } catch (e) {
      return json(res, 500, { error: String(e?.message || e) });
    }
  }

  // 静态文件（MVP 只有一个 index.html；防目录穿越）
  {
    const safe = p === '/' ? '/index.html' : p;
    if (/^\/(?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+$/.test(safe) && !safe.includes('..')) {
      const file = path.join(HERE, 'public', safe);
      if (file.startsWith(path.join(HERE, 'public')) && fs.existsSync(file) && fs.statSync(file).isFile()) {
        const ext = path.extname(file).toLowerCase();
        const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };
        const type = types[ext] || 'application/octet-stream';
        const charset = /^text\//.test(type) ? '; charset=utf-8' : '';
        res.writeHead(200, { 'content-type': type + charset, 'cache-control': 'no-store' });
        return res.end(fs.readFileSync(file));
      }
    }
  }
  return json(res, 404, { error: 'not_found' });
});

server.listen(PORT, () => console.log(`贾维斯 MVP 已启动 :${PORT}  平台=${PLATFORM}  回调=${PUBLIC_URL}/auth/callback`));
