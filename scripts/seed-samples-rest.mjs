/**
 * 本地样例数据补齐（询盘 → 报价 / 项目 / 发票）
 *
 * 只打 127.0.0.1：8787 与 127.0.0.1:8069，不碰线上。
 * 全部走真实接口，不往数据库里直插 —— 否则列表有数、详情与单证接不上。
 *
 * 幂等：
 *   询盘按 title 前缀 [样例] 查重；项目按 name 查重；发票按 ref 查重。
 */
const APP = 'http://127.0.0.1:8787';
const ODOO = 'http://127.0.0.1:8069/jsonrpc';
const DB = 'odoo';
const ODOO_USER = 'admin';
const ODOO_PASS = 'admin';

let cookie = '';
async function api(path, init = {}) {
  const res = await fetch(APP + path, {
    ...init,
    headers: {
      'content-type': 'application/json',
      ...(cookie ? { cookie } : {}),
      ...(init.headers || {}),
    },
  });
  const text = await res.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: res.status, body, setCookie: res.headers.get('set-cookie') || '' };
}

// ── 1. 登录 ────────────────────────────────────────────────────────────────
const login = await api('/api/auth/login', {
  method: 'POST',
  body: JSON.stringify({ username: 'niuguangzu', password: 'Sanshi@2026' }),
});
cookie = /happyclaw_session=([^;]+)/.exec(login.setCookie)?.[0] ?? '';
if (!cookie) throw new Error('登录失败：' + JSON.stringify(login.body).slice(0, 200));
console.log('登录 OK');

// ── 2. 询盘 → 报价 ─────────────────────────────────────────────────────────
const customers = await api('/api/business/crm/customers');
const list = customers.body?.customers ?? customers.body?.items ?? [];
const usable = list.filter((c) => c.id && (c.name || c.customer_name));
console.log('客户数', usable.length);

const inquiries = await api('/api/business/inquiries?page_size=50');
const existinq = new Set((inquiries.body?.inquiries ?? []).map((i) => String(i.title ?? '')));

const PLANS = [
  { title: '[样例] 法兰 DN200 询价 · 1500 件', items: [{ name: '法兰 DN200', qty: 1500, unit: '件', price: 26.5 }] },
  { title: '[样例] 弯头 90° 316L 询价 · 800 件', items: [{ name: '弯头 90° 316L', qty: 800, unit: '件', price: 18.2 }] },
];

for (const [i, p] of PLANS.entries()) {
  if (existinq.has(p.title)) {
    console.log('跳过询盘（已存在）', p.title);
    continue;
  }
  const c = usable[i % usable.length];
  const created = await api('/api/business/inquiries', {
    method: 'POST',
    body: JSON.stringify({
      customer_id: c.id,
      title: p.title,
      source: '本地样例',
      currency: 'USD',
      remark: '[本地样例] 用于列表/详情验收',
      items: p.items,
      idempotency_key: `SAMPLE-INQ-${i}`,
    }),
  });
  if (created.status >= 400) {
    console.log('建询盘失败', created.status, JSON.stringify(created.body).slice(0, 160));
    continue;
  }
  const inq = created.body?.inquiry ?? created.body;
  const id = inq?.id ?? '';
  console.log('建询盘 OK', id, p.title);

  const toFollow = await api(`/api/business/inquiries/${encodeURIComponent(id)}/status`, {
    method: 'POST',
    body: JSON.stringify({ status: '跟进中' }),
  });
  console.log('  转跟进中', toFollow.status, toFollow.status >= 400 ? JSON.stringify(toFollow.body).slice(0, 120) : '');

  const quote = await api(`/api/business/inquiries/${encodeURIComponent(id)}/convert-to-quotation`, {
    method: 'POST',
    body: JSON.stringify({ idempotency_key: `SAMPLE-QT-${i}` }),
  });
  console.log('  转报价', quote.status, quote.status >= 400 ? JSON.stringify(quote.body).slice(0, 140) : (quote.body?.quotation?.quotation_no ?? ''));
}

