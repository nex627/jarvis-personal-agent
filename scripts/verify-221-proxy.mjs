/**
 * 221 S2 验收：反代 /mcp 验票 + 身份注入 + 组织门禁。
 *
 * 跑法：node scripts/verify-221-proxy.mjs
 *
 * 六条断言（docs/221 §3.3）：
 *   1. 无票据 → 401 invalid_ticket
 *   2. 票据 app 与路径 slug 不符 → 403 ticket_app_mismatch
 *   3. 组织未启用应用 → 403 app_not_enabled
 *   4. 有效票据 → 200，应用收到剥前缀后的 /mcp
 *   5. 应用收到 x-sanshi-* 身份头且签名可验
 *   6. 用平台登录 cookie 访问 /mcp → 401（工具调用 Must 带票据，不能靠浏览器会话）
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { signOrgTicket, verifyAppHeaders } from '../base-server/appMcp.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = process.env.VERIFY_BASE || 'http://127.0.0.1:8799';
const UPSTREAM_PORT = 8904;
const SLUG = 'social-growth';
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
const entryBefore = db.prepare('SELECT entry_url FROM apps WHERE id=?').get(APP_ID);
if (!enableBefore || !entryBefore) { console.error('缺少 sanshi 启用行，先跑 seed-dev.mjs'); process.exit(1); }

const seen = [];
const upstream = http.createServer((req, res) => {
  seen.push({ url: req.url, headers: req.headers });
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { ok: true } }));
});
const ticketValid = signOrgTicket({ orgId: ORG, userId: USER, appId: APP_ID });
const ticketWrongApp = signOrgTicket({ orgId: ORG, userId: USER, appId: 'app_another' });
const ticketWrongOrg = signOrgTicket({ orgId: 'org_no_enable', userId: USER, appId: APP_ID });

let exitCode = 0;
try {
  await new Promise((resolve, reject) => {
    upstream.once('error', reject);
    upstream.listen(UPSTREAM_PORT, '127.0.0.1', resolve);
  });
  db.prepare('UPDATE apps SET entry_url=? WHERE id=?').run(`http://127.0.0.1:${UPSTREAM_PORT}/`, APP_ID);
  db.prepare('UPDATE org_app_enables SET status=? WHERE org_id=? AND app_id=?').run('active', ORG, APP_ID);

  const url = `${BASE}/app/${SLUG}/mcp`;

  // 1. 无票
  const r1 = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  const b1 = await r1.json().catch(() => ({}));
  check('无票据 401', r1.status === 401 && b1.error === 'invalid_ticket', `status=${r1.status} ${b1.error || ''}`);

  // 2. 票据 app 不匹配
  const r2 = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${ticketWrongApp}` }, body: '{}' });
  const b2 = await r2.json().catch(() => ({}));
  check('票据 app 不匹配 403', r2.status === 403 && b2.error === 'ticket_app_mismatch', `status=${r2.status} ${b2.error || ''}`);

  // 3. 组织未启用
  db.prepare('UPDATE org_app_enables SET status=? WHERE org_id=? AND app_id=?').run('revoked', ORG, APP_ID);
  const r3 = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${ticketValid}` }, body: '{}' });
  const b3 = await r3.json().catch(() => ({}));
  db.prepare('UPDATE org_app_enables SET status=? WHERE org_id=? AND app_id=?').run('active', ORG, APP_ID);
  check('组织未启用 403', r3.status === 403 && b3.error === 'app_not_enabled', `status=${r3.status} ${b3.error || ''}`);

  // 4. 有效票据 → 剥前缀打到应用 /mcp
  const r4 = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${ticketValid}` }, body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' });
  check('有效票据 200', r4.status === 200, `status=${r4.status}`);
  check('上游收到 /mcp（前缀已剥）', seen.some((x) => x.url === '/mcp'),
    `上游收到 ${[...new Set(seen.map((x) => x.url))].join(', ')}`);

  // 5. 身份头注入且签名可验
  const last = seen[seen.length - 1];
  const identity = verifyAppHeaders(last?.headers || {});
  check('注入 x-sanshi-* 身份头', !!identity && identity.orgId === ORG && identity.userId === USER && identity.appId === APP_ID,
    identity ? `${identity.orgId}/${identity.userId}/${identity.appId}` : '验签失败');

  // 6. 浏览器会话不能代替票据
  const login = await fetch(`${BASE}/dev/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: USER, org_id: ORG }),
  });
  const cookie = (login.headers.getSetCookie?.() || []).map((s) => s.split(';')[0]).find((s) => s.startsWith('base_sid=')) || '';
  const r6 = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: '{}' });
  check('浏览器 cookie 不能代替票据', r6.status === 401, `status=${r6.status}`);
} catch (err) {
  console.error('FAIL  异常：' + err.message);
  results.push({ name: '异常', pass: false, detail: err.message });
} finally {
  try { db.prepare('UPDATE apps SET entry_url=? WHERE id=?').run(entryBefore.entry_url, APP_ID); } catch { /* ignore */ }
  try { db.prepare('UPDATE org_app_enables SET status=? WHERE org_id=? AND app_id=?').run(enableBefore.status, ORG, APP_ID); } catch { /* ignore */ }
  try { upstream.close(); } catch { /* ignore */ }
  db.close();
}

const passed = results.filter((x) => x.pass).length;
console.log(`\n${passed}/${results.length} 通过`);
if (passed !== results.length) exitCode = 1;
process.exit(exitCode);
