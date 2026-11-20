/**
 * W3 验收：通用应用权限（66 号 §十 + §14.9）
 *
 *   node scripts/verify-perm.mjs
 *
 * 覆盖四段：
 *   A 策略自检（配错启动即炸：缺策略 / caps 指向未声明的动作）
 *   B 身份（未授权 NO_ROLE / 邮箱懒匹配自动落库 / 缺邮箱时 ODOO_UNBOUND 而不是空列表）
 *   C 范围（self 只看自己 / team 只看本团队 / all 需显式授予否则降级并记 escalation）
 *   D 动作（advance 与 write 分开判 / 越权写没写到 Odoo / 撤销即失效 / 动作位与实际一致）
 *
 * 铁律：副本演练 —— 复制库 → 改配置 → 临时端口起实例 → 实测 → finally 删副本、还原配置。
 * Odoo 侧会临时建 3 条商机作为"可分辨的数据"，finally 里 unlink 掉（不碰真库里的既有数据）。
 */
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { rmTree, rmFile } from './lib/tmpclean.mjs';

const root = process.cwd();
const cfgPath = path.join(root, 'config/instance.dev.json');
const origText = fs.readFileSync(cfgPath, 'utf8');
const cfg = JSON.parse(origText);

const testDbRel = 'data/mock/_test-verify-perm.db';
const testDb = path.join(root, testDbRel);
const TMP_ROOT = path.join(root, 'data/_verify-perm');
const TMP_AUDIT = path.join(TMP_ROOT, 'audit');
const TMP_IDEM = path.join(TMP_ROOT, 'idem');
const TMP_BAD = path.join(TMP_ROOT, 'policy-bad');
const TMP_MISSING = path.join(TMP_ROOT, 'policy-missing');

const ORG = 'sanshi';
const ODOO_URL = 'http://127.0.0.1:8069/jsonrpc';

let PORT = 0;
function freePort() {
  return new Promise((resolve, reject) => {
    let tries = 0;
    const attempt = () => {
      const p = 9160 + Math.floor(Math.random() * 120);
      const srv = net.createServer();
      srv.once('error', () => { srv.close(); if (++tries > 40) reject(new Error('找不到空闲端口')); else attempt(); });
      srv.once('listening', () => srv.close(() => resolve(p)));
      srv.listen(p, '127.0.0.1');
    };
    attempt();
  });
}

