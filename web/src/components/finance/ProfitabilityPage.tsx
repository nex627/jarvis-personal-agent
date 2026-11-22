/**
 * 客户与订单盈利（`/finance/profitability`，原型 `profitabilityPage`）
 *
 * ## 一句话：这页现在只能算收入，算不出毛利
 *
 * 毛利 = 收入 − 成本。我们有收入（发票），**没有成本**：
 * 采购单里是供应商报价，不含运费/关税/退税/制造费用，拿它当"成本"会算出一个
 * 看起来很专业的假毛利率（比不显示更危险——有人会拿它定价）。
 *
 * 所以本页的处理原则：
 *   1. 收入、订单数、客户数、月度趋势 **全部真实**（来自发票）；
 *   2. 毛利、毛利率 **一律显示 `—`**，并在页头写明缺什么；
 *   3. 不按"毛利"给空表——表里其它列是满的，只有这两列空，用户能看懂缺的是哪一块；
 *   4. 右栏「观察」不做 AI 结论，只写从数据里直接数出来的事实（收入最高、集中度、逾期）。
 *
 * 原型标题叫「客户与订单盈利」。**不改名**——导航标签、原型、文档三处要对得上；
 * 靠页头副标题把"为什么没有毛利"说清楚，比换个名字藏起来更诚实。
 *
 * ## 客户不含链接
 *
 * 发票只带 `partner_name`，没有 CRM 客户 ID。所以客户名不做成链接——
 * 用名字去猜 id 会跳到错误的客户（同名、改名都会错），宁可少一个入口。
 */
import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowDownLeft,
  Boxes,
  Loader2,
  RefreshCw,
  Sparkles,
  TrendingUp,
  Users,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { BarRow, EmptyHint, PageBody, Panel, Stat, StatGrid, TABLE, TD, TH, TR } from '@/components/biz/ui';
import { usePageActions } from '@/stores/page-actions';
import {
  downloadCsv,
  isOverdue,
  moneyCny,
  outstanding,
  toCny,
  useFinanceData,
  wan,
} from './finance-data';

type Period = 'month' | 'quarter' | 'year';

const PERIODS: Array<{ key: Period; label: string }> = [
  { key: 'month', label: '本月' },
  { key: 'quarter', label: '本季度' },
  { key: 'year', label: '本年' },
];