// ── 3. 项目 ────────────────────────────────────────────────────────────────
const projects = await api('/api/business/projects');
const existingProjects = new Set((projects.body?.projects ?? []).map((p) => String(p.name)));
const PROJECTS = [
  { name: '[样例] 哈萨克斯坦管道项目 一期交付', stage: '生产执行', status: '进行中', days: -30, span: 60, customer: 0 },
  { name: '[样例] 越南钢管配套 2026Q4', stage: '验收收尾', status: '进行中', days: -75, span: 80, customer: 1 },
  { name: '[样例] 沧州管件样品确认', stage: '启动准备', status: '待启动', days: -5, span: 30, customer: 2 },
];
const iso = (d) => new Date(Date.now() + d * 86400000).toISOString().slice(0, 10);
for (const [i, p] of PROJECTS.entries()) {
  if (existingProjects.has(p.name)) {
    console.log('跳过项目（已存在）', p.name);
    continue;
  }
  const r = await api('/api/business/projects', {
    method: 'POST',
    body: JSON.stringify({
      name: p.name,
      stage: p.stage,
      status: p.status,
      customer_id: usable[p.customer % usable.length]?.id ?? null,
      plan_start: iso(p.days),
      plan_end: iso(p.days + p.span),
      deliverables: '出口单证齐套 · 出厂检验报告 · 装箱清单',
      acceptance_milestones: '预验收 / 终验收',
      risk_notes: '[样例] 本地验收数据，可删除',
    }),
  });
  console.log('建项目', r.status, r.status >= 400 ? JSON.stringify(r.body).slice(0, 140) : p.name);
}

// ── 4. Odoo 发票（应收/发票台账的数据源）─────────────────────────────────
let seq = 0;
async function rpc(service, method, args) {
  const res = await fetch(ODOO, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', method: 'call', params: { service, method, args }, id: ++seq }),
  });
  const j = await res.json();
  if (j.error) throw new Error(String(j.error.data?.message || JSON.stringify(j.error)).slice(0, 300));
  return j.result;
}
const uid = await rpc('common', 'login', [DB, ODOO_USER, ODOO_PASS]);
const kw = (model, method, args, kwargs = {}) =>
  rpc('object', 'execute_kw', [DB, uid, ODOO_PASS, model, method, args, kwargs]);

// 取 3 张已确认样例单
const orders = await kw('sale.order', 'search_read', [[['client_order_ref', 'like', 'SAMPLE-2026-11-'], ['state', '=', 'sale']]], {
  fields: ['name', 'partner_id', 'amount_total', 'currency_id'],
  limit: 3,
  order: 'id asc',
});
const haveInvoices = await kw('account.move', 'search_read', [[['ref', 'like', 'SAMPLE-INV-']]], { fields: ['name', 'ref'] });
const haveRefs = new Set(haveInvoices.map((r) => r.ref));
console.log('已有样例发票', haveInvoices.length);

for (const [i, o] of orders.entries()) {
  const ref = `SAMPLE-INV-${String(i + 1).padStart(2, '0')}`;
  if (haveRefs.has(ref)) {
    console.log('跳过发票（已存在）', ref);
    continue;
  }
  try {
    const moveId = await kw('account.move', 'create', [
      {
        move_type: 'out_invoice',
        partner_id: o.partner_id[0],
        ref,
        invoice_date: new Date(Date.now() - (i * 20 + 6) * 86400000).toISOString().slice(0, 10),
        invoice_date_due: new Date(Date.now() + (i * 25 - 5) * 86400000).toISOString().slice(0, 10),
        invoice_line_ids: [
          [0, 0, { name: `[样例] ${o.name} 货款`, quantity: 1, price_unit: o.amount_total }],
        ],
      },
    ]);
    await kw('account.move', 'action_post', [[moveId]]);
    console.log('开发票 OK', ref, o.name, o.amount_total);
  } catch (e) {
    console.log('开发票失败', ref, String(e.message).slice(0, 200));
  }
}

console.log('\n完成');
