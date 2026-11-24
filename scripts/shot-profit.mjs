/**
 * 客户与订单盈利：成本估算验收（docs/146 方案 A）
 *
 * 要守住的四件事：
 *   1. 毛利不再整列 `—`：订单毛利率要有数（按 Odoo 产品标准成本估算）；
 *   2. 口径必须写明「估算」+ 成本来源，不能让人当实际毛利；
 *   3. 混口径必须显式否定：客户表的「收入（发票）」与「估算毛利（订单）」不可相减；
 *   4. 缺成本的行不能当 0 —— 有未计价订单时要如实计数。
 *
 * 全部走真实接口，不注入 mock：这一项的价值就是用真数据算出数。
 */
import { chromium } from 'playwright';
import fs from 'node:fs';

const LIVE = 'http://127.0.0.1:8787';
const OUT = '.shots/profit';
const CHROME =
  'C:/Users/NEX/AppData/Local/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-win64/chrome-headless-shell.exe';
fs.mkdirSync(OUT, { recursive: true });

const results = [];
const check = (name, ok, note = '') => {
  results.push({ name, ok, note });
  console.log(`${ok ? '✓' : '✗'} ${name}${note ? ` — ${note}` : ''}`);
};

const b = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
const ctx = await b.newContext({ viewport: { width: 1680, height: 1100 } });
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

/* 接口先探一遍，页面断言才有底 */
const costProbe = await ctx.request.get(
  LIVE + '/api/business/finance/product-costs?ids=odoo:4735,odoo:4734',
);
const costJson = await costProbe.json();
check(
  '接口：产品标准成本可取',
  costProbe.status() === 200 && costJson.source === 'odoo.standard_price',
  `${costProbe.status()} · ${costJson.source}`,
);
check('接口：成本是真值不是 0', Number(costJson.costs?.['odoo:4735'] || 0) > 0, String(costJson.costs?.['odoo:4735']));

const orderProbe = await ctx.request.get(LIVE + '/api/business/orders?limit=3');
const orderJson = await orderProbe.json();
const firstOrder = (orderJson.orders || [])[0];
let firstItems = firstOrder?.items;
try {
  firstItems = typeof firstItems === 'string' ? JSON.parse(firstItems) : firstItems;
} catch {
  firstItems = [];
}
check(
  '接口：订单行带 product_id（成本锚点）',
  Array.isArray(firstItems) && firstItems.some((x) => String(x.product_id || '').startsWith('odoo:')),
  JSON.stringify(firstItems?.[0] || {}),
);

await page.goto(LIVE + '/finance/profitability', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(4500);

const text = await page.evaluate(() => document.body.innerText);

check('页面：页头说明估算口径', text.includes('毛利为订单口径的估算值'));
check('页面：写明成本不含运费关税', text.includes('不含运费/关税/退税'));
check('页面：KPI 是「估算毛利率」', text.includes('估算毛利率'));
check('页面：订单毛利表存在', text.includes('订单毛利（估算）'));
check('页面：成本来源标注', text.includes('product.standard_price'));
check('页面：明确不可相减', text.includes('不能相减'));
check('页面：产品毛利不再是空态', !text.includes('产品维度未接入'));
check('页面：没有「成本未接入」旧文案', !text.includes('成本未接入'));

// 毛利率必须出现百分比（至少一张订单可计价）
const hasPct = /\d+\.\d%/.test(text);
check('数据：页面出现估算毛利率百分比', hasPct);

// 订单行数：看板头「N/M 张可计价」
const ratio = text.match(/(\d+)\/(\d+) 张可计价/);
check('数据：可计价订单计数', Boolean(ratio), ratio?.[0] || '未找到');

/* 币种护栏：订单标 USD、标准成本是 CNY，两者直接相减会让毛利率虚高。
   不根治，但要让人一眼看出这数不能直接用。 */
const doubt = text.match(/(\d+) 张币种存疑/);
check('护栏：KPI 标出币种存疑张数', Boolean(doubt), doubt?.[0] || '未找到');
const warned = text.match(/(\d+) 张毛利率高于 60%/);
check('护栏：脚注统计异常毛利率', Boolean(warned), warned?.[0] || '未找到');
check(
  '护栏：异常数给出正确处置（先核对币种）',
  text.includes('先核对币种再拿这个数做判断'),
);
// ⚠ 必须真出现在页面上，不能只写在脚注里
const warnMarks = await page.locator('text=⚠').count();
check('护栏：毛利率单元格带 ⚠ 标记', warnMarks > 0, `页面上 ${warnMarks} 处`);

await page.screenshot({ path: `${OUT}/01-profitability.png`, fullPage: true });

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
