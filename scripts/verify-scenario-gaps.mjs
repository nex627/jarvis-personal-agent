/**
 * 30 号文档 §6.6 的验收脚本：场景缺口 G1~G4 的 HTTP + 落库回归。
 *
 * 做法与 verify-weave-http.mjs 一致：复制开发库 → 临时把 config 指向副本 →
 * 起一个 :8797 的临时实例 → 实测 → finally 恢复配置、删副本、关子进程。
 * 不碰运行中的 8787 容器，也不写开发库。
 *
 *   node scripts/verify-scenario-gaps.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

const root = process.cwd();
const cfgPath = path.join(root, 'config/instance.dev.json');
const origText = fs.readFileSync(cfgPath, 'utf8');
const cfg = JSON.parse(origText);
const testDbRel = 'data/mock/_test-scenario-gaps.db';
const testDb = path.join(root, testDbRel);
const PORT = 8797;
const BASE = `http://127.0.0.1:${PORT}`;
const OTHER_ORG = 'smoke3s9ra'; // 库里已有的第二个组织，其 dev_admin 是 admin

fs.copyFileSync(path.join(root, cfg.db.path), testDb);
cfg.db.path = testDbRel;
fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + '\n');

let pass = 0, failCount = 0, skipped = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('  ✅ ' + name); }
  else { failCount++; console.log('  ❌ ' + name + (extra ? ' — ' + extra : '')); }
};
const skip = (name, why) => { skipped++; console.log('  ⏭  ' + name + ' — ' + why); };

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

const rodb = () => new DatabaseSync(testDb);
const sqlo = (sql, ...args) => {
  const d = rodb();
  try { return d.prepare(sql).all(...args); } finally { d.close(); }
};

(async () => {
  try {
    if (!await waitReady()) {
      console.error('临时实例没起来，日志：\n' + serverLog.slice(-2000));
      failCount++;
      return;
    }

    // 迁移态无关：真库 apply 后副本跟着变成新 CHECK，脚本要同时验前后两种状态。
    // 未迁移 → 验守卫（409 + 不落库）；已迁移 → 验放行（200 + platform 真落库）。
    const MIGRATED = !!sqlo("SELECT sql FROM sqlite_master WHERE type='table' AND name='resources'")[0]
      ?.sql.includes("'platform'");
    console.log(`\n[0] 副本迁移态：${MIGRATED ? '已 apply' : '未 apply'}`);

    console.log('\n[1] 三套身份（前台 A / 前台 B / 后台）');
    const la = await req('/dev/login', { method: 'POST', body: { username: 'dev_admin', org_id: 'sanshi' } });
    const lb = await req('/dev/login', { method: 'POST', body: { username: 'dev_admin', org_id: OTHER_ORG } });
    const lc = await req('/console/v1/auth/login', {
      method: 'POST', body: { username: 'admin', password: process.env.CONSOLE_INIT_PASSWORD || 'Sanshi@2026' },
    });
    const A = `base_sid=${(la.cookie.match(/base_sid=([^;]+)/) || [])[1] || ''}`;
    const B = `base_sid=${(lb.cookie.match(/base_sid=([^;]+)/) || [])[1] || ''}`;
    const C = `base_console_sid=${(lc.cookie.match(/base_console_sid=([^;]+)/) || [])[1] || ''}`;
    check('前台 A（sanshi）登录', la.status === 200 && !!la.data.user?.user_id);
    check('前台 B（第二组织）登录', lb.status === 200 && !!lb.data.user?.user_id);
    check('后台平台运营登录', lc.status === 200);
    const aUid = la.data.user?.user_id;
    const bUid = lb.data.user?.user_id;
    if (!aUid || !bUid) { console.error('登录没拿到 user_id，后续用例无法继续'); return; }

    // ── G1 / P8：任务责任留痕 ──────────────────────────────────────────
    console.log('\n[2] G1 派单 → 承接 → 交付，责任列真落库');
    const disp = await req('/admin/v1/tasks/dispatch', {
      method: 'POST', cookie: A,
      body: { to_org_id: OTHER_ORG, title: '30号场景核查-责任留痕', type: 'generic' },
    });
    check('派单成功', disp.status === 200 && !!disp.data.id, JSON.stringify(disp.data).slice(0, 160));
    const taskId = disp.data.id;
    if (taskId) {
      const acc = await req(`/admin/v1/tasks/${taskId}/accept`, { method: 'POST', cookie: B, body: {} });
      check('承接响应回读 accepted_by', acc.status === 200 && acc.data.accepted_by === bUid,
        JSON.stringify(acc.data).slice(0, 160));
      const del = await req(`/admin/v1/tasks/${taskId}/deliver`, {
        method: 'POST', cookie: B, body: { note: '已交付，附结果说明' },
      });
      check('交付响应回读 delivered_by / delivered_at',
        del.status === 200 && del.data.delivered_by === bUid && !!del.data.delivered_at,
        JSON.stringify(del.data).slice(0, 160));
      const row = sqlo('SELECT accepted_by, delivered_by, delivered_at, assignee, status FROM tasks WHERE id=?', taskId)[0];
      check('库里三列非空且值正确（用例 1）',
        row?.accepted_by === bUid && row?.delivered_by === bUid && !!row?.delivered_at,
        JSON.stringify(row));
      check('既有 assignee 语义未被破坏（用例 2）', row?.assignee === 'dev_admin' && row?.status === 'done',
        JSON.stringify(row));
      const outList = await req('/admin/v1/tasks', { cookie: A });
      const outRow = (outList.data.items || []).find((t) => t.id === taskId);
      check('派单方列表返回责任三列', !!outRow && 'accepted_by' in outRow && 'delivered_by' in outRow && 'delivered_at' in outRow);
      const inList = await req('/admin/v1/tasks/inbound', { cookie: B });
      const inRow = (inList.data.items || []).find((t) => t.id === taskId);
      check('承接方收件箱返回责任三列', !!inRow && inRow.delivered_by === bUid);
    }

    // ── G2 / P4：platform 档 ───────────────────────────────────────────
    console.log('\n[3] G2 visibility=platform 与四档回归');
    const before = sqlo('SELECT COUNT(*) AS n FROM resources')[0].n;
    const plat = await req('/base-sdk/v1/register', {
      method: 'POST', cookie: A, body: { type: 'agent', name: 'platform档探针', visibility: 'platform' },
    });
    if (MIGRATED) {
      check('迁移后 visibility=platform 可登记（用例 3）',
        plat.status === 200 && !!plat.data.id,
        `${plat.status} ${JSON.stringify(plat.data).slice(0, 160)}`);
      check('platform 档真的落库',
        sqlo('SELECT visibility FROM resources WHERE id=?', plat.data.id || '')[0]?.visibility === 'platform');
      check('放行后确实发生 INSERT', sqlo('SELECT COUNT(*) AS n FROM resources')[0].n === before + 1);
    } else {
      check('迁移未 apply 时返回 409 schema_migration_required（用例 3）',
        plat.status === 409 && plat.data.code === 'schema_migration_required',
        `${plat.status} ${JSON.stringify(plat.data).slice(0, 160)}`);
      check('409 时未发生 INSERT', sqlo('SELECT COUNT(*) AS n FROM resources')[0].n === before);
    }
    for (const v of ['private', 'shared', 'team', 'org']) {
      const r = await req('/base-sdk/v1/register', {
        method: 'POST', cookie: A, body: { type: 'agent', name: `档位回归-${v}`, visibility: v },
      });
      check(`四档回归 ${v} 仍为 200（用例 4）`, r.status === 200, JSON.stringify(r.data).slice(0, 120));
    }
    const badVis = await req('/base-sdk/v1/register', {
      method: 'POST', cookie: A, body: { type: 'agent', name: '非法档', visibility: 'nope' },
    });
    check('非法档仍为 400 bad_visibility', badVis.status === 400 && badVis.data.code === 'bad_visibility');

    // ── G4 / P10：分身与按人列举 ───────────────────────────────────────
    console.log('\n[4] G4 一人多分身 + owner=mine');
    const av1 = await req('/base-sdk/v1/register', {
      method: 'POST', cookie: A, body: { type: 'avatar', name: '分身甲-外呼', visibility: 'private' },
    });
    const av2 = await req('/base-sdk/v1/register', {
      method: 'POST', cookie: A, body: { type: 'avatar', name: '分身乙-报价', visibility: 'private' },
    });
    check('分身可登记且可登记多个（用例 5）', av1.status === 200 && av2.status === 200 && av1.data.id !== av2.data.id);
    if (av1.data.id) {
      const avRows = sqlo("SELECT id, type, owner_id FROM resources WHERE id IN (?,?)", av1.data.id, av2.data.id);
      check('两行都是 type=avatar 且归属本人', avRows.length === 2 && avRows.every((r) => r.type === 'avatar' && r.owner_id === aUid));
      const toolRows = sqlo('SELECT resource_id FROM tools WHERE resource_id IN (?,?)', av1.data.id, av2.data.id);
      check('avatar 不产生 tools 行', toolRows.length === 0);
    }
    const mine = await req('/base-sdk/v1/resources?owner=mine', { cookie: A });
    const allRows = await req('/base-sdk/v1/resources', { cookie: A });
    check('owner=mine 只返回本人的行（用例 6）',
      mine.status === 200 && (mine.data.items || []).length > 0 &&
      (mine.data.items || []).every((r) => r.owner_id === aUid),
      `mine=${(mine.data.items || []).length}`);
    check('不传 owner 时行为不变（返回 >= mine）',
      allRows.status === 200 && (allRows.data.items || []).length >= (mine.data.items || []).length);
    const badType = await req('/base-sdk/v1/register', {
      method: 'POST', cookie: A, body: { type: 'nonsense', name: '非法类型' },
    });
    check('非法 type 仍为 400 bad_type', badType.status === 400 && badType.data.code === 'bad_type');

    // ── G3 / P3：App 可见度可配 ────────────────────────────────────────
    console.log('\n[5] G3 App visibility 与审核链路');
    const appList = await req('/admin/v1/apps', { cookie: A });
    const app = (appList.data.items || [])[0];
    check('能列出本组织 App', !!app && !!app.id, JSON.stringify(appList.data).slice(0, 160));
    if (app) {
      const bad = await req(`/admin/v1/apps/${app.id}/visibility`, {
        method: 'PATCH', cookie: A, body: { visibility: 'nope' },
      });
      check('PATCH 非法值 → 400（用例 8）', bad.status === 400 && bad.data.code === 'bad_visibility');
      const cross = await req(`/admin/v1/apps/${app.id}/visibility`, {
        method: 'PATCH', cookie: B, body: { visibility: 'shared' },
      });
      check('PATCH 跨组织 → 404 not_found（用例 7）', cross.status === 404,
        `${cross.status} ${JSON.stringify(cross.data).slice(0, 120)}`);
      const platPatch = await req(`/admin/v1/apps/${app.id}/visibility`, {
        method: 'PATCH', cookie: A, body: { visibility: 'platform' },
      });
      if (MIGRATED) {
        check('PATCH platform（迁移后）→ 200（用例 9）',
          platPatch.status === 200 && platPatch.data.visibility === 'platform',
          `${platPatch.status} ${JSON.stringify(platPatch.data).slice(0, 160)}`);
      } else {
        check('PATCH platform（迁移未 apply）→ 409（用例 9）',
          platPatch.status === 409 && platPatch.data.code === 'schema_migration_required',
          `${platPatch.status} ${JSON.stringify(platPatch.data).slice(0, 160)}`);
      }
      const shared = await req(`/admin/v1/apps/${app.id}/visibility`, {
        method: 'PATCH', cookie: A, body: { visibility: 'shared' },
      });
      check('PATCH shared → 200', shared.status === 200 && shared.data.visibility === 'shared');
      const prodVis = sqlo('SELECT visibility FROM resources WHERE id=?', shared.data.product_id)[0];
      check('改的是 product 行的 visibility', prodVis?.visibility === 'shared');
      const sub = await req(`/base-sdk/v1/apps/${app.id}/submit`, { method: 'POST', cookie: A, body: {} });
      check('submit 链路仍可用（免审分支）', sub.status === 200 && sub.data.status === 'active',
        JSON.stringify(sub.data).slice(0, 160));
      const reviews = await req('/console/v1/apps/reviews', { cookie: C });
      check('后台待审端点可用', reviews.status === 200 && Array.isArray(reviews.data.items));

      const apiMigrated = !!(reviews.data.schema?.visibility_platform && reviews.data.schema?.app_status_machine);
      check('接口 schema 与库迁移态一致', apiMigrated === MIGRATED,
        `api=${apiMigrated} db=${MIGRATED}`);
      if (MIGRATED) {
        const up = await req(`/admin/v1/apps/${app.id}/visibility`, {
          method: 'PATCH', cookie: A, body: { visibility: 'platform' },
        });
        const sub2 = await req(`/base-sdk/v1/apps/${app.id}/submit`, { method: 'POST', cookie: A, body: {} });
        check('迁移后 platform → submit 进 review（用例 10）',
          up.status === 200 && sub2.data.status === 'review' && sub2.data.needs_review === true,
          JSON.stringify(sub2.data).slice(0, 160));
        const pend = await req('/console/v1/apps/reviews', { cookie: C });
        const rv = await req(`/console/v1/apps/${app.id}/review`, {
          method: 'POST', cookie: C, body: { decision: 'approve', note: '场景核查通过' },
        });
        check('后台审核通过 → active（用例 11）',
          (pend.data.items || []).some((x) => x.id === app.id) && rv.status === 200 && rv.data.status === 'active',
          JSON.stringify(rv.data).slice(0, 160));
      } else {
        skip('用例 10 / 11（platform → review → 后台批准）', '副本未跑 migrate-m8.mjs --apply，前置不满足');
      }
    }

    // ── 不退化 ────────────────────────────────────────────────────────
    console.log('\n[6] 既有路由不退化（用例 12 的本脚本部分）');
    const caps = await req('/base-sdk/v1/capabilities', { cookie: A });
    check('M8 /capabilities 仍 200', caps.status === 200 && Array.isArray(caps.data.items));
    const svcs = await req('/base-sdk/v1/services', { cookie: A });
    check('M8 /services 仍 200 且组织视图无 endpoint',
      svcs.status === 200 && (svcs.data.items || []).every((s) => !('endpoint' in s)));
    const embed = await fetch(BASE + '/sdk/v1/embed.js');
    check('SDK embed.js 仍可访问', embed.status === 200);
  } catch (e) {
    console.error('\n验收异常：', e.stack || e.message);
    console.error('服务日志尾部：\n' + serverLog.slice(-1500));
    failCount++;
  } finally {
    child.kill('SIGTERM');
    fs.writeFileSync(cfgPath, origText);
    fs.rmSync(testDb, { force: true });
  }

  console.log(`\n结果：${pass} 通过 / ${failCount} 失败 / ${skipped} 跳过`);
  console.log('完整回归请另跑：verify-embed.mjs / verify-transfer.mjs / verify-weave.mjs / verify-weave-http.mjs');
  process.exit(failCount ? 1 : 0);
})();
