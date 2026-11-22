/**
 * 供应商 360 验收（docs/142 P1 第二项）
 *   node scripts/shot-s360.mjs
 * 产物：.shots/s360/*.png
 */
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const root = process.cwd();
const LIVE = 'http://127.0.0.1:8787';
const OUT = path.join(root, '.shots', 's360');
const CHROME =
  process.env.CHROME ||
  'C:/Users/NEX/AppData/Local/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-win64/chrome-headless-shell.exe';

fs.mkdirSync(OUT, { recursive: true });

const TABS = ['概览', '产品与价格', '采购与到货', '质量表现', '付款'];
const KPIS = ['累计采购单', '采购金额', '待付余额', '价目条目'];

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

  // 1) 从列表点名称进 360
  const list = await ctx.newPage();
  await list.goto(LIVE + '/erp/suppliers', { waitUntil: 'domcontentloaded' });
  await list.waitForTimeout(2600);
  const firstLink = list.locator('main table tbody tr td a').first();
  const name = await firstLink.innerText().catch(() => '');
  await firstLink.click().catch(() => {});
  await list.waitForTimeout(2200);
  const landed = list.url().replace(LIVE, '');
  const body = await list.locator('main').innerText().catch(() => '');
  const errors = [];
  list.on('pageerror', (e) => errors.push(e.message));

  const missingTabs = TABS.filter((t) => !body.includes(t));
  const missingKpis = KPIS.filter((t) => !body.includes(t));
  await list.screenshot({ path: path.join(OUT, '01-overview.png'), fullPage: true });
  console.log(
    `列表点名称: ${name} → ${landed} | 缺页签: ${missingTabs.join(',') || '无'} | 缺指标: ${
      missingKpis.join(',') || '无'
    } | JS错误: ${errors.length ? errors[0] : '无'}`,
  );

  // 2) 逐个页签截图
  const pages = [
    ['产品与价格', '02-prices'],
    ['采购与到货', '03-purchases'],
    ['质量表现', '04-quality'],
    ['付款', '05-payments'],
  ];
  for (const [label, shot] of pages) {
    const page = await ctx.newPage();
    const errs = [];
    page.on('pageerror', (e) => errs.push(e.message));
    await page.goto(LIVE + landed, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(2400);
    await page.getByRole('button', { name: label, exact: true }).click().catch(() => {});
    await page.waitForTimeout(700);
    const text = await page.locator('main').innerText().catch(() => '');
    await page.screenshot({ path: path.join(OUT, `${shot}.png`), fullPage: true });
    console.log(
      `${label} | 渲染: ${text.length > 200 ? '是' : '否'} | 含未接入说明: ${
        /未接入|还没有|暂无/.test(text) ? '是' : '否'
      } | JS错误: ${errs.length ? errs[0] : '无'}`,
    );
    await page.close();
  }

  await browser.close();
})();
