/**
 * 询价协作（`/erp/collabs`）验收 —— 对齐原型 `collabListPage`
 *
 * 这一页是「原型有、我们完全没做」的补课页，所以验收重点是**不许用假数据把版式填满**：
 *   1. 采购与库存板块里「询价协作」标签存在、排在「总览」之后（原型顺序）；
 *   2. 4 格 KPI 取自询盘真实状态，不写死；
 *   3. 10 列表头与原型一字不差（少一列就是裁原型）；
 *   4. 「方案」只能显示「待采购」—— 没有采购方案模型，编「N 个方案」就是造假；
 *   5. 「要求交期」「采购」列必须是 `—`，不许拿 valid_until 或询盘负责人冒充；
 *   6. 页面上必须写明「采购方案/供应商/采购成本尚未建模」。
 *
 * 走真实接口，不 mock。
 */
import { chromium } from 'playwright';
import fs from 'node:fs';

const LIVE = 'http://127.0.0.1:8787';
const OUT = '.shots/collab';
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
const login = await ctx.request.post(LIVE + '/api/auth/login', {
  data: { username: 'niuguangzu', password: 'Sanshi@2026' },
});
const sid = /happyclaw_session=([^;]+)/.exec(login.headers()['set-cookie'] || '')?.[1];
await ctx.addCookies([{ name: 'happyclaw_session', value: sid, domain: '127.0.0.1', path: '/' }]);

const page = await ctx.newPage();
const errors = [];
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(m.text());
});
page.on('pageerror', (e) => errors.push(String(e)));

/* ---- 接口先算一遍期望值，页面数字必须对得上 ---- */
const inqRes = await ctx.request.get(LIVE + '/api/business/inquiries?limit=200');
const inq = await inqRes.json();
const list = inq.inquiries || [];
const stageOf = (s) =>
  ['新建', '已分配', '跟进中'].includes(s)
    ? '待报价'
    : s === '已报价'
      ? '待确认'
      : s === '已转订单'
        ? '已完成'
        : null;
const expect = { all: list.length, 待报价: 0, 待确认: 0, 已完成: 0 };
for (const q of list) {
  const s = stageOf(q.status);
  if (s) expect[s] += 1;
}
check('接口：询盘可用', inqRes.status() === 200, `${list.length} 条`);
check(
  '接口：至少有一条可进漏斗的询盘（否则本页验收无意义）',
  expect.待报价 + expect.待确认 + expect.已完成 > 0,
  JSON.stringify(expect),
);

