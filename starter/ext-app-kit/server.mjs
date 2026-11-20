#!/usr/bin/env node
/**
 * 接入示例服务（零依赖）。它扮演「视频站」——也就是你那一侧。
 *
 * 它只做三件事，正是接入要做的全部：
 *   1. 浏览器跳平台 authorize，拿一次性 code
 *   2. 服务端拿 code + app_secret 换票据（secret 永不出服务端）
 *   3. 带着票据调 /sdk/v1/embed/*，把结果给自己的页面
 *
 * 跑法：
 *   node connect.mjs ...（生成 .env）
 *   node server.mjs
 *   浏览器打开 http://127.0.0.1:8899
 *
 * 注意：这是**教学用**的最小实现，票据存内存、按进程生命周期。生产该换成
 * 数据库或 Redis，并且把「票据过期」处理成静默重跳一次 authorize，而不是报错。
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { loadEnv } from './env.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
loadEnv(path.join(HERE, '.env'));

const PORT = Number(process.env.PORT || 8899);
const PLATFORM = String(process.env.PLATFORM_BASE || '').replace(/\/+$/, '');
const APP_ID = process.env.APP_ID || '';
const APP_SECRET = process.env.APP_SECRET || '';
const PUBLIC_URL = String(process.env.PUBLIC_URL || `http://127.0.0.1:${PORT}`).replace(/\/+$/, '');
const AGENT_ID = process.env.DEMO_AGENT_ID || '';

if (!PLATFORM || !APP_ID || !APP_SECRET) {
  console.error('缺配置：先跑 node connect.mjs（生成 .env）');
  process.exit(1);
}

/** 浏览器侧会话 → 平台票据。生产要落盘，否则进程一重启所有人都掉线。 */
const sessions = new Map();

const json = (res, code, body) => {
  const text = JSON.stringify(body);
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(text);
};

function cookieOf(req, key) {
  const raw = req.headers.cookie || '';
  for (const part of raw.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === key) return decodeURIComponent(v.join('='));
  }
  return '';
}

function sessionOf(req) {
  const sid = cookieOf(req, 'vsid');
  if (!sid) return null;
  const s = sessions.get(sid);
  if (!s) return null;
  // 票据 5 分钟过期。过期即会话失效 —— 让用户从工作台重进，比静默失败清楚。
  if (s.expiresAt < Date.now()) { sessions.delete(sid); return null; }
  return { sid, ...s };
}

/** 调平台 SDK：把平台的错误码原样带回去，别改写成「系统繁忙」 */
async function sdkGet(token, p) {
  const res = await fetch(PLATFORM + p, { headers: { authorization: `Bearer ${token}` } });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, PUBLIC_URL);
  const p = url.pathname;

  // 首页：静态壳，状态由 /api/summary 决定
  if (p === '/' && req.method === 'GET') {
    const file = path.join(HERE, 'public', 'index.html');
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(fs.readFileSync(file));
    return;
  }

  // ① 跳平台授权。带上平台给的 app_id 和你自己的回调地址。
  //    redirect_uri 的域名必须在平台白名单里，否则平台回 origin_denied。
  if (p === '/auth/start') {
    const target = `${PLATFORM}/sdk/v1/authorize?app_id=${encodeURIComponent(APP_ID)}`
      + `&redirect_uri=${encodeURIComponent(PUBLIC_URL + '/auth/callback')}`;
    res.writeHead(302, { location: target, 'cache-control': 'no-store' });
    res.end();
    return;
  }

  // ② 回调：拿到一次性 code，**服务端**换票据。secret 只在这一步用。
  if (p === '/auth/callback') {
    const code = url.searchParams.get('weave_code') || '';
    if (!code) { res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' }); res.end('缺 weave_code'); return; }

    const r = await fetch(`${PLATFORM}/sdk/v1/embed/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ app_id: APP_ID, code, app_secret: APP_SECRET }),
    }).catch((e) => null);
    const data = r ? await r.json().catch(() => ({})) : {};
    if (!r || !r.ok || !data.token) {
      res.writeHead(400, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<meta charset="utf-8"><p>换票失败：${data.code || 'network_error'} — ${data.reason || ''}</p>`
        + '<p><a href="/auth/start">重试</a></p>');
      return;
    }

    const sid = randomUUID();
    sessions.set(sid, {
      token: data.token,
      // 平台票据 300 秒；留 10 秒余量，避免卡在边界上
      expiresAt: Date.now() + Math.max(30, (data.expires_in || 300) - 10) * 1000,
      orgId: data.org_id,
      userId: data.user_id,
    });
    res.writeHead(302, {
      location: '/',
      'set-cookie': `vsid=${sid}; Path=/; HttpOnly; SameSite=Lax; Max-Age=1800`,
      'cache-control': 'no-store',
    });
    res.end();
    return;
  }

  if (p === '/logout') {
    sessions.delete(cookieOf(req, 'vsid'));
    res.writeHead(302, { location: '/', 'set-cookie': 'vsid=; Path=/; Max-Age=0' });
    res.end();
    return;
  }

  // ③ 读平台数据：待办 + 概览。两个端点都是只读、都要票据。
  if (p === '/api/summary') {
    const s = sessionOf(req);
    if (!s) return json(res, 401, { ok: false, code: 'relogin', reason: '会话不存在或已过期，请从工作台重新进入' });
    const [tasks, stats] = await Promise.all([
      sdkGet(s.token, '/sdk/v1/embed/tasks/mine?limit=5'),
      sdkGet(s.token, '/sdk/v1/embed/stats'),
    ]);
    if (tasks.status === 401) {
      sessions.delete(s.sid);
      return json(res, 401, { ok: false, code: 'relogin', reason: '平台票据已过期，请重新进入' });
    }
    return json(res, 200, {
      ok: true, org_id: s.orgId, user_id: s.userId,
      items: tasks.data.items || [], stats: stats.data.stats || null,
    });
  }

  // ④ 入站：用平台的智能体干活。消耗按调用者账号记在平台上，你这边不用算钱。
  if (p === '/api/invoke' && req.method === 'POST') {
    const s = sessionOf(req);
    if (!s) return json(res, 401, { ok: false, code: 'relogin', reason: '请重新进入' });
    if (!AGENT_ID) return json(res, 400, { ok: false, code: 'no_agent', reason: '未配 DEMO_AGENT_ID' });

    let raw = '';
    for await (const chunk of req) raw += chunk;
    let body = {};
    try { body = JSON.parse(raw || '{}'); } catch { /* 空体/坏 JSON 一律当空 */ }
    const input = String(body.input || '').trim();
    if (!input) return json(res, 400, { ok: false, code: 'empty_input', reason: '写点东西再提交' });

    const r = await fetch(`${PLATFORM}/sdk/v1/embed/agent/${encodeURIComponent(AGENT_ID)}/invoke`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${s.token}` },
      body: JSON.stringify({ input, ref_id: `video-${Date.now()}` }),
    }).catch((e) => null);
    const data = r ? await r.json().catch(() => ({})) : {};
    return json(res, r ? r.status : 502, data);
  }

  json(res, 404, { ok: false, code: 'not_found' });
});

server.listen(PORT, () => {
  console.log(`\n视频站示例已起：http://127.0.0.1:${PORT}`);
  console.log(`  平台     ${PLATFORM}`);
  console.log(`  回调     ${PUBLIC_URL}/auth/callback`);
  console.log(`  应用     ${APP_ID}\n`);
});
