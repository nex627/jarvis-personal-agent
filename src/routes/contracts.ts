// ============================================================================
// 销售合同模板（SC-V1）· 挂载于 /api/business
//
//   背景：演示脚本 2.5「AI 按模板生成订单合同」此前没有模板引擎，只能列进别演清单。
//   这里补一份最小可用的合同模板：模板可读、字段可填、按真实报价/订单取数、
//   服务端渲染可打印 HTML（复用 trade.ts 报价单导出的 @page 范式，不引无头依赖）。
//
//   设计取舍（MVP）：
//   - 纯生成、不落业务表，合同号由源单号派生 → 幂等、可重复演、无需回滚；
//   - 只留一条审计（object_type=contract），不新增 schema、不改任何既有数据；
//   - 端点在 /api/business/ 前缀下，AI 走 platform_api 网关即可直接调用；
//   - 中英对照条款是模板文本，签署前必须由业务/法务复核（页面已注明）。
// ============================================================================

import { Hono } from 'hono';

import type { Variables } from '../web-context.js';
import { authMiddleware } from '../middleware/auth.js';
import type { AuthUser } from '../types.js';
import { getDb } from '../db.js';
import { listOrders } from '../services/erp-odoo-orders.js';
import { listPurchaseOrders } from '../services/erp-odoo-purchase.js';
import { writeAudit } from '../services/business/shared.js';

const contracts = new Hono<{ Variables: Variables }>();
contracts.use('*', authMiddleware);

const SELLER = {
  zh: '三施科技（SANSHI TECHNOLOGY）',
  en: 'SANSHI TECHNOLOGY CO., LTD.',
  address: '中国 · 上海（以营业执照登记地址为准）',
};

