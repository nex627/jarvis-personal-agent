/**
 * 销售订单详情整页 `/orders/sales/:id`（docs/142 P1 第三项）
 *
 * 原型 `orderDetailPage()` 的结构：
 *   entity-hero（kicker「SALES ORDER · 单号」/ 客户 + 状态 + 未收 tag）
 *   → stat-strip 4 格（合同金额 / 已收款 / 未收款 / 单证齐套）
 *   → 左：履约进度条 + 页签；右：客户 / 交付项目 / 订单风险
 *
 * 数据复用订单中心同一条管线（trade-order-demo.ts）：
 *   loadTradeBoardFromApi → TRADE_ORDERS；loadOrderDetailLazy + buildOrderWithDetail
 *   补里程碑 / 收款 / 单证 / 时间线。**不另起第二套订单读取**，否则详情和列表
 *   会出现两个真相。
 *
 * 取舍（不编数）：
 *   - 原型 9 个页签，砍掉 2 个没有数据模型的：「样品」（样品与订单只有
 *     convertedOrderCode 单向关联，查不出"这单的样品"）与「变更」（没有
 *     订单变更单模型）。剩 7 个：概览 / 订单行 / 履约 / 单证 / 应收 / 出库 / 时间线；
 *     **docs/171 B2 加第 8 个「船务」**：原来「出库」页签显示的是船期
 *     （trade_shipments），与仓库出库是两件事，拆开后「出库」读 Odoo 交货单、
 *     「船务」保留船名航次 / 提单 / ETD·ETA；
 *   - 右栏「交付项目」：订单与项目没有关联字段 → 卡片空态说明，不放「创建项目」
 *     假按钮（创建动作没有落点）；
 *   - 客户 360 链接：TradeOrder 只存客户名，按名字在 CRM 客户表里匹配 id；
 *     匹配不到降级为客户列表链接。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  BadgeDollarSign,
  Boxes,
  ClipboardList,
  FileText,
  Package,
  Receipt,
  Sparkles,
  UserRound,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { EmptyHint, PageBody, Panel, Stat, StatGrid, TABLE, TD, TH, TR } from '@/components/biz/ui';
import { useAuthStore } from '@/stores/auth';
import {
  buildOrderWithDetail,
  formatMoney,
  loadOrderDetailLazy,
  loadTradeBoardFromApi,
  orderOutstanding,
  orderReceived,
  TRADE_DOCUMENTS,
  TRADE_ORDERS,
  type MilestoneState,
  type TradeOrder,
} from '@/services/trade-order-demo';

const MILESTONE_TONE: Record<MilestoneState, string> = {
  done: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400',
  active: 'bg-amber-500/15 text-amber-600 dark:text-amber-400',
  blocked: 'bg-rose-500/15 text-rose-600 dark:text-rose-400',
  skipped: 'bg-zinc-500/10 text-zinc-500 dark:text-zinc-400 line-through',
  pending: 'bg-zinc-500/10 text-zinc-500 dark:text-zinc-400',
};

const MILESTONE_LABEL: Record<MilestoneState, string> = {
  done: '已完成',
  active: '进行中',
  blocked: '受阻',
  skipped: '已跳过',
  pending: '未开始',
};

const ORDER_TONE: Record<string, string> = {
  草稿: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
  已确认: 'bg-sky-100 text-sky-700 dark:bg-sky-950 dark:text-sky-300',
  生产中: 'bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300',
  已发货: 'bg-violet-100 text-violet-700 dark:bg-violet-950 dark:text-violet-300',
  已完成: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300',
  已取消: 'bg-muted text-muted-foreground',
};

const TABS = [
  { key: 'overview', label: '概览' },
  { key: 'lines', label: '订单行' },
  { key: 'fulfillment', label: '履约' },
  { key: 'documents', label: '单证' },
  { key: 'receivables', label: '应收' },
  { key: 'shipment', label: '出库' },
  { key: 'shipping', label: '船务' },
  { key: 'timeline', label: '时间线' },
] as const;

type TabKey = (typeof TABS)[number]['key'];

export default function SalesOrderDetailPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const me = useAuthStore((s) => s.user);
  const [order, setOrder] = useState<TradeOrder | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadErr, setLoadErr] = useState('');
  const [customerId, setCustomerId] = useState<string | null>(null);
  const [tab, setTab] = useState<TabKey>('overview');
  /** 详情按需加载是否完成（影响「无数据」结论能不能下） */
  const [detailPending, setDetailPending] = useState(false);

  const load = useCallback(async () => {
    if (!id) return;
    setLoading(true);
    setLoadErr('');
    try {
      const board = await loadTradeBoardFromApi(me?.id ?? null, 'all');
      // 先按行 id 找，再按单号找（链接可能用任一标识）
      let hit = TRADE_ORDERS.find((o) => o.id === id) ?? TRADE_ORDERS.find((o) => o.code === id) ?? null;
      if (hit) {
        setDetailPending(true);
        const bundle = await loadOrderDetailLazy(hit.id);
        hit = buildOrderWithDetail(hit.id) ?? hit;
        setDetailPending(false);
        if (!bundle) {
          toast.error('订单详情加载失败（里程碑/收款/单证暂不可用），以下为列表字段');
        }
        // 客户 360 链接：按名字在 CRM 客户表里匹配 id（TradeOrder 只存名字）
        void (async () => {
          try {
            const { api } = await import('@/api/client');
            const res = await api.get<{
              customers?: { id: string; name: string }[];
            }>('/api/business/crm/customers');
            setCustomerId(
              (res.customers ?? []).find((c) => c.name === hit?.customer)?.id ?? null,
            );
          } catch {
            /* 匹配不到就降级为客户列表 */
          }
        })();
      }
      setOrder(hit);
      if (!hit && board.source === 'demo') {
        setLoadErr(board.reason ?? '真实接口不可用');
      }
    } catch (err) {
      setLoadErr(err instanceof Error ? err.message : '加载失败');
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, me?.id]);

  useEffect(() => {
    void load();
  }, [load]);

  const docs = useMemo(
    () => (order ? TRADE_DOCUMENTS.filter((d) => d.orderCode === order.code) : []),
    [order],
  );
  const received = order ? orderReceived(order) : 0;
  const outstanding = order ? orderOutstanding(order) : 0;
  const paidPct =
    order && order.totalAmount > 0
      ? Math.min(100, Math.round((received / order.totalAmount) * 100))
      : 0;
  /** 下一笔未收清的应收：风险卡的唯一数据源 */
  const nextDue = useMemo(() => {
    if (!order) return null;
    const open = order.receivables.filter((r) => r.received < r.amount);
    if (open.length === 0) return null;
    const today = new Date().toISOString().slice(0, 10);
    const next = [...open].sort((a, b) => a.dueDate.localeCompare(b.dueDate))[0];
    const days = next.dueDate
      ? Math.round((Date.parse(`${next.dueDate}T00:00:00`) - Date.parse(`${today}T00:00:00`)) / 86400000)
      : NaN;
    return { entry: next, days };
  }, [order]);
  const doneMilestones = order ? order.milestones.filter((m) => m.state === 'done').length : 0;

  if (loading) {
    return (
      <PageBody>
        <div className="px-6 py-16 text-center text-sm text-muted-foreground">正在加载订单…</div>
      </PageBody>
    );
  }
  if (!order) {
    return (
      <PageBody>
        <div className="px-6 py-16 text-center">
          <p className="text-sm text-foreground">没有找到这张订单</p>
          <p className="mt-1 text-xs text-muted-foreground">
            {loadErr ? `原因：${loadErr}。` : '它可能已被删除，或链接里的编号不正确。'}
          </p>
          <Button variant="outline" size="sm" className="mt-4" onClick={() => navigate('/orders/sales')}>
            <ArrowLeft className="mr-1 size-3.5" /> 返回订单列表
          </Button>
        </div>
      </PageBody>
    );
  }

  return (
    <PageBody>
      {/* ── entity-hero ─────────────────────────────────────────────── */}
      <div className="flex flex-wrap items-start gap-3">
        <div className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-brand-100 text-brand-600">
          <Package className="size-5" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
            SALES ORDER · {order.code}
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-2">
            <h1 className="text-lg font-semibold text-foreground">{order.customer}</h1>
            <Badge variant="outline" className={ORDER_TONE[order.status] ?? 'bg-muted text-muted-foreground'}>
              {order.status}
            </Badge>
            {outstanding > 0 ? (
              <Badge variant="outline" className="bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300">
                {formatMoney(outstanding, order.currency)} 未收
              </Badge>
            ) : (
              <Badge variant="outline" className="bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300">
                已收清
              </Badge>
            )}
          </div>
          <div className="mt-1 text-xs text-muted-foreground">
            {[
              order.incoterm,
              order.paymentTerm,
              order.deliveryDate ? `交期 ${order.deliveryDate}` : '',
              `负责人 ${order.owner}`,
              `下单 ${String(order.createdAt).slice(0, 10)}`,
            ]
              .filter(Boolean)
              .join(' · ')}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => navigate('/orders/sales')}>
            <ArrowLeft className="mr-1 size-3.5" /> 返回订单列表
          </Button>
          <Button size="sm" onClick={() => navigate(`/documents/packages/${encodeURIComponent(order.id)}`)}>
            <FileText className="mr-1 size-3.5" /> 打开单证包
          </Button>
        </div>
      </div>

      {/* ── 指标条 ───────────────────────────────────────────────────── */}
      <section aria-label="订单指标">
        <StatGrid>
          <Stat
            icon={Receipt}
            tone="navy"
            label="合同金额"
            value={formatMoney(order.totalAmount, order.currency)}
            meta={`${order.items.length} 行 · ${order.incoterm || '条款未填'}`}
          />
          <Stat
            icon={BadgeDollarSign}
            tone="green"
            label="已收款"
            value={detailPending ? '—' : formatMoney(received, order.currency)}
            meta={detailPending ? '详情加载中' : `占合同 ${paidPct}%`}
          />
          <Stat
            icon={ClipboardList}
            tone={outstanding > 0 ? 'red' : 'green'}
            label="未收款"
            value={detailPending ? '—' : formatMoney(outstanding, order.currency)}
            meta={detailPending ? '详情加载中' : nextDue ? `下一笔 ${nextDue.entry.dueDate} 到期` : '无待收计划'}
          />
          <Stat
            icon={FileText}
            tone="bronze"
            label="单证齐套"
            value={`${docs.length} 份`}
            meta={`履约 ${doneMilestones} / ${order.milestones.length} 节点`}
          />
        </StatGrid>
      </section>

      {/* 纯 Odoo 单（docs/167）：里程碑/单证/应收为空是「还没录履约」，不是页面坏了。
          🔴 docs/171 B2 起「出库」读的是 Odoo 交货单，纯 Odoo 单也有数据 ——
             所以这里的清单不能再把「出库」列为空。 */}
      {order.odooOnly && !detailPending ? (
        <div className="rounded-lg border border-sky-200 bg-sky-50 p-3 text-xs text-sky-900 dark:border-sky-900 dark:bg-sky-950/40 dark:text-sky-300">
          这张订单在 Odoo 中创建，本页还没有履约记录（里程碑 / 单证 / 应收 / 船务）。
          首次录入出库、单证或应收计划后会自动建立履约挂载，之后这里就有数据；
          「出库」页签读的是 Odoo 交货单，与是否挂载无关。订单主数据（客户 / 明细 / 金额 / 状态）请在 Odoo 修改。
        </div>
      ) : null}

      <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-3">
        {/* ── 左栏：页签内容 ──────────────────────────────────────────── */}
        <div className="space-y-4 xl:col-span-2">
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

          {tab === 'overview' ? (
            <Panel title="订单信息" subtitle="来自订单中心同一份数据">
              <dl className="grid grid-cols-2 gap-x-6 gap-y-3 md:grid-cols-3">
                {[
                  ['客户', order.customer],
                  ['国家 / 地区', order.country || '—'],
                  ['贸易条款', order.incoterm || '—'],
                  ['付款条款', order.paymentTerm || '—'],
                  ['约定交期', order.deliveryDate || '—'],
                  ['负责人', order.owner],
                ].map(([label, value]) => (
                  <div key={label}>
                    <dt className="text-[11px] text-muted-foreground">{label}</dt>
                    <dd className="mt-0.5 text-sm text-foreground">{value}</dd>
                  </div>
                ))}
              </dl>
              {nextDue ? (
                <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-300">
                  <b>
                    {nextDue.entry.installment} {formatMoney(nextDue.entry.amount - nextDue.entry.received, order.currency)}{' '}
                    {Number.isNaN(nextDue.days)
                      ? `于 ${nextDue.entry.dueDate} 到期`
                      : nextDue.days < 0
                        ? `已逾期 ${Math.abs(nextDue.days)} 天`
                        : `于 ${nextDue.entry.dueDate} 到期（${nextDue.days} 天）`}
                  </b>
                  <p className="mt-1 text-amber-700 dark:text-amber-400">
                    {nextDue.days < 0
                      ? '请优先催收，回款后再安排后续履约。'
                      : '到账后再安排订舱与出运。'}
                  </p>
                </div>
              ) : (
                <div className="mt-4 rounded-lg border border-border bg-secondary/40 p-3 text-xs text-muted-foreground">
                  收款已结清：当前没有待收计划，关注交付签收与售后。
                </div>
              )}
            </Panel>
          ) : null}

          {tab === 'lines' ? (
            <Panel title="订单行" subtitle="数量 × 单价汇总到合同金额" className="overflow-hidden">
              {order.items.length === 0 ? (
                <EmptyHint title="没有商品明细" hint="这张订单在来源系统里没有保存行项目。" />
              ) : (
                <div className="overflow-x-auto">
                  <table className={TABLE}>
                    <thead>
                      <tr className={TR}>
                        <th className={TH}>品名</th>
                        <th className={`${TH} text-right`}>数量</th>
                        <th className={`${TH} text-right`}>单价</th>
                        <th className={`${TH} text-right`}>小计</th>
                      </tr>
                    </thead>
                    <tbody>
                      {order.items.map((item, i) => (
                        <tr key={`${item.name}-${i}`} className={TR}>
                          <td className={`${TD} font-medium`}>{item.name || '—'}</td>
                          <td className={`${TD} text-right`}>{item.qty}</td>
                          <td className={`${TD} text-right`}>{item.unitPrice}</td>
                          <td className={`${TD} text-right font-medium`}>
                            {formatMoney(item.amount, order.currency)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot>
                      <tr className="border-t border-border">
                        <td className={`${TD} text-right font-medium`} colSpan={3}>
                          合计
                        </td>
                        <td className={`${TD} text-right font-semibold`}>
                          {formatMoney(
                            order.items.reduce((s, it) => s + (it.amount || 0), 0),
                            order.currency,
                          )}
                        </td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
              )}
            </Panel>
          ) : null}

          {tab === 'fulfillment' ? (
            <Panel title="履约进度" subtitle="十节点按订单中心同一口径推导">
              {order.milestones.length === 0 ? (
                <EmptyHint
                  title={detailPending ? '正在加载履约节点…' : '暂无履约节点数据'}
                  hint={detailPending ? undefined : '订单创建后里程碑会在来源系统生成。'}
                />
              ) : (
                <>
                  <div className="mb-3 h-1.5 w-full overflow-hidden rounded-full bg-secondary">
                    <div
                      className="h-full rounded-full bg-primary"
                      style={{ width: `${Math.round((doneMilestones / order.milestones.length) * 100)}%` }}
                    />
                  </div>
                  <ol className="space-y-2.5">
                    {order.milestones.map((m) => (
                      <li key={m.name} className="flex items-center gap-3">
                        <Badge variant="outline" className={`${MILESTONE_TONE[m.state]} shrink-0`}>
                          {m.state === 'done' ? '✓ ' : m.state === 'blocked' ? '✗ ' : ''}
                          {m.name}
                        </Badge>
                        <span className="text-xs text-muted-foreground">{MILESTONE_LABEL[m.state]}</span>
                      </li>
                    ))}
                  </ol>
                </>
              )}
            </Panel>
          ) : null}

          {tab === 'documents' ? (
            <Panel title="单证" subtitle="与单证包详情同一份数据" className="overflow-hidden">
              {docs.length === 0 ? (
                <EmptyHint
                  title={detailPending ? '正在加载单证…' : '还没有单证记录'}
                  hint={detailPending ? undefined : '到单证包页可以按齐套规则生成。'}
                  action={
                    !detailPending ? (
                      <Button variant="outline" size="sm" asChild>
                        <Link to={`/documents/packages/${encodeURIComponent(order.id)}`}>打开单证包</Link>
                      </Button>
                    ) : undefined
                  }
                />
              ) : (
                <div className="overflow-x-auto">
                  <table className={TABLE}>
                    <thead>
                      <tr className={TR}>
                        <th className={TH}>单证</th>
                        <th className={TH}>状态</th>
                        <th className={TH}>更新</th>
                        <th className={TH}>说明</th>
                      </tr>
                    </thead>
                    <tbody>
                      {docs.map((d) => (
                        <tr key={d.id} className={TR}>
                          <td className={`${TD} font-medium`}>{d.type}</td>
                          <td className={TD}>
                            <Badge
                              variant="outline"
                              className={
                                d.status === '齐全'
                                  ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300'
                                  : d.status === '审核中'
                                    ? 'bg-sky-100 text-sky-700 dark:bg-sky-950 dark:text-sky-300'
                                    : 'bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300'
                              }
                            >
                              {d.status}
                            </Badge>
                          </td>
                          <td className={TD}>{d.updatedAt || '—'}</td>
                          <td className={`${TD} max-w-[280px] text-xs text-muted-foreground`}>{d.note}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Panel>
          ) : null}

          {tab === 'receivables' ? (
            <Panel title="应收计划" subtitle="与登记收款同一份数据" className="overflow-hidden">
              {order.receivables.length === 0 ? (
                <EmptyHint
                  title={detailPending ? '正在加载收款计划…' : '暂无收款计划'}
                  hint={detailPending ? undefined : '订单确认后可在订单中心登记收款计划。'}
                />
              ) : (
                <div className="overflow-x-auto">
                  <table className={TABLE}>
                    <thead>
                      <tr className={TR}>
                        <th className={TH}>期次</th>
                        <th className={`${TH} text-right`}>金额</th>
                        <th className={`${TH} text-right`}>已收</th>
                        <th className={TH}>到期</th>
                        <th className={TH}>凭证</th>
                      </tr>
                    </thead>
                    <tbody>
                      {order.receivables.map((r) => (
                        <tr key={r.id} className={TR}>
                          <td className={`${TD} font-medium`}>{r.installment}</td>
                          <td className={`${TD} text-right`}>{formatMoney(r.amount, order.currency)}</td>
                          <td className={`${TD} text-right`}>{formatMoney(r.received, order.currency)}</td>
                          <td className={TD}>{r.dueDate || '—'}</td>
                          <td className={TD}>
                            {r.voucher ? (
                              <Badge variant="outline" className="bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300">
                                已附
                              </Badge>
                            ) : (
                              <span className="text-xs text-muted-foreground">未附</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot>
                      <tr className="border-t border-border">
                        <td className={`${TD} font-medium`} colSpan={1}>
                          已收 / 未收
                        </td>
                        <td className={`${TD} text-right font-semibold`} colSpan={4}>
                          {formatMoney(received, order.currency)} / {formatMoney(outstanding, order.currency)}
                        </td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
              )}
            </Panel>
          ) : null}

          {tab === 'shipment' ? (
            <Panel
              title="出库单"
              subtitle="Odoo 交货单（stock.picking）· 发货在 ERP 订单页执行"
              className="overflow-hidden"
            >
              {order.deliveriesError ? (
                <div className="px-5 py-6">
                  <p className="text-sm font-medium text-rose-600 dark:text-rose-400">
                    出库单读取失败
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {order.deliveriesError}
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    这不代表「没有出库单」—— 刷新后重试，或到 ERP 订单页确认。
                  </p>
                </div>
              ) : (order.deliveries?.length ?? 0) === 0 ? (
                <EmptyHint
                  title={detailPending ? '正在加载出库单…' : 'Odoo 里还没有这张订单的出库单'}
                  hint={
                    detailPending
                      ? undefined
                      : '订单确认后 Odoo 会按交货策略生成交货单；卡在这里通常是产品设为「非库存型」。'
                  }
                />
              ) : (
                <div className="overflow-x-auto">
                  <table className={TABLE}>
                    <thead>
                      <tr className={TR}>
                        <th className={TH}>单号</th>
                        <th className={TH}>状态</th>
                        <th className={TH}>计划日期</th>
                        <th className={TH}>完成日期</th>
                        <th className={TH}>明细</th>
                        <th className={`${TH} text-right`}>需求 / 已出</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(order.deliveries ?? []).map((d) => (
                        <tr key={d.id} className={TR}>
                          <td className={`${TD} font-medium`}>{d.name || '—'}</td>
                          <td className={TD}>
                            <Badge
                              variant="outline"
                              className={
                                d.state === 'done'
                                  ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300'
                                  : d.state === 'assigned'
                                    ? 'bg-sky-100 text-sky-700 dark:bg-sky-950 dark:text-sky-300'
                                    : d.state === 'confirmed'
                                      ? 'bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300'
                                      : 'bg-muted text-muted-foreground'
                              }
                            >
                              {d.stateLabel || d.state}
                            </Badge>
                          </td>
                          <td className={TD}>{d.scheduledDate || '—'}</td>
                          <td className={TD}>{d.dateDone || '—'}</td>
                          <td className={`${TD} max-w-[320px] text-xs text-muted-foreground`}>
                            {d.moves.length === 0
                              ? '无明细'
                              : d.moves.length === 1
                                ? `${d.moves[0].product} × ${d.moves[0].demand}`
                                : `${d.moves[0].product} 等 ${d.moves.length} 项`}
                          </td>
                          <td className={`${TD} text-right tabular-nums`}>
                            {d.qtyDemand} / {d.qtyDone}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Panel>
          ) : null}

          {tab === 'shipping' ? (
            <Panel title="船务" subtitle="订舱后由船信息回写（不是仓库出库）">
              {order.shipment ? (
                <dl className="grid grid-cols-2 gap-x-6 gap-y-3 md:grid-cols-4">
                  {[
                    ['船名航次', order.shipment.vessel],
                    ['航线', `${order.shipment.pol} → ${order.shipment.pod}`],
                    ['ETD / ETA', `${order.shipment.etd} / ${order.shipment.eta}`],
                    ['提单号', order.shipment.tracking ?? '待录入'],
                  ].map(([label, value]) => (
                    <div key={label}>
                      <dt className="text-[11px] text-muted-foreground">{label}</dt>
                      <dd className="mt-0.5 text-sm text-foreground">{value}</dd>
                    </div>
                  ))}
                </dl>
              ) : (
                <EmptyHint
                  title="还没有船务信息"
                  hint="订舱出运后，船名航次、航线与提单号会显示在这里。"
                />
              )}
            </Panel>
          ) : null}

          {tab === 'timeline' ? (
            <Panel title="时间线" subtitle="订单事件按时间正序">
              {order.timeline.length === 0 ? (
                <EmptyHint
                  title={detailPending ? '正在加载时间线…' : '暂无订单事件记录'}
                  hint={detailPending ? undefined : '状态推进、收款与单证动作会记录到这里。'}
                />
              ) : (
                <ol className="space-y-3">
                  {order.timeline.map((e, i) => (
                    <li key={i} className="flex gap-3">
                      <span
                        className={`mt-1.5 size-2 shrink-0 rounded-full ${
                          e.kind === 'payment'
                            ? 'bg-emerald-500'
                            : e.kind === 'doc'
                              ? 'bg-violet-500'
                              : e.kind === 'automation'
                                ? 'bg-amber-500'
                                : e.kind === 'status'
                                  ? 'bg-sky-500'
                                  : 'bg-zinc-400'
                        }`}
                      />
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-foreground">{e.title}</p>
                        <p className="mt-0.5 text-xs text-muted-foreground">
                          {e.date}
                          {e.detail ? ` · ${e.detail}` : ''}
                        </p>
                      </div>
                    </li>
                  ))}
                </ol>
              )}
            </Panel>
          ) : null}
        </div>

        {/* ── 右栏 ────────────────────────────────────────────────────── */}
        <div className="space-y-4">
          <Panel title="客户" subtitle="档案与 360 视图">
            <div className="flex items-center gap-3">
              <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-brand-100 text-brand-600">
                <UserRound className="size-4" />
              </div>
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-foreground">{order.customer}</p>
                <p className="mt-0.5 truncate text-xs text-muted-foreground">
                  {order.country || '地区未填'}
                </p>
              </div>
            </div>
            <Button variant="outline" size="sm" className="mt-3 w-full" asChild>
              <Link
                to={
                  customerId
                    ? `/crm/customers/${encodeURIComponent(customerId)}`
                    : '/crm/customers'
                }
              >
                打开客户 360
              </Link>
            </Button>
            {!customerId ? (
              <p className="mt-2 text-[11px] text-muted-foreground">
                未能按名字匹配到客户档案，链接指向客户列表。
              </p>
            ) : null}
          </Panel>

          <Panel title="交付项目" subtitle="订单关联的项目">
            <EmptyHint
              title="尚未接入项目关联"
              hint="订单与项目之间还没有关联字段；接通后这里显示项目名称与进度。"
            />
          </Panel>

          <Panel title="订单风险" subtitle="由收款计划推导">
            {nextDue ? (
              <div
                className={`rounded-lg border p-3 text-xs ${
                  Number.isNaN(nextDue.days) || nextDue.days >= 0
                    ? 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-300'
                    : 'border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-300'
                }`}
              >
                <b>
                  {nextDue.entry.installment} {formatMoney(nextDue.entry.amount - nextDue.entry.received, order.currency)}{' '}
                  {Number.isNaN(nextDue.days)
                    ? `于 ${nextDue.entry.dueDate} 到期`
                    : nextDue.days < 0
                      ? `已逾期 ${Math.abs(nextDue.days)} 天`
                      : `${nextDue.entry.dueDate} 到期`}
                </b>
                <p className="mt-1 opacity-80">
                  {Number.isNaN(nextDue.days)
                    ? '到期日未填，请先补全收款计划。'
                    : nextDue.days < 0
                      ? '请优先催收，回款后再安排后续履约。'
                      : `距到期 ${nextDue.days} 天；到账后再安排订舱与出运。`}
                </p>
              </div>
            ) : (
              <div className="rounded-lg border border-border bg-secondary/40 p-3 text-xs text-muted-foreground">
                <b className="text-foreground">收款已结清</b>
                <p className="mt-1">当前没有待收计划，关注交付签收与售后。</p>
              </div>
            )}
            <div className="mt-3 flex items-center gap-1.5 text-[11px] text-muted-foreground">
              <Sparkles className="size-3" />
              AI 履约建议与催款函在订单中心的详情抽屉里生成。
            </div>
          </Panel>

          <Panel title="关联单证包" subtitle="按订单齐套档案组织">
            <div className="flex items-center gap-3">
              <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-brand-100 text-brand-600">
                <Boxes className="size-4" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium text-foreground">
                  DOC-{order.code}
                </p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {docs.length > 0 ? `已登记 ${docs.length} 份单证` : '暂无单证记录'}
                </p>
              </div>
            </div>
            <Button variant="outline" size="sm" className="mt-3 w-full" asChild>
              <Link to={`/documents/packages/${encodeURIComponent(order.id)}`}>打开单证包</Link>
            </Button>
          </Panel>
        </div>
      </div>
    </PageBody>
  );
}
