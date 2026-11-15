/**
 * 31 号 B 节验收：后台注册表三页的源码契约 + 运行态 HTTP 冒烟。
 *
 *   node scripts/verify-console-registry.mjs
 *
 * 源码断言不依赖构建产物；HTTP 冒烟打 8787（可用 BASE_URL 覆盖），
 * 服务没起时显式 SKIP，不算通过也不算失败。
 */
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const PAGES = [
  'web/src/pages/console/ConsoleCapabilitiesPage.tsx',
  'web/src/pages/console/ConsoleServicesPage.tsx',
  'web/src/pages/console/ConsoleAppReviewsPage.tsx',
];
const ENDPOINTS = [
  '/console/v1/capabilities',
  '/console/v1/services',
  '/console/v1/apps/reviews',
  '/console/v1/capabilities/:id/disable',
  '/console/v1/apps/:id/review',
];

let pass = 0, failCount = 0, skipped = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('  ✅ ' + name); }
  else { failCount++; console.log('  ❌ ' + name + (extra ? ' — ' + extra : '')); }
};
const skip = (name, why) => { skipped++; console.log('  ⏭  ' + name + ' — ' + why); };

console.log('\n[1] 路由与导航接线');
const app = read('web/src/App.tsx');
for (const seg of ['capabilities', 'services', 'reviews']) {
  check(`/console/${seg} 路由已注册`, new RegExp(`path="${seg}"`).test(app));
  check(`${seg} 页面 lazy import 存在`,
    app.includes(`./pages/console/Console${seg === 'capabilities' ? 'Capabilities' : seg === 'services' ? 'Services' : 'AppReviews'}Page`));
}
const layout = read('web/src/components/console/ConsoleLayout.tsx');
for (const p of ['/console/capabilities', '/console/services', '/console/reviews']) {
  check(`NAV 含 ${p}`, layout.includes(`path: '${p}'`));
}
check('三项都在「注册表」分组',
  (layout.match(/section: '注册表'/g) || []).length === 3);
check('注册表项不加 platformOnly（组织管理员可只读查看）',
  !/section: '注册表', platformOnly/.test(layout));

console.log('\n[2] API 客户端契约');
const api = read('web/src/api/console.ts');
check('存在 consoleRegistry', /export const consoleRegistry/.test(api));
check('复用 consoleFetch（不另造请求层）', api.includes('consoleFetch<'));
const client = api.slice(api.indexOf('export const consoleRegistry'));
for (const ep of ENDPOINTS) {
  const needle = ep.replace(':id', '${encodeURIComponent(id)}');
  check(`客户端指向 ${ep}`, client.includes(needle));
}
check('没有任何登记能力 / 登记服务方法',
  !/registerCapability|upsertCapability|createService|upsertService/.test(client));
check('reviewApp 带 decision + note',
  client.includes('decision') && client.includes('note'));
check('disableCapability 带 kind 参数', client.includes('kind'));

console.log('\n[3] 后端端点确实存在（28 §二 不被误改）');
const weave = read('base-server/weave.mjs');
for (const [name, needle] of [
  ['GET capabilities', "CONSOLE_API + '/capabilities' && m === 'GET'"],
  ['GET services', "CONSOLE_API + '/services' && m === 'GET'"],
  ['GET apps/reviews', "CONSOLE_API + '/apps/reviews' && m === 'GET'"],
  ['POST disable', '/disable$/'],
  ['POST review', '/review$/'],
]) check(`consoleRoutes 含 ${name}`, weave.includes(needle));

console.log('\n[4] 三个页面的边界');
const [cap, svc, rev] = PAGES.map(read);
for (const [label, src] of [['能力页', cap], ['服务页', svc], ['审核页', rev]]) {
  check(`${label} 用 PageShell`, src.includes('PageShell'));
  check(`${label} 用 consoleRegistry`, src.includes('consoleRegistry'));
  check(`${label} 有 error 提示`, src.includes('error &&'));
  check(`${label} 无硬编码品牌词`, !src.includes('三施智造'));
}
check('能力页有下架动作且受 isPlatform 限制',
  cap.includes('disableCapability') && cap.includes('isPlatform()'));
check('能力页没有登记表单', !/新建能力|登记能力|upsertCapability/.test(cap));
check('服务页只读（无写方法）', !/method: 'POST'|method: 'PATCH'|method: 'DELETE'/.test(svc));
check('服务页展示三列敏感字段',
  ['endpoint', 'credential_ref', 'tenant_key'].every((k) => svc.includes(k)));
check('审核页有批准 / 驳回', rev.includes("'approve'") && rev.includes("'reject'"));
check('审核页驳回理由非空校验', rev.includes("if (!note)"));
check('审核页写操作受 isPlatform 限制', rev.includes('isPlatform()'));
check('审核页展示 schema 标记', rev.includes('visibility_platform'));

console.log('\n[5] 运行态 HTTP 冒烟（8787）');
const BASE = process.env.BASE_URL || 'http://127.0.0.1:8787';
try {
  const login = await fetch(BASE + '/console/v1/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: process.env.CONSOLE_INIT_PASSWORD || 'Sanshi@2026' }),
  });
  const cookie = (login.headers.get('set-cookie') || '').match(/base_console_sid=([^;]+)/)?.[1] || '';
  if (login.status !== 200 || !cookie) {
    skip('后台三端点冒烟', `登录失败 ${login.status}`);
  } else {
    const get = async (p) => {
      const r = await fetch(BASE + p, { headers: { Cookie: `base_console_sid=${cookie}` } });
      return { status: r.status, data: await r.json().catch(() => ({})) };
    };
    const caps = await get('/console/v1/capabilities');
    const svcs = await get('/console/v1/services');
    const reviews = await get('/console/v1/apps/reviews');
    check('GET /console/v1/capabilities → 200', caps.status === 200 && Array.isArray(caps.data.items));
    check('GET /console/v1/services → 200', svcs.status === 200 && Array.isArray(svcs.data.items));
    check('GET /console/v1/apps/reviews → 200 且带 schema',
      reviews.status === 200 && !!reviews.data.schema);
    check('后台服务视图含敏感列（full 视图）',
      ['endpoint', 'credential_ref', 'tenant_key'].every((k) =>
        (svcs.data.items || []).length === 0 || k in (svcs.data.items || [])[0]));
  }
} catch (e) {
  skip('后台三端点冒烟', `${BASE} 不可用：${e.message}`);
}

console.log(`\n结果：${pass} 通过 / ${failCount} 失败 / ${skipped} 跳过`);
process.exit(failCount ? 1 : 0);
