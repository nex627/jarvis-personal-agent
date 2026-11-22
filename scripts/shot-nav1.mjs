/**
 * 采购与库存导航收敛验收（docs/143）
 *   node scripts/shot-nav1.mjs
 * 产物：.shots/nav1/*.png
 *
 * 断言重点：
 *   1) 任何 /erp* 页面都**没有垂直导航**（无 nav[aria-label="ERP业务分类"]、无 .nb-module-rail）
 *   2) 页内视图条在：产品与价格（2）、采购管理（3）、库存（2）
 *   3) 子视图直链落到正确视图（/erp/products/prices、/erp/stock/pickings）
 *   4) 总览页「应收余额 / 应付余额」两张卡可点，且能进到发票 / 收付款
 */
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const root = process.cwd();
const LIVE = 'http://127.0.0.1:8787';
const OUT = path.join(root, '.shots', 'nav1');
const CHROME =
  process.env.CHROME ||
  'C:/Users/NEX/AppData/Local/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-win64/chrome-headless-shell.exe';

fs.mkdirSync(OUT, { recursive: true });

const PAGES = [
  { path: '/erp', name: '01-overview', expect: ['本月销售额', '应收余额', '应付余额', '库存'] },
  { path: '/erp/suppliers', name: '02-suppliers', expect: ['供应商'] },
  { path: '/erp/products', name: '03-products', views: ['产品', '供应商价格'], active: '产品' },
  {
    path: '/erp/products/prices',
    name: '04-prices',
    views: ['产品', '供应商价格'],
    active: '供应商价格',
  },
  {
    path: '/erp/purchases',
    name: '05-purchases',
    views: ['采购订单', '采购计划', '到货入库'],
    active: '采购订单',
  },
  { path: '/erp/stock', name: '06-stock', views: ['库存台账', '入库单'], active: '库存台账' },
  { path: '/erp/stock/pickings', name: '07-pickings', views: ['库存台账', '入库单'], active: '入库单' },
  { path: '/erp/manufacturing', name: '08-manufacturing', expect: ['排产'] },
];

(async () => {
  const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const login = await ctx.request.post(LIVE + '/api/auth/login', {
    data: { username: 'niuguangzu', password: 'Sanshi@2026' },
  });
  const sid = /happyclaw_session=([^;]+)/.exec(login.headers()['set-cookie'] || '')?.[1];
  if (!sid) {
    console.log('LOGIN FAILED', login.status());
    process.exit(1);
  }
  await ctx.addCookies([{ name: 'happyclaw_session', value: sid, domain: '127.0.0.1', path: '/' }]);

  for (const p of PAGES) {
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(LIVE + p.path, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(2600);

    const body = await page.locator('main').innerText().catch(() => '');
    const activeTop = await page
      .locator('nav[aria-label="业务经营板块导航"] a[aria-current="page"]')
      .innerText()
      .catch(() => '');

    // 垂直导航检查：侧栏（经典版）与 rail（neo 版）都必须为 0
    const sideNav = await page.locator('nav[aria-label="ERP业务分类"]').count();
    const rail = await page.locator('.nb-module-rail').count();

    // 页内视图条：只取视图条容器里的选中项（顶栏标签也在 main 内，不能全局捞）
    const viewActive = await page
      .locator('main div.inline-flex.overflow-hidden.rounded-lg.border button[aria-current="page"]')
      .first()
      .innerText()
      .catch(() => '');
    const missingViews = (p.views || []).filter((v) => !body.includes(v));
    const missingCopy = (p.expect || []).filter((k) => !body.includes(k));
    const activeOk = p.active ? viewActive.trim() === p.active : true;

    await page.screenshot({ path: path.join(OUT, `${p.name}.png`), fullPage: true });
    console.log(
      `${p.path} | 顶栏: ${activeTop} | 侧栏: ${sideNav} | rail: ${rail} | 视图条选中: ${
        viewActive.trim() || '无'
      }${activeOk ? '' : `（应=${p.active}）`} | 缺视图: ${missingViews.join(',') || '无'} | 缺文案: ${
        missingCopy.join(',') || '无'
      } | JS错误: ${errors.length ? errors[0] : '无'}`,
    );
    await page.close();
  }

  // 总览 → 点「应收余额」应进发票页
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push(e.message));
  await page.goto(LIVE + '/erp', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2600);
  await page
    .locator('main [data-erp-metrics] button')
    .filter({ hasText: '应收余额' })
    .first()
    .click()
    .catch(() => {});
  await page.waitForTimeout(1800);
  const invUrl = page.url();
  const invBody = await page.locator('main').innerText().catch(() => '');
  await page.screenshot({ path: path.join(OUT, '09-invoices.png'), fullPage: true });
  console.log(
    `/erp → 应收余额 | URL: ${invUrl.replace(LIVE, '')} | 发票页渲染: ${
      /发票/.test(invBody) ? '是' : '否'
    } | JS错误: ${errs.length ? errs[0] : '无'}`,
  );
  await page.close();

  await browser.close();
})();
