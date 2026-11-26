// HC-OWN ──────────────────────────────────────────────────────────────────
// ERP 杂项：经营总览 / 规格解析 / 产品批量导入（全部以 Odoo 为准）
//
// 🔴 为什么统计也要重写：本地版是 SQL 聚合 erp_orders / erp_invoices。
//    数据切到 Odoo 后，这些表是空的 —— 不重写的话总览页会显示「本月销售 0」，
//    而且**不会报错**。这种「静默归零」比 502 更难发现。
// ──────────────────────────────────────────────────────────────────────────

import { odooCallKw } from './odoo-client.js';
import { logger } from '../logger.js';
import { parseSpecText } from './business/spec-text.js';
import {
  BusinessError,
  m2oId,
  m2oName,
  engineId,
  todayStr,
  resolveCategId,
  resolveUomId,
  composeProductDescription,
} from './erp-odoo.js';

// ══════════════════════════════════════════════════════════════════════════
// 经营总览
// ══════════════════════════════════════════════════════════════════════════

export interface ErpStatsEngine {
  sales_month: Array<{ currency: string; amount: number }>;
  receivable: Array<{ currency: string; amount: number }>;
  payable: Array<{ currency: string; amount: number }>;
  /**
   * 待开票（已确认/已发货但还没开票的金额，按币种）。
   *
   * 🔴 为什么必须单列：应收 = 已开票未收，**未开票的钱不在应收里**。
   *    验收单 S00002 已发货 66,807.11 却没开票 —— 只应收 2,500 会让用户
   *    以为「大单漏了」。两者并列才看得出「应收 2,500 + 待开票 66,807」。
   */
  to_invoice: Array<{ currency: string; amount: number }>;
  orders_by_status: Array<{ status: string; count: number }>;
  overdue_invoices: number;
  stock: { product_count: number; move_count_month: number };
  top_customers: Array<{
    partner_id: string;
    partner_name: string;
    currency: string;
    amount: number;
  }>;
}

function addTo(map: Map<string, number>, key: string, value: number) {
  map.set(key, Number(((map.get(key) || 0) + value).toFixed(2)));
}

function toList(map: Map<string, number>): Array<{ currency: string; amount: number }> {
  return [...map.entries()]
    .map(([currency, amount]) => ({ currency, amount }))
    .sort((a, b) => b.amount - a.amount);
}

