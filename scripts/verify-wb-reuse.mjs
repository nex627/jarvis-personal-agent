/**
 * 实测 docs/87：智能应用内点「AI工作台」不跳页、原位复用模块。
 *
 * 副本演练：复制底座库 → 临时端口实例（serve 最新 web/dist）→ bootstrapPerm 授权 →
 * Playwright 打开 /app/f/crm，点 AI工作台，断言 URL 不变、模块原位渲染、无跳走 →
 * finally 恢复配置、删副本、关子进程、关浏览器。不碰 8787 真库。
 *
 *   node scripts/verify-wb-reuse.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';
import { bootstrapPerm } from './lib/perm-bootstrap.mjs';
import { killAndWait } from './lib/tmpclean.mjs';

const root = process.cwd();
const cfgPath = path.join(root, 'config/instance.dev.json');
const origText = fs.readFileSync(cfgPath, 'utf8');
const cfg = JSON.parse(origText);
const testDbRel = 'data/mock/_test-wb-reuse.db';
const testDb = path.join(root, testDbRel);
const PORT = Number(process.env.VERIFY_PORT || (9100 + Math.floor(Math.random() * 90)));
const BASE = `http://127.0.0.1:${PORT}`;
const CHROME = process.env.CHROME
  || 'C:/Users/NEX/AppData/Local/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-win64/chrome-headless-shell.exe';

let pass = 0, failCount = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('  ok  ' + name); }
  else { failCount++; console.log('  FAIL ' + name + (extra ? ' — ' + extra : '')); }
};

fs.copyFileSync(path.join(root, cfg.db.path), testDb);
cfg.db.path = testDbRel;
fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + '\n');

const child = spawn(process.execPath, ['base-server/server.mjs'], {
  cwd: root, env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let log = '';
child.stdout.on('data', (d) => { log += d; });
child.stderr.on('data', (d) => { log += d; });
let browser = null;

async function waitUp() {
  for (let i = 0; i < 40; i++) {
    try { const r = await fetch(BASE + '/dev/whoami'); if (r.ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('临时实例起不来：' + log.slice(-500));
}

try {
  await waitUp();
  const lr = await fetch(BASE + '/dev/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', org_id: 'sszz' }),
  });
  const sid = (lr.headers.get('set-cookie') || '').split(';')[0].split('=')[1];
  const cookie = `base_sid=${sid}`;
  const boot = await bootstrapPerm(BASE, cookie);
  check('副本授权 owner+override 成功', boot.every((b) => b.ok), JSON.stringify(boot));

  browser = await chromium.launch({ headless: true, executablePath: CHROME });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await ctx.addCookies([{ name: 'base_sid', value: sid, domain: '127.0.0.1', path: '/' }]);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));

  const fakeUser = {
    user_id: 'u_admin', username: 'admin', org_id: 'sszz',
    role: 'admin', setupStatus: { needsSetup: false }, initialized: true,
  };
  await page.route('**/api/auth/**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ success: true, user: fakeUser, setupStatus: { needsSetup: false } }) }));
  await page.route('**/api/appearance**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({}) }));
  await page.route('**/admin/v1/session*', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) }));

  // 造一条 Home 会话，强制 ChatView 真正挂载渲染 —— 这正是上一版漏掉的崩溃路径：
  // 没有会话时走空态，带 Router 嵌套的分支根本不执行，浏览器测试全绿却在线上崩。
  const fakeJid = 'web:crm-home';
  await page.route('**/api/groups', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
      groups: {
        [fakeJid]: {
          name: '对话', folder: 'home', added_at: new Date().toISOString(),
          interaction_mode: 'normal', kind: 'home', is_home: true, is_my_home: true,
          editable: false, deletable: false,
        },
      },
      admin_host_only_mode: false,
    }) }));
  await page.route('**/api/groups/*/messages*', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ messages: [], hasMore: false }) }));
  await page.route('**/api/groups/*/agents*', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ agents: [] }) }));

  await page.goto(BASE + '/app/f/crm', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1800);
  const body = await page.locator('body').innerText();
  check('CRM 页加载出导航', body.includes('AI工作台'), body.slice(0, 200));

  const beforeUrl = page.url();
  await page.getByRole('button', { name: 'AI工作台', exact: true }).click();
  await page.waitForTimeout(1800);
  const afterUrl = page.url();
  console.log('  before=' + beforeUrl);
  console.log('  after =' + afterUrl);

  check('点 AI工作台后仍在 /app/f/crm', afterUrl.includes('/app/f/crm'), afterUrl);
  check('没有跳到 /chat 或 /workbench', !/\/chat|\/workbench/.test(afterUrl), afterUrl);

  const wb = page.locator('[data-ai-workbench]');
  check('工作台模块已原位渲染', await wb.count() > 0, 'count=' + await wb.count());
  if (await wb.count() > 0) {
    check('scope.source=app', await wb.first().getAttribute('data-workbench-source') === 'app');
  }
  // 关键回归：ChatView 必须真的挂载（有会话），且不能出现 Router 嵌套崩溃。
  // 上一版正是这里没覆盖：空态绕开了带嵌套 Router 的分支。
  const wbBody = await page.locator('body').innerText();
  check('ChatView 已挂载（有会话时不走空态）', !/选一个对话开始/.test(wbBody), wbBody.slice(-400));
  check('无 Router 嵌套崩溃', !errors.some((e) => /render a <Router>|inside another/.test(e)) && !/Unexpected Application Error/.test(await page.locator('body').innerText()), errors.join(' | '));
  // 嵌入式点「新建对话」应有反应（模块内部进入新建态，不是空回调）
  const newBtn = page.getByRole('button', { name: /新建对话/ }).first();
  if (await newBtn.count() > 0) {
    await newBtn.click();
    await page.waitForTimeout(600);
    check('应用内新建对话有反应', !/选一个对话开始/.test(await page.locator('body').innerText()));
  }
  check('页面无运行时异常', errors.length === 0, errors.join(' | '));

  // docs/88：智能层三页——智能体专属列表 / 协作记录原位渲染 / 自动化已隐藏
  const navText = await page.locator('body').innerText();
  check('自动化已从 CRM 导航隐藏', await page.getByRole('button', { name: '自动化', exact: true }).count() === 0, '');
  check('CRM 导航有智能体与协作记录', navText.includes('智能体') && navText.includes('协作记录'));

  // 2026-11-19 UI 微调：通知入口移除 / 智能体与协作记录换图标
  check('通知入口已移除（不再误跳 /handoff）', await page.locator('a[aria-label^="通知"], a[href="/handoff"]').count() === 0);
  const staffBtn = page.getByRole('button', { name: '智能体', exact: true });
  const collabBtn = page.getByRole('button', { name: '协作记录', exact: true });
  check('智能体图标为 lucide-users', await staffBtn.locator('svg.lucide-users').count() > 0, 'staff svg=' + await staffBtn.locator('svg').first().getAttribute('class'));
  check('协作记录图标为 lucide-messages-square', await collabBtn.locator('svg.lucide-messages-square').count() > 0, 'collab svg=' + await collabBtn.locator('svg').first().getAttribute('class'));

  // 导航分组合并：智能层在顶、业务层在下；旧组名与独立「跟进阶段」标题消失，阶段项仍在
  const asideText = await page.locator('aside:visible').first().innerText();
  const iSmart = asideText.indexOf('智能层');
  const iBiz = asideText.indexOf('业务层');
  check('侧栏有智能层与业务层两组', iSmart >= 0 && iBiz >= 0, `smart=${iSmart} biz=${iBiz}`);
  check('智能层在业务层上方', iSmart >= 0 && iBiz >= 0 && iSmart < iBiz, `smart=${iSmart} biz=${iBiz}`);
  check('旧分组名已消失', !/业务数据|智能能力/.test(asideText), asideText.slice(0, 300));
  check('不再单列「跟进阶段」标题', !/^\s*跟进阶段\s*$/m.test(asideText), asideText.slice(0, 400));
  check('阶段项仍在（新建/已评估等带条数）', /新建/.test(asideText) && /已评估/.test(asideText), asideText.slice(0, 400));

  // 智能体：点进去应只显示 product_id=prod_sszz_crm 的「CRM 助理」，不显示其它产品的 agent
  await page.getByRole('button', { name: '智能体', exact: true }).click();
  await page.waitForTimeout(1500);
  check('点智能体后仍在 /app/f/crm', page.url().includes('/app/f/crm'), page.url());
  const sm = page.locator('[data-staff-module]');
  check('StaffModule 已原位渲染', await sm.count() > 0, 'count=' + await sm.count());
  if (await sm.count() > 0) {
    check('StaffModule scope.productId=prod_sszz_crm', await sm.first().getAttribute('data-staff-product') === 'prod_sszz_crm');
    const smBody = await sm.first().innerText();
    check('专属列表含 CRM 助理', /CRM 助理/.test(smBody), smBody.slice(0, 300));
    check('专属列表不含其它产品 agent', !/Odoo 业务助理|营销助理|视频助理|办公助理/.test(smBody), smBody.slice(0, 400));
  }

  // 协作记录：点进去原位渲染，不跳平台 /collab
  await page.getByRole('button', { name: '协作记录', exact: true }).click();
  await page.waitForTimeout(1500);
  check('点协作记录后仍在 /app/f/crm', page.url().includes('/app/f/crm'), page.url());
  check('没有跳到平台 /collab', !/\/collab/.test(page.url()), page.url());
  const cm = page.locator('[data-collab-module]');
  check('CollabModule 已原位渲染', await cm.count() > 0, 'count=' + await cm.count());
  if (await cm.count() > 0) {
    check('CollabModule scope.source=app', await cm.first().getAttribute('data-collab-source') === 'app');
  }

  await page.screenshot({ path: path.join(root, '.shots/w3.8-collab-in-app.png'), fullPage: true });

  // 回到智能体页单独截一张，留作视觉确认
  await page.getByRole('button', { name: '智能体', exact: true }).click();
  await page.waitForTimeout(800);
  await page.screenshot({ path: path.join(root, '.shots/w3.8-staff-in-app.png'), fullPage: true });

  // 销售漏斗：页面顶部 h1 显示一次标题，视图内不再重复「销售漏斗 / 按阶段分布」
  await page.getByRole('button', { name: '销售漏斗', exact: true }).click();
  await page.waitForTimeout(1200);
  check('仍在 /app/f/crm（漏斗视图）', page.url().includes('/app/f/crm'), page.url());
  const funnelH1 = page.locator('main h1');
  check('漏斗 h1 标题为「销售漏斗」', (await funnelH1.first().innerText()).trim() === '销售漏斗', await funnelH1.first().innerText());
  check('漏斗页无重复 h2「销售漏斗」', await page.locator('main h2').filter({ hasText: '销售漏斗' }).count() === 0);
  const funnelBody = await page.locator('main').innerText();
  check('漏斗页无重复副标题「按阶段分布 · 共 N 条」', !/按阶段分布 · 共\s*\d+\s*条/.test(funnelBody));
  await page.screenshot({ path: path.join(root, '.shots/w3.9-funnel-dedup.png'), fullPage: true });

  // docs/90：第二智能应用（订单管理）——跟 CRM 同构的新范式，三件套原位复用
  await page.goto(BASE + '/app/f/sale', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1800);
  const saleBody = await page.locator('body').innerText();
  check('订单应用加载出智能层/业务层导航', saleBody.includes('智能层') && saleBody.includes('业务层'), saleBody.slice(0, 200));
  const saleAside = await page.locator('aside:visible').first().innerText();
  check('订单应用智能层在业务层上方', saleAside.indexOf('智能层') >= 0 && saleAside.indexOf('智能层') < saleAside.indexOf('业务层'), saleAside.slice(0, 300));
  check('订单应用有订单列表/状态分布', saleAside.includes('订单列表') && saleAside.includes('状态分布'), saleAside.slice(0, 300));
  check('订单应用阶段项带条数（草稿/已发送）', /草稿/.test(saleAside) && /已发送/.test(saleAside), saleAside.slice(0, 400));

  // AI工作台：原位渲染，不跳页
  await page.getByRole('button', { name: 'AI工作台', exact: true }).click();
  await page.waitForTimeout(1500);
  check('订单应用点 AI工作台仍在 /app/f/sale', page.url().includes('/app/f/sale'), page.url());
  check('订单 AI工作台没有跳 /chat 或 /workbench', !/\/chat|\/workbench/.test(page.url()), page.url());
  check('订单 AiWorkbench 原位渲染且 scope.source=app',
    await page.locator('[data-ai-workbench]').count() > 0
    && await page.locator('[data-ai-workbench]').first().getAttribute('data-workbench-source') === 'app');

  // 智能体：按 prod_sszz_odoo 过滤，显示 Odoo 业务助理，不含 CRM 助理
  await page.getByRole('button', { name: '智能体', exact: true }).click();
  await page.waitForTimeout(1500);
  check('订单点智能体仍在 /app/f/sale', page.url().includes('/app/f/sale'), page.url());
  const saleSm = page.locator('[data-staff-module]');
  check('订单 StaffModule 原位渲染', await saleSm.count() > 0, 'count=' + await saleSm.count());
  if (await saleSm.count() > 0) {
    check('订单 StaffModule scope.productId=prod_sszz_odoo', await saleSm.first().getAttribute('data-staff-product') === 'prod_sszz_odoo');
    const saleSmBody = await saleSm.first().innerText();
    check('订单专属列表含 Odoo 业务助理', /Odoo 业务助理/.test(saleSmBody), saleSmBody.slice(0, 300));
    check('订单专属列表不含 CRM 助理等其它产品 agent', !/CRM 助理|营销助理|视频助理/.test(saleSmBody), saleSmBody.slice(0, 400));
  }

  // 协作记录：原位渲染，不跳平台
  await page.getByRole('button', { name: '协作记录', exact: true }).click();
  await page.waitForTimeout(1500);
  check('订单点协作记录仍在 /app/f/sale', page.url().includes('/app/f/sale'), page.url());
  check('订单协作记录没跳平台 /collab', !/\/collab/.test(page.url()), page.url());
  check('订单 CollabModule 原位渲染', await page.locator('[data-collab-module]').count() > 0);

  // 阶段筛选：点草稿能筛出数据（验证 reverse 字符串映射生效）
  await page.getByRole('button', { name: '订单列表', exact: true }).click();
  await page.waitForTimeout(1000);
  const draftBtn = page.getByRole('button', { name: /草稿/ }).first();
  if (await draftBtn.count() > 0) {
    await draftBtn.click();
    await page.waitForTimeout(1200);
    check('订单点草稿阶段仍在应用内且无运行时异常', page.url().includes('/app/f/sale') && errors.length === 0, errors.join(' | '));
  }
  check('订单应用无运行时异常', errors.length === 0, errors.join(' | '));
  await page.screenshot({ path: path.join(root, '.shots/w4.0-sale-smart-layer.png'), fullPage: true });

  console.log(`\n结果：${pass} PASS / ${failCount} FAIL`);
  if (failCount) process.exitCode = 1;
} catch (e) {
  console.error('实测异常：', e.message);
  process.exitCode = 1;
} finally {
  if (browser) await browser.close();
  await killAndWait(child);
  fs.writeFileSync(cfgPath, origText);
  try { fs.unlinkSync(testDb); } catch {}
}
