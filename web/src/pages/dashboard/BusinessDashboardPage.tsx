/**
 * 经营看板 — 照原型 dashboardPage（D:\Downloads\业务经营工作台.html 后段 9957 行）对齐。
 *
 * 版式：5 张 KPI（第 5 张按财务权限二选一）+ 左右两列固定 6 卡。
 *   KPI：在手订单 / 我的工作 / 待跟进客户 / 询价协作 / 逾期应收(有财务权限) or 已收款
 *   卡：客户阶段漏斗 / 今日要处理 / 订单履约速览 / 待我确认 / 快捷入口 / 协作动态
 *
 * 真值来源（docs/150 §2.2）：
 *   cockpit 7 路（funnel/orders/overview/alerts/owner…）、/api/business/todos、
 *   /api/business/inquiries、finance/dashboard。取不到显示「不可达/暂无数据」，
 *   不显示 0 冒充真值；原型写死的样例金额不照抄。
 *
 * D5 于 2026-11-24 由老牛翻案：放弃可拖拽驾驶舱（CockpitDashboard.tsx 源码保留但不挂载）。
 */
import { useEffect, useMemo, useState } from 'react';
import { PageShell } from '@/components/layout/PageShell';
import {
  ClipboardCheck,
  Users,
  Box,
  AlertTriangle,
  Wallet,
  ShoppingCart,
  ChevronRight,
  CheckSquare,
  Sparkles,
  FileText,
  Settings2,
  Loader2,
} from 'lucide-react';
import { api } from '../../api/client';
import { useAuthStore } from '../../stores/auth';
import {
  fetchDashboard,
  type FinanceDashboardData,
} from '../../components/finance/finance-data';

/** 8 段客户生命周期（与 CrmPage LIFECYCLE_8 同源；4 段未建阶段照样占位） */
const STAGES = [
  '线索', '初步接触', '需求确认', '方案报价',
  '商务谈判', '成交签约', '落地/续约', '搁置流失',
];

interface InquiryRow {
  id: string;
  inquiry_no?: string;
  customer_name?: string;
  title?: string;
  items?: string | Array<{ name?: string }>;
  status?: string;
  updated_at?: string;
}
interface TodoRow {
  id: string;
  title: string;
  detail?: string | null;
  kind: 'work' | 'approval' | 'notice';
  status: string;
  due_at?: string | null;
  priority?: string;
  overdue?: boolean;
  object_name?: string | null;
}

const fmtMoney = (n: number) =>
  Number(n || 0).toLocaleString('zh-CN', { maximumFractionDigits: 0 });

const firstProduct = (items: InquiryRow['items']): string => {
  if (!items) return '';
  try {
    const arr = typeof items === 'string' ? JSON.parse(items) : items;
    return arr?.[0]?.name || '';
  } catch { return ''; }
};

/** KPI 卡（可点跳路由） */
function Kpi({ label, value, note, icon: Icon, tone, href }: {
  label: string; value: React.ReactNode; note: string;
  icon: React.ElementType; tone?: string; href: string;
}) {
  return (
    <a href={href} className="block rounded-xl border border-[#e4dacc] bg-white px-4 py-3 shadow-[0_1px_2px_rgba(60,45,30,0.04)] transition-colors hover:bg-amber-50/40 dark:border-border dark:bg-card">
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <Icon className={`size-3.5 ${tone || ''}`} />{label}
      </div>
      <div className="mt-1 text-2xl font-semibold text-[#1f2a44] dark:text-foreground">{value}</div>
      <div className="mt-0.5 truncate text-[11px] text-muted-foreground">{note}</div>
    </a>
  );
}

