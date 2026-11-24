/**
 * 财务板块的数据层（docs/139）
 *
 * 三张台账全部读**现有接口**，不改后端：
 *   - 发票 / 应收  → GET /api/erp/invoices（Odoo account.move out_invoice）
 *   - 收付款流水   → GET /api/erp/payments（Odoo account.payment）
 *   - 应付         → GET /api/erp/purchase-orders（未结清 = total - paid）
 *
 * 口径说明都写在 `docs/139` §2/§3：金额一律原币展示 + 括号里折 CNY 的量级，
 * 不把 USD 和 CNY 加在一起当"总额"（那是最常见的错账来源）。
 */
import { useCallback, useEffect, useState } from 'react';
import { api } from '@/api/client';

/** 发票（Odoo account.move 的引擎映射，字段见 services/erp-odoo-invoices.ts） */
export interface FinanceInvoice {
  id: string;
  invoice_no: string;
  /** Odoo sale.order 的引擎 id（`so:12`），没有关联订单时为 null */
  order_id: string | null;
  partner_id: string;
  partner_name: string;
  invoice_date: string;
  due_date: string;
  currency: string;
  /** 未付款 / 部分付款 / 已付清 / 已作废 */
  status: string;
  total_amount: number;
  paid_amount: number;
  notes?: string;
}

export interface FinancePayment {
  id: string;
  direction: '收款' | '付款';
  partner_name: string;
  invoice_no: string | null;
  purchase_no: string | null;
  amount: number;
  currency: string;
  pay_date: string;
  method: string;
  ref_no: string;
}

export interface FinancePurchase {
  id: string;
  order_no: string;
  partner_name?: string;
  order_date: string;
  expected_date?: string;
  currency: string;
  status: string;
  total_amount: number;
  paid_amount: number;
}

/** 财务看板聚合（后端已算好账龄桶 / 敞口 / 集中度，前端不再重复实现） */
export interface FinanceDashboardData {
  receivable: {
    total_cny: number;
    buckets: Record<string, number>;
    overdue_top: Array<{
      invoice_no: string;
      partner: string;
      currency: string;
      outstanding: number;
      overdue_days: number;
    }>;
  };
  /** 外贸分期计划应收（未开票）：与发票口径分列，页面上单独标注，不并入发票合计 */
  trade_receivable_total_cny?: number;
  exposure: Array<{ currency: string; receivable: number; payable: number; net_cny: number }>;
  advance_occupied_cny: number;
  concentration: Array<{ partner: string; amount_cny: number; pct: number }>;
  upcoming_due: Array<{
    invoice_no: string;
    partner: string;
    currency: string;
    outstanding: number;
    due_date: string;
  }>;
  fx_note: string;
  has_data: boolean;
}

/** 参考汇率（与后端 `FX_TO_CNY` 保持一致，只用于量级判断，页面会标注非实时牌价） */
const FX_TO_CNY: Record<string, number> = {
  USD: 7.1,
  EUR: 7.7,
  CNY: 1,
  GBP: 9.0,
  RUB: 0.078,
  AED: 1.93,
};

const SYMBOL: Record<string, string> = { CNY: '¥', USD: '$', EUR: '€', GBP: '£' };

export const currencySymbol = (currency: string) => SYMBOL[currency?.toUpperCase()] ?? '';

export const toCny = (amount: number, currency: string) =>
  amount * (FX_TO_CNY[currency?.toUpperCase()] ?? 1);