export async function erpStats(): Promise<ErpStatsEngine> {
  const today = todayStr();
  const month = today.slice(0, 7);
  const year = today.slice(0, 4);

  const [sos, outInvoices, inBills, doneMoves] = await Promise.all([
    odooCallKw('sale.order', 'search_read',
      [[['state', 'in', ['sale', 'cancel']]]],
      { fields: ['id', 'state', 'delivery_status', 'invoice_status', 'date_order', 'currency_id', 'amount_untaxed', 'partner_id'], limit: 5000 },
    ) as Promise<Array<{
      id: number;
      state: string;
      delivery_status?: string;
      invoice_status?: string;
      date_order?: string | false;
      currency_id?: [number, string] | false;
      amount_untaxed?: number;
      partner_id?: [number, string] | false;
    }>>,
    odooCallKw('account.move', 'search_read',
      [[['move_type', '=', 'out_invoice'], ['state', '=', 'posted']]],
      { fields: ['id', 'amount_residual', 'currency_id', 'invoice_date_due', 'payment_state'], limit: 5000 },
    ) as Promise<Array<{
      id: number;
      amount_residual?: number;
      currency_id?: [number, string] | false;
      invoice_date_due?: string | false;
      payment_state?: string;
    }>>,
    odooCallKw('account.move', 'search_read',
      [[['move_type', '=', 'in_invoice'], ['state', '=', 'posted']]],
      { fields: ['id', 'amount_residual', 'currency_id'], limit: 5000 },
    ) as Promise<Array<{ id: number; amount_residual?: number; currency_id?: [number, string] | false }>>,
    odooCallKw('stock.move', 'search_read',
      [[['state', '=', 'done']]],
      { fields: ['id', 'product_id', 'date'], limit: 5000, order: 'date desc' },
    ) as Promise<Array<{ id: number; product_id?: [number, string] | false; date?: string | false }>>,
  ]);

  const salesMonth = new Map<string, number>();
  const byStatus = new Map<string, number>();
  const toInvoice = new Map<string, number>();
  const topCustomers = new Map<string, { pid: number; name: string; currency: string; amount: number }>();

  for (const so of sos) {
    const currency = m2oName(so.currency_id) || 'CNY';
    const date = String(so.date_order || '');
    const state = String(so.state || '');
    const delivery = String(so.delivery_status || '');

    // 状态口径与订单页完全一致（避免两处显示不同步）
    const status = state === 'cancel'
      ? '已取消'
      : delivery === 'full' || delivery === 'partial' || delivery === 'started'
        ? '已发货'
        : '已确认';
    byStatus.set(status, (byStatus.get(status) || 0) + 1);

    if (state !== 'sale') continue;
    const amount = Number(so.amount_untaxed || 0);
    if (date.startsWith(month)) addTo(salesMonth, currency, amount);
    // 待开票：invoice_status 是 Odoo 自己算的（to invoice / no / invoiced / upselling）
    if (String(so.invoice_status || '') === 'to invoice') addTo(toInvoice, currency, amount);
    if (date.startsWith(year)) {
      const pid = m2oId(so.partner_id) ?? 0;
      const key = `${pid}|${currency}`;
      const cur = topCustomers.get(key) || {
        pid,
        name: m2oName(so.partner_id) || '未知客户',
        currency,
        amount: 0,
      };
      cur.amount = Number((cur.amount + amount).toFixed(2));
      topCustomers.set(key, cur);
    }
  }

  const receivable = new Map<string, number>();
  let overdue = 0;
  for (const inv of outInvoices) {
    const residual = Number(inv.amount_residual || 0);
    if (residual > 0.005) addTo(receivable, m2oName(inv.currency_id) || 'CNY', residual);
    const due = String(inv.invoice_date_due || '');
    if (residual > 0.005 && inv.payment_state !== 'paid' && due && due < today) overdue += 1;
  }

  const payable = new Map<string, number>();
  for (const bill of inBills) {
    const residual = Number(bill.amount_residual || 0);
    if (residual > 0.005) addTo(payable, m2oName(bill.currency_id) || 'CNY', residual);
  }

  const productIds = new Set<string>();
  let moveCountMonth = 0;
  for (const mv of doneMoves) {
    const pid = m2oId(mv.product_id);
    if (pid != null) productIds.add(String(pid));
    if (String(mv.date || '').slice(0, 7) === month) moveCountMonth += 1;
  }

  const top = [...topCustomers.values()]
    .filter((x) => x.amount > 0)
    .sort((a, b) => b.amount - a.amount)
    .slice(0, 5)
    .map((x) => ({
      partner_id: x.pid ? engineId(x.pid) : '',
      partner_name: x.name,
      currency: x.currency,
      amount: x.amount,
    }));

  return {
    sales_month: toList(salesMonth),
    receivable: toList(receivable),
    payable: toList(payable),
    to_invoice: toList(toInvoice),
    orders_by_status: [...byStatus.entries()]
      .map(([status, count]) => ({ status, count }))
      .sort((a, b) => b.count - a.count),
    overdue_invoices: overdue,
    stock: {
      product_count: productIds.size,
      move_count_month: moveCountMonth,
    },
    top_customers: top,
  };
}

// ══════════════════════════════════════════════════════════════════════════
// 规格解析（粘贴识别 + 匹配现有产品）
//
// 🔴 本地版按产品表的结构化字段打分；Odoo 里没有这些字段（已并入产品说明）。
//    所以改成「在 名称 + SKU + 说明 里找特征串」，阈值仍是命中 ≥2 项，
//    宁可匹配不到，也不张冠李戴（报价选错产品比不匹配严重得多）。
// ══════════════════════════════════════════════════════════════════════════

export async function parseSpecAndMatch(text: string): Promise<{
  parsed: Record<string, string>;
  matched_product: { id: string; name: string; sku: string } | null;
}> {
  const parsed = parseSpecText(text);
  const tokens = ['std', 'pressure_class', 'size_spec', 'wall_sched', 'material', 'facing']
    .map((k) => String(parsed[k] || '').trim().toUpperCase())
    .filter(Boolean);
  if (!tokens.length) return { parsed, matched_product: null };

  const rows = (await odooCallKw('product.template', 'search_read',
    [[['sale_ok', '=', true]]],
    { fields: ['id', 'name', 'default_code', 'description'], limit: 1000 },
  )) as Array<{ id: number; name: string; default_code?: string | false; description?: string | false }>;

  let best: { score: number; row: (typeof rows)[number] } | null = null;
  for (const r of rows) {
    const hay = `${r.name || ''} ${r.default_code || ''} ${String(r.description || '').replace(/<[^>]+>/g, ' ')}`
      .toUpperCase();
    const score = tokens.filter((t) => hay.includes(t)).length;
    if (!best || score > best.score) best = { score, row: r };
  }
  if (!best || best.score < 2) return { parsed, matched_product: null };
  return {
    parsed,
    matched_product: {
      id: engineId(best.row.id),
      name: String(best.row.name || ''),
      sku: String(best.row.default_code || ''),
    },
  };
}

