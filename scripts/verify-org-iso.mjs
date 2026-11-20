/**
 * W3.1 验收：组织与业务域隔离（73 号 §四）
 *
 *   node scripts/verify-org-iso.mjs
 *
 * 覆盖三段：
 *   A 纯函数：isoDomain 的拼装与失败关闭（多组织绑不同公司 / 并集 / 未绑定不回落）
 *   B 端到端：同一组织改绑不同公司 → 看到的行跟着变；override all 也越不过去
 *   C 写与导出：知道别家行 id 也写不进；导出/漏斗不漏
 *
 * 铁律：副本演练 —— 复制库 → 改绑定/授予 → 临时端口起实例 → 实测 → finally 删副本。
 * Odoo 侧只临时建 1 条 company=2 的商机，finally unlink；不改真库既有 5 条。
 */
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { rmFile, rmTree } from './lib/tmpclean.mjs';

const root = process.cwd();
const cfgPath = path.join(root, 'config/instance.dev.json');
const origText = fs.readFileSync(cfgPath, 'utf8');
const cfg = JSON.parse(origText);

const testDbRel = 'data/mock/_test-verify-iso.db';
const testDb = path.join(root, testDbRel);
const TMP_ROOT = path.join(root, 'data/_verify-iso');
const TMP_AUDIT = path.join(TMP_ROOT, 'audit');
const TMP_IDEM = path.join(TMP_ROOT, 'idem');

const ORG = 'sanshi';
const ODOO_URL = 'http://127.0.0.1:8069/jsonrpc';

let PORT = 0;
/** 让系统分配：原先手挑 9340+ 段在本机会撞常驻服务，白跑 40 次才报错 */
function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const p = srv.address().port;
      srv.close(() => resolve(p));
    });
  });
}

