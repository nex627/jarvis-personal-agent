/**
 * 应收详情整页 `/finance/receivables/:id`（docs/145 §2.1 最后一项）
 *
 * 原型 `receivableDetailPage()` 结构：
 *   pageHead + entity-hero（RECEIVABLE / 客户·金额·状态 / 单号·订单·账期）
 *   → 4 KPI（发票金额 / 已收款 / 未收金额 / 收款节点）
 *   → 3 页签：概览（发票信息 + 收款进度 + 右栏客户授信/收款建议）、
 *             收款计划、催收与收款记录
 *
 * 数据用财务域现有管线 `fetchInvoices()`（GET /api/erp/invoices），按 id/单号定位；
 * 账期、逾期、未收、金额全部沿用 finance-data 的 helper，不另算一套。
 *
 * 取舍（不编数 —— 这页原型比我们多两个模型）：
 *   - 收款计划 `r.plan[]`（按合同节点拆分的应收）：FinanceInvoice 只有整单金额，
 *     → 「收款计划」页签给明确空态，不伪造分期节点；
 *   - 催收/收款记录 `r.collections[]`（时间线）：无催收日志模型 → 空态说明；
 *   - 客户授信额度/已用额度/等级：无授信模型 → 右栏显示「未接入」，不用样例值；
 *   - 收款建议按状态推导（逾期/部分付款/未付款/已结清），这是提示语不是业务数据。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowRight,
  BadgeCheck,
  Layers3,
  Receipt,
  Sparkles,
  TriangleAlert,
  UserRound,
  Wallet,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { EmptyHint, PageBody, Panel, Stat, StatGrid } from '@/components/biz/ui';
import {
  daysFromToday,
  dueLabel,
  fetchInvoices,
  isOverdue,
  money,
  orderRefOf,
  outstanding,
  statusPillText,
  type FinanceInvoice,
} from '@/components/finance/finance-data';
import { toast } from 'sonner';

const TABS = [
  { key: 'overview', label: '概览' },
  { key: 'plan', label: '收款计划' },
  { key: 'collections', label: '催收与收款记录' },
] as const;
type TabKey = (typeof TABS)[number]['key'];

function advice(inv: FinanceInvoice): string {
  const left = outstanding(inv);
  if (left <= 0) return '已结清，建议归档合同与到账凭证，并在下个季度复核客户信用。';
  if (isOverdue(inv)) return '先电话确认付款计划，再补一封书面催款邮件，保留催收记录。';
  if (inv.paid_amount > 0) return '尾款到期前 3 天提醒客户，避免内部审批延迟。';
  return '发货或交单后及时发送发票与提单副本，缩短客户付款审批时间。';
}

export default function ReceivableDetailPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [inv, setInv] = useState<FinanceInvoice | null>(null);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<TabKey>('overview');

  const load = useCallback(async () => {
    if (!id) return;
    setLoading(true);
    try {
      const list = await fetchInvoices();
      const hit = list.find((x) => x.id === id) ?? list.find((x) => x.invoice_no === id) ?? null;
      setInv(hit);
    } catch {
      /* 保留空态 */
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  const left = inv ? outstanding(inv) : 0;
  const paidPct = useMemo(
    () => (inv && inv.total_amount > 0 ? Math.min(100, Math.round((inv.paid_amount / inv.total_amount) * 100)) : 0),
    [inv],
  );

  if (loading) {
    return (
      <PageBody>
        <div className="px-6 py-16 text-center text-sm text-muted-foreground">正在加载应收…</div>
      </PageBody>
    );
  }
  if (!inv) {
    return (
      <PageBody>
        <div className="px-6 py-16 text-center">
          <p className="text-sm text-foreground">没有找到这张应收发票</p>
          <p className="mt-1 text-xs text-muted-foreground">它可能已被删除，或链接里的编号不正确。</p>
          <Button variant="outline" size="sm" className="mt-4" onClick={() => navigate('/finance/receivables')}>
            <ArrowLeft className="mr-1 size-3.5" /> 返回应收台账
          </Button>
        </div>
      </PageBody>
    );
  }

  const overdue = isOverdue(inv);
  const days = daysFromToday(inv.due_date);
  const rawOrderRef = orderRefOf(inv);
  const orderRef = rawOrderRef && rawOrderRef !== '—' ? rawOrderRef : null;

  return (
    <PageBody>
      {/* ── 实体头 ─────────────────────────────────────────────────── */}
      <div className="flex flex-wrap items-start gap-3">
        <div className={`flex size-11 shrink-0 items-center justify-center rounded-xl ${overdue ? 'bg-rose-100 text-rose-600 dark:bg-rose-950 dark:text-rose-400' : 'bg-emerald-100 text-emerald-600 dark:bg-emerald-950 dark:text-emerald-400'}`}>
          <Receipt className="size-5" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">RECEIVABLE</div>
          <div className="mt-0.5 flex flex-wrap items-center gap-2">
            <h1 className="text-lg font-semibold text-foreground">
              {inv.partner_name} · {money(inv.total_amount, inv.currency)}
            </h1>
            <Badge variant="outline" className={overdue ? 'bg-rose-100 text-rose-700 dark:bg-rose-950 dark:text-rose-300' : 'bg-muted text-muted-foreground'}>
              {statusPillText(inv)}
            </Badge>
          </div>
          <div className="mt-1 text-xs text-muted-foreground">
            {inv.invoice_no} · {orderRef || '无关联订单'} · {dueLabel(inv)}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => navigate('/finance/receivables')}>
            <ArrowLeft className="mr-1 size-3.5" /> 返回台账
          </Button>
          <Button
            size="sm"
            onClick={() => toast.info('登记收款接口待开发：当前没有可用的收款登记与核销模型，不假装成功')}
          >
            <Wallet className="mr-1 size-3.5" /> 登记收款
          </Button>
        </div>
      </div>

      {/* ── 指标条 ─────────────────────────────────────────────────── */}
      <StatGrid>
        <Stat icon={Receipt} tone="navy" label="发票金额" value={money(inv.total_amount, inv.currency)} meta={`开票 ${String(inv.invoice_date).slice(0, 10)}`} />
        <Stat icon={BadgeCheck} tone="green" label="已收款" value={money(inv.paid_amount, inv.currency)} meta={`${paidPct}% 已收`} />
        <Stat icon={TriangleAlert} tone={left > 0 ? 'red' : 'green'} label="未收金额" value={money(left, inv.currency)} meta={dueLabel(inv)} />
        <Stat icon={Layers3} tone="bronze" label="收款节点" value="—" meta="收款计划模型未接入" />
      </StatGrid>

      {/* ── 页签 ───────────────────────────────────────────────────── */}
      <div className="flex flex-wrap gap-1.5">
        {TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            onClick={() => setTab(t.key)}
            aria-current={tab === t.key ? 'page' : undefined}
            className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
              tab === t.key
                ? 'bg-primary text-primary-foreground'
                : 'bg-background text-muted-foreground hover:text-foreground'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'overview' && (
        <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-3">
          <div className="space-y-4 xl:col-span-2">
            <Panel title="发票信息" subtitle={`${inv.invoice_no} · 开票 ${String(inv.invoice_date).slice(0, 10)}`}>
              <div className="grid grid-cols-2 gap-x-6 gap-y-4 px-5 py-4 text-sm md:grid-cols-3">
                {[
                  ['客户', inv.partner_name],
                  ['关联订单', orderRef || '—'],
                  ['到期日', String(inv.due_date).slice(0, 10) || '—'],
                  ['币种', inv.currency],
                  ['状态', statusPillText(inv)],
                  ['账期', days < 0 ? `逾期 ${Math.abs(days)} 天` : days === 0 ? '今天到期' : `${days} 天后到期`],
                ].map(([k, v]) => (
                  <div key={k}>
                    <div className="text-xs text-muted-foreground">{k}</div>
                    <div className="mt-0.5 text-foreground">{v || '—'}</div>
                  </div>
                ))}
              </div>
              {inv.notes && (
                <div className="border-t border-border/70 px-5 py-3 text-sm leading-6 text-foreground/85">
                  {inv.notes}
                </div>
              )}
            </Panel>

            <Panel title="收款进度" subtitle={`已收 ${money(inv.paid_amount, inv.currency)} / ${money(inv.total_amount, inv.currency)}`}>
              <div className="px-5 py-4">
                <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
                  <div
                    className={`h-full rounded-full ${paidPct >= 100 ? 'bg-emerald-500' : 'bg-brand-500'}`}
                    style={{ width: `${paidPct}%` }}
                  />
                </div>
                <div className="mt-4 flex items-center justify-between text-sm">
                  <span className="text-muted-foreground">未收金额</span>
                  <span className="font-semibold tabular-nums text-foreground">{money(left, inv.currency)}</span>
                </div>
                <div className="mt-2 flex items-center justify-between text-sm">
                  <span className="text-muted-foreground">下一节点</span>
                  <span className="text-muted-foreground">收款计划模型未接入</span>
                </div>
              </div>
            </Panel>
          </div>

          <div className="space-y-4">
            <Panel title="客户与授信">
              <div className="space-y-2.5 px-5 py-4 text-sm">
                <div className="flex items-center justify-between gap-3">
                  <span className="flex items-center gap-1.5 text-muted-foreground"><UserRound className="size-3.5" /> 客户</span>
                  <span className="text-right text-foreground">{inv.partner_name}</span>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <span className="text-muted-foreground">信用等级 / 状态</span>
                  <span className="text-muted-foreground">未接入</span>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <span className="text-muted-foreground">授信额度 / 已用</span>
                  <span className="text-muted-foreground">未接入</span>
                </div>
                <p className="border-t border-border/70 pt-3 text-xs text-muted-foreground">
                  授信额度与已用额度无对应模型，未编造。
                </p>
                <Link to="/crm/customers" className="mt-1 flex w-full items-center justify-center gap-1 rounded-lg border border-border px-3 py-1.5 text-xs font-medium text-muted-foreground hover:bg-muted/50">
                  在客户列表中查找 <ArrowRight className="size-3" />
                </Link>
                {orderRef && (
                  <Link to={`/orders/sales/${encodeURIComponent(orderRef)}`} className="flex w-full items-center justify-center gap-1 rounded-lg border border-border px-3 py-1.5 text-xs font-medium text-muted-foreground hover:bg-muted/50">
                    查看销售订单 <ArrowRight className="size-3" />
                  </Link>
                )}
              </div>
            </Panel>

            <Panel title="收款建议">
              <div className="flex gap-2 px-5 py-4">
                <Sparkles className="mt-0.5 size-4 shrink-0 text-brand-500" />
                <p className="text-sm leading-6 text-foreground/85">{advice(inv)}</p>
              </div>
            </Panel>
          </div>
        </div>
      )}

      {tab === 'plan' && (
        <Panel title="收款计划" subtitle="按合同节点拆分，与实际到账逐笔核销">
          <EmptyHint
            title="收款计划模型未接入"
            hint="当前发票只有整单金额，没有分期节点；建「应收分期计划」表后才能按节点拆分与核销。"
          />
        </Panel>
      )}

      {tab === 'collections' && (
        <Panel title="催收与收款记录" subtitle="从上一次提醒到最近一笔到账">
          <EmptyHint
            title="催收与收款记录模型未接入"
            hint="当前没有催收日志与逐笔到账时间线；已有收款金额见「概览」的收款进度。"
          />
        </Panel>
      )}
    </PageBody>
  );
}
