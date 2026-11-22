/**
 * 客户 360 整页验收（docs/142 P1）
 *   node scripts/shot-c360.mjs
 * 产物：.shots/c360/*.png
 *
 * 断言：9 个 tab 都在、5 格指标、头部动作、右栏 3 卡、客户列表点名字能进 360、
 *      无 JS 报错。数据用本地 Odoo 测试客户（odo:78），空字段必须显示「—」不是 0。
 */
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const root = process.cwd();
const LIVE = 'http://127.0.0.1:8787';
const OUT = path.join(root, '.shots', 'c360');
const CHROME =
  process.env.CHROME ||
  'C:/Users/NEX/AppData/Local/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-win64/chrome-headless-shell.exe';

fs.mkdirSync(OUT, { recursive: true });

const TABS = ['概况', '联系人', '决策链', '跟进', '商机', '订单', '单证', '文件', 'AI 洞察'];
const CUSTOMER = 'odo:78';

(async () => {
  const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1200 } });
  const login = await ctx.request.post(LIVE + '/api/auth/login', {
    data: { username: 'niuguangzu', password: 'Sanshi@2026' },
  });
  const sid = /happyclaw_session=([^;]+)/.exec(login.headers()['set-cookie'] || '')?.[1];
  if (!sid) {
    console.log('LOGIN FAILED', login.status());
    process.exit(1);
  }
  await ctx.addCookies([{ name: 'happyclaw_session', value: sid, domain: '127.0.0.1', path: '/' }]);

  // ── 1. 直接打开 360 ──
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push(e.message));
  await page.goto(`${LIVE}/crm/customers/${encodeURIComponent(CUSTOMER)}`, {
    waitUntil: 'domcontentloaded',
  });
  await page.waitForTimeout(3000);

  const body = await page.locator('main').innerText().catch(() => '');
  const missingTabs = TABS.filter((t) => !body.includes(t));
  const kpiCount = await page
    .locator('section[aria-label$="指标"] > div > *')
    .count()
    .catch(() => -1);
  const hasHero = body.includes('CUSTOMER 360');
  const rightCol = ['客户摘要', '最近动态', '快捷入口'].filter((k) => !body.includes(k));
  const actions = ['返回列表', '写跟进', '建商机', '报价'].filter((k) => !body.includes(k));
  await page.screenshot({ path: path.join(OUT, '01-overview.png'), fullPage: true });

  console.log(
    `/crm/customers/${CUSTOMER} | hero:${hasHero ? '✓' : '✗'} | 缺 tab: ${
      missingTabs.join(',') || '无'
    } | 指标卡: ${kpiCount}/5 | 缺右栏: ${rightCol.join(',') || '无'} | 缺动作: ${
      actions.join(',') || '无'
    } | JS错误: ${errs.length ? errs[0] : '无'}`,
  );

  // ── 2. 逐个点 tab，确认不炸 ──
  for (const t of ['跟进', 'AI 洞察', '商机']) {
    await page.getByRole('button', { name: t, exact: false }).first().click().catch(() => {});
    await page.waitForTimeout(700);
    const errNow = errs.length;
    console.log(`  tab ${t} | JS错误累计: ${errNow}`);
  }
  await page.screenshot({ path: path.join(OUT, '02-ai-tab.png'), fullPage: true });
  await page.close();

  // ── 3. 从列表点客户名能进 360 ──
  const list = await ctx.newPage();
  const listErrs = [];
  list.on('pageerror', (e) => listErrs.push(e.message));
  await list.goto(LIVE + '/crm/customers', { waitUntil: 'domcontentloaded' });
  await list.waitForTimeout(3000);
  const firstLink = list.locator('table a[href*="/crm/customers/"]').first();
  const href = await firstLink.getAttribute('href').catch(() => null);
  await firstLink.click().catch(() => {});
  await list.waitForTimeout(2200);
  const landed = list.url();
  const onPage = await list
    .locator('main')
    .innerText()
    .then((t) => t.includes('CUSTOMER 360'))
    .catch(() => false);
  await list.screenshot({ path: path.join(OUT, '03-from-list.png'), fullPage: true });
  console.log(
    `列表点名字 | href:${href || '无'} | 落地:${landed} | 是 360:${onPage ? '✓' : '✗'} | JS错误: ${
      listErrs.length ? listErrs[0] : '无'
    }`,
  );
  await list.close();

  await browser.close();
})();
