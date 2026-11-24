/**
 * 现金流与授信（`/finance/cashflow`，原型 `cashflowPage`）
 *
 * ## 与原型的根本差异：我们没有现金预算表
 *
 * 原型有一张 `DB.cashflow`（13 周预算，每周流入/流出）和 `DB.cashStart`（期初余额）。
 * 我们两者都没有。所以这一页**不能画完整现金预测**——画出来就是编的。
 *
 * 能画的是**已知债权债务的到期分布**：
 *   流入 ← 已开票未收款的发票，按 `due_date` 落周（真实）
 *   流出 ← 已下采购单未付款的部分，按 `expected_date` 落周（近似，见下）
 *
 * 这两条都不是"现金预测"：工资、税费、租金、设备款一概没有。所以：
 *   1. 图表标题写「已知应收应付到期分布」，不写「现金预测」；
 *   2. 期初现金取 **Odoo 银行/现金日记账的已过账余额**（真值，docs/147），
 *      期末余额 = 期初 + 13 周净额，标注「预测」；
 *   3. 全周到期的应收应付都为 0 时，显示空态并说明缺什么，**不画 13 根 0 柱**——
 *      0 柱会被读成"预测未来没钱进来"，比空白更误导（docs/142 §3.6 的原始风险）。
 *
 * ⚠️ 2026-11-24 更正：这里原来写「没有账户余额表，所以期初现金显示 `—`」——**是错的**。
 * Odoo 本来就有日记账 + `asset_cash` 科目 + 已过账分录，一条 read_group 就能算。
 * 实测（docs/147 §1）两个 `BNK1` 日记账余额都是 0，因为**没录银行流水**，
 * 不是系统算不出。所以现在照实显示 0，并在 meta 里用「未录银行流水」说清原因 ——
 * `¥0.00` 单独出现会被读成"公司没钱"。
 *
 * ## 为什么可以用 `expected_date` 近似支出
 *
 * 财务看板那页明确写过「采购单只有 expected_date（预计到货），拿它当付款到期日算逾期
 * 会冤枉供应商」——那条讲的是**逾期判定**，判错要担责任。这里是**时间分布估算**，
 * 偏差只影响柱子高低，不影响任何结论，且图上标注了"以预计到货日近似，实际付款以对账为准"。
 *
 * ## 授信：整块空态
 *
 * 没有 `credit_limits` 表，也没有评级模型。授信额度不能由发票累计硬算
 * （那等于把"已经赊了多少"当成"允许赊多少"）。所以授信卡整块空态 + 说明，不给假额度。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  Info,
  Loader2,
  RefreshCw,
  Wallet,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { usePageActions } from '@/stores/page-actions';
import { EmptyHint, PageBody, Panel, Stat, StatGrid } from '@/components/biz/ui';
import {
  daysFromToday,
  downloadCsv,
  fetchCashBalance,
  fetchDashboard,
  isOverdue,
  money,
  moneyCny,
  outstanding,
  toCny,
  useFinanceData,
  wan,
  type CashBalance,
  type FinanceDashboardData,
} from './finance-data';

/** 情景系数（照抄原型：基准 1/1、乐观 1.12/0.96、保守 0.9/1.08） */
const SCENARIOS = [
  { key: 'base', label: '基准', inFactor: 1, outFactor: 1 },
  { key: 'optimistic', label: '乐观', inFactor: 1.12, outFactor: 0.96 },
  { key: 'conservative', label: '保守', inFactor: 0.9, outFactor: 1.08 },
] as const;

type ScenarioKey = (typeof SCENARIOS)[number]['key'];

const WEEKS = 13;

/** 本周一 00:00（用本地时区；getDay 里 0 是周日，要挪到 7） */
function startOfWeek(d: Date): Date {
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const dow = (x.getDay() + 6) % 7;
  x.setDate(x.getDate() - dow);
  return x;
}

const ymd = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

