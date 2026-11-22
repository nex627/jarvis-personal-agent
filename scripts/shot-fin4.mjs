/**
 * 财务板块四页验收截图（docs/139）
 *   node scripts/shot-fin4.mjs
 * 产物：.shots/fin4/*.png
 *
 * 断言：标签齐、按页换右侧动作、无串页按钮、无 JS 报错、KPI 卡数量。
 * 注意：本地 Odoo 测试库发票/收付款为 0 条 —— 页面以真实空态呈现是**预期**，
 * 采购单有 4 张已完成未付款，所以应付余额与净资金占用应有数值。
 */
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const root = process.cwd();
const LIVE = 'http://127.0.0.1:8787';
const OUT = path.join(root, '.shots', 'fin4');
const CHROME =
  process.env.CHROME ||
  'C:/Users/NEX/AppData/Local/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-win64/chrome-headless-shell.exe';

fs.mkdirSync(OUT, { recursive: true });

const TABS = '资金总览 发票台账 收付款流水 应收台账';

const PAGES = [
  {
    path: '/finance',
    name: '01-finance-dashboard',
    actions: ['导出应收账龄', '导出应付未结清', '登记收款'],
    kpis: 8,
    expect: ['应收余额', '逾期应收', '应付余额', '净资金占用', '资金风险视图', '多币种敞口'],
  },
  {
    path: '/finance/invoices',
    name: '02-finance-invoices',
    actions: ['导出发票', '登记收款'],
    notActions: ['导出应收账龄', '导出流水'],
    kpis: 4,
    expect: ['发票总额', '未收金额', '逾期发票'],
  },
  {
    path: '/finance/payments',
    name: '03-finance-payments',
    actions: ['导出流水'],
    notActions: ['导出发票', '导出应收账龄'],
    kpis: 4,
    expect: ['收款合计', '付款合计', '净流入'],
  },
  {
    path: '/finance/receivables',
    name: '04-finance-receivables',
    actions: ['导出'],
    notActions: ['导出发票', '登记收款'],
    kpis: 4,
    expect: ['应收余额', '30 天内到期', '已收款'],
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
    await page.waitForTimeout(3000);

    const navText = await page.locator('nav[aria-label="业务经营板块导航"]').innerText().catch(() => '');
    const body = await page.locator('main').innerText().catch(() => '');
    const missingTabs = TABS.split(' ').filter((k) => k && !navText.includes(k));
    const missingActions = p.actions.filter((k) => !navText.includes(k));
    const extra = (p.notActions || []).filter((k) => navText.includes(k));
    const missingCopy = p.expect.filter((k) => !body.includes(k));
    // 指标卡：StatGrid 下的一级子元素数量
    const kpiCount = await page
      .locator('section[aria-label$="指标"] > div > *')
      .count()
      .catch(() => -1);
    const activeTab = await page
      .locator('nav[aria-label="业务经营板块导航"] a[aria-current="page"]')
      .innerText()
      .catch(() => '');

    await page.screenshot({ path: path.join(OUT, `${p.name}.png`), fullPage: true });
    console.log(
      `${p.path} | 选中: ${activeTab} | 缺标签: ${missingTabs.join(',') || '无'} | 缺按钮: ${
        missingActions.join(',') || '无'
      } | 串页按钮: ${extra.join(',') || '无'} | 缺文案: ${missingCopy.join(',') || '无'} | 指标卡: ${kpiCount}/${
        p.kpis
      } | JS错误: ${errors.length ? errors[0] : '无'}`,
    );
    await page.close();
  }
  await browser.close();
})();
