/**
 * 采购与库存四页占位列验收（docs/145 §2.0 #4 续）
 *   node scripts/shot-erpview2.mjs
 * 供应商 9 列 / 库存 10 列 / 生产工单 10 列 / 产品与价格 11 列
 * 产物：.shots/erpview2/*.png
 */
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const root = process.cwd();
const LIVE = 'http://127.0.0.1:8787';
const OUT = path.join(root, '.shots', 'erpview2');
const CHROME =
  process.env.CHROME ||
  'C:/Users/NEX/AppData/Local/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-win64/chrome-headless-shell.exe';

fs.mkdirSync(OUT, { recursive: true });
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ✔ ${name}`); }
  else { fail++; console.log(`  ✘ ${name} ${extra}`); }
};

const PAGES = [
  { path: '/erp/suppliers', name: '01-suppliers', cols: ['供应商', '品类', '等级', '准入状态', '准时率', '来料合格率', '待付余额', '负责人', '操作'], chips: ['全部等级', 'A 级供应商', 'B 级供应商'] },
  { path: '/erp/stock', name: '02-stock', cols: ['产品', '仓库', '批次', '在库', '已分配', '可用', '安全库存', '库龄', '状态', '操作'], chips: ['全部仓库', '主仓库', '在途'] },
  { path: '/erp/manufacturing', name: '03-mfg', cols: ['工单', '产品', '数量', '关联订单', '物料', '进度', '交期', '负责人', '状态', '操作'], chips: ['全部工单', '待开工', '生产中', '待质检', '已完工'] },
  { path: '/erp/products', name: '04-products', cols: ['产品', 'SKU', '主供应商', '采购价', '外销报价', '包装 / 尺寸', 'MOQ / 交期', '价格有效期', '可用库存', '价格数', '操作'], chips: ['全部品类', '法兰', '管件', '包装', '机加工件'] },
];

(async () => {
  const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 1700, height: 1000 } });
  const login = await ctx.request.post(LIVE + '/api/auth/login', {
    data: { username: 'niuguangzu', password: 'Sanshi@2026' },
  });
  const sid = /happyclaw_session=([^;]+)/.exec(login.headers()['set-cookie'] || '')?.[1];
  if (!sid) { console.log('LOGIN FAILED', login.status()); process.exit(1); }
  await ctx.addCookies([{ name: 'happyclaw_session', value: sid, domain: '127.0.0.1', path: '/' }]);

  for (const p of PAGES) {
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error' && !/401|403|my-orgs|org\/overview/.test(m.text())) errors.push(m.text()); });
    await page.goto(LIVE + p.path, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(3200);

    console.log(`\n== ${p.path} ==`);
    // 取第一张表的表头（有些页有流水表等多张表）
    const headers = await page.locator('table thead th').first().allInnerTexts().catch(() => []);
    // allInnerTexts 跨所有表，改用第一张表的 tr
    const firstHead = await page.locator('table').first().locator('thead th').allInnerTexts();
    const headStr = firstHead.map((h) => h.replace(/\s+/g, ' ').trim()).join('|');
    console.log('  表头:', headStr);
    for (const c of p.cols) ok(`列「${c}」`, headStr.includes(c), `实际=${headStr}`);
    ok(`列数=${p.cols.length}`, firstHead.length === p.cols.length, `实际=${firstHead.length}`);

    const rowCount = await page.locator('table').first().locator('tbody tr').count();
    if (rowCount > 0 && !String(await page.locator('table').first().locator('tbody tr').first().innerText()).includes('加载中')) {
      const cells = await page.locator('table').first().locator('tbody tr').first().locator('td').count();
      ok(`首行 td=${firstHead.length}`, cells === firstHead.length, `实际=${cells}`);
      const firstRow = (await page.locator('table').first().locator('tbody tr').first().innerText()).replace(/\s+/g, ' ');
      console.log('  首行:', firstRow.slice(0, 220));
    } else {
      console.log('  (无数据行，跳过 td 数校验)');
    }

    // 标签（aria-pressed 的按钮，取全部）
    const chipText = await page.locator('button[aria-pressed]').allInnerTexts().catch(() => []);
    const chipStr = chipText.join('|');
    console.log('  标签:', chipStr.slice(0, 200));
    for (const c of p.chips) ok(`标签「${c}」`, chipStr.includes(c));

    await page.screenshot({ path: path.join(OUT, `${p.name}.png`), fullPage: false });
    ok('无 JS 错误', errors.length === 0, errors.slice(0, 3).join(' / '));
    await page.close();
  }

  await browser.close();
  console.log(`\n结果: ${pass} 通过 / ${fail} 失败`);
  process.exit(fail ? 1 : 0);
})();