/** 模板条款：中英对照，字段用 {{...}} 占位，渲染时按真实业务数据替换。 */
const SC_V1_CLAUSES: Array<{ no: number; title: string; zh: string; en: string }> = [
  {
    no: 1, title: '商品与规格 / Commodity & Specification',
    zh: '卖方向买方供应本合同附件《货物明细》所列商品，规格、型号以明细表及双方确认的技术文件为准。',
    en: 'The Seller shall supply the goods listed in the Goods Schedule attached hereto; specifications and models are subject to the said schedule and the technical documents confirmed by both parties.',
  },
  {
    no: 2, title: '数量与价格 / Quantity & Price',
    zh: '数量、单价、币种及总金额见《货物明细》，总金额 {{total}}。允许 ±{{tolerance}}% 的溢短装，按实际出运数量结算。',
    en: 'Quantity, unit price, currency and total amount are set out in the Goods Schedule, totalling {{total}}. A tolerance of ±{{tolerance}}% is allowed and settlement shall be based on the quantity actually shipped.',
  },
  {
    no: 3, title: '贸易术语 / Trade Terms',
    zh: '按 {{incoterm}}（Incoterms® 2020）执行；风险与费用划分以该术语为准。',
    en: 'Delivery shall be {{incoterm}} (Incoterms® 2020); allocation of risks and costs follows the said rule.',
  },
  {
    no: 4, title: '付款方式 / Payment',
    zh: '{{payment}}。买方逾期付款的，卖方可顺延交期；付款以款项实际到账为准。',
    en: '{{payment}}. The Seller may postpone delivery if the Buyer delays payment; payment is deemed made only upon receipt of cleared funds.',
  },
  {
    no: 5, title: '交货期 / Delivery',
    zh: '不迟于 {{shipDate}} 完成交付；因买方未按时提供资料、未按期付款或不可抗力导致的延误，交期相应顺延。',
    en: 'Delivery shall be completed no later than {{shipDate}}; the delivery date shall be extended accordingly for delay caused by the Buyer, incomplete documentation, late payment or Force Majeure.',
  },
  {
    no: 6, title: '包装 / Packing',
    zh: '按出口标准包装，适合海运及内陆运输；包装费用已含在合同总价内（另有约定除外）。',
    en: 'Export-standard packing suitable for ocean and inland carriage; packing costs are included in the total contract value unless otherwise agreed.',
  },
  {
    no: 7, title: '装运与口岸 / Shipment & Ports',
    zh: '装运港 {{loadingPort}}，目的港 {{destinationPort}}；允许分批装运与转运，具体以订舱确认为准。',
    en: 'Port of loading: {{loadingPort}}; port of destination: {{destinationPort}}. Partial shipments and transhipment are allowed, subject to booking confirmation.',
  },
  {
    no: 8, title: '保险 / Insurance',
    zh: '按所采用的贸易术语由承担保险义务的一方投保；未约定时按行业惯例办理。',
    en: 'Insurance shall be covered by the party obliged under the agreed Incoterm; absent agreement, customary practice applies.',
  },
  {
    no: 9, title: '质量与验收 / Quality & Inspection',
    zh: '以双方确认的样品、图纸或技术标准为验收依据；买方应在货到目的港后 {{inspectionDays}} 日内完成检验并书面提出异议。',
    en: 'Acceptance is based on the samples, drawings or technical standards confirmed by both parties. The Buyer shall complete inspection and raise written objections within {{inspectionDays}} days of arrival at the destination port.',
  },
  {
    no: 10, title: '索赔 / Claims',
    zh: '属卖方责任的质量异议，经双方核实后由卖方补货、更换或折价处理；索赔总额不超过该批货物发票金额。',
    en: 'For quality discrepancies attributable to the Seller, the Seller shall, upon joint verification, replace, replenish or allow a price reduction; total claims shall not exceed the invoice value of the affected lot.',
  },
  {
    no: 11, title: '不可抗力 / Force Majeure',
    zh: '因自然灾害、战争、疫情、港口管制、政府禁令等不可预见且不可避免的事件致不能履约的，受影响方应及时书面通知并提供证明，可部分或全部免责，合同其余部分继续履行。',
    en: 'Neither party shall be liable for failure to perform caused by unforeseeable and unavoidable events including natural disaster, war, epidemic, port restrictions or government prohibition, provided prompt written notice and evidence are given; the remainder of the Contract stays in force.',
  },
  {
    no: 12, title: '争议解决 / Dispute Settlement',
    zh: '因本合同引起的争议，双方先友好协商；协商不成的，提交 {{arbitration}} 按其届时有效的仲裁规则仲裁，仲裁裁决为终局，对双方均有约束力。',
    en: 'Disputes shall first be settled amicably; failing which, they shall be submitted to {{arbitration}} for arbitration under its rules then in force. The award shall be final and binding on both parties.',
  },
  {
    no: 13, title: '其他 / Miscellaneous',
    zh: '本合同中英文本具同等效力；未尽事宜由双方书面补充，补充协议与本合同具同等效力。本合同为系统按模板生成的草稿，签署前须经业务与法务复核。',
    en: 'Both language versions are equally authentic. Matters not covered herein shall be settled by written supplementary agreement of equal effect. This Contract is a system-generated draft from a template and is subject to commercial and legal review before signature.',
  },
];

const TEMPLATES = [
  {
    id: 'SC-V1',
    name: '外贸销售合同（中英对照）',
    nameEn: 'Sales Contract (Bilingual)',
    version: 1,
    seller: SELLER,
    clauseCount: SC_V1_CLAUSES.length,
    clauses: SC_V1_CLAUSES,
    fillable: [
      'buyer', 'incoterm', 'payment', 'shipDate', 'loadingPort',
      'destinationPort', 'tolerance', 'inspectionDays', 'arbitration',
    ],
    note: '按真实报价单或销售订单取数；生成件支持 HTML / JSON / CSV；不落业务表。',
  },
  {
    id: 'PC-V1',
    name: '采购合同（中英对照，CSV 可下载）',
    nameEn: 'Purchase Contract (Bilingual, CSV export)',
    version: 1,
    seller: '供应商（取自采购单 partner_name）',
    clauseCount: SC_V1_CLAUSES.length,
    clauses: SC_V1_CLAUSES,
    fillable: [
      'payment', 'shipDate', 'loadingPort', 'destinationPort',
      'tolerance', 'inspectionDays', 'arbitration',
    ],
    note: '按 Odoo 真实采购单取数（我方为买方，供应商为卖方）；买卖条款与 SC-V1 共用、角色对调；CSV 可直接下载给 Excel。',
  },
];

type GoodsLine = {
  name: string; sku: string; qty: number; unit: string; price: number; amount: number;
};

