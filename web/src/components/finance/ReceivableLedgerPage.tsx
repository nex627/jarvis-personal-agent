/**
 * 应收台账 `/finance/receivables`（docs/139 §5.3）
 *
 * 与发票台账的差别：这里**默认只看未结清**（排除已付清/已作废），并按风险排序
 * （先逾期、再临期、最后未到期），是"今天该催谁"的清单，不是发票档案。
 *
 * 原型还有「应收详情」整页（收款计划 / 催收记录时间线），需要应收分期与催收日志模型，
 * 现有数据没有 → 见 docs/138 台账，不在这里做半截。
 */
import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, CalendarClock, Loader2, Search, Wallet } from 'lucide-react';
import { useNavigate, useSearchParams } from 'react-router-dom';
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
import { toast } from 'sonner';
import { usePageActions } from '@/stores/page-actions';
import {
  daysFromToday,
  downloadCsv,
  isOverdue,
  money,
  outstanding,
  toCny,
  useFinanceData,
  wan,
} from './finance-data';

const FILTERS = ['全部未结', '逾期', '30 天内到期', '部分付款'] as const;
type Filter = (typeof FILTERS)[number];

export function ReceivableLedgerPage() {
  const { invoices, loading, error, reload } = useFinanceData();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [filter, setFilter] = useState<Filter>('全部未结');
  const [currency, setCurrency] = useState('all');
  const [q, setQ] = useState('');

  // 工作台点「逾期应收 / 90 天以上」带 ?status=逾期 进来
  useEffect(() => {
    const s = params.get('status');
    if (s && (FILTERS as readonly string[]).includes(s)) setFilter(s as Filter);
  }, [params]);

  const currencies = useMemo(
    () => Array.from(new Set(invoices.map((i) => i.currency).filter(Boolean))).sort(),
    [invoices],
  );

  /** 未结清口径：未收 > 0 且未作废 */
  const openRows = useMemo(
    () => invoices.filter((i) => outstanding(i) > 0.005 && i.status !== '已作废'),
    [invoices],
  );

  const rows = useMemo(() => {
    const kw = q.trim().toLowerCase();
    const filtered = openRows.filter((i) => {
      if (currency !== 'all' && i.currency !== currency) return false;
      if (filter === '逾期' && !isOverdue(i)) return false;
      if (filter === '30 天内到期') {
        const d = daysFromToday(i.due_date);
        if (!(d >= 0 && d <= 30)) return false;
      }
      if (filter === '部分付款' && i.status !== '部分付款') return false;
      if (!kw) return true;
      return `${i.invoice_no} ${i.partner_name} ${i.order_id ?? ''}`.toLowerCase().includes(kw);
    });
    // 风险排序：越早到期越靠前（逾期最久的在最上面）
    return filtered.sort((a, b) => daysFromToday(a.due_date) - daysFromToday(b.due_date));
  }, [openRows, filter, currency, q]);

  const kpi = useMemo(() => {
    const overdue = openRows.filter(isOverdue);
    const dueSoon = openRows.filter((i) => {
      const d = daysFromToday(i.due_date);
      return d >= 0 && d <= 30;
    });
    const paidCny = invoices
      .filter((i) => i.status !== '已作废')
      .reduce((s, i) => s + toCny(i.paid_amount || 0, i.currency), 0);
    return {
      openCny: openRows.reduce((s, i) => s + toCny(outstanding(i), i.currency), 0),
      overdue,
      overdueCny: overdue.reduce((s, i) => s + toCny(outstanding(i), i.currency), 0),
      dueSoon,
      paidCny,
    };
  }, [openRows, invoices]);

  usePageActions('finance-receivables', {
    'export-receivables': () => {
      if (!rows.length) {
        toast.info('当前没有可导出的应收');
        return;
      }
      downloadCsv(
        '应收台账',
        ['发票号', '开票日', '客户', '关联订单', '币种', '发票金额', '未收', '到期日', '账龄（天）', '状态'],
        rows.map((i) => [
          i.invoice_no,
          (i.invoice_date || '').slice(0, 10),
          i.partner_name,
          (i.order_id || '').replace(/^so:/, ''),
          i.currency,
          i.total_amount,
          outstanding(i),
          (i.due_date || '').slice(0, 10),
          daysFromToday(i.due_date),
          i.status,
        ]),
      );
      toast.success(`已导出 ${rows.length} 张应收`);
    },
  });

  const counts = useMemo(
    () => ({
      全部未结: openRows.length,
      逾期: openRows.filter(isOverdue).length,
      '30 天内到期': openRows.filter((i) => {
        const d = daysFromToday(i.due_date);
        return d >= 0 && d <= 30;
      }).length,
      部分付款: openRows.filter((i) => i.status === '部分付款').length,
    }),
    [openRows],
  );

  return (
    <PageBody>
      <section aria-label="应收指标">
        <StatGrid>
          <Stat
            icon={Wallet}
            tone="navy"
            label="应收余额（折 CNY）"
            value={loading ? '—' : wan(kpi.openCny)}
            meta={`${openRows.length} 张未结清发票`}
          />
          <Stat
            icon={AlertTriangle}
            tone={kpi.overdue.length ? 'red' : 'bronze'}
            label="逾期"
            value={loading ? '—' : String(kpi.overdue.length)}
            meta={`合计 ${wan(kpi.overdueCny)}`}
          />
          <Stat
            icon={CalendarClock}
            tone="amber"
            label="30 天内到期"
            value={loading ? '—' : String(kpi.dueSoon.length)}
            meta="需要提前提醒客户"
          />
          <Stat
            icon={Wallet}
            tone="green"
            label="已收款（折 CNY）"
            value={loading ? '—' : wan(kpi.paidCny)}
            meta="含预付款与尾款"
          />
        </StatGrid>
      </section>

      <Panel>
        <div className="flex flex-wrap items-center gap-2 border-b border-border/60 px-5 py-3">
          <div className="flex min-w-0 items-center gap-1 overflow-x-auto">
            {FILTERS.map((f) => {
              const active = filter === f;
              return (
                <button
                  key={f}
                  type="button"
                  onClick={() => setFilter(f)}
                  aria-pressed={active}
                  className={[
                    'flex h-8 shrink-0 items-center gap-1.5 rounded-md px-3 text-[13px] transition-colors',
                    active
                      ? 'bg-accent font-semibold text-accent-foreground'
                      : 'text-muted-foreground hover:bg-secondary hover:text-foreground',
                  ].join(' ')}
                >
                  {f}
                  <span className="tabular-nums opacity-70">{counts[f]}</span>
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
                placeholder="搜索发票、客户或订单"
                className="h-8 w-56 pl-8 text-[13px]"
                aria-label="搜索应收"
              />
            </div>
          </div>
        </div>

        {loading ? (
          <div className="flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" />
            正在读取应收…
          </div>
        ) : error && !invoices.length ? (
          <EmptyHint
            title={error}
            hint="应收来自 Odoo 发票，请确认连接后重试。"
            action={
              <Button size="sm" variant="outline" onClick={() => void reload()}>
                重新加载
              </Button>
            }
          />
        ) : rows.length === 0 ? (
          <EmptyHint
            title={openRows.length ? '没有符合筛选条件的应收' : '没有未结清的应收'}
            hint={
              openRows.length
                ? '切换筛选或清空搜索。'
                : '发票全部结清（或还没开票）时，这里为空。'
            }
          />
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className={TABLE}>
                <thead>
                  <tr className="border-b border-border/60 bg-secondary/40">
                    <th className={TH}>发票</th>
                    <th className={TH}>客户</th>
                    <th className={TH}>关联订单</th>
                    <th className={`${TH} text-right`}>发票金额</th>
                    <th className={`${TH} text-right`}>未收</th>
                    <th className={TH}>到期日</th>
                    <th className={TH}>账龄</th>
                    <th className={TH}>状态</th>
                    {/* 原型 receivablesPage 有负责人 + 操作列，模型无负责人字段 → 占位 */}
                    <th className={TH}>负责人</th>
                    <th className={`${TH} text-right`}>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((inv) => {
                    const days = daysFromToday(inv.due_date);
                    const overdue = isOverdue(inv);
                    return (
                      <tr key={inv.id} className={TR}>
                        <td className={TD}>
                          <span className="block font-mono text-xs">{inv.invoice_no}</span>
                          <span className="text-xs text-muted-foreground">
                            开票 {(inv.invoice_date || '').slice(0, 10) || '—'}
                          </span>
                        </td>
                        <td className={TD}>
                          <span className="block max-w-[220px] truncate">{inv.partner_name}</span>
                        </td>
                        <td className={TD}>
                          <span className="font-mono text-xs text-muted-foreground">
                            {(inv.order_id || '').replace(/^so:/, '') || '—'}
                          </span>
                        </td>
                        <td className={`${TD} text-right tabular-nums`}>
                          {money(inv.total_amount, inv.currency)}
                        </td>
                        <td className={`${TD} text-right font-medium tabular-nums`}>
                          {money(outstanding(inv), inv.currency)}
                        </td>
                        <td className={`${TD} tabular-nums`}>
                          {(inv.due_date || '').slice(0, 10) || '—'}
                        </td>
                        <td className={TD}>
                          <span
                            className={[
                              'inline-flex items-center rounded-full px-2 py-0.5 text-xs',
                              overdue
                                ? 'bg-error-bg text-error'
                                : days >= 0 && days <= 30
                                  ? 'bg-warning-bg text-warning'
                                  : 'bg-secondary text-muted-foreground',
                            ].join(' ')}
                          >
                            {Number.isNaN(days)
                              ? '无到期日'
                              : days < 0
                                ? `逾期 ${Math.abs(days)} 天`
                                : days === 0
                                  ? '今天到期'
                                  : `还有 ${days} 天`}
                          </span>
                        </td>
                        <td className={`${TD} text-muted-foreground`}>
                          {inv.status === '部分付款' ? '部分收款' : '待收款'}
                        </td>
                        <td className={`${TD} text-muted-foreground`}>—</td>
                        <td className={`${TD} text-right`}>
                          {/* 【docs/145 §2.1】应收详情整页：发票信息/收款进度用真值，
                              收款计划/催收时间线无模型 → 详情页内明确空态，不编造 */}
                          <button
                            type="button"
                            className="text-xs text-primary hover:underline"
                            onClick={() => navigate(`/finance/receivables/${encodeURIComponent(inv.id)}`)}
                          >
                            详情
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 px-5 py-2.5 text-xs text-muted-foreground">
              <span>{rows.length} 张未结清发票</span>
              <span>按到期日排序，最该催的排在最上面</span>
            </div>
          </>
        )}
      </Panel>
    </PageBody>
  );
}
