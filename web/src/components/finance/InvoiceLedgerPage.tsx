/**
 * 发票台账 `/finance/invoices`（docs/139 §5.1）
 *
 * 原型是「资金总览」里的 view-tab，这里按本项目约定拆成独立 URL —— 四个板块的二级导航
 * 一致（每个标签可刷新、可收藏、可直开）。
 *
 * 数据：`GET /api/erp/invoices`（Odoo account.move）。
 * 行内「收款」调 `POST /api/erp/invoices/:id/payment`，与 ERP 发票页同一个接口，不是占位。
 */
import { useMemo, useState } from 'react';
import {
  AlertTriangle as AlertIcon,
  Loader2,
  Receipt as ReceiptIcon,
  Search,
  TrendingUp as TrendIcon,
  Wallet as WalletIcon,
} from 'lucide-react';
import { toast } from 'sonner';
import {
  EmptyHint,
  PageBody,
  Panel,
  Stat,
  StatGrid,
  TD,
  TH,
  TR,
  TABLE,
} from '@/components/biz/ui';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { api } from '@/api/client';
import { usePageActions } from '@/stores/page-actions';
import {
  daysFromToday,
  downloadCsv,
  dueLabel,
  isOverdue,
  money,
  outstanding,
  toCny,
  useFinanceData,
  wan,
  type FinanceInvoice,
} from './finance-data';

const STATUS_FILTERS = ['全部', '未付款', '部分付款', '已付清', '已作废', '逾期'] as const;
type StatusFilter = (typeof STATUS_FILTERS)[number];

const matchers: Record<Exclude<StatusFilter, '全部'>, (i: FinanceInvoice) => boolean> = {
  未付款: (i) => i.status === '未付款',
  部分付款: (i) => i.status === '部分付款',
  已付清: (i) => i.status === '已付清',
  已作废: (i) => i.status === '已作废',
  逾期: (i) => isOverdue(i),
};

