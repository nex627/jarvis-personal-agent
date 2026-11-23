/**
 * 报价详情整页 `/orders/quotes/:id`（docs/145 §2.1 第二项）
 *
 * 原型 `quoteDetailPage()` 结构：
 *   entity-hero（QUOTATION · 编号 · 版本 / 客户 + 状态 + 毛利率 / 条款·有效期·负责人）
 *   → stat-strip 4 格（报价金额 / 预估成本 / 毛利 / 有效期）
 *   → 左：报价明细表（成本/售价/毛利率逐行）+ 条款与版本（含审批时间线）
 *   → 右：客户 / 报价检查清单
 *
 * 数据复用订单中心同一条管线（trade-order-demo.ts → loadTradeBoardFromApi），
 * 它填充 TRADE_QUOTATIONS，不另起第二套读取。
 *
 * 取舍（不编数）：
 *   - TradeQuotation 只有整单金额/成本/毛利率（costAmount/marginPct 可能是 null），
 *     没有逐行 lines → 明细表用「报价行」占位说明，金额/成本/毛利在指标条与
 *     合计区按真值展示；null 一律显示 `—`，不写 0（0 会触发红线假告警）；
 *   - 原型的审批时间线/版本对比/报价检查项无对应模型 → 用状态推导的检查清单
 *     与当前状态说明，不编造审批人/时间。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowRight,
  CalendarClock,
  CheckCircle2,
  CircleDollarSign,
  FileText,
  ShieldCheck,
  TrendingUp,
  UserRound,
  Wallet,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { PageBody, Panel, Stat, StatGrid } from '@/components/biz/ui';
import {
  formatMoney,
  loadTradeBoardFromApi,
  QUOTE_MARGIN_FLOOR,
  TRADE_QUOTATIONS,
  type TradeQuotation,
} from '@/services/trade-order-demo';

const STATUS_TONE: Record<string, string> = {
  草稿: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
  待审批: 'bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300',
  已批准: 'bg-sky-100 text-sky-700 dark:bg-sky-950 dark:text-sky-300',
  已发送: 'bg-violet-100 text-violet-700 dark:bg-violet-950 dark:text-violet-300',
  已接受: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300',
  已拒绝: 'bg-rose-100 text-rose-700 dark:bg-rose-950 dark:text-rose-300',
  已过期: 'bg-muted text-muted-foreground',
  已作废: 'bg-muted text-muted-foreground line-through',
};

export default function QuotationDetailPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [quote, setQuote] = useState<TradeQuotation | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    if (!id) return;
    setLoading(true);
    try {
      const board = await loadTradeBoardFromApi(null, 'all');
      const hit = TRADE_QUOTATIONS.find((q) => q.id === id) ?? TRADE_QUOTATIONS.find((q) => q.code === id) ?? null;
      setQuote(hit);
      if (!hit && board.source === 'demo') toast.info('报价详情暂不可用（真实接口无数据）');
    } catch {
      /* 保留空态 */
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  const margin = quote?.marginPct ?? null;
  const gross = useMemo(
    () => (quote?.costAmount != null ? quote.amount - quote.costAmount : null),
    [quote],
  );
  const belowFloor = margin != null && margin < QUOTE_MARGIN_FLOOR;

  if (loading) {
    return (
      <PageBody>
        <div className="px-6 py-16 text-center text-sm text-muted-foreground">正在加载报价…</div>
      </PageBody>
    );
  }
  if (!quote) {
    return (
      <PageBody>
        <div className="px-6 py-16 text-center">
          <p className="text-sm text-foreground">没有找到这份报价</p>
          <p className="mt-1 text-xs text-muted-foreground">它可能已被删除，或链接里的编号不正确。</p>
          <Button variant="outline" size="sm" className="mt-4" onClick={() => navigate('/orders/quotes')}>
            <ArrowLeft className="mr-1 size-3.5" /> 返回报价列表
          </Button>
        </div>
      </PageBody>
    );
  }

  return (
    <PageBody>
      {/* ── 实体头 ─────────────────────────────────────────────────── */}
      <div className="flex flex-wrap items-start gap-3">
        <div className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-brand-100 text-brand-600">
          <FileText className="size-5" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
            QUOTATION · {quote.code} · v{quote.version}
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-2">
            <h1 className="text-lg font-semibold text-foreground">{quote.customer}</h1>
            <Badge variant="outline" className={STATUS_TONE[quote.status] ?? 'bg-muted text-muted-foreground'}>
              {quote.status}
            </Badge>
            <Badge
              variant="outline"
              className={
                belowFloor
                  ? 'bg-rose-100 text-rose-700 dark:bg-rose-950 dark:text-rose-300'
                  : margin != null
                    ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300'
                    : 'bg-muted text-muted-foreground'
              }
            >
              {margin == null ? '毛利率 —' : `${margin.toFixed(1)}% 毛利率`}
            </Badge>
          </div>
          <div className="mt-1 text-xs text-muted-foreground">
            {quote.incoterm || '条款未填'} · 有效期至 {quote.validUntil || '—'} · 负责人 {quote.owner} · {String(quote.updatedAt).slice(0, 10)} 更新
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => navigate('/orders/quotes')}>
            <ArrowLeft className="mr-1 size-3.5" /> 返回列表
          </Button>
          {quote.linkedOrderCode && (
            <Button size="sm" onClick={() => navigate(`/orders/sales/${quote.linkedOrderCode}`)}>
              打开销售订单 <ArrowRight className="ml-1 size-3.5" />
            </Button>
          )}
        </div>
      </div>

      {/* ── 指标条 ─────────────────────────────────────────────────── */}
      <StatGrid>
        <Stat icon={CircleDollarSign} tone="navy" label="报价金额" value={formatMoney(quote.amount, quote.currency)} meta={`v${quote.version} · ${quote.currency}`} />
        <Stat icon={Wallet} tone="bronze" label="预估成本" value={quote.costAmount == null ? '—' : formatMoney(quote.costAmount, quote.currency)} meta={quote.costAmount == null ? '成本未回填' : '已有成本数据'} />
        <Stat icon={TrendingUp} tone={belowFloor ? 'red' : 'green'} label="毛利" value={gross == null ? '—' : formatMoney(gross, quote.currency)} meta={margin == null ? '毛利率 —' : `毛利率 ${margin.toFixed(1)}%${belowFloor ? ` · 低于红线 ${QUOTE_MARGIN_FLOOR}%` : ''}`} />
        <Stat icon={CalendarClock} tone="bronze" label="有效期" value={quote.validUntil || '—'} meta={quote.paymentTerm || '付款条款未填'} />
      </StatGrid>

      <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-3">
        {/* ── 左栏 ─────────────────────────────────────────────────── */}
        <div className="space-y-4 xl:col-span-2">
          <Panel title="报价明细" subtitle="价格、成本与毛利在同一口径下核对">
            <div className="px-5 py-4">
              <div className="overflow-x-auto rounded-lg border border-border/70">
                <table className="w-full border-collapse text-left text-sm">
                  <thead className="bg-muted/50 text-xs text-muted-foreground">
                    <tr>
                      <th className="px-4 py-2 font-medium">报价行</th>
                      <th className="px-4 py-2 font-medium text-right">金额</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr className="border-t border-border/70">
                      <td className="px-4 py-3">整单报价（{quote.currency}）</td>
                      <td className="px-4 py-3 text-right font-medium tabular-nums">{formatMoney(quote.amount, quote.currency)}</td>
                    </tr>
                  </tbody>
                  <tfoot className="border-t border-border/70 bg-muted/30 text-sm">
                    <tr>
                      <td className="px-4 py-2 text-muted-foreground">产品小计 / 报价总额</td>
                      <td className="px-4 py-2 text-right font-semibold tabular-nums">{formatMoney(quote.amount, quote.currency)}</td>
                    </tr>
                    <tr>
                      <td className="px-4 py-2 text-muted-foreground">预估成本</td>
                      <td className="px-4 py-2 text-right tabular-nums">{quote.costAmount == null ? '—' : formatMoney(quote.costAmount, quote.currency)}</td>
                    </tr>
                    <tr>
                      <td className="px-4 py-2 font-medium">毛利</td>
                      <td className={`px-4 py-2 text-right font-semibold tabular-nums ${belowFloor ? 'text-rose-600 dark:text-rose-400' : ''}`}>
                        {gross == null ? '—' : formatMoney(gross, quote.currency)}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
              <p className="mt-2 text-xs text-muted-foreground">
                逐行成本/售价/毛利率与版本对比：当前报价模型只存整单金额，未记录产品行，故不拆行展示。
              </p>
            </div>
          </Panel>

          <Panel title="条款与版本" subtitle={`当前版本 v${quote.version} · 有效期 ${quote.validUntil || '—'}`}>
            <div className="grid grid-cols-2 gap-x-6 gap-y-4 px-5 py-4 text-sm md:grid-cols-4">
              {[
                ['贸易条款', quote.incoterm || '—'],
                ['付款条件', quote.paymentTerm || '—'],
                ['报价负责人', quote.owner || '—'],
                ['国家 / 地区', quote.country || '—'],
              ].map(([label, value]) => (
                <div key={label}>
                  <div className="text-xs text-muted-foreground">{label}</div>
                  <div className="mt-0.5 text-foreground">{value}</div>
                </div>
              ))}
            </div>
            <div className="border-t border-border/70 px-5 py-4">
              <div className="text-xs font-medium text-muted-foreground">审批记录</div>
              <div className="mt-2 flex gap-3">
                <span className="mt-1.5 size-2 shrink-0 rounded-full bg-amber-500" />
                <div>
                  <div className="text-sm text-foreground">当前状态：{quote.status}</div>
                  <div className="mt-0.5 text-xs text-muted-foreground">{String(quote.updatedAt).slice(0, 10)} 更新</div>
                </div>
              </div>
              <p className="mt-3 border-t border-border/70 pt-3 text-xs text-muted-foreground">
                逐条审批人/时间与版本对比无对应数据源，未编造审批轨迹。
              </p>
            </div>
          </Panel>
        </div>

        {/* ── 右栏 ─────────────────────────────────────────────────── */}
        <div className="space-y-4">
          <Panel title="客户">
            <div className="space-y-2 px-5 py-4 text-sm">
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-1.5 text-muted-foreground"><UserRound className="size-3.5" /> 客户</span>
                <span className="font-medium text-foreground">{quote.customer}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">国家 / 地区</span>
                <span className="text-foreground">{quote.country}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">客户编码 / 等级</span>
                <span className="text-muted-foreground">—</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">历史订单</span>
                <span className={quote.linkedOrderCode ? 'text-foreground' : 'text-muted-foreground'}>
                  {quote.linkedOrderCode ? '1 笔（本单）' : '—'}
                </span>
              </div>
              <Link to="/crm/customers" className="mt-2 flex w-full items-center justify-center gap-1 rounded-lg border border-border px-3 py-1.5 text-xs font-medium text-muted-foreground hover:bg-muted/50">
                在客户列表中查找 <ArrowRight className="size-3" />
              </Link>
            </div>
          </Panel>

          <Panel title="报价检查" subtitle="按当前数据可核对的项目">
            <div className="space-y-2.5 px-5 py-4 text-sm">
              {[
                { ok: quote.costAmount != null, label: quote.costAmount == null ? '成本未填写，毛利率无法计算' : `成本已填写，毛利率 ${margin?.toFixed(1) ?? '—'}%` },
                { ok: Boolean(quote.paymentTerm), label: quote.paymentTerm ? '付款条款已确认' : '付款条款未确认' },
                { ok: Boolean(quote.validUntil), label: quote.validUntil ? `有效期至 ${quote.validUntil}` : '有效期未设置' },
                { ok: ['已接受', '已发送'].includes(quote.status), label: quote.status === '已接受' ? '客户已接受' : '客户尚未确认' },
              ].map((item) => (
                <div key={item.label} className="flex items-start gap-2">
                  <CheckCircle2 className={`mt-0.5 size-4 shrink-0 ${item.ok ? 'text-emerald-500' : 'text-muted-foreground/50'}`} />
                  <span className={item.ok ? 'text-foreground' : 'text-muted-foreground'}>{item.label}</span>
                </div>
              ))}
              {belowFloor && (
                <div className="flex items-start gap-2 rounded-lg bg-rose-50 px-3 py-2 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300">
                  <ShieldCheck className="mt-0.5 size-4 shrink-0" />
                  <span>毛利率低于 {QUOTE_MARGIN_FLOOR}% 红线，提交审批前请复核。</span>
                </div>
              )}
            </div>
          </Panel>
        </div>
      </div>
    </PageBody>
  );
}
