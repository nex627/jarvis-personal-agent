/**
 * 单证包 4 页验收 · 有数据版（docs/142 P0 第二批）
 *   node scripts/shot-doc1-mock.mjs
 * 产物：.shots/doc1-mock/*.png
 *
 * 真实库里 Odoo 侧没有已确认销售订单（board.total = 0），列表只能是空态，
 * 版式验证不出来。这里用 page.route 注入 6 个包，覆盖全部 5 种状态：
 *   缺单证 / 逾期 / 待完善 / 已齐套 / 待送审 + 规则未命中（required 为空）
 * 只拦接口，不改后端、不改库。
 */
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const root = process.cwd();
const LIVE = 'http://127.0.0.1:8787';
const OUT = path.join(root, '.shots', 'doc1-mock');
const CHROME =
  process.env.CHROME ||
  'C:/Users/NEX/AppData/Local/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-win64/chrome-headless-shell.exe';

fs.mkdirSync(OUT, { recursive: true });

const TERM_5 = ['commercial_invoice', 'packing_list', 'bill_of_lading', 'certificate_of_origin', 'insurance_policy'];
const TYPES = [
  ['commercial_invoice', '商业发票'],
  ['packing_list', '装箱单'],
  ['bill_of_lading', '提单 B/L'],
  ['certificate_of_origin', '原产地证 CO'],
  ['insurance_policy', '保险单'],
];

const mk = (no, customer, dest, term, amount, required, issued, ship) => ({
  order_id: `mock:${no}`,
  order_no: no,
  customer_name: customer,
  destination: dest,
  delivery_term: term,
  ship_date: ship,
  currency: 'USD',
  total_amount: amount,
  order_status: '已确认',
  score: required.length ? Math.round((issued.length / required.length) * 100) : 0,
  required,
  issued,
  missing: required.filter((c) => !issued.includes(c)),
  checklist_names: ['FOB 默认清单'],
  issues:
    required.length && required.length - issued.length >= 2
      ? [{ type: 'missing', severity: 'severe', message: `缺 ${required.length - issued.length} 份必备单证` }]
      : [],
});

const BOARD = [
  // 缺单证：5 必备、只发 2
  mk('SO-2026-0101', 'Hansa Werkstoff GmbH', '德国 · Hamburg', 'CIF Hamburg', 186400, TERM_5, TERM_5.slice(0, 2), '2026-12-20'),
  // 逾期：5 必备、发 4、船期已过
  mk('SO-2026-0102', '锐达国际物流', '越南 · Haiphong', 'FOB Ningbo', 72400, TERM_5, TERM_5.slice(0, 4), '2026-11-10'),
  // 待完善：缺 1 份、船期未到
  mk('SO-2026-0103', '苏州恒力精密', '日本 · Osaka', 'FOB Shanghai', 214800, TERM_5, TERM_5.slice(0, 4), '2026-12-28'),
  // 已齐套
  mk('SO-2026-0104', 'Nordic Marine AS', '挪威 · Oslo', 'CIF Rotterdam', 339600, TERM_5, TERM_5, '2026-12-05'),
  // 待送审：由 documents 里的 pending_review 触发
  mk('SO-2026-0105', 'Tecno Impianti S.r.l.', '意大利 · Genova', 'FOB Ningbo', 98100, TERM_5, TERM_5.slice(0, 3), '2026-12-15'),
  // 规则未命中：required 为空
  mk('SO-2026-0106', '厦门海丝贸易', '待确认', '', 45000, [], [], '2026-12-30'),
];

/** 文档明细：给 105 两份待审，给 104 一份已签发（供详情页 4 个页签渲染） */
const DOCS = [];
let seq = 1;
for (const o of BOARD) {
  for (const code of o.issued) {
    DOCS.push({
      id: `DOC-${seq++}`,
      order_id: o.order_id,
      doc_type: code,
      doc_type_name: TYPES.find((t) => t[0] === code)?.[1] ?? code,
      name: TYPES.find((t) => t[0] === code)?.[1] ?? code,
      file_ref: '',
      review_status: o.order_no === 'SO-2026-0105' && code === 'packing_list' || o.order_no === 'SO-2026-0105' && code === 'bill_of_lading' ? 'pending_review' : 'issued',
      status: null,
      doc_no: `${code.slice(0, 2).toUpperCase()}-2026-${100 + seq}`,
      doc_date: '2026-11-20',
      issuer: '周敏',
      issued_at: '2026-11-20T10:00:00Z',
      expires_at: null,
      reviewed_by: '王敏',
      reviewed_at: '2026-11-21T09:30:00Z',
      reject_reason: null,
      meta: {},
      version: 1,
      superseded_by: null,
      created_at: '2026-11-20T10:00:00Z',
      updated_at: '2026-11-21T09:30:00Z',
      issued: true,
    });
  }
}

const checkFor = (orderId) => {
  const o = BOARD.find((x) => x.order_id === orderId);
  if (!o) return null;
  return {
    check: {
      order_id: o.order_id,
      score: o.score,
      required: o.required,
      issued: o.issued,
      missing: o.missing,
      expired: [],
      incomplete: [],
      mismatch: [],
      issues: o.issues.map((i) => ({ ...i, severity: i.severity })),
      checklist_ids: ['cl-fob-default'],
      checklist_names: o.checklist_names,
      ship_date: o.ship_date,
      checked_at: '2026-11-22T14:00:00Z',
    },
    dest_country: null,
  };
};

