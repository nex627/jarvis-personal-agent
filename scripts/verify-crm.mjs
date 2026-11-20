/**
 * 标准 CRM 只读端点验收（docs/weave/61 号 D0/D4/D5）。
 *
 * 验的是「底座独立模块」这条新路：
 *   1. sszz 登录读到 5 条测试数据（全部 is_test=1）
 *   2. stage 过滤正确（lead=2 等）
 *   3. stats 漏斗按阶段聚合
 *   4. 详情含联系人 + 商机阶段
 *   5. 跨公司隔离：sanshi 登录只看到自己 1 条，看不到 sszz 的 5 条
 *   6. 安全反例：坏 stage 400、不存在的客户 404、无登录 401
 *   7. 只读确认：GET 不改数据、没有写端点
 *
 * 副本演练不写真库：复制开发库 → config 临时指向副本 → 起 :8799 临时实例 →
 * 实测 → finally 恢复配置、删副本、关子进程。不碰运行中的 8787。
 *
 *   node scripts/verify-crm.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

const root = process.cwd();
const cfgPath = path.join(root, 'config/instance.dev.json');
const origText = fs.readFileSync(cfgPath, 'utf8');
const cfg = JSON.parse(origText);
const testDbRel = 'data/mock/_test-crm.db';
const testDb = path.join(root, testDbRel);
// 避开 Docker 端口转发占用的 8800–8831 段，用 8900–8989。
const PORT = Number(process.env.VERIFY_PORT || (8900 + Math.floor(Math.random() * 90)));
const BASE = `http://127.0.0.1:${PORT}`;

fs.copyFileSync(path.join(root, cfg.db.path), testDb);
cfg.db.path = testDbRel;
fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + '\n');

let pass = 0, failCount = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('  ✅ ' + name); }
  else { failCount++; console.log('  ❌ ' + name + (extra ? ' — ' + extra : '')); }
};

const child = spawn(process.execPath, ['base-server/server.mjs'], {
  cwd: root,
  env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
child.stdout.on('data', (d) => { serverLog += d.toString(); });
child.stderr.on('data', (d) => { serverLog += d.toString(); });

async function req(p, { method = 'GET', cookie = '', body } = {}) {
  const r = await fetch(BASE + p, {
    method,
    headers: {
      ...(cookie ? { Cookie: cookie } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = {};
  try { data = await r.json(); } catch { /* 非 JSON */ }
  return { status: r.status, data, cookie: r.headers.get('set-cookie') || '' };
}
const countOf = (sql, ...args) => {
  const d = new DatabaseSync(testDb);
  try { return d.prepare(sql).get(...args).n; } finally { d.close(); }
};
async function login(username, orgId) {
  const r = await req('/dev/login', { method: 'POST', body: { username, org_id: orgId } });
  const sid = (r.cookie.match(/base_sid=([^;]+)/) || [])[1] || '';
  return { status: r.status, cookie: `base_sid=${sid}`, user: r.data.user };
}

