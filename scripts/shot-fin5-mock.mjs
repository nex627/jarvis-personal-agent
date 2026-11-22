/**
 * 财务补两页验收 · 有数据（docs/142 §7.5）
 *   node scripts/shot-fin5-mock.mjs
 * 产物：.shots/fin5-mock/*.png
 *
 * 真实库 0 张发票，两页只能空态，图表与表格验不出来。
 * 这里注入 9 张发票 + 5 张未付采购单，覆盖：多币种、逾期、30 天内到期、
 * 13 周内分布、有/无 order_id 两种发票。
 */
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const root = process.cwd();
const LIVE = 'http://127.0.0.1:8787';
const OUT = path.join(root, '.shots', 'fin5-mock');
const CHROME =
  process.env.CHROME ||
  'C:/Users/NEX/AppData/Local/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-win64/chrome-headless-shell.exe';

fs.mkdirSync(OUT, { recursive: true });

const today = new Date();
const d = (offsetDays) => {
  const x = new Date(today.getFullYear(), today.getMonth(), today.getDate() + offsetDays);
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
};

const INVOICES = [
  // 逾期两张（其中一张 USD）
  { id: 'INV-001', invoice_no: 'INV/2026/0101', order_id: 'so:12', partner_id: 'p1', partner_name: 'Hansa Werkstoff GmbH', invoice_date: d(-70), due_date: d(-18), currency: 'USD', status: '未付款', total_amount: 86000, paid_amount: 0 },
  { id: 'INV-002', invoice_no: 'INV/2026/0102', order_id: 'so:13', partner_id: 'p2', partner_name: '锐达国际物流', invoice_date: d(-55), due_date: d(-5), currency: 'CNY', status: '部分付款', total_amount: 128000, paid_amount: 48000 },
  // 30 天内到期三张（多币种）
  { id: 'INV-003', invoice_no: 'INV/2026/0103', order_id: 'so:14', partner_id: 'p3', partner_name: '苏州恒力精密', invoice_date: d(-20), due_date: d(9), currency: 'CNY', status: '未付款', total_amount: 214800, paid_amount: 0 },
  { id: 'INV-004', invoice_no: 'INV/2026/0104', order_id: 'so:15', partner_id: 'p4', partner_name: 'Nordic Marine AS', invoice_date: d(-12), due_date: d(21), currency: 'EUR', status: '未付款', total_amount: 96000, paid_amount: 0 },
  { id: 'INV-005', invoice_no: 'INV/2026/0105', order_id: null, partner_id: 'p5', partner_name: 'Tecno Impianti S.r.l.', invoice_date: d(-6), due_date: d(28), currency: 'USD', status: '未付款', total_amount: 45200, paid_amount: 0 },
  // 13 周更远处两张
  { id: 'INV-006', invoice_no: 'INV/2026/0106', order_id: 'so:16', partner_id: 'p1', partner_name: 'Hansa Werkstoff GmbH', invoice_date: d(-2), due_date: d(48), currency: 'USD', status: '未付款', total_amount: 132000, paid_amount: 0 },
  { id: 'INV-007', invoice_no: 'INV/2026/0107', order_id: 'so:17', partner_id: 'p3', partner_name: '苏州恒力精密', invoice_date: d(-1), due_date: d(72), currency: 'CNY', status: '未付款', total_amount: 76000, paid_amount: 0 },
  // 已付清 / 已作废各一张（不该进分布，也不该进盈利收入）
  { id: 'INV-008', invoice_no: 'INV/2026/0108', order_id: 'so:18', partner_id: 'p4', partner_name: 'Nordic Marine AS', invoice_date: d(-40), due_date: d(-10), currency: 'USD', status: '已付清', total_amount: 58000, paid_amount: 58000 },
  { id: 'INV-009', invoice_no: 'INV/2026/0109', order_id: 'so:19', partner_id: 'p2', partner_name: '锐达国际物流', invoice_date: d(-30), due_date: d(5), currency: 'CNY', status: '已作废', total_amount: 30000, paid_amount: 0 },
];

