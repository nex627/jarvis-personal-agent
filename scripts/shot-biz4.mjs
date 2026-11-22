/**
 * 订单与交付 / 采购与库存 六页验收截图（docs/137 第四轮）
 *   node scripts/shot-biz4.mjs
 * 产物：.shots/biz4/*.png
 */
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const root = process.cwd();
const LIVE = 'http://127.0.0.1:8787';
const OUT = path.join(root, '.shots', 'biz4');
const CHROME =
  process.env.CHROME ||
  'C:/Users/NEX/AppData/Local/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-win64/chrome-headless-shell.exe';

fs.mkdirSync(OUT, { recursive: true });

const PAGES = [
  { path: '/orders', name: '01-orders-workbench', tabs: '工作台 询盘 报价 销售订单 单证 项目交付', actions: ['新建询盘', '新建订单'], expect: [] },
  { path: '/orders/inquiries', name: '02-order-inquiries', actions: ['新建询盘'], expect: [], notActions: ['新建订单'] },
  { path: '/orders/quotes', name: '03-order-quotes', actions: ['新建报价'], expect: [], notActions: ['新建订单'] },
  { path: '/orders/sales', name: '04-order-sales', actions: ['新建订单'], expect: [], notActions: ['新建报价'] },
  { path: '/erp', name: '05-erp-dashboard', tabs: '总览 供应商 产品与价格 采购管理 库存 生产工单', actions: ['新建采购单', '看库存'], expect: [] },
  { path: '/erp/suppliers', name: '06-erp-suppliers', actions: ['新建供应商'], expect: [], notActions: ['新建采购单'] },
  { path: '/erp/products', name: '07-erp-products', actions: ['新增产品'], expect: [], notActions: ['新建供应商'] },
  { path: '/erp/purchases', name: '08-erp-purchases', actions: ['新建采购单'], expect: [] },
  { path: '/erp/stock', name: '09-erp-stock', actions: ['发起盘点'], expect: [] },
  { path: '/erp/manufacturing', name: '10-erp-manufacturing', actions: ['新建工单'], expect: [] },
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
    await page.waitForTimeout(3500);
    const navText = await page.locator('nav[aria-label="业务经营板块导航"]').innerText().catch(() => '');
    const missingTabs = (p.tabs || '')
      .split(' ')
      .filter((k) => k && !navText.includes(k));
    const missingActions = p.actions.filter((k) => !navText.includes(k));
    const extra = (p.notActions || []).filter((k) => navText.includes(k));
    await page.screenshot({ path: path.join(OUT, `${p.name}.png`) });
    console.log(
      `${p.path} | 缺标签: ${missingTabs.join(',') || '无'} | 缺按钮: ${missingActions.join(',') || '无'} | 串页按钮: ${extra.join(',') || '无'} | JS错误: ${errors.length ? errors[0] : '无'}`,
    );
    await page.close();
  }
  await browser.close();
})();
