/**
 * 贾维斯 T3/T4 接口验收（docs/242 §4）
 *
 * 前置：8904 应用已用 start-jarvis.cmd 启动（本脚本不负责常驻进程）。
 * 用法：node apps/jarvis/verify-t3t4.mjs
 * 覆盖：MCP 验签 / 工具清单 / 两工具 / 数据隔离 / 重启持久性 / API 会话门禁。
 */
import { createHmac } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { db, insertRow, allRows } from './data-store.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP = process.env.APP_BASE || 'http://127.0.0.1:8904';
const RESTART_PORT = 18904;

// 与 server.mjs 同源读取 .env（APP_TOOL_SECRET 缺失时回落同一默认值）
const env = {};
try {
  for (const line of fs.readFileSync(path.join(HERE, '.env'), 'utf8').split('\n')) {
    const m = /^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
    if (m && !process.env[m[1]]) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
} catch { /* 允许无 .env */ }
const SECRET = process.env.APP_TOOL_SECRET || env.APP_TOOL_SECRET || 'dev-app-tool-secret';
const APP_ID = process.env.APP_ID || env.APP_ID || 'app_verify';

const results = [];
const ck = (name, ok, detail) => {
  results.push(Boolean(ok));
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function headersFor(org, user, { ts = Date.now(), badSig = false, secret = SECRET } = {}) {
  const appId = APP_ID;
  const sig = badSig
    ? 'bad-signature'
    : createHmac('sha256', secret).update(`${org}|${user}|${appId}|${ts}`).digest('base64url');
  return {
    'content-type': 'application/json',
    'x-sanshi-org-id': org,
    'x-sanshi-user-id': user,
    'x-sanshi-app-id': appId,
    'x-sanshi-ts': String(ts),
    'x-sanshi-sig': sig,
  };
}

async function rpc(method, params, headers, base = APP) {
  const r = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  }).catch(() => null);
  return { status: r?.status ?? 0, body: r ? await r.json().catch(() => ({})) : {} };
}

const textOf = (res) => res?.body?.result?.content?.[0]?.text || '';
const parseText = (res) => { try { return JSON.parse(textOf(res)); } catch { return {}; } };