export function InvoiceLedgerPage() {
  const { invoices, loading, error, reload } = useFinanceData();
  const [status, setStatus] = useState<StatusFilter>('全部');
  const [currency, setCurrency] = useState('all');
  const [q, setQ] = useState('');
  const [payTarget, setPayTarget] = useState<FinanceInvoice | null>(null);
  const [payAmount, setPayAmount] = useState('');
  const [saving, setSaving] = useState(false);

  const currencies = useMemo(
    () => Array.from(new Set(invoices.map((i) => i.currency).filter(Boolean))).sort(),
    [invoices],
  );

  const rows = useMemo(() => {
    const kw = q.trim().toLowerCase();
    return invoices.filter((i) => {
      if (status !== '全部' && !matchers[status](i)) return false;
      if (currency !== 'all' && i.currency !== currency) return false;
      if (!kw) return true;
      return `${i.invoice_no} ${i.partner_name} ${i.order_id ?? ''}`.toLowerCase().includes(kw);
    });
  }, [invoices, status, currency, q]);

  const kpi = useMemo(() => {
    const live = invoices.filter((i) => i.status !== '已作废');
    const totalCny = live.reduce((s, i) => s + toCny(i.total_amount || 0, i.currency), 0);
    const paidCny = live.reduce((s, i) => s + toCny(i.paid_amount || 0, i.currency), 0);
    const openCny = live.reduce((s, i) => s + toCny(outstanding(i), i.currency), 0);
    const overdue = live.filter(isOverdue);
    return {
      totalCny,
      paidCny,
      openCny,
      overdueCount: overdue.length,
      overdueCny: overdue.reduce((s, i) => s + toCny(outstanding(i), i.currency), 0),
    };
  }, [invoices]);

  /** 顶栏：导出发票（当前筛选结果）/ 登记收款入口 */
  usePageActions('finance-invoices', {
    'export-invoices': () => {
      if (!rows.length) {
        toast.info('当前没有可导出的发票');
        return;
      }
      downloadCsv(
        '发票台账',
        ['发票号', '开票日', '客户', '关联订单', '币种', '金额', '已收', '未收', '到期日', '状态'],
        rows.map((i) => [
          i.invoice_no,
          (i.invoice_date || '').slice(0, 10),
          i.partner_name,
          (i.order_id || '').replace(/^so:/, ''),
          i.currency,
          i.total_amount,
          i.paid_amount,
          outstanding(i),
          (i.due_date || '').slice(0, 10),
          i.status,
        ]),
      );
      toast.success(`已导出 ${rows.length} 张发票`);
    },
    'new-payment': () => toast.info('在发票行点「收款」登记到账'),
  });

  const openPay = (inv: FinanceInvoice) => {
    setPayTarget(inv);
    setPayAmount(String(Math.round(outstanding(inv) * 100) / 100));
  };

  const submitPay = async () => {
    if (!payTarget) return;
    const amount = Number(payAmount);
    if (!(amount > 0)) {
      toast.error('请输入有效的收款金额');
      return;
    }
    setSaving(true);
    try {
      const res = await api.post<{ warnings?: string[] }>(
        `/api/erp/invoices/${payTarget.id}/payment`,
        { amount },
      );
      const warn = res.warnings?.filter(Boolean).join('；');
      toast.success(warn ? `已记录收款（${warn}）` : '已记录收款');
      setPayTarget(null);
      await reload();
    } catch (err) {
      toast.error(err instanceof Error && err.message ? err.message : '记录收款失败');
    } finally {
      setSaving(false);
    }
  };

  return (
    <PageBody>
      <section aria-label="发票指标">
        <StatGrid>
          <Stat
            icon={TrendIcon}
            tone="navy"
            label="发票总额（折 CNY）"
            value={loading ? '—' : wan(kpi.totalCny)}
            meta={`${invoices.filter((i) => i.status !== '已作废').length} 张有效发票`}
          />
          <Stat
            icon={WalletIcon}
            tone="green"
            label="已收金额（折 CNY）"
            value={loading ? '—' : wan(kpi.paidCny)}
            meta="含预付款与尾款"
          />
          <Stat
            icon={ReceiptIcon}
            tone="bronze"
            label="未收金额（折 CNY）"
            value={loading ? '—' : wan(kpi.openCny)}
            meta="未付清发票的剩余部分"
          />
          <Stat
            icon={AlertIcon}
            tone={kpi.overdueCount ? 'red' : 'bronze'}
            label="逾期发票"
            value={loading ? '—' : String(kpi.overdueCount)}
            meta={kpi.overdueCount ? `合计 ${wan(kpi.overdueCny)}` : '当前没有逾期'}
          />
        </StatGrid>
      </section>

      <Panel>
        {/* 工具栏：状态页签（带计数）+ 币种 + 搜索 */}
        <div className="flex flex-wrap items-center gap-2 border-b border-border/60 px-5 py-3">
          <div className="flex min-w-0 items-center gap-1 overflow-x-auto">
            {STATUS_FILTERS.map((s) => {
              const count =
                s === '全部'
                  ? invoices.length
                  : invoices.filter(
                      (i) => (s === '逾期' ? isOverdue(i) : matchers[s as Exclude<StatusFilter, '全部'>](i)),
                    ).length;
              const active = status === s;
              return (
                <button
                  key={s}
                  type="button"
                  onClick={() => setStatus(s)}
                  aria-pressed={active}
                  className={[
                    'flex h-8 shrink-0 items-center gap-1.5 rounded-md px-3 text-[13px] transition-colors',
                    active
                      ? 'bg-accent font-semibold text-accent-foreground'
                      : 'text-muted-foreground hover:bg-secondary hover:text-foreground',
                  ].join(' ')}
                >
                  {s}
                  <span className="tabular-nums opacity-70">{count}</span>
                </button>
              );
            })}
          </div>

          <div className="ml-auto flex items-center gap-2">
            <select
              aria-label="币种筛选"
              value={currency}
              onChange={(e) => setCurrency(e.target.value)}
              className="h-8 rounded-md border border-input bg-background px-2 text-[13px] text-foreground"
            >
              <option value="all">全部币种</option>
              {currencies.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="搜索发票号、客户"
                className="h-8 w-56 pl-8 text-[13px]"
                aria-label="搜索发票"
              />
            </div>
          </div>
        </div>

        {loading ? (
          <div className="flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" />
            正在读取发票…
          </div>
        ) : error && !invoices.length ? (
          <EmptyHint
            title={error}
            hint="发票来自 Odoo，请确认连接后重试。"
            action={
              <Button size="sm" variant="outline" onClick={() => void reload()}>
                重新加载
              </Button>
            }
          />
        ) : rows.length === 0 ? (
          <EmptyHint
            title={invoices.length ? '没有符合筛选条件的发票' : '还没有发票'}
            hint={
              invoices.length
                ? '调整状态、币种或清空搜索。'
                : '发票在 Odoo 开立后会出现在这里（本页只读，不在财务板块新建）。'
            }
          />
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className={TABLE}>
                <thead>
                  <tr className="border-b border-border/60 bg-secondary/40">
                    {/* 原型 invoiceLedgerView 11 列；保留前端已收/未收不裁，补类型/开票日期/税额/负责人占位 */}
                    <th className={TH}>发票号码</th>
                    <th className={TH}>类型</th>
                    <th className={TH}>客户</th>
                    <th className={TH}>关联单据</th>
                    <th className={TH}>开票日期</th>
                    <th className={`${TH} text-right`}>价税合计</th>
                    <th className={`${TH} text-right`}>税额</th>
                    <th className={`${TH} text-right`}>已收</th>
                    <th className={`${TH} text-right`}>未收</th>
                    <th className={TH}>到期 / 认证</th>
                    <th className={TH}>状态</th>
                    <th className={TH}>负责人</th>
                    <th className={`${TH} text-right`}>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((inv) => {
                    const left = outstanding(inv);
                    const overdue = isOverdue(inv);
                    const days = daysFromToday(inv.due_date);
                    // 徽标口径：作废 > 已结清 > 逾期 > Odoo 原状态。
                    // 未付款一律中性灰 —— 只有"逾期"才是需要处理的事（UI-SPEC §1.1）。
                    const badgeText =
                      inv.status === '已作废'
                        ? '已作废'
                        : left <= 0.005
                          ? '已结清'
                          : overdue
                            ? '逾期'
                            : inv.status;
                    const badgeClass =
                      badgeText === '已作废'
                        ? 'bg-secondary text-muted-foreground'
                        : badgeText === '已结清'
                          ? 'bg-success-bg text-success'
                          : badgeText === '逾期'
                            ? 'bg-error-bg text-error'
                            : badgeText === '部分付款'
                              ? 'bg-warning-bg text-warning'
                              : 'bg-secondary text-muted-foreground';
                    return (
                      <tr key={inv.id} className={TR}>
                        <td className={TD}>
                          <span className="block font-mono text-xs">{inv.invoice_no}</span>
                        </td>
                        {/* 类型：模型无销项/进项标记 → 占位 */}
                        <td className={`${TD} text-muted-foreground`}>—</td>
                        <td className={TD}>
                          <span className="block max-w-[220px] truncate">{inv.partner_name}</span>
                        </td>
                        <td className={TD}>
                          <span className="font-mono text-xs text-muted-foreground">
                            {(inv.order_id || '').replace(/^so:/, '') || '—'}
                          </span>
                        </td>
                        {/* 开票日期：真值 */}
                        <td className={`${TD} tabular-nums text-muted-foreground`}>
                          {(inv.invoice_date || '').slice(0, 10) || '—'}
                        </td>
                        <td className={`${TD} text-right tabular-nums`}>
                          {money(inv.total_amount, inv.currency)}
                        </td>
                        {/* 税额：模型无字段 → 占位 */}
                        <td className={`${TD} text-right text-muted-foreground`}>—</td>
                        <td className={`${TD} text-right tabular-nums text-muted-foreground`}>
                          {money(inv.paid_amount, inv.currency)}
                        </td>
                        <td className={`${TD} text-right font-medium tabular-nums`}>
                          {money(left, inv.currency)}
                        </td>
                        <td className={TD}>
                          <span className="block text-[13px]">
                            {(inv.due_date || '').slice(0, 10) || '—'}
                          </span>
                          <span
                            className={[
                              'text-xs',
                              overdue ? 'text-destructive' : 'text-muted-foreground',
                            ].join(' ')}
                          >
                            {inv.status === '已作废'
                              ? '不计入应收'
                              : Number.isNaN(days)
                                ? '无到期日'
                                : dueLabel(inv)}
                          </span>
                        </td>
                        <td className={TD}>
                          <span
                            className={[
                              'inline-flex items-center rounded-full px-2 py-0.5 text-xs',
                              badgeClass,
                            ].join(' ')}
                          >
                            {badgeText}
                          </span>
                        </td>
                        {/* 负责人：模型无字段 → 占位 */}
                        <td className={`${TD} text-muted-foreground`}>—</td>
                        <td className={`${TD} text-right`}>
                          {left > 0.005 && inv.status !== '已作废' ? (
                            <Button
                              size="sm"
                              variant="outline"
                              className="h-7"
                              onClick={() => openPay(inv)}
                            >
                              收款
                            </Button>
                          ) : (
                            <span className="text-xs text-muted-foreground">—</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 px-5 py-2.5 text-xs text-muted-foreground">
              <span>{rows.length} 张发票</span>
              <span>金额按原币展示；折 CNY 仅用于顶部指标的量级汇总</span>
            </div>
          </>
        )}
      </Panel>

      <Dialog open={!!payTarget} onOpenChange={(open) => !open && setPayTarget(null)}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>登记收款 — {payTarget?.invoice_no}</DialogTitle>
          </DialogHeader>
          <div className="space-y-2">
            <p className="text-sm text-muted-foreground">
              {payTarget?.partner_name} · 应收{' '}
              {money(payTarget?.total_amount, payTarget?.currency)}，已收{' '}
              {money(payTarget?.paid_amount, payTarget?.currency)}
            </p>
            <label className="block text-sm font-medium" htmlFor="pay-amount">
              本次收款金额
            </label>
            <Input
              id="pay-amount"
              type="number"
              step="0.01"
              value={payAmount}
              onChange={(e) => setPayAmount(e.target.value)}
              autoFocus
            />
            <p className="text-xs text-muted-foreground">
              会写入 Odoo 并核销到这张发票；部分收款后余额会留在台账上。
            </p>
          </div>
          <div className="mt-2 flex justify-end gap-2">
            <Button variant="outline" size="sm" onClick={() => setPayTarget(null)}>
              取消
            </Button>
            <Button size="sm" onClick={() => void submitPay()} disabled={saving}>
              {saving && <Loader2 className="mr-1.5 size-3.5 animate-spin" />}
              确认收款
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </PageBody>
  );
}
