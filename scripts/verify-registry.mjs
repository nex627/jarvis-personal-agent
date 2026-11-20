/**
 * W1.5 验收：应用注册表与上架流程（69 号 W1.5 · 72 号 §2.7 A2）
 *
 * 不拉浏览器，直接打接口（比 UI 断言稳定，也不会因为样式改动误报）。
 *
 *   node scripts/verify-registry.mjs
 *
 * 副本演练：复制库 → 临时端口实例 → 全部在副本上跑 → finally 删副本/关进程/清理临时配方。
 */
import fs from 'node:fs';
import { rmFile } from './lib/tmpclean.mjs';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { bootstrapPerm } from './lib/perm-bootstrap.mjs';

const root = process.cwd();
const cfgPath = path.join(root, 'config/instance.dev.json');
const origText = fs.readFileSync(cfgPath, 'utf8');
const cfg = JSON.parse(origText);
const testDbRel = 'data/mock/_test-verify-registry.db';
const testDb = path.join(root, testDbRel);
// 端口必须**探测后再用**：原来取随机数，撞上本机别的服务时子进程 EADDRINUSE 直接死，
// 表现成「实例没起来」并空转 20 多秒（2026-11-18 串跑时真踩到过）。
let PORT = 0;
let BASE = '';

/** 找一个当前空闲的本地端口（不占住，只是探一下） */
function freePort() {
  return new Promise((resolve, reject) => {
    let tries = 0;
    const attempt = () => {
      const p = 9060 + Math.floor(Math.random() * 140);
      const srv = net.createServer();
      srv.once('error', () => { srv.close(); if (++tries > 30) reject(new Error('找不到空闲端口')); else attempt(); });
      srv.once('listening', () => srv.close(() => resolve(p)));
      srv.listen(p, '127.0.0.1');
    };
    attempt();
  });
}

const TMP_RECIPE = path.join(root, 'recipes/_tmp_registry_verify.json');

let pass = 0, failCount = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('  ok  ' + name); }
  else { failCount++; console.log('  FAIL ' + name + (extra ? ' — ' + extra : '')); }
};

rmFile(testDb); // 先清上次遗留：收尾删除可能被环境 safe-delete 钩子拦下，启动时兜住防累积
fs.copyFileSync(path.join(root, cfg.db.path), testDb);
// 副本必须是完整的一份：0 字节或半截的副本会让子进程在 ensureSchema 上崩掉，
// 而报错长得像"实例没起来"，很容易误判成端口/环境问题。
const srcSize = fs.statSync(path.join(root, cfg.db.path)).size;
const dstSize = fs.statSync(testDb).size;
if (!dstSize || dstSize !== srcSize) {
  throw new Error(`副本复制不完整：源=${srcSize}B 副本=${dstSize}B`);
}
cfg.db.path = testDbRel;
fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + '\n');

// 验收必须从「全新库」出发：真库里的 app_registry 可能已被人工上架/下线，
// 不清空的话「新库全部 draft」「默认列表为空」这几条会跟着真库历史飘。
// 清空后由启动时的自动登记重新写入 draft 行。
try {
  const d = new DatabaseSync(testDb);
  const has = d.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='app_registry'").get();
  if (has) d.exec('DELETE FROM app_registry');
  d.close();
} catch { /* 表还不存在：启动时 ensureSchema 会建 */ }

/** 临时配方：验证"新配方 → 自动登记为 draft" */
const tmpRecipe = {
  id: 'tmp_registry_verify',
  meta: { title: '注册表验收应用', icon: 'list', origin: 'verify', description: 'verify-registry 临时配方' },
  nav: [{ group: '业务数据', items: [{ key: 'list', label: '列表', view: 'list' }] }],
  fields: [{ key: 'name', label: '名称', type: 'text', primary: true }],
  views: { list: { type: 'list', fields: ['name'] } },
  stages: [],
};