// ══════════════════════════════════════════════════════════════════════════
// 产品批量导入
//
// 🔴 一次 200 行封顶：每行都要跨网 RPC（create/write 各一次），
//    2000 行会跑三分钟以上，nginx 早断了，前端只会看到「网络错误」。
//    与其让用户猜，不如直接告诉他分批。
// ══════════════════════════════════════════════════════════════════════════

export const IMPORT_LIMIT = 200;

export async function importProducts(rows: unknown[]): Promise<{
  inserted: number;
  updated: number;
  skipped: Array<{ sku: string; reason: string }>;
  warnings: string[];
}> {
  if (!rows.length) throw new BusinessError('没有可导入的数据行');
  if (rows.length > IMPORT_LIMIT) {
    throw new BusinessError(`单次最多导入 ${IMPORT_LIMIT} 行（逐条写入系统，请分批）`);
  }

  const skus: string[] = [];
  for (const raw of rows) {
    const sku = String((raw as Record<string, unknown>)?.sku ?? '').trim();
    if (sku) skus.push(sku);
  }

  // 一次查出已存在的编码（含归档的，避免重复建同码产品）
  const existing = new Map<string, number>();
  if (skus.length) {
    const found = (await odooCallKw('product.template', 'search_read',
      [[['default_code', 'in', [...new Set(skus)]]]],
      { fields: ['id', 'default_code'], limit: 2000 },
    )) as Array<{ id: number; default_code?: string | false }>;
    for (const f of found) {
      const code = String(f.default_code || '');
      if (code) existing.set(code, f.id);
    }
  }

  const warnings: string[] = [];
  const skipped: Array<{ sku: string; reason: string }> = [];
  let inserted = 0;
  let updated = 0;

  for (let idx = 0; idx < rows.length; idx += 1) {
    const row = (rows[idx] ?? {}) as Record<string, unknown>;
    const sku = String(row.sku ?? '').trim();
    const name = String(row.name ?? '').trim();
    if (!sku || !name) {
      skipped.push({ sku: sku || `第 ${idx + 1} 行`, reason: 'SKU 与名称必填' });
      continue;
    }

    const vals: Record<string, unknown> = {
      default_code: sku,
      name,
      list_price: Number(row.unit_price ?? 0) || 0,
    };
    const desc = composeProductDescription(row);
    if (desc) vals.description = desc;
    if (row.category !== undefined && String(row.category || '').trim()) {
      const cid = await resolveCategId(String(row.category));
      if (cid) vals.categ_id = cid;
    }
    if (row.unit !== undefined && String(row.unit || '').trim()) {
      const uid = await resolveUomId(String(row.unit));
      if (uid) vals.uom_id = uid;
    }

    try {
      const id = existing.get(sku);
      if (id != null) {
        await odooCallKw('product.template', 'write', [[id], vals]);
        updated += 1;
      } else {
        vals.is_storable = true;
        vals.type = 'consu';
        vals.sale_ok = true;
        vals.purchase_ok = true;
        const newId = (await odooCallKw('product.template', 'create', [vals])) as number;
        // 🔴 必须记回 map：同一批里出现两次相同 SKU 时，第二行应当是「更新」而不是再建一条
        //    （实测漏了这一步：同一文件里重复的编码会变成两条产品）
        existing.set(sku, newId);
        inserted += 1;
      }
    } catch (err) {
      skipped.push({ sku, reason: (err as Error).message?.slice(0, 100) || '写入失败' });
    }
  }

  if (skipped.length) {
    warnings.push(`${skipped.length} 行未导入，原因见列表（多为分类/单位不存在或编码冲突）`);
  }
  if ((rows[0] as Record<string, unknown>)?.currency) {
    warnings.push('币种未随产品保存（Odoo 产品按公司本位币计价）');
  }
  logger.info({ inserted, updated, skipped: skipped.length }, '[erp-odoo] products imported');
  return { inserted, updated, skipped, warnings };
}