interface WeekBucket {
  label: string;
  from: string;
  to: string;
  inflow: number;
  outflow: number;
}

export function CashflowPage() {
  const navigate = useNavigate();
  const { invoices, purchases, loading, error, reload } = useFinanceData();
  const [dash, setDash] = useState<FinanceDashboardData | null>(null);
  const [cash, setCash] = useState<CashBalance | null>(null);
  const [scenario, setScenario] = useState<ScenarioKey>('base');

  const loadDash = useCallback(async () => {
    try {
      setDash(await fetchDashboard());
    } catch {
      // 敞口区块降级为空态，不影响主图
      setDash(null);
    }
  }, []);

  const loadCash = useCallback(async () => {
    try {
      setCash(await fetchCashBalance());
    } catch {
      // 期初现金回落到 `—`，不拿 0 冒充
      setCash(null);
    }
  }, []);

  useEffect(() => {
    void loadDash();
    void loadCash();
  }, [loadDash, loadCash]);

  const factors = SCENARIOS.find((s) => s.key === scenario) ?? SCENARIOS[0];

  /** 13 周分桶：应收按发票到期日，应付按采购预计日 */
  const weeks = useMemo<WeekBucket[]>(() => {
    const base = startOfWeek(new Date());
    const buckets: WeekBucket[] = [];
    for (let i = 0; i < WEEKS; i += 1) {
      const from = new Date(base);
      from.setDate(base.getDate() + i * 7);
      const to = new Date(from);
      to.setDate(from.getDate() + 7);
      buckets.push({
        label: `${from.getMonth() + 1}/${from.getDate()}`,
        from: ymd(from),
        to: ymd(to),
        inflow: 0,
        outflow: 0,
      });
    }

    const weekOf = (date: string | null | undefined): WeekBucket | null => {
      if (!date) return null;
      const day = String(date).slice(0, 10);
      if (!day) return null;
      return buckets.find((b) => day >= b.from && day < b.to) ?? null;
    };

    for (const inv of invoices) {
      // 作废发票不算（钱不会来）；已逾期的不算（属于"逾期"，在资金提醒里单列，
      // 混进"未来流入"会把旧账算成新钱 —— 2026-11-22 注入数据实测出的口径错误）
      if (inv.status === '已作废') continue;
      const dd = daysFromToday(inv.due_date);
      if (dd === null || dd < 0) continue;
      const left = outstanding(inv);
      if (left <= 0) continue;
      const bucket = weekOf(inv.due_date);
      if (bucket) bucket.inflow += toCny(left, inv.currency);
    }

    for (const po of purchases) {
      const left = Number(po.total_amount ?? 0) - Number(po.paid_amount ?? 0);
      if (left <= 0) continue;
      // expected_date 是预计到货，不是付款日 —— 只用于分布估算，见文件头注释
      const bucket = weekOf(po.expected_date);
      if (bucket) bucket.outflow += toCny(left, po.currency);
    }

    return buckets;
  }, [invoices, purchases]);

  /** 情景系数只作用于已知项，不凭空造出运营支出 */
  const scaled = useMemo(
    () =>
      weeks.map((w) => ({
        ...w,
        inflow: Math.round(w.inflow * factors.inFactor),
        outflow: Math.round(w.outflow * factors.outFactor),
      })),
    [weeks, factors],
  );

  const totalIn = scaled.reduce((s, w) => s + w.inflow, 0);
  const totalOut = scaled.reduce((s, w) => s + w.outflow, 0);
  const hasAnyFlow = weeks.some((w) => w.inflow > 0 || w.outflow > 0);
  const maxBar = Math.max(...scaled.flatMap((w) => [w.inflow, w.outflow]), 1);

  /** 期末余额（预测）= 期初已过账余额 + 13 周净额。期初取不到就不给数（docs/147 §2.1） */
  const closingBalance = cash?.total_cny == null ? null : cash.total_cny + totalIn - totalOut;

  /** 未来 30 天到期应收（原型第 4 张 KPI，这张是真数据） */
  const due30 = useMemo(() => {
    return invoices.reduce((s, inv) => {
      if (inv.status === '已作废') return s;
      const left = outstanding(inv);
      if (left <= 0) return s;
      const d = daysFromToday(inv.due_date);
      if (d === null || d < 0 || d > 30) return s;
      return s + toCny(left, inv.currency);
    }, 0);
  }, [invoices]);

  const overdueInvoices = useMemo(() => invoices.filter((i) => isOverdue(i)), [invoices]);
  const overdueCny = overdueInvoices.reduce((s, i) => s + toCny(outstanding(i), i.currency), 0);

  // 顶栏「导出预测」接真实动作：导出的就是图上这 13 行，不另算一套
  usePageActions('finance-cashflow', {
    'export-cashflow': () => {
      downloadCsv(
        '应收应付到期分布',
        ['周起始', '周结束', '流入（折 CNY）', '流出（折 CNY）', '净额（折 CNY）'],
        scaled.map((w) => [w.from, w.to, Math.round(w.inflow), Math.round(w.outflow), Math.round(w.inflow - w.outflow)]),
      );
    },
  });

  return (
    <PageBody>
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-[11px] uppercase tracking-wider text-muted-foreground">
            FINANCE · CASHFLOW
          </p>
          <h1 className="mt-0.5 text-lg font-semibold text-foreground">现金流与授信</h1>
          <p className="mt-1 text-[11px] text-muted-foreground">
            按周看已知的应收到期与应付到期。这是<strong className="text-foreground">已知账目的时间分布</strong>，
            不是完整现金预测——工资、税费、租金等运营支出未录入。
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
          <Button size="sm" variant="outline" className="h-8 text-[11px]" onClick={() => { void reload(); void loadCash(); }}>
            <RefreshCw className={['mr-1 size-3', loading ? 'animate-spin' : ''].join(' ')} /> 刷新
          </Button>
        </div>
      </header>

      {/* 情景切换 + 系数说明 */}
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[11px] text-muted-foreground">情景</span>
        <div className="inline-flex overflow-hidden rounded-lg border border-border">
          {SCENARIOS.map((s) => {
            const active = s.key === scenario;
            return (
              <button
                key={s.key}
                type="button"
                onClick={() => setScenario(s.key)}
                aria-current={active ? 'page' : undefined}
                className={[
                  'px-3 py-1.5 text-xs font-medium transition-colors',
                  active
                    ? 'bg-primary text-primary-foreground'
                    : 'bg-background text-muted-foreground hover:text-foreground',
                ].join(' ')}
              >
                {s.label}
              </button>
            );
          })}
        </div>
        <span className="ml-auto text-[11px] text-muted-foreground">
          {factors.label}情景 · 流入 ×{factors.inFactor} / 流出 ×{factors.outFactor}
          <span className="ml-1 opacity-70">（系数只用于敏感性演示）</span>
        </span>
      </div>

      <StatGrid>
        <Stat
          icon={Wallet}
          label="期初现金"
          value={cash?.total_cny == null ? '—' : moneyCny(cash.total_cny)}
          meta={
            !cash
              ? '读取失败'
              : cash.source === 'unavailable'
                ? 'Odoo 取不到账户余额'
                : cash.posted_entries === 0
                  ? `${cash.accounts.length} 个银行账户 · 未录银行流水`
                  : `${cash.accounts.length} 个账户 · 已过账 ${cash.posted_entries} 笔`
          }
          tone="bronze"
        />
        <Stat
          icon={ArrowDownLeft}
          label={`未来 ${WEEKS} 周已知流入`}
          value={hasAnyFlow ? wan(totalIn) : '—'}
          meta={`${WEEKS} 周内到期的未收发票`}
          tone="green"
        />
        <Stat
          icon={ArrowUpRight}
          label={`未来 ${WEEKS} 周已知流出`}
          value={hasAnyFlow ? wan(totalOut) : '—'}
          meta="按采购预计到货日近似"
          tone="amber"
        />
        <Stat
          icon={AlertTriangle}
          label="未来 30 天到期应收"
          value={due30 > 0 ? wan(due30) : '—'}
          meta={due30 > 0 ? '真数据：按发票到期日折算' : '30 天内没有到期发票'}
          tone="navy"
          onClick={() => navigate('/finance/receivables')}
        />
      </StatGrid>

      <Panel
        title={`${WEEKS} 周应收应付到期分布`}
        subtitle="绿色为流入（未收发票），棕色为流出（未付采购单）；柱下方为该周净额"
        action={
          <div className="flex items-center gap-3 text-[11px] text-muted-foreground">
            <span className="flex items-center gap-1">
              <i className="inline-block size-2 rounded-sm bg-success" aria-hidden /> 流入
            </span>
            <span className="flex items-center gap-1">
              <i className="inline-block size-2 rounded-sm bg-bronze-400" aria-hidden /> 流出
            </span>
          </div>
        }
      >
        {error ? (
          <EmptyHint title="发票数据加载失败" hint={error} />
        ) : loading ? (
          <div className="flex items-center justify-center gap-2 py-16 text-xs text-muted-foreground">
            <Loader2 className="size-4 animate-spin" /> 正在汇总到期账目…
          </div>
        ) : !hasAnyFlow ? (
          // §3.6 的红线：不画 0 柱。全部为 0 时给空态，说明缺的是什么
          <EmptyHint
            title={`未来 ${WEEKS} 周没有已知的应收或应付到期`}
            hint={`两种可能：① 当前没有未收发票/未付采购单；② 账目到期日都落在 ${WEEKS} 周之外。
完整现金预测还需要预算表（工资/税费/租金），本系统尚未接入，所以这里只画已知账目。`}
          />
        ) : (
          <div className="px-5 pb-4">
            <div className="flex h-56 items-end gap-1.5">
              {scaled.map((w) => {
                const net = w.inflow - w.outflow;
                return (
                  <div key={w.from} className="flex min-w-0 flex-1 flex-col items-center gap-1">
                    <div className="flex h-40 w-full items-end justify-center gap-0.5">
                      <div
                        className="w-1/2 max-w-[14px] rounded-t-sm bg-success"
                        style={{ height: `${(w.inflow / maxBar) * 100}%`, minHeight: w.inflow > 0 ? 2 : 0 }}
                        title={`流入 ${moneyCny(w.inflow)}`}
                      />
                      <div
                        className="w-1/2 max-w-[14px] rounded-t-sm bg-bronze-400"
                        style={{ height: `${(w.outflow / maxBar) * 100}%`, minHeight: w.outflow > 0 ? 2 : 0 }}
                        title={`流出 ${moneyCny(w.outflow)}`}
                      />
                    </div>
                    <span className="text-[10px] tabular-nums text-muted-foreground">{w.label}</span>
                    <span
                      className={[
                        'text-[10px] tabular-nums',
                        net < 0 ? 'text-error' : 'text-muted-foreground',
                      ].join(' ')}
                    >
                      {net === 0 ? '0' : `${net > 0 ? '+' : ''}${Math.round(net / 1000)}k`}
                    </span>
                  </div>
                );
              })}
            </div>
            <p className="mt-3 flex gap-1.5 rounded-lg bg-secondary/60 px-3 py-2 text-[11px] text-muted-foreground">
              <Info className="mt-px size-3 shrink-0" />
              <span>
                流入按发票 <b className="text-foreground">到期日</b>落周（金额 = 未收部分）；
                流出按采购单 <b className="text-foreground">预计到货日</b>近似落周（金额 = 未付部分），
                实际付款日以对账为准。
                {closingBalance == null ? (
                  <>期初账户余额取不到，所以不给期末余额。</>
                ) : (
                  <>
                    <b className="text-foreground">期末余额（预测）＝期初 + {WEEKS} 周净额 = {moneyCny(closingBalance)}</b>
                    ，只含已知应收应付，不含工资/税费/租金。
                    {cash?.total_cny === 0 ? ' 期初为 0 是因为 Odoo 里没有银行流水，这条预测参考意义有限。' : ''}
                  </>
                )}
              </span>
            </p>
          </div>
        )}
      </Panel>

      <div className="grid gap-4 lg:grid-cols-[1fr_340px] lg:items-start">
        <Panel
          title="客户授信"
          subtitle="额度、账期与风险状态"
          action={<span className="text-[11px] text-muted-foreground">未接入</span>}
        >
          <EmptyHint
            title="授信模型未接入"
            hint="系统里没有「授信额度」表，也没有客户评级。额度不能由发票累计硬算——那等于把「已经赊了多少」当成「允许赊多少」。需要 credit_limits（客户 × 额度 × 账期 × 评级 × 状态）后这一块才能填。"
          />
        </Panel>

        <div className="flex flex-col gap-4">
          <Panel title="外汇敞口" subtitle="按当前应收与应付折算">
            {dash?.exposure && dash.exposure.length > 0 ? (
              <ul className="space-y-3 px-5 pb-4">
                {dash.exposure.map((e) => (
                  <li key={e.currency}>
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="text-[13px] font-medium text-foreground">{e.currency}</span>
                      <span className="text-[12px] tabular-nums text-foreground">
                        {e.net_cny >= 0 ? '+' : ''}
                        {moneyCny(e.net_cny)}
                      </span>
                    </div>
                    <p className="mt-0.5 text-[11px] text-muted-foreground">
                      应收 {money(e.receivable, e.currency)} · 应付 {money(e.payable, e.currency)}
                    </p>
                  </li>
                ))}
                {dash.fx_note && (
                  <li className="text-[11px] text-muted-foreground">{dash.fx_note}</li>
                )}
              </ul>
            ) : (
              <EmptyHint title="没有外币敞口" hint="当前应收应付都是人民币，或还没拉取到数据。" />
            )}
          </Panel>

          <Panel title="资金提醒" subtitle="从当前账目直接推出来的，不是预设文案">
            <ul className="space-y-2 px-5 pb-4 text-[11px]">
              {overdueCny > 0 ? (
                <li className="flex gap-1.5 rounded-lg bg-error-bg px-2.5 py-2 text-error">
                  <AlertTriangle className="mt-px size-3 shrink-0" />
                  <span>
                    已逾期 {overdueInvoices.length} 张发票，合计 {moneyCny(overdueCny)}。逾期账目不进上面 13 周分布（到期日已过）。
                  </span>
                </li>
              ) : (
                <li className="flex gap-1.5 rounded-lg bg-success-bg px-2.5 py-2 text-success">
                  <Info className="mt-px size-3 shrink-0" />
                  <span>当前没有逾期未收发票。</span>
                </li>
              )}
              {due30 > 0 && (
                <li className="flex gap-1.5 rounded-lg bg-secondary/70 px-2.5 py-2 text-muted-foreground">
                  <Info className="mt-px size-3 shrink-0" />
                  <span>未来 30 天有 {moneyCny(due30)} 应收到期，是本周最值得催的一笔现金流。</span>
                </li>
              )}
              <li className="flex gap-1.5 rounded-lg bg-secondary/70 px-2.5 py-2 text-muted-foreground">
                <Info className="mt-px size-3 shrink-0" />
                <span>
                  资金提醒目前只做了账目两类（逾期、临期）。「授信冻结」「账期调整」这类提醒需要授信与评级数据。
                </span>
              </li>
            </ul>
          </Panel>
        </div>
      </div>
    </PageBody>
  );
}

export default CashflowPage;
