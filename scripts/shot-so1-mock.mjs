/**
 * 销售订单详情整页验收 `/orders/sales/:id` —— 有数据版（注入）
 *
 * 本地库没有销售订单（/api/business/orders = []，docs/140 起即如此），
 * 所以版式验证必须用 page.route 注入样例：1 张已确认订单 + 3 份单证 +
 * 定金已收 / 尾款逾期（验证风险卡的逾期分支）+ 出运信息。
 * 真实空库的表现由 03-empty 分支另测（不注入时列表就没有入口，直接访问
 * URL 落「没有找到这张订单」空态）。
 *
 * 注入口径与后端契约对齐（trade-order-demo.ts mapOrder）：
 *   - 列表行：items 是 JSON 字符串；customer_id 指向 CRM 客户表（能取到名字）
 *   - 详情 bundle：milestones 十节点 / receivables 分 plan(计划) 与 actual(实收)
 *     两种 kind / shipments 用 remark 里的「起运港 X → 目的港 Y」
 */
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const LIVE = 'http://127.0.0.1:8787';
const OUT = '.shots/so1-mock';
const CHROME =
  'C:/Users/NEX/AppData/Local/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-win64/chrome-headless-shell.exe';
fs.mkdirSync(OUT, { recursive: true });

const ORDER_ID = 'odoo:501';

const ORDER_ROW = {
  id: ORDER_ID,
  order_no: 'SO-2604-021',
  customer_id: 'odo:42',
  customer_name: 'NordPipe GmbH',
  country: '德国',
  owner_user_id: '',
  owner_name: '牛光祖',
  status: '已确认',
  currency: 'USD',
  total_amount: 48600,
  delivery_term: 'FOB Shanghai',
  payment_term: '30% 定金 / 70% 见提单副本',
  created_at: '2026-11-05 10:00:00',
  ship_date: '2026-12-20',
  items: JSON.stringify([
    { name: '椭圆法兰 DN600 厚34', qty: '1200', price: 18.5 },
    { name: '椭圆盲板 DN600 厚12', qty: '800', price: 31 },
  ]),
};

const DETAIL_BUNDLE = {
  milestones: [
    { id: 'm1', name: '合同确认', status: 'done' },
    { id: 'm2', name: '定金', status: 'done' },
    { id: 'm3', name: '备料', status: 'done' },
    { id: 'm4', name: '生产', status: 'active' },
    { id: 'm5', name: '质检', status: 'pending' },
    { id: 'm6', name: '尾款', status: 'pending' },
    { id: 'm7', name: '订舱', status: 'pending' },
    { id: 'm8', name: '报关', status: 'pending' },
    { id: 'm9', name: '出运', status: 'pending' },
    { id: 'm10', name: '签收', status: 'pending' },
  ],
  receivables: [
    { id: 'r1', kind: 'plan', stage: '定金', amount: 14580, status: 'paid', due_date: '2026-11-08' },
    { id: 'r2', kind: 'plan', stage: '尾款', amount: 34020, status: 'unpaid', due_date: '2026-11-20' },
    { id: 'a1', kind: 'actual', stage: '定金', amount: 14580, status: 'paid' },
  ],
  events: [
    { created_at: '2026-11-05T10:00:00', summary: '订单创建，来自报价 QTN-2026-1180', event_type: 'status' },
    { created_at: '2026-11-08T14:30:00', summary: '定金 14580 USD 到账', event_type: 'payment' },
    { created_at: '2026-11-10T09:00:00', summary: '商业发票已出具并归档', event_type: 'doc' },
  ],
  shipments: [
    {
      carrier: 'Maersk Line',
      bl_no: 'MAEU-22604150',
      etd: '2026-12-18',
      eta: '2027-01-15',
      remark: '起运港 Shanghai → 目的港 Hamburg（每周三班）',
    },
  ],
  // docs/171 B2：「出库」页签读 Odoo 交货单（pickings），船务信息在「船务」页签
  pickings: [
    {
      id: 'odoo:159',
      name: 'WH/OUT/00094',
      state: 'assigned',
      state_label: '已就绪',
      scheduled_date: '2026-12-18',
      date_done: '',
      origin: 'SO-2604-021',
      picking_type: 'YourCompany: 交货单',
      qty_demand: 120,
      qty_done: 0,
      moves: [
        { product: '椭圆法兰 DN600', demand: 80, done: 0, unit: 'Units' },
        { product: '椭圆盲板 DN600', demand: 40, done: 0, unit: 'Units' },
      ],
    },
  ],
  documents: [
    { id: 'doc-1', doc_type: '商业发票', status: '齐全', created_at: '2026-11-10 09:00:00' },
    { id: 'doc-2', doc_type: '装箱单', status: '审核中', created_at: '2026-11-11 09:00:00' },
    { id: 'doc-3', doc_type: '原产地证', status: 'draft', created_at: '2026-11-12 09:00:00' },
  ],
};