/* ---- 页面 ---- */
await page.goto(LIVE + '/erp/collabs', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(3500);

check('路由：/erp/collabs 不被兜底跳走', page.url().includes('/erp/collabs'), page.url());

const navText = await page.evaluate(() => {
  const nav = document.querySelector('nav[aria-label="业务经营板块导航"]');
  return nav ? nav.innerText.replace(/\s+/g, ' ') : '';
});
const navLinks = await page.evaluate(() => {
  const nav = document.querySelector('nav[aria-label="业务经营板块导航"]');
  if (!nav) return [];
  return [...nav.querySelectorAll('a')].map((a) => `${a.innerText.trim()}=${a.getAttribute('href')}`);
});
check('导航：板块是「采购与库存」', navText.includes('采购与库存'), navText.slice(0, 40));
const collabIdx = navLinks.findIndex((x) => x.includes('/erp/collabs'));
const dashIdx = navLinks.findIndex((x) => x.endsWith('=/erp') || x.includes('总览=/erp'));
check('导航：有「询价协作」标签', collabIdx >= 0, navLinks.join(' | '));
check(
  '导航：位置照原型（总览之后、供应商之前）',
  collabIdx === dashIdx + 1,
  `总览@${dashIdx} 协作@${collabIdx}`,
);
check(
  '导航：标签数 7 项（原型 7 项，一项没裁）',
  navLinks.length === 7,
  `${navLinks.length} 项`,
);
check(
  '导航：当前标签高亮',
  await page.evaluate(() => {
    const a = [...document.querySelectorAll('nav[aria-label="业务经营板块导航"] a')].find((x) =>
      x.getAttribute('href') === '/erp/collabs',
    );
    return a?.getAttribute('aria-current') === 'page';
  }),
);

const text = await page.evaluate(() => document.body.innerText);

/* KPI 4 格：标题取自原型，数字取自询盘 */
for (const label of ['待采购报价', '待销售确认', '已完成', '成本隔离']) {
  check(`KPI：有「${label}」`, text.includes(label));
}
check(
  'KPI：待采购报价 = 询盘中未报价的条数（不是写死的 0）',
  new RegExp(`待采购报价\\s*\\n?\\s*${expect.待报价}\\b`).test(text),
  `期望 ${expect.待报价}`,
);
check(
  'KPI：待销售确认 = 已报价条数',
  new RegExp(`待销售确认\\s*\\n?\\s*${expect.待确认}\\b`).test(text),
  `期望 ${expect.待确认}`,
);
check(
  'KPI：已完成 = 已转订单条数',
  new RegExp(`已完成\\s*\\n?\\s*${expect.已完成}\\b`).test(text),
  `期望 ${expect.已完成}`,
);

/* 10 列表头（原型 collabListPage） */
const heads = await page.evaluate(() => {
  const t = document.querySelector('table');
  return t ? [...t.querySelectorAll('thead th')].map((th) => th.innerText.trim()) : [];
});
const WANT = ['协作单', '客户', '需求', '目标售价', '要求交期', '方案', '销售', '采购', '状态', ''];
check(
  '表格：10 列表头与原型一字不差',
  heads.length === WANT.length && WANT.every((w, i) => heads[i] === w),
  heads.join(' | '),
);

/* 视图标签 4 档带计数 */
for (const t of ['全部', '待报价', '待确认', '已完成']) {
  check(`视图标签：有「${t}」`, text.includes(t));
}
check(
  '视图标签：全部档计数 = 询盘总数',
  new RegExp(`全部\\s*${expect.all}\\b`).test(text),
  `期望 ${expect.all}`,
);

/* 不许编造的三处 */
if (list.length > 0) {
  check('方案列：只写「待采购」，不编「N 个方案」', text.includes('待采购') && !/\d+ 个方案/.test(text));
  const dashes = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('tbody tr')];
    return rows.map((tr) => [...tr.querySelectorAll('td')].map((td) => td.innerText.trim()));
  });
  const badDelivery = dashes.filter((c) => c[4] && c[4] !== '—');
  const badBuyer = dashes.filter((c) => c[7] && c[7] !== '—');
  check('要求交期列：一律 —（询盘没这个字段）', badDelivery.length === 0, JSON.stringify(badDelivery.slice(0, 2)));
  check('采购列：一律 —（没有采购负责人字段）', badBuyer.length === 0, JSON.stringify(badBuyer.slice(0, 2)));
  check(
    '行数 = 询盘数（不增不减）',
    dashes.length === expect.all,
    `${dashes.length} vs ${expect.all}`,
  );
} else {
  check('空库时给空态而不是空表', text.includes('还没有询价协作'));
}

/* 口径说明必须写在页面上 */
check('口径：写明采购方案/供应商/采购成本尚未建模', text.includes('尚未建模'));
check('口径：说明数据取自询盘', text.includes('数据取') || text.includes('按询盘派生'));
check('表脚：给条数与被隐藏的成本层', /条协作单 · 当前范围 \d+ 条/.test(text) && text.includes('成本已隐藏'));

/* 打开入口跳询盘详情 */
if (list.length > 0) {
  const firstOpen = page.locator('tbody tr a', { hasText: '打开' }).first();
  const href = await firstOpen.getAttribute('href');
  check('入口：打开跳询盘详情（不造第二份详情页）', /\/orders\/inquiries\/.+/.test(href || ''), href || '');
  await firstOpen.click();
  await page.waitForTimeout(2500);
  check('入口：确实进了询盘详情', page.url().includes('/orders/inquiries/'), page.url());
  await page.goBack();
  await page.waitForTimeout(2000);
}

await page.screenshot({ path: `${OUT}/01-collabs.png`, fullPage: true });

const realErrors = errors.filter((e) => !/401|403|Unauthorized|Forbidden|favicon|net::ERR_/i.test(e));
check('console 干净', realErrors.length === 0, realErrors.slice(0, 2).join(' | '));

await b.close();
const failed = results.filter((x) => !x.ok);
console.log(`\n通过 ${results.length - failed.length}/${results.length}`);
if (failed.length) {
  console.log('失败：' + failed.map((f) => f.name).join(' / '));
  process.exit(1);
}
