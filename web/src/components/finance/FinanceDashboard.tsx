/**
 * 财务看板（资金总览）—— 按原型 `financeHomePage()` 重排（docs/139 §3）
 *
 * 8 张指标卡四列两行 + 两栏（左：账龄/逾期临期；右：资金风险/多币种敞口/近 30 天到期）。
 *
 * 与原型的两处差异是**故意的**，理由写在 docs/139 §3/§4：
 *   - 原型「逾期应付 / 90 天以上应付」→ 本系统「本月付款 / 90+ 天超期应收」：
 *     采购单只有 `expected_date`（预计到货），拿它当付款到期日算逾期会冤枉供应商；
 *   - 原型左列「客户授信」不做：系统没有授信模型，凭发票累计硬算额度是无源之水。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowRightLeft,
  BadgeCheck,
  CalendarClock,
  Coins,
  Percent,
  Receipt,
  Sparkles,
  Wallet,
} from 'lucide-react';
import {
  BarRow,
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
import { toast } from 'sonner';
import { usePageActions } from '@/stores/page-actions';
import { invokeDigitalEmployee } from '@/utils/agent-bridge';
import {
  daysFromToday,
  dueLabel,
  fetchDashboard,
  isOverdue,
  downloadCsv,
  money,
  moneyCny,
  outstanding,
  toCny,
  useFinanceData,
  wan,
  type FinanceDashboardData,
} from './finance-data';

/** 账龄桶（后端 agingBucket 口径：按到期日起算，0-30 含未到期） */
const BUCKETS = [
  { key: '0-30', label: '未到期及 30 天内', tone: 'green' as const },
  { key: '31-60', label: '逾期 31–60 天', tone: 'amber' as const },
  { key: '61-90', label: '逾期 61–90 天', tone: 'amber' as const },
  { key: '90+', label: '逾期 90 天以上', tone: 'red' as const },
];

