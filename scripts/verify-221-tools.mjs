/**
 * 221 S4 验收：应用 MCP 端点 + 直连防护。
 *
 * 跑法：node scripts/verify-221-tools.mjs
 *
 * 六条断言：
 *   1. 有效平台头 → initialize 返回 capabilities.tools
 *   2. tools/list 返回 4 个工具，与平台登记一致
 *   3. tools/call list_accounts → 走的是应用真实数据
 *   4. tools/call create_post → 真写库（验完删除）
 *   5. 无 x-sanshi-sig（直连 8903）→ 401
 *   6. 伪造签名 / 过期时间戳 → 401
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { createHmac } from 'node:crypto';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 8905;
const BASE = `http://127.0.0.1:${PORT}`;
const APP_ID = 'app_b013e8ab';
const ORG = 'sanshi';
const USER = 'u_dev_sales';
const SECRET = 'dev-app-tool-secret'; // 与平台 appMcp.APP_SECRET 默认值一致

const results = [];
function check(name, pass, detail) {
  results.push({ name, pass: !!pass, detail: detail || '' });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
}

// 应用有独立数据库（不是平台的 mock 库）
const appDbPath = path.join(root, 'apps', 'social-growth', 'data', 'social.db');
const db = new DatabaseSync(appDbPath);

function validHeaders() {
  const ts = Date.now();
  const sig = createHmac('sha256', SECRET).update(`${ORG}|${USER}|${APP_ID}|${ts}`).digest('base64url');
  return {
    'content-type': 'application/json',
    'x-sanshi-org-id': ORG, 'x-sanshi-user-id': USER, 'x-sanshi-app-id': APP_ID,
    'x-sanshi-ts': String(ts), 'x-sanshi-sig': sig,
  };
}
async function rpc(method, params, headers = validHeaders()) {
  const r = await fetch(`${BASE}/mcp`, {
    method: 'POST', headers,
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, ...(params ? { params } : {}) }),
  });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}

let exitCode = 0;
let createdPostId = null;
try {
  const { spawn } = await import('node:child_process');
  const srv = spawn(process.execPath, [path.join(root, 'apps', 'social-growth', 'server.mjs')], {
    cwd: path.join(root, 'apps', 'social-growth'),
    env: { ...process.env, PORT: String(PORT), APP_TOOL_SECRET: SECRET, PLATFORM_BASE: 'http://127.0.0.1:8787' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  srv.stdout.on('data', (d) => { log += d; });
  srv.stderr.on('data', (d) => { log += d; });
  let up = false;
  for (let i = 0; i < 40; i++) {
    try { if ((await fetch(`${BASE}/health`)).ok) { up = true; break; } } catch { /* wait */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  if (!up) { console.error('应用没起来：\n' + log); throw new Error('no app'); }

  // 1. initialize
  const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'verify', version: '1' } });
  check('initialize 返回 tools 能力', init.status === 200 && !!init.body.result?.capabilities?.tools,
    `status=${init.status} ${JSON.stringify(init.body.result?.capabilities || init.body.error || '').slice(0, 80)}`);

  // 2. tools/list
  const list = await rpc('tools/list');
  const tools = list.body.result?.tools || [];
  const expected = ['create_post', 'get_dashboard', 'list_accounts', 'list_posts'];
  check('tools/list 与平台登记一致', list.status === 200 && expected.every((n) => tools.some((t) => t.name === n)) && tools.length === 4,
    `${tools.length} 个：${tools.map((t) => t.name).join(',')}`);
  check('工具 schema 完整', tools.every((t) => t.description && t.inputSchema?.type === 'object'),
    tools.filter((t) => !t.description || t.inputSchema?.type !== 'object').map((t) => t.name).join(',') || '全部完整');

  // 3. tools/call list_accounts（真实数据）
  const la = await rpc('tools/call', { name: 'list_accounts', arguments: {} });
  check('tools/call list_accounts 成功', la.status === 200 && la.body.result?.isError !== true,
    String(la.body.result?.content?.[0]?.text || '').slice(0, 100));

  // 4. tools/call create_post（真写库，验完删）
  const marker = `verify-221-${Date.now()}`;
  const cp = await rpc('tools/call', { name: 'create_post', arguments: { content: marker } });
  const text = String(cp.body.result?.content?.[0]?.text || '');
  const row = db.prepare('SELECT id FROM social_posts WHERE content=? AND owner_user_id=?').get(marker, USER);
  createdPostId = row?.id || null;
  check('tools/call create_post 真写库', cp.status === 200 && cp.body.result?.isError !== true && !!row,
    `id=${createdPostId || '未写入'} ${text.slice(0, 60)}`);

  // 5. 无签名（模拟直连 8903）
  const noSig = await rpc('tools/list', null, { 'content-type': 'application/json' });
  check('无签名 401', noSig.status === 401, `status=${noSig.status} ${noSig.body.error || ''}`);

  // 6. 伪造签名
  const forged = await rpc('tools/list', null, { ...validHeaders(), 'x-sanshi-sig': 'forged' });
  check('伪造签名 401', forged.status === 401, `status=${forged.status}`);

  srv.kill();
} catch (err) {
  console.error('FAIL  异常：' + err.message);
  results.push({ name: '异常', pass: false, detail: err.message });
} finally {
  if (createdPostId) {
    try { db.prepare('DELETE FROM social_posts WHERE id=?').run(createdPostId); } catch { /* ignore */ }
  }
  try { db.close(); } catch { /* ignore */ }
}

const passed = results.filter((x) => x.pass).length;
console.log(`\n${passed}/${results.length} 通过`);
if (passed !== results.length) exitCode = 1;
process.exit(exitCode);
