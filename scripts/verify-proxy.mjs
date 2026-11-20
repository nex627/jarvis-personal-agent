#!/usr/bin/env node
/**
 * verify-proxy.mjs —— 底座单端口反代的「通道级」自检。
 *
 * 为什么需要（docs/106 §十一 B）：
 *   2026-11-20 的事故里 HTTP 全绿、只有 /ws 401，业务页面照常打开，
 *   对话过程却完全不回显。这类问题肉眼不可见，只能靠逐通道对照实测。
 *   检查清单写在文档里没人跑，所以固化成一条命令。
 *
 * 为什么零依赖：用 node:http / node:net / node:tls 手工发 upgrade 请求读状态行，
 * 不引 ws。这样宿主、测试服、CI 上都能直接 `node scripts/verify-proxy.mjs`。
 *
 * 用法：
 *   node scripts/verify-proxy.mjs
 *   node scripts/verify-proxy.mjs --base http://127.0.0.1:8787
 *   node scripts/verify-proxy.mjs --cookie "base_sid=..."          # 已登录环境
 *   node scripts/verify-proxy.mjs --base https://erp.sanshiai.com --cookie "base_sid=..."
 *   node scripts/verify-proxy.mjs --origin https://erp.sanshiai.com # 验证生产 Origin
 *   node scripts/verify-proxy.mjs --json
 *
 * 退出码：全部符合期望 → 0；任一不符 → 1。
 */
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import { URL } from 'node:url';

// ─────────────────────────────────────────────── 参数
const argv = process.argv.slice(2);
const opt = (name, def) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : def;
};
const has = (name) => argv.includes(`--${name}`);

const BASE = new URL(opt('base', 'http://127.0.0.1:8787'));
const IS_TLS = BASE.protocol === 'https:';
const PORT = Number(BASE.port) || (IS_TLS ? 443 : 80);
const ORIGIN = opt('origin', BASE.origin);
const USER = opt('user', 'dev_admin');
const ORG = opt('org', 'sanshi');
const COOKIE_OPT = opt('cookie', '');
const TIMEOUT_MS = Number(opt('timeout', '6000'));
const JSON_OUT = has('json');
const SKIP_ORIGIN = has('skip-origin') || ORIGIN === BASE.origin;

// ─────────────────────────────────────────────── 基础请求
function request(path, { method = 'GET', headers = {}, body = '' } = {}) {
  return new Promise((resolve) => {
    const lib = IS_TLS ? https : http;
    const req = lib.request(
      {
        protocol: BASE.protocol,
        hostname: BASE.hostname,
        port: PORT,
        path,
        method,
        headers,
        timeout: TIMEOUT_MS,
        rejectUnauthorized: false,
      },
      (res) => {
        let data = '';
        res.setEncoding('utf8');
        res.on('data', (c) => (data += c));
        res.on('end', () =>
          resolve({ status: res.statusCode || 0, headers: res.headers, body: data }),
        );
      },
    );
    req.on('timeout', () => req.destroy(new Error(`timeout ${TIMEOUT_MS}ms`)));
    req.on('error', (e) => resolve({ status: 0, headers: {}, body: '', error: e.message }));
    if (body) req.write(body);
    req.end();
  });
}

/** 手工发一次 WebSocket 握手，只读状态行 —— 不需要 ws 库 */
function probeWs(path, { cookie = '', origin = null } = {}) {
  return new Promise((resolve) => {
    const socket = IS_TLS
      ? tls.connect({ host: BASE.hostname, port: PORT, servername: BASE.hostname, rejectUnauthorized: false })
      : net.connect({ host: BASE.hostname, port: PORT });

    let buf = '';
    let settled = false;
    const finish = (r) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(r);
    };
    const timer = setTimeout(
      () => finish({ status: 0, error: `timeout ${TIMEOUT_MS}ms` }),
      TIMEOUT_MS,
    );

    socket.on(IS_TLS ? 'secureConnect' : 'connect', () => {
      const lines = [
        `GET ${path} HTTP/1.1`,
        `Host: ${BASE.host}`,
        'Upgrade: websocket',
        'Connection: Upgrade',
        'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
        'Sec-WebSocket-Version: 13',
      ];
      if (origin) lines.push(`Origin: ${origin}`);
      if (cookie) lines.push(`Cookie: ${cookie}`);
      socket.write(lines.join('\r\n') + '\r\n\r\n');
    });
    socket.on('data', (c) => {
      buf += c.toString('latin1');
      const m = buf.match(/^HTTP\/1\.[01] (\d{3})/);
      if (m) finish({ status: Number(m[1]), line: buf.split('\r\n')[0] });
    });
    socket.on('error', (e) => finish({ status: 0, error: e.message }));
    // 服务端直接 destroy（路径不属于反代范围时会这样）不会有响应行，
    // 只有 EOF —— 不处理 close/end 就只能干等到超时。
    socket.on('close', () =>
      finish({ status: 0, error: buf ? 'closed by server' : 'epipe / closed by server' }),
    );
    socket.on('end', () =>
      finish({ status: 0, error: buf ? 'closed by server' : 'epipe / closed by server' }),
    );
  });
}

function extractSid(res) {
  const raw = res.headers?.['set-cookie'];
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  for (const c of list) {
    const m = /base_sid=([^;]+)/.exec(c);
    if (m) return `base_sid=${m[1]}`;
  }
  return '';
}

