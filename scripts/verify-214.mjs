/**
 * 214 契约验收：应用内置智能体的「可见 / 可调 / 关掉即失效」。
 *
 * 跑法：
 *   node scripts/verify-214.mjs                         自起临时服务（默认，:8798）
 *   VERIFY_EXTERNAL=1 node scripts/verify-214.mjs      验已运行的服务（默认 :8787，可用 VERIFY_PORT 覆盖）
 *     —— 用于 rebuild 后验证容器里的真版本，而不是另起进程
 *
 * 验的是 docs/214 §3 那一条判定，两件事：
 *   ① 目录层：组织启用应用 → 应用内置智能体现在列表里能看见；收回 → 立刻看不见、调不动。
 *   ② 票据层：收回后，收回前签发的 embed token 必须立刻失效（不能等它自然过期）。
 *
 * 用真实数据造场景：agent_sszz_marketing 属于 sszz、挂 prod_sszz_marketing。
 * 给它插一个 app 行，再让 sanshi 去开/关 —— 这就是「跨组织」的真实形态。
 *
 * 断言完会删掉本次造的行（app / enable / token），dev 库不留垃圾。
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXTERNAL = process.env.VERIFY_EXTERNAL === '1';
const PORT = Number(process.env.VERIFY_PORT || (EXTERNAL ? 8787 : 8798));
const BASE = `http://127.0.0.1:${PORT}`;
const APP_ID = 'app_verify214';
const SLUG = 'verify-214-agent';
const AGENT = 'agent_sszz_marketing';     // 定义者 = sszz
const PRODUCT = 'prod_sszz_marketing';
const ORG = 'sanshi';                     // 使用者 = sanshi（跨组织）

const results = [];
function check(name, pass, detail) {
  results.push({ name, pass: !!pass, detail: detail || '' });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
}

const cfg = JSON.parse(fs.readFileSync(path.join(root, 'config', 'instance.dev.json'), 'utf8'));
const dbPath = path.join(root, cfg.db.path);
if (!fs.existsSync(dbPath)) {
  console.error('缺少本地 mock 库，先跑：node scripts/verify-mock.mjs --fresh && node scripts/seed-dev.mjs');
  process.exit(1);
}

const db = new DatabaseSync(dbPath);
db.exec('PRAGMA foreign_keys = OFF');   // 清理时按依赖顺序删，别让 FK 挡住
const now = () => new Date().toISOString();

// 外部模式：连已运行的服务（容器），不 spawn，也不在退出时杀它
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

function cleanup() {
  if (srv) { try { srv.kill('SIGTERM'); } catch { /* ignore */ } }
  try {
    // 只删本次造的行，按依赖顺序
    db.exec(`DELETE FROM embed_tokens WHERE app_id IN ('${APP_ID}')`);
    db.exec(`DELETE FROM embed_grants WHERE app_id IN ('${APP_ID}')`);
    db.exec(`DELETE FROM org_app_enables WHERE app_id IN ('${APP_ID}')`);
    db.exec(`DELETE FROM apps WHERE id = '${APP_ID}'`);
    db.exec(`DELETE FROM resources WHERE id = '${APP_ID}'`);
    db.close();
  } catch (e) { console.error('清理失败（可手工删 app_verify214）：', e.message); }
}

/** 造/重置本次用的 app 行：product 指向真实存在的 prod_sszz_marketing */
function seedApp() {
  db.exec(`DELETE FROM org_app_enables WHERE app_id = '${APP_ID}'`);
  db.exec(`DELETE FROM apps WHERE id = '${APP_ID}'`);
  db.prepare(
    `INSERT INTO apps (id, org_id, product_id, slug, name, kind, secret_hash,
                       origin_allow, entry_url, embed, status, created_by, created_at)
     VALUES (?, 'sszz', ?, ?, '214 验收用应用', 'external', 'scrypt$verify$214',
             '[]', NULL, '{}', 'active', 'u_dev_admin', ?)`,
  ).run(APP_ID, PRODUCT, SLUG, now());
}

function setAppStatus(status) {
  db.prepare('UPDATE apps SET status = ? WHERE id = ?').run(status, APP_ID);
}

const agentIds = (body) => (body.items || []).filter((r) => r.type === 'agent').map((r) => r.id);

