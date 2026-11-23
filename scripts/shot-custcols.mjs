/**
 * 客户列表 13 列占位验收（docs/145 §2.0 #3「先占位」）
 *   node scripts/shot-custcols.mjs
 * 核对：原型 13 列一列不裁；缺字段列显示 —；email 真值照填；等级筛选占位可点。
 * 产物：.shots/custcols/*.png
 */
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const root = process.cwd();
const LIVE = 'http://127.0.0.1:8787';
const OUT = path.join(root, '.shots', 'custcols');
const CHROME =
  process.env.CHROME ||
  'C:/Users/NEX/AppData/Local/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-win64/chrome-headless-shell.exe';

fs.mkdirSync(OUT, { recursive: true });

let pass = 0;
let fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ✔ ${name}`); }
  else { fail++; console.log(`  ✘ ${name} ${extra}`); }
};

// 原型 13 列（含最左 checkbox 与最右操作），展示给人的列名
const PROTO_COLUMNS = ['客户', '等级', '阶段', '意向 / 概率', 'AI 评分', '来源', '邮箱 / 微信', '国家 / 地区', '负责人', '最近跟进 / 下次', '商机金额 / 加权', '操作'];

(async () => {
  const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
  const login = await ctx.request.post(LIVE + '/api/auth/login', {
    data: { username: 'niuguangzu', password: 'Sanshi@2026' },
  });
  const sid = /happyclaw_session=([^;]+)/.exec(login.headers()['set-cookie'] || '')?.[1];
  if (!sid) { console.log('LOGIN FAILED', login.status()); process.exit(1); }
  await ctx.addCookies([{ name: 'happyclaw_session', value: sid, domain: '127.0.0.1', path: '/' }]);

  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/401|403|my-orgs|org\/overview/.test(m.text())) errors.push(m.text()); });
  await page.goto(LIVE + '/crm/customers', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(3500);

  console.log('== 客户列表 13 列 ==');
  // 表头列（真实数据下应渲染 13 列，管理员含 checkbox）
  const headers = await page.locator('table thead th').allInnerTexts();
  console.log('  表头:', headers.map((h) => h.replace(/\s+/g, ' ').trim()).join(' | '));
  const headStr = headers.join('|');
  for (const c of PROTO_COLUMNS) ok(`列「${c}」存在`, headStr.includes(c));

  // 首行单元格数 == 表头数
  const headN = headers.length;
  const firstRowCells = await page.locator('table tbody tr').first().locator('td').count();
  ok(`首行单元格数=${headN}（与表头一致）`, firstRowCells === headN, `实际=${firstRowCells}`);

  // 占位列：等级/AI评分/微信/最近 — 首行应含 —
  const firstRowText = (await page.locator('table tbody tr').first().innerText()).replace(/\s+/g, ' ');
  console.log('  首行:', firstRowText.slice(0, 260));
  ok('等级列占位 —', /—/.test(firstRowText));
  ok('AI 评分列占位 —', /—/.test(firstRowText));
  ok('微信占位', firstRowText.includes('微信'));
  ok('最近跟进占位', firstRowText.includes('最近'));

  // 等级筛选：占位下拉可点，点 A 级只 toast、不改变
  const lvl = page.locator('#crm-level-filter');
  ok('等级筛选下拉存在', await lvl.count() === 1);
  if (await lvl.count()) {
    const before = await page.locator('table tbody tr').count();
    await lvl.selectOption('A');
    await page.waitForTimeout(600);
    const after = await page.locator('table tbody tr').count();
    ok('选 A 级不改变行数（占位不筛）', before === after, `${before}->${after}`);
    ok('选 A 级保持 all', await lvl.inputValue() === 'all');
    const toast = await page.locator('[data-sonner-toast], [role="status"]').allInnerTexts().catch(() => []);
    ok('toast 提示未接入', toast.join(' ').includes('未接入') || JSON.stringify(toast).includes('未接入'), toast.join(' / '));
  }

  await page.screenshot({ path: path.join(OUT, 'customers-13cols.png'), fullPage: false });

  console.log('== JS 错误 ==');
  ok('无 JS 错误', errors.length === 0, errors.slice(0, 3).join(' / '));

  await browser.close();
  console.log(`\n结果: ${pass} 通过 / ${fail} 失败`);
  process.exit(fail ? 1 : 0);
})();