let child = null;
let log = '';
function startServer() {
  child = spawn(process.execPath, ['base-server/server.mjs'], {
    cwd: root, env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (d) => { log += d; });
  child.stderr.on('data', (d) => { log += d; });
}

let cookie = '';

async function login(username = 'admin', orgId = 'sszz') {
  const r = await fetch(BASE + '/dev/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, org_id: orgId }),
  });
  const sc = r.headers.get('set-cookie') || '';
  return sc.split(';')[0];
}

async function get(pathname) {
  const r = await fetch(BASE + pathname, { headers: { cookie } });
  const body = await r.json().catch(() => ({}));
  return { status: r.status, body };
}
async function post(pathname, payload = {}) {
  const r = await fetch(BASE + pathname, {
    method: 'POST',
    headers: { cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const body = await r.json().catch(() => ({}));
  return { status: r.status, body };
}

(async () => {
  try {
    PORT = Number(process.env.VERIFY_PORT || await freePort());
    BASE = `http://127.0.0.1:${PORT}`;
    startServer();
    let up = false;
    for (let i = 0; i < 80; i++) {
      try { if ((await fetch(BASE + '/')).ok) { up = true; break; } } catch { /* wait */ }
      await new Promise((r) => setTimeout(r, 250));
    }
    if (!up) throw new Error(`临时实例 :${PORT} 没起来：\n` + log.slice(-1200));
    cookie = await login();
    await bootstrapPerm(BASE, cookie, { apps: ['sale'] });
    check('dev 会话可用', cookie.startsWith('base_sid='), cookie);

    console.log('\n[1] 启动自动登记：现有配方都在注册表里，且默认 draft');
    const all1 = await get('/base-sdk/v1/app/factory/apps?all=1');
    check('GET /factory/apps?all=1 返回 200', all1.status === 200, String(all1.status));
    const keys = (all1.body.apps || []).map((a) => a.app_key);
    check('crm 已登记', keys.includes('crm'), keys.join(','));
    check('sale 已登记', keys.includes('sale'), keys.join(','));
    check('新库全部 draft（不会自动上架）',
      (all1.body.apps || []).every((a) => a.status === 'draft'),
      JSON.stringify((all1.body.apps || []).map((a) => `${a.app_key}:${a.status}`)));
    check('canManage=true（管理员）', all1.body.canManage === true);

    console.log('\n[2] 默认列表只给已上架：draft 不出现');
    const pub0 = await get('/base-sdk/v1/app/factory/apps');
    check('未上架时默认列表为空', (pub0.body.apps || []).length === 0, JSON.stringify(pub0.body.apps));

    console.log('\n[3] 上架 crm → 默认列表出现');
    const pubRes = await post('/base-sdk/v1/app/factory/apps/crm/publish');
    check('上架返回 200', pubRes.status === 200, String(pubRes.status));
    check('状态变为 published', pubRes.body.app?.status === 'published', JSON.stringify(pubRes.body.app));
    check('记录了 published_at', Boolean(pubRes.body.app?.published_at));
    const pub1 = await get('/base-sdk/v1/app/factory/apps');
    check('默认列表出现 crm', (pub1.body.apps || []).map((a) => a.app_key).includes('crm'));
    check('sale 仍未上架（不连带）', !(pub1.body.apps || []).map((a) => a.app_key).includes('sale'));

    console.log('\n[4] 未上架不拦直连 URL（权限归 66 号，不在这层拦）');
    const direct = await get('/base-sdk/v1/app/factory/data/sale');
    check('draft 应用数据仍可取（sale）', direct.status === 200, String(direct.status));

    console.log('\n[5] 新配方 → /apps/sync → 自动登记 draft');
    fs.writeFileSync(TMP_RECIPE, JSON.stringify(tmpRecipe, null, 2));
    const sync = await post('/base-sdk/v1/app/factory/apps/sync');
    check('sync 返回 200', sync.status === 200, String(sync.status));
    check('sync 新增 1 条', sync.body.added >= 1, JSON.stringify(sync.body));
    const all2 = await get('/base-sdk/v1/app/factory/apps?all=1');
    const tmp = (all2.body.apps || []).find((a) => a.app_key === 'tmp_registry_verify');
    check('新配方出现在注册表', Boolean(tmp));
    check('新配方状态是 draft', tmp?.status === 'draft', tmp?.status);

    console.log('\n[6] 配方改动 → 指纹变化 → 标记"配方已更新"（不自动下架）');
    await post('/base-sdk/v1/app/factory/apps/tmp_registry_verify/publish');
    fs.writeFileSync(TMP_RECIPE, JSON.stringify({ ...tmpRecipe, meta: { ...tmpRecipe.meta, title: '注册表验收应用 v2' } }, null, 2));
    await post('/base-sdk/v1/app/factory/apps/sync');
    const all3 = await get('/base-sdk/v1/app/factory/apps?all=1');
    const tmp2 = (all3.body.apps || []).find((a) => a.app_key === 'tmp_registry_verify');
    check('标题已同步', tmp2?.title === '注册表验收应用 v2', tmp2?.title);
    check('标记 recipe_changed', tmp2?.recipe_changed === true, String(tmp2?.recipe_changed));
    check('状态仍是 published（不会自动下线）', tmp2?.status === 'published', tmp2?.status);

    console.log('\n[7] 下线 → 默认列表消失，all 里仍在');
    const off = await post('/base-sdk/v1/app/factory/apps/crm/offline');
    check('下线返回 200', off.status === 200, String(off.status));
    check('状态 offline', off.body.app?.status === 'offline', JSON.stringify(off.body.app));
    const pub2 = await get('/base-sdk/v1/app/factory/apps');
    check('默认列表不再出现 crm', !(pub2.body.apps || []).map((a) => a.app_key).includes('crm'));
    const all4 = await get('/base-sdk/v1/app/factory/apps?all=1');
    check('all 里仍能看到（历史保留）', (all4.body.apps || []).some((a) => a.app_key === 'crm'));

    console.log('\n[8] 未登录不能上架 / 不能看未上架');
    const savedCookie = cookie;
    cookie = '';
    const anonPub = await post('/base-sdk/v1/app/factory/apps/crm/publish');
    check('匿名上架被拒（401/403）', anonPub.status === 401 || anonPub.status === 403, String(anonPub.status));
    cookie = savedCookie;

    console.log('\n[9] 非管理员：看不到未上架，也不能上架');
    // 用真实成员账号（dev_sales / tenant=sanshi）。会话在内存里，改库里的 role 不会影响已签发的会话，
    // 所以必须换一个真成员登录，不能靠 UPDATE users 取巧。
    const memberCookie = await login('dev_sales', 'sanshi');
    check('成员会话可用', memberCookie.startsWith('base_sid='), memberCookie);
    cookie = memberCookie;
    const asMemberAll = await get('/base-sdk/v1/app/factory/apps?all=1');
    check('成员带 ?all=1 也只得已上架', asMemberAll.body.includeUnpublished === false, JSON.stringify(asMemberAll.body.includeUnpublished));
    check('成员 canManage=false', asMemberAll.body.canManage === false);
    const memberPub = await post('/base-sdk/v1/app/factory/apps/crm/publish');
    check('成员上架被拒 403', memberPub.status === 403, String(memberPub.status));
    cookie = savedCookie;

    console.log(`\n结果：${pass} PASS / ${failCount} FAIL`);
    if (failCount) process.exitCode = 1;
  } finally {
    if (child) child.kill('SIGTERM');
    fs.writeFileSync(cfgPath, origText);
    rmFile(testDb); // 带重试：子进程可能还持有句柄
    try { fs.unlinkSync(TMP_RECIPE); } catch { /* noop */ }
    // 临时配方若已被主库登记过，清掉（只可能在副本里，这里防手滑）
    try {
      const main = new DatabaseSync(path.join(root, cfg.db.path));
      main.prepare("DELETE FROM app_registry WHERE app_key = 'tmp_registry_verify'").run();
      main.close();
    } catch { /* 表可能还没建 */ }
  }
})().catch((e) => {
  console.error('验收异常：', e);
  fs.writeFileSync(cfgPath, origText);
  rmFile(testDb); // 带重试：子进程可能还持有句柄
  try { fs.unlinkSync(TMP_RECIPE); } catch { /* noop */ }
  process.exitCode = 1;
});
