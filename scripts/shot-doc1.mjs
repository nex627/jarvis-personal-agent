/**
 * 单证包 4 页验收（docs/142 P0 第二批）
 *   node scripts/shot-doc1.mjs
 * 产物：.shots/doc1/*.png
 *
 * 检查：列表 4 KPI / 6 筛选 / 9 列，点行进详情，详情 4 tab，新建页表单与规则命中，
 * 模板页 3 tab 与真实字典行数，全程无页面 JS 错误。
 */
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const root = process.cwd();
const LIVE = 'http://127.0.0.1:8787';
const OUT = path.join(root, '.shots', 'doc1');
const CHROME =
  process.env.CHROME ||
  'C:/Users/NEX/AppData/Local/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-win64/chrome-headless-shell.exe';

fs.mkdirSync(OUT, { recursive: true });

const KPI = ['单证包', '待完善', '缺单证', '已齐套'];
const FILTERS = ['全部', '待完善', '缺单证', '待送审', '已齐套', '逾期'];
const COLS = ['单证包', '订单 / 客户', '目的地', '贸易条款', '齐套', '负责人', '到期', '状态'];
const TABS = ['单证清单', '生成记录', '审核记录', '关联信息'];

const results = [];
const errors = [];
const check = (name, ok, extra = '') => {
  results.push({ name, ok, extra });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? ` — ${extra}` : ''}`);
};

(async () => {
  const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const login = await ctx.request.post(LIVE + '/api/auth/login', {
    data: { username: 'niuguangzu', password: 'Sanshi@2026' },
  });
  const sid = /happyclaw_session=([^;]+)/.exec(login.headers()['set-cookie'] || '')?.[1];
  if (!sid) {
    console.log('LOGIN FAILED', login.status());
    process.exit(1);
  }
  await ctx.addCookies([{ name: 'happyclaw_session', value: sid, domain: '127.0.0.1', path: '/' }]);

  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const t = m.text();
    const at = m.location()?.url ?? '';
    // 应用外壳会拉 /base-sdk/v1/my-orgs（401）与 /api/org/overview（403）：
    // 当前账号在这两个接口上没有权限，**未改动的 /erp/suppliers、/finance 同样报**
    // （2026-11-22 对照实测）。属于既有噪声，不计入本页验收。
    // 注意：console 文本本身不含 URL，必须看 location。
    if (/my-orgs|\/api\/org\/overview/.test(at)) return;
    if (/Failed to load resource/.test(t) && at) return;
    errors.push(`console: ${t.slice(0, 160)} @ ${at.replace(LIVE, '')}`);
  });

  // ── 1) 列表 ───────────────────────────────────────────────────────────────
  await page.goto(LIVE + '/documents', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2800);
  await page.screenshot({ path: path.join(OUT, '01-list.png'), fullPage: false });

  const body = await page.locator('main').innerText().catch(() => '');
  for (const k of KPI) check(`列表 KPI「${k}」`, body.includes(k));
  for (const f of FILTERS) check(`筛选「${f}」`, body.includes(f));

  const rowCount = await page.locator('main table tbody tr').count();
  if (rowCount > 0) {
    for (const c of COLS) check(`列头「${c}」`, body.includes(c));
    const headCount = await page.locator('main table thead th').count();
    check('表头 9 列', headCount === 9, `${headCount} 列`);
  } else {
    // 真实库：Odoo 侧没有已确认销售订单 → 表格不渲染，应是诚实空态而不是空表壳
    check(
      '空库显示诚实空态',
      /还没有已确认的销售订单|本地订单表为空/.test(body),
      '真实库 board.total=0',
    );
    console.log('INFO  真实库无单证包，列头/详情跳过（用 shot-doc1-mock.mjs 验版式）');
  }

  // ── 2) 点行进详情 ────────────────────────────────────────────────────────
  let detailOk = false;
  if (rowCount > 0) {
    await page.locator('main table tbody tr').first().click();
    await page.waitForTimeout(2600);
    const url = page.url().replace(LIVE, '');
    check('点击行进入详情', /^\/documents\/packages\/.+/.test(url), url);
    await page.screenshot({ path: path.join(OUT, '02-detail-docs.png'), fullPage: false });

    const dbody = await page.locator('main').innerText().catch(() => '');
    check('详情 hero 有包号', /DOC-/.test(dbody));
    for (const t of TABS) check(`详情页签「${t}」`, dbody.includes(t));
    check('详情有齐套进度', dbody.includes('齐套进度'));

    // 逐个页签点一遍
    for (const t of TABS.slice(1)) {
      await page.getByRole('button', { name: new RegExp(`^${t}`) }).first().click();
      await page.waitForTimeout(900);
      const tb = await page.locator('main').innerText().catch(() => '');
      check(`页签「${t}」可切换`, tb.length > 200);
      await page.screenshot({ path: path.join(OUT, `03-detail-${t}.png`) });
    }
    detailOk = true;
  }
  if (!detailOk) console.log('INFO  详情页跳过（列表为空，只在 mock 版验证）');

  // ── 3) 新建页 ────────────────────────────────────────────────────────────
  await page.goto(LIVE + '/documents/packages/new', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2600);
  await page.screenshot({ path: path.join(OUT, '04-new.png'), fullPage: false });
  const nbody = await page.locator('main').innerText().catch(() => '');
  if (nbody.includes('来源订单')) {
    for (const f of ['来源订单', '目的国', '贸易条款', '到期日', '单据语言', '必备单证']) {
      check(`新建页字段「${f}」`, nbody.includes(f));
    }
  } else {
    check(
      '新建页无订单时显示空态',
      nbody.includes('没有可用的销售订单'),
      '真实库无订单可选，表单不渲染（避免给一个选不出来的下拉）',
    );
  }
  check('新建页右栏规则命中', nbody.includes('规则命中'));

  // ── 4) 模板与规则 ────────────────────────────────────────────────────────
  await page.goto(LIVE + '/documents/templates', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2600);
  await page.screenshot({ path: path.join(OUT, '05-templates.png'), fullPage: false });
  const tbody = await page.locator('main').innerText().catch(() => '');
  for (const t of ['模板库', '单证规则', '变更记录']) check(`模板页签「${t}」`, tbody.includes(t));
  const tplRows = await page.locator('main table tbody tr').count();
  check('模板库有字典行', tplRows > 0, `${tplRows} 行`);

  await page.getByRole('button', { name: /^单证规则/ }).first().click();
  await page.waitForTimeout(900);
  await page.screenshot({ path: path.join(OUT, '06-rules.png') });
  const rRows = await page.locator('main table tbody tr').count();
  check('规则库有清单行', rRows > 0, `${rRows} 行`);

  await page.getByRole('button', { name: /^变更记录/ }).first().click();
  await page.waitForTimeout(700);
  await page.screenshot({ path: path.join(OUT, '07-versions.png') });

  // ── 5) 页内视图条互跳 ────────────────────────────────────────────────────
  await page.getByRole('button', { name: /^单证包$/ }).first().click();
  await page.waitForTimeout(1600);
  check('视图条跳回列表', page.url().endsWith('/documents'), page.url().replace(LIVE, ''));

  check('无页面 JS 报错', errors.length === 0, errors.slice(0, 3).join(' | '));

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} 通过`);
  if (errors.length) console.log('ERRORS:\n' + errors.join('\n'));
  await browser.close();
  process.exit(failed.length ? 1 : 0);
})();
