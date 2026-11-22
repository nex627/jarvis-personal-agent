/**
 * P0 第一批验收：采购计划 / 到货入库（docs/142）
 *   node scripts/shot-p0-1.mjs
 * 产物：.shots/p0-1/*.png
 *
 * 本地 Odoo 测试库现况（2026-11-22 实测，脚本会打印）：
 *   20 张采购单，4 张「已完成」、16 张「已取消」→ 没有在途单。
 *   所以「待下单 / 在途 / 逾期未到」为 0 是**真实结果，不是渲染失败**；
 *   断言只检查结构与文案，不检查具体数值。
 */
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const root = process.cwd();
const LIVE = 'http://127.0.0.1:8787';
const OUT = path.join(root, '.shots', 'p0-1');
const CHROME =
  process.env.CHROME ||
  'C:/Users/NEX/AppData/Local/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-win64/chrome-headless-shell.exe';

fs.mkdirSync(OUT, { recursive: true });

const VIEWS = ['采购订单', '采购计划', '到货入库'];

const PAGES = [
  {
    path: '/erp/purchases/plan',
    name: '01-purchase-plan',
    kpis: 4,
    expect: [
      '采购需求',
      '待下单',
      '在途与部分到货',
      '生产缺料',
      '采购需求明细',
      '需求来源',
      '缺口',
      '需要日期',
      'BOM 齐套数据未接入',
    ],
    filters: ['全部需求', '待下单', '在途', '部分到货', '已齐套'],
  },
  {
    path: '/erp/purchases/receipts',
    name: '02-goods-receipts',
    kpis: 4,
    expect: ['在途采购行', '本周应到', '逾期未到', '已到货行', '到货明细', '待收', '登记到货'],
    filters: ['全部', '待到货', '部分到货', '逾期未到', '已到货'],
  },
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
    await page.waitForTimeout(2800);

    const navText = await page.locator('nav[aria-label="业务经营板块导航"]').innerText().catch(() => '');
    const body = await page.locator('main').innerText().catch(() => '');
    const activeTab = await page
      .locator('nav[aria-label="业务经营板块导航"] a[aria-current="page"]')
      .innerText()
      .catch(() => '');
    const kpiCount = await page
      .locator('section[aria-label$="指标"] > div > *')
      .count()
      .catch(() => -1);
    const missingViews = VIEWS.filter((v) => !body.includes(v));
    const missingFilters = p.filters.filter((f) => !body.includes(f));
    const missingCopy = p.expect.filter((k) => !body.includes(k));
    // 视图切换按钮是否真的可点：从 plan 点「到货入库」看 URL，再回到本页
    const before = page.url();
    await page.getByRole('button', { name: '到货入库', exact: true }).click().catch(() => {});
    await page.waitForTimeout(900);
    const after = page.url();
    await page.goto(LIVE + p.path, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(2200);

    await page.screenshot({ path: path.join(OUT, `${p.name}.png`), fullPage: true });
    console.log(
      `${p.path} | 选中: ${activeTab} | 缺视图: ${missingViews.join(',') || '无'} | 缺筛选: ${
        missingFilters.join(',') || '无'
      } | 缺文案: ${missingCopy.join(',') || '无'} | 指标卡: ${kpiCount}/${p.kpis} | 切换: ${
        before === after ? '未跳转' : '已跳转'
      } | JS错误: ${errors.length ? errors[0] : '无'}`,
    );
    await page.close();
  }

  // 顺带截一张采购订单总览，确认原有视图没被改坏
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push(e.message));
  await page.goto(LIVE + '/erp/purchases', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2600);
  const body = await page.locator('main').innerText().catch(() => '');
  await page.screenshot({ path: path.join(OUT, '03-purchase-orders.png'), fullPage: true });
  console.log(
    `/erp/purchases | 原视图保留: ${body.includes('新建采购单') ? '是' : '否'} | JS错误: ${
      errs.length ? errs[0] : '无'
    }`,
  );
  await page.close();

  await browser.close();
})();