/** 原币金额：千分位 + 两位小数（财务看两位，和报价单一致） */
export function money(amount: number | null | undefined, currency = 'CNY'): string {
  const n = Number(amount ?? 0);
  if (!Number.isFinite(n)) return '—';
  const sign = n < 0 ? '-' : '';
  return `${sign}${currencySymbol(currency)}${Math.abs(n).toLocaleString('zh-CN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

/** 折人民币的量级（整数，用于 KPI 脚注） */
export function moneyCny(amount: number): string {
  return `¥${Math.round(amount).toLocaleString('zh-CN')}`;
}

/** 万元口径（KPI 主数值用，避免 8 张卡全是长数字） */
export function wan(amountCny: number): string {
  const n = Math.abs(amountCny);
  if (n >= 10000) return `¥${(amountCny / 10000).toFixed(1)}万`;
  return `¥${Math.round(amountCny).toLocaleString('zh-CN')}`;
}

/** 未收金额 */
export const outstanding = (inv: FinanceInvoice) =>
  Math.max(0, Number(inv.total_amount || 0) - Number(inv.paid_amount || 0));

/** 距今天数（正 = 还没到期，负 = 逾期） */
export function daysFromToday(date: string | null | undefined): number {
  if (!date) return Number.NaN;
  const d = new Date(`${date.slice(0, 10)}T00:00:00`);
  if (Number.isNaN(d.getTime())) return Number.NaN;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return Math.round((d.getTime() - today.getTime()) / 86400000);
}

/** 到期描述：逾期 12 天 / 还有 5 天 / 今天到期 */
export function dueLabel(inv: FinanceInvoice): string {
  const d = daysFromToday(inv.due_date);
  if (Number.isNaN(d)) return '无到期日';
  if (outstanding(inv) <= 0.005) return '已结清';
  if (d < 0) return `逾期 ${Math.abs(d)} 天`;
  if (d === 0) return '今天到期';
  return `还有 ${d} 天`;
}

export const isOverdue = (inv: FinanceInvoice) =>
  outstanding(inv) > 0.005 && daysFromToday(inv.due_date) < 0;

/** 关联单据：优先订单号，其次空 */
export const orderRefOf = (inv: FinanceInvoice) => {
  const raw = inv.order_id || '';
  return raw.replace(/^so:/, '') || '—';
};

/** 状态徽标配色：只区分"要处理"和"已完成"，不给每个状态一种颜色（UI-SPEC §1.1） */
export function statusClass(status: string): string {
  if (status === '已作废') return 'bg-secondary text-muted-foreground';
  if (status === '已付清') return 'bg-success-bg text-success';
  if (status === '部分付款') return 'bg-warning-bg text-warning';
  return 'bg-error-bg text-error';
}

/** 状态徽标（表格里的小胶囊） */
export function statusPillText(inv: FinanceInvoice): string {
  if (inv.status === '已付清' || outstanding(inv) <= 0.005) return '已结清';
  return inv.status;
}

/* ────────────────────────────── 取数 ────────────────────────────── */

export async function fetchInvoices(): Promise<FinanceInvoice[]> {
  const res = await api.get<{ invoices: FinanceInvoice[] }>('/api/erp/invoices');
  return res.invoices ?? [];
}

export async function fetchPayments(): Promise<FinancePayment[]> {
  const res = await api.get<{ payments: FinancePayment[] }>('/api/erp/payments');
  return res.payments ?? [];
}

export async function fetchPurchases(): Promise<FinancePurchase[]> {
  const res = await api.get<{ purchase_orders?: FinancePurchase[]; orders?: FinancePurchase[] }>(
    '/api/erp/purchase-orders',
  );
  return res.purchase_orders ?? res.orders ?? [];
}

export async function fetchDashboard(): Promise<FinanceDashboardData> {
  return api.get<FinanceDashboardData>('/api/business/finance/dashboard');
}

/** 银行/现金账户已过账余额（docs/147 §3）。`total_cny = null` 表示 Odoo 取不到，页面显示 `—` */
export interface CashBalance {
  as_of: string;
  total_cny: number | null;
  accounts: Array<{
    company: string;
    journal: string;
    name: string;
    type: string;
    currency: string;
    balance: number;
  }>;
  /** 已过账分录条数：为 0 说明「没录银行流水」，不是「公司没钱」 */
  posted_entries: number;
  currency: string;
  source: string;
}

export async function fetchCashBalance(): Promise<CashBalance> {
  return api.get<CashBalance>('/api/business/finance/cash-balance');
}

/**
 * 三张台账共用的一次性取数。
 *
 * 为什么合成一个 hook：四个页面互跳很频繁（看板 → 台账 → 看板），
 * 每个页面各拉一遍会让切页明显变慢；这里一次并行取三份，页面之间复用同一份结果。
 */
export function useFinanceData() {
  const [invoices, setInvoices] = useState<FinanceInvoice[]>([]);
  const [payments, setPayments] = useState<FinancePayment[]>([]);
  const [purchases, setPurchases] = useState<FinancePurchase[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    const [inv, pay, po] = await Promise.allSettled([
      fetchInvoices(),
      fetchPayments(),
      fetchPurchases(),
    ]);
    if (inv.status === 'fulfilled') setInvoices(inv.value);
    if (pay.status === 'fulfilled') setPayments(pay.value);
    if (po.status === 'fulfilled') setPurchases(po.value);
    // 发票是主数据：它失败才算失败；收付款/采购失败只影响对应区块
    if (inv.status === 'rejected') {
      const err = inv.reason;
      setError(err instanceof Error && err.message ? err.message : '发票数据加载失败');
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return { invoices, payments, purchases, loading, error, reload: load };
}

/* ────────────────────────────── 导出 ────────────────────────────── */

/** 前端生成 CSV（带 BOM，Excel 直接打开不乱码） */
export function downloadCsv(filename: string, head: string[], rows: Array<Array<string | number>>) {
  const cell = (v: string | number) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const csv = `\uFEFF${[head.map(cell).join(','), ...rows.map((r) => r.map(cell).join(','))].join('\n')}`;
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `${filename}-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}