let pass = 0;
let failCount = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { failCount++; console.log('  FAIL ' + name + (extra ? ' — ' + extra : '')); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const children = [];
function spawnServer(port) {
  const rec = { child: null, log: '', port };
  rec.child = spawn(process.execPath, ['base-server/server.mjs'], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(port), HOST: '127.0.0.1',
      AUDIT_DIR: TMP_AUDIT, IDEM_DIR: TMP_IDEM,
      HEALTH_TTL_MS: '0', RATE_USER_READ: '5000', RATE_ORG_WRITE: '5000',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  rec.child.stdout.on('data', (d) => { rec.log += d; });
  rec.child.stderr.on('data', (d) => { rec.log += d; });
  children.push(rec);
  return rec;
}
async function waitUp(rec) {
  const base = `http://127.0.0.1:${rec.port}`;
  for (let i = 0; i < 150; i++) {
    try { const r = await fetch(base + '/dev/whoami'); if (r.status) return true; } catch { /* 未监听 */ }
    if (rec.child.exitCode != null) throw new Error(`实例提前退出(${rec.child.exitCode})：\n${rec.log.slice(-2000)}`);
    await sleep(200);
  }
  throw new Error(`实例没起来：\n${rec.log.slice(-2000)}`);
}
function killAll() { for (const r of children) { try { r.child.kill('SIGTERM'); } catch { /* 已退出 */ } } }
/** 等子进程真正退出：Windows 上被 SIGTERM 的进程还握着副本 db 的句柄，删不掉文件 */
async function waitExit(ms = 4000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (children.every((r) => r.child.exitCode != null)) return true;
    await sleep(100);
  }
  return false;
}
/** 删文件带重试：句柄刚释放时 unlink 会暂时失败 */
async function unlinkRetry(p, tries = 12) {
  for (let i = 0; i < tries; i++) {
    try { fs.unlinkSync(p); return true; } catch { await sleep(150); }
  }
  return false;
}

let BASE = '';
async function api(cookie, method, p, body) {
  const headers = {};
  if (cookie) headers.cookie = cookie;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const r = await fetch(BASE + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let j = null;
  try { j = await r.json(); } catch { /* 非 JSON */ }
  return { status: r.status, body: j };
}
async function login(username) {
  const r = await fetch(BASE + '/dev/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, org_id: ORG }),
  });
  if (!r.ok) throw new Error(`登录失败 ${username}: ${r.status}`);
  return (r.headers.get('set-cookie') || '').split(';')[0];
}

// ── Odoo ────────────────────────────────────────────────────────────────
let odooUid = null;
async function rpc(params) {
  const r = await fetch(ODOO_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', method: 'call', id: 1, params }) });
  const j = await r.json();
  if (j.error) throw new Error(JSON.stringify(j.error));
  return j.result;
}
const odooCall = (model, method, args, kwargs) =>
  rpc({ service: 'object', method: 'execute_kw', args: ['odoo', odooUid, 'admin', model, method, args, kwargs || {}] });

function today() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
function auditLines(app) {
  const f = path.join(TMP_AUDIT, today(), `${app}.jsonl`);
  if (!fs.existsSync(f)) return [];
  return fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean)
    .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
}

const MARK = '【验证-隔离】公司2 商机';
let leadC2 = null;
let dbCopy = null;
let origCompanyIds = null;

(async () => {
  try {
    fs.mkdirSync(TMP_ROOT, { recursive: true });
    // 本进程也要写进临时审计目录：orgScope 是**本进程**动态导入的，它的 audit 走同一个 env。
    // 不在 import 前设置的话，纯函数段写的审计会落到 data/audit（真目录）里，还读不到。
    process.env.AUDIT_DIR = TMP_AUDIT;
    process.env.IDEM_DIR = TMP_IDEM;
    rmFile(testDb); // 先清上次遗留：收尾删除可能被环境 safe-delete 钩子拦下，启动时兜住防累积
fs.copyFileSync(path.join(root, cfg.db.path), testDb);
    cfg.db.path = testDbRel;
    fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2), 'utf8');

    dbCopy = new DatabaseSync(testDb);
    // 从"干净授权"开始，只留本波要验的东西
    for (const t of ['app_members', 'app_member_teams', 'app_scope_overrides']) {
      try { dbCopy.exec(`DELETE FROM ${t}`); } catch { /* 表可能不存在 */ }
    }
    dbCopy.exec("DELETE FROM odoo_user_map WHERE org_id = 'sanshi'");

    // ── A 纯函数级：三个组织的绑定不同，domain 就必须不同 ────────────────
    console.log('\nA. isoDomain 纯函数：绑定决定边界，未绑定不回落');
    dbCopy.exec("DELETE FROM org_odoo_scope");
    const insScope = dbCopy.prepare('INSERT INTO org_odoo_scope (org_id, company_id, company_name, source, note, created_at) VALUES (?,?,?,?,?,?)');
    const ts = new Date().toISOString();
    insScope.run('orgA', 1, '三施智造', 'manual', null, ts);
    insScope.run('orgB', 2, '三施智造-分部', 'manual', null, ts);
    insScope.run('orgC', 1, '三施智造', 'manual', null, ts);
    insScope.run('orgC', 2, '三施智造-分部', 'manual', null, ts);
    insScope.run(ORG, 1, '三施智造', 'manual', null, ts);
    dbCopy.close();
    dbCopy = null;

    // 必须在改完 config 之后动态导入：db.mjs 在 import 时就读 db.path
    const orgScope = await import('../base-server/orgScope.mjs');
    const conn = { appKey: 'crm', scope: { object: 'lead', company: { field: 'company_id' } } };

    const a = orgScope.isoDomain('orgA', conn);
    check('orgA 绑 [1] → company_id in [1]', JSON.stringify(a.domain) === JSON.stringify([['company_id', 'in', [1]]]), JSON.stringify(a.domain));
    const b = orgScope.isoDomain('orgB', conn);
    check('orgB 绑 [2] → company_id in [2]（两个组织条件不同）', JSON.stringify(b.domain) === JSON.stringify([['company_id', 'in', [2]]]), JSON.stringify(b.domain));
    const c = orgScope.isoDomain('orgC', conn);
    check('orgC 绑 [1,2] → 并集 in [1,2]（不是交集）', JSON.stringify(c.domain) === JSON.stringify([['company_id', 'in', [1, 2]]]), JSON.stringify(c.domain));

    const unbound = orgScope.isoDomain('orgNope', conn);
    check('未绑定组织 → ORG_SCOPE_UNBOUND（不是空 domain）', !unbound.domain && unbound.error?.error?.code === 'ORG_SCOPE_UNBOUND', JSON.stringify(unbound).slice(0, 140));

    const noCompany = orgScope.isoDomain('orgA', { appKey: 'x', scope: { object: 'lead' } });
    check('connector 缺 scope.company → ORG_SCOPE_UNSUPPORTED（配置错不是用户错）', noCompany.error?.error?.code === 'ORG_SCOPE_UNSUPPORTED', JSON.stringify(noCompany).slice(0, 140));

    const issues = orgScope.validateConnector('crm', { scope: { object: 'lead' } });
    check('validateConnector 对缺 company 的映射报问题（启动自检用）', issues.length === 1 && /company/.test(issues[0]), JSON.stringify(issues));
    check('validateConnector 对正常映射不报', orgScope.validateConnector('crm', conn).length === 0);

    check('拒绝路径写了 iso 审计（未绑定那一次）', auditLines('iso').some((l) => l.code === 'ORG_SCOPE_UNBOUND'));

    // ── 造一条别家公司的商机 ────────────────────────────────────────────
    odooUid = await rpc({ service: 'common', method: 'login', args: ['odoo', 'admin', 'admin'] });
    origCompanyIds = (await odooCall('res.users', 'read', [[odooUid]], { fields: ['company_ids'] }))[0].company_ids;
    if (!origCompanyIds.includes(2)) {
      await odooCall('res.users', 'write', [[odooUid], { company_ids: [[4, 2]] }]);
    }
    leadC2 = await odooCall('crm.lead', 'create', [{ name: MARK, company_id: 2, user_id: 2, team_id: 1, expected_revenue: 777000 }]);

    // ── B 端到端 ────────────────────────────────────────────────────────
    PORT = Number(process.env.VERIFY_PORT || await freePort());
    BASE = `http://127.0.0.1:${PORT}`;
    const main = spawnServer(PORT);
    await waitUp(main);

    const admin = await login('niuguangzu');
    const userA = await login('dev_sales');
    const H = '/base-sdk/v1/app/factory/data/crm?limit=50';

    console.log('\nB. 端到端：改绑定，看到的行跟着变');
    check('启动日志报出组织业务域状态', /iso=组织业务域/.test(main.log), main.log.slice(-200));
    let r = await api(userA, 'GET', H);
    check('未授予角色时仍是 NO_ROLE（隔离不替代授权）', r.status === 403 && r.body?.error?.code === 'NO_ROLE', String(r.body?.error?.code));

    await api(admin, 'POST', '/base-sdk/v1/app/perm/grant', { org_id: ORG, app_key: 'crm', user_id: 'u_dev_sales', role_keys: ['owner'], teams: [] });
    await api(admin, 'POST', '/base-sdk/v1/app/perm/override', { org_id: ORG, app_key: 'crm', user_id: 'u_dev_sales', granted: true, reason: '隔离验收：需要 all 档来证明它也越不过公司边界' });

    r = await api(userA, 'GET', H);
    check('绑 [1] + scope=all → 200', r.status === 200 && r.body?.scope === 'all', `${r.status} ${r.body?.scope}`);
    const names1 = (r.body?.items || []).map((i) => String(i.name));
    check('看不到 company=2 的商机（all 档也越不过组织边界）', !names1.some((n) => n.includes(MARK)), names1.filter((n) => n.includes('验证')).join(','));
    check('能看到 company=1 的 5 条既有商机', names1.length === 5, `实际=${names1.length}`);
    check('响应带 org_scope=[1]（前端显示业务域用）', JSON.stringify(r.body?.org_scope?.map?.((x) => x.id)) === '[1]', JSON.stringify(r.body?.org_scope).slice(0, 120));

    // 改绑成 [1,2] → 立刻能看到那条
    // 用**组织管理员**来测：普通成员本来就该 403，那测不出"边界不可自助"这条
    const put = await api(admin, 'PUT', '/base-sdk/v1/app/org-scope', { org_id: ORG, companies: [1, 2] });
    check('组织管理员也不能自助改绑定（PUT 只给平台运营）', put.status === 403 && put.body?.error?.code === 'FORBIDDEN', `${put.status} ${JSON.stringify(put.body).slice(0, 120)}`);

    const dm = new DatabaseSync(testDb);
    dm.exec(`DELETE FROM org_odoo_scope WHERE org_id = '${ORG}'`);
    dm.prepare('INSERT INTO org_odoo_scope (org_id, company_id, company_name, source, note, created_at) VALUES (?,?,?,?,?,?)')
      .run(ORG, 1, '三施智造', 'manual', null, new Date().toISOString());
    dm.prepare('INSERT INTO org_odoo_scope (org_id, company_id, company_name, source, note, created_at) VALUES (?,?,?,?,?,?)')
      .run(ORG, 2, '三施智造-分部', 'manual', null, new Date().toISOString());
    dm.close();

    r = await api(userA, 'GET', H);
    const names2 = (r.body?.items || []).map((i) => String(i.name));
    check('改绑 [1,2] 后立刻看到 company=2 的那条（边界随绑定变）', names2.some((n) => n.includes(MARK)), `实际=${names2.length}`);
    check('总条数 6 = 5 + 1（不多不少）', names2.length === 6, `实际=${names2.length}`);

    // 未绑定 → 409（不是空列表）
    const dm2 = new DatabaseSync(testDb);
    dm2.exec(`DELETE FROM org_odoo_scope WHERE org_id = '${ORG}'`);
    dm2.close();
    r = await api(userA, 'GET', H);
    check('组织未绑定 → 409 ORG_SCOPE_UNBOUND', r.status === 409 && r.body?.error?.code === 'ORG_SCOPE_UNBOUND', `${r.status} ${r.body?.error?.code}`);
    check('未绑定时不返回空列表（items 不存在）', r.body?.items === undefined, JSON.stringify(r.body).slice(0, 120));

    const w = await api(userA, 'POST', `/base-sdk/v1/app/factory/data/crm/${encodeURIComponent(`odoo:crm.lead:${leadC2}`)}`, { patch: { amount: 1 }, rev: null });
    check('未绑定时写也 409（不是"能写但读不到"）', w.status === 409 && w.body?.error?.code === 'ORG_SCOPE_UNBOUND', `${w.status} ${w.body?.error?.code}`);

    // 恢复绑 [1]
    const dm3 = new DatabaseSync(testDb);
    dm3.prepare('INSERT INTO org_odoo_scope (org_id, company_id, company_name, source, note, created_at) VALUES (?,?,?,?,?,?)')
      .run(ORG, 1, '三施智造', 'manual', null, new Date().toISOString());
    dm3.close();

    // ── C 写与导出 ──────────────────────────────────────────────────────
    console.log('\nC. 写回、导出、漏斗都受同一份边界约束');
    const before = (await odooCall('crm.lead', 'search_read', [[['id', '=', leadC2]]], { fields: ['expected_revenue'] }))[0];
    const cross = await api(userA, 'POST', `/base-sdk/v1/app/factory/data/crm/${encodeURIComponent(`odoo:crm.lead:${leadC2}`)}`, { patch: { amount: 1 }, rev: null });
    check('知道别家行 id 也写不进（all 档同样）', cross.status >= 400 && ['ROW_OUT_OF_SCOPE', 'OUT_OF_SCOPE'].includes(cross.body?.error?.code), `${cross.status} ${cross.body?.error?.code}`);
    const after = (await odooCall('crm.lead', 'search_read', [[['id', '=', leadC2]]], { fields: ['expected_revenue'] }))[0];
    check('越界写没有落到 Odoo（回读未变）', Number(after.expected_revenue) === Number(before.expected_revenue), `${before.expected_revenue} → ${after.expected_revenue}`);

    const exp = await api(userA, 'GET', '/base-sdk/v1/app/factory/data/crm?export=1&limit=5000');
    check('导出不含别家公司的行', exp.status === 200 && (exp.body?.items || []).every((i) => !String(i.name).includes(MARK)), `条数=${exp.body?.items?.length}`);

    const fn = (exp.body?.funnel || []).find((f) => f.key === 'new');
    check('漏斗聚合只覆盖本公司（new 桶仍是 1 条，没算进别家那条）', !!fn && fn.count === 1, JSON.stringify(fn));

    console.log(`\n结果：${pass} PASS / ${failCount} FAIL`);
    if (failCount) process.exitCode = 1;
  } finally {
    killAll();
    await waitExit();
    if (dbCopy) { try { dbCopy.close(); } catch { /* noop */ } }
    // Odoo 侧收尾：删临时商机、还原 company_ids
    try {
      if (leadC2) await odooCall('crm.lead', 'unlink', [[leadC2]]);
      if (origCompanyIds && !origCompanyIds.includes(2)) {
        await odooCall('res.users', 'write', [[odooUid], { company_ids: [[3, 2]] }]);
      }
    } catch (e) { console.log('  Odoo 收尾异常（不影响结论）：', e.message); }
    fs.writeFileSync(cfgPath, origText, 'utf8');
    // 本进程动态 import 过 orgScope → db.mjs 那条连接一直开着副本库，
    // 不关就删不掉（Windows 文件锁）。关掉再删，删干净才不会累积到批量删除阈值。
    try { const m = await import('../base-server/db.mjs'); m.db.close(); } catch { /* 没导过或已关 */ }
    await unlinkRetry(testDb);
    try { rmTree(TMP_ROOT); } catch { /* 已删 */ }
  }
})().catch((e) => {
  console.error('验收异常：', e);
  fs.writeFileSync(cfgPath, origText, 'utf8');
  try { fs.unlinkSync(testDb); } catch { /* noop */ }
  process.exitCode = 1;
});
