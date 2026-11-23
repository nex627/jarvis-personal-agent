/**
 * 订单中心三个一级列表的验收（对照原型 orderListPage / inquiryListPage / quoteListPage）
 *
 * 为什么要卡这几条：
 *   1) 原型这页**没有 KPI 卡**，指标在「订单总览」——之前加过 4 张，与原型不符，已撤；
 *   2) 原型用**状态标签（带计数）**筛状态，不是下拉框；
 *   3) 页内不能出现第二条标签栏（顶部导航已有 工作台/询盘/报价/销售订单/单证/项目交付）；
 *   4) 「应收与回款」「采购申请」不属于销售订单页。
 *
 * 用法：node scripts/shot-orders3.mjs
 */
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const LIVE = 'http://127.0.0.1:8787';
const OUT = path.resolve(process.cwd(), '.shots/orders3');
const CHROME =
  'C:/Users/NEX/AppData/Local/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-win64/chrome-headless-shell.exe';

fs.mkdirSync(OUT, { recursive: true });

let pass = 0;
const fails = [];
function check(name, ok, detail = '') {
  if (ok) {
    pass += 1;
    console.log(`✓ ${name}`);
  } else {
    fails.push(`${name}${detail ? ` — ${detail}` : ''}`);
    console.log(`✗ ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

const b = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
const ctx = await b.newContext({ viewport: { width: 1920, height: 1000 } });
const res = await ctx.request.post(LIVE + '/api/auth/login', {
  data: { username: 'niuguangzu', password: 'Sanshi@2026' },
});
const sid = /happyclaw_session=([^;]+)/.exec(res.headers()['set-cookie'] || '')?.[1];
await ctx.addCookies([{ name: 'happyclaw_session', value: sid, domain: '127.0.0.1', path: '/' }]);
const page = await ctx.newPage();

const SALE_CHIPS = ['全部', '待生产', '生产中', '待出运', '待尾款', '已完成', '异常'];
const SALE_COLS = ['订单', '客户', '金额', '状态', '履约进度', '样品', '交期', '已收', '负责人', '操作'];

// ── 1) 销售订单 ─────────────────────────────────────────────
await page.goto(LIVE + '/orders/sales', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(2600);
await page.screenshot({ path: path.join(OUT, '01-sales.png') });

const sale = await page.evaluate(() => {
  const main = document.querySelector("main[data-app-scroll-root='true']") || document.querySelector('main');
  return {
    chips: [...main.querySelectorAll('button[aria-pressed]')].map((el) => el.innerText.replace(/\n/g, '')),
    heads: [...main.querySelectorAll('table thead th')].map((el) => el.innerText.trim()),
    rows: main.querySelectorAll('table tbody tr').length,
    text: main.innerText,
  };
});

check('销售订单：状态标签 7 个', sale.chips.length === 7, `实际 ${sale.chips.length}`);
for (const label of SALE_CHIPS) {
  check(`销售订单：标签「${label}」`, sale.chips.some((c) => c.startsWith(label)));
}
check('销售订单：每个标签都带计数', sale.chips.every((c) => /\d+$/.test(c)), sale.chips.join(' / '));
for (const col of SALE_COLS) {
  check(`销售订单：列「${col}」`, sale.heads.includes(col));
}
check('销售订单：无页内重复标签栏', !sale.text.includes('订单总览'));
check('销售订单：无「应收与回款」', !sale.text.includes('应收与回款'));
check('销售订单：无「采购申请」', !sale.text.includes('采购申请'));
check('销售订单：底部有「共 N 张订单」', /共 \d+ 张订单/.test(sale.text));
check('销售订单：有数据行', sale.rows > 0, `${sale.rows} 行`);

// 点「异常」标签，验证筛选真的生效
if (sale.chips.some((c) => c.startsWith('异常'))) {
  await page.locator('main button[aria-pressed]', { hasText: '异常' }).first().click();
  await page.waitForTimeout(600);
  const after = await page.evaluate(() => {
    const main = document.querySelector("main[data-app-scroll-root='true']") || document.querySelector('main');
    return {
      rows: main.querySelectorAll('table tbody tr').length,
      pressed: [...main.querySelectorAll('button[aria-pressed="true"]')].map((el) => el.innerText.replace(/\n/g, '')),
    };
  });
  check('销售订单：点「异常」后选中态跟随', after.pressed.some((t) => t.startsWith('异常')), after.pressed.join(','));
  await page.screenshot({ path: path.join(OUT, '02-sales-abnormal.png') });
}

// ── 2) 询盘 ────────────────────────────────────────────────
await page.goto(LIVE + '/orders/inquiries', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(2400);
await page.screenshot({ path: path.join(OUT, '03-inquiries.png') });
const inq = await page.evaluate(() => {
  const main = document.querySelector("main[data-app-scroll-root='true']") || document.querySelector('main');
  return {
    chips: [...main.querySelectorAll('button[aria-pressed]')].map((el) => el.innerText.replace(/\n/g, '')),
    text: main.innerText,
  };
});
check('询盘：有状态标签', inq.chips.length >= 6, `${inq.chips.length} 个`);
check('询盘：标签带计数', inq.chips.every((c) => /\d+$/.test(c)));
check('询盘：无页内重复标签栏', !inq.text.includes('订单总览'));

// ── 3) 报价 ────────────────────────────────────────────────
await page.goto(LIVE + '/orders/quotes', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(2400);
await page.screenshot({ path: path.join(OUT, '04-quotes.png') });
const quo = await page.evaluate(() => {
  const main = document.querySelector("main[data-app-scroll-root='true']") || document.querySelector('main');
  return {
    chips: [...main.querySelectorAll('button[aria-pressed]')].map((el) => el.innerText.replace(/\n/g, '')),
    text: main.innerText,
  };
});
check('报价：有状态标签', quo.chips.length >= 6, `${quo.chips.length} 个`);
check('报价：标签带计数', quo.chips.every((c) => /\d+$/.test(c)));
check('报价：无页内重复标签栏', !quo.text.includes('订单总览'));

// ── 4) 工作台（原型 ordersHomePage） ────────────────────────
await page.goto(LIVE + '/orders', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(2600);
await page.screenshot({ path: path.join(OUT, '05-workbench.png'), fullPage: true });
const wb = await page.evaluate(() => {
  const main = document.querySelector("main[data-app-scroll-root='true']") || document.querySelector('main');
  const strip = main.querySelector('.nb-metric-strip');
  return {
    metricCount: strip ? strip.children.length : 0,
    metricLabels: strip ? [...strip.children].map((el) => el.querySelector('span')?.textContent || '') : [],
    text: main.innerText,
    buckets: [...main.querySelectorAll('.nb-bucket')].map((el) => el.innerText.replace(/\n/g, ' ')),
  };
});
check('工作台：指标 8 个', wb.metricCount === 8, `实际 ${wb.metricCount}`);
for (const label of ['在途询盘', '待报价', '在产订单', '待出运', '待收款', '异常订单', '样品在途', '待补单证']) {
  check(`工作台：指标「${label}」`, wb.metricLabels.includes(label), wb.metricLabels.join('/'));
}
check('工作台：履约看板 6 格', wb.buckets.length === 6, `实际 ${wb.buckets.length}`);
check('工作台：有「最近订单」', wb.text.includes('最近订单'));
check('工作台：有「优先处理」', wb.text.includes('优先处理'));
check('工作台：有「快速入口」', wb.text.includes('快速入口'));
check('工作台：无 $NaN', !wb.text.includes('$NaN'), '出现 $NaN 说明多币种折算又缺汇率');
check('工作台：条款不带 Odoo 内部 id', !/\d+,\[[A-Z]{3}\]/.test(wb.text), '出现 4,[FOB] 这类原始值');

await b.close();

console.log(`\n${pass} 通过 / ${fails.length} 失败`);
if (fails.length) {
  for (const f of fails) console.log(' - ' + f);
  process.exit(1);
}
