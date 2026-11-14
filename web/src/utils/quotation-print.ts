// 报价单（QUOTATION / PI）打印与导出 —— 外贸正式报价单输出。
// 数据源：trade 真实报价（GET /api/business/quotations/:id，最新版本快照）。
// 输出：浏览器打印窗口（另存为 PDF）+ 明细 CSV 下载。
//
// ⚠️ 卖方抬头与收款信息是【示例数据】（2026-09-27 按刘总要求造的对外示例版本），
//    公司、地址、电话、邮箱、银行账号均非真实主体，对着客户正式发单前必须整体替换。
//    替换点只有下面 SELLER_INFO 这一个常量。
//
// 版式与配色：两套报价单（本文件的外贸报价单、ErpPage 的 ERP 报价单）共用
// QUOTE_CSS + QUOTE_BRANDS，换色只改 DEFAULT_QUOTE_BRAND 一行。

import { api } from '../api/client';

/** 卖方抬头与收款信息（示例数据，正式对外使用前请整体替换） */
export const SELLER_INFO = {
  name: '宁波澜川管业科技有限公司',
  nameEn: 'NINGBO LANCHUAN PIPING TECHNOLOGY CO., LTD.',
  /** 抬头左侧方形标识里的大写字母（无 logo 图片时的替身） */
  mark: 'LC',
  address: '中国浙江省宁波市北仑区保税区兴业路 88 号 3 号楼（315800）',
  tel: '+86 574 8688 2100',
  email: 'sales@lanchuan-piping.com',
  website: 'www.lanchuan-piping.com',
  /** 收款信息（PI 用）。为空时模板不渲染该区块。 */
  bank: {
    beneficiary: 'NINGBO LANCHUAN PIPING TECHNOLOGY CO., LTD.',
    bankName: 'BANK OF CHINA, NINGBO BRANCH',
    accountNo: '3901 0188 0000 5678',
    swift: 'BKCHCNBJ950',
    bankAddress: 'NO. 139 YAOFENG ROAD, NINGBO, ZHEJIANG, CHINA',
  },
};

export interface QuoteBrand {
  key: string;
  label: string;
  /** 主色：标题带底色、表头底色、强调文字 */
  brand: string;
  /** 主色浅底：合计行、SAY TOTAL 条、卡片底 */
  soft: string;
  /** 主色描边 */
  line: string;
}

/** 可选色板。换色只改 DEFAULT_QUOTE_BRAND。 */
export const QUOTE_BRANDS: Record<'indigo' | 'forest' | 'bronze', QuoteBrand> = {
  indigo: { key: 'indigo', label: '深靛蓝', brand: '#1f3b63', soft: '#eef3fa', line: '#c7d6ea' },
  forest: { key: 'forest', label: '墨绿', brand: '#14532d', soft: '#edf6f0', line: '#c2ddcb' },
  bronze: { key: 'bronze', label: '暖棕金', brand: '#8a5f2e', soft: '#faf5ea', line: '#e2d3b8' },
};

/** 当前使用的色板 */
export const DEFAULT_QUOTE_BRAND: QuoteBrand = QUOTE_BRANDS.indigo;

/**
 * 报价单共用样式（两套模板都引这一份）。
 * 色值走 CSS 变量注入到 .sheet，因此同一份 CSS 能渲染任意色板。
 */