const results = [];
const errors = [];
const check = (name, ok, extra = '') => {
  results.push({ name, ok, extra });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? ` — ${extra}` : ''}`);
};

(async () => {
  const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1100 } });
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

  await page.route('**/api/business/documents/board**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ source: 'odoo', total: BOARD.length, gaps: 3, orders: BOARD }),
    }),
  );
  await page.route('**/api/business/documents/orders/*/check', (route) => {
    const id = decodeURIComponent(route.request().url().split('/orders/')[1].split('/check')[0]);
    const payload = checkFor(id);
    route.fulfill({
      status: payload ? 200 : 404,
      contentType: 'application/json',
      body: JSON.stringify(payload ?? { error: 'not found' }),
    });
  });
  await page.route(/\/api\/business\/documents(\?.*)?$/, (route) => {
    const url = new URL(route.request().url());
    const orderId = url.searchParams.get('order_id');
    const docs = orderId ? DOCS.filter((d) => d.order_id === orderId) : DOCS;
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ documents: docs, total: docs.length, page: 1, page_size: 200 }),
    });
  });

  // ── 列表 ─────────────────────────────────────────────────────────────────
  await page.goto(LIVE + '/documents', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2600);
  await page.screenshot({ path: path.join(OUT, '01-list.png'), fullPage: true });

  const rowCount = await page.locator('main table tbody tr').count();
  check('列表 6 行', rowCount === 6, `${rowCount} 行`);
  const bodyText = await page.locator('main table').innerText().catch(() => '');
  for (const st of ['缺单证', '逾期', '待完善', '已齐套', '待送审']) {
    check(`状态「${st}」出现`, bodyText.includes(st));
  }
  check('规则未命中提示', bodyText.includes('规则未命中'));
  check('负责人空值显示破折号', bodyText.includes('—'));

  // 筛选：点「已齐套」应只剩 1 行
  await page.getByRole('button', { name: /^已齐套/ }).first().click();
  await page.waitForTimeout(600);
  const filtered = await page.locator('main table tbody tr').count();
  check('筛选「已齐套」剩 1 行', filtered === 1, `${filtered} 行`);
  await page.screenshot({ path: path.join(OUT, '02-filter-complete.png') });
  await page.getByRole('button', { name: /^全部/ }).first().click();
  await page.waitForTimeout(600);

  // ── 详情（点第一行：缺单证那单） ─────────────────────────────────────────
  await page.locator('main table tbody tr').first().click();
  await page.waitForTimeout(2400);
  check('进详情', /\/documents\/packages\/.+/.test(page.url()), page.url().replace(LIVE, ''));
  await page.screenshot({ path: path.join(OUT, '03-detail-hero.png'), fullPage: true });

  const dbody = await page.locator('main').innerText().catch(() => '');
  check('详情显示包号', dbody.includes('DOC-SO-2026-0101'), '');
  check('详情显示缺件清单', /还缺：/.test(dbody));
  check('详情显示环形图百分比', /40%/.test(dbody), '5 必备 2 已发 = 40%');

  for (const t of ['生成记录', '审核记录', '关联信息']) {
    await page.getByRole('button', { name: new RegExp(`^${t}`) }).first().click();
    await page.waitForTimeout(800);
    await page.screenshot({ path: path.join(OUT, `04-detail-${t}.png`) });
    const tb = await page.locator('main').innerText().catch(() => '');
    check(`页签「${t}」有内容`, tb.length > 300);
  }

  // 待送审那单：验证状态与待审份数
  await page.goto(LIVE + '/documents/packages/' + encodeURIComponent('mock:SO-2026-0105'), {
    waitUntil: 'domcontentloaded',
  });
  await page.waitForTimeout(2400);
  await page.screenshot({ path: path.join(OUT, '05-detail-pending.png'), fullPage: true });
  const pbody = await page.locator('main').innerText().catch(() => '');
  check('待送审包显示「待送审」', pbody.includes('待送审'));

  // 已齐套那单
  await page.goto(LIVE + '/documents/packages/' + encodeURIComponent('mock:SO-2026-0104'), {
    waitUntil: 'domcontentloaded',
  });
  await page.waitForTimeout(2400);
  await page.screenshot({ path: path.join(OUT, '06-detail-complete.png'), fullPage: true });
  const cbody = await page.locator('main').innerText().catch(() => '');
  check('已齐套包显示 100%', cbody.includes('100%'));
  check('已齐套包可送审文案', cbody.includes('可以送审'));

  // ── 新建页（有订单可选） ─────────────────────────────────────────────────
  await page.goto(LIVE + '/documents/packages/new', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2400);
  const sel = page.locator('main select').first();
  await sel.selectOption({ index: 1 });
  await page.waitForTimeout(1400);
  await page.screenshot({ path: path.join(OUT, '07-new-filled.png'), fullPage: true });
  const nbody = await page.locator('main').innerText().catch(() => '');
  check('新建页带出目的地', /德国|越南|日本|挪威|意大利|厦门/.test(nbody));
  check('新建页显示命中清单', nbody.includes('命中清单'));
  check('新建页显示推荐单证', nbody.includes('推荐单证'));

  // 主按钮跳详情
  await page.getByRole('button', { name: /按该订单打开单证包/ }).click();
  await page.waitForTimeout(2200);
  check('新建页跳详情', /\/documents\/packages\/.+/.test(page.url()), page.url().replace(LIVE, ''));

  check('无页面 JS 报错', errors.length === 0, errors.slice(0, 2).join(' | '));

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} 通过`);
  if (errors.length) console.log('ERRORS:\n' + errors.join('\n'));
  await browser.close();
  process.exit(failed.length ? 1 : 0);
})();