const results = [];
const check = (name, ok, note = '') => {
  results.push({ name, ok, note });
  console.log(`${ok ? '✓' : '✗'} ${name}${note ? ` — ${note}` : ''}`);
};

const b = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
const ctx = await b.newContext({ viewport: { width: 1920, height: 1000 } });
const r = await ctx.request.post(LIVE + '/api/auth/login', {
  data: { username: 'niuguangzu', password: 'Sanshi@2026' },
});
const sid = /happyclaw_session=([^;]+)/.exec(r.headers()['set-cookie'] || '')?.[1];
await ctx.addCookies([{ name: 'happyclaw_session', value: sid, domain: '127.0.0.1', path: '/' }]);

await ctx.route(/\/api\/business\/crm\/customers/, (route) =>
  route.fulfill({
    json: { customers: [{ id: 'odo:42', name: 'NordPipe GmbH', country: '德国' }] },
  }),
);
await ctx.route(/\/api\/business\/(inquiries|quotations|samples)/, (route) =>
  route.fulfill({ json: { inquiries: [], quotations: [], samples: [] } }),
);
await ctx.route(/\/api\/business\/orders\?/, (route) =>
  route.fulfill({ json: { orders: [ORDER_ROW] } }),
);
// 订单 id 里的冒号在 URL 里可能保持字面「:」也可能被编码成 %3A，两种都要匹配
await ctx.route(new RegExp(`/api/business/orders/${ORDER_ID.replace(':', '(:|%3A)')}/documents$`), (route) =>
  route.fulfill({ json: { documents: DETAIL_BUNDLE.documents } }),
);
await ctx.route(new RegExp(`/api/business/orders/${ORDER_ID.replace(':', '(:|%3A)')}$`), (route) =>
  route.fulfill({ json: DETAIL_BUNDLE }),
);

const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
page.on('console', (m) => {
  if (m.type() !== 'error') return;
  const t = m.text();
  const url = m.location()?.url ?? '';
  if (/my-orgs|\/api\/org\/overview/.test(t) || /my-orgs|\/api\/org\/overview/.test(url)) return;
  errors.push(`console: ${t.slice(0, 200)}`);
});

await page.goto(LIVE + `/orders/sales/${encodeURIComponent(ORDER_ID)}`, {
  waitUntil: 'domcontentloaded',
});
await page.waitForTimeout(3000);
await page.screenshot({ path: path.join(OUT, '01-hero.png'), fullPage: false });

const body = await page.locator('main').innerText().catch(() => '');
check('hero kicker', body.includes('SALES ORDER · SO-2604-021'));
check('客户名（来自 CRM 表）', body.includes('NordPipe GmbH'));
check('状态徽标', body.includes('已确认'));
check('未收 tag（尾款逾期）', body.includes('34,020') || body.includes('未收'));
check('hero 副行条款', body.includes('FOB Shanghai') && body.includes('交期'));

for (const k of ['合同金额', '已收款', '未收款', '单证齐套']) {
  check(`指标条「${k}」`, body.includes(k));
}
check('已收 = 14,580（实收行汇总）', body.includes('14,580'), '按 kind=actual 汇总');
check('单证 3 份', body.includes('3 份'));

for (const t of ['概览', '订单行', '履约', '单证', '应收', '出库', '船务', '时间线']) {
  check(`页签「${t}」`, body.includes(t));
}
// 砍掉的两个页签不该出现
check('无「样品」页签（无关联模型）', !body.includes('样品'));
check('无「变更」页签（无变更单模型）', !body.includes('变更'));

// ── 页签切换 ────────────────────────────────────────────────────────
await page.screenshot({ path: path.join(OUT, '02-overview.png'), fullPage: true });
const overview = body;
check('概览：风险卡逾期分支', overview.includes('已逾期'), '尾款 due 2026-11-20 已过');

