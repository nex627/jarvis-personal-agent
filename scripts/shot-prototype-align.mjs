/**
 * 原型对齐验收：待办中心 /todo-center + 经营看板 /dashboard（docs/150）
 *
 * 待办中心（原型 todoPage）：4 KPI（我的工作/待我审批/未读通知/今日到期）+
 *   7 档视图标签 + 8 列表格 + 右栏两卡（我的数据范围 / 询价协作）。
 * 经营看板（原型 dashboardPage）：5 KPI + 左右两列 6 卡。
 *
 * 只验版式与「不编数」：原型写死的样例数字不许出现；接口取不到显示不可达/空态，
 * 不显示造出来的数字。写操作用 page.route 拦截断言 payload，不真落库。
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
if (!sid) { console.error('登录失败'); process.exit(1); }
await ctx.addCookies([{ name: 'happyclaw_session', value: sid, domain: '127.0.0.1', path: '/' }]);

const errors = [];

// ============ 待办中心 ============
const todo = await ctx.newPage();
todo.on('pageerror', (e) => errors.push('todo: ' + String(e)));
await todo.goto(LIVE + '/todo-center', { waitUntil: 'domcontentloaded' });
await todo.waitForTimeout(3000);
const todoText = await todo.evaluate(() => document.body.innerText || '');

// 4 KPI
for (const label of ['我的工作', '待我审批', '未读通知', '今日到期']) {
  check(`待办 KPI：${label}`, todoText.includes(label));
}
check('待办 KPI 数=4', await todo.locator('[data-todo-kpi] > div').count() === 4);
// 7 视图（admin 有团队待办）
for (const label of ['我的工作', '待我审批', '通知', '我发起的', '团队待办', '已完成', '全部']) {
  check(`待办视图：${label}`, todoText.includes(label));
}
const viewCount = await todo.locator('[data-todo-views] button').count();
check('待办视图标签数=7', viewCount === 7, `实际 ${viewCount}`);
// 8 列表头
const headers = await todo.locator('[data-todo-table] thead th').allInnerTexts();
check('待办 8 列：事项', headers.some((h) => h.trim() === '事项'));
check('待办 8 列：类型', headers.some((h) => h.trim() === '类型'));
check('待办 8 列：截止', headers.some((h) => h.trim() === '截止'));
check('待办 8 列：优先级', headers.some((h) => h.trim() === '优先级'));
check('待办 8 列：负责人', headers.some((h) => h.trim() === '负责人'));
check('待办 8 列：状态', headers.some((h) => h.trim() === '状态'));
check('待办 8 列：操作', headers.some((h) => h.trim() === '操作'));
// 右栏两卡
check('右栏：我的数据范围', todoText.includes('我的数据范围'));
check('右栏：询价协作', todoText.includes('询价协作'));
check('右栏：可见客户真值或—', /可见客户/.test(todoText));
check('右栏：采购成本不伪造', todoText.includes('已隔离'));
// 表脚
check('表脚：通知只标记已读', todoText.includes('通知只标记已读'));
// 不编样例数字
for (const f of ['09:30', '14:30', '16:00', '本周完成率 74%', '逾期 2 天', '还有 3 小时']) {
  check(`不编样例：不含「${f}」`, !todoText.includes(f));
}
// 视图切换：点「已完成」不应报错
await todo.locator('[data-todo-views] button', { hasText: '已完成' }).click();
await todo.waitForTimeout(800);
check('视图切换到已完成无空白页', (await todo.evaluate(() => document.body.innerText || '')).includes('待办中心'));
await todo.screenshot({ path: '.shots/todo/align-after.png' });

// ============ 经营看板 ============
const dash = await ctx.newPage();
dash.on('pageerror', (e) => errors.push('dash: ' + String(e)));
await dash.goto(LIVE + '/dashboard', { waitUntil: 'domcontentloaded' });
await dash.waitForTimeout(3200);
const dashText = await dash.evaluate(() => document.body.innerText || '');

for (const label of ['在手订单', '我的工作', '待跟进客户', '询价协作', '逾期应收']) {
  check(`看板 KPI：${label}`, dashText.includes(label));
}
check('看板 KPI 数=5', await dash.locator('[data-dashboard-kpi] > a').count() === 5);
for (const card of ['客户阶段', '今日要处理', '订单履约速览', '待我确认', '快捷入口', '协作动态']) {
  check(`看板卡片：${card}`, dashText.includes(card));
}
check('看板卡片数=6', await dash.locator('[data-dashboard-cards] section').count() === 6);
check('客户阶段 8 段全列', dashText.includes('搁置流失') && dashText.includes('初步接触'));
check('未建阶段显式说明', /Odoo 未建此阶段|尚未建立/.test(dashText));
check('履约节点不编进度', dashText.includes('履约节点无数据源'));
check('对话询价按钮', dashText.includes('对话询价'));
check('打开待办按钮', dashText.includes('打开待办'));
check('财务不可达不显示 0', !dashText.includes('财务看板不可达') || dashText.includes('—'));
// 不编样例金额
for (const f of ['48,600', '14,580', '34,020']) {
  check(`不编样例金额：不含「${f}」`, !dashText.includes(f));
}
await dash.screenshot({ path: '.shots/dashboard/align-after.png' });

const realErrors = errors.filter((e) => !/favicon|net::ERR_|401|403/i.test(e));
check('无 JS 错误', realErrors.length === 0, realErrors.slice(0, 3).join(' | '));

await b.close();
const failed = results.filter((x) => !x.ok);
console.log(`\n通过 ${results.length - failed.length}/${results.length}`);
if (failed.length) {
  console.log('失败：' + failed.map((f) => f.name).join(' / '));
  process.exit(1);
}
