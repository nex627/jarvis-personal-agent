/**
 * Q1 验收 —— 纯 Odoo 报价的动作端点（docs/171 §6）
 *
 * 验的是「不再谎报 404」，以及「能做的只有真能做的那一个」：
 *   1. submit/approve/send/accept/reject/expire 六个动作 → 409 + 明确 code（Odoo 无此态）
 *   2. convert-to-order → 真的 action_confirm 成订单，返回 `so:<id>`
 *   3. 已转订单再转 → 400，不重复建单
 *   4. 本地 uuid 报价的行为不变（本库无本地报价，跳过并注明）
 *
 * 夹具：RPC 建临时客户 + 临时报价（sent），跑完取消并 unlink，不留残留。
 * 跑法：node scripts/shot-quote-actions.mjs
 */
import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

const LIVE = 'http://127.0.0.1:8787';
const OUT = '.shots/quote-actions';
const CHROME =
  'C:/Users/NEX/AppData/Local/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-win64/chrome-headless-shell.exe';
fs.mkdirSync(OUT, { recursive: true });

const results = [];
const check = (name, ok, note = '') => {
  results.push({ name, ok });
  console.log(`${ok ? '✓' : '✗'} ${name}${note ? ` — ${note}` : ''}`);
};

const PW = execFileSync('docker', ['exec', 'sanshi-engine', 'printenv', 'ODOO_PASSWORD'], {
  encoding: 'utf8',
}).trim();
let cookie = '';
async function rpc(path, params) {
  const r = await fetch('http://127.0.0.1:8069' + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ jsonrpc: '2.0', method: 'call', params, id: 1 }),
  });
  for (const c of r.headers.getSetCookie?.() ?? []) {
    if (c.startsWith('session_id=')) cookie = c.split(';')[0];
  }
  const j = await r.json();
  if (j.error) throw new Error((j.error.data?.message || j.error.message || '').slice(0, 200));
  return j.result;
}
const kw = (model, method, args, kwargs = {}) =>
  rpc('/web/dataset/call_kw', { model, method, args, kwargs });
await rpc('/web/session/authenticate', { db: 'odoo', login: 'admin', password: PW });

let tmpPartner = null;
let tmpQuote = null;

const b = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
const ctx = await b.newContext({ viewport: { width: 1400, height: 900 } });
try {
  const login = await ctx.request.post(LIVE + '/api/auth/login', {
    data: { username: 'niuguangzu', password: 'Sanshi@2026' },
  });
  check('登录成功', login.ok(), `HTTP ${login.status()}`);
  const sid = /happyclaw_session=([^;]+)/.exec(login.headers()['set-cookie'] || '')?.[1];
  await ctx.addCookies([{ name: 'happyclaw_session', value: sid, domain: '127.0.0.1', path: '/' }]);

  const post = async (path, data = {}) => {
    const res = await ctx.request.post(LIVE + path, { data });
    return { status: res.status(), body: await res.json().catch(() => null) };
  };

  // ── 夹具：临时报价（sent，才在报价页可见） ─────────────────────────
  const stamp = new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14);
  tmpPartner = await kw('res.partner', 'create', [
    { name: `【测试】报价动作客户 ${stamp}`, is_company: true },
  ]);
  const products = await kw('product.product', 'search_read', [
    [['sale_ok', '=', true]],
    ['id', 'name'],
  ], { limit: 1 });
  if (!products.length) throw new Error('Odoo 里没有可销售产品，无法建报价');
  tmpQuote = await kw('sale.order', 'create', [
    {
      partner_id: tmpPartner,
      order_line: [[0, 0, { product_id: products[0].id, product_uom_qty: 1, price_unit: 100 }]],
    },
  ]);
  await kw('sale.order', 'action_quotation_sent', [[tmpQuote]]);
  const qid = `so:${tmpQuote}`;

  const list = await ctx.request.get(LIVE + '/api/business/quotations?owner=all&voided=all');
  const listBody = await list.json().catch(() => ({}));
  const visible = (listBody.quotations ?? []).some((q) => q.id === qid);
  check('临时报价在报价列表可见（可见性口径一致）', visible, qid);
  if (!visible) throw new Error('临时报价不可见，后续动作会被 404 挡住');

  // ── 1. 六个动作 → 409 + code ───────────────────────────────────────
  for (const action of ['submit', 'approve', 'send', 'accept', 'reject', 'expire']) {
    const r = await post(`/api/business/quotations/${encodeURIComponent(qid)}/${action}`);
    check(
      `${action} → 409（不是 404）`,
      r.status === 409 && r.body?.code === `odoo_quotation_${action}_unsupported`,
      `HTTP ${r.status} / ${r.body?.code ?? ''}`,
    );
  }

  // ── 2. 转订单 → 真 action_confirm ──────────────────────────────────
  const conv = await post(`/api/business/quotations/${encodeURIComponent(qid)}/convert-to-order`);
  check('convert-to-order 200', conv.status === 200, `HTTP ${conv.status} ${conv.body?.error ?? ''}`);
  check('返回同一张单（so:<id>）', conv.body?.order?.id === qid, conv.body?.order?.id ?? '');
  const st = await kw('sale.order', 'read', [[tmpQuote], ['state', 'name']]);
  check('Odoo 状态变成 sale', st[0]?.state === 'sale', st[0]?.state ?? '');
  check('返回单号与 Odoo 一致', conv.body?.order?.order_no === st[0]?.name);

  // ── 3. 重复转 → 400 ────────────────────────────────────────────────
  const again = await post(`/api/business/quotations/${encodeURIComponent(qid)}/convert-to-order`);
  check('重复转订单 400', again.status === 400, `HTTP ${again.status}`);
  check('重复转不建第二张单', /已转为订单/.test(again.body?.error ?? ''), again.body?.error ?? '');
} finally {
  try {
    if (tmpQuote) {
      await kw('sale.order', 'action_cancel', [[tmpQuote]]).catch(() => {});
      await kw('sale.order', 'unlink', [[tmpQuote]]);
    }
    if (tmpPartner) await kw('res.partner', 'unlink', [[tmpPartner]]);
    console.log('临时报价已清理');
  } catch (e) {
    console.error('清理失败（需手动检查）:', e.message);
  }
  await b.close();
  const pass = results.filter((r) => r.ok).length;
  console.log(`\nQ1: ${pass}/${results.length}`);
  if (pass !== results.length) process.exitCode = 1;
}
