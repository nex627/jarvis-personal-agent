/**
 * M8 HTTP 冒烟：起一个本地临时实例（PORT=8799、库副本），实测路由是否真的挂上。
 *
 * 不碰运行中的 8787 容器：临时把 config 指向副本，测完 finally 恢复并关掉子进程。
 *   node scripts/verify-weave-http.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

const root = process.cwd();
const cfgPath = path.join(root, 'config/instance.dev.json');
const origText = fs.readFileSync(cfgPath, 'utf8');
const cfg = JSON.parse(origText);
const testDbRel = 'data/mock/_test-weave-http.db';
const testDb = path.join(root, testDbRel);
const PORT = 8799;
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

async function waitReady() {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(BASE + '/dev/whoami');
      if (r.ok) return true;
    } catch { /* 还没起来 */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

async function req(p, { method = 'GET', cookie = '', body, headers = {} } = {}) {
  const r = await fetch(BASE + p, {
    method,
    headers: {
      ...(cookie ? { Cookie: cookie } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = {};
  try { data = await r.json(); } catch { /* 非 JSON */ }
  return { status: r.status, data, cookie: r.headers.get('set-cookie') || '' };
}

(async () => {
  try {
    const ready = await waitReady();
    if (!ready) {
      console.error('临时实例没起来，日志：\n' + serverLog.slice(-2000));
      failCount++;
      return;
    }
    // 造一条「归属某组织」的数据，专门验证后台跨组织视图不是空数组
    const { DatabaseSync } = await import('node:sqlite');
    const tdb0 = new DatabaseSync(testDb);
    const t0 = new Date().toISOString();
    tdb0.prepare(`INSERT OR REPLACE INTO capabilities
      (subject_id, kind, tags, does, scope, available, org_id, owner_id, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).run(
      'cap_http_probe', 'agent', '["外呼"]', '出报价单', 'org', 1, 'sanshi', 'dev_admin', t0, t0);
    tdb0.prepare(`INSERT OR REPLACE INTO services
      (id, org_id, name, kind, endpoint, tenant_key, credential_ref, visibility, health, status, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      'svc_http_probe', 'sanshi', '外呼共享服务', 'shared',
      'http://internal:9100', 'company_id', 'vault://probe', 'org', 'healthy', 'active', t0, t0);
    tdb0.close();

    console.log('\n[1] 登录（前台 / 后台两套 cookie）');
    const login = await req('/dev/login', {
      method: 'POST', body: { username: 'dev_admin', org_id: 'sanshi' },
    });
    const sid = (login.cookie.match(/base_sid=([^;]+)/) || [])[1] || '';
    check('前台 /dev/login 成功', login.status === 200 && !!sid, JSON.stringify(login.data).slice(0, 120));
    const clog = await req('/console/v1/auth/login', {
      method: 'POST', body: { username: 'admin', password: process.env.CONSOLE_INIT_PASSWORD || 'Sanshi@2026' },
    });
    const csid = (clog.cookie.match(/base_console_sid=([^;]+)/) || [])[1] || '';
    check('后台登录成功', clog.status === 200 && !!csid, JSON.stringify(clog.data).slice(0, 120));
    const FG = `base_sid=${sid}`;
    const BG = `base_console_sid=${csid}`;

    console.log('\n[2] 前台注册表端点（P5 摘要）');
    const caps = await req('/base-sdk/v1/capabilities', { cookie: FG });
    check('GET /capabilities → 200', caps.status === 200 && Array.isArray(caps.data.items));
    const svcs = await req('/base-sdk/v1/services', { cookie: FG });
    check('GET /services → 200', svcs.status === 200 && Array.isArray(svcs.data.items));
    check('组织服务视图无 endpoint 字段',
      (svcs.data.items || []).every((s) => !('endpoint' in s) && !('credential_ref' in s)));
    const apps = await req('/base-sdk/v1/apps', { cookie: FG });
    check('GET /apps → 200 且带 schema 标记', apps.status === 200 && !!apps.data.schema);
    // 迁移态无关：迁移前两个 false、迁移后两个 true 都算通过；两者不一致才是半迁移故障。
    const sch = apps.data.schema || {};
    check('schema 两处迁移标记一致（不允许半迁移）',
      sch.visibility_platform === sch.app_status_machine, JSON.stringify(sch));
    check('schema 两个标记都是布尔',
      typeof sch.visibility_platform === 'boolean' && typeof sch.app_status_machine === 'boolean');
    console.log(`    当前副本迁移态：${sch.visibility_platform ? '已 apply' : '未 apply'}`);

    console.log('\n[3] 主动式 observe（P20）');
    const prop = await req('/base-sdk/v1/action-proposals', {
      method: 'POST', cookie: FG,
      body: { action_type: 'write', title: '改派任务给 B' },
    });
    check('POST /action-proposals → pending', prop.status === 200 && prop.data.status === 'pending',
      JSON.stringify(prop.data).slice(0, 140));
    const props = await req('/base-sdk/v1/action-proposals', { cookie: FG });
    check('GET 能查到刚落的提案', (props.data.items || []).some((p) => p.id === prop.data.id));
    const cross = await req('/base-sdk/v1/action-proposals', {
      method: 'POST', cookie: FG,
      body: { action_type: 'cross_org', title: '发起委托', mode: 'auto' },
    });
    check('跨组织 auto 被拒 403 action_auto_denied',
      cross.status === 403 && cross.data.code === 'action_auto_denied', JSON.stringify(cross.data));

    console.log('\n[4] 隔离值不可自带 / 写入侧端点');
    const bad = await req('/base-sdk/v1/bindings', {
      method: 'POST', cookie: FG,
      body: { app_id: 'x', service_id: 'y', db: 'B' },
    });
    check('自带 db=B → 400 tenant_value_immutable',
      bad.status === 400 && bad.data.code === 'tenant_value_immutable', JSON.stringify(bad.data));
    const capPost = await req('/base-sdk/v1/capabilities', {
      method: 'POST', cookie: FG,
      body: { subject_id: 'cap_http_write', kind: 'agent', tags: ['报价'], does: '出报价单', scope: 'org' },
    });
    check('POST /capabilities → 200', capPost.status === 200 && capPost.data.ok === true,
      JSON.stringify(capPost.data).slice(0, 140));
    const capBad = await req('/base-sdk/v1/capabilities', {
      method: 'POST', cookie: FG,
      body: { subject_id: 'cap_http_bad', org_id: 'other_org' },
    });
    check('登记能力自带 org_id → 400 tenant_value_immutable',
      capBad.status === 400 && capBad.data.code === 'tenant_value_immutable', JSON.stringify(capBad.data));
    const svcPost = await req('/base-sdk/v1/services', {
      method: 'POST', cookie: FG,
      body: { name: '组织自建外呼', kind: 'shared', endpoint: 'http://internal:9200' },
    });
    check('POST /services → 200', svcPost.status === 200 && !!svcPost.data.id, JSON.stringify(svcPost.data));
    const svcBad = await req('/base-sdk/v1/services', {
      method: 'POST', cookie: FG, body: { name: 'x', kind: 'nonsense' },
    });
    check('非法 kind → 400 而非 500', svcBad.status === 400 && svcBad.data.code === 'bad_request',
      JSON.stringify(svcBad.data));
    const abPost = await req('/base-sdk/v1/agent-bindings', {
      method: 'POST', cookie: FG,
      body: { agent_resource_id: 'res_m8_probe_agent', subject_id: 'dev_admin', subject_type: 'user' },
    });
    check('POST /agent-bindings → 200', abPost.status === 200 && abPost.data.status === 'active',
      JSON.stringify(abPost.data));
    const abGet = await req('/base-sdk/v1/agent-bindings', { cookie: FG });
    check('GET /agent-bindings 不返回 credential_ref',
      abGet.status === 200 && (abGet.data.items || []).every((x) => !('credential_ref' in x)));

    console.log('\n[5] 后台注册表（平台运营）');
    const bcaps = await req('/console/v1/capabilities', { cookie: BG });
    check('GET /console/v1/capabilities → 200', bcaps.status === 200 && Array.isArray(bcaps.data.items));
    // 后台视图不能是「看似成功的空数组」：必须能跨组织看到归属某组织的能力
    check('后台能力视图非空（跨组织可见）', (bcaps.data.items || []).length > 0,
      'items=' + (bcaps.data.items || []).length);
    const bsvcs = await req('/console/v1/services', { cookie: BG });
    check('GET /console/v1/services → 200', bsvcs.status === 200 && Array.isArray(bsvcs.data.items));
    check('后台服务视图含 endpoint 等敏感列',
      (bsvcs.data.items || []).length > 0 && 'endpoint' in bsvcs.data.items[0]);
    const reviews = await req('/console/v1/apps/reviews', { cookie: BG });
    check('GET /console/v1/apps/reviews → 200', reviews.status === 200 && Array.isArray(reviews.data.items));
    const noAuth = await req('/console/v1/capabilities');
    check('后台端点未登录 → 401 console_unauthenticated', noAuth.status === 401);

    console.log('\n[6] SDK 数据面下发 brand（07 P1-16）');
    // 直接在副本库里插一张未过期票据，避免走完整握手
    const tdb = new DatabaseSync(testDb);
    const app = tdb.prepare('SELECT id, org_id FROM apps LIMIT 1').get();
    if (app) {
      const token = 'tok_m8_http_test';
      tdb.prepare(`INSERT OR REPLACE INTO embed_tokens (token, app_id, user_id, org_id, expires_at, created_at)
                   VALUES (?,?,?,?,?,?)`).run(
        token, app.id, 'dev_admin', app.org_id,
        new Date(Date.now() + 300000).toISOString(), new Date().toISOString());
      tdb.close();
      const stats = await req('/sdk/v1/embed/stats', {
        headers: { Authorization: 'Bearer ' + token },
      });
      check('GET /sdk/v1/embed/stats → 200', stats.status === 200, JSON.stringify(stats.data).slice(0, 120));
      const expected = JSON.parse(fs.readFileSync(path.join(root, 'data/config/appearance.json'), 'utf8')).aiName;
      check('响应带 brand 且等于 appearance.aiName', stats.data.brand === expected,
        `brand=${stats.data.brand}, expected=${expected}`);
    } else {
      console.log('  ⏭ 副本里没有 app，跳过票据测试');
    }

    console.log('\n[7] 组件静态文件');
    const js = await fetch(BASE + '/sdk/v1/embed.js');
    const jsText = await js.text();
    check('embed.js 可访问', js.status === 200 && jsText.includes('weave-workbench'));
    check('embed.js 含 weave-agent', jsText.includes('weave-agent'));
    check('embed.js 无硬编码品牌词', !jsText.includes('三施智造'));
  } catch (e) {
    console.error('\nHTTP 冒烟异常：', e.stack || e.message);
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