export function FinanceDashboard() {
  const navigate = useNavigate();
  const { invoices, payments, purchases, loading, error, reload } = useFinanceData();
  const [dash, setDash] = useState<FinanceDashboardData | null>(null);
  const [dashError, setDashError] = useState<string | null>(null);

  const loadDash = useCallback(async () => {
    try {
      setDash(await fetchDashboard());
      setDashError(null);
    } catch (err) {
      setDashError(err instanceof Error && err.message ? err.message : '资金聚合加载失败');
    }
  }, []);

  useEffect(() => {
    void loadDash();
  }, [loadDash]);

  const kpi = useMemo(() => {
    const open = invoices.filter((i) => outstanding(i) > 0.005 && i.status !== '已作废');
    const overdue = open.filter(isOverdue);
    const arOpenCny = open.reduce((s, i) => s + toCny(outstanding(i), i.currency), 0);
    /**
     * 账龄桶在本地算，理由：上一版「应收余额」取聚合接口、「逾期」取发票，
     * 两个来源（聚合还含外贸分期计划）混在一屏会出现"逾期 102 万 > 应收 33 万"。
     * 现在全页统一按发票口径，未开票的分期计划单独一行标注。
     */
    const buckets: Record<string, number> = { '0-30': 0, '31-60': 0, '61-90': 0, '90+': 0 };
    for (const inv of open) {
      // daysFromToday：正数=还没到期，负数=已逾期；桶按"距到期过了几天"分，
      // 所以取反。上一版直接用正负号判断，导致所有逾期都掉进第一个桶（实测发现）。
      const days = daysFromToday(inv.due_date);
      const aging = Number.isNaN(days) ? 0 : -days;
      const amount = toCny(outstanding(inv), inv.currency);
      if (aging <= 30) buckets['0-30'] += amount;
      else if (aging <= 60) buckets['31-60'] += amount;
      else if (aging <= 90) buckets['61-90'] += amount;
      else buckets['90+'] += amount;
    }
    const arTotalCny = arOpenCny;

    const thisMonth = new Date().toISOString().slice(0, 7);
    const inThisMonth = payments.filter((p) => (p.pay_date || '').startsWith(thisMonth));
    const collectedCny = inThisMonth
      .filter((p) => p.direction === '收款')
      .reduce((s, p) => s + toCny(p.amount, p.currency), 0);
    const paidCny = inThisMonth
      .filter((p) => p.direction === '付款')
      .reduce((s, p) => s + toCny(p.amount, p.currency), 0);

    // 平均账期：只统计有到期日的发票，避免"无账期"把均值拉到 0
    const terms = invoices
      .map((i) => {
        const a = new Date(`${(i.invoice_date || '').slice(0, 10)}T00:00:00`).getTime();
        const b = new Date(`${(i.due_date || '').slice(0, 10)}T00:00:00`).getTime();
        return Number.isNaN(a) || Number.isNaN(b) ? null : Math.round((b - a) / 86400000);
      })
      .filter((v): v is number => v != null && v >= 0);
    const avgTerm = terms.length
      ? Math.round(terms.reduce((s, v) => s + v, 0) / terms.length)
      : null;

    // 应付：采购单未结清（排除已取消）
    const payable = purchases.filter((p) => p.status !== '已取消');
    const apOpenCny = payable.reduce(
      (s, p) => s + toCny(Math.max(0, (p.total_amount || 0) - (p.paid_amount || 0)), p.currency),
      0,
    );
    const unsettled = payable.filter((p) => (p.total_amount || 0) - (p.paid_amount || 0) > 0.005);

    const ar90 = open
      .filter((i) => daysFromToday(i.due_date) < -90)
      .reduce((s, i) => s + toCny(outstanding(i), i.currency), 0);
    const dueSoon = open.filter((i) => {
      const d = daysFromToday(i.due_date);
      return d >= 0 && d <= 30;
    });

    return {
      open,
      overdue,
      buckets,
      arTotalCny,
      tradeUninvoicedCny: dash?.trade_receivable_total_cny ?? 0,
      collectedCny,
      paidCny,
      avgTerm,
      apOpenCny,
      unsettled,
      ar90,
      dueSoon,
      netCny: arTotalCny - apOpenCny,
      maxOverdueDays: overdue.reduce(
        (m, i) => Math.max(m, Math.abs(daysFromToday(i.due_date))),
        0,
      ),
    };
  }, [invoices, payments, purchases, dash]);

  /**
   * AI 财务简报：复用既有数字员工桥（不是新能力）。
   * 原型这个按钮在顶栏；本系统顶栏已被"导出/登记收款"占满，放到风险视图底部，
   * 语义更贴（就在它要分析的数字下面）。
   */
  const askFinanceStaff = async () => {
    const ok = await invokeDigitalEmployee(
      'intent-assess',
      '【财务简报】请基于 ERP 发票与收付款数据做一次资金风险简报：\n' +
        '- 应收账龄结构与超期客户\n- 多币种敞口与垫资占用\n- 客户信用集中度\n' +
        '- 输出：三个最需要本周处理的风险点 + 建议动作',
      { title: '财务简报', subtitle: '财务经营顾问 · 资金风险三件事' },
    );
    if (!ok) toast.error('未找到可用工作台');
  };

  /** 逾期与临期：按到期日升序（最该处理的在最上面） */
  const riskRows = useMemo(
    () =>
      [...kpi.open]
        .sort((a, b) => daysFromToday(a.due_date) - daysFromToday(b.due_date))
        .slice(0, 6),
    [kpi.open],
  );

  /** 顶栏动作（BusinessSubNav 的 finance 页注册项）：报销单 + 导出两份账龄 + 登记收款入口 */
  usePageActions('finance', {
    'open-expenses': () => {
      // 本地直链：VITE_ODOO_URL 可覆盖，默认 localhost:8069；menu_id=524 是「报销单」实查 id。
      const base = (
        import.meta.env.VITE_ODOO_URL as string | undefined
      )?.replace(/\/+$/, '') || 'http://localhost:8069';
      window.open(
        `${base}/web?menu_id=524`,
        '_blank',
        'noopener,noreferrer',
      );
      toast.info('已打开 ERP 报销单（需 ERP 账号登录）');
    },
    'export-ar-aging': () => {
      const rows = BUCKETS.map((b) => [
        b.label,
        Math.round(dash?.receivable.buckets?.[b.key] ?? 0),
      ]);
      rows.push(['合计', Math.round(kpi.arTotalCny)]);
      downloadCsv('应收账龄', ['账龄区间', '未收金额（折 CNY）'], rows);
      toast.success('已导出应收账龄');
    },
    'export-ap-payables': () => {
      const rows = kpi.unsettled.map((p) => [
        p.order_no,
        p.partner_name ?? '',
        (p.expected_date || '').slice(0, 10),
        money(p.total_amount, p.currency),
        money(p.paid_amount, p.currency),
        money(Math.max(0, (p.total_amount || 0) - (p.paid_amount || 0)), p.currency),
      ]);
      downloadCsv(
        '应付未结清',
        ['采购单', '供应商', '预计到货', '金额', '已付', '未付'],
        rows,
      );
      toast.success(`已导出 ${rows.length} 张未结清采购单`);
    },
    'new-payment': () => {
      navigate('/finance/invoices');
      toast.info('在发票行点「收款」登记到账');
    },
  });

  const topConcentration = dash?.concentration?.[0];
  const busy = loading || (!dash && !dashError);

  if (error && !invoices.length) {
    return (
      <PageBody>
        <Panel title="财务数据加载失败">
          <EmptyHint
            title={error}
            hint="发票来自 Odoo，请确认 Odoo 连接可用后重试。"
            action={
              <Button size="sm" variant="outline" onClick={() => void reload()}>
                重新加载
              </Button>
            }
          />
        </Panel>
      </PageBody>
    );
  }

  return (
    <PageBody>
      {/* 8 张指标卡：四列两行（原型 kpi-grid eight） */}
      <section aria-label="资金指标">
        <StatGrid>
          <Stat
            icon={Wallet}
            tone="navy"
            label="应收余额"
            value={busy ? '—' : wan(kpi.arTotalCny)}
            meta={`${kpi.open.length} 张发票未结清`}
            onClick={() => navigate('/finance/receivables')}
          />
          <Stat
            icon={AlertTriangle}
            tone={kpi.overdue.length ? 'red' : 'bronze'}
            label="逾期应收"
            value={busy ? '—' : wan(kpi.overdue.reduce((s, i) => s + toCny(outstanding(i), i.currency), 0))}
            meta={
              kpi.overdue.length
                ? `${kpi.overdue.length} 笔 · 最长 ${kpi.maxOverdueDays} 天`
                : '当前没有逾期'
            }
            onClick={() => navigate('/finance/receivables?status=逾期')}
          />
          <Stat
            icon={Coins}
            tone="green"
            label="本月回款"
            value={busy ? '—' : wan(kpi.collectedCny)}
            meta={`${payments.filter((p) => p.direction === '收款' && (p.pay_date || '').startsWith(new Date().toISOString().slice(0, 7))).length} 笔收款（折 CNY）`}
            onClick={() => navigate('/finance/payments')}
          />
          <Stat
            icon={CalendarClock}
            tone="bronze"
            label="平均账期"
            value={busy ? '—' : kpi.avgTerm == null ? '—' : `${kpi.avgTerm} 天`}
            meta={`未来 30 天到期 ${kpi.dueSoon.length} 笔`}
            onClick={() => navigate('/finance/invoices')}
          />
          <Stat
            icon={Receipt}
            tone="amber"
            label="应付余额"
            value={busy ? '—' : wan(kpi.apOpenCny)}
            meta={`${kpi.unsettled.length} 张采购单未结清`}
            onClick={() => navigate('/erp/purchases')}
          />
          <Stat
            icon={ArrowRightLeft}
            tone="bronze"
            label="本月付款"
            value={busy ? '—' : wan(kpi.paidCny)}
            meta="按付款流水（折 CNY）"
            onClick={() => navigate('/finance/payments')}
          />
          <Stat
            icon={Percent}
            tone={kpi.ar90 > 0 ? 'red' : 'bronze'}
            label="90 天以上超期应收"
            value={busy ? '—' : wan(kpi.ar90)}
            meta={kpi.ar90 > 0 ? '优先催收，已计入逾期' : '没有超过 90 天的欠款'}
            onClick={() => navigate('/finance/receivables?status=逾期')}
          />
          <Stat
            icon={BadgeCheck}
            tone={kpi.netCny >= 0 ? 'green' : 'red'}
            label="净资金占用"
            value={busy ? '—' : wan(kpi.netCny)}
            meta="应收 − 应付（折 CNY）"
            onClick={() => navigate('/finance/receivables')}
          />
        </StatGrid>
      </section>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_360px]">
        {/* ── 左栏：账龄 + 逾期临期 ── */}
        <div className="flex min-w-0 flex-col gap-4">
          <Panel
            title="应收账龄"
            subtitle="按未收金额与到期日分桶 · 折人民币"
            action={
              <Button
                size="sm"
                variant="outline"
                className="h-8"
                onClick={() => navigate('/finance/receivables')}
              >
                打开应收台账
              </Button>
            }
          >
            {kpi.arTotalCny > 0 ? (
              <ul className="flex flex-col gap-3 px-5 pb-5">
                {BUCKETS.map((b) => {
                  const amount = kpi.buckets[b.key] ?? 0;
                  const pct =
                    kpi.arTotalCny > 0 ? Math.round((amount / kpi.arTotalCny) * 100) : 0;
                  return (
                    <BarRow
                      key={b.key}
                      label={b.label}
                      value={`${moneyCny(amount)} · ${pct}%`}
                      pct={pct}
                      tone={b.tone}
                    />
                  );
                })}
                {kpi.tradeUninvoicedCny > 0 && (
                  <li className="text-xs leading-5 text-muted-foreground">
                    另有外贸分期计划应收 {moneyCny(kpi.tradeUninvoicedCny)}（未开票，不计入上面的账龄）
                  </li>
                )}
              </ul>
            ) : (
              <EmptyHint
                title="还没有未结清的发票"
                hint="发票在 Odoo 开立后，账龄结构会自动出现在这里。"
              />
            )}
          </Panel>

          <Panel title="逾期与临期" subtitle="按到期日排序 · 每行可直达发票台账">
            {riskRows.length === 0 ? (
              <EmptyHint
                title="没有待跟进的应收"
                hint="未结清发票为零时，这里不会有内容。"
              />
            ) : (
              <div className="overflow-x-auto">
                <table className={TABLE}>
                  <thead>
                    <tr className="border-y border-border/60 bg-secondary/40">
                      <th className={TH}>客户</th>
                      <th className={TH}>发票</th>
                      <th className={TH}>到期日</th>
                      <th className={`${TH} text-right`}>未收</th>
                      <th className={TH}>状态</th>
                    </tr>
                  </thead>
                  <tbody>
                    {riskRows.map((inv) => {
                      const overdue = isOverdue(inv);
                      return (
                        <tr key={inv.id} className={TR}>
                          <td className={TD}>
                            <span className="block truncate font-medium">{inv.partner_name}</span>
                          </td>
                          <td className={TD}>
                            <span className="font-mono text-xs text-muted-foreground">
                              {inv.invoice_no}
                            </span>
                          </td>
                          <td className={TD}>
                            <span
                              className={overdue ? 'text-destructive' : 'text-muted-foreground'}
                            >
                              {(inv.due_date || '').slice(0, 10) || '—'}
                            </span>
                          </td>
                          <td className={`${TD} text-right font-medium tabular-nums`}>
                            {money(outstanding(inv), inv.currency)}
                          </td>
                          <td className={TD}>
                            <span
                              className={[
                                'inline-flex items-center rounded-full px-2 py-0.5 text-xs',
                                overdue
                                  ? 'bg-error-bg text-error'
                                  : 'bg-secondary text-muted-foreground',
                              ].join(' ')}
                            >
                              {dueLabel(inv)}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>
        </div>

        {/* ── 右栏：风险视图 / 敞口 / 近 30 天到期 ── */}
        <div className="flex min-w-0 flex-col gap-4">
          <Panel title="资金风险视图" subtitle="垫资、超期与客户集中度">
            <dl className="flex flex-col gap-2.5 px-5 pb-5">
              <div className="flex items-baseline justify-between gap-2">
                <dt className="text-[13px] text-muted-foreground">垫资占用（付款 − 收款）</dt>
                <dd className="text-sm font-semibold tabular-nums">
                  {moneyCny(dash?.advance_occupied_cny ?? 0)}
                </dd>
              </div>
              <div className="flex items-baseline justify-between gap-2">
                <dt className="text-[13px] text-muted-foreground">90+ 天超期应收</dt>
                <dd
                  className={[
                    'text-sm font-semibold tabular-nums',
                    kpi.ar90 > 0 ? 'text-destructive' : '',
                  ].join(' ')}
                >
                  {moneyCny(kpi.ar90)}
                </dd>
              </div>
              <div className="flex items-baseline justify-between gap-2">
                <dt className="text-[13px] text-muted-foreground">最大客户应收占比</dt>
                <dd
                  className="max-w-[190px] truncate text-right text-sm font-semibold tabular-nums"
                  title={topConcentration?.partner}
                >
                  {topConcentration
                    ? `${topConcentration.pct}% · ${topConcentration.partner}`
                    : '—'}
                </dd>
              </div>
              {dash?.concentration?.length ? (
                <ul className="mt-1 flex flex-col gap-2.5">
                  {dash.concentration.map((c) => (
                    <BarRow
                      key={c.partner}
                      label={c.partner}
                      value={`${c.pct}% · ${moneyCny(c.amount_cny)}`}
                      pct={c.pct}
                      tone={c.pct >= 40 ? 'red' : c.pct >= 25 ? 'amber' : 'navy'}
                    />
                  ))}
                </ul>
              ) : null}
              <p className="text-xs leading-5 text-muted-foreground">
                单客户 ≥ 40% 标红：一单坏账伤全局，建议分散或投保出口信用险。
              </p>
              <Button
                variant="outline"
                size="sm"
                className="mt-1 h-8 w-full gap-1.5"
                onClick={() => void askFinanceStaff()}
              >
                <Sparkles className="size-4" />
                让 AI 生成资金风险三件事
              </Button>
            </dl>
          </Panel>

          <Panel title="多币种敞口" subtitle="应收 / 应付 / 净敞口（折 CNY）">
            {dash?.exposure?.length ? (
              <div className="overflow-x-auto">
                <table className={TABLE}>
                  <thead>
                    <tr className="border-y border-border/60 bg-secondary/40">
                      <th className={TH}>币种</th>
                      <th className={`${TH} text-right`}>应收</th>
                      <th className={`${TH} text-right`}>应付</th>
                      {/* 原型 5 列：净敞口=原币应收-应付，折人民币=净敞口×汇率（docs/145 §2.0 #6） */}
                      <th className={`${TH} text-right`}>净敞口</th>
                      <th className={`${TH} text-right`}>折人民币</th>
                    </tr>
                  </thead>
                  <tbody>
                    {dash.exposure.map((e) => (
                      <tr key={e.currency} className={TR}>
                        <td className={`${TD} font-medium`}>{e.currency}</td>
                        <td className={`${TD} text-right tabular-nums`}>
                          {e.receivable.toLocaleString('zh-CN')}
                        </td>
                        <td className={`${TD} text-right tabular-nums text-muted-foreground`}>
                          {e.payable.toLocaleString('zh-CN')}
                        </td>
                        <td className={`${TD} text-right font-medium tabular-nums`}>
                          {(e.receivable - e.payable).toLocaleString('zh-CN')}
                        </td>
                        <td className={`${TD} text-right tabular-nums`}>
                          {moneyCny(e.net_cny)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <EmptyHint title="暂无在途外币敞口" hint="有外币发票或付款后自动出现。" />
            )}
          </Panel>

          <Panel title="未来 30 天到期" subtitle="催收提醒">
            {dash?.upcoming_due?.length ? (
              <ul className="flex flex-col gap-2 px-5 pb-5">
                {dash.upcoming_due.map((d) => (
                  <li key={d.invoice_no} className="flex items-center gap-2 text-[13px]">
                    <span className="w-12 shrink-0 font-mono text-xs text-muted-foreground">
                      {d.due_date.slice(5, 10)}
                    </span>
                    <span className="min-w-0 flex-1 truncate">{d.partner}</span>
                    <span className="shrink-0 tabular-nums text-muted-foreground">
                      {money(d.outstanding, d.currency)}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <EmptyHint title="近 30 天无到期应收" />
            )}
          </Panel>

          <p className="px-1 text-xs leading-5 text-muted-foreground">
            {dash?.fx_note ?? '汇率取参考常量，仅用于量级判断'}。口径：应收 = 发票未收部分；
            应付 = 采购单未付部分；记账与报税不在本系统范围。
          </p>
        </div>
      </div>
    </PageBody>
  );
}
