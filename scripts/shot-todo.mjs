/**
 * 待办中心版式对齐验收（docs/150）
 *
 * 原型 todoPage 版式：4 KPI（我的工作/待我审批/未读通知/今日到期）+
 * 7 档视图标签 + 8 列表格 + 右栏（我的数据范围/询价协作）。
 * 旧脚本验的是「待处理/今日完成 + 今日节奏」那套自创版式，2026-11-24 按原型改造后作废。
 * 完整验收见 shot-prototype-align.mjs，本脚本保留为待办中心的快速回归。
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
await page.waitForTimeout(3000);
const text = await page.evaluate(() => document.body.innerText || '');

for (const label of ['我的工作', '待我审批', '未读通知', '今日到期']) {
  check(`KPI：${label}`, text.includes(label));
}
for (const label of ['我的工作', '待我审批', '通知', '我发起的', '团队待办', '已完成', '全部']) {
  check(`视图：${label}`, text.includes(label));
}
check('右栏：我的数据范围', text.includes('我的数据范围'));
check('右栏：询价协作', text.includes('询价协作'));
check('8 列表头常驻', await page.locator('[data-todo-table] thead th').count() === 8);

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
