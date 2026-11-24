/**
 * 新建询盘 / 新建报价 验收（docs/145 §2.2 第 2、3 项 + §3.4 接口口径）
 *
 * 要盯住的三个事实：
 *   1. 询盘 `customer_id` 必须传**数字 partner id**，传 `odo:<id>` 会报「没有对应档案」；
 *   2. 后端**没有** POST /api/business/quotations（404），报价只能从「跟进中」询盘转；
 *   3. 询盘状态机是三跳：新建 → 已分配 → 跟进中 → 已报价，详情页要能推。
 *
 * 所有写请求（询盘创建 / 转报价 / 状态推进）一律 page.route 拦截断言 payload，
 * **不真的落库**，避免污染本地库。
 */
import { chromium } from 'playwright';
import fs from 'node:fs';

const LIVE = 'http://127.0.0.1:8787';
const OUT = '.shots/newinqquote';
const CHROME =
  'C:/Users/NEX/AppData/Local/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-win64/chrome-headless-shell.exe';
fs.mkdirSync(OUT, { recursive: true });

const results = [];
const check = (name, ok, note = '') => {
  results.push({ name, ok, note });
  console.log(`${ok ? '✓' : '✗'} ${name}${note ? ` — ${note}` : ''}`);
};

const b = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
const ctx = await b.newContext({ viewport: { width: 1680, height: 1050 } });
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

/* ── 拦截器 ─────────────────────────────────────────────────────── */
let postedInquiry = null;
let postedConvert = null;
let postedStatus = null;
let postedConvertUrl = '';
/** null = 走真实接口；数组 = 用样例询盘列表 */
let mockInquiries = null;

await page.route(/\/api\/business\/inquiries(\?[^/]*)?$/, async (route) => {
  const req = route.request();
  // 询盘创建：拦下来只断言 payload，不落库
  if (req.method() === 'POST') {
    postedInquiry = JSON.parse(req.postData() || '{}');
    return route.fulfill({ json: { inquiry: { id: 'demo-inq-id', inquiry_no: 'INQ-DEMO-001' } } });
  }
  // 列表：mockInquiries 有值时返回样例，否则走真实
  if (req.method() === 'GET' && mockInquiries) {
    return route.fulfill({ json: { inquiries: mockInquiries } });
  }
  return route.continue();
});

await page.route('**/api/business/inquiries/*/status', async (route) => {
  postedStatus = JSON.parse(route.request().postData() || '{}');
  await route.fulfill({ json: { ok: true } });
});

await page.route('**/api/business/inquiries/*/convert-to-quotation', async (route) => {
  postedConvert = JSON.parse(route.request().postData() || '{}');
  postedConvertUrl = route.request().url();
  await route.fulfill({ json: { quotation: { id: 'demo-q-id', quotation_no: 'QT-DEMO-001' } } });
});