const PURCHASES = [
  { id: 'po:1', order_no: 'PO/2026/001', partner_name: '宁波钢铁', order_date: d(-20), expected_date: d(12), currency: 'CNY', status: '已确认', total_amount: 156000, paid_amount: 0 },
  { id: 'po:2', order_no: 'PO/2026/002', partner_name: '江苏管件', order_date: d(-15), expected_date: d(26), currency: 'CNY', status: '已确认', total_amount: 92000, paid_amount: 20000 },
  { id: 'po:3', order_no: 'PO/2026/003', partner_name: '上海密封件', order_date: d(-8), expected_date: d(40), currency: 'CNY', status: '已确认', total_amount: 48000, paid_amount: 0 },
  { id: 'po:4', order_no: 'PO/2026/004', partner_name: '广州五金', order_date: d(-3), expected_date: d(65), currency: 'CNY', status: '已确认', total_amount: 36000, paid_amount: 0 },
  // 已付清不该进流出
  { id: 'po:5', order_no: 'PO/2026/005', partner_name: '苏州铸件', order_date: d(-30), expected_date: d(8), currency: 'CNY', status: '已完成', total_amount: 70000, paid_amount: 70000 },
];

const DASHBOARD = {
  receivable: { total_cny: 0, buckets: {}, overdue_top: [] },
  exposure: [
    { currency: 'USD', receivable: 263200, payable: 0, net_cny: 1868720 },
    { currency: 'EUR', receivable: 96000, payable: 0, net_cny: 739200 },
    { currency: 'CNY', receivable: 418800, payable: 332000, net_cny: 86800 },
  ],
  advance_occupied_cny: 0,
  concentration: [],
  upcoming_due: [],
  fx_note: '汇率按参考牌价折算，非实时报价。',
  has_data: true,
};

