/**
 * 本地 Odoo 样例订单生成（只写 127.0.0.1 的本地库，不碰线上）
 *
 * 为什么写 Odoo 而不是写我们的 SQLite：
 *   订单的唯一真源是 Odoo `sale.order`（src/routes/trade.ts:1607）。写 SQLite 只会
 *   变成 `_orphan` 历史单，详情/单证/应收全都接不上，等于又造一套假数据。
 *
 * 幂等：每张单在 client_order_ref 写 SAMPLE-2026-11-xx，重跑先查再建。
 * 负责人留空（user_id=false）→ 业务岗「我的」口径能看到（ownerHit 把未分配算进 mine）。
 */
const URL = 'http://127.0.0.1:8069/jsonrpc';
const DB = 'odoo';
const USER = 'admin';
const PASS = 'admin';

let seq = 0;
async function rpc(service, method, args) {
  const res = await fetch(URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', method: 'call', params: { service, method, args }, id: ++seq }),
  });
  const j = await res.json();
  if (j.error) {
    throw new Error(String(j.error.data?.message || JSON.stringify(j.error)).slice(0, 400));
  }
  return j.result;
}

const uid = await rpc('common', 'login', [DB, USER, PASS]);
const kw = (model, method, args, kwargs = {}) =>
  rpc('object', 'execute_kw', [DB, uid, PASS, model, method, args, kwargs]);

// ── 取原料 ────────────────────────────────────────────────────────────────
const partners = await kw(
  'res.partner',
  'search_read',
  [[['is_company', '=', true], ['country_id', '!=', false], ['customer_rank', '>', 0]]],
  { fields: ['name', 'country_id', 'customer_rank'], limit: 12, order: 'customer_rank desc' },
);
const products = await kw(
  'product.product',
  'search_read',
  [[['sale_ok', '=', true], ['list_price', '>', 0]]],
  { fields: ['name', 'list_price', 'default_code'], limit: 40, order: 'list_price desc' },
);
if (!partners.length) throw new Error('Odoo 里没有客户档案，先建客户');
if (products.length < 6) throw new Error('可售产品不足 6 个');

// incoterm 在各版本里可能是 char 也可能是 m2o（account.incoterms）。
// 这个实例是 m2o，写字符串会报 "invalid input syntax for type integer"，先取 id。
let incotermIds = {};
try {
  const rows = await kw('account.incoterms', 'search_read', [[]], { fields: ['code', 'name'] });
  incotermIds = Object.fromEntries(rows.map((r) => [String(r.code || r.name).toUpperCase(), r.id]));
} catch {
  incotermIds = {};
}

// 挑价格梯度合适的产品（避免一张单几百万，看起来不像真实业务）
const pick = (i) => products[(i * 7) % products.length];

// ── 8 张样例单：2 草稿 + 5 已确认 + 1 取消 ────────────────────────────────
const PLAN = [
  { ref: 'SAMPLE-2026-11-01', state: 'draft', partner: 0, currency: 'USD', incoterm: 'FOB', days: -2, lines: [[0, 120], [1, 80]] },
  { ref: 'SAMPLE-2026-11-02', state: 'draft', partner: 1, currency: 'EUR', incoterm: 'CIF', days: -1, lines: [[2, 300]] },
  { ref: 'SAMPLE-2026-11-03', state: 'sale', partner: 2, currency: 'USD', incoterm: 'FOB', days: -35, lines: [[3, 500], [4, 200], [5, 120]] },
  { ref: 'SAMPLE-2026-11-04', state: 'sale', partner: 3, currency: 'USD', incoterm: 'CFR', days: -20, lines: [[0, 240], [6, 60]] },
  { ref: 'SAMPLE-2026-11-05', state: 'sale', partner: 4, currency: 'CNY', incoterm: 'FOB', days: -12, lines: [[1, 400], [7, 150]] },
  { ref: 'SAMPLE-2026-11-06', state: 'sale', partner: 5, currency: 'USD', incoterm: 'CIF', days: -5, lines: [[8, 90], [9, 45]] },
  { ref: 'SAMPLE-2026-11-07', state: 'sale', partner: 6 ?? 0, currency: 'USD', incoterm: 'FOB', days: -1, lines: [[10, 700]] },
  { ref: 'SAMPLE-2026-11-08', state: 'cancel', partner: 7 ?? 1, currency: 'USD', incoterm: 'FOB', days: -9, lines: [[11, 50]] },
];

const existing = await kw('sale.order', 'search_read', [[['client_order_ref', 'like', 'SAMPLE-2026-11-']]], {
  fields: ['name', 'client_order_ref', 'state'],
});
const done = new Set(existing.map((o) => o.client_order_ref));
console.log('已存在样例单:', existing.length, existing.map((o) => `${o.name}/${o.state}`).join(', ') || '—');

const created = [];
for (const [i, p] of PLAN.entries()) {
  if (done.has(p.ref)) {
    console.log(`跳过 ${p.ref}（已存在）`);
    continue;
  }
  const partner = partners[p.partner % partners.length];
  const dateOrder = new Date(Date.now() + p.days * 86400000).toISOString().slice(0, 19).replace('T', ' ');
  const commitment = new Date(Date.now() + (p.days + 30) * 86400000).toISOString().slice(0, 19).replace('T', ' ');
  const orderLines = p.lines.map(([pi, qty]) => {
    const prod = pick(pi);
    return [0, 0, { product_id: prod.id, product_uom_qty: qty, price_unit: prod.list_price, name: prod.name }];
  });

  const orderId = await kw('sale.order', 'create', [
    {
      partner_id: partner.id,
      client_order_ref: p.ref,
      date_order: dateOrder,
      commitment_date: commitment,
      ...(incotermIds[p.incoterm] ? { incoterm: incotermIds[p.incoterm] } : {}),
      note: `[本地样例] ${p.ref} · 用于前端列表与详情验收，可随时删除`,
      order_line: orderLines,
    },
  ]);

  if (p.state === 'sale') {
    await kw('sale.order', 'action_confirm', [[orderId]]);
  } else if (p.state === 'cancel') {
    await kw('sale.order', 'action_cancel', [[orderId]]);
  }

  const [row] = await kw('sale.order', 'read', [[orderId]], { fields: ['name', 'state', 'amount_total', 'currency_id'] });
  created.push({ ref: p.ref, odooId: orderId, ...row });
  console.log(`建单 ${row.name}  ${row.state}  ${row.amount_total} ${row.currency_id?.[1] ?? ''}  ← ${partner.name}`);
}

console.log('\n新建', created.length, '张；累计样例单', existing.length + created.length, '张');
