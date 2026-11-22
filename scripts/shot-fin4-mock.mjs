/**
 * 财务三张台账的**布局**验收（docs/139）
 *   node scripts/shot-fin4-mock.mjs
 *
 * 为什么需要这个脚本：本机 Odoo 测试库没有任何发票/收付款，
 * 真实页面只能验证空态；表格的行高、列宽、长客户名截断、状态色块
 * 必须有数据才看得出来。
 *
 * 做法：用 playwright 的请求拦截**只在浏览器里**返回样例 JSON，
 * 不写数据库、不改产品代码、不影响 8787 上的真实页面。
 * 产物：.shots/fin4-mock/*.png
 */
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const root = process.cwd();
const LIVE = 'http://127.0.0.1:8787';
const OUT = path.join(root, '.shots', 'fin4-mock');
const CHROME =
  process.env.CHROME ||
  'C:/Users/NEX/AppData/Local/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-win64/chrome-headless-shell.exe';

fs.mkdirSync(OUT, { recursive: true });

const today = new Date();
const iso = (offsetDays) => {
  const d = new Date(today);
  d.setDate(d.getDate() + offsetDays);
  return d.toISOString().slice(0, 10);
};

const invoices = [
  ['odoo:101', 'INV/2026/0101', 'Hansa Trade GmbH', 'so:71', iso(-120), iso(-40), 'USD', '部分付款', 48000, 20000],
  ['odoo:102', 'INV/2026/0102', 'Nordic Tools AB', 'so:72', iso(-70), iso(-15), 'EUR', '未付款', 22600, 0],
  ['odoo:103', 'INV/2026/0103', '上海鼎峰机电设备有限公司（华东区代理）', 'so:73', iso(-40), iso(6), 'CNY', '未付款', 126000, 0],
  ['odoo:104', 'INV/2026/0104', 'Gulf Pipeline Supplies LLC', 'so:74', iso(-95), iso(-95), 'USD', '未付款', 91500, 0],
  ['odoo:105', 'INV/2026/0105', '广州锐达贸易有限公司', null, iso(-20), iso(25), 'CNY', '部分付款', 58000, 30000],
  ['odoo:106', 'INV/2026/0106', 'Hansa Trade GmbH', 'so:76', iso(-8), iso(22), 'USD', '已付清', 12400, 12400],
  ['odoo:107', 'INV/2026/0107', '作废测试单据', null, iso(-60), iso(-30), 'CNY', '已作废', 9000, 0],
].map(([id, invoice_no, partner_name, order_id, invoice_date, due_date, currency, status, total_amount, paid_amount]) => ({
  id, invoice_no, partner_id: 'x', partner_name, order_id, invoice_date, due_date, currency, status, total_amount, paid_amount,
}));

const payments = [
  ['收款', 'Hansa Trade GmbH', 'INV/2026/0101', null, 20000, 'USD', iso(-12), '银行转账', 'TT-20261110-01'],
  ['收款', 'Hansa Trade GmbH', 'INV/2026/0106', null, 12400, 'USD', iso(-4), '信用证', 'LC-20261118'],
  ['收款', '广州锐达贸易有限公司', 'INV/2026/0105', null, 30000, 'CNY', iso(-2), '平台收款', 'ALI-20261120-9'],
  ['付款', '鲁东钢材有限公司', null, 'P00095', 12391, 'CNY', iso(-6), '银行转账', 'TT-20261116-03'],
  ['付款', '法兰-B', null, 'P00098', 5040, 'CNY', iso(-3), '银行转账', 'TT-20261119-02'],
].map(([direction, partner_name, invoice_no, purchase_no, amount, currency, pay_date, method, ref_no], i) => ({
  id: `p${i}`, direction, partner_name, invoice_id: null, invoice_no, purchase_id: null, purchase_no, amount, currency, pay_date, method, ref_no, notes: '',
}));

const dashboard = {
  receivable: {
    total_cny: 336_120,
    buckets: { '0-30': 165_400, '31-60': 0, '61-90': 0, '90+': 170_720 },
    overdue_top: [],
  },
  exposure: [
    { currency: 'USD', receivable: 139_500, payable: 0, net_cny: 990_450 },
    { currency: 'EUR', receivable: 22_600, payable: 0, net_cny: 174_020 },
    { currency: 'CNY', receivable: 148_000, payable: 30_700, net_cny: 117_300 },
  ],
  advance_occupied_cny: 186_400,
  concentration: [
    { partner: 'Gulf Pipeline Supplies LLC', amount_cny: 649_650, pct: 52 },
    { partner: 'Hansa Trade GmbH', amount_cny: 198_800, pct: 16 },
    { partner: '上海鼎峰机电设备有限公司', amount_cny: 126_000, pct: 10 },
  ],
  upcoming_due: [
    { invoice_no: 'INV/2026/0103', partner: '上海鼎峰机电设备有限公司', currency: 'CNY', outstanding: 126_000, due_date: iso(6) },
    { invoice_no: 'INV/2026/0105', partner: '广州锐达贸易有限公司', currency: 'CNY', outstanding: 28_000, due_date: iso(25) },
  ],
  fx_note: '汇率参考常量（USD≈7.1、EUR≈7.7，非实时牌价），仅用于量级判断',
  has_data: true,
};

const PAGES = [
  { path: '/finance', name: '00-dashboard-with-data' },
  { path: '/finance/invoices', name: '01-invoices' },
  { path: '/finance/payments', name: '02-payments' },
  { path: '/finance/receivables', name: '03-receivables' },
];

(async () => {
  const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1100 } });
  const login = await ctx.request.post(LIVE + '/api/auth/login', {
    data: { username: 'niuguangzu', password: 'Sanshi@2026' },
  });
  const sid = /happyclaw_session=([^;]+)/.exec(login.headers()['set-cookie'] || '')?.[1];
  await ctx.addCookies([{ name: 'happyclaw_session', value: sid, domain: '127.0.0.1', path: '/' }]);

  // 只在浏览器里替换这三个接口的响应
  await ctx.route('**/api/erp/invoices', (route) =>
    route.fulfill({ json: { invoices, items: invoices, _source: 'mock' } }),
  );
  await ctx.route('**/api/erp/payments', (route) =>
    route.fulfill({ json: { payments, items: payments, _source: 'mock' } }),
  );
  await ctx.route('**/api/business/finance/dashboard', (route) => route.fulfill({ json: dashboard }));

  for (const p of PAGES) {
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(LIVE + p.path, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(2500);
    await page.screenshot({ path: path.join(OUT, `${p.name}.png`), fullPage: true });
    const rows = await page.locator('table tbody tr').count();
    console.log(`${p.path} | 表格行: ${rows} | JS错误: ${errors.length ? errors[0] : '无'}`);
    await page.close();
  }
  await browser.close();
})();