let child = null;
try {
  // 0. 健康检查
  const health = await fetch(`${APP}/health`).catch(() => null);
  ck('应用 8904 在跑', health?.status === 200, `HTTP ${health?.status ?? 0}`);
  if (health?.status !== 200) throw new Error('请先用 start-jarvis.cmd 启动应用');

  // 1. 直连无签名 → 401
  const noSig = await rpc('tools/list', {}, { 'content-type': 'application/json' });
  ck('无签名直连 /mcp 返回 401', noSig.status === 401 && noSig.body.code === 'invalid_signature',
    `HTTP ${noSig.status} ${noSig.body.code || ''}`);

  // 2. 错签名 / 过期时间戳 → 401
  const badSig = await rpc('tools/list', {}, headersFor('sanshi', 'u_verify_a', { badSig: true }));
  ck('错签名返回 401', badSig.status === 401, `HTTP ${badSig.status}`);
  const oldTs = await rpc('tools/list', {}, headersFor('sanshi', 'u_verify_a', { ts: Date.now() - 10 * 60_000 }));
  ck('过期时间戳返回 401', oldTs.status === 401, `HTTP ${oldTs.status}`);

  // 3. tools/list 恰好 2 个
  const list = await rpc('tools/list', {}, headersFor('sanshi', 'u_verify_a'));
  const names = (list.body?.result?.tools || []).map((t) => t.name);
  ck('tools/list 恰好 2 个工具', list.status === 200 && names.length === 2, names.join(','));
  ck('工具名为 query / getDateInfo',
    names.includes('query') && names.includes('getDateInfo') && !names.includes('get_date_info'),
    names.join(','));

  // 4. getDateInfo 与别名
  const dateRes = await rpc('tools/call', { name: 'getDateInfo', arguments: {} }, headersFor('sanshi', 'u_verify_a'));
  const dateData = parseText(dateRes);
  ck('getDateInfo 返回日期上下文',
    dateData.success === true && !!dateData.data?.date && !!dateData.display?.content,
    textOf(dateRes).slice(0, 60).replace(/\n/g, ' '));
  const aliasRes = await rpc('tools/call', { name: 'get_date_info', arguments: {} }, headersFor('sanshi', 'u_verify_a'));
  ck('get_date_info 兼容别名可调用（不进清单）', parseText(aliasRes).success === true,
    `HTTP ${aliasRes.status}`);

  // 5. 未知工具 → 404 口径（工具级 isError + Tool "X" not found）
  const unknown = await rpc('tools/call', { name: 'nope', arguments: {} }, headersFor('sanshi', 'u_verify_a'));
  ck('未知工具返回 not found', /Tool "nope" not found/.test(textOf(unknown)), textOf(unknown).slice(0, 60));

  // 6. 写入隔离样本（随机 user 前缀，结束清理）
  const stamp = Date.now().toString(36);
  const orgA = 'sanshi', orgB = 'sszz';
  const uA = `verify_${stamp}_a`, uB = `verify_${stamp}_b`;
  insertRow('records', orgA, uA, { domain: 'wealth', content: `verifyA 咖啡 28元 ${stamp}`, amount: 28 });
  insertRow('records', orgA, uB, { domain: 'wealth', content: `verifyB 书籍 60元 ${stamp}`, amount: 60 });
  insertRow('records', orgB, uA, { domain: 'mind', content: `verifyOtherOrg 课程 99元 ${stamp}`, amount: 99 });

  const qA = await rpc('tools/call', {
    name: 'query', arguments: { what: 'verify', condition: '', aggregate: 'sum' },
  }, headersFor(orgA, uA));
  const dA = parseText(qA);
  ck('query 按 user_id 隔离', dA.success === true && dA.data?.count === 1 && dA.data.sum === 28,
    `count=${dA.data?.count} sum=${dA.data?.sum}`);
  ck('query 按 org_id 隔离（跨组织查不到）',
    !textOf(qA).includes('verifyOtherOrg'), textOf(qA).includes('verifyOtherOrg') ? '泄漏' : '未泄漏');

  const qB = await rpc('tools/call', {
    name: 'query', arguments: { what: 'verify', condition: '', aggregate: 'count' },
  }, headersFor(orgA, uB));
  ck('换账号查不到对方数据', parseText(qB).data?.count === 1 && textOf(qB).includes('verifyB'),
    `count=${parseText(qB).data?.count}`);

  // 7. API 端点未登录 → 401（端点存在性）
  const api = await fetch(`${APP}/api/records`).catch(() => null);
  ck('未登录 /api/records 返回 401', api?.status === 401, `HTTP ${api?.status ?? 0}`);

  // 8. 重启后数据仍在（短生命周期子进程，用完即杀，不是常驻进程）
  child = spawn(process.execPath, ['server.mjs'], {
    cwd: HERE,
    env: { ...process.env, PORT: String(RESTART_PORT) },
    stdio: 'ignore',
  });
  let restarted = false;
  for (let i = 0; i < 60; i++) {
    await wait(100);
    const h = await fetch(`http://127.0.0.1:${RESTART_PORT}/health`).catch(() => null);
    if (h?.status === 200) { restarted = true; break; }
  }
  ck('第二实例启动', restarted, `PORT=${RESTART_PORT}`);
  if (restarted) {
    const qRestart = await rpc('tools/call', {
      name: 'query', arguments: { what: 'verify', condition: '', aggregate: 'count' },
    }, headersFor(orgA, uA), `http://127.0.0.1:${RESTART_PORT}`);
    ck('重启后数据仍在', parseText(qRestart).data?.count === 1, `count=${parseText(qRestart).data?.count}`);
  }
} catch (e) {
  ck('流程异常', false, String(e?.message || e).slice(0, 200));
} finally {
  if (child && !child.killed) child.kill();
  try {
    db.prepare('DELETE FROM records WHERE user_id LIKE ?').run('verify_%');
  } catch { /* 清理失败不影响结论 */ }
}

console.log('RESULT', results.filter(Boolean).length + '/' + results.length);
process.exit(results.every(Boolean) ? 0 : 1);
