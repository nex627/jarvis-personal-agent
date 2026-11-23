// 验收：项目列表原型 9 列表格 + 邮件营销活动 8 列表格（docs/145 §2.0 #7/#8，老牛 11-23 拍板）
import { chromium } from 'playwright';
import fs from 'node:fs';

const LIVE = 'http://127.0.0.1:8787';
const OUT = '.shots/projmail';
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
function check(name, ok, detail = '') {
  if (ok) { pass++; console.log(`  PASS ${name}`); }
  else { fail++; console.log(`  FAIL ${name} ${detail}`); }
}

// ---------- 1. 项目列表 ----------
{
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/401|403|my-orgs|org\/overview/.test(m.text())) errors.push(m.text());
  });
  // 真实库可能 0 项目 → 注入 1 条样例，验证 9 列 + 工作台展开（不影响其它页）
  await page.route('**/api/business/projects*', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        projects: [{
          id: 'prj-demo-1', name: '原型对齐验证项目', customer_id: 'c1', customer_name: '验证客户',
          owner_user_id: 'u1', owner_name: '牛工', owner_person: '牛工', stage: '实施交付',
          status: '进行中', plan_start: '2026-11-01', plan_end: '2026-12-31',
          deliverables: '交付一批设备', acceptance_milestones: '客户签字验收', risk_notes: '',
          task_list: ['任务A'], proposal_ids: [], attachments: [], is_demo: false,
          todo_total: 4, todo_open: 1, created_at: '2026-11-01', updated_at: '2026-11-23',
        }],
      }),
    }),
  );
  await page.goto(`${LIVE}/projects`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(3200);

  console.log('=== /projects ===');
  const heads = (await page.locator('table thead th').allInnerTexts()).map((s) => s.trim());
  console.log('  heads:', heads.join(' | '));
  const expect = ['项目', '客户 / 订单', '阶段', '健康度', '进度', '计划结束', '负责人', '验收', '操作'];
  check('9 列表头齐全', expect.every((h) => heads.includes(h)), `实际 ${heads.join('|')}`);
  check('表头顺序对齐原型', heads.slice(0, 9).join('|') === expect.join('|'), heads.join('|'));
  check('无多余 KPI 卡（一级页）', (await page.locator('.kpi-grid, [data-kpi]').count()) === 0);

  const chips = (await page.locator('button[aria-pressed]').allInnerTexts()).map((s) => s.trim());
  console.log('  chips:', chips.join(' | '));
  for (const label of ['全部项目', '启动', '计划中', '实施中', '验收中', '已完成']) {
    check(`阶段标签「${label}」`, chips.some((c) => c.startsWith(label)), chips.join('|'));
  }

  const rows = await page.locator('table tbody tr').count();
  console.log('  tbody rows:', rows);
  if (rows > 0) {
    const firstRow = await page.locator('table tbody tr').first().innerText();
    console.log('  first row:', firstRow.replace(/\n/g, ' / ').slice(0, 200));
    const btn = page.getByRole('button', { name: /工作台/ }).first();
    check('行尾有「工作台」按钮', await btn.count() > 0);
    if (await btn.count() > 0) {
      await btn.click();
      await page.waitForTimeout(600);
      const expanded = await page.locator('table tbody tr').count();
      check('工作台可展开详情行', expanded > rows, `${rows} -> ${expanded}`);
      const detail = await page.locator('table tbody tr').nth(1).innerText().catch(() => '');
      check('详情行保留原卡片能力（实施计划/交付文档）',
        /实施计划/.test(detail) && /交付文档/.test(detail), detail.slice(0, 200));
    }
    // 占位列
    check('健康度占位 —', /—/.test(firstRow));
  }
  check('无页面运行时错误', errors.length === 0, errors.slice(0, 3).join(' | '));
  await page.screenshot({ path: `${OUT}/01-projects.png`, fullPage: false });
  await page.close();
}

// ---------- 2. 邮件营销 ----------
{
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/401|403|my-orgs|org\/overview/.test(m.text())) errors.push(m.text());
  });
  await page.goto(`${LIVE}/email-business`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(3000);

  // neo 皮肤下需点「营销活动」区域
  const tab = page.getByText('营销活动', { exact: true }).first();
  if (await tab.count() > 0) {
    await tab.click();
    await page.waitForTimeout(1200);
  }
  console.log('=== /email (营销活动) ===');
  const table = page.locator('section[data-mail-campaign-table]');
  check('活动表格区块存在', await table.count() > 0);
  const heads = (await table.locator('thead th').allInnerTexts()).map((s) => s.trim());
  console.log('  heads:', heads.join(' | '));
  const expect = ['活动', '分组 / 收件人', '状态', '发送时间', '打开率', '回复率', '负责人', '操作'];
  check('8 列表头齐全', expect.every((h) => heads.includes(h)), heads.join('|'));
  check('表头顺序对齐原型', heads.join('|') === expect.join('|'), heads.join('|'));

  const chips = (await table.locator('button[aria-pressed]').allInnerTexts()).map((s) => s.trim());
  console.log('  chips:', chips.join(' | '));
  for (const label of ['全部', '待审批', '已排期', '发送中', '已发送', '草稿', '已暂停']) {
    check(`活动状态标签「${label}」`, chips.some((c) => c.startsWith(label)), chips.join('|'));
  }
  // 外发记录整块保留
  const outer = await page.locator('section#mail-campaigns table thead th').allInnerTexts().catch(() => []);
  console.log('  outer heads:', outer.join(' | '));
  check('原外发记录表格保留（能力不裁）', outer.includes('时间') && outer.includes('邮件主题'), outer.join('|'));
  check('无页面运行时错误', errors.length === 0, errors.slice(0, 3).join(' | '));
  await page.screenshot({ path: `${OUT}/02-email-campaigns.png`, fullPage: false });
  await page.close();
}

console.log(`\nTOTAL ${pass}/${pass + fail} passed`);
await browser.close();
process.exit(fail ? 1 : 0);