/* ── 1. 新建询盘 ─────────────────────────────────────────────────── */
await page.goto(LIVE + '/orders/inquiries/new', { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => document.querySelectorAll('select option').length > 1, null, {
  timeout: 15000,
});
await page.waitForTimeout(300);

let text = await page.evaluate(() => document.body.innerText);
check('询盘表：页头出现', text.includes('新建询盘') && text.includes('ORDERS · NEW INQUIRY'));
check('询盘表：说明落 Odoo 草稿单', text.includes('草稿报价单'));
check('询盘表：说明三跳状态链', text.includes('新建 → 已分配 → 跟进中'));
check('询盘表：右栏保存前检查', text.includes('保存前检查'));
check('询盘表：右栏列明未落库字段', text.includes('原型有、接口暂不落库') && text.includes('期望回复日期'));

const partnerSelect = page.locator('select').first();
const partnerCount = await partnerSelect.locator('option').count();
check('询盘表：客户下拉有 Odoo 档案', partnerCount > 1, `选项 ${partnerCount} 个`);

await partnerSelect.selectOption({ index: 1 });
const partnerLabel = (await partnerSelect.locator('option').nth(1).innerText()).trim();

await page.getByPlaceholder('例如：美标对焊法兰').fill('美标对焊法兰');
await page
  .getByPlaceholder(/材质、尺寸或图纸号/)
  .fill('SCH80 24" · ASTM A234 WPB');

// 数量 / 目标单价：表单里两个 number 输入
const nums = page.locator('input[type="number"]');
await nums.nth(0).fill('24');
await nums.nth(1).fill('38.5');
await page.waitForTimeout(300);
text = await page.evaluate(() => document.body.innerText);
check('询盘表：预计金额自动算', text.includes('924.00'), '24 × 38.5 = 924');
check('询盘表：标题拼接产品·规格', text.includes('美标对焊法兰 · SCH80'), '标题取「产品 · 规格」');
await page.screenshot({ path: `${OUT}/01-inquiry-form.png` });

await page.getByRole('button', { name: /保存询盘/ }).click();
await page.waitForTimeout(1200);

check('询盘提交：发出 POST /api/business/inquiries', Boolean(postedInquiry));
if (postedInquiry) {
  check(
    '询盘提交：customer_id 是数字 partner id',
    typeof postedInquiry.customer_id === 'number' && postedInquiry.customer_id > 0,
    String(postedInquiry.customer_id),
  );
  check(
    '询盘提交：title 含规格',
    String(postedInquiry.title || '').includes('SCH80'),
    String(postedInquiry.title),
  );
  check(
    '询盘提交：明细行带 name/qty/price',
    Array.isArray(postedInquiry.items) &&
      postedInquiry.items.length === 1 &&
      postedInquiry.items[0].qty === 24 &&
      postedInquiry.items[0].price === 38.5,
    JSON.stringify(postedInquiry.items),
  );
  check('询盘提交：expected_qty 与币种', postedInquiry.expected_qty === '24' && postedInquiry.currency === 'USD');
  check('询盘提交：带幂等键', Boolean(postedInquiry.idempotency_key));
}
await page.waitForTimeout(400);
check('询盘提交后跳详情', page.url().includes('/orders/inquiries/'), page.url());

/* ── 2. 询盘详情：状态推进 ───────────────────────────────────────── */
// 拿一条真实询盘（4 条真实数据都停在「新建」）
const real = await ctx.request.get(LIVE + '/api/business/inquiries');
const realRows = (await real.json()).inquiries || [];
const target = realRows.find((x) => !x.voided_at) || null;
check('真实库：有询盘可推进', Boolean(target), `${realRows.length} 条`);

if (target) {
  await page.goto(LIVE + `/orders/inquiries/${target.id}`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2500);
  text = await page.evaluate(() => document.body.innerText);
  check('询盘详情：渲染出来', text.includes('INQUIRY ·'), text.slice(0, 60).replace(/\n/g, ' '));

  if (target.status === '新建') {
    const btn = page.getByRole('button', { name: /领取并分配/ });
    check('询盘详情：「领取并分配」按钮在（新建态）', (await btn.count()) > 0);
    await btn.click();
    await page.waitForTimeout(900);
    check(
      '询盘详情：推进 payload status=已分配',
      postedStatus?.status === '已分配',
      JSON.stringify(postedStatus),
    );
  } else if (target.status === '已分配') {
    check('询盘详情：「开始跟进」按钮在（已分配态）', (await page.getByRole('button', { name: /开始跟进/ }).count()) > 0);
  } else if (target.status === '跟进中') {
    check('询盘详情：「转报价」按钮在（跟进中态）', (await page.getByRole('button', { name: /转报价/ }).count()) > 0);
  }
  await page.waitForTimeout(1800);
  await page.screenshot({ path: `${OUT}/02-inquiry-detail.png` });
}

/* ── 3. 新建报价：无跟进中询盘 → 明确空态 ───────────────────────── */
mockInquiries = [
  {
    id: 'mock-inq-new',
    inquiry_no: 'INQ-MOCK-001',
    title: '停在新建的询盘',
    status: '新建',
    customer_name: '样例客户',
    currency: 'USD',
    items: JSON.stringify([{ name: '样例法兰', qty: 10, price: 20 }]),
  },
  {
    id: 'mock-inq-assigned',
    inquiry_no: 'INQ-MOCK-002',
    title: '停在已分配的询盘',
    status: '已分配',
    customer_name: '样例客户',
    currency: 'USD',
    items: JSON.stringify([{ name: '样例弯头', qty: 5, price: 30 }]),
  },
];
await page.goto(LIVE + '/orders/quotes/new', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(1500);
text = await page.evaluate(() => document.body.innerText);
check('报价表：无跟进中询盘时空态', text.includes('当前没有可转报价的询盘'));
check('报价表：提示差哪一跳', text.includes('还有 2 条询盘停在'));
check('报价表：给去询盘列表入口', text.includes('去询盘列表'));
await page.screenshot({ path: `${OUT}/03-quote-empty.png` });

/* ── 4. 新建报价：有跟进中询盘 → 带出明细并提交 ─────────────────── */
mockInquiries = [
  {
    id: 'mock-inq-follow',
    inquiry_no: 'INQ-MOCK-009',
    title: '跟进中的询盘 · 对焊法兰',
    status: '跟进中',
    customer_id: '591',
    customer_name: 'AL RASHEED TRADING LLC',
    currency: 'USD',
    expected_qty: '12',
    items: JSON.stringify([{ name: '对焊法兰 DN100', qty: 12, price: 45 }]),
  },
  {
    id: 'mock-inq-new2',
    inquiry_no: 'INQ-MOCK-010',
    title: '不该出现在下拉里的新建询盘',
    status: '新建',
    customer_name: '样例客户',
    currency: 'USD',
    items: JSON.stringify([{ name: '不应出现', qty: 1, price: 1 }]),
  },
];
await page.goto(LIVE + '/orders/quotes/new', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(1500);

const inqSelect = page.locator('select').first();
const inqOptions = await inqSelect.locator('option').count();
check('报价表：下拉只有可转的询盘', inqOptions === 2, `选项 ${inqOptions} 个（含占位）`);
const optionTexts = await inqSelect.locator('option').allInnerTexts();
check(
  '报价表：新建询盘不进下拉',
  !optionTexts.some((t) => t.includes('不该出现')),
  optionTexts.join(' | '),
);

await inqSelect.selectOption({ index: 1 });
await page.waitForTimeout(500);
text = await page.evaluate(() => document.body.innerText);
// 明细在可编辑行里（input 的 value 不进 innerText），读 input 值
const lineName = await page.locator('input[placeholder="产品名称"]').first().inputValue();
check('报价表：带出询盘明细', lineName.includes('对焊法兰 DN100'), lineName);
check('报价表：总额按明细算', text.includes('540.00'), '12 × 45 = 540');
check('报价表：检查卡显示客户', text.includes('AL RASHEED'));

await page.getByPlaceholder('留空按 1').fill('7.18');
await page.locator('input[type="date"]').first().fill('2026-12-31');
await page.waitForTimeout(200);
await page.screenshot({ path: `${OUT}/04-quote-form.png` });

await page.getByRole('button', { name: /生成报价/ }).click();
await page.waitForTimeout(1200);

check('报价提交：发出转报价请求', Boolean(postedConvert));
check(
  '报价提交：打到 convert-to-quotation',
  postedConvertUrl.includes('/mock-inq-follow/convert-to-quotation'),
  postedConvertUrl,
);
if (postedConvert) {
  check('报价提交：总金额', postedConvert.total_amount === 540, String(postedConvert.total_amount));
  check('报价提交：汇率', postedConvert.exchange_rate === 7.18, String(postedConvert.exchange_rate));
  check('报价提交：有效期', postedConvert.valid_until === '2026-12-31', String(postedConvert.valid_until));
  check(
    '报价提交：明细行',
    Array.isArray(postedConvert.items) &&
      postedConvert.items.length === 1 &&
      postedConvert.items[0].qty === 12 &&
      postedConvert.items[0].price === 45,
    JSON.stringify(postedConvert.items),
  );
  check('报价提交：带幂等键', Boolean(postedConvert.idempotency_key));
}
await page.waitForTimeout(400);
check('报价提交后跳详情', page.url().includes('/orders/quotes/'), page.url());

/* ── 5. 列表入口 ─────────────────────────────────────────────────── */
mockInquiries = null;
await page.goto(LIVE + '/orders/inquiries', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(2000);
check(
  '询盘列表：有「新建询盘」入口',
  (await page.getByRole('link', { name: '新建询盘' }).count()) > 0,
);
await page.goto(LIVE + '/orders/quotes', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(2000);
check(
  '报价列表：有「新建报价」入口',
  (await page.getByRole('link', { name: '新建报价' }).count()) > 0,
);

const realErrors = errors.filter(
  (e) => !/401|403|Unauthorized|Forbidden|favicon|net::ERR_/i.test(e),
);
check('console 干净', realErrors.length === 0, realErrors.slice(0, 2).join(' | '));

await b.close();
const failed = results.filter((x) => !x.ok);
console.log(`\n通过 ${results.length - failed.length}/${results.length}`);
if (failed.length) {
  console.log('失败：' + failed.map((f) => f.name).join(' / '));
  process.exit(1);
}