(async () => {
  try {
    let up = false;
    for (let i = 0; i < 60; i++) {
      try { if ((await fetch(BASE + '/dev/whoami')).ok) { up = true; break; } } catch { /* 启动中 */ }
      await new Promise((r) => setTimeout(r, 250));
    }
    if (!up) { console.error('临时实例没起来：\n' + serverLog.slice(-2000)); failCount++; return; }

    const crm = '/base-sdk/v1/app/crm';

    console.log('\n[1] 登录 + 客户列表');
    const a = await login('admin', 'sszz');
    check('sszz admin 登录成功', a.status === 200 && !!a.user, JSON.stringify(a.data));
    const list = await req(crm + '/customers', { cookie: a.cookie });
    check('列表 200', list.status === 200, JSON.stringify(list.data));
    check('sszz 看到 5 条客户', list.data.items?.length === 5, '实际 ' + list.data.items?.length);
    check('全部标注 is_test=1', list.data.items?.every((x) => x.is_test === 1));
    const names = list.data.items?.map((x) => x.name) || [];
    check('读到真实客户名 Nordwind', names.some((n) => n.includes('Nordwind')));
    check('列表只暴露白名单字段（无 note 正文之外的泄露列）',
      list.data.items?.every((x) => 'stage' in x && 'amount' in x && !('shared_with' in x)));

    console.log('\n[2] stage 过滤');
    const leads = await req(crm + '/customers?stage=lead', { cookie: a.cookie });
    check('lead 阶段过滤 = 2 条', leads.data.items?.length === 2, '实际 ' + leads.data.items?.length);
    check('过滤结果阶段全是 lead', leads.data.items?.every((x) => x.stage === 'lead'));

    console.log('\n[3] 漏斗统计');
    const stats = await req(crm + '/stats', { cookie: a.cookie });
    check('stats 200', stats.status === 200);
    check('total = 5', stats.data.total === 5, '实际 ' + stats.data.total);
    check('阶段聚合 lead=2', stats.data.by_stage?.lead?.count === 2, JSON.stringify(stats.data.by_stage));
    check('阶段聚合 quotation=1', stats.data.by_stage?.quotation?.count === 1);
    check('阶段聚合 won=1', stats.data.by_stage?.won?.count === 1);

    console.log('\n[4] 详情（联系人 + 商机）');
    const detail = await req(crm + '/customers/crm_cus_nordwind', { cookie: a.cookie });
    check('详情 200', detail.status === 200);
    check('客户名正确', detail.data.customer?.name?.includes('Nordwind'));
    check('含联系人', Array.isArray(detail.data.contacts) && detail.data.contacts.length >= 1);
    check('联系人字段白名单（无 org_id 泄露）',
      detail.data.contacts?.every((x) => 'name' in x && !('org_id' in x)));
    check('含商机阶段', Array.isArray(detail.data.leads) && detail.data.leads.length >= 1);

    console.log('\n[4b] 联系人 / 商机列表（61 号 §一·补新增入口）');
    const contactsRes = await req(crm + '/contacts', { cookie: a.cookie });
    check('contacts 200', contactsRes.status === 200, JSON.stringify(contactsRes.data).slice(0, 200));
    check('sszz 联系人 = 2 条', contactsRes.data.items?.length === 2, '实际 ' + contactsRes.data.items?.length);
    check('联系人带所属客户名', contactsRes.data.items?.every((x) => !!x.customer_name && 'customer_id' in x));
    check('联系人无 org_id 泄露', contactsRes.data.items?.every((x) => !('org_id' in x)));
    const leadsRes = await req(crm + '/leads', { cookie: a.cookie });
    check('leads 200', leadsRes.status === 200, JSON.stringify(leadsRes.data).slice(0, 200));
    check('sszz 商机 = 2 条', leadsRes.data.items?.length === 2, '实际 ' + leadsRes.data.items?.length);
    check('商机带阶段/金额/所属客户', leadsRes.data.items?.every((x) => 'stage' in x && 'amount' in x && !!x.customer_name));
    check('商机无 org_id 泄露', leadsRes.data.items?.every((x) => !('org_id' in x)));

    console.log('\n[5] 跨公司隔离');
    const b = await login('dev_admin', 'sanshi');
    const sanshiList = await req(crm + '/customers', { cookie: b.cookie });
    check('sanshi 登录成功', b.status === 200);
    check('sanshi 只看到自己 1 条', sanshiList.data.items?.length === 1, '实际 ' + sanshiList.data.items?.length);
    check('sanshi 看不到 sszz 的 Nordwind',
      !sanshiList.data.items?.some((x) => x.name?.includes('Nordwind')));
    const crossDetail = await req(crm + '/customers/crm_cus_nordwind', { cookie: b.cookie });
    check('sanshi 查 sszz 客户详情 = 404', crossDetail.status === 404, '实际 ' + crossDetail.status);
    const sanshiContacts = await req(crm + '/contacts', { cookie: b.cookie });
    const sanshiLeads = await req(crm + '/leads', { cookie: b.cookie });
    check('sanshi 联系人列表为空（看不到 sszz 的）', (sanshiContacts.data.items?.length ?? 0) === 0, '实际 ' + sanshiContacts.data.items?.length);
    check('sanshi 商机列表为空（看不到 sszz 的）', (sanshiLeads.data.items?.length ?? 0) === 0, '实际 ' + sanshiLeads.data.items?.length);

    console.log('\n[6] 安全反例');
    const badStage = await req(crm + '/customers?stage=hacker', { cookie: a.cookie });
    check('坏 stage = 400', badStage.status === 400, '实际 ' + badStage.status);
    const missing = await req(crm + '/customers/crm_no_such', { cookie: a.cookie });
    check('不存在客户 = 404', missing.status === 404, '实际 ' + missing.status);
    const anon = await req(crm + '/customers');
    check('无登录 = 401', anon.status === 401, '实际 ' + anon.status);
    const anonContacts = await req(crm + '/contacts');
    const anonLeads = await req(crm + '/leads');
    check('contacts 无登录 = 401', anonContacts.status === 401, '实际 ' + anonContacts.status);
    check('leads 无登录 = 401', anonLeads.status === 401, '实际 ' + anonLeads.status);

    console.log('\n[7] 只读确认');
    const before = countOf('SELECT COUNT(*) n FROM crm_customers');
    await req(crm + '/customers', { cookie: a.cookie });
    await req(crm + '/stats', { cookie: a.cookie });
    const after = countOf('SELECT COUNT(*) n FROM crm_customers');
    check('GET 不改数据', before === after, `${before} -> ${after}`);
    const post = await req(crm + '/customers', { method: 'POST', cookie: a.cookie, body: { name: 'hack' } });
    check('无写端点（POST 不被接受）', post.status !== 200, '实际 ' + post.status);

    console.log(`\n===== CRM 验收：${pass} PASS / ${failCount} FAIL =====`);
    if (failCount) console.log('服务日志尾部：\n' + serverLog.slice(-1500));
  } catch (e) {
    console.error('验收脚本异常：', e);
    failCount++;
  } finally {
    // Windows 下 SIGTERM 有时杀不干净 → 用 taskkill /F 强杀进程本身。
    // 注意：绝不能加 /T（杀整棵进程树）——脚本由工具的子 shell 启动，/T 会误伤父 shell 导致外层 SIGTERM。
    // server.mjs 是 spawn 的直接子进程、无孙进程，单杀 PID 足够。
    try {
      if (process.platform === 'win32' && child.pid) {
        const { execSync } = await import('node:child_process');
        try { execSync(`taskkill //PID ${child.pid} //F`, { stdio: 'ignore' }); } catch { /* ignore */ }
      } else { child.kill('SIGTERM'); }
    } catch { /* ignore */ }
    fs.writeFileSync(cfgPath, origText);
    try { fs.unlinkSync(testDb); } catch { /* ignore */ }
    console.log('[cleanup] 临时实例已关、配置已恢复、副本已删');
  }
  process.exitCode = failCount ? 1 : 0;
})();
