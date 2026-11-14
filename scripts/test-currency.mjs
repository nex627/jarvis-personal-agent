/** 验证币种修复：建单传 CNY / USD，读回必须一致 */
import crypto from 'node:crypto';
import { initDatabase, getDb } from '/opt/sanshi-waimao/dist/db.js';
import { signSessionToken } from '/opt/sanshi-waimao/dist/auth.js';
import { SESSION_COOKIE_NAME_PLAIN } from '/opt/sanshi-waimao/dist/config.js';

await initDatabase();
const db = getDb();
const a = db.prepare("SELECT id FROM users WHERE role='admin' AND status='active' LIMIT 1").get();
const sid = 'cur-' + crypto.randomBytes(8).toString('hex');
const n = new Date();
db.prepare(`INSERT INTO user_sessions (id,user_id,ip_address,user_agent,created_at,expires_at,last_active_at) VALUES (?,?,?,?,?,?,?)`)
  .run(sid, a.id, '127.0.0.1', 'cur', n.toISOString(),
    new Date(Date.now() + 6e5).toISOString(), n.toISOString());
const cookie = `${SESSION_COOKIE_NAME_PLAIN}=${signSessionToken(sid)}`;
const req = async (m, p, b) => {
  const r = await fetch('http://127.0.0.1:3010' + p, {
    method: m,
    headers: { 'Content-Type': 'application/json', cookie },
    body: b === undefined ? undefined : JSON.stringify(b),
  });
  const t = await r.text();
  let j; try { j = JSON.parse(t); } catch { j = { _raw: t.slice(0, 200) }; }
  return { s: r.status, j };
};

let pass = 0, fail = 0;
const ok = (c, label, extra = '') => { c ? (pass++, console.log(`  ✓ ${label}`)) : (fail++, console.log(`  ✗ ${label} ${extra}`)); };

const products = (await req('GET', '/api/erp/products')).j.products || [];
const partners = (await req('GET', '/api/erp/partners')).j.partners || [];
const customer = partners.find((p) => p.partner_type.includes('客户'));
const prod = products.find((p) => p.sku === 'GSK-DN200') || products[0];

for (const cur of ['CNY', 'USD']) {
  console.log(`\n=== 建单币种 = ${cur} ===`);
  const r = await req('POST', '/api/erp/orders', {
    partner_id: customer.id,
    order_date: '2026-11-04',
    currency: cur,
    status: '已确认',
    notes: `币种验证 ${cur}`,
    lines: [{ product_id: prod.id, product_name: prod.name, qty: 1, unit_price: 10, unit: '件' }],
  });
  ok(r.s === 201, '创建 201', JSON.stringify(r.j).slice(0, 200));
  ok(r.j.order?.currency === cur, `读回币种 = ${cur}`, `实际=${r.j.order?.currency}`);
  // 清理
  if (r.j.order?.id) await req('DELETE', `/api/erp/orders/${r.j.order.id}`);
}

console.log('\n=== 报价单币种 ===');
for (const cur of ['CNY', 'USD']) {
  const r = await req('POST', '/api/erp/quotations', {
    partner_id: customer.id, quote_date: '2026-11-04', currency: cur,
    lines: [{ product_id: prod.id, product_name: prod.name, qty: 1, unit_price: 10, unit: '件' }],
  });
  ok(r.j.quotation?.currency === cur, `报价 ${cur} 读回一致`, `实际=${r.j.quotation?.currency}`);
  if (r.j.quotation?.id) await req('DELETE', `/api/erp/quotations/${r.j.quotation.id}`);
}

db.prepare('DELETE FROM user_sessions WHERE id=?').run(sid);
console.log(`\n════ 通过 ${pass} / 失败 ${fail} ════`);
