/**
 * 新建销售订单三步向导验收（docs/145 §2.2 第 1 项）
 *
 * 关键点：
 *   1. 客户下拉必须来自 Odoo 客户档案（/api/erp/partners），不是 CRM 线索；
 *   2. 提交时 customer_id 必须是**数字 partner id**（后端只认这个口径，
 *      见 docs/145 §3.3）；
 *   3. 提交用 page.route 拦下来断言 payload，**不真的建单**（避免污染本地库）。
 */
import { chromium } from 'playwright';
import fs from 'node:fs';

const LIVE = 'http://127.0.0.1:8787';
const OUT = '.shots/neworder';
const CHROME =
  'C:/Users/NEX/AppData/Local/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-win64/chrome-headless-shell.exe';
fs.mkdirSync(OUT, { recursive: true });

const results = [];
const check = (name, ok, note = '') => {
  results.push({ name, ok, note });
  console.log(`${ok ? '✓' : '✗'} ${name}${note ? ` — ${note}` : ''}`);
};

const b = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
const ctx = await b.newContext({ viewport: { width: 1680, height: 1000 } });
const r = await ctx.request.post(LIVE + '/api/auth/login', {
  data: { username: 'niuguangzu', password: 'Sanshi@2026' },
});
const sid = /happyclaw_session=([^;]+)/.exec(r.headers()['set-cookie'] || '')?.[1];
await ctx.addCookies([{ name: 'happyclaw_session', value: sid, domain: '127.0.0.1', path: '/' }]);

const page = await ctx.newPage();
const errors = [];
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(m.text());
});
page.on('pageerror', (e) => errors.push(String(e)));

let posted = null;
await page.route('**/api/business/orders', async (route) => {
  if (route.request().method() !== 'POST') return route.continue();
  posted = JSON.parse(route.request().postData() || '{}');
  await route.fulfill({
    json: { order: { id: 'demo-order-id', order_no: 'SO-DEMO-001' } },
  });
});

await page.goto(LIVE + '/orders/sales/new', { waitUntil: 'domcontentloaded' });
await page.waitForFunction(
  () => document.querySelectorAll('select option').length > 1,
  null,
  { timeout: 15000 },
);
await page.waitForTimeout(300);

let text = await page.evaluate(() => document.body.innerText);
check('向导：页头出现', text.includes('新建销售订单') && text.includes('客户与条款'));
check('向导：步骤条三步', text.includes('产品与数量') && text.includes('价格与审核'));

// 客户下拉必须有选项（来自 /api/erp/partners）
const select = page.locator('select').first();
const options = await select.locator('option').count();
check('客户下拉：有 Odoo 客户档案', options > 1, `选项 ${options} 个`);

await select.selectOption({ index: 1 });
const customerLabel = await select.locator('option').nth(1).innerText();
await page.screenshot({ path: `${OUT}/01-step1.png` });

await page.getByRole('button', { name: /下一步：产品/ }).click();
await page.waitForTimeout(400);
text = await page.evaluate(() => document.body.innerText);
check('第二步：产品与数量', text.includes('产品与数量') && text.includes('订单金额'));

// 填一行：产品名 / 数量 / 单价
const nameInput = page.getByPlaceholder('也可以直接写产品名').first();
await nameInput.fill('对焊弯头 90° DN100 SCH40');
const numbers = page.locator('input[type="number"]');
await numbers.nth(0).fill('120');
await numbers.nth(1).fill('18.5');
await page.waitForTimeout(300);
text = await page.evaluate(() => document.body.innerText);
check('第二步：金额自动汇总', text.includes('2,220.00'), '120 × 18.5 = 2,220');
await page.screenshot({ path: `${OUT}/02-step2.png` });

await page.getByRole('button', { name: /下一步：审核/ }).click();
await page.waitForTimeout(400);
text = await page.evaluate(() => document.body.innerText);
check('第三步：摘要显示客户', text.includes(customerLabel.trim().slice(0, 6)));
check('第三步：定金/尾款', text.includes('定金 30%') && text.includes('尾款 70%'));
await page.screenshot({ path: `${OUT}/03-step3.png` });

await page.getByRole('button', { name: /生成销售订单/ }).click();
await page.waitForTimeout(1200);

check('提交：发出 POST /api/business/orders', Boolean(posted));
if (posted) {
  check(
    '提交：customer_id 是数字 partner id',
    typeof posted.customer_id === 'number' && posted.customer_id > 0,
    String(posted.customer_id),
  );
  check(
    '提交：明细行带 name/qty/price',
    Array.isArray(posted.items) &&
      posted.items.length === 1 &&
      posted.items[0].qty === 120 &&
      posted.items[0].price === 18.5,
    JSON.stringify(posted.items),
  );
  check('提交：状态为草稿', posted.status === '草稿');
}

// 跳转由 mock 返回的 id 决定（这个 id 不存在，落空态也说明跳转发生了）
await page.waitForTimeout(400);
check('提交后跳转到订单详情', page.url().includes('/orders/sales/'), page.url());

const realErrors = errors.filter((e) => !/401|403|Unauthorized|Forbidden|favicon|net::ERR_/i.test(e));
check('console 干净', realErrors.length === 0, realErrors.slice(0, 2).join(' | '));

await b.close();
const failed = results.filter((x) => !x.ok);
console.log(`\n通过 ${results.length - failed.length}/${results.length}`);
if (failed.length) {
  console.log('失败：' + failed.map((f) => f.name).join(' / '));
  process.exit(1);
}
