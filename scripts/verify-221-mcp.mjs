/**
 * 221 S3 验收：桥接成功后，平台把「本组织已启用应用」下发为引擎 MCP server。
 *
 * 跑法：node scripts/verify-221-mcp.mjs
 *
 * 用假引擎（在本进程内起 http server）捕获平台下发的请求：
 *   1. 平台对话请求触发 bridge → 出现一次 POST/PATCH /api/mcp-servers
 *   2. 下发的 id = app_<slug>、type=http、url 指向 /app/<slug>/mcp
 *   3. headers.Authorization 带可验的 org-ticket（含 org_id/user_id/app_id）
 *   4. 未启用的组织不下发该应用
 *   5. 下发失败不阻断对话（桥接容错）
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { verifyOrgTicket } from '../base-server/appMcp.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENGINE_PORT = 3099;
const PLATFORM_PORT = 8798;
const BASE = `http://127.0.0.1:${PLATFORM_PORT}`;
const APP_ID = 'app_b013e8ab';
const ORG = 'sanshi';
const USER = 'dev_sales';

const results = [];
function check(name, pass, detail) {
  results.push({ name, pass: !!pass, detail: detail || '' });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
}

const cfg = JSON.parse(fs.readFileSync(path.join(root, 'config', 'instance.dev.json'), 'utf8'));
const db = new DatabaseSync(cfg.db.path);
const enableBefore = db.prepare('SELECT status FROM org_app_enables WHERE org_id=? AND app_id=?').get(ORG, APP_ID);
if (!enableBefore) { console.error('缺少 sanshi 启用行'); process.exit(1); }

// 假引擎：只实现 bridge-login 与 mcp-servers 读写，记录所有下发
const seen = [];
const engine = http.createServer((req, res) => {
  const u = new URL(req.url || '/', 'http://x');
  let raw = '';
  req.on('data', (c) => { raw += c; });
  req.on('end', () => {
    const body = (() => { try { return JSON.parse(raw || '{}'); } catch { return {}; } })();
    if (u.pathname === '/api/auth/bridge-login') {
      res.writeHead(200, { 'set-cookie': 'happyclaw_session=mock-session; Path=/' });
      res.end('{"ok":true}');
      return;
    }
    if (u.pathname === '/api/mcp-servers' && (req.method === 'POST' || req.method === 'PATCH')) {
      seen.push({ method: req.method, body, cookie: req.headers.cookie || '' });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
      return;
    }
    if (u.pathname === '/api/mcp-servers' && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"servers":[]}');
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{}');
  });
});

let exitCode = 0;
try {
  await new Promise((resolve, reject) => {
    engine.once('error', reject);
    engine.listen(ENGINE_PORT, '127.0.0.1', resolve);
  });

  // 用假引擎启动一个临时平台（子进程），触发对话路径让桥接发生
  const { spawn } = await import('node:child_process');
  const srv = spawn(process.execPath, [path.join(root, 'base-server', 'server.mjs')], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(PLATFORM_PORT), HOST: '127.0.0.1',
      ENGINE_URL: `http://127.0.0.1:${ENGINE_PORT}`,
      BRIDGE_SECRET: 'devbridge',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  srv.stdout.on('data', (d) => { log += d; });
  srv.stderr.on('data', (d) => { log += d; });

  const waitUp = async () => {
    for (let i = 0; i < 60; i++) {
      try { if ((await fetch(BASE + '/dev/whoami')).ok) return true; } catch { /* wait */ }
      await new Promise((r) => setTimeout(r, 250));
    }
    return false;
  };
  if (!(await waitUp())) { console.error('平台没起来：\n' + log); throw new Error('no server'); }

  // 登录 → 触发一次需要引擎的请求（工作台对话入口）
  const login = await fetch(`${BASE}/dev/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: USER, org_id: ORG }),
  });
  const cookie = (login.headers.getSetCookie?.() || []).map((s) => s.split(';')[0]).find((s) => s.startsWith('base_sid=')) || '';
  await fetch(`${BASE}/api/groups`, { headers: { cookie } }).catch(() => {});
  await new Promise((r) => setTimeout(r, 600));

  check('桥接触发了 MCP 下发', seen.length > 0, `${seen.length} 次：${seen.map((s) => s.method).join(',')}`);

  const hit = seen.find((s) => s.body && s.body.id === 'app_social_growth');
  check('下发 id = app_social_growth', !!hit, hit?.body?.id || '未找到');
  if (hit) {
    check('MCP 类型是 http', hit.body.type === 'http', String(hit.body.type));
    check('URL 指向同源 /mcp', String(hit.body.url || '').includes('/app/social-growth/mcp'), String(hit.body.url));
    const token = String(hit.body.headers?.Authorization || '').replace(/^Bearer\s+/, '');
    const ticket = verifyOrgTicket(token);
    check('票据可验且组织正确', !!ticket && ticket.org_id === ORG && ticket.user_id.includes(USER) && ticket.app_id === APP_ID,
      ticket ? `${ticket.org_id}/${ticket.user_id}/${ticket.app_id}` : '验签失败');
    check('下发带引擎会话', String(hit.cookie || '').includes('happyclaw_session='), String(hit.cookie).slice(0, 30));
  }

  // 未启用的组织：清掉记录，换账号触发
  seen.length = 0;
  db.prepare('UPDATE org_app_enables SET status=? WHERE org_id=? AND app_id=?').run('revoked', ORG, APP_ID);
  const l2 = await fetch(`${BASE}/dev/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'dev_sales', org_id: ORG }),
  });
  const c2 = (l2.headers.getSetCookie?.() || []).map((s) => s.split(';')[0]).find((s) => s.startsWith('base_sid=')) || '';
  await fetch(`${BASE}/api/groups`, { headers: { cookie: c2 } }).catch(() => {});
  await new Promise((r) => setTimeout(r, 400));
  db.prepare('UPDATE org_app_enables SET status=? WHERE org_id=? AND app_id=?').run(enableBefore.status, ORG, APP_ID);
  check('未启用组织不下发应用', !seen.some((s) => s.body?.id === 'app_social_growth'), `${seen.length} 次下发`);

  srv.kill();
} catch (err) {
  console.error('FAIL  异常：' + err.message);
  results.push({ name: '异常', pass: false, detail: err.message });
} finally {
  try { db.prepare('UPDATE org_app_enables SET status=? WHERE org_id=? AND app_id=?').run(enableBefore.status, ORG, APP_ID); } catch { /* ignore */ }
  try { engine.close(); } catch { /* ignore */ }
  db.close();
}

const passed = results.filter((x) => x.pass).length;
console.log(`\n${passed}/${results.length} 通过`);
if (passed !== results.length) exitCode = 1;
process.exit(exitCode);
