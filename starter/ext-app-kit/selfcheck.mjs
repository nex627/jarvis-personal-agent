#!/usr/bin/env node
/**
 * 接入自检：不打开浏览器，把整条票据链跑一遍。
 *
 * 它断言的不是「页面好不好看」，而是**边界**：白名单到底生效了没、密钥错了会不会拒、
 * 票据能不能摸到管理接口。这些点肉眼点不出来，只能拿脚本打。
 *
 * 用法：
 *   node selfcheck.mjs --org sszz --username admin [--exchange-key <k>]
 *   node selfcheck.mjs --cookie "base_sid=..."        # 已有会话时
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEnv } from './env.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

// --env 允许指向应用自己的 .env（同机部署时密钥在 /opt/apps/<slug>/.env，不在这里）
const ENV_PATH = (() => {
  const i = process.argv.indexOf('--env');
  const v = i !== -1 ? process.argv[i + 1] : '';
  return v && !v.startsWith('--') ? v : path.join(HERE, '.env');
})();
loadEnv(ENV_PATH);

function arg(name, def = '') {
  const i = process.argv.indexOf(`--${name}`);
  if (i === -1) return def;
  const v = process.argv[i + 1];
  return v && !v.startsWith('--') ? v : 'true';
}

const PLATFORM = String(arg('platform', process.env.PLATFORM_BASE)).replace(/\/+$/, '');
const APP_ID = arg('app-id', process.env.APP_ID);
const SECRET = process.env.APP_SECRET || '';
const ORIGIN = new URL(arg('origin', process.env.APP_ORIGIN || 'http://127.0.0.1:8899')).origin;
const ORG = arg('org', process.env.PLATFORM_ORG || 'sanshi');
const USERNAME = arg('username', process.env.PLATFORM_USERNAME || 'admin');
const EXCHANGE_KEY = arg('exchange-key', process.env.BASE_EXCHANGE_KEY);

const results = [];
function check(label, pass, detail = '') {
  results.push({ label, pass });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${label}${detail ? `  — ${detail}` : ''}`);
}
const fatal = (msg) => { console.error(`\n✗ ${msg}\n`); process.exit(1); };

if (!PLATFORM) fatal('缺 PLATFORM_BASE：先跑 connect.mjs，或加 --platform');
if (!APP_ID) fatal('缺 APP_ID：先跑 connect.mjs');
if (!SECRET) fatal('缺 APP_SECRET：先跑 connect.mjs');

// ── 1. 管理员会话（authorize 需要登录态，它签的是「谁」的 code）──────────
async function getCookie() {
  const given = arg('cookie');
  if (given && given !== 'true') return given;
  const res = await fetch(PLATFORM + '/admin/v1/session', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(EXCHANGE_KEY ? { 'x-base-exchange-key': EXCHANGE_KEY } : {}),
    },
    body: JSON.stringify({ org_id: ORG, username: USERNAME }),
  });
  const data = await res.json().catch(() => ({}));
  const sc = res.headers.getSetCookie ? res.headers.getSetCookie() : [res.headers.get('set-cookie') || ''];
  const cookie = String(sc[0] || '').split(';')[0];
  if (!res.ok || !cookie) {
    fatal(`登录失败：${data.code || res.status} — ${data.code === 'bad_exchange_key' ? '补 --exchange-key' : (data.reason || '')}`);
  }
  return cookie;
}

const cookie = await getCookie();
check('管理员会话', !!cookie, `${ORG}/${USERNAME}`);

// ── 2. authorize：拿到一次性 code（顺带验证「组织已开启」+「白名单」）────
const redirectUri = `${ORIGIN}/auth/callback`;
async function authorize() {
  const url = `${PLATFORM}/sdk/v1/authorize?app_id=${encodeURIComponent(APP_ID)}&redirect_uri=${encodeURIComponent(redirectUri)}`;
  const res = await fetch(url, { headers: { cookie }, redirect: 'manual' });
  const loc = res.headers.get('location') || '';
  const m = loc.match(/[?&]weave_code=([^&]+)/);
  return { status: res.status, loc, code: m ? decodeURIComponent(m[1]) : '' };
}

let grant = await authorize();
if (!grant.code && grant.loc.startsWith('/login')) {
  // 子路径部署的老毛病：未登录跳转丢了前缀，落到别的站点。这里直接说明白。
  console.error('\n  提示：authorize 把未登录请求重定向到了 ' + grant.loc);
  console.error('  说明这个会话没被认出来（cookie 没带上），或平台挂在子路径下跳转丢前缀。\n');
}
check('authorize 签出授权码', !!grant.code, grant.code ? 'weave_code 已取得' : (grant.loc || `HTTP ${grant.status}`));
if (!grant.code) { summarize(); }

// ── 3. 反例：密钥错必须 401（这一步不该消耗 code）──────────────────────
{
  const res = await fetch(`${PLATFORM}/sdk/v1/embed/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ app_id: APP_ID, code: grant.code, app_secret: 'sk_definitely_wrong' }),
  });
  const data = await res.json().catch(() => ({}));
  check('错误密钥被拒', res.status === 401 && data.code === 'bad_secret', `${res.status} ${data.code || ''}`);
}

// ── 4. 换票 ───────────────────────────────────────────────────────────
let token = '';
{
  let res = await fetch(`${PLATFORM}/sdk/v1/embed/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ app_id: APP_ID, code: grant.code, app_secret: SECRET }),
  });
  let data = await res.json().catch(() => ({}));
  // 万一实现改成「先校验 code 再校验 secret」，上一步会把 code 消耗掉，这里补一次
  if (!res.ok && (data.code === 'code_used' || data.code === 'code_expired')) {
    grant = await authorize();
    res = await fetch(`${PLATFORM}/sdk/v1/embed/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ app_id: APP_ID, code: grant.code, app_secret: SECRET }),
    });
    data = await res.json().catch(() => ({}));
  }
  token = data.token || '';
  check('服务端换票', res.ok && !!token,
    res.ok ? `有效期 ${data.expires_in}s，org=${data.org_id}` : `${data.code} — ${data.reason || ''}`);
  if (!token) { summarize(); }
}

const sdk = (p) => fetch(PLATFORM + p, {
  headers: { authorization: `Bearer ${token}`, origin: ORIGIN },
});

// ── 5. 数据面三端点 ────────────────────────────────────────────────────
{
  const res = await sdk('/sdk/v1/embed/tasks/mine?limit=3');
  const data = await res.json().catch(() => ({}));
  check('读待办', res.ok && Array.isArray(data.items), `${(data.items || []).length} 条`);
  const acao = res.headers.get('access-control-allow-origin');
  check('白名单生效（CORS 头）', acao === ORIGIN, acao ? `ACAO=${acao}` : '没回 ACAO —— 白名单里没有这个域');
}
{
  const res = await sdk('/sdk/v1/embed/stats');
  const data = await res.json().catch(() => ({}));
  check('读概览', res.ok && !!data.stats);
}
{
  const res = await sdk('/sdk/v1/embed/health');
  const data = await res.json().catch(() => ({}));
  check('应用健康', res.ok && data.ok !== false, data.ok === false ? String(data.reason || '') : '');
}

// ── 6. 反例：越权与非白名单 ────────────────────────────────────────────
{
  const res = await fetch(`${PLATFORM}/sdk/v1/embed/tasks/mine`, {
    headers: { authorization: 'Bearer wt_not_a_real_token', origin: ORIGIN },
  });
  check('伪造票据被拒', res.status === 401, String(res.status));
}
{
  const res = await fetch(`${PLATFORM}/sdk/v1/embed/tasks/mine`, {
    headers: { authorization: `Bearer ${token}`, origin: 'https://evil.example' },
  });
  const acao = res.headers.get('access-control-allow-origin');
  check('非白名单域拿不到 CORS 头', !acao, acao ? `意外回了 ${acao}` : '无 ACAO，符合预期');
}
{
  // 票据只能碰 /sdk/v1/*：拿它去摸管理接口，必须被拒
  const res = await fetch(`${PLATFORM}/admin/v1/apps`, {
    headers: { authorization: `Bearer ${token}` },
  });
  check('票据摸不到管理接口', res.status === 401 || res.status === 403, String(res.status));
}

summarize();

function summarize() {
  const pass = results.filter((r) => r.pass).length;
  const all = results.length;
  console.log(`\n${pass === all ? '✓' : '✗'} ${pass}/${all} 通过`);
  if (pass !== all) {
    console.log('\n常见原因：');
    console.log('  · 「authorize 签出授权码」失败 → 组织没开启该应用（app_not_enabled），让平台先开');
    console.log('  · 「白名单生效」失败 → APP_ORIGIN 与平台 origin_allow 不一致（注意端口和 https）');
    console.log('  · 「服务端换票」失败 → APP_SECRET 过期了，重跑 connect.mjs --rotate');
    process.exit(1);
  }
}