export function quoteCss(brand: QuoteBrand = DEFAULT_QUOTE_BRAND): string {
  return `
  @page { size: A4; margin: 12mm 12mm 13mm; }
  * { box-sizing: border-box; }
  html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  body {
    margin: 0; color: #1a1a1a; font-size: 11.5px; line-height: 1.5;
    font-family: "Helvetica Neue", Helvetica, Arial, "Microsoft YaHei", "PingFang SC", sans-serif;
  }
  .sheet {
    --brand: ${brand.brand};
    --brand-soft: ${brand.soft};
    --brand-line: ${brand.line};
    max-width: 186mm; margin: 0 auto;
  }
  .toolbar { position: fixed; top: 10px; right: 10px; display: flex; gap: 8px; z-index: 9; }
  .toolbar button {
    padding: 6px 14px; font-size: 12px; cursor: pointer; border-radius: 4px;
    border: 1px solid var(--brand); background: #fff; color: var(--brand);
  }
  @media print { .toolbar { display: none; } }

  /* ---------- 抬头 ---------- */
  .lh { display: flex; gap: 12px; align-items: flex-start; padding-bottom: 9px; border-bottom: 3px solid var(--brand); }
  .lh .mark {
    flex: 0 0 auto; width: 46px; height: 46px; border-radius: 9px; background: var(--brand);
    color: #fff; font-size: 18px; font-weight: 700; letter-spacing: 1px;
    display: flex; align-items: center; justify-content: center;
  }
  .lh .who { flex: 1 1 auto; }
  .lh .en { font-size: 16.5px; font-weight: 700; color: var(--brand); letter-spacing: .3px; line-height: 1.25; }
  .lh .cn { font-size: 12.5px; font-weight: 600; color: #1a1a1a; letter-spacing: 3px; margin-top: 1px; }
  .lh .meta { margin-top: 5px; font-size: 10px; color: #5b6472; line-height: 1.65; }

  /* ---------- 标题带 ---------- */
  .band {
    margin-top: 11px; background: var(--brand); color: #fff; padding: 7px 12px;
    display: flex; align-items: baseline; justify-content: space-between;
  }
  .band .t { font-size: 18px; font-weight: 700; letter-spacing: 5px; }
  .band .s { font-size: 10.5px; letter-spacing: 2px; opacity: .92; }

  /* ---------- 双方信息 ---------- */
  .parties { display: flex; gap: 10px; margin-top: 11px; align-items: stretch; }
  .parties .card {
    flex: 1 1 0; border: 1px solid #d8dee7; border-left: 3px solid var(--brand);
    border-radius: 3px; padding: 7px 10px;
  }
  .parties .card.meta { flex: 0 0 62mm; }
  .cap { font-size: 9px; font-weight: 700; letter-spacing: 1.6px; color: var(--brand); text-transform: uppercase; margin-bottom: 3px; }
  .card .nm { font-size: 12.5px; font-weight: 600; line-height: 1.35; }
  .card .ln { font-size: 10px; color: #5b6472; line-height: 1.6; }
  table.kv { width: 100%; border-collapse: collapse; }
  table.kv td { padding: 2.5px 0; font-size: 10px; border-bottom: 1px dashed #e3e8ef; }
  table.kv tr:last-child td { border-bottom: none; }
  table.kv td:first-child { color: #5b6472; }
  table.kv td:last-child { text-align: right; font-weight: 600; white-space: nowrap; }

  /* ---------- 明细表 ---------- */
  table.items { width: 100%; border-collapse: collapse; margin-top: 11px; }
  table.items thead th {
    background: var(--brand); color: #fff; font-size: 9.5px; font-weight: 600;
    letter-spacing: .4px; padding: 6px; text-align: left; border: none; line-height: 1.4;
  }
  table.items thead th .en { display: block; font-weight: 400; opacity: .88; }
  table.items tbody td { padding: 5px 6px; font-size: 10.5px; border-bottom: 1px solid #e3e8ef; vertical-align: top; }
  /* 斑马纹只作用于普通行：:not() 保证合计行/运费行的自有底色不被盖掉 */
  table.items tbody tr:nth-child(even):not(.total):not(.sumrow) td { background: #f7f9fc; }
  table.items .c { text-align: center; }
  table.items .r { text-align: right; font-variant-numeric: tabular-nums; }
  .spec { display: block; color: #5b6472; font-size: 9.5px; margin-top: 1px; }
  table.items tr.sumrow td { color: #5b6472; font-size: 10px; }
  table.items tr.total td {
    background: var(--brand-soft); border-top: 2px solid var(--brand); border-bottom: none;
    color: var(--brand); font-weight: 700; font-size: 12px; padding: 7px 6px;
  }

  /* ---------- 大写金额 ---------- */
  .say {
    margin-top: 8px; background: var(--brand-soft); border-left: 3px solid var(--brand);
    padding: 6px 10px; font-size: 10.5px;
  }
  .say b { color: var(--brand); letter-spacing: .4px; }

  /* ---------- 条款 / 收款信息 ---------- */
  .boxes { display: flex; gap: 10px; margin-top: 11px; align-items: flex-start; }
  .boxes .box { flex: 1 1 0; border: 1px solid #d8dee7; border-radius: 3px; padding: 7px 10px; }
  .boxes ol { margin: 0; padding-left: 15px; font-size: 10px; line-height: 1.65; }
  .boxes ol li { margin-bottom: 1px; }
  .boxes .rowline { font-size: 10px; line-height: 1.75; }
  .boxes .rowline b { display: inline-block; min-width: 88px; color: #5b6472; font-weight: 600; }

  /* ---------- 签字 / 页脚 ---------- */
  .sign { display: flex; gap: 26px; margin-top: 26px; }
  .sign .col { flex: 1 1 0; }
  .sign .line { border-top: 1px solid #1a1a1a; margin-top: 30px; padding-top: 4px; font-size: 10px; color: #5b6472; }
  .foot {
    margin-top: 14px; padding-top: 7px; border-top: 1px solid #d8dee7;
    text-align: center; font-size: 9px; color: #8b95a3; letter-spacing: .3px;
  }`;
}