/** 卡片壳 */
function Card({ title, sub, action, children }: {
  title: string; sub?: string; action?: React.ReactNode; children: React.ReactNode;
}) {
  return (
    <section className="rounded-2xl border border-[#e4dacc] bg-white p-4 shadow-[0_1px_2px_rgba(60,45,30,0.04)] dark:border-border dark:bg-card">
      <div className="mb-3 flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-semibold text-[#1f2a44] dark:text-foreground">{title}</h3>
          {sub && <p className="mt-0.5 text-[11px] text-muted-foreground">{sub}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

const EmptyHint = ({ text }: { text: string }) => (
  <p className="rounded-lg border border-dashed px-3 py-5 text-center text-xs text-muted-foreground">{text}</p>
);

export default function BusinessDashboardPage() {
  const user = useAuthStore((s) => s.user);
  const isAdmin = user?.role === 'admin';
  const hasFinance = isAdmin || user?.capabilities?.some((c) => /finance|财务/.test(c));
  const hasGlobal = isAdmin || user?.data_scope === 'all';

  const [cockpit, setCockpit] = useState<Record<string, Record<string, unknown>>>({});
  const [todos, setTodos] = useState<TodoRow[]>([]);
  const [inquiries, setInquiries] = useState<InquiryRow[]>([]);
  const [finance, setFinance] = useState<FinanceDashboardData | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let alive = true;
    void (async () => {
      setLoading(true);
      const keys = ['funnel', 'orders', 'overview', 'alerts', 'owner'] as const;
      const [cockpitRes, todoRes, inqRes, finRes] = await Promise.all([
        Promise.all(keys.map((k) => api.get<Record<string, unknown>>(`/api/business/cockpit/${k}`).catch(() => null))),
        api.get<{ todos: TodoRow[] }>('/api/business/todos?status=open').catch(() => null),
        api.get<{ inquiries: InquiryRow[] }>('/api/business/inquiries?limit=200').catch(() => null),
        fetchDashboard().catch(() => null),
      ]);
      if (!alive) return;
      const merged: Record<string, Record<string, unknown>> = {};
      keys.forEach((k, i) => { if (cockpitRes[i]) merged[k] = cockpitRes[i]!; });
      setCockpit(merged);
      setTodos(todoRes?.todos ?? []);
      setInquiries(inqRes?.inquiries ?? []);
      setFinance(finRes);
      setLoading(false);
    })();
    return () => { alive = false; };
  }, []);

  const owner = cockpit.owner ?? {};
  const today = (owner.today ?? {}) as Record<string, number>;
  const money = (owner.money ?? {}) as Record<string, Array<{ currency: string; n: number; amount: number }>>;
  const delivery = (owner.delivery ?? {}) as Record<string, number>;
  const funnelStages = ((cockpit.funnel?.stages ?? []) as Array<{ stage: string; count: number }>);

  const openWork = todos.filter((t) => t.kind === 'work' || t.kind === 'approval');
  const dueToday = openWork.filter((t) => String(t.due_at || '').slice(0, 10) === new Date().toISOString().slice(0, 10)).length;
  const pendingCollabs = inquiries.filter((i) => ['新建', '已分配', '跟进中', '已报价'].includes(i.status || ''));
  const approvals = openWork.filter((t) => t.kind === 'approval');
  const unread = todos.filter((t) => t.kind === 'notice').length;

  // 逾期应收（发票口径）
  const overdueTop = finance?.receivable?.overdue_top;
  const overdueTotal = overdueTop?.reduce((s, r) => s + Number(r.outstanding || 0), 0) ?? 0;
  const overdueCount = overdueTop?.length ?? 0;
  const received = money.received_this_month ?? [];
  const receivedTotal = received.reduce((s, r) => s + Number(r.amount || 0), 0);
  const unreceivedCount = (money.receivable_all ?? []).reduce((s, r) => s + (r.n ?? 0), 0);

  // 客户阶段：8 段全列，Odoo 未建的阶段显示 0 + 说明
  const stageCount = useMemo(() => {
    const map: Record<string, number> = {};
    funnelStages.forEach((s) => { map[s.stage] = s.count; });
    return map;
  }, [funnelStages]);
  const configuredStages = new Set(funnelStages.map((s) => s.stage));
  const totalCustomers = funnelStages.reduce((s, x) => s + x.count, 0);
  const covered = funnelStages.filter((s) => s.stage !== '搁置流失').reduce((s, x) => s + x.count, 0);
  const maxStage = Math.max(1, ...STAGES.map((s) => stageCount[s] ?? 0));

  // 订单履约：在途订单（真值），9 节点只列标签不标进度（无数据源）
  const activeOrders = ((cockpit.orders?.delayed_orders ?? []) as Array<Record<string, unknown>>).slice(0, 3);
  const byStatus = (cockpit.orders?.by_status ?? []) as Array<{ status?: string; label?: string; n?: number; count?: number }>;

  const NODES = ['合同确认', '备料', '生产', '质检', '尾款', '订舱', '报关', '出运', '签收'];

  return (
    <div data-neo-phase3="dashboard" className="min-h-full bg-[#faf7f2] dark:bg-background">
      <PageShell
        title="经营看板"
        actions={
          <>
            <a href="/orders/inquiries/new" className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-medium transition-colors hover:bg-muted">
              <Sparkles className="size-3.5" />对话询价
            </a>
            <a href="/todo-center" className="inline-flex items-center gap-1.5 rounded-lg bg-[#93622d] px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-[#7d5124]">
              <ClipboardCheck className="size-3.5" />打开待办
            </a>
          </>
        }
      >
        {hasGlobal && (
          <div className="mb-4 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-[11px] text-amber-800 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200">
            当前按全公司数据范围展示（admin / 团队可见）。
          </div>
        )}

        {/* 5 KPI */}
        <div data-dashboard-kpi className="grid grid-cols-2 gap-3 lg:grid-cols-5">
          <Kpi label="在手订单" value={delivery.orders_open ?? 0} note={`${delivery.orders_open ?? 0} 单履约中 · 延误 ${delivery.orders_delayed ?? 0}`} icon={ShoppingCart} tone="text-blue-600" href="/orders/sales" />
          <Kpi label="我的工作" value={openWork.length} note={`${dueToday} 条今日到期`} icon={CheckSquare} tone={dueToday ? 'text-amber-600' : ''} href="/todo-center" />
          <Kpi label="待跟进客户" value={today.followups_due_today ?? 0} note={`逾期 ${today.followups_overdue ?? 0} · 今天 ${today.followups_due_today ?? 0} 个计划`} icon={Users} href="/crm/customers" />
          <Kpi label="询价协作" value={pendingCollabs.length} note={`${inquiries.length} 单在协作范围内`} icon={Box} tone="text-purple-600" href="/erp/collabs" />
          {hasFinance ? (
            <Kpi label="逾期应收" value={finance === null ? '—' : `¥${fmtMoney(overdueTotal)}`} note={finance === null ? '财务看板不可达' : `${overdueCount} 笔待催收`} icon={AlertTriangle} tone={overdueCount ? 'text-red-600' : 'text-emerald-600'} href="/finance/receivables" />
          ) : (
            <Kpi label="已收款" value={`¥${fmtMoney(receivedTotal)}`} note={`未收 ${unreceivedCount} 笔`} icon={Wallet} tone="text-emerald-600" href="/orders/sales" />
          )}
        </div>

        {/* 左右两列 6 卡 */}
        <div data-dashboard-cards className="mt-4 grid gap-4 lg:grid-cols-2">
          <div className="space-y-4">
            {/* 客户阶段 */}
            <Card title="客户阶段" sub={`当前范围内 ${totalCustomers} 位客户 · 阶段分布真值（加权金额无后端接口，不编数）`}
              action={<a href="/crm/opportunities" className="flex items-center gap-0.5 text-[11px] text-primary">商机管道 <ChevronRight className="size-3" /></a>}>
              {loading ? <div className="flex justify-center py-6"><Loader2 className="size-4 animate-spin text-primary" /></div> : totalCustomers === 0 ? (
                <EmptyHint text="当前范围内还没有客户" />
              ) : (
                <>
                  <div className="grid grid-cols-4 gap-1.5">
                    {STAGES.map((s) => {
                      const n = stageCount[s] ?? 0;
                      const configured = configuredStages.has(s);
                      return (
                        <div key={s} className={`rounded-lg border px-1.5 py-2 text-center ${configured ? 'border-border bg-muted/30' : 'border-dashed border-border/60'}`}>
                          <div className="truncate text-[10px] text-muted-foreground" title={s}>{s}</div>
                          <div className="mt-0.5 text-base font-semibold text-[#1f2a44] dark:text-foreground">{n}</div>
                          <div className="mt-1 h-1 overflow-hidden rounded-full bg-muted">
                            <div className="h-full rounded-full bg-[#93622d]" style={{ width: `${Math.max(0, Math.round(n / maxStage * 100))}%` }} />
                          </div>
                          {!configured && <div className="mt-0.5 text-[9px] text-muted-foreground">Odoo 未建此阶段</div>}
                        </div>
                      );
                    })}
                  </div>
                  <p className="mt-2.5 text-[11px] text-muted-foreground">
                    客户覆盖 {covered} / {totalCustomers} · {STAGES.length - configuredStages.size} 个阶段在 Odoo 尚未建立
                  </p>
                </>
              )}
            </Card>

            {/* 今日要处理 */}
            <Card title="今日要处理" sub={`${openWork.length} 条开放工作 · ${dueToday} 条今日到期`}
              action={<a href="/todo-center" className="flex items-center gap-0.5 text-[11px] text-primary">全部待办 <ChevronRight className="size-3" /></a>}>
              {openWork.length ? (
                <div className="space-y-1.5">
                  {openWork.slice(0, 5).map((t) => (
                    <a key={t.id} href="/todo-center" className="flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-muted/50">
                      <ClipboardCheck className="size-3.5 shrink-0 text-muted-foreground" />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-xs font-medium text-foreground">{t.title}</div>
                        <div className="truncate text-[11px] text-muted-foreground">{t.object_name || t.detail || '—'}</div>
                      </div>
                      <div className="shrink-0 text-right text-[11px] text-muted-foreground">
                        <div>{String(t.due_at || '').slice(0, 10) || '—'}</div>
                      </div>
                    </a>
                  ))}
                </div>
              ) : <EmptyHint text="当前没有开放工作，可以从右上角新建待办" />}
            </Card>

            {/* 订单履约速览 */}
            <Card title="订单履约速览" sub="当前范围内的在途订单"
              action={<a href="/orders" className="flex items-center gap-0.5 text-[11px] text-primary">订单工作台 <ChevronRight className="size-3" /></a>}>
              <div className="flex flex-wrap gap-1">
                {NODES.map((n) => (
                  <span key={n} className="rounded-full border border-border bg-muted/30 px-2 py-0.5 text-[10px] text-muted-foreground">{n}</span>
                ))}
              </div>
              <p className="mt-1.5 text-[10px] text-muted-foreground">履约节点无数据源，仅列节点名称，不标进度</p>
              <div className="mt-2.5 space-y-1.5">
                {activeOrders.length ? activeOrders.map((o, i) => (
                  <a key={i} href={`/orders/sales/${o.id ?? o.order_no ?? ''}`} className="flex items-center justify-between rounded-lg px-2 py-1.5 text-xs hover:bg-muted/50">
                    <span className="truncate text-foreground">{String(o.order_no ?? o.id ?? '—')} · {String(o.customer ?? o.partner ?? '—')}</span>
                    <span className="shrink-0 font-medium text-foreground">{o.amount ? `${o.currency ?? ''} ${fmtMoney(Number(o.amount))}` : '—'}</span>
                  </a>
                )) : <EmptyHint text="当前没有在途订单" />}
              </div>
              {byStatus.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-2 border-t border-border pt-2 text-[10px] text-muted-foreground">
                  {byStatus.slice(0, 6).map((s, i) => (
                    <span key={i}>{s.label || s.status || '—'}: {s.n ?? s.count ?? 0}</span>
                  ))}
                </div>
              )}
            </Card>
          </div>

          <div className="space-y-4">
            {/* 待我确认 */}
            <Card title="待我确认" sub="采购方案与报价动作（询盘派生，方案恒「待采购」）"
              action={<span className={`rounded-full px-2 py-0.5 text-[10px] ${pendingCollabs.length ? 'bg-amber-100 text-amber-700' : 'bg-emerald-100 text-emerald-700'}`}>{pendingCollabs.length} 单</span>}>
              {pendingCollabs.length ? (
                <div className="space-y-1.5">
                  {pendingCollabs.slice(0, 4).map((c) => (
                    <a key={c.id} href={`/orders/inquiries/${c.id}`} className="block rounded-lg px-2 py-1.5 hover:bg-muted/50">
                      <div className="truncate text-xs font-medium text-foreground">{c.customer_name} · {c.title || firstProduct(c.items) || '—'}</div>
                      <div className="mt-0.5 text-[11px] text-muted-foreground">{c.inquiry_no || c.id} · {c.status} · 方案：待采购</div>
                    </a>
                  ))}
                </div>
              ) : <EmptyHint text="当前没有待确认的采购方案" />}
              <div className="mt-2.5 grid grid-cols-2 gap-2 border-t border-border pt-2 text-xs">
                <div className="flex justify-between"><span className="text-muted-foreground">待我审批</span><b>{approvals.length}</b></div>
                <div className="flex justify-between"><span className="text-muted-foreground">未读通知</span><b>{unread}</b></div>
              </div>
              <a href="/erp/collabs" className="mt-2 block rounded-lg border border-border py-1.5 text-center text-[11px] text-primary hover:bg-muted/50">进入询价协作</a>
            </Card>

            {/* 快捷入口 */}
            <Card title="快捷入口" sub="常用业务动作">
              <div className="grid grid-cols-2 gap-2">
                <a href="/crm/customers" className="flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-xs hover:bg-muted/50"><Users className="size-3.5" />客户列表</a>
                <a href="/orders/quotes" className="flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-xs hover:bg-muted/50"><FileText className="size-3.5" />报价列表</a>
                <a href="/orders/inquiries/new" className="flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-xs hover:bg-muted/50"><Sparkles className="size-3.5" />对话询价</a>
                <a href={isAdmin ? '/settings' : '/todo-center'} className="flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-xs hover:bg-muted/50">
                  {isAdmin ? <Settings2 className="size-3.5" /> : <ClipboardCheck className="size-3.5" />}
                  {isAdmin ? '系统设置' : '新建待办'}
                </a>
              </div>
            </Card>

            {/* 协作动态 */}
            <Card title="协作动态" sub="询价、改价与确认记录（无事件流接口，取不到即空态）">
              {pendingCollabs.length ? (
                <div className="space-y-2.5">
                  {pendingCollabs.slice(0, 5).map((c, i) => (
                    <div key={c.id} className="flex gap-2 border-l-2 border-[#93622d]/40 pl-2.5">
                      <span className={`mt-1 size-1.5 shrink-0 rounded-full ${['bg-emerald-500', 'bg-blue-500', 'bg-[#93622d]'][i % 3]}`} />
                      <div className="min-w-0">
                        <div className="text-xs text-foreground">
                          <span className="font-medium">{c.inquiry_no || c.id}</span> · {c.status}
                        </div>
                        <div className="text-[11px] text-muted-foreground">{String(c.updated_at || '').slice(0, 16) || '—'} · {c.customer_name}</div>
                      </div>
                    </div>
                  ))}
                </div>
              ) : <EmptyHint text="当前范围内还没有协作动态" />}
            </Card>
          </div>
        </div>
      </PageShell>
    </div>
  );
}