type ContractData = {
  template: string;
  contractNo: string;
  generatedAt: string;
  source: { type: string; id: string; no: string };
  seller: typeof SELLER;
  buyer: { name: string; country: string; contact: string };
  goods: GoodsLine[];
  currency: string;
  totalAmount: number;
  terms: Record<string, string>;
  clauses: typeof SC_V1_CLAUSES;
  htmlUrl: string;
};

function esc(s: unknown): string {
  return String(s ?? '')
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function parseItems(raw: unknown): GoodsLine[] {
  let arr: unknown = raw;
  if (typeof raw === 'string') {
    try { arr = JSON.parse(raw); } catch { return []; }
  }
  if (!Array.isArray(arr)) return [];
  return arr.map((it) => {
    const r = (it ?? {}) as Record<string, unknown>;
    const qty = Number(r.qty ?? r.quantity ?? 0) || 0;
    const price = Number(r.price ?? r.unit_price ?? r.targetPrice ?? 0) || 0;
    return {
      name: String(r.name ?? r.product_name ?? r.productName ?? '（未命名商品）'),
      sku: String(r.sku ?? r.product_id ?? ''),
      qty,
      unit: String(r.unit ?? '件'),
      price,
      amount: Number(r.amount ?? (qty * price)) || 0,
    };
  });
}

function addDays(iso: string, days: number): string {
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return '以双方书面确认为准';
  return new Date(t + days * 86400000).toISOString().slice(0, 10);
}

/** 从真实业务数据组装合同字段；查不到时返回 null（不编造业务数字）。 */
async function loadContractData(
  source: string,
  id: string,
  overrides: Record<string, string>,
): Promise<ContractData | null> {
  const db = getDb();
  const type = source === 'order' ? 'order' : source === 'purchase' ? 'purchase' : 'quotation';
  let srcId = id;
  let srcNo = '';
  let customerId = '';
  let isPurchase = false;
  let supplierName = '';
  let partnerName = '';
  let currency = 'USD';
  let totalAmount = 0;
  let goods: GoodsLine[] = [];
  let shipDate = '';
  let incoterm = '';

  if (type === 'quotation') {
    const q = (id
      ? db.prepare('SELECT * FROM trade_quotations WHERE (id = ? OR quotation_no = ?) AND deleted_at IS NULL').get(id, id)
      : db.prepare("SELECT * FROM trade_quotations WHERE deleted_at IS NULL AND status IN ('已批准','已发送','已接受') ORDER BY created_at DESC LIMIT 1").get()) as Record<string, unknown> | undefined;
    if (!q) {
      // (order 兜底交给调用方) —— 报价取不到时直接失败，不用假数据凑
      return null;
    }
    srcId = String(q.id);
    srcNo = String(q.quotation_no);
    customerId = String(q.customer_id ?? '');
    currency = String(q.currency ?? 'USD');
    totalAmount = Number(q.total_amount ?? 0) || 0;
    shipDate = addDays(String(q.valid_until ?? ''), 30);
    // 明细：优先报价版本快照，回落关联询盘的 items
    const ver = db.prepare('SELECT snapshot FROM trade_quotation_versions WHERE quotation_id = ? ORDER BY version_no DESC LIMIT 1').get(srcId) as { snapshot?: string } | undefined;
    if (ver?.snapshot) {
      try { goods = parseItems((JSON.parse(ver.snapshot) as { items?: unknown }).items); } catch { /* 快照损坏 */ }
    }
    if (goods.length === 0 && q.inquiry_id) {
      const inq = db.prepare('SELECT items FROM trade_inquiries WHERE id = ?').get(String(q.inquiry_id)) as { items?: string } | undefined;
      goods = parseItems(inq?.items);
    }
  } else if (type === 'purchase') {
    // 采购合同：源单是 Odoo purchase.order。我方为买方、供应商为卖方，
    // 买卖条款与 SC-V1 共用；重点是 CSV 可直接下载（Excel 打开即可）。
    const pos = await listPurchaseOrders({ q: id.replace(/^odoo:/, ''), limit: 50 });
    const po = id
      ? pos.find((p) => p.id === id || p.order_no === id || `odoo:${p.id.replace(/^odoo:/, '')}` === id)
      : pos[0];
    if (!po) return null;
    isPurchase = true;
    srcId = po.id;
    srcNo = po.order_no;
    currency = po.currency || 'USD';
    totalAmount = Number(po.total_amount ?? 0) || 0;
    shipDate = String(po.expected_date ?? '').slice(0, 10) || '以双方书面确认为准';
    supplierName = po.partner_name || '—';
    goods = (po.lines ?? []).map((l) => ({
      name: l.product_name, sku: l.product_id, qty: l.qty,
      unit: l.unit || '件', price: l.unit_price, amount: l.amount || l.qty * l.unit_price,
    }));
  } else {
    // 订单：先查本地 trade_sales_orders，再查 Odoo 的 so:*（列表同源，不改任何数据）
    const local = db.prepare('SELECT * FROM trade_sales_orders WHERE (id = ? OR order_no = ?) AND deleted_at IS NULL').get(id, id) as Record<string, unknown> | undefined;
    // 不带 q：Odoo 的 ilike 对 "so:27" 这类带前缀的 id 不稳（实测 404）。
    // 直接取全量后按 id / 单号 / 去前缀数字多种格式匹配。
    const all = await listOrders({ limit: 500 });
    const key = id.replace(/^so:/, '').replace(/^odoo:/, '');
    const odoo = id
      ? all.find((o) =>
          o.id === id || o.order_no === id ||
          o.id.replace(/^so:/, '').replace(/^odoo:/, '') === key ||
          String(o.order_no).toLowerCase() === id.toLowerCase(),
        )
      : all[0];
    const one = local ?? (odoo as unknown as Record<string, unknown> | undefined);
    if (!one) return null;
    partnerName = String(odoo?.partner_name ?? one.partner_name ?? '');
    srcId = String(one.id ?? '');
    srcNo = String(one.order_no ?? '');
    customerId = String(one.customer_id ?? '');
    currency = String(one.currency ?? 'USD');
    totalAmount = Number(one.total_amount ?? 0) || 0;
    shipDate = String(one.delivery_date ?? one.ship_date ?? '').slice(0, 10) || '以双方书面确认为准';
    incoterm = String(one.incoterm ?? one.delivery_term ?? '');
    goods = odoo && !local
      ? (odoo.lines ?? []).map((l) => ({
          name: l.product_name, sku: l.product_id, qty: l.qty,
          unit: l.unit || '件', price: l.unit_price, amount: l.amount || l.qty * l.unit_price,
        }))
      : parseItems(one.items);
  }

  // 🔴 2026-11-25（docs/169）：客户资料改从 Odoo 取（本地 crm_customers 已删除）。
  //   国家没有落在引擎侧的客户对象里，单独读 `res.partner.country_id` 的显示名；
  //   读不到就留空，由下面回落 '—' —— 不编造国别。
  let cu: { name?: string; country?: string; contact_name?: string } | undefined;
  if (customerId) {
    const { getCustomer } = await import('../services/crm-odoo.js');
    const cust = await getCustomer(customerId);
    if (cust) {
      let country = '';
      if (cust.partner_id) {
        try {
          const { odooCallKw } = await import('../services/odoo-client.js');
          const rows = (await odooCallKw('res.partner', 'read', [[cust.partner_id]], {
            fields: ['country_id'],
          })) as Array<Record<string, unknown>>;
          const cid = rows?.[0]?.country_id;
          country = Array.isArray(cid) ? String(cid[1] ?? '') : '';
        } catch {
          // 国家取不到就留空；合同其它字段照常
        }
      }
      cu = { name: cust.name, country, contact_name: cust.contact_name };
    }
  }
  const buyerName = isPurchase
    ? SELLER.zh
    : (cu?.name ?? (type === 'order' ? (partnerName || '—') : '—'));

  const terms: Record<string, string> = {
    incoterm: overrides.incoterm || incoterm || 'FOB 上海 / FOB Shanghai',
    payment: overrides.payment || '30% T/T 订金，70% 见提单副本付清 / 30% T/T deposit, 70% against B/L copy',
    shipDate: overrides.shipDate || shipDate,
    loadingPort: overrides.loadingPort || '上海港 / Shanghai, China',
    destinationPort: overrides.destinationPort || '买方指定口岸 / Port designated by the Buyer',
    tolerance: overrides.tolerance || '5',
    inspectionDays: overrides.inspectionDays || '15',
    arbitration: overrides.arbitration || '中国国际经济贸易仲裁委员会（CIETAC，上海）',
  };

  const fmtTotal = `${totalAmount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${currency}`;
  const clauses = SC_V1_CLAUSES.map((cl) => ({
    ...cl,
    zh: cl.zh.replaceAll('{{total}}', fmtTotal)
      .replaceAll('{{tolerance}}', terms.tolerance)
      .replaceAll('{{incoterm}}', terms.incoterm)
      .replaceAll('{{payment}}', terms.payment)
      .replaceAll('{{shipDate}}', terms.shipDate)
      .replaceAll('{{loadingPort}}', terms.loadingPort)
      .replaceAll('{{destinationPort}}', terms.destinationPort)
      .replaceAll('{{inspectionDays}}', terms.inspectionDays)
      .replaceAll('{{arbitration}}', terms.arbitration),
    en: cl.en.replaceAll('{{total}}', fmtTotal)
      .replaceAll('{{tolerance}}', terms.tolerance)
      .replaceAll('{{incoterm}}', terms.incoterm)
      .replaceAll('{{payment}}', terms.payment)
      .replaceAll('{{shipDate}}', terms.shipDate)
      .replaceAll('{{loadingPort}}', terms.loadingPort)
      .replaceAll('{{destinationPort}}', terms.destinationPort)
      .replaceAll('{{inspectionDays}}', terms.inspectionDays)
      .replaceAll('{{arbitration}}', terms.arbitration),
  }));

  const qs = new URLSearchParams({ source: type, format: 'html' });
  if (id) qs.set('id', id);

  return {
    template: isPurchase ? 'PC-V1' : 'SC-V1',
    contractNo: `${isPurchase ? 'PC' : 'SC'}-${srcNo || srcId}`,
    generatedAt: new Date().toISOString(),
    source: { type, id: srcId, no: srcNo },
    seller: isPurchase
      ? { zh: supplierName, en: supplierName, address: '供应商（以采购单登记信息为准）' }
      : SELLER,
    buyer: isPurchase
      ? { name: SELLER.zh, country: '中国', contact: '采购部' }
      : {
          name: overrides.buyer || buyerName,
          country: cu?.country || '—',
          contact: cu?.contact_name || '—',
        },
    goods,
    currency,
    totalAmount,
    terms,
    clauses,
    htmlUrl: `/api/business/contracts/preview?${qs.toString()}`,
  };
}

/** CSV：给 Excel / 表格用，带 BOM 保证中文不乱码；含抬头、货物明细、条款三段。 */
function csvCell(v: unknown): string {
  const s = String(v ?? '');
  return /[",\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}
function csvRow(cells: unknown[]): string {
  return cells.map(csvCell).join(',');
}
function renderContractCsv(d: ContractData): string {
  const money = (n: number) => `${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${d.currency}`;
  const lines: string[] = [
    csvRow(['合同号', d.contractNo]),
    csvRow(['生成时间', d.generatedAt]),
    csvRow(['模板', d.template]),
    csvRow(['合同类型', d.template === 'PC-V1' ? '采购合同' : '销售合同']),
    csvRow(['源单类型', d.source.type]),
    csvRow(['源单号', d.source.no]),
    csvRow(['卖方', d.seller.zh]),
    csvRow(['买方', d.buyer.name]),
    csvRow(['联系人', d.buyer.contact]),
    csvRow(['国别', d.buyer.country]),
    csvRow(['币种', d.currency]),
    csvRow(['合同总价', money(d.totalAmount)]),
    csvRow(['贸易术语', d.terms.incoterm]),
    csvRow(['付款方式', d.terms.payment]),
    csvRow(['交货期', d.terms.shipDate]),
    csvRow(['装运港', d.terms.loadingPort]),
    csvRow(['目的港', d.terms.destinationPort]),
    '',
    csvRow(['#', '品名 / Description', 'SKU', '数量 / Qty', '单位 / Unit', '单价 / Unit Price', '金额 / Amount']),
    ...d.goods.map((g, i) => csvRow([i + 1, g.name, g.sku, g.qty, g.unit, g.price, money(g.amount)])),
    '',
    csvRow(['序号', '条款 / Clause', '中文', 'English']),
    ...d.clauses.map((cl) => csvRow([cl.no, cl.title, cl.zh, cl.en])),
    '',
    csvRow(['说明', '本文件由系统按模板依真实业务数据生成，为草稿，签署前须经业务与法务复核。']),
  ];
  return '\uFEFF' + lines.join('\r\n');
}

/** 可打印 HTML：与报价单导出同范式（@page A4 + Ctrl+P 另存 PDF）。 */
function renderContractHtml(d: ContractData): string {
  const money = (n: number) => `${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${d.currency}`;
  const rows = d.goods.map((g, i) => `
      <tr><td class="num">${i + 1}</td><td>${esc(g.name)}<div class="muted">${esc(g.sku)}</div></td>
      <td class="num">${esc(g.qty)}</td><td>${esc(g.unit)}</td>
      <td class="num">${esc(g.price)}</td><td class="num">${money(g.amount)}</td></tr>`).join('');
  const clauseHtml = d.clauses.map((cl) => `
      <div class="clause"><div class="clause-t">${cl.no}. ${esc(cl.title)}</div>
      <p>${esc(cl.zh)}</p><p class="en">${esc(cl.en)}</p></div>`).join('');
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<title>${esc(d.contractNo)} · ${esc(d.template === 'PC-V1' ? '采购合同 PURCHASE CONTRACT' : '销售合同 SALES CONTRACT')}</title>
<style>
  body { font-family: "Microsoft YaHei", "PingFang SC", sans-serif; color: #1f2937; margin: 40px; font-size: 13px; line-height: 1.6; }
  header { display:flex; justify-content:space-between; border-bottom:2px solid #1e3a8a; padding-bottom:12px; }
  .company { font-size:20px; font-weight:700; color:#1e3a8a; }
  .muted { color:#6b7280; font-size:11px; }
  h1 { text-align:center; font-size:18px; letter-spacing:2px; margin:22px 0 4px; }
  .sub { text-align:center; color:#6b7280; font-size:12px; margin-bottom:18px; }
  table.meta { width:100%; border-collapse:collapse; margin-bottom:16px; }
  table.meta td { padding:4px 8px; }
  table.items { width:100%; border-collapse:collapse; }
  table.items th, table.items td { border:1px solid #d1d5db; padding:6px 8px; text-align:left; }
  table.items th { background:#eff6ff; }
  td.num, th.num { text-align:right; }
  .total { margin-top:10px; text-align:right; font-size:15px; font-weight:700; }
  .terms { margin-top:16px; font-size:12px; }
  .terms div { padding:2px 0; }
  h2 { font-size:14px; margin:22px 0 10px; border-left:3px solid #1e3a8a; padding-left:8px; }
  .clause { margin-bottom:10px; }
  .clause-t { font-weight:700; color:#1e3a8a; font-size:12px; }
  .clause p { margin:2px 0; font-size:12px; }
  .clause .en { color:#4b5563; font-size:11px; }
  .sign { display:flex; justify-content:space-between; margin-top:36px; }
  .sign div { width:46%; border-top:1px solid #9ca3af; padding-top:8px; font-size:12px; }
  footer { margin-top:32px; border-top:1px solid #d1d5db; padding-top:10px; font-size:11px; color:#6b7280; }
  @media print { body { margin:12mm; } .noprint { display:none; } @page { size:A4; margin:14mm; } }
</style></head><body>
<header>
  <div><div class="company">${esc(d.seller.zh)}</div><div class="muted">${esc(d.seller.en)} · ${esc(d.seller.address)}</div></div>
  <div class="muted" style="text-align:right"><div><strong>${esc(d.contractNo)}</strong></div><div>日期 / Date：${esc(d.generatedAt.slice(0, 10))}</div></div>
</header>

<h1>${esc(d.template === 'PC-V1' ? '采购合同 · PURCHASE CONTRACT' : '销售合同 · SALES CONTRACT')}</h1>
<div class="sub">模板 ${esc(d.template)} ｜ 源单 / Source：${esc(d.source.no || d.source.id)}（${esc(d.source.type)}）</div>

<table class="meta">
  <tr>
    <td style="width:50%"><strong>卖方 / Seller：</strong>${esc(d.seller.zh)}</td>
    <td><strong>买方 / Buyer：</strong>${esc(d.buyer.name)}</td>
  </tr>
  <tr>
    <td><strong>联系人 / Contact：</strong>${esc(d.buyer.contact)}</td>
    <td><strong>国别 / Country：</strong>${esc(d.buyer.country)}</td>
  </tr>
  <tr>
    <td><strong>币种 / Currency：</strong>${esc(d.currency)}</td>
    <td><strong>合同状态：</strong>草稿 / DRAFT（待双方签署）</td>
  </tr>
</table>

<h2>一、货物明细 / Goods Schedule</h2>
<table class="items">
  <thead><tr><th class="num">#</th><th>品名 / Description</th><th class="num">数量 / Qty</th>
  <th>单位 / Unit</th><th class="num">单价 / Unit Price</th><th class="num">金额 / Amount</th></tr></thead>
  <tbody>${rows || '<tr><td colspan="6" class="muted">（源单无明细行，签署前须补附件）</td></tr>'}</tbody>
</table>
<div class="total">合同总价 / TOTAL：${money(d.totalAmount)}</div>

<h2>二、主要条件 / Key Terms</h2>
<div class="terms">
  <div><strong>贸易术语 / Incoterms：</strong>${esc(d.terms.incoterm)}</div>
  <div><strong>付款方式 / Payment：</strong>${esc(d.terms.payment)}</div>
  <div><strong>交货期 / Delivery：</strong>${esc(d.terms.shipDate)}</div>
  <div><strong>装运港 / Port of Loading：</strong>${esc(d.terms.loadingPort)}　<strong>目的港 / Destination：</strong>${esc(d.terms.destinationPort)}</div>
</div>

<h2>三、一般条款 / General Terms &amp; Conditions</h2>
${clauseHtml}

<div class="sign">
  <div>卖方 / The Seller<br/>授权代表：____________　日期：__________</div>
  <div>买方 / The Buyer<br/>授权代表：____________　日期：__________</div>
</div>

<footer>
  <div>本合同由三施外贸工作台按模板 ${esc(d.template)} 依源单 ${esc(d.source.no || d.source.id)} 的真实数据生成；为草稿，仅供双方审阅，签署前须经业务与法务复核。</div>
  <div>Generated from live business data · ${esc(d.contractNo)} · ${esc(d.generatedAt)}</div>
</footer>
<p class="noprint muted" style="text-align:center;margin-top:16px">提示：按 Ctrl+P 可另存为 PDF</p>
</body></html>`;
}

/** 模板清单：AI 与人都能先读到"有哪些条款、哪些字段可填"。 */
contracts.get('/contracts/templates', (c) => {
  return c.json({ templates: TEMPLATES, defaultTemplate: 'SC-V1' });
});

/**
 * 生成合同：
 *   GET /api/business/contracts/preview?source=quotation|order|purchase&id=<单号>&format=json|html|csv
 *   source=purchase → 采购合同（源单 Odoo purchase.order，CSV 可直接下载给 Excel）
 *   format=json → 结构化合同（给 AI / 网关用，含 htmlUrl）
 *   format=html → 可打印 HTML（给浏览器 / 打印 PDF 用，默认）
 *   format=csv  → 带 BOM 的 CSV（抬头 + 货物明细 + 中英条款，Excel 可直接打开）
 *   支持 buyer/incoterm/payment/shipDate/... 覆盖模板默认值。
 */
contracts.get('/contracts/preview', async (c) => {
  const user = c.get('user') as AuthUser;
  const source = String(c.req.query('source') ?? 'quotation');
  const id = String(c.req.query('id') ?? '');
  const format = String(c.req.query('format') ?? 'html').toLowerCase();
  if (!['quotation', 'order', 'purchase'].includes(source)) {
    return c.json({ error: 'source 仅支持 quotation | order | purchase' }, 400);
  }
  if (format !== 'json' && format !== 'html' && format !== 'csv') {
    return c.json({ error: 'format 仅支持 json | html | csv' }, 400);
  }
  const overrideKeys = [
    'buyer', 'incoterm', 'payment', 'shipDate', 'loadingPort',
    'destinationPort', 'tolerance', 'inspectionDays', 'arbitration',
  ];
  const overrides: Record<string, string> = {};
  for (const k of overrideKeys) {
    const v = c.req.query(k);
    if (v) overrides[k] = v;
  }

  let data: ContractData | null;
  try {
    data = await loadContractData(source, id, overrides);
  } catch (e) {
    return c.json({ error: '取源单数据失败', detail: String((e as Error).message).slice(0, 160) }, 502);
  }
  if (!data) {
    return c.json({ error: `未找到源单（source=${source} id=${id || '默认第一张'}）` }, 404);
  }

  // 生成动作留一条审计（不写业务表、不改源单）
  try {
    writeAudit({
      ownerUserId: user.id,
      actorId: user.id,
      actorKind: 'user',
      objectType: 'contract',
      objectId: data.contractNo,
      action: 'contract.generate',
      afterSummary: `template=${data.template} source=${data.source.no} total=${data.totalAmount} ${data.currency} format=${format}`,
    });
  } catch { /* 审计失败不影响生成结果 */ }

  if (format === 'json') {
    return c.json({ ok: true, contract: data });
  }
  const safeNo = data.contractNo.replace(/[^\w.-]/g, '_');
  if (format === 'csv') {
    return c.body(renderContractCsv(data), 200, {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="${safeNo}.csv"`,
      'x-contract-template': data.template,
    });
  }
  return c.body(renderContractHtml(data), 200, {
    'content-type': 'text/html; charset=utf-8',
    'content-disposition': `inline; filename="${safeNo}.html"`,
    'x-contract-template': data.template,
  });
});

/** 入口页：列出合同模板与可生成合同，便于演示直接点开（无需改前端产物）。 */
contracts.get('/contracts', async (c) => {
  const db = getDb();
  const pos = await listPurchaseOrders({ limit: 6 }).catch(() => []);
  const qs = db.prepare("SELECT quotation_no, total_amount, currency, status FROM trade_quotations WHERE deleted_at IS NULL ORDER BY created_at DESC LIMIT 6").all() as Array<Record<string, unknown>>;
  const os = db.prepare('SELECT order_no, total_amount, currency, status FROM trade_sales_orders WHERE deleted_at IS NULL ORDER BY created_at DESC LIMIT 6').all() as Array<Record<string, unknown>>;
  const link = (source: string, no: string, label: string) =>
    `<li>${esc(label)} <a href="/api/business/contracts/preview?source=${source}&id=${encodeURIComponent(no)}&format=html" target="_blank">合同 HTML</a> · <a href="/api/business/contracts/preview?source=${source}&id=${encodeURIComponent(no)}&format=csv" target="_blank">CSV</a> · <a href="/api/business/contracts/preview?source=${source}&id=${encodeURIComponent(no)}&format=json" target="_blank">JSON（AI 用）</a></li>`;
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>合同模板中心</title>
<style>body{font-family:"Microsoft YaHei",sans-serif;margin:40px;color:#1f2937;line-height:1.7}h1{color:#1e3a8a}a{color:#1d4ed8}li{margin:6px 0}.muted{color:#6b7280;font-size:12px}</style></head><body>
<h1>合同模板中心 · Contract Templates</h1>
<p>当前模板：<strong>SC-V1 外贸销售合同</strong> 与 <strong>PC-V1 采购合同</strong>（中英对照），共 ${SC_V1_CLAUSES.length} 条买卖条款。
<a href="/api/business/contracts/templates" target="_blank">查看模板全文与可填字段</a></p>
<h2>按报价单生成</h2><ul>${qs.map((q) => link('quotation', String(q.quotation_no), `${q.quotation_no} · ${q.total_amount} ${q.currency} · ${q.status}`)).join('')}</ul>
<h2>按销售订单生成</h2><ul>${os.map((o) => link('order', String(o.order_no), `${o.order_no} · ${o.total_amount} ${o.currency} · ${o.status}`)).join('')}</ul>
<h2>按采购单生成（采购合同 · CSV 下载）</h2><ul>${pos.map((p) => link('purchase', String(p.order_no), `${p.order_no} · ${p.partner_name} · ${p.total_amount} ${p.currency}`)).join('')}</ul>
<p class="muted">另支持 Odoo 订单：在地址里把 id 换成 <code>so:27</code> / <code>S00027</code>。生成件为可打印 HTML（Ctrl+P 另存 PDF）；<code>format=csv</code> 直接下载 CSV，Excel 可打开，无需 xlsx 库。<br/>
端点位于 /api/business/ 前缀下，AI 通过 platform_api 网关调用 <code>format=json</code> 即可按模板产出合同草稿。</p>
</body></html>`;
  return c.html(html);
});

export default contracts;
