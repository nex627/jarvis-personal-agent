/**
 * 待办中心版式对齐验收（docs/145 §4）
 *
 * 原型 todoPage 有 4 张 KPI（待处理/待审批/已逾期/今日完成）+ 右栏两张卡
 * （今日节奏/风险提醒）。这里只验版式与「不编数」：
 *   - 四张 KPI 的名字必须是原型口径
 *   - 右栏两卡必须在，且说明文字按真值来
 *   - 原型截图里的样例数字（09:30、本周 74%、逾期 2 天）不许出现在页面上
 * 数字本身可能为 0 —— 本地库真实为空，0 是正确显示。
 */
import { chromium } from 'playwright';

const LIVE = 'http://127.0.0.1:8787';
const CHROME =
  'C:/Users/NEX/AppData/Local/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-win64/chrome-headless-shell.exe';

const results = [];
const check = (name, ok, note = '') => {
  results.push({ name, ok, note });
  console.log(`${ok ? '✓' : '✗'} ${name}${note ? ` — ${note}` : ''}`);
};

const b = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
const ctx = await b.newContext({ viewport: { width: 1560, height: 1100 } });
const login = await ctx.request.post(LIVE + '/api/auth/login', {
  data: { username: 'niuguangzu', password: 'Sanshi@2026' },
});
const sid = /happyclaw_session=([^;]+)/.exec(login.headers()['set-cookie'] || '')?.[1];
await ctx.addCookies([{ name: 'happyclaw_session', value: sid, domain: '127.0.0.1', path: '/' }]);

const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
await page.goto(LIVE + '/todo-center', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(3200);
const text = await page.evaluate(() => document.body.innerText || '');

for (const label of ['待处理', '待审批', '已逾期', '今日完成']) {
  check(`KPI：${label}`, text.includes(label));
}
check('右栏：今日节奏卡', text.includes('今日节奏'));
check('右栏：风险提醒卡', text.includes('风险提醒'));
check(
  '今日节奏说明取真值（按截止时间）',
  text.includes('按待办截止时间列出今天到期项'),
);
check(
  '风险提醒说明取真值（逾期待办 + 发票）',
  text.includes('逾期待办与逾期应收'),
);

// 三条红线：原型的样例数字不能出现在真实页面上
const fake = ['09:30', '14:30', '16:00', '本周完成率 74%', '逾期 2 天', '还有 3 小时'];
for (const f of fake) {
  check(`不编样例数字：不含「${f}」`, !text.includes(f));
}

await page.screenshot({ path: '.shots/todo/after.png' });
const realErrors = errors.filter((e) => !/favicon|net::ERR_|401|403/i.test(e));
check('无 JS 错误', realErrors.length === 0, realErrors.slice(0, 2).join(' | '));

await b.close();
const failed = results.filter((x) => !x.ok);
console.log(`\n通过 ${results.length - failed.length}/${results.length}`);
if (failed.length) {
  console.log('失败：' + failed.map((f) => f.name).join(' / '));
  process.exit(1);
}