/** 抬头区块（两套模板共用） */
export function quoteLetterheadHtml(): string {
  const s = SELLER_INFO;
  return `<div class="lh">
    <div class="mark">${esc(s.mark)}</div>
    <div class="who">
      <div class="en">${esc(s.nameEn)}</div>
      <div class="cn">${esc(s.name)}</div>
      <div class="meta">
        ${esc(s.address)}<br/>
        TEL ${esc(s.tel)} &nbsp;·&nbsp; E-MAIL ${esc(s.email)}${s.website ? ` &nbsp;·&nbsp; WEB ${esc(s.website)}` : ''}
      </div>
    </div>
  </div>`;
}

/** 页脚区块（两套模板共用）。只放短字段，避免折行后尾部分隔符落单。 */
export function quoteFooterHtml(): string {
  const s = SELLER_INFO;
  return `<div class="foot">
    ${esc(s.nameEn)} &nbsp;·&nbsp; ${esc(s.email)}${s.website ? ` &nbsp;·&nbsp; ${esc(s.website)}` : ''}
  </div>`;
}

export interface QuotationPrintItem {
  name?: unknown;
  desc?: unknown;
  description?: unknown;
  spec?: unknown;
  qty?: unknown;
  quantity?: unknown;
  unit?: unknown;
  price?: unknown;
  unit_price?: unknown;
  amount?: unknown;
  total?: unknown;
  remark?: unknown;
}

export interface QuotationPrintContext {
  /** 客户中文名（系统内名称） */
  customerName: string;
  customerCountry?: string | null;
  contactName?: string | null;
  contactTitle?: string | null;
  contactEmail?: string | null;
  contactPhone?: string | null;
}

interface QuotationApiRow {
  id: string;
  quotation_no: string;
  currency: string;
  exchange_rate: number;
  total_amount: number;
  valid_until: string | null;
  status: string;
  current_version: number;
  customer_id?: string | null;
}

interface QuotationApiVersion {
  version_no: number;
  snapshot: string;
  created_at: string;
}