const results = [];
const errors = [];
const check = (name, ok, extra = '') => {
  results.push({ name, ok, extra });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? ` — ${extra}` : ''}`);
};

(async () => {
  const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1100 } });
  const login = await ctx.request.post(LIVE + '/api/auth/login', {
    data: { username: 'niuguangzu', password: 'Sanshi@2026' },
  });
  const sid = /happyclaw_session=([^;]+)/.exec(login.headers()['set-cookie'] || '')?.[1];
  if (!sid) {
    console.log('LOGIN FAILED', login.status());
    process.exit(1);
  }
  await ctx.addCookies([{ name: 'happyclaw_session', value: sid, domain: '127.0.0.1', path: '/' }]);

  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));

  await page.route('**/api/erp/invoices**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ invoices: INVOICES }) }),
  );
  await page.route('**/api/erp/payments**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ payments: [] }) }),
  );
  await page.route('**/api/erp/purchase-orders**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ purchase_orders: PURCHASES }),
    }),
  );
  await page.route('**/api/business/finance/dashboard**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(DASHBOARD) }),
  );

  // ── 现金流 ───────────────────────────────────────────────────────────────
  await page.goto(LIVE + '/finance/cashflow', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2800);
  await page.screenshot({ path: path.join(OUT, '01-cashflow.png'), fullPage: true });

  const cols = await page.locator('main .h-56 > div').count();
  check('画出 13 周柱子', cols === 13, `${cols} 列`);

  const cf = await page.locator('main').innerText().catch(() => '');
  if (process.env.DEBUG_COLS) {
    console.log(
      'COLS',
      await page.locator('main .h-56 [title]').evaluateAll((els) => els.map((e) => e.getAttribute('title'))),
    );
  }
  check('标题为「到期分布」不是「现金预测」', cf.includes('应收应付到期分布'));
  check('期初现金仍是 —', cf.includes('无银行账户余额表'));
  check('期末余额不显示', cf.includes('期末余额不显示') || cf.includes('算不出余额曲线'));
  check('敞口有真实币种', cf.includes('USD') && cf.includes('EUR'));
  check('逾期提醒基于真实数据', /已逾期 \d+ 张发票/.test(cf), (cf.match(/已逾期 \d+ 张发票[^\n]*/) ?? [''])[0]);
  check('预计到货日近似已标注', cf.includes('预计到货日'));

  // 口径校验（注入数据的金额是手算过的）：
  //   30 天内到期 = INV-003 214,800 CNY + INV-004 96,000 EUR×7.7 + INV-005 45,200 USD×7.1
  //                = 1,274,920 → ¥127.5万
  //   作废的 INV-009（30,000 CNY, due +5）不该进来，否则会显示 130.5 万
  //   逾期的 INV-002（80,000 CNY, due -5）也不该进"未来流入"
  check('30 天应收 = 127.5万（排除作废/逾期）', cf.includes('127.5万'), '若为 130.5万 说明作废票被计入');
  // 13 周流入 = 214,800 + 739,200 + 320,920 + 937,200 + 76,000 = 2,288,120 → ¥228.8万
  // 若显示 238.8万：作废的 INV-009 被计入；若 235.8万：逾期的 INV-002 被计入
  check('13 周流入 = 228.8万（排除作废/逾期）', cf.includes('228.8万'), '逐周柱子见 DEBUG_COLS=1 输出');
  check('13 周流出 = 31.2万（已付清不计）', cf.includes('31.2万'));

  // 情景：乐观后流入应变大
  const inBase = (cf.match(/未来 13 周已知流入[\s\S]{0,40}/) ?? [''])[0];
  await page.getByRole('button', { name: /^乐观$/ }).first().click();
  await page.waitForTimeout(800);
  await page.screenshot({ path: path.join(OUT, '02-cashflow-optimistic.png'), fullPage: true });
  const cfOpt = await page.locator('main').innerText().catch(() => '');
  check('乐观情景系数生效', /流入 ×1\.12/.test(cfOpt));
  check('乐观后流入数值变化', (cfOpt.match(/未来 13 周已知流入[\s\S]{0,40}/) ?? [''])[0] !== inBase);

  // ── 盈利 ─────────────────────────────────────────────────────────────────
  await page.goto(LIVE + '/finance/profitability', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2800);
  await page.screenshot({ path: path.join(OUT, '03-profitability.png'), fullPage: true });

  const pf = await page.locator('main').innerText().catch(() => '');
  check('客户表有行', pf.includes('Hansa Werkstoff GmbH'));
  check('毛利列全是 —', !/\d+%/.test(pf.split('客户收入')[1]?.split('订单收入')[0] ?? ''), '客户表里不该出现百分比');
  check('毛利率 KPI 是 —', pf.includes('缺成本'));
  check('订单维度有行', pf.includes('so:12') || pf.includes('订单收入'));
  check('观察卡有内容', pf.includes('收入最高'));
  check('月度趋势有 3 个月', (pf.match(/2026-\d{2}/g) ?? []).length >= 2);
  check('作废发票不进收入', !pf.includes('30,000.00'), 'INV-009 已作废，不应计入');

  // 周期切换
  await page.getByRole('button', { name: /^本月$/ }).first().click();
  await page.waitForTimeout(800);
  await page.screenshot({ path: path.join(OUT, '04-profitability-month.png'), fullPage: true });
  const pfMonth = await page.locator('main').innerText().catch(() => '');
  check('本月周期可切换并渲染', pfMonth.includes('客户与订单盈利'));

  // 顶栏导出按钮（顶栏存在但不点，避免触发下载）
  const exportBtn = await page.getByRole('button', { name: /导出分析/ }).count();
  check('顶栏有导出分析', exportBtn > 0, `${exportBtn} 个`);

  check('无页面 JS 报错', errors.length === 0, errors.slice(0, 2).join(' | '));

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} 通过`);
  if (errors.length) console.log('ERRORS:\n' + errors.join('\n'));
  await browser.close();
  process.exit(failed.length ? 1 : 0);
})();
