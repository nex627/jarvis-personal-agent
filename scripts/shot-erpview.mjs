/**
 * 采购与库存一级页样式验收（docs/145 §2.0 #4「先占位」）
 *   node scripts/shot-erpview.mjs
 * 核对：
 *   - 采购管理 orders：9 列 + 6 档状态标签（带计数），关联销售订单占位、到货进度真值
 *   - 采购计划：10 列（含负责人占位）
 *   - 到货入库：9 列（含负责人占位）
 * 产物：.shots/erpview/*.png
 */
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const root = process.cwd();
const LIVE = 'http://127.0.0.1:8787';
const OUT = path.join(root, '.shots', 'erpview');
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
  {
    path: '/erp/purchases', name: '01-orders',
    cols: ['采购单', '供应商', '关联销售订单', '采购金额', '下单日', '预计到货', '到货进度', '状态', '操作'],
    chips: ['全部', '待审批', '待到货', '部分到货', '已完成', '已取消'],
  },
  {
    path: '/erp/purchases/plan', name: '02-plan',
    cols: ['需求来源', '用途', '物料', '需求数量', '已下单', '已到货', '缺口', '需要日期', '负责人', '状态', '操作'],
  },
  {
    path: '/erp/purchases/receipts', name: '03-receipts',
    cols: ['采购单 / 供应商', '物料', '订购数量', '已到货', '待收', '预计到货', '负责人', '状态', '操作'],
  },
];

(async () => {
  const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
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
    const headers = await page.locator('table thead th').allInnerTexts();
    const headStr = headers.map((h) => h.replace(/\s+/g, ' ').trim()).join('|');
    console.log('  表头:', headStr);
    for (const c of p.cols) ok(`列「${c}」`, headStr.includes(c), `实际=${headStr}`);

    // 首行单元格数 == 表头数
    const rowCount = await page.locator('table tbody tr').count();
    if (rowCount > 0) {
      const cells = await page.locator('table tbody tr').first().locator('td').count();
      ok(`首行 td=${headers.length}（与表头一致）`, cells === headers.length, `实际=${cells}`);
    } else {
      console.log('  (真实库该视图无数据行，跳过 td 数校验)');
    }

    if (p.chips) {
      const chipText = await page.locator('button[aria-pressed]').allInnerTexts().catch(() => []);
      const chipStr = chipText.join('|');
      console.log('  状态标签:', chipStr);
      for (const c of p.chips) ok(`标签「${c}」`, chipStr.includes(c));
      // 点「待到货」看是否切换（行数可能变，不强制，只验 aria-pressed 切换）
      const target = page.locator('button[aria-pressed]').filter({ hasText: '待到货' }).first();
      if (await target.count()) {
        await target.click();
        await page.waitForTimeout(400);
        ok('点标签后 aria-pressed=true', await target.getAttribute('aria-pressed') === 'true');
        // 切回全部
        await page.locator('button[aria-pressed]').filter({ hasText: '全部' }).first().click();
        await page.waitForTimeout(300);
      }
    }

    await page.screenshot({ path: path.join(OUT, `${p.name}.png`), fullPage: false });
    ok('无 JS 错误', errors.length === 0, errors.slice(0, 3).join(' / '));
    await page.close();
  }

  await browser.close();
  console.log(`\n结果: ${pass} 通过 / ${fail} 失败`);
  process.exit(fail ? 1 : 0);
})();