let pass = 0;
let failCount = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { failCount++; console.log('  FAIL ' + name + (extra ? ' — ' + extra : '')); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── 实例 ────────────────────────────────────────────────────────────────
const children = [];
function spawnServer(port, extraEnv = {}) {
  const rec = { child: null, log: '', port };
  rec.child = spawn(process.execPath, ['base-server/server.mjs'], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      AUDIT_DIR: TMP_AUDIT,
      IDEM_DIR: TMP_IDEM,
      HEALTH_TTL_MS: '0',
      RATE_USER_READ: '5000',
      RATE_ORG_WRITE: '5000',
      ...extraEnv,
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

/** 起一个"应当拒绝启动"的实例，返回 { code, log } */
async function expectStartupFail(port, env) {
  const rec = spawnServer(port, env);
  for (let i = 0; i < 100; i++) {
    if (rec.child.exitCode != null) return { code: rec.child.exitCode, log: rec.log };
    await sleep(150);
  }
  try { rec.child.kill('SIGKILL'); } catch { /* noop */ }
  return { code: null, log: rec.log };
}

// ── HTTP ────────────────────────────────────────────────────────────────
let BASE = '';
async function api(cookie, method, p, body) {
  const headers = {};
  if (cookie) headers.cookie = cookie;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const r = await fetch(BASE + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let j = null;
  try { j = await r.json(); } catch { /* 非 JSON */ }
  return { status: r.status, body: j, headers: r.headers };
}
async function login(username) {
  const r = await fetch(BASE + '/dev/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, org_id: ORG }),
  });
  if (!r.ok) throw new Error(`登录失败 ${username}: ${r.status}`);
  const raw = r.headers.get('set-cookie') || '';
  return raw.split(';')[0];
}

// ── Odoo（只用来造可分辨的数据，finally 里删掉）───────────────────────────
let odooUid = null;
async function rpc(params) {
  const r = await fetch(ODOO_URL, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', method: 'call', id: 1, params }),
  });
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
function auditLines(app = 'perm') {
  const f = path.join(TMP_AUDIT, today(), `${app}.jsonl`);
  if (!fs.existsSync(f)) return [];
  return fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
}

const leadIds = [];
let dbCopy = null;

(async () => {
  try {
    // ── 副本准备 ────────────────────────────────────────────────────────
    fs.mkdirSync(TMP_ROOT, { recursive: true });
    rmFile(testDb); // 先清上次遗留：收尾删除可能被环境 safe-delete 钩子拦下，启动时兜住防累积
fs.copyFileSync(path.join(root, cfg.db.path), testDb);
    cfg.db.path = testDbRel;
    fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2), 'utf8');

    // 副本里清空权限状态与主体映射，让"未授权"从零开始（不影响真库）
    dbCopy = new DatabaseSync(testDb);
    for (const t of ['app_members', 'app_member_teams', 'app_scope_overrides', 'app_policy_versions']) {
      try { dbCopy.exec(`DELETE FROM ${t}`); } catch (e) { console.log('  清理失败', t, e.message); }
    }
    dbCopy.exec("DELETE FROM odoo_user_map WHERE org_id = 'sanshi'");
    dbCopy.exec("UPDATE accounts SET email = NULL WHERE tenant = 'sanshi'");

    // Odoo 造 3 条可分辨的商机：A1(uid2/team1) A2(uid2/team4) B1(uid9/team1)
    odooUid = await rpc({ service: 'common', method: 'login', args: ['odoo', 'admin', 'admin'] });
    for (const spec of [
      { name: '【验证】A1 本人团队1', user_id: 2, team_id: 1, expected_revenue: 1000 },
      { name: '【验证】A2 本人团队4', user_id: 2, team_id: 4, expected_revenue: 2000 },
      { name: '【验证】B1 他人团队1', user_id: 9, team_id: 1, expected_revenue: 3000 },
    ]) {
      leadIds.push(await odooCall('crm.lead', 'create', [spec]));
    }

    PORT = Number(process.env.VERIFY_PORT || await freePort());
    BASE = `http://127.0.0.1:${PORT}`;
    const main = spawnServer(PORT);
    await waitUp(main);

    const admin = await login('niuguangzu');
    const userA = await login('dev_sales');
    const userB = await login('dev_buyer');

    // ══ A 策略自检 ════════════════════════════════════════════════════
    console.log('\nA. 策略自检与授予面');
    check('实例启动日志含「R1/R2/策略 自检通过」', /R1\/R2\/策略 自检通过/.test(main.log), main.log.slice(-300));
    check('策略版本表启动后只有 1 行（不重复记）', (() => {
      const n = dbCopy.prepare("SELECT COUNT(*) c FROM app_policy_versions WHERE app_key='crm'").get().c;
      return n === 1;
    })());

    const pol = await api(admin, 'GET', '/base-sdk/v1/app/perm/policy?app_key=crm');
    check('GET /perm/policy 返回 crm 的 3 个角色', pol.status === 200 && pol.body?.roles?.length === 3, JSON.stringify(pol.body).slice(0, 160));
    check('policy.object 与 connector.scope.object 一致（lead）', pol.body?.object === 'lead', String(pol.body?.object));

    // 配错的两类启动失败（缺策略 / caps 指向未声明的动作）
    fs.mkdirSync(TMP_BAD, { recursive: true });
    fs.mkdirSync(TMP_MISSING, { recursive: true });
    fs.writeFileSync(path.join(TMP_BAD, 'crm.policy.json'), JSON.stringify({
      app: 'crm', version: 1,
      objects: { lead: { label: '商机', actions: ['read', 'write'] } },
      roles: [{ key: 'sales', label: '销售', caps: ['lead.delete'], scope: 'self' }],
      defaultRole: 'sales',
    }, null, 2), 'utf8');
    const bad = await expectStartupFail(await freePort(), { POLICY_DIR: TMP_BAD });
    check('策略里有未声明的动作 → 启动失败（非 0 退出）', bad.code === 1, `exit=${bad.code}`);
    check('失败信息点名了那个动作', /未声明的动作 delete|lead\.delete/.test(bad.log), bad.log.slice(-400));

    const missing = await expectStartupFail(await freePort(), { POLICY_DIR: TMP_MISSING });
    check('配方存在但策略缺失 → 启动失败', missing.code === 1, `exit=${missing.code}`);
    check('失败信息说明「策略缺失」', /策略缺失/.test(missing.log), missing.log.slice(-300));

    // ══ B 身份 ════════════════════════════════════════════════════════
    console.log('\nB. 身份：失败关闭 + 邮箱懒匹配');
    const noRole = await api(userA, 'GET', '/base-sdk/v1/app/factory/data/crm');
    check('未授予角色 → 403 NO_ROLE（不默认给 defaultRole）', noRole.status === 403 && noRole.body?.error?.code === 'NO_ROLE', JSON.stringify(noRole.body).slice(0, 120));

    const emailOk = await api(admin, 'POST', '/base-sdk/v1/app/perm/member-email', { org_id: ORG, user_id: 'u_dev_sales', email: 'admin@example.com' });
    check('管理员可为成员填邮箱（自动匹配的输入）', emailOk.status === 200, JSON.stringify(emailOk.body).slice(0, 120));

    const grantSales = await api(admin, 'POST', '/base-sdk/v1/app/perm/grant', {
      org_id: ORG, app_key: 'crm', user_id: 'u_dev_sales', role_keys: ['sales'], teams: [],
    });
    check('授予 sales 成功', grantSales.status === 200 && grantSales.body?.item?.roles?.includes('sales'), JSON.stringify(grantSales.body).slice(0, 140));

    const selfData = await api(userA, 'GET', '/base-sdk/v1/app/factory/data/crm?limit=50');
    check('sales 读列表 200，scope=self', selfData.status === 200 && selfData.body?.scope === 'self', `${selfData.status} ${JSON.stringify(selfData.body).slice(0, 120)}`);
    check('items 全是自己的行（7 条：库内 5 + 本次 2）', selfData.body?.items?.length === 7, `实际=${selfData.body?.items?.length}`);
    check('actions.advance=false（销售不能自己推阶段）', selfData.body?.actions?.advance === false);
    check('actions.write=true', selfData.body?.actions?.write === true);

    const mapRow = dbCopy.prepare("SELECT odoo_uid, matched_by, odoo_login FROM odoo_user_map WHERE org_id='sanshi' AND user_id='u_dev_sales'").get();
    check('第一次鉴权就把身份自动落库（matched_by=email，无人调 bind）', !!mapRow && mapRow.matched_by === 'email' && Number(mapRow.odoo_uid) === 2, JSON.stringify(mapRow));

    // 未填邮箱的人：必须 ODOO_UNBOUND，而不是空列表
    await api(admin, 'POST', '/base-sdk/v1/app/perm/grant', { org_id: ORG, app_key: 'crm', user_id: 'u_dev_buyer', role_keys: ['sales'], teams: [] });
    const unbound = await api(userB, 'GET', '/base-sdk/v1/app/factory/data/crm');
    check('未填邮箱且未绑 → 409 ODOO_UNBOUND', unbound.status === 409 && unbound.body?.error?.code === 'ODOO_UNBOUND', `${unbound.status} ${JSON.stringify(unbound.body).slice(0, 140)}`);
    check('错误里带回原因 NO_EMAIL（不是笼统一句"没权限"）', unbound.body?.error?.reason === 'NO_EMAIL', String(unbound.body?.error?.reason));

    const bind = await api(admin, 'POST', '/base-sdk/v1/app/perm/odoo-bind', { org_id: ORG, user_id: 'u_dev_buyer', odoo_uid: 9 });
    check('排障接口可手工绑（后台动作，非前台流程）', bind.status === 200, JSON.stringify(bind.body).slice(0, 140));
    const bData = await api(userB, 'GET', '/base-sdk/v1/app/factory/data/crm');
    check('绑上后 self 档只看到自己那 1 条', bData.status === 200 && bData.body?.items?.length === 1, `实际=${bData.body?.items?.length}`);

    // ══ C 范围 ════════════════════════════════════════════════════════
    console.log('\nC. 数据范围三档');
    const mgr = await api(admin, 'POST', '/base-sdk/v1/app/perm/grant', {
      org_id: ORG, app_key: 'crm', user_id: 'u_dev_sales', role_keys: ['manager'], teams: ['crm.team:1'],
    });
    check('授予 manager + 团队 crm.team:1', mgr.status === 200 && mgr.body?.item?.teams?.includes('crm.team:1'));
    const teamData = await api(userA, 'GET', '/base-sdk/v1/app/factory/data/crm?limit=50');
    check('manager 读列表 scope=team', teamData.body?.scope === 'team', String(teamData.body?.scope));
    check('team 档只含 team 1 的 2 条（不含 team 4）', teamData.body?.items?.length === 2, `实际=${teamData.body?.items?.length}`);
    check('actions.advance=true（经理能推阶段）', teamData.body?.actions?.advance === true);

    // all 未授予 → 降级 team + escalation
    await api(admin, 'POST', '/base-sdk/v1/app/perm/grant', {
      org_id: ORG, app_key: 'crm', user_id: 'u_dev_sales', role_keys: ['owner'], teams: ['crm.team:1'],
    });
    const downgraded = await api(userA, 'GET', '/base-sdk/v1/app/factory/data/crm?limit=50');
    check('owner 未获 override → 实际降为 team（R-P3）', downgraded.body?.scope === 'team', String(downgraded.body?.scope));
    check('响应带 scopeNote=all-not-granted（降级看得见）', downgraded.body?.scopeNote === 'all-not-granted', String(downgraded.body?.scopeNote));
    check('降级同时写了 escalation 审计', auditLines().some((l) => l.kind === 'escalation' && l.code === 'SCOPE_ESCALATION_DENIED'));

    const shortReason = await api(admin, 'POST', '/base-sdk/v1/app/perm/override', {
      org_id: ORG, app_key: 'crm', user_id: 'u_dev_sales', granted: true, reason: '行',
    });
    check('override 理由太短 → 400（all 档必须留理由）', shortReason.status === 400 && shortReason.body?.error?.code === 'INVALID_VALUE', String(shortReason.status));

    const ov = await api(admin, 'POST', '/base-sdk/v1/app/perm/override', {
      org_id: ORG, app_key: 'crm', user_id: 'u_dev_sales', granted: true, reason: '销售负责人需要看全组织商机',
    });
    check('组织管理员显式 override 成功', ov.status === 200);
    const allData = await api(userA, 'GET', '/base-sdk/v1/app/factory/data/crm?limit=50');
    check('override 后 scope=all，能看全 8 条', allData.body?.scope === 'all' && allData.body?.items?.length === 8, `${allData.body?.scope} / ${allData.body?.items?.length}`);

    // ══ D 动作 ════════════════════════════════════════════════════════
    console.log('\nD. 动作判定与写回');
    // 回到 sales（self），验越权写
    await api(admin, 'POST', '/base-sdk/v1/app/perm/grant', {
      org_id: ORG, app_key: 'crm', user_id: 'u_dev_sales', role_keys: ['sales'], teams: [],
    });
    const rowB = `odoo:crm.lead:${leadIds[2]}`;
    const before = (await odooCall('crm.lead', 'search_read', [[['id', '=', leadIds[2]]]], { fields: ['expected_revenue', 'stage_id'] }))[0];

    const stageNoCap = await api(userA, 'POST', `/base-sdk/v1/app/factory/data/crm/${encodeURIComponent(`odoo:crm.lead:${leadIds[0]}`)}`, {
      patch: { stage: 'proposal' }, rev: null,
    });
    check('sales 改阶段 → 403 NO_CAP（需要 advance）', stageNoCap.status === 403 && stageNoCap.body?.error?.code === 'NO_CAP', `${stageNoCap.status} ${JSON.stringify(stageNoCap.body).slice(0, 120)}`);

    const crossWrite = await api(userA, 'POST', `/base-sdk/v1/app/factory/data/crm/${encodeURIComponent(rowB)}`, {
      patch: { amount: 999 }, rev: null,
    });
    check('sales 写他人行 → 403 ROW_OUT_OF_SCOPE', crossWrite.status === 403 && crossWrite.body?.error?.code === 'ROW_OUT_OF_SCOPE', `${crossWrite.status} ${JSON.stringify(crossWrite.body).slice(0, 120)}`);
    const after = (await odooCall('crm.lead', 'search_read', [[['id', '=', leadIds[2]]]], { fields: ['expected_revenue'] }))[0];
    check('越权写没有写到 Odoo（回读值不变）', Number(after.expected_revenue) === Number(before.expected_revenue), `${before.expected_revenue} → ${after.expected_revenue}`);

    // 乐观锁令牌：REV_REQUIRED 默认开后，合法写必须带当前 rev（每次写成功都会换代）
    const revOf = async (cookie, id) => {
      const r = await api(cookie, 'GET', '/base-sdk/v1/app/factory/data/crm?limit=50');
      return (r.body?.items || []).find((i) => i.id === id)?.rev ?? null;
    };
    const ownId = `odoo:crm.lead:${leadIds[0]}`;
    const ownWrite = await api(userA, 'POST', `/base-sdk/v1/app/factory/data/crm/${encodeURIComponent(ownId)}`, {
      patch: { amount: 1500 }, rev: await revOf(userA, ownId),
    });
    check('写自己的行 → 200', ownWrite.status === 200 && Number(ownWrite.body?.item?.amount) === 1500, JSON.stringify(ownWrite.body).slice(0, 160));

    // manager 推阶段 + 回读计算字段
    await api(admin, 'POST', '/base-sdk/v1/app/perm/grant', {
      org_id: ORG, app_key: 'crm', user_id: 'u_dev_sales', role_keys: ['manager'], teams: ['crm.team:1'],
    });
    const advance = await api(userA, 'POST', `/base-sdk/v1/app/factory/data/crm/${encodeURIComponent(ownId)}`, {
      patch: { stage: 'proposal' }, rev: await revOf(userA, ownId),
    });
    check('manager 推阶段 → 200，阶段落到 proposal', advance.status === 200 && advance.body?.item?.stage?.key === 'proposal', JSON.stringify(advance.body?.item?.stage));
    check('赢单率是 Odoo 回读的计算值（不是本地猜的）', typeof advance.body?.item?.probability === 'number', String(advance.body?.item?.probability));

    // 一人两角色：caps 并集、scope 取最宽
    await api(admin, 'POST', '/base-sdk/v1/app/perm/grant', {
      org_id: ORG, app_key: 'crm', user_id: 'u_dev_sales', role_keys: ['sales', 'manager'], teams: ['crm.team:1'],
    });
    const multi = await api(userA, 'GET', '/base-sdk/v1/app/factory/data/crm?limit=50');
    check('一人两角色 → write 与 advance 都在（caps 并集）', multi.body?.actions?.write === true && multi.body?.actions?.advance === true);
    check('一人两角色 → scope 取最宽（team，而非 self）', multi.body?.scope === 'team', String(multi.body?.scope));

    // 只读应用：动作位与实际判定一致
    await api(admin, 'POST', '/base-sdk/v1/app/perm/grant', {
      org_id: ORG, app_key: 'sale', user_id: 'u_dev_sales', role_keys: ['sales'], teams: [],
    });
    const saleData = await api(userA, 'GET', '/base-sdk/v1/app/factory/data/sale?limit=50');
    check('sale 只读角色：actions.write=false', saleData.body?.actions?.write === false, JSON.stringify(saleData.body?.actions));
    const saleWrite = await api(userA, 'POST', `/base-sdk/v1/app/factory/data/sale/${encodeURIComponent('odoo:sale.order:149')}`, {
      patch: { deadline: '2026-12-31' }, rev: null,
    });
    check('actions.write=false 时写必然 NO_CAP（前后端不会各说一套）', saleWrite.status === 403 && saleWrite.body?.error?.code === 'NO_CAP', `${saleWrite.status} ${JSON.stringify(saleWrite.body).slice(0, 120)}`);
    check('权限判定先于 rowRef 解析（不泄露行是否存在）', saleWrite.body?.error?.code !== 'BAD_ROW_REF');

    // /me 与列表口径一致
    const me = await api(userA, 'GET', '/base-sdk/v1/app/perm/me?app_key=sale');
    check('GET /perm/me 与列表响应的 actions 一致', me.status === 200 && me.body?.actions?.write === false, JSON.stringify(me.body).slice(0, 120));

    // 撤销 = 覆盖式写入的空数组
    await api(admin, 'POST', '/base-sdk/v1/app/perm/grant', {
      org_id: ORG, app_key: 'crm', user_id: 'u_dev_sales', role_keys: [], teams: [],
    });
    const revoked = await api(userA, 'GET', '/base-sdk/v1/app/factory/data/crm');
    check('role_keys: [] 撤销后立刻 NO_ROLE', revoked.status === 403 && revoked.body?.error?.code === 'NO_ROLE', String(revoked.body?.error?.code));

    // ══ 审计对账 ══════════════════════════════════════════════════════
    console.log('\nE. 审计对账');
    const lines = auditLines();
    const kinds = new Set(lines.map((l) => l.kind));
    check('perm.jsonl 有 deny（NO_ROLE / NO_CAP / ROW_OUT_OF_SCOPE）', lines.some((l) => l.code === 'NO_ROLE') && lines.some((l) => l.code === 'NO_CAP') && lines.some((l) => l.code === 'ROW_OUT_OF_SCOPE'));
    check('perm.jsonl 有 escalation / grant / auto_match', kinds.has('escalation') && kinds.has('grant') && kinds.has('auto_match'), [...kinds].join(','));
    const denyTrace = stageNoCap.headers.get('x-trace-id');
    check('响应头 trace_id 与审计行一致', !!denyTrace && lines.some((l) => l.trace_id === denyTrace), String(denyTrace));

    // 迁移幂等/无漂移（副本）
    const mig = spawnSync(process.execPath, ['base-server/migrate.mjs', '--check', '--db', testDbRel], { cwd: root, encoding: 'utf8' });
    check('副本 migrate --check 通过（无待执行、无漂移）', mig.status === 0 && /通过/.test(mig.stdout || ''), (mig.stdout || '').slice(-200));

    // 再起一个实例：策略没变就不该多记版本
    const second = spawnServer(await freePort());
    await waitUp(second);
    const n2 = dbCopy.prepare("SELECT COUNT(*) c FROM app_policy_versions WHERE app_key='crm'").get().c;
    check('重启实例不重复记策略版本（只记变化）', n2 === 1, `实际=${n2}`);
  } catch (e) {
    failCount++;
    console.log('\n  ✗ 异常：' + (e && e.stack ? e.stack : e));
  } finally {
    killAll();
    await sleep(600);
    try { if (dbCopy) dbCopy.close(); } catch { /* noop */ }
    // Odoo 侧临时数据必须删掉（不碰既有商机）
    if (odooUid && leadIds.length) {
      try { await odooCall('crm.lead', 'unlink', [leadIds]); console.log(`\n  已清理临时商机 ${leadIds.join(',')}`); }
      catch (e) { console.log('  ⚠ 临时商机清理失败（请手工删）：', leadIds.join(','), e.message); }
    }
    fs.writeFileSync(cfgPath, origText, 'utf8');
    // 带重试：子进程可能还持有句柄（Windows 上 kill 返回 ≠ 已释放）
    for (const f of [testDb, testDb + '-wal', testDb + '-shm']) rmFile(f);
    try { rmTree(TMP_ROOT); } catch { /* noop */ }
    console.log(`\n合计 ${pass} PASS / ${failCount} FAIL`);
    process.exit(failCount ? 1 : 0);
  }
})();