/** 周期起点（含当天）：本月 1 日 / 本季首月 1 日 / 1 月 1 日 */
function periodStart(p: Period, now = new Date()): string {
  const y = now.getFullYear();
  const m = now.getMonth();
  const d =
    p === 'month'
      ? new Date(y, m, 1)
      : p === 'quarter'
        ? new Date(y, Math.floor(m / 3) * 3, 1)
        : new Date(y, 0, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const monthOf = (date: string | null | undefined) => String(date ?? '').slice(0, 7);

export function ProfitabilityPage() {
  const navigate = useNavigate();
  const { invoices, loading, error, reload } = useFinanceData();
  const [period, setPeriod] = useState<Period>('year');

  /** 周期内发票（按开票日） */
  const scoped = useMemo(() => {
    const from = periodStart(period);
    return invoices.filter((inv) => {
      const d = String(inv.invoice_date ?? '').slice(0, 10);
      return d >= from && inv.status !== '已作废';
    });
  }, [invoices, period]);

  const revenueCny = useMemo(
    () => scoped.reduce((s, inv) => s + toCny(Number(inv.total_amount ?? 0), inv.currency), 0),
    [scoped],
  );

  /** 按客户汇总（收入降序） */
  const byCustomer = useMemo(() => {
    const map = new Map<string, { name: string; orders: Set<string>; revenue: number; invoices: number }>();
    for (const inv of scoped) {
      const name = inv.partner_name || '未命名客户';
      const cur = map.get(name) ?? { name, orders: new Set<string>(), revenue: 0, invoices: 0 };
      if (inv.order_id) cur.orders.add(inv.order_id);
      cur.revenue += toCny(Number(inv.total_amount ?? 0), inv.currency);
      cur.invoices += 1;
      map.set(name, cur);
    }
    return [...map.values()].sort((a, b) => b.revenue - a.revenue);
  }, [scoped]);

  /** 按订单汇总：只统计能对上订单的发票（order_id 为空的不硬凑） */
  const byOrder = useMemo(() => {
    const map = new Map<string, { order: string; customer: string; month: string; revenue: number }>();
    for (const inv of scoped) {
      if (!inv.order_id) continue;
      const cur = map.get(inv.order_id) ?? {
        order: inv.order_id,
        customer: inv.partner_name || '—',
        month: monthOf(inv.invoice_date),
        revenue: 0,
      };
      cur.revenue += toCny(Number(inv.total_amount ?? 0), inv.currency);
      map.set(inv.order_id, cur);
    }
    return [...map.values()].sort((a, b) => b.revenue - a.revenue);
  }, [scoped]);

  /** 近 3 个月收入趋势（真实；毛利没有，所以只画收入） */
  const monthly = useMemo(() => {
    const now = new Date();
    const list: Array<{ month: string; revenue: number }> = [];
    for (let i = 2; i >= 0; i -= 1) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      const revenue = invoices
        .filter((inv) => monthOf(inv.invoice_date) === key && inv.status !== '已作废')
        .reduce((s, inv) => s + toCny(Number(inv.total_amount ?? 0), inv.currency), 0);
      list.push({ month: key, revenue });
    }
    return list;
  }, [invoices]);

  /** 观察：从数据里直接数出来的事实，不做推断 */
  const observations = useMemo(() => {
    const out: string[] = [];
    if (byCustomer.length === 0) return out;
    const top = byCustomer[0];
    out.push(`收入最高：${top.name}，${moneyCny(top.revenue)}，占周期收入 ${Math.round((top.revenue / Math.max(revenueCny, 1)) * 100)}%`);
    const top3 = byCustomer.slice(0, 3).reduce((s, c) => s + c.revenue, 0);
    if (byCustomer.length > 3) {
      out.push(`前 3 名客户占 ${Math.round((top3 / Math.max(revenueCny, 1)) * 100)}%，集中度${top3 / Math.max(revenueCny, 1) > 0.7 ? '偏高，需关注单一客户依赖' : '在可控范围'}`);
    }
    const overdue = invoices.filter((i) => isOverdue(i));
    if (overdue.length > 0) {
      const amt = overdue.reduce((s, i) => s + toCny(outstanding(i), i.currency), 0);
      out.push(`有 ${overdue.length} 张发票逾期未收，合计 ${moneyCny(amt)}——收入已确认但现金没回来`);
    }
    const noOrder = scoped.filter((i) => !i.order_id).length;
    if (noOrder > 0) out.push(`${noOrder} 张发票没有关联销售订单，无法归到订单维度`);
    return out;
  }, [byCustomer, revenueCny, invoices, scoped]);

  const exportCsv = () => {
    downloadCsv(
      '客户收入',
      ['客户', '订单数', '发票数', '收入（折 CNY）', '毛利', '毛利率'],
      byCustomer.map((c) => [c.name, c.orders.size, c.invoices, Math.round(c.revenue), '—', '—']),
    );
  };

  // 顶栏「导出分析」接真实动作（页面内不再重复放按钮，与单证页同一条规矩）
  usePageActions('finance-profitability', { 'export-profitability': exportCsv });

  return (
    <PageBody>
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-[11px] uppercase tracking-wider text-muted-foreground">
            FINANCE · PROFITABILITY
          </p>
          <h1 className="mt-0.5 text-lg font-semibold text-foreground">客户与订单盈利</h1>
          <p className="mt-1 text-[11px] text-muted-foreground">
            按客户与订单拆收入。<strong className="text-foreground">成本未接入</strong>
            （采购价不含运费/关税/退税/制造费用），所以毛利与毛利率一律显示「—」，
            不用供应商报价冒充成本。
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            className="h-8 text-[11px]"
            onClick={() => navigate('/finance')}
          >
            <ArrowDownLeft className="mr-1 size-3" /> 财务看板
          </Button>
          <Button size="sm" variant="ghost" className="h-8 text-[11px]" onClick={() => void reload()}>
            <RefreshCw className={['size-3', loading ? 'animate-spin' : ''].join(' ')} />
          </Button>
        </div>
      </header>

      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[11px] text-muted-foreground">统计周期</span>
        <div className="inline-flex overflow-hidden rounded-lg border border-border">
          {PERIODS.map((p) => {
            const active = p.key === period;
            return (
              <button
                key={p.key}
                type="button"
                onClick={() => setPeriod(p.key)}
                aria-current={active ? 'page' : undefined}
                className={[
                  'px-3 py-1.5 text-xs font-medium transition-colors',
                  active
                    ? 'bg-primary text-primary-foreground'
                    : 'bg-background text-muted-foreground hover:text-foreground',
                ].join(' ')}
              >
                {p.label}
              </button>
            );
          })}
        </div>
        <span className="ml-auto text-[11px] text-muted-foreground">
          按开票日统计 · 已排除作废发票
        </span>
      </div>

      <StatGrid>
        <Stat
          icon={TrendingUp}
          label="营业收入"
          value={revenueCny > 0 ? wan(revenueCny) : '—'}
          meta={`${scoped.length} 张发票`}
          tone="navy"
        />
        <Stat
          icon={Boxes}
          label="订单数"
          value={byOrder.length}
          meta={scoped.length - byOrder.length > 0 ? `${scoped.length - byOrder.length} 张发票无订单号` : '全部有订单号'}
          tone="bronze"
        />
        <Stat
          icon={Users}
          label="客户数"
          value={byCustomer.length}
          meta={byCustomer.length ? `单客户均 ${wan(revenueCny / byCustomer.length)}` : '—'}
          tone="green"
        />
        <Stat
          icon={Sparkles}
          label="毛利率"
          value="—"
          meta="缺成本：需订单成本表"
          tone="amber"
        />
      </StatGrid>

      {error ? (
        <div className="rounded-xl border border-border/70 bg-card">
          <EmptyHint title="发票数据加载失败" hint={error} />
        </div>
      ) : loading ? (
        <div className="flex items-center justify-center gap-2 py-16 text-xs text-muted-foreground">
          <Loader2 className="size-4 animate-spin" /> 正在汇总收入…
        </div>
      ) : scoped.length === 0 ? (
        <div className="rounded-xl border border-border/70 bg-card">
          <EmptyHint
            title={`${PERIODS.find((p) => p.key === period)?.label}没有开票记录`}
            hint="换个更长的周期，或在发票台账里确认本期是否已开票。"
            action={
              <Button size="sm" variant="outline" className="h-8 text-[11px]" onClick={() => setPeriod('year')}>
                切到本年
              </Button>
            }
          />
        </div>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[1fr_320px] lg:items-start">
          <div className="flex flex-col gap-4">
            <Panel
              title="客户收入"
              subtitle="按收入排序；毛利列待成本接入后才有值"
              action={<span className="text-[11px] text-muted-foreground">{byCustomer.length} 位客户</span>}
            >
              <div className="overflow-x-auto">
                <table className={TABLE}>
                  <thead>
                    <tr className="border-b border-border/60">
                      <th className={TH}>客户</th>
                      <th className={TH}>订单数</th>
                      <th className={TH}>发票数</th>
                      <th className={TH}>收入</th>
                      <th className={TH}>毛利</th>
                      <th className={TH}>毛利率</th>
                    </tr>
                  </thead>
                  <tbody>
                    {byCustomer.map((c) => (
                      <tr key={c.name} className={TR}>
                        <td className={TD}>
                          <span className="block text-[13px] font-medium text-foreground">{c.name}</span>
                        </td>
                        <td className={[TD, 'text-[13px] tabular-nums'].join(' ')}>{c.orders.size}</td>
                        <td className={[TD, 'text-[13px] tabular-nums'].join(' ')}>{c.invoices}</td>
                        <td className={[TD, 'text-[13px] tabular-nums'].join(' ')}>{moneyCny(c.revenue)}</td>
                        <td className={[TD, 'text-[13px] text-muted-foreground'].join(' ')}>—</td>
                        <td className={[TD, 'text-[13px] text-muted-foreground'].join(' ')}>—</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="border-t border-border/60 bg-secondary/50 px-5 py-2.5 text-[11px] text-muted-foreground">
                客户名不做成链接：发票只带客户名称、没有 CRM 客户 ID，按名字猜 id 会跳到错误的客户。
              </p>
            </Panel>

            <Panel title="订单收入" subtitle="只统计能对上销售订单的发票">
              {byOrder.length === 0 ? (
                <EmptyHint
                  title="周期内没有带订单号的发票"
                  hint="发票的 order_id 为空时不硬凑到订单维度——凭客户名猜订单会把账算到别的单上。"
                />
              ) : (
                <div className="overflow-x-auto">
                  <table className={TABLE}>
                    <thead>
                      <tr className="border-b border-border/60">
                        <th className={TH}>订单</th>
                        <th className={TH}>客户</th>
                        <th className={TH}>月份</th>
                        <th className={TH}>收入</th>
                        <th className={TH}>成本</th>
                        <th className={TH}>毛利率</th>
                      </tr>
                    </thead>
                    <tbody>
                      {byOrder.map((o) => (
                        <tr key={o.order} className={TR}>
                          <td className={TD}>
                            <span className="block text-[13px] font-medium text-foreground">{o.order}</span>
                          </td>
                          <td className={[TD, 'text-[13px]'].join(' ')}>{o.customer}</td>
                          <td className={[TD, 'text-[12px] text-muted-foreground'].join(' ')}>{o.month}</td>
                          <td className={[TD, 'text-[13px] tabular-nums'].join(' ')}>{moneyCny(o.revenue)}</td>
                          <td className={[TD, 'text-[13px] text-muted-foreground'].join(' ')}>—</td>
                          <td className={[TD, 'text-[13px] text-muted-foreground'].join(' ')}>—</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              <p className="border-t border-border/60 bg-secondary/50 px-5 py-2.5 text-[11px] text-muted-foreground">
                订单标识是引擎内部 id（`so:12`），发票上没有订单号——要显示 SO 号需要后端按 order_id join 销售订单。
              </p>
            </Panel>
          </div>

          <div className="flex flex-col gap-4">
            <Panel title="月度趋势" subtitle="近 3 个月已开票收入">
              <ul className="space-y-3 px-5 pb-4">
                {monthly.map((m) => (
                  <BarRow
                    key={m.month}
                    label={m.month}
                    value={m.revenue > 0 ? wan(m.revenue) : '—'}
                    pct={
                      m.revenue > 0
                        ? Math.round((m.revenue / Math.max(...monthly.map((x) => x.revenue), 1)) * 100)
                        : 0
                    }
                    tone="navy"
                  />
                ))}
              </ul>
            </Panel>

            <Panel title="产品毛利" subtitle="需要按产品归集的成本">
              <EmptyHint title="产品维度未接入" hint="成本未接入前，产品毛利无从算起。补齐订单成本表后这里会自动有值。" />
            </Panel>

            <Panel title="观察" subtitle="从当前数据直接数出来的，不是推断">
              {observations.length === 0 ? (
                <EmptyHint title="暂无可观察项" hint="周期内没有收入数据。" />
              ) : (
                <ul className="space-y-2 px-5 pb-4 text-[11px] text-muted-foreground">
                  {observations.map((o) => (
                    <li key={o} className="flex gap-1.5">
                      <span className="mt-1.5 size-1 shrink-0 rounded-full bg-brand-500" />
                      <span>{o}</span>
                    </li>
                  ))}
                </ul>
              )}
            </Panel>
          </div>
        </div>
      )}
    </PageBody>
  );
}

export default ProfitabilityPage;
