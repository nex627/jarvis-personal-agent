/**
 * 219 §9 验收：同源子路径反代 + 调试双入口并存。
 *
 * 跑法：
 *   node scripts/verify-219-proxy.mjs                    自起临时平台（:8799）+ 假应用（:8903）
 *   VERIFY_EXTERNAL=1 node scripts/verify-219-proxy.mjs  验已运行的平台（:8787），仍自起假应用
 *
 * 5 条断言（docs/219 §9.6）：
 *   1. 静态资源 200，且上游收到的是剥掉前缀后的路径
 *   2. /api/* 打到应用，不是被平台 SPA fallback 吞掉
 *   3. 未启用应用的组织访问 → 403（门禁前移到入口）
 *   4. 平台 cookie 透传到应用
 *   5. 8903 直连仍 200 —— 防调试入口被反代误伤（AI / 开发者定位地址的依据）
 *
 * 用真实 app 行（social-growth）+ 假上游，不造垃圾数据：
 * 把 social-growth 的 entry_url 临时指向假上游，验完恢复；
 * 把 sanshi 的 enable 临时 revoked，验完恢复。
 */
import { spawn } from 'node:child_process';
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXTERNAL = process.env.VERIFY_EXTERNAL === '1';
const PORT = Number(process.env.VERIFY_PORT || (EXTERNAL ? 8787 : 8799));
const BASE = `http://127.0.0.1:${PORT}`;
const APP_PORT = 8903;                       // 应用调试端口，必须保持可直连
const UPSTREAM = `http://127.0.0.1:${APP_PORT}`;
const SLUG = 'social-growth';
const APP_ID = 'app_b013e8ab';
const ORG = 'sanshi';
const USERNAME = 'dev_sales';

const results = [];
function check(name, pass, detail) {
  results.push({ name, pass: !!pass, detail: detail || '' });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
}

const cfg = JSON.parse(fs.readFileSync(path.join(root, 'config', 'instance.dev.json'), 'utf8'));
const db = new DatabaseSync(cfg.db.path);
db.exec('PRAGMA foreign_keys = OFF');

const appBefore = db.prepare('SELECT entry_url FROM apps WHERE id = ?').get(APP_ID);
const enableBefore = db.prepare('SELECT status FROM org_app_enables WHERE org_id = ? AND app_id = ?').get(ORG, APP_ID);
if (!appBefore || !enableBefore) {
  console.error('缺少 social-growth / sanshi 启用行，先跑 seed-dev.mjs');
  process.exit(1);
}

// 假上游：模拟应用自己的 node server（静态 + API + cookie 回显）
const seen = [];
const upstream = http.createServer((req, res) => {
  seen.push({ url: req.url, cookie: req.headers.cookie || '' });
  if (req.url === '/assets/x.js') {
    res.writeHead(200, { 'content-type': 'application/javascript' });
    res.end('/* upstream */');
    return;
  }
  if (req.url === '/api/health') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, from: 'upstream' }));
    return;
  }
  if (req.url === '/who') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ cookie: req.headers.cookie || '' }));
    return;
  }
  res.writeHead(404);
  res.end('not found');
});

// 平台服务：外部模式连已运行的，否则自起临时实例
const srv = EXTERNAL ? null : spawn(process.execPath, [path.join(root, 'base-server', 'server.mjs')], {
  cwd: root,
  env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let srvLog = '';
if (srv) {
  srv.stdout.on('data', (d) => { srvLog += d; });
  srv.stderr.on('data', (d) => { srvLog += d; });
}

async function waitUp() {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(BASE + '/dev/whoami');
      if (r.ok) return true;
    } catch { /* 还没起来 */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

let exitCode = 0;
try {
  await new Promise((resolve, reject) => {
    upstream.once('error', reject);
    upstream.listen(APP_PORT, '0.0.0.0', resolve);
  });
  // 假上游就地接管 8903，entry_url 本来就是 localhost:8903，无需改库
  db.prepare('UPDATE apps SET entry_url = ? WHERE id = ?').run(UPSTREAM + '/', APP_ID);

  if (!(await waitUp())) { console.error('平台没起来：\n' + srvLog); throw new Error('no server'); }
  check('服务启动', true, `:${PORT} + 假应用 :${APP_PORT}`);

  const r = await fetch(BASE + '/dev/login', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: USERNAME, org_id: ORG }),
  });
  const cookie = (r.headers.get('set-cookie') || '').split(';')[0];
  if (!cookie) throw new Error('登录失败：' + USERNAME);
  const H = () => ({ Cookie: cookie });
  check('登录', true, `${USERNAME}@${ORG}`);

  // 1. 静态资源 + 剥前缀
  const r1 = await fetch(`${BASE}/app/${SLUG}/assets/x.js`, { headers: H() });
  const b1 = await r1.text();
  check('静态资源 200', r1.status === 200 && b1.includes('/* upstream */'), `status=${r1.status}`);
  check('反代已剥前缀', seen.some((x) => x.url === '/assets/x.js'),
    `上游收到 ${[...new Set(seen.map((x) => x.url))].join(', ')}`);

  // 2. /api 打到应用
  const r2 = await fetch(`${BASE}/app/${SLUG}/api/health`, { headers: H() });
  const b2 = await r2.json().catch(() => ({}));
  check('/api 打到应用而非平台', r2.status === 200 && b2.from === 'upstream', `status=${r2.status}`);

  // 3. cookie 透传
  const r3 = await fetch(`${BASE}/app/${SLUG}/who`, { headers: H() });
  const b3 = await r3.json().catch(() => ({}));
  check('cookie 透传到应用', String(b3.cookie || '').includes('base_sid='),
    `上游看到 ${String(b3.cookie || '').slice(0, 40)}`);

  // 4. 未启用 → 403（门禁前移至入口）
  db.prepare('UPDATE org_app_enables SET status = ? WHERE org_id = ? AND app_id = ?').run('revoked', ORG, APP_ID);
  const r4 = await fetch(`${BASE}/app/${SLUG}/assets/x.js`, { headers: H() });
  db.prepare('UPDATE org_app_enables SET status = ? WHERE org_id = ? AND app_id = ?').run('active', ORG, APP_ID);
  check('未启用应用 403', r4.status === 403, `status=${r4.status}`);

  // 5. 调试入口不能被误伤
  const r5 = await fetch(`${UPSTREAM}/assets/x.js`);
  check('8903 直连仍 200', r5.status === 200 && (await r5.text()).includes('/* upstream */'),
    `status=${r5.status}`);
} catch (err) {
  console.error('FAIL  异常：' + err.message);
  results.push({ name: '异常', pass: false, detail: err.message });
} finally {
  // 无论成败都恢复现场：库、假上游、临时平台
  try { db.prepare('UPDATE apps SET entry_url = ? WHERE id = ?').run(appBefore.entry_url, APP_ID); } catch { /* ignore */ }
  try { db.prepare('UPDATE org_app_enables SET status = ? WHERE org_id = ? AND app_id = ?').run(enableBefore.status, ORG, APP_ID); } catch { /* ignore */ }
  try { upstream.close(); } catch { /* ignore */ }
  if (srv && !srv.killed) srv.kill();
  db.close();
}

const passed = results.filter((x) => x.pass).length;
console.log(`\n${passed}/${results.length} passed`);
if (passed !== results.length) {
  console.error('219 §9 反代验收未通过，按 §9.6 回退预案处理');
  exitCode = 1;
}
process.exitCode = exitCode;
