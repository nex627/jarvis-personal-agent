// 验收：询盘「下一步」占位、报价「更新时间」+ table-foot、ERP 外销报价台账原型 10 列
import { chromium } from 'playwright';
import fs from 'node:fs';

const LIVE = 'http://127.0.0.1:8787';
const OUT = '.shots/ledger';
fs.mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({
  executablePath: 'C:/Users/NEX/AppData/Local/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-win64/chrome-headless-shell.exe',
  args: ['--no-sandbox'],
});
const ctx = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
const login = await ctx.request.post(`${LIVE}/api/auth/login`, {
  data: { username: 'niuguangzu', password: 'Sanshi@2026' },
});
const sid = /happyclaw_session=([^;]+)/.exec(login.headers()['set-cookie'] || '')?.[1];
if (!sid) throw new Error('login failed');
await ctx.addCookies([{ name: 'happyclaw_session', value: sid, domain: '127.0.0.1', path: '/' }]);

let pass = 0, fail = 0;
const check = (name, ok, detail = '') => {
  if (ok) { pass++; console.log(`  PASS ${name}`); }
  else { fail++; console.log(`  FAIL ${name} ${detail}`); }
};

async function open(path, name) {
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/401|403|my-orgs|org\/overview/.test(m.text())) errors.push(m.text());
  });
  await page.goto(LIVE + path, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(3000);
  return { page, errors, name };
}

// 1. 询盘列表
{
  const { page, errors } = await open('/orders/inquiries', '01-inquiries');
  console.log('=== /orders/inquiries ===');
  const heads = (await page.locator('table thead th').allInnerTexts()).map((s) => s.trim());
  console.log('  heads:', heads.join(' | '));
  check('询盘表含「下一步」列', heads.includes('下一步'), heads.join('|'));
  const nextIdx = heads.indexOf('下一步');
  check('下一步在状态之后、操作之前', nextIdx === heads.indexOf('状态') + 1 && nextIdx === heads.length - 2, `idx=${nextIdx}`);
  check('无运行时错误', errors.length === 0, errors.slice(0, 2).join('|'));
  await page.screenshot({ path: `${OUT}/01-inquiries.png` });
  await page.close();
}

// 2. 报价列表
{
  const { page, errors } = await open('/orders/quotes', '02-quotes');
  console.log('=== /orders/quotes ===');
  const heads = (await page.locator('table thead th').allInnerTexts()).map((s) => s.trim());
  console.log('  heads:', heads.join(' | '));
  check('报价表含「更新时间」列', heads.includes('更新时间'), heads.join('|'));
  const body = await page.locator('body').innerText();
  check('table-foot 口径文案存在', /毛利率仅在成本已录入时计算/.test(body));
  check('无运行时错误', errors.length === 0, errors.slice(0, 2).join('|'));
  await page.screenshot({ path: `${OUT}/02-quotes.png` });
  await page.close();
}

// 3. ERP 外销报价台账
{
  const { page, errors } = await open('/erp/quotations', '03-erp-quotes');
  console.log('=== /erp/quotations ===');
  // 可能默认 tab 不是报价单，点一下
  const tab = page.getByText('报价单', { exact: true }).first();
  if (await tab.count() > 0) { await tab.click(); await page.waitForTimeout(1200); }
  const heads = (await page.locator('table thead th').allInnerTexts()).map((s) => s.trim());
  console.log('  heads:', heads.join(' | '));
  const expect = ['报价单号', '客户', '报价日期', '有效期至', '币种汇率', '数量 / 单价', '金额', '状态', '来源备注', '操作'];
  check('台账 10 列表头齐全', expect.every((h) => heads.includes(h)), heads.join('|'));
  check('表头顺序对齐原型', heads.join('|') === expect.join('|'), heads.join('|'));
  if (heads.length > 0) {
    const body = await page.locator('body').innerText();
    check('table-foot 口径文案存在', /汇率仅供折算参考/.test(body));
  }
  check('无运行时错误', errors.length === 0, errors.slice(0, 2).join('|'));
  await page.screenshot({ path: `${OUT}/03-erp-quotes.png` });
  await page.close();
}

console.log(`\nTOTAL ${pass}/${pass + fail} passed`);
await browser.close();
process.exit(fail ? 1 : 0);
