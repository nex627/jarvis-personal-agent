#!/usr/bin/env node
/**
 * 🔴 价格必须用 4 位小数（48.2759 / 34.4828 / 37.1264）：
 *    Odoo 默认 "Product Price" 精度是 2，会把 48.2759 舍成 48.28，
 *    整单 66,807.11 就变成 66,810.00。灌数前先把精度改成 4（见 fix-acceptance-data.py）。
 *
 * 🔴 外贸是出口业务：产品默认销售税必须是「0% Exports」，采购税「0% Imports」；
 *    否则 Odoo 自带的 15% 国内增值税会让「金额」变成含税值，对账对不上。
 *
 * 🔴 公司本位币应为 CNY。默认是 USD，卡片符号会跟着错（已实测踩过）。
 *
 * 验收剧本种子数据（docs/12 §9.0）
 *
 * 灌入一套「管道管件外贸」业务数据，供 §9 的 12 阶段对话验收使用。
 * **幂等**：重复执行只补缺失，不会重复建单/重复加库存。
 *
 * 用法：
 *   ODOO_URL=http://127.0.0.1:8069 ODOO_DB=odoo_demo \
 *   ODOO_USER=admin ODOO_PASSWORD=admin \
 *   node scripts/seed-acceptance-data.mjs
 *
 * 用法（线上）：
 *   ODOO_DB=erp_waimao ODOO_USER=waimao_api ODOO_PASSWORD=xxx \
 *   node scripts/seed-acceptance-data.mjs
 *
 * 🔴 关键设计：BOM **只给原料行，不给工序/产能**。
 *    这不是数据缺陷，而是验收要点 —— 系统必须如实说「算不出完工日」，不能编日期。
 */

const BASE = (process.env.ODOO_URL || 'http://127.0.0.1:8069').replace(/\/+$/, '');
const DB = process.env.ODOO_DB || 'odoo_demo';
const USER = process.env.ODOO_USER || 'admin';
const PWD = process.env.ODOO_PASSWORD || 'admin';

let UID = 0;

async function rpc(service, method, args) {
  const res = await fetch(`${BASE}/jsonrpc`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', method: 'call', params: { service, method, args }, id: Date.now() }),
  });
  const j = await res.json();
  if (j.error) {
    const msg = j.error.data?.message || j.error.message || JSON.stringify(j.error);
    throw new Error(`RPC ${service}.${method}: ${msg}`);
  }
  return j.result;
}

const kw = (model, method, args, kwargs = {}) =>
  rpc('object', 'execute_kw', [DB, UID, PWD, model, method, args, kwargs]);

const searchOne = async (model, domain, fields = ['id']) => {
  const r = await kw(model, 'search_read', [domain], { fields, limit: 1 });
  return r[0] || null;
};

// ── 数据定义 ───────────────────────────────────────────────────────────────

const CUSTOMER = { name: 'EURASIA PIPING SUPPLY LLP', city: 'Almaty', country: 'KZ' };

const SUPPLIERS = [
  { name: '紧固件-A', delay: 6, note: '螺栓螺母专供' },
  { name: '垫片-A', delay: 4, note: '石墨垫片专供' },
  { name: '法兰-B', delay: 8, note: '椭圆法兰专供' },
  { name: '钢板-A', delay: 7, note: '碳钢板专供' },
  { name: '钢管-C', delay: 12, note: '无缝钢管专供' },
];

/** kind: 'self' 自制（有 BOM）/ 'buy' 外购 */
const PRODUCTS = [
  { code: 'FLG-BS-PN16-DN200', name: 'BS4504 PN16 板式平焊法兰 DN200', sale: 48.2759, kind: 'self', uom: 'Units' },
  { code: 'FLG-BS-PN16-DN150', name: 'BS4504 PN16 板式平焊法兰 DN150', sale: 34.4828, kind: 'self', uom: 'Units' },
  { code: 'REDC-XS-4X3/4', name: '同心大小头 XS 4X3/4 无缝', sale: 37.1264, kind: 'self', uom: 'Units' },
  { code: 'GSK-DN200', name: '石墨垫片 DN200', sale: 10.0, kind: 'buy', uom: 'Units' },
  { code: 'BLT-G88-DN200', name: '螺栓螺母 Grade 8.8 DN200', sale: 1.56, kind: 'buy', uom: 'Units' },
  { code: 'FLG-ELL-DN600', name: '椭圆法兰 DN600 厚34', sale: 1700.0, kind: 'buy', uom: 'Units' },
  // 原料（按重量）
  { code: 'RAW-PLATE-Q235B', name: '碳钢板 Q235B（按重量）', sale: 0, kind: 'raw', uom: 'kg' },
  { code: 'RAW-PIPE-20#', name: '热轧无缝钢管 20#（按重量）', sale: 0, kind: 'raw', uom: 'kg' },
];

