/**
 * P0 第一批 · 有数据版式验收（docs/142）
 *   node scripts/shot-p0-1-mock.mjs
 * 产物：.shots/p0-1-mock/*.png
 *
 * 只拦截 `/api/erp/purchase-orders`，其余接口走真实数据。不写库。
 * 目的：本地 Odoo 只有「已完成 / 已取消」两态，看不出待下单、在途、部分到货、
 *      逾期未到四种样子，所以构造 5 张单覆盖全部状态，验证徽标、缺口色、日期文案。
 */
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const root = process.cwd();
const LIVE = 'http://127.0.0.1:8787';
const OUT = path.join(root, '.shots', 'p0-1-mock');
const CHROME =
  process.env.CHROME ||
  'C:/Users/NEX/AppData/Local/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-win64/chrome-headless-shell.exe';

fs.mkdirSync(OUT, { recursive: true });

const today = new Date();
const day = (offset) => {
  const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() + offset);
  return d.toISOString().slice(0, 10);
};

const line = (id, name, qty, received, unit = '件', price = 500) => ({
  id,
  product_id: `prod-${id}`,
  product_name: name,
  qty,
  received_qty: received,
  unit,
  unit_price: price,
  amount: qty * price,
});

const base = (o) => ({
  owner_user_id: '',
  currency: 'CNY',
  paid_amount: 0,
  tags: [],
  pool: 'private',
  updated_at: '2026-11-22 10:00:00',
  _source: 'mock',
  ...o,
});

const purchaseOrders = [
  // 草稿 → 采购计划里是「待下单」
  base({
    id: 'mock-1',
    order_no: 'P00101',
    partner_name: '宁波恒达钢材',
    order_date: day(-1),
    expected_date: day(12),
    status: '草稿',
    total_amount: 156000,
    notes: '钢板备库，待技术确认厚度公差',
    lines: [line('l1', '[Q235B-6mm] 热轧钢板 6mm', 60, 0, '张', 2600)],
  }),
  // 已确认、7 天内到 → 在途
  base({
    id: 'mock-2',
    order_no: 'P00102',
    partner_name: '法兰-B',
    order_date: day(-8),
    expected_date: day(4),
    status: '已确认',
    total_amount: 48000,
    notes: 'ELPF-DN600 客户加急',
    lines: [line('l2', '[ELPF-DN600] 椭圆法兰 DN600 厚34', 40, 0, '件', 1200)],
  }),
  // 已确认、已过期 → 逾期未到
  base({
    id: 'mock-3',
    order_no: 'P00103',
    partner_name: '紧固件-A',
    order_date: day(-20),
    expected_date: day(-6),
    status: '已确认',
    total_amount: 18720,
    notes: '',
    lines: [line('l3', '[BLT-DN200] 螺栓螺母 Grade 8.8 DN200', 12000, 0, '套', 1.56)],
  }),
  // 已入库（后端语义=部分到货）→ 部分到货
  base({
    id: 'mock-4',
    order_no: 'P00104',
    partner_name: '垫片-C',
    order_date: day(-14),
    expected_date: day(-2),
    status: '已入库',
    total_amount: 6300,
    notes: '分两批到货，第二批随柜',
    lines: [line('l4', '[GSK-DN300] 石墨垫片 DN300', 300, 180, '片', 21)],
  }),
  // 已完成 → 已齐套
  base({
    id: 'mock-5',
    order_no: 'P00105',
    partner_name: '法兰-B',
    order_date: day(-30),
    expected_date: day(-12),
    status: '已完成',
    total_amount: 5040,
    notes: '',
    lines: [line('l5', '[ELPB-DN600] 椭圆盲板 DN600 厚12', 2, 2, '件', 1020)],
  }),
];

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

  await ctx.route('**/api/erp/purchase-orders*', (route) =>
    route.fulfill({ json: { purchase_orders: purchaseOrders, _source: 'mock' } }),
  );

  for (const p of [
    { path: '/erp/purchases/plan', name: '01-plan-with-data' },
    { path: '/erp/purchases/receipts', name: '02-receipts-with-data' },
  ]) {
    const page = await ctx.newPage();
    const errs = [];
    page.on('pageerror', (e) => errs.push(e.message));
    await page.goto(LIVE + p.path, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(2600);
    const body = await page.locator('main').innerText().catch(() => '');
    await page.screenshot({ path: path.join(OUT, `${p.name}.png`), fullPage: true });
    const checks = ['待下单', '在途', '部分到货', '已齐套', '逾期'];
    console.log(
      `${p.path} | 状态覆盖: ${checks
        .map((c) => `${c}:${body.includes(c) ? '✓' : '✗'}`)
        .join(' ')} | JS错误: ${errs.length ? errs[0] : '无'}`,
    );
    await page.close();
  }

  await browser.close();
})();
