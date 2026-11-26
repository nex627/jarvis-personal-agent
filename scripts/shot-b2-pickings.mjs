/**
 * B2 验收 —— 订单详情「出库」页签读 Odoo 交货单（docs/171 §1）
 *
 * 验的是「页签里的单号就是 Odoo 里那几张交货单」，不是「接口 200」：
 *   1. 详情接口 `pickings` 与 `/api/erp/pickings?direction=outgoing` 同名同状态
 *   2. 没有 `_pickings_error`（有值 ≠ 没有出库单，必须区分）
 *   3. 页面「出库」页签渲染交货单号与状态；「船务」页签是另一块内容
 *   4. 「出库」页签里不再出现船务字段（提单号）—— 两个语义没有混在一页
 *
 * 跑法：node scripts/shot-b2-pickings.mjs
 * 依赖：127.0.0.1:8787（按本次改动重建的镜像）、本地 Odoo 在线
 */
import { chromium } from 'playwright';
import fs from 'node:fs';

const LIVE = 'http://127.0.0.1:8787';
const OUT = '.shots/b2-pickings';
const CHROME =
  'C:/Users/NEX/AppData/Local/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-win64/chrome-headless-shell.exe';
fs.mkdirSync(OUT, { recursive: true });

const results = [];
const check = (name, ok, note = '') => {
  results.push({ name, ok });
  console.log(`${ok ? '✓' : '✗'} ${name}${note ? ` — ${note}` : ''}`);
};

const b = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
const ctx = await b.newContext({ viewport: { width: 1560, height: 1100 } });
try {
  const login = await ctx.request.post(LIVE + '/api/auth/login', {
    data: { username: 'niuguangzu', password: 'Sanshi@2026' },
  });
  check('登录成功', login.ok(), `HTTP ${login.status()}`);
  const sid = /happyclaw_session=([^;]+)/.exec(login.headers()['set-cookie'] || '')?.[1];
  await ctx.addCookies([{ name: 'happyclaw_session', value: sid, domain: '127.0.0.1', path: '/' }]);

  const getJson = async (path) => {
    const res = await ctx.request.get(LIVE + path);
    if (!res.ok()) throw new Error(`${path} → HTTP ${res.status()}`);
    return res.json();
  };

  // ── 1. Odoo 出库单全集（对照基准） ─────────────────────────────────
  const outbound = await getJson('/api/erp/pickings?direction=outgoing');
  const pickRows = outbound.pickings ?? [];
  check('Odoo 出库单可读', pickRows.length > 0, `${pickRows.length} 张`);
  const byName = new Map(pickRows.map((p) => [p.order_no, p]));

  // ── 2. 找一张有出库单的订单 ────────────────────────────────────────
  const board = await getJson('/api/business/orders?owner=all&voided=all');
  const orders = board.orders ?? [];
  const originNames = new Set(pickRows.map((p) => String(p.origin || '')));
  const target = orders.find((o) => originNames.has(String(o.order_no)));
  check('订单中心能对上一张有交货单的单', !!target, target?.order_no ?? '未找到');
  if (!target) throw new Error('没有订单与出库单 origin 对上，无法继续');

  const detail = await getJson(`/api/business/orders/${encodeURIComponent(target.id)}`);
  const pickings = detail.pickings ?? [];
  check('详情返回 pickings', pickings.length > 0, `${pickings.length} 张`);
  check('详情没有 _pickings_error', !detail._pickings_error, detail._pickings_error || '');

  let stateMismatch = 0;
  for (const p of pickings) {
    const base = byName.get(p.name);
    if (!base || base.state_label !== p.state_label) stateMismatch += 1;
  }
  check('每张单的状态与 /erp/pickings 一致', stateMismatch === 0, `不一致 ${stateMismatch}`);
  check(
    '交货单数量带需求/已出两个数',
    pickings.every((p) => typeof p.qty_demand === 'number' && typeof p.qty_done === 'number'),
  );

  // ── 3. 页面 ────────────────────────────────────────────────────────
  const page = await ctx.newPage();
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await page.goto(`${LIVE}/orders/sales/${encodeURIComponent(target.id)}`, {
    waitUntil: 'domcontentloaded',
  });
  await page.waitForTimeout(3500);

  const clickTab = async (label) => {
    await page.locator(`main button:text-is("${label}")`).first().click();
    await page.waitForTimeout(700);
    return page.locator('main').innerText().catch(() => '');
  };

  const tabsText = await page.locator('main').innerText();
  check('页签含「出库」与「船务」', tabsText.includes('出库') && tabsText.includes('船务'));

  const shipBody = await clickTab('出库');
  const firstPick = pickings[0];
  check('出库页签渲染交货单号', shipBody.includes(firstPick.name), firstPick.name);
  check('出库页签渲染状态', shipBody.includes(firstPick.state_label), firstPick.state_label);
  check('出库页签不再显示提单号', !/提单号|船名航次/.test(shipBody));
  await page.screenshot({ path: `${OUT}/01-shipment-tab.png`, fullPage: true });

  const shippingBody = await clickTab('船务');
  check('船务页签是船务内容', /船名航次|还没有船务信息/.test(shippingBody));
  await page.screenshot({ path: `${OUT}/02-shipping-tab.png`, fullPage: true });
  check('页面无 JS 错误', pageErrors.length === 0, pageErrors.slice(0, 2).join(' | '));

  const pass = results.filter((r) => r.ok).length;
  console.log(`\nB2: ${pass}/${results.length}`);
  if (pass !== results.length) process.exitCode = 1;
} finally {
  await b.close();
}
