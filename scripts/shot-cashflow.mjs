/**
 * 现金流页：期初现金 / 期末预测验收（docs/147）
 *
 * 要守住的三件事：
 *   1. 期初现金不能再写「无银行账户余额表」—— Odoo 有这个口径，只是没录流水；
 *   2. 算出来是 0 时必须说清「未录银行流水」，单独的 ¥0.00 会被读成"公司没钱"；
 *   3. 期末余额只能是「预测」，且必须写明不含工资/税费/租金 —— 不许包装成现金预测。
 *
 * 走真实接口，不注入 mock：这一项的价值就是证明数是从 Odoo 算出来的。
 */
import { chromium } from 'playwright';
import fs from 'node:fs';

const LIVE = 'http://127.0.0.1:8787';
const OUT = '.shots/cashflow';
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

/* 接口先探 */
const balRes = await ctx.request.get(LIVE + '/api/business/finance/cash-balance');
const bal = await balRes.json();
check('接口：cash-balance 可用', balRes.status() === 200, `${balRes.status()} · ${bal.source}`);
check(
  '接口：返回每个银行/现金日记账的余额',
  Array.isArray(bal.accounts) && bal.accounts.length > 0,
  (bal.accounts || []).map((a) => `${a.company}/${a.journal}=${a.balance}`).join(', '),
);
check(
  '接口：total_cny 是真值（不是 null 也不是编的）',
  bal.total_cny !== null && Number.isFinite(Number(bal.total_cny)),
  String(bal.total_cny),
);
check(
  '接口：带 posted_entries 用于区分「没流水」和「真没钱」',
  typeof bal.posted_entries === 'number',
  `${bal.posted_entries} 条`,
);

await page.goto(LIVE + '/finance/cashflow', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(4200);

const text = await page.evaluate(() => document.body.innerText);

check('页面：不再出现「无银行账户余额表」的旧文案', !text.includes('无银行账户余额表'));
check('页面：不再出现「期末余额不显示」的旧文案', !text.includes('期末余额不显示'));
check('页面：期初现金有数值（不再是 —）', /期初现金[\s\S]{0,40}¥/.test(text));

// 0 余额时必须有解释，否则 ¥0.00 会被读成公司没钱
if (bal.total_cny === 0) {
  check('页面：0 余额时说明「未录银行流水」', text.includes('未录银行流水'));
  check('页面：说明 0 不代表公司无资金', text.includes('参考意义有限'));
} else {
  check('页面：有余额时标出账户数与过账笔数', /个账户 · 已过账 \d+ 笔|个银行账户/.test(text));
}

check('页面：期末余额标注为「预测」', text.includes('期末余额（预测）'));
check('页面：写明只含已知应收应付', text.includes('不含工资/税费/租金'));

// 授信仍然空态（docs/146 §4 明确不做），不许偷偷给假额度
check('页面：授信仍是明确空态', text.includes('授信模型未接入'));

await page.screenshot({ path: `${OUT}/01-cashflow.png`, fullPage: true });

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