let exitCode = 0;
try {
  if (!(await waitUp())) { console.error('服务没起来：\n' + srvLog); throw new Error('no server'); }
  check('服务启动', true, `:${PORT}`);

  // 固定用 dev_admin / dev_sales：库里还有一堆 smoke_* 账号，随机挑会让每次跑的结果不一样
  const admin = db.prepare(
    `SELECT user_id, username FROM accounts WHERE tenant = ? AND username = 'dev_admin' AND is_active = 1`,
  ).get(ORG) || db.prepare(
    `SELECT user_id, username FROM accounts WHERE tenant = ? AND role = 'admin' AND is_active = 1 LIMIT 1`,
  ).get(ORG);
  const member = db.prepare(
    `SELECT user_id, username FROM accounts WHERE tenant = ? AND username = 'dev_sales' AND is_active = 1`,
  ).get(ORG) || db.prepare(
    `SELECT user_id, username FROM accounts WHERE tenant = ? AND role = 'member' AND is_active = 1
       AND username NOT LIKE 'b\\_%' ESCAPE '\\' AND username NOT LIKE 'smoke%' LIMIT 1`,
  ).get(ORG);
  if (!admin || !member) throw new Error('缺少 sanshi 的 admin/member 账号，先跑 seed-dev.mjs');

  async function login(username) {
    const r = await fetch(BASE + '/dev/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, org_id: ORG }),
    });
    const cookie = (r.headers.get('set-cookie') || '').split(';')[0];
    if (!cookie) throw new Error('登录失败：' + username);
    return (h = {}) => ({ ...h, Cookie: cookie });
  }
  const asAdmin = await login(admin.username);
  const asMember = await login(member.username);   // 用普通成员验，避免 admin 的可见性特权干扰
  check('登录', true, `admin=${admin.username} member=${member.username} @${ORG}`);

  const listAgents = async (withCookie) => {
    const r = await fetch(BASE + '/base-sdk/v1/resources?type=agent', { headers: withCookie() });
    return { ok: r.ok, body: await r.json() };
  };

  // ---------- ① 基线：应用还没建，跨组织的 agent 不该出现 ----------
  const before = await listAgents(asMember);
  const beforeIds = agentIds(before.body);
  check('基线：本组织自建智能体可见', beforeIds.includes('agent_sales'), `${beforeIds.length} 条`);
  check('基线：跨组织智能体不可见', !beforeIds.includes(AGENT), beforeIds.includes(AGENT) ? '居然看得见' : '正确');

  // ---------- ② 造应用 + 平台开启 → 应该出现 ----------
  seedApp();
  const enable = await fetch(`${BASE}/admin/v1/apps/${APP_ID}/enables`, {
    method: 'POST', headers: asAdmin({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ org_id: ORG, status: 'active', note: 'verify-214' }),
  });
  const enableBody = await enable.json();
  check('平台开启应用', enable.ok && enableBody.enable?.status === 'active',
    enable.ok ? `org=${enableBody.enable?.org_id}` : JSON.stringify(enableBody));

  const enabled = await listAgents(asMember);
  const enabledIds = agentIds(enabled.body);
  check('开启后：应用内置智能体可见', enabledIds.includes(AGENT), enabledIds.join(',') || '(空)');
  check('开启后：自建智能体不受影响（回归）', enabledIds.includes('agent_sales'), '');
  check('开启后：只多出该应用的那几个',
    enabledIds.length === beforeIds.length + 1, `${beforeIds.length} → ${enabledIds.length}`);

  // ---------- ③ 收回 → 立刻看不见、调不动 ----------
  await fetch(`${BASE}/admin/v1/apps/${APP_ID}/enables`, {
    method: 'POST', headers: asAdmin({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ org_id: ORG, status: 'revoked', note: 'verify-214 收回' }),
  });
  const revoked = await listAgents(asMember);
  const revokedIds = agentIds(revoked.body);
  check('收回后：列表里消失', !revokedIds.includes(AGENT), `${revokedIds.length} 条`);
  check('收回后：自建智能体照旧（回归）', revokedIds.includes('agent_sales'), '');

  const invoke = await fetch(`${BASE}/base-sdk/v1/agent/${AGENT}`, {
    method: 'POST', headers: asMember({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ input: { q: 'should be blocked' } }),
  });
  const invokeBody = await invoke.json();
  check('收回后：直接调用被拒 403', invoke.status === 403 && invokeBody.code === 'forbidden',
    `${invoke.status} ${invokeBody.code || ''}`);

  // ---------- ④ 应用被平台下架 → 同理 ----------
  await fetch(`${BASE}/admin/v1/apps/${APP_ID}/enables`, {
    method: 'POST', headers: asAdmin({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ org_id: ORG, status: 'active' }),
  });
  setAppStatus('suspended');
  const suspended = agentIds((await listAgents(asMember)).body);
  check('应用下架后：即使组织仍为 active 也不可见', !suspended.includes(AGENT), suspended.length + ' 条');
  setAppStatus('active');

  // ---------- ⑤ 票据层：收回后旧 token 必须立刻失效 ----------
  // 用同一个 app（product 指向 prod_sszz_marketing），但走完整换票要 secret，
  // 于是直接给这张票据：模拟"收回前签发"的合法票据，再看它还能不能用。
  const token = 'wt_verify214_' + Math.random().toString(36).slice(2);
  const expires = new Date(Date.now() + 5 * 60_000).toISOString();
  db.prepare(
    'INSERT INTO embed_tokens (token, app_id, user_id, org_id, expires_at, created_at) VALUES (?,?,?,?,?,?)',
  ).run(token, APP_ID, member.user_id, ORG, expires, now());

  const useToken = async () => {
    const r = await fetch(BASE + '/sdk/v1/embed/tasks/mine?limit=3', {
      headers: { Authorization: 'Bearer ' + token },
    });
    return { status: r.status, body: await r.json() };
  };

  await fetch(`${BASE}/admin/v1/apps/${APP_ID}/enables`, {
    method: 'POST', headers: asAdmin({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ org_id: ORG, status: 'active' }),
  });
  const okToken = await useToken();
  check('启用期间：旧票据可用', okToken.status === 200, `HTTP ${okToken.status}`);

  await fetch(`${BASE}/admin/v1/apps/${APP_ID}/enables`, {
    method: 'POST', headers: asAdmin({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ org_id: ORG, status: 'revoked' }),
  });
  const deadToken = await useToken();
  check('收回后：同一张票据立刻失效', deadToken.status === 401,
    `HTTP ${deadToken.status} ${deadToken.body.code || ''}`);

  const left = db.prepare('SELECT COUNT(*) AS n FROM embed_tokens WHERE token = ?').get(token).n;
  check('收回后：失效票据被清掉，不留垃圾', left === 0, `剩 ${left} 行`);
} catch (e) {
  console.error('中断：', e.message);
  console.error(srvLog.split('\n').slice(-15).join('\n'));
  exitCode = 1;
} finally {
  cleanup();
  const pass = results.filter((r) => r.pass).length;
  console.log(`\n${pass}/${results.length} 通过`);
  if (pass !== results.length) exitCode = 1;
  process.exit(exitCode);
}
