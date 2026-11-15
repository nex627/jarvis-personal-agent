/**
 * 31 号 C 节验收：`platform` 档的跨组织可见性（平台目录）。
 *
 *   node scripts/verify-platform-directory.mjs
 *
 * 库副本 + :8796 临时实例，不写真库、不碰 8787 容器。
 * 用例：审核前不可见 → 审核后可见 → 字段白名单 → 非 platform/停用不出现
 *       → 既有 /resources 逐字不变 → 未登录 401。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

const root = process.cwd();
const cfgPath = path.join(root, 'config/instance.dev.json');
const origText = fs.readFileSync(cfgPath, 'utf8');
const cfg = JSON.parse(origText);
const testDbRel = 'data/mock/_test-platform-dir.db';
const testDb = path.join(root, testDbRel);
const PORT = 8796;
const BASE = `http://127.0.0.1:${PORT}`;
const OTHER_ORG = 'smoke3s9ra';
const FIELDS = ['id', 'org_id', 'type', 'name', 'summary', 'price', 'status', 'created_at'];
const SECRET_FIELDS = ['endpoint', 'credential_ref', 'shared_with', 'owner_id', 'product_id'];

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

async function waitReady() {
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(BASE + '/dev/whoami')).ok) return true; } catch { /* 启动中 */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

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

const sql = (statement, ...args) => {
  const d = new DatabaseSync(testDb);
  try { return d.prepare(statement).all(...args); } finally { d.close(); }
};
const runSql = (statement, ...args) => {
  const d = new DatabaseSync(testDb);
  try { d.prepare(statement).run(...args); } finally { d.close(); }
};

(async () => {
  try {
    if (!await waitReady()) {
      console.error('临时实例没起来，日志：\n' + serverLog.slice(-2000));
      failCount++;
      return;
    }

    console.log('\n[1] 三套身份登录');
    const la = await req('/dev/login', { method: 'POST', body: { username: 'dev_admin', org_id: 'sanshi' } });
    const lb = await req('/dev/login', { method: 'POST', body: { username: 'dev_admin', org_id: OTHER_ORG } });
    const lc = await req('/console/v1/auth/login', {
      method: 'POST', body: { username: 'admin', password: process.env.CONSOLE_INIT_PASSWORD || 'Sanshi@2026' },
    });
    const A = `base_sid=${(la.cookie.match(/base_sid=([^;]+)/) || [])[1] || ''}`;
    const B = `base_sid=${(lb.cookie.match(/base_sid=([^;]+)/) || [])[1] || ''}`;
    const C = `base_console_sid=${(lc.cookie.match(/base_console_sid=([^;]+)/) || [])[1] || ''}`;
    check('A / B / 后台都登录成功',
      la.status === 200 && lb.status === 200 && lc.status === 200);

    console.log('\n[2] 未登录不可读（C5）');
    const anon = await req('/base-sdk/v1/platform/resources');
    check('未登录 → 401', anon.status === 401, String(anon.status));

    const appList = await req('/admin/v1/apps', { cookie: A });
    const app = (appList.data.items || [])[0];
    check('能列出本组织 App', !!app?.id, JSON.stringify(appList.data).slice(0, 160));
    if (!app) { console.error('没有 App，后续用例无法继续'); return; }

    console.log('\n[3] 升档 → 提交审核 → 审核前不可见（C2）');
    const up = await req(`/admin/v1/apps/${app.id}/visibility`, {
      method: 'PATCH', cookie: A, body: { visibility: 'platform' },
    });
    check('PATCH platform → 200', up.status === 200 && up.data.visibility === 'platform',
      `${up.status} ${JSON.stringify(up.data).slice(0, 160)}`);
    const sub = await req(`/base-sdk/v1/apps/${app.id}/submit`, { method: 'POST', cookie: A, body: {} });
    check('submit → review（needs_review）',
      sub.status === 200 && sub.data.status === 'review' && sub.data.needs_review === true,
      JSON.stringify(sub.data).slice(0, 160));
    const before = await req('/base-sdk/v1/platform/resources', { cookie: B });
    check('B 组织可读目录（200）', before.status === 200 && Array.isArray(before.data.items));
    check('审核前该资源不出现在目录',
      !(before.data.items || []).some((x) => x.id === up.data.product_id),
      JSON.stringify(before.data.items).slice(0, 200));

    console.log('\n[4] 审核通过 → 可见 + 字段白名单（C2 / C3）');
    const rv = await req(`/console/v1/apps/${app.id}/review`, {
      method: 'POST', cookie: C, body: { decision: 'approve', note: '平台目录验收' },
    });
    check('后台批准 → active', rv.status === 200 && rv.data.status === 'active',
      JSON.stringify(rv.data).slice(0, 160));
    const after = await req('/base-sdk/v1/platform/resources', { cookie: B });
    const row = (after.data.items || []).find((x) => x.id === up.data.product_id);
    check('审核后 B 组织能看到该资源', !!row, JSON.stringify(after.data.items).slice(0, 240));
    if (row) {
      check('字段只含 C3 白名单',
        Object.keys(row).every((k) => FIELDS.includes(k)), Object.keys(row).join(','));
      check('不含任何敏感列',
        SECRET_FIELDS.every((k) => !(k in row)));
    }

    console.log('\n[5] 非 platform / 停用资源不出现（C4）');
    check('非 platform 档资源不出现',
      (after.data.items || []).every((x) =>
        sql('SELECT visibility FROM resources WHERE id=?', x.id)[0]?.visibility === 'platform'));
    runSql("UPDATE resources SET status='suspended' WHERE id=?", up.data.product_id);
    const suspended = await req('/base-sdk/v1/platform/resources', { cookie: B });
    check('status=suspended 后从目录消失',
      !(suspended.data.items || []).some((x) => x.id === up.data.product_id));
    runSql("UPDATE resources SET status='active' WHERE id=?", up.data.product_id);

    console.log('\n[6] 既有 /resources 逐字不变（C1 的关键保障）');
    const own = await req('/base-sdk/v1/resources', { cookie: B });
    check('B 组织 /resources 仍 200', own.status === 200 && Array.isArray(own.data.items));
    check('B 组织 /resources 仍只有本组织的行',
      (own.data.items || []).every((x) => x.org_id === OTHER_ORG),
      JSON.stringify((own.data.items || []).map((x) => x.org_id)));
    check('A 组织的 platform 资源没有混进 /resources',
      !(own.data.items || []).some((x) => x.id === up.data.product_id));
    const mine = await req('/base-sdk/v1/resources?owner=mine', { cookie: A });
    check('owner=mine 仍可用（G4 不退化）', mine.status === 200);
  } catch (e) {
    console.error('\n验收异常：', e.stack || e.message);
    console.error('服务日志尾部：\n' + serverLog.slice(-1500));
    failCount++;
  } finally {
    child.kill('SIGTERM');
    fs.writeFileSync(cfgPath, origText);
    fs.rmSync(testDb, { force: true });
  }

  console.log(`\n结果：${pass} 通过 / ${failCount} 失败`);
  process.exit(failCount ? 1 : 0);
})();