/** BOM：自制件 → 原料用量（只给原料，不给工序） */
const BOMS = [
  { product: 'FLG-BS-PN16-DN200', qty: 1, lines: [['RAW-PLATE-Q235B', 12.57]] },
  { product: 'FLG-BS-PN16-DN150', qty: 1, lines: [['RAW-PLATE-Q235B', 8.0]] },
  { product: 'REDC-XS-4X3/4', qty: 1, lines: [['RAW-PIPE-20#', 1.76]] },
];

/** 初始库存：造出「齐套率 0%」的局面（缺口 60/110/60/520/3/200） */
const INITIAL_STOCK = {
  'FLG-BS-PN16-DN200': 40,
  'FLG-BS-PN16-DN150': 290,
  'REDC-XS-4X3/4': 800,
  'GSK-DN200': 40,
  'BLT-G88-DN200': 480,
  'FLG-ELL-DN600': 2,
  'RAW-PLATE-Q235B': 0,
  'RAW-PIPE-20#': 0,
};

// ── 主流程 ─────────────────────────────────────────────────────────────────

async function main() {
  UID = await rpc('common', 'authenticate', [DB, USER, PWD, {}]);
  if (!UID) throw new Error(`认证失败：${DB}/${USER}`);
  console.log(`✓ 已连接 ${BASE} db=${DB} uid=${UID}\n`);

  // 单位
  const uomUnits = (await kw('uom.uom', 'search', [[['name', '=', 'Units']]], { limit: 1 }))[0];
  const uomKg = (await kw('uom.uom', 'search', [[['name', '=', 'kg']]], { limit: 1 }))[0];
  if (!uomUnits) throw new Error('找不到单位 Units');
  if (!uomKg) throw new Error('找不到单位 kg');
  console.log(`单位: Units=${uomUnits}, kg=${uomKg}`);

  // 分类
  let cat = (await kw('product.category', 'search', [[['name', '=', '管道管件']]], { limit: 1 }))[0];
  if (!cat) {
    cat = await kw('product.category', 'create', [{ name: '管道管件' }]);
    console.log(`✔ 新建分类「管道管件」id=${cat}`);
  } else {
    console.log(`· 分类已存在 id=${cat}`);
  }

  // 客户
  let cust = await searchOne('res.partner', [['name', '=', CUSTOMER.name]], ['id', 'name']);
  if (!cust) {
    const id = await kw('res.partner', 'create', [{
      name: CUSTOMER.name, is_company: true, customer_rank: 1, city: CUSTOMER.city,
    }]);
    console.log(`✔ 新建客户 ${CUSTOMER.name} id=${id}`);
    cust = { id };
  } else {
    console.log(`· 客户已存在 ${CUSTOMER.name} id=${cust.id}`);
  }

  // 🔴 关键：CRM 页面读的是 `crm.lead`（type=lead/opportunity），不是 res.partner。
  //    只建 partner 不建 lead ⇒ /crm 页面空白（2026-11-04 实测踩坑）。
  //    设计上「一个客户 = 一条 lead」（见 crm-odoo.ts:leadValues 注释）。
  const exLead = await searchOne('crm.lead', [
    ['partner_id', '=', cust.id],
    ['type', 'in', ['lead', 'opportunity']],
  ], ['id', 'name']);
  if (!exLead) {
    // 指派给管理员，保证在「我的客户」里可见；user_id=false 则是公海
    const adminId = (await kw('res.users', 'search', [[['login', '=', 'admin']]], { limit: 1 }))[0];
    const leadId = await kw('crm.lead', 'create', [{
      name: `${CUSTOMER.name} · 管道管件询价`,
      type: 'opportunity',
      partner_id: cust.id,
      stage_id: 1,
      user_id: adminId || false,
      expected_revenue: 0,
    }]);
    console.log(`✔ 新建商机（客户级 lead）id=${leadId}`);
  } else {
    console.log(`· 商机已存在 id=${exLead.id}`);
  }

  // 供应商
  const supplierId = {};
  for (const s of SUPPLIERS) {
    let p = await searchOne('res.partner', [['name', '=', s.name]], ['id']);
    if (!p) {
      const id = await kw('res.partner', 'create', [{ name: s.name, is_company: true, supplier_rank: 1 }]);
      supplierId[s.name] = id;
      console.log(`✔ 新建供应商 ${s.name} id=${id} (lead ${s.delay}d)`);
    } else {
      supplierId[s.name] = p.id;
      console.log(`· 供应商已存在 ${s.name} id=${p.id}`);
    }
  }

  // 产品
  const prodTmpl = {};
  for (const p of PRODUCTS) {
    let ex = await searchOne('product.template', [['default_code', '=', p.code]], ['id', 'name']);
    if (!ex) {
      const vals = {
        name: p.name,
        default_code: p.code,
        type: 'consu',
        // 🔴 Odoo 17+ 用 is_storable 控制是否跟踪库存；
        //    只写 type='consu' 会被当成「消耗品」，建 stock.quant 时报
        //    "Quants cannot be created for consumables or services"。
        is_storable: true,
        categ_id: cat,
        uom_id: p.uom === 'kg' ? uomKg : uomUnits,
        list_price: p.sale,
        sale_ok: p.kind !== 'raw',
        purchase_ok: p.kind === 'raw' || p.kind === 'buy',
      };
      const id = await kw('product.template', 'create', [vals]);
      prodTmpl[p.code] = id;
      console.log(`✔ 新建产品 ${p.code} ${p.name} id=${id}`);
    } else {
      prodTmpl[p.code] = ex.id;
      // 补 is_storable（早期版本可能建成了消耗品）
      await kw('product.template', 'write', [[ex.id], { is_storable: true }]);
      console.log(`· 产品已存在 ${p.code} id=${ex.id}`);
    }
  }

  // 供应商价格（product.supplierinfo）
  const SUPPLY_PRICE = {
    'BLT-G88-DN200': ['紧固件-A', 1.56],
    'GSK-DN200': ['垫片-A', 10.0],
    'FLG-ELL-DN600': ['法兰-B', 1500.0],
    'RAW-PLATE-Q235B': ['钢板-A', 4.5],
    'RAW-PIPE-20#': ['钢管-C', 5.05],
  };
  for (const [code, [supName, price]] of Object.entries(SUPPLY_PRICE)) {
    const ex = await searchOne('product.supplierinfo', [
      ['product_tmpl_id', '=', prodTmpl[code]],
      ['partner_id', '=', supplierId[supName]],
    ], ['id']);
    if (ex) {
      console.log(`· 供应商价已存在 ${code} ← ${supName}`);
      continue;
    }
    const delay = SUPPLIERS.find((s) => s.name === supName).delay;
    await kw('product.supplierinfo', 'create', [{
      product_tmpl_id: prodTmpl[code],
      partner_id: supplierId[supName],
      price,
      delay,
      min_qty: 1,
    }]);
    console.log(`✔ 供应商价 ${code} ← ${supName} ¥${price} / ${delay}天`);
  }

  // BOM（只给原料行，不给工序）
  for (const b of BOMS) {
    const ex = await searchOne('mrp.bom', [['product_tmpl_id', '=', prodTmpl[b.product]]], ['id']);
    if (ex) {
      console.log(`· BOM 已存在 ${b.product} id=${ex.id}`);
      continue;
    }
    const lines = [];
    for (const [rawCode, qty] of b.lines) {
      const rawProdId = (await kw('product.product', 'search',
        [[['product_tmpl_id', '=', prodTmpl[rawCode]]]], { limit: 1 }))[0];
      lines.push([0, 0, { product_id: rawProdId, product_qty: qty }]);
    }
    const id = await kw('mrp.bom', 'create', [{
      product_tmpl_id: prodTmpl[b.product],
      product_qty: b.qty,
      type: 'normal',
      bom_line_ids: lines,
    }]);
    console.log(`✔ 新建 BOM ${b.product}（${b.lines.length} 行原料，无工序）id=${id}`);
  }

  // 初始库存
  const stockLoc = (await kw('stock.location', 'search', [[['usage', '=', 'internal']]], { limit: 1 }))[0];
  if (!stockLoc) throw new Error('找不到内部库位');
  console.log(`\n内部库位 id=${stockLoc}`);

  for (const [code, qty] of Object.entries(INITIAL_STOCK)) {
    const prodId = (await kw('product.product', 'search',
      [[['product_tmpl_id', '=', prodTmpl[code]]]], { limit: 1 }))[0];
    if (!prodId) {
      console.log(`✗ 找不到 product.product for ${code}`);
      continue;
    }
    const exQuant = await searchOne('stock.quant', [
      ['product_id', '=', prodId],
      ['location_id', '=', stockLoc],
    ], ['id', 'quantity']);

    if (exQuant && Number(exQuant.quantity) > 0) {
      console.log(`· 库存已存在 ${code} = ${exQuant.quantity}`);
      continue;
    }
    if (qty === 0) {
      console.log(`· 库存 ${code} 保持 0（预期缺口）`);
      continue;
    }
    // 用盘点单写入（inventory_quantity + action_apply_inventory）
    const qid = exQuant?.id ?? await kw('stock.quant', 'create', [{
      product_id: prodId, location_id: stockLoc,
    }]);
    await kw('stock.quant', 'write', [[qid], { inventory_quantity: qty }]);
    await kw('stock.quant', 'action_apply_inventory', [[qid]]);
    console.log(`✔ 库存 ${code} = ${qty}`);
  }

  console.log('\n════════ 汇总 ════════');
  const summary = await kw('stock.quant', 'search_read',
    [[['location_id', '=', stockLoc], ['quantity', '>', 0]]],
    { fields: ['product_id', 'quantity'] });
  for (const q of summary) {
    console.log(`  ${q.product_id[1]}  ${q.quantity}`);
  }
  console.log('\n完成。');
}

main().catch((e) => {
  console.error('\n✗ 失败:', e.message);
  process.exit(1);
});