const clickTab = async (label) => {
  // :text-is 精确匹配——「单证」不能命中 hero 里的「打开单证包」
  await page
    .locator(`main button:text-is("${label}")`)
    .first()
    .click();
  await page.waitForTimeout(700);
  return page.locator('main').innerText().catch(() => '');
};

const linesBody = await clickTab('订单行');
check('订单行：两个品名', linesBody.includes('椭圆法兰 DN600') && linesBody.includes('椭圆盲板 DN600'));
check('订单行：合计', linesBody.includes('合计'));
await page.screenshot({ path: path.join(OUT, '03-lines.png'), fullPage: true });

const fulfillBody = await clickTab('履约');
check('履约：10 节点', ['合同确认', '备料', '生产', '签收'].every((n) => fulfillBody.includes(n)));
check('履约：进行中节点', fulfillBody.includes('进行中'));
await page.screenshot({ path: path.join(OUT, '04-fulfillment.png'), fullPage: true });

const docsBody = await clickTab('单证');
check('单证：商业发票齐全', docsBody.includes('商业发票') && docsBody.includes('齐全'));
check('单证：draft 归一为待补充', docsBody.includes('待补充'), '后端默认 draft → 前端归一');
await page.screenshot({ path: path.join(OUT, '05-documents.png'), fullPage: true });

const recvBody = await clickTab('应收');
check('应收：定金/尾款', recvBody.includes('定金') && recvBody.includes('尾款'));
check('应收：已收/未收合计', recvBody.includes('14,580') && recvBody.includes('34,020'));
await page.screenshot({ path: path.join(OUT, '06-receivables.png'), fullPage: true });

const shipBody = await clickTab('出库');
check('出库：交货单号', shipBody.includes('WH/OUT/00094'));
check('出库：状态与数量', shipBody.includes('已就绪') && shipBody.includes('120'));
check('出库：产品明细', shipBody.includes('椭圆法兰 DN600'));
await page.screenshot({ path: path.join(OUT, '07-shipment.png'), fullPage: true });

const shippingBody = await clickTab('船务');
check('船务：船公司/提单号', shippingBody.includes('Maersk Line') && shippingBody.includes('MAEU-22604150'));
check('船务：航线解析', shippingBody.includes('Shanghai') && shippingBody.includes('Hamburg'), 'remark 起运港→目的港');
await page.screenshot({ path: path.join(OUT, '07b-shipping.png'), fullPage: true });

const tlBody = await clickTab('时间线');
check('时间线：3 条事件', tlBody.includes('定金 14580 USD 到账') && tlBody.includes('订单创建'));
await page.screenshot({ path: path.join(OUT, '08-timeline.png'), fullPage: true });

// ── 右栏 ────────────────────────────────────────────────────────────
check('右栏：客户 360 链接按名字命中', body.includes('打开客户 360'));
const custHref = await page
  .locator('main a[href^="/crm/customers/"]')
  .first()
  .getAttribute('href')
  .catch(() => null);
check('客户 360 链接指向 odo:42', custHref === '/crm/customers/odo%3A42' || custHref === '/crm/customers/odo:42', custHref ?? '');
check('右栏：交付项目空态', body.includes('尚未接入项目关联'));
check('右栏：关联单证包', body.includes('DOC-SO-2604-021'));

// ── 列表入口 ────────────────────────────────────────────────────────
await page.goto(LIVE + '/orders/sales', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(2500);
const entryCount = await page
  .locator(`main a[href="/orders/sales/${encodeURIComponent(ORDER_ID)}"]`)
  .count();
check('订单列表单号链接到详情', entryCount > 0, `${entryCount} 个链接`);

// ── 真实空库直访 URL ────────────────────────────────────────────────
await ctx.unroute(/\/api\/business\/orders\?/);
await page.goto(LIVE + `/orders/sales/${encodeURIComponent(ORDER_ID)}`, {
  waitUntil: 'domcontentloaded',
});
await page.waitForTimeout(2600);
const emptyBody = await page.locator('main').innerText().catch(() => '');
check('空库直访给明确空态', emptyBody.includes('没有找到这张订单'));

check('无未解释 console/pageerror', errors.length === 0, errors.slice(0, 3).join(' | ') || '干净');

const failed = results.filter((x) => !x.ok);
console.log(`\n${results.length - failed.length}/${results.length} 通过`);
await b.close();
process.exit(failed.length ? 1 : 0);