// ─────────────────────────────────────────────── 表格输出（中文按 2 格算）
const width = (s) => [...String(s)].reduce((n, ch) => n + (/[\u4e00-\u9fff\uff00-\uffef]/.test(ch) ? 2 : 1), 0);
const pad = (s, w) => String(s) + ' '.repeat(Math.max(0, w - width(s)));

// ─────────────────────────────────────────────── 主流程
const checks = [];
const record = (id, name, expect, actual, pass, meaning = '') => {
  checks.push({ id, name, expect, actual, pass, meaning });
  if (!JSON_OUT) {
    const mark = pass ? 'PASS' : 'FAIL';
    console.log(
      `${pad(id, 3)} ${pad(name, 34)} ${pad(expect, 12)} ${pad(actual, 12)} ${mark}` +
        (!pass && meaning ? `\n      ↳ ${meaning}` : ''),
    );
  }
};

async function main() {
  if (!JSON_OUT) {
    console.log(`目标: ${BASE.origin}    Origin: ${SKIP_ORIGIN ? '(与目标同源，跳过差异检查)' : ORIGIN}\n`);
    console.log(`${pad('#', 3)} ${pad('检查项', 34)} ${pad('期望', 12)} ${pad('实际', 12)} 结果`);
    console.log('-'.repeat(80));
  }

  // 会话：优先外部传入，其次开发环境登录接口
  let cookie = COOKIE_OPT;
  if (!cookie) {
    const body = JSON.stringify({ username: USER, org_id: ORG });
    const res = await request('/dev/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) },
      body,
    });
    cookie = extractSid(res);
    if (!cookie) {
      const hint =
        res.status === 404
          ? '该环境没有 /dev/login（非开发环境），请用 --cookie "base_sid=..." 传入会话'
          : `登录失败：HTTP ${res.status || res.error}`;
      if (JSON_OUT) {
        console.log(JSON.stringify({ ok: false, base: BASE.origin, error: hint, checks: [] }, null, 2));
      } else {
        console.log(`\n无法取得会话。${hint}`);
      }
      process.exit(1);
    }
  }
  const auth = { Cookie: cookie };

  // 1) 前端托管
  const root = await request('/');
  record(1, 'GET /', '200', root.status || root.error, root.status === 200,
    '前端托管挂了：底座静态目录或 SPA_ROOT 不对，页面根本打不开');

  // 2) HTTP 会话桥
  const me = await request('/api/auth/me', { headers: auth });
  record(2, 'GET /api/auth/me', '200', me.status || me.error, me.status === 200,
    'HTTP 会话桥失效：底座没把 base_sid 换成引擎票（bridge-login），或 BRIDGE_SECRET 两侧不一致');

  // 3) HTTP 业务代理
  const groups = await request('/api/groups', { headers: auth });
  record(3, 'GET /api/groups', '200', groups.status || groups.error, groups.status === 200,
    'HTTP 代理不通：ENGINE_URL 指向错误，或引擎未就绪');

  // 4) WS 会话桥（本次事故的核心检查项）
  const wsSame = await probeWs('/ws', { cookie, origin: BASE.origin });
  record(4, 'WS /ws (同源 Origin)', '101', wsSame.status || wsSame.error, wsSame.status === 101,
    'WS 没有桥接会话：对话过程不会回显，停止按钮不复位，前端只显示「正在准备回复…」');

  // 5) 生产 Origin 白名单
  if (SKIP_ORIGIN) {
    record(5, 'WS /ws (生产 Origin)', '跳过', '同源', true);
  } else {
    const wsProd = await probeWs('/ws', { cookie, origin: ORIGIN });
    record(5, `WS /ws (Origin=${ORIGIN})`, '101', wsProd.status || wsProd.error,
      wsProd.status === 101,
      '引擎 Origin 白名单没配：反代改写了 Host，同源判断恒不成立，线上会 403（本地常测不出来）');
  }

  // 6) 反代不得绕过鉴权
  const wsAnon = await probeWs('/ws', { origin: BASE.origin });
  const anonOk = wsAnon.status !== 101;
  record(6, 'WS /ws (无会话)', '非101', wsAnon.status || wsAnon.error, anonOk,
    '安全回归：反代把无凭证的握手也放行了，等于绕过登录');

  // 7) 路径前缀不得误匹配
  const wsFoo = await probeWs('/wsfoo', { cookie, origin: BASE.origin });
  const fooOk = wsFoo.status !== 101;
  record(7, 'WS /wsfoo (前缀误匹配)', '非101', wsFoo.status || wsFoo.error, fooOk,
    '路径判断用了 startsWith("/ws") 没带斜杠，会把 /wsfoo 之类也代理出去');

  const failed = checks.filter((c) => !c.pass);
  const ok = failed.length === 0;

  if (JSON_OUT) {
    console.log(JSON.stringify({ ok, base: BASE.origin, origin: ORIGIN, cookieUsed: !!cookie, checks }, null, 2));
  } else {
    console.log('-'.repeat(80));
    console.log(
      ok
        ? `全部 ${checks.length} 项通过。`
        : `${failed.length}/${checks.length} 项失败：${failed.map((c) => `#${c.id}`).join(', ')}`,
    );
  }
  process.exit(ok ? 0 : 1);
}

main().catch((e) => {
  console.error('脚本自身出错：', e);
  process.exit(2);
});