const esc = (s: unknown) =>
  String(s ?? '').replace(/[&<>"]/g, (c) =>
    c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : '&quot;',
  );

/** 打印件金额统一格式：千分位 + 两位小数（ERP 报价单模板也用这个，别再用 toFixed） */
export const fmtMoney = (n: number) =>
  n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** 项字段宽容取值（快照 items 由自由 JSON 写入，字段名可能不同） */
function itemField(item: QuotationPrintItem, keys: string[]): string {
  for (const k of keys) {
    const v = item[k as keyof QuotationPrintItem];
    if (v !== undefined && v !== null && String(v) !== '') return String(v);
  }
  return '';
}

function itemNum(item: QuotationPrintItem, keys: string[]): number {
  const raw = itemField(item, keys).replace(/[^0-9.\-]/g, '');
  const n = Number(raw);
  return Number.isFinite(n) ? n : 0;
}

const ONES = [
  '', 'ONE', 'TWO', 'THREE', 'FOUR', 'FIVE', 'SIX', 'SEVEN', 'EIGHT', 'NINE',
  'TEN', 'ELEVEN', 'TWELVE', 'THIRTEEN', 'FOURTEEN', 'FIFTEEN', 'SIXTEEN',
  'SEVENTEEN', 'EIGHTEEN', 'NINETEEN',
];
const TENS = [
  '', '', 'TWENTY', 'THIRTY', 'FORTY', 'FIFTY', 'SIXTY', 'SEVENTY', 'EIGHTY', 'NINETY',
];

/** 金额大写（英文，支持到百万级；报价单 SAY TOTAL 用） */
export function amountToEnglish(n: number): string {
  const int = Math.floor(Math.abs(n));
  const cents = Math.round((Math.abs(n) - int) * 100);
  const under1000 = (v: number): string => {
    const parts: string[] = [];
    if (v >= 100) {
      parts.push(`${ONES[Math.floor(v / 100)]} HUNDRED`);
      v %= 100;
    }
    if (v >= 20) {
      parts.push(TENS[Math.floor(v / 10)]);
      v %= 10;
    }
    if (v > 0) parts.push(ONES[v]);
    return parts.join(' ');
  };
  let rest = int;
  const chunks: string[] = [];
  if (rest >= 1_000_000) {
    chunks.push(`${under1000(Math.floor(rest / 1_000_000))} MILLION`);
    rest %= 1_000_000;
  }
  if (rest >= 1000) {
    chunks.push(`${under1000(Math.floor(rest / 1000))} THOUSAND`);
    rest %= 1000;
  }
  if (rest > 0) chunks.push(under1000(rest));
  const intText = chunks.length ? chunks.join(' ') : 'ZERO';
  return cents > 0
    ? `${intText} AND CENTS ${under1000(cents)} ONLY`
    : `${intText} ONLY`;
}

/** 拉取报价真实数据（主行 + 最新版本快照） */
export async function fetchQuotationForPrint(id: string): Promise<{
  quotation: QuotationApiRow;
  snapshot: Record<string, unknown> | null;
}> {
  const d = await api.get<{
    quotation: QuotationApiRow;
    versions: QuotationApiVersion[];
  }>(`/api/business/quotations/${id}`);
  const latest = d.versions?.[0]?.snapshot;
  let snapshot: Record<string, unknown> | null = null;
  try {
    snapshot = latest ? (JSON.parse(latest) as Record<string, unknown>) : null;
  } catch {
    snapshot = null;
  }
  return { quotation: d.quotation, snapshot };
}

interface PrintRow {
  name: string;
  spec: string;
  qty: string;
  unit: string;
  price: number;
  amount: number;
}

export function buildQuotationRows(
  snapshot: Record<string, unknown> | null,
): PrintRow[] {
  const rawItems = Array.isArray(snapshot?.items)
    ? (snapshot?.items as QuotationPrintItem[])
    : [];
  return rawItems.map((it, i) => {
    const qty = itemNum(it, ['qty', 'quantity']);
    const price = itemNum(it, ['price', 'unit_price']);
    const amountRaw = itemField(it, ['amount', 'total']);
    const amount = amountRaw !== '' ? Number(amountRaw) || 0 : qty * price;
    return {
      name: itemField(it, ['name', 'desc', 'description']) || `Item ${i + 1}`,
      spec: itemField(it, ['spec']),
      qty: qty ? String(qty) : itemField(it, ['qty', 'quantity']),
      unit: itemField(it, ['unit']),
      price,
      amount,
    };
  });
}

/** 生成报价单完整 HTML（与 printQuotation 解耦，便于预览/配色试版/断言） */
export function buildQuotationHtml(
  quotation: QuotationApiRow,
  snapshot: Record<string, unknown> | null,
  ctx: QuotationPrintContext,
  brand: QuoteBrand = DEFAULT_QUOTE_BRAND,
): string {
  const rows = buildQuotationRows(snapshot);
  const currency = quotation.currency || 'USD';
  const total = Number(quotation.total_amount) || 0;
  const remark = String(snapshot?.remark ?? '');
  const today = new Date();
  const dateStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;

  const rowsHtml = rows.length
    ? rows
        .map(
          (r, i) => `<tr>
            <td class="c">${i + 1}</td>
            <td>${esc(r.name)}${r.spec ? `<span class="spec">${esc(r.spec)}</span>` : ''}</td>
            <td class="c">${esc(r.qty)}</td>
            <td class="c">${esc(r.unit)}</td>
            <td class="r">${fmtMoney(r.price)}</td>
            <td class="r">${fmtMoney(r.amount)}</td>
          </tr>`,
        )
        .join('')
    : `<tr><td class="c">1</td><td>${esc(remark || '如明细行未录入，请先在报价单中补充品名与数量')}</td><td></td><td></td><td></td><td class="r">${fmtMoney(total)}</td></tr>`;

  const buyerLines = [
    ctx.customerCountry ? esc(ctx.customerCountry) : '',
    ctx.contactName
      ? `ATTN ${esc(ctx.contactName)}${ctx.contactTitle ? ` (${esc(ctx.contactTitle)})` : ''}`
      : '',
    ctx.contactEmail ? `E-MAIL ${esc(ctx.contactEmail)}` : '',
    ctx.contactPhone ? `TEL ${esc(ctx.contactPhone)}` : '',
  ]
    .filter(Boolean)
    .join('<br/>');

  const bank = SELLER_INFO.bank;

  return `<!doctype html>
<html lang="zh">
<head>
<meta charset="utf-8"/>
<title>Quotation ${esc(quotation.quotation_no)}</title>
<style>${quoteCss(brand)}</style>
</head>
<body>
  <div class="toolbar"><button onclick="window.print()">打印 / 另存为 PDF</button></div>
  <div class="sheet">
    ${quoteLetterheadHtml()}

    <div class="band">
      <div class="t">QUOTATION</div>
      <div class="s">报 价 单 / PROFORMA INVOICE</div>
    </div>

    <div class="parties">
      <div class="card">
        <div class="cap">Buyer 买方</div>
        <div class="nm">${esc(ctx.customerName)}</div>
        ${buyerLines ? `<div class="ln">${buyerLines}</div>` : ''}
      </div>
      <div class="card meta">
        <div class="cap">Document 单据信息</div>
        <table class="kv">
          <tr><td>QUOTATION NO. 单号</td><td>${esc(quotation.quotation_no)}</td></tr>
          <tr><td>DATE 日期</td><td>${dateStr}</td></tr>
          <tr><td>VALIDITY 有效期至</td><td>${esc(quotation.valid_until || '—')}</td></tr>
          <tr><td>CURRENCY 币制</td><td>${esc(currency)}</td></tr>
          <tr><td>VERSION 版本</td><td>V${esc(quotation.current_version)}</td></tr>
          <tr><td>STATUS 状态</td><td>${esc(quotation.status)}</td></tr>
        </table>
      </div>
    </div>

    <table class="items">
      <thead>
        <tr>
          <th style="width:6%">NO.<span class="en">序号</span></th>
          <th style="width:40%">DESCRIPTION<span class="en">品名及规格</span></th>
          <th style="width:10%">QTY<span class="en">数量</span></th>
          <th style="width:10%">UNIT<span class="en">单位</span></th>
          <th style="width:17%">UNIT PRICE<span class="en">单价</span></th>
          <th style="width:17%">AMOUNT<span class="en">金额</span></th>
        </tr>
      </thead>
      <tbody>
        ${rowsHtml}
        <tr class="total">
          <td colspan="5" class="r">TOTAL 合计</td>
          <td class="r">${esc(currency)} ${fmtMoney(total)}</td>
        </tr>
      </tbody>
    </table>

    <div class="say"><b>SAY TOTAL 金额大写：</b>${esc(currency)} ${esc(amountToEnglish(total))}</div>

    <div class="boxes">
      <div class="box">
        <div class="cap">Terms &amp; Conditions 条款</div>
        <ol>
          <li>PAYMENT 付款方式：T/T（30% deposit, 70% against copy of B/L；可按订单另行约定）</li>
          <li>TRADE TERM 贸易条款：FOB / CIF（以双方确认为准）</li>
          <li>LEAD TIME 交货期：收到定金后 30-45 天（视数量与工艺）</li>
          <li>本报价单有效期至 ${esc(quotation.valid_until || '——')}，逾期需重新确认价格。</li>
          ${remark ? `<li>REMARKS 备注：${esc(remark)}</li>` : ''}
        </ol>
      </div>
      ${
        bank
          ? `<div class="box">
        <div class="cap">Beneficiary 收款信息</div>
        <div class="rowline">
          <b>收款人</b>${esc(bank.beneficiary)}<br/>
          <b>开户行</b>${esc(bank.bankName)}<br/>
          <b>A/C NO. 账号</b>${esc(bank.accountNo)}<br/>
          <b>SWIFT CODE</b>${esc(bank.swift)}<br/>
          <b>银行地址</b>${esc(bank.bankAddress)}
        </div>
      </div>`
          : ''
      }
    </div>

    <div class="sign">
      <div class="col"><div class="line">SELLER 卖方签章 / Authorized Signature</div></div>
      <div class="col"><div class="line">BUYER 买方确认 / Confirmed by Buyer</div></div>
    </div>

    ${quoteFooterHtml()}
  </div>
  <script>window.onload = function () { setTimeout(function () { window.print(); }, 300); };</script>
</body>
</html>`;
}

/** 打开浏览器打印窗口（用户在打印对话框中「另存为 PDF」即可出正式文件） */
export function printQuotation(
  id: string,
  ctx: QuotationPrintContext,
  brand: QuoteBrand = DEFAULT_QUOTE_BRAND,
): Promise<void> {
  return fetchQuotationForPrint(id).then(({ quotation, snapshot }) => {
    const html = buildQuotationHtml(quotation, snapshot, ctx, brand);
    const w = window.open('', '_blank');
    if (!w) {
      throw new Error('弹窗被拦截，请允许弹出窗口后重试');
    }
    w.document.open();
    w.document.write(html);
    w.document.close();
  });
}

/** 明细 CSV 下载（内部核算用，UTF-8 BOM 防 Excel 乱码） */
export function exportQuotationCsv(id: string, customerName: string): Promise<void> {
  return fetchQuotationForPrint(id).then(({ quotation, snapshot }) => {
    const rows = buildQuotationRows(snapshot);
    const head = ['No.', '品名', '规格', '数量', '单位', '单价', '金额'];
    const lines = [
      [`报价单号,${quotation.quotation_no}`, `客户,${customerName}`, `币制,${quotation.currency}`]
        .join('\n'),
      head.join(','),
      ...rows.map((r, i) =>
        [
          i + 1,
          r.name,
          r.spec,
          r.qty,
          r.unit,
          r.price.toFixed(2),
          r.amount.toFixed(2),
        ]
          .map((v) => `"${String(v).replace(/"/g, '""')}"`)
          .join(','),
      ),
      `"合计","","","","","${(Number(quotation.total_amount) || 0).toFixed(2)}"`,
    ];
    const blob = new Blob(['﻿' + lines.join('\n')], {
      type: 'text/csv;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${quotation.quotation_no}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  });
}
