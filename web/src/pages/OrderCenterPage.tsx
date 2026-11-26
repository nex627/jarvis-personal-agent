// 外贸订单中心 — 按交接方案 §3.1 建设的前端业务中心。
// 默认读真实 API；只有显式示例模式才展示 trade-order-demo.ts 的示例数据。
// AI 按钮通过现有数字员工桥生成方案草稿，不直接执行任何业务动作。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useUiStyle } from '../hooks/useUiStyle';
import { ORDER_BUCKETS, countOrderBuckets, orderBucketOf, todayIso } from '@/components/orders/order-bucket';
import { NeoOrderOverview } from '../components/NeoOrderOverview';
import { DocumentOrderPanel } from '../components/documents/DocumentOrderPanel';
import { createOrderReceivable } from '../services/documents-api';
import {
  AlertTriangle,
  ArrowUpRight,
  Banknote,
  Boxes,
  ClipboardList,
  Container,
  FileCheck2,
  FileWarning,
  FlaskConical,
  Inbox,
  Search,
  ShieldCheck,
  Sparkles,
  Truck,
  Loader2,
} from 'lucide-react';
import { toast } from 'sonner';
import { EmptyState } from '@/components/common/EmptyState';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from '@/components/ui/sheet';
import { Tabs, TabsContent } from '@/components/ui/tabs';
import {
  invokeDigitalEmployee,
  type AgentTaskKind,
} from '../utils/agent-bridge';
import {
  getAbnormalOrders,
  getKpis,
  getRecentEvents,
  getReceivableRows,
  formatMoney,
  orderOutstanding,
  orderReceived,
  INQUIRY_STATUSES,
  QUOTATION_STATUSES,
  QUOTE_MARGIN_FLOOR,
  SAMPLE_STATUSES,
  TRADE_DOCUMENTS,
  TRADE_INQUIRIES,
  TRADE_ORDERS,
  TRADE_QUOTATIONS,
  TRADE_SAMPLES,
  type MilestoneState,
  type QuotationStatus,
  type SampleStatus,
  type TradeDocumentRow,
  type TradeInquiry,
  type TradeOrder,
  type TradeQuotation,
  type TradeSample,
  loadTradeBoardFromApi,
  loadOrderDetailLazy,
  buildOrderWithDetail,
  getCachedOrderDetail,
  hasOrderDetail,
  registerReceivablePayment,
  updateMilestoneStatus,
  type MilestoneWriteStatus,
  type ReceivableRow,
  // 【2026-11-06】作废 / 采购申请
  voidTradeDoc,
  unvoidTradeDoc,
  loadPurchaseRequests,
  loadVendors,
  createRfqForPurchaseRequest,
  type PurchaseRequestRow,
  type VendorRow,
  type VoidDocKind,
} from '../services/trade-order-demo';
// 待办统一走待办中心（docs/201 §5）：这里只是按 source_module=purchase 筛出采购那一份。
import {
  loadBizTodos,
  setBizTodoStatus,
  type BizTodoRow,
} from '../services/business-api';
import { useAuthStore } from '../stores/auth';
import { exitDemoMode, useDataSource } from '../hooks/useDataSource';
import { PageShell } from '../components/layout/PageShell';
import {
  DataErrorNotice,
  DemoModeNotice,
} from '../components/common/DataStateNotice';

// 故障态用的空集合：引用稳定（避免每次渲染新建数组导致 useMemo 失效）
const EMPTY_ORDERS: TradeOrder[] = [];
const EMPTY_INQUIRIES: TradeInquiry[] = [];
const EMPTY_QUOTATIONS: TradeQuotation[] = [];
const EMPTY_SAMPLES: TradeSample[] = [];
const EMPTY_DOCUMENTS: TradeDocumentRow[] = [];

// ---------- 状态与样式映射 ----------

const TONE: Record<string, string> = {
  新建: 'bg-sky-500/15 text-sky-600 dark:text-sky-400',
  已分配: 'bg-indigo-500/15 text-indigo-600 dark:text-indigo-400',
  跟进中: 'bg-amber-500/15 text-amber-600 dark:text-amber-400',
  已报价: 'bg-violet-500/15 text-violet-600 dark:text-violet-400',
  已转订单: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400',
  已丢失: 'bg-zinc-500/10 text-zinc-500 dark:text-zinc-400',
  草稿: 'bg-zinc-500/10 text-zinc-500 dark:text-zinc-400',
  待审批: 'bg-amber-500/15 text-amber-600 dark:text-amber-400',
  已批准: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400',
  已发送: 'bg-sky-500/15 text-sky-600 dark:text-sky-400',
  已接受: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400',
  已拒绝: 'bg-rose-500/15 text-rose-600 dark:text-rose-400',
  已过期: 'bg-zinc-500/10 text-zinc-500 dark:text-zinc-400',
  申请中: 'bg-sky-500/15 text-sky-600 dark:text-sky-400',
  已寄出: 'bg-indigo-500/15 text-indigo-600 dark:text-indigo-400',
  已签收: 'bg-violet-500/15 text-violet-600 dark:text-violet-400',
  已反馈: 'bg-amber-500/15 text-amber-600 dark:text-amber-400',
  待确认: 'bg-sky-500/15 text-sky-600 dark:text-sky-400',
  待定金: 'bg-amber-500/15 text-amber-600 dark:text-amber-400',
  履约中: 'bg-blue-500/15 text-blue-600 dark:text-blue-400',
  待尾款: 'bg-amber-500/15 text-amber-600 dark:text-amber-400',
  待出运: 'bg-violet-500/15 text-violet-600 dark:text-violet-400',
  已出运: 'bg-cyan-500/15 text-cyan-600 dark:text-cyan-400',
  已完成: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400',
  已取消: 'bg-zinc-500/10 text-zinc-500 dark:text-zinc-400',
  齐全: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400',
  待补充: 'bg-rose-500/15 text-rose-600 dark:text-rose-400',
  审核中: 'bg-amber-500/15 text-amber-600 dark:text-amber-400',
  高: 'bg-rose-500/15 text-rose-600 dark:text-rose-400',
  中: 'bg-amber-500/15 text-amber-600 dark:text-amber-400',
  低: 'bg-zinc-500/10 text-zinc-500 dark:text-zinc-400',
  未设置: 'bg-zinc-500/10 text-zinc-500 dark:text-zinc-400',
  正常: 'bg-zinc-500/10 text-zinc-500 dark:text-zinc-400',
  即将到期: 'bg-amber-500/15 text-amber-600 dark:text-amber-400',
  已逾期: 'bg-rose-500/15 text-rose-600 dark:text-rose-400',
  已收齐: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400',
  // 【2026-11-06】作废（只作废不删）与采购申请状态
  已作废: 'bg-zinc-500/10 text-zinc-400 line-through dark:text-zinc-500',
  待处理: 'bg-amber-500/15 text-amber-600 dark:text-amber-400',
  已下单: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400',
};

function StatusBadge({ status }: { status: string }) {
  return (
    <span
      className={`inline-flex shrink-0 items-center whitespace-nowrap rounded-full px-2 py-1 text-[10px] font-semibold ${TONE[status] ?? TONE['草稿']}`}
    >
      {status}
    </span>
  );
}

/**
 * 状态标签条（原型 `.view-tabs`）：一行胶囊，当前项白底，右侧带条数。
 * 询盘 / 报价 / 销售订单三个一级列表共用，避免三处各写一套样式。
 */
function StatusChips({
  value,
  onChange,
  options,
  counts,
}: {
  value: string;
  onChange: (next: string) => void;
  options: readonly string[];
  counts: Record<string, number>;
}) {
  return (
    <div className="flex flex-wrap items-center gap-[3px] rounded-lg border border-[#e9e0d1] bg-[#f3eee4] p-0.5">
      {options.map((item) => (
        <button
          key={item}
          type="button"
          onClick={() => onChange(item)}
          aria-pressed={value === item}
          className={[
            'whitespace-nowrap rounded-md px-2.5 py-1.5 text-[10.5px] font-semibold transition-colors',
            value === item
              ? 'bg-white text-[#1c2b3a] shadow-[0_1px_4px_rgba(28,43,58,.08)]'
              : 'text-[#857c6d] hover:text-[#1c2b3a]',
          ].join(' ')}
        >
          {item}
          <span className="ml-1.5 text-[9px] tabular-nums opacity-70">
            {counts[item] ?? 0}
          </span>
        </button>
      ))}
    </div>
  );
}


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

// ---------- 通用小组件 ----------

function KpiCard({
  label,
  value,
  hint,
  icon: Icon,
  tone,
}: {
  label: string;
  value: string | number;
  hint?: string;
  icon: typeof Container;
  tone: string;
}) {
  return (
    <div className="rounded-xl border border-[#e4dacc] bg-white p-3.5">
      <div className="flex items-center justify-between text-[10px] text-[#8f8373]">
        {label}
        <Icon className={`size-3.5 ${tone}`} />
      </div>
      <strong className="mt-2 block text-2xl leading-none">{value}</strong>
      {hint ? (
        <p className="mt-1.5 text-[10px] text-[#978a7a]">{hint}</p>
      ) : null}
    </div>
  );
}

function FilterSelect({
  value,
  onChange,
  options,
  label,
}: {
  value: string;
  onChange: (value: string) => void;
  options: readonly string[];
  label: string;
}) {
  return (
    <select
      value={value}
      onChange={(event) => onChange(event.target.value)}
      className="h-9 rounded-lg border border-[#ded3c3] bg-[#fcfbf8] px-3 text-xs outline-none"
      aria-label={label}
    >
      {options.map((item) => (
        <option key={item}>{item}</option>
      ))}
    </select>
  );
}

/** 作废单筛选下拉（三态，三个页签共用一份状态）。 */
function VoidScopeSelect({
  value,
  onChange,
}: {
  value: 'hide' | 'all' | 'only';
  onChange: (value: 'hide' | 'all' | 'only') => void;
}) {
  const LABELS = ['隐藏作废', '含作废', '只看作废'] as const;
  return (
    <FilterSelect
      value={value === 'hide' ? LABELS[0] : value === 'all' ? LABELS[1] : LABELS[2]}
      onChange={(next) =>
        onChange(next === LABELS[2] ? 'only' : next === LABELS[1] ? 'all' : 'hide')
      }
      options={LABELS}
      label="作废单筛选"
    />
  );
}

function EmptyHint({ text }: { text: string }) {
  return (
    <div className="px-4 py-10 text-center text-xs text-[#a99b89]">{text}</div>
  );
}

/** 表格卡片容器：标题 + 筛选区 + 可横向滚动表格；`stats` 是指标条（可无） */
function TableCard({
  title,
  desc,
  filters,
  stats,
  children,
}: {
  title: string;
  desc: string;
  filters?: React.ReactNode;
  stats?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="space-y-3">
      {stats}
      <section className="overflow-hidden rounded-2xl border border-[#e4dacc] bg-white">
        <div className="flex flex-col gap-3 border-b border-[#ece4d8] p-4 lg:flex-row lg:items-center">
          <div className="mr-auto">
            <h2 className="text-sm font-bold">{title}</h2>
            <p className="mt-1 text-[10px] text-[#8f8373]">{desc}</p>
          </div>
          {filters ? <div className="flex flex-wrap gap-2">{filters}</div> : null}
        </div>
        <div className="overflow-x-auto">{children}</div>
      </section>
    </div>
  );
}

const KIND_DOT: Record<string, string> = {
  status: 'bg-sky-500',
  payment: 'bg-emerald-500',
  doc: 'bg-violet-500',
  automation: 'bg-amber-500',
  note: 'bg-zinc-400',
};

// 作废状态：订单侧叫「已取消」（Odoo state=cancel），询盘/报价侧叫「已作废」。
const VOID_STATUS_TEXT = ['已作废', '已取消'];

/**
 * 询盘「进行中」聚合口径（docs/170 · A1）。
 *
 * 后端看板的「进行中询盘」= 状态 ∈ {新建, 已分配, 跟进中} 且未作废。
 * Odoo 侧没有这个枚举，所以前端也必须按同一集合聚合 —— 否则看板卡片说 2 条、
 * 点进来列表却是别的数，又回到「两个口径」。
 */
const INQUIRY_IN_PROGRESS = ['新建', '已分配', '跟进中'];

function inquiryHitStatus(status: string, filter: string): boolean {
  if (filter === '全部') return true;
  if (filter === '进行中') return INQUIRY_IN_PROGRESS.includes(status);
  return status === filter;
}

/**
 * 作废单筛选（2026-11-07 业务要求：默认过滤，需单独筛选才出现）。
 *
 * - 默认 `hide`：列表不当作废单，避免满屏灰行淹没在跟单据
 * - `only`：只看作废，用于追溯/撤销作废
 * - 状态下拉已经明确选了作废状态时，自动按 `only` 处理 ——
 *   否则用户选「已取消」却被默认隐藏，会以为筛选坏了
 */
function hitVoidScope(
  scope: 'hide' | 'all' | 'only',
  status: string,
  statusFilter: string,
): boolean {
  const isVoid = VOID_STATUS_TEXT.includes(status);
  const effective = VOID_STATUS_TEXT.includes(statusFilter) ? 'only' : scope;
  if (effective === 'only') return isVoid;
  if (effective === 'all') return true;
  return !isVoid;
}

// ---------- 页面 ----------

/** tab ←→ 独立 URL 的映射（只映射悬浮栏上有的四个标签，其余 tab 保持页内状态） */
const ORDER_TAB_PATH: Record<string, string> = {
  overview: '/orders',
  inquiries: '/orders/inquiries',
  quotations: '/orders/quotes',
  orders: '/orders/sales',
};

export function OrderCenterPage() {
  const navigate = useNavigate();

  const [tab, setTab] = useState('overview');
  const { uiStyle } = useUiStyle();
  // 【docs/137 第四轮】悬浮栏四个标签是独立 URL（/orders、/orders/inquiries、
  // /orders/quotes、/orders/sales）。这里双向同步：URL → tab（直开/刷新），
  // tab → URL（页内切换时地址栏与悬浮栏选中态跟着走）。
  const { pathname } = useLocation();
  // URL → tab：外部进入 / 刷新 / 点返回
  useEffect(() => {
    const next = Object.entries(ORDER_TAB_PATH).find(([, p]) => p === pathname)?.[0];
    if (next) setTab(next);
  }, [pathname]);
  // tab → URL：页内切换时同步地址栏。
  // 必须跳过"挂载那一轮"：否则初始 tab='overview' 会先于 URL→tab 生效，
  // 把 /orders/quotes 改写成 /orders（实测过的 bug）。
  const tabSyncedRef = useRef(false);
  useEffect(() => {
    if (!tabSyncedRef.current) {
      tabSyncedRef.current = true;
      return;
    }
    const target = ORDER_TAB_PATH[tab];
    if (target && target !== pathname) navigate(target, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);
  const [searchParams] = useSearchParams();
  const requestedTab = searchParams.get('view');
  useEffect(() => {
    if (uiStyle === 'neo' && requestedTab && ['overview','orders','inquiries','quotations','samples','fulfillment','documents','receivables','purchase'].includes(requestedTab)) setTab(requestedTab);
  }, [uiStyle, requestedTab]);
  const [detailOrder, setDetailOrder] = useState<TradeOrder | null>(null);
  // 【T24①】详情按需加载态：预取命中（前 DETAIL_PREFETCH_LIMIT 单）直接展示；
  // 未命中时按需 GET /orders/:id，期间必须显示 loading，禁止把未加载渲染成「无回款」
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [detailInquiry, setDetailInquiry] = useState<TradeInquiry | null>(null);
  const [detailQuote, setDetailQuote] = useState<TradeQuotation | null>(null);
  const [detailSample, setDetailSample] = useState<TradeSample | null>(null);

  const [orderQuery, setOrderQuery] = useState('');
  const [orderStatus, setOrderStatus] = useState('全部');
  const [inqQuery, setInqQuery] = useState('');
  const [inqStatus, setInqStatus] = useState('全部');
  const [quoteQuery, setQuoteQuery] = useState('');
  const [quoteStatus, setQuoteStatus] = useState('全部');
  const [sampleQuery, setSampleQuery] = useState('');
  const [sampleStatus, setSampleStatus] = useState('全部');
  const [recvState, setRecvState] = useState('全部');
  // 作废单口径（三个页签共用）：默认隐藏，需显式筛选才出现
  const [voidScope, setVoidScope] = useState<'hide' | 'all' | 'only'>('hide');

  /**
   * 看板下钻带 `?status=`（docs/170 · A1）。
   *
   * 原来这个参数**被静默忽略**：看板「进行中询盘」卡带
   * `/orders/inquiries?status=进行中` 跳过来，列表却恒按「全部」渲染 ——
   * 于是卡片数字和列表永远对不上。这里把它接成初值；「进行中」是聚合口径
   * （新建+已分配+跟进中），不是 Odoo 状态。
   */
  useEffect(() => {
    // 询盘列表既可能是 /orders/inquiries（独立 URL），也可能是 /orders?view=inquiries
    if (!pathname.startsWith('/orders/inquiries') && requestedTab !== 'inquiries') return;
    const s = searchParams.get('status');
    if (!s) return;
    if (s === '全部' || s === '进行中' || (INQUIRY_STATUSES as string[]).includes(s)) {
      setInqStatus(s);
    }
  }, [pathname, requestedTab, searchParams]);

  // ── 【2026-11-06】作废 / 采购申请 / 站内待办 ────────────────────────────
  // 业务口径：单据**只作废不删**（Odoo action_cancel，单号保留可追溯）；
  // 订单确认后自动生成采购申请，通知先进站内待办（飞书群机器人后置）。
  const [voidTarget, setVoidTarget] = useState<{
    kind: VoidDocKind;
    id: string;
    code: string;
  } | null>(null);
  const [voidReason, setVoidReason] = useState('');
  const [voidBusy, setVoidBusy] = useState(false);
  const [purchaseRequests, setPurchaseRequests] = useState<PurchaseRequestRow[]>([]);
  const [prLoading, setPrLoading] = useState(false);
  const [prError, setPrError] = useState<string | null>(null);
  const [rfqTarget, setRfqTarget] = useState<PurchaseRequestRow | null>(null);
  const [vendors, setVendors] = useState<VendorRow[]>([]);
  const [vendorId, setVendorId] = useState('');
  const [vendorLoading, setVendorLoading] = useState(false);
  const [rfqBusy, setRfqBusy] = useState(false);
  const [todos, setTodos] = useState<BizTodoRow[]>([]);
  /** 采购待办的 open 条数（biz_todos 暂无 read_at 列，未读=未完成，避免造一个假口径） */
  const [todoUnread, setTodoUnread] = useState(0);
  const [todoOpen, setTodoOpen] = useState(false);

  // 数据诚信（A 包）：接口失败时不再静默回退示例数据。
  // loadTradeBoardFromApi 成功会原地替换模块数组，因此只要 state 变成非 error，
  // 下面的 useMemo 就会读到真实数据；error 时所有列表一律按空集合渲染。
  const me = useAuthStore((s) => s.user?.id ?? null);
  const myRole = useAuthStore((s) => s.user?.role ?? null);
  /**
   * 【数据范围】业务岗看自己负责的，职能岗（采购/单证/车间/财务）看全部。
   * 后端 users.data_scope：'all' = 职能岗；admin 恒全部。
   */
  const myDataScope = useAuthStore((s) => s.user?.data_scope ?? null);
  const canSeeAll = myRole === 'admin' || myDataScope === 'all';
  const [dataVersion, setDataVersion] = useState(0);
  /**
   * 负责人筛选。业务岗默认 `mine`（只看自己负责的 + 未分配）；
   * 职能岗/admin 默认 `all` —— 采购看不到全公司的单就接不了单、确认不了采购。
   */
  // 🔴 必须用「派生值」，不能 state='mine' + useEffect 补默认值：
  //    auth 用户是异步到达的，旧写法会先以 mine 发起一次加载，再 setState 切 all。
  //    useDataSource 的 inFlight 去重会把第二次加载直接丢掉，结果就是职能岗
  //    明明选中「全部」，列表却永远停在「只看自己」（采购只看到 1 条询盘），
  //    而且再点「全部」时 state 没变化、不会重拉。
  const [scopeOverride, setScopeOverride] = useState<'mine' | 'all' | null>(null);
  const ownerScope: 'mine' | 'all' = scopeOverride ?? (canSeeAll ? 'all' : 'mine');
  const pickScope = useCallback((next: 'mine' | 'all') => {
    setScopeOverride(next);
  }, []);

  const fetchBoard = useCallback(async () => {
    // auth 用户未就绪时不请求：否则会按「未登录口径」拉一次并污染模块数组，
    // 等 data_scope 到达后又要重拉（且会被 inFlight 去重丢弃）。
    if (!me) return { source: 'real' as const, reason: undefined, data: null as null };
    const result = await loadTradeBoardFromApi(me, ownerScope);
    // 列表是「原地替换」的模块数组，引用不变 → React 的 useMemo 不会重算。
    // 加载完成后递增版本号，让「我的 / 全部」切换、刷新都能真正反映到界面。
    if (result.source === 'real') setDataVersion((v) => v + 1);
    return {
      source: result.source,
      reason: result.reason,
      data: null as null,
    };
  }, [me, ownerScope]);

  const {
    state: dataState,
    error: dataError,
    hasData,
    demoRequested,
    refreshing,
    refresh,
  } = useDataSource(fetchBoard, { deps: [me, ownerScope] });

  /** auth 就绪 + 真实数据到位前一律渲染空集合，绝不闪出内置示例数据 */
  const boardReady = hasData && !!me;
  /** 真实数据才允许写操作（示例/故障态都不可写） */
  const real = dataState === 'real' && !!me;

  /**
   * 【T24①】打开订单详情：
   * - 先用列表字段即时展示（避免点击无反馈）；
   * - 预取命中的订单保持原行为（直接展示，不额外请求）；
   * - 未命中（第 DETAIL_PREFETCH_LIMIT 条之后）→ 按需 GET /orders/:id，
   *   期间 detailLoading=true，失败置 detailError（可重试），绝不静默显示空。
   * - 切换订单时先清空上一单的加载态，回调里用 id 守卫避免串单。
   */
  const openOrderDetail = useCallback(
    (order: TradeOrder) => {
      setDetailOrder(order);
      setDetailError(null);
      const cached = getCachedOrderDetail(order.id);
      if (cached || !real) {
        // 预取命中 / 示例模式：保持原有行为，不发请求
        setDetailLoading(false);
        if (cached) {
          const enriched = buildOrderWithDetail(order.id);
          if (enriched) setDetailOrder(enriched);
        }
        return;
      }
      setDetailLoading(true);
      void loadOrderDetailLazy(order.id).then((bundle) => {
        setDetailOrder((current) => {
          if (!current || current.id !== order.id) return current; // 已切换订单：不覆盖
          return bundle ? (buildOrderWithDetail(order.id) ?? current) : current;
        });
        setDetailLoading(false);
        if (!bundle) {
          setDetailError('订单详情加载失败（里程碑/收款/单证暂不可用）');
        } else {
          // 单证已并入 TRADE_DOCUMENTS：bump 版本号驱动单证 Tab 重算
          setDataVersion((v) => v + 1);
        }
      });
    },
    [real],
  );

  /**
   * 详情「未就绪」态：加载中或加载失败时，详情内依赖 bundle 的区块
   * （收款进度/履约节点/时间线）一律显示中性占位，不得输出
   * 「无回款/无单证」这类业务结论。
   */
  const detailPending = detailLoading || detailError !== null;

  // 模块数组是可变快照：state 变化后 bump 一次版本号，驱动各 useMemo 重算
  useEffect(() => {
    setDataVersion((v) => v + 1);
  }, [dataState]);

  /** 故障态：列表一律空集合，绝不把示例行渲染出来 */
  const boardOrders = boardReady ? TRADE_ORDERS : EMPTY_ORDERS;
  const boardInquiries = boardReady ? TRADE_INQUIRIES : EMPTY_INQUIRIES;
  const boardQuotations = boardReady ? TRADE_QUOTATIONS : EMPTY_QUOTATIONS;
  const boardSamples = boardReady ? TRADE_SAMPLES : EMPTY_SAMPLES;
  const boardDocuments = boardReady ? TRADE_DOCUMENTS : EMPTY_DOCUMENTS;

  // 写操作（里程碑勾选 / 收款登记）后统一重拉看板，避免伪造本地状态
  const [mutating, setMutating] = useState(false);

  // 【T39】回款计划 + 单证软阻断交互状态
  const [planOpen, setPlanOpen] = useState(false);
  const [planBusy, setPlanBusy] = useState(false);
  const [planAmount, setPlanAmount] = useState('');
  const [planStage, setPlanStage] = useState('定金');
  const [planReason, setPlanReason] = useState('');
  const [planAck, setPlanAck] = useState<
    Extract<Awaited<ReturnType<typeof createOrderReceivable>>, { needs_ack: true }> | null
  >(null);

  /** 提交回款计划：先按单证齐套校验，不齐则回 needs_ack（软阻断），填原因可继续 */
  const submitReceivablePlan = async () => {
    if (!detailOrder || !real) return;
    const amount = Number(planAmount);
    if (!(amount > 0)) {
      toast.error('金额必须大于 0');
      return;
    }
    const reason = planReason.trim();
    if (planAck && reason.length < 5) {
      toast.error('单证未齐套，请填写不少于 5 个字的继续原因');
      return;
    }
    setPlanBusy(true);
    try {
      const res = await createOrderReceivable({
        orderId: detailOrder.id,
        amount,
        stage: planStage,
        ...(reason ? { override_reason: reason } : {}),
      });
      if ('needs_ack' in res && res.needs_ack) {
        setPlanAck(res);
        toast.info(`单证未齐套（${res.check.score}%），请填写原因后继续`);
        return;
      }
      toast.success('已新增回款计划');
      setPlanOpen(false);
      setPlanAck(null);
      setPlanReason('');
      setPlanAmount('');
      await reloadBoard();
    } catch (err) {
      toast.error(`提交失败：${(err as Error).message}`);
    } finally {
      setPlanBusy(false);
    }
  };
  const reloadBoard = useCallback(async (): Promise<boolean> => {
    const ok = await refresh();
    setDataVersion((v) => v + 1);
    if (!ok) toast.error('刷新业务数据失败，请稍后重试');
    return ok;
  }, [refresh]);

  // ── 作废 / 撤销作废 ──────────────────────────────────────────────────
  /**
   * 作废：必须填原因（谁、何时、为什么作废都要能查）。
   * 后端只调 Odoo `action_cancel`，不物理删除；已开票 / 已发货会被拒绝并回错误。
   */
  const submitVoid = async () => {
    if (!voidTarget) return;
    const reason = voidReason.trim();
    if (reason.length < 5) {
      toast.error('请填写作废原因（不少于 5 个字），否则事后无法追溯');
      return;
    }
    setVoidBusy(true);
    try {
      const out = await voidTradeDoc(voidTarget.kind, voidTarget.id, reason);
      toast.success(`已作废 ${voidTarget.code}`);
      if (out.warnings?.length) toast.info(out.warnings.join('；'));
      setVoidTarget(null);
      setVoidReason('');
      await reloadBoard();
      if (tab === 'purchase') void loadPurchaseList();
    } catch (err) {
      toast.error(`作废失败：${(err as Error).message}`);
    } finally {
      setVoidBusy(false);
    }
  };

  const submitUnvoid = async (
    kind: VoidDocKind,
    id: string,
    code: string,
  ) => {
    try {
      const out = await unvoidTradeDoc(kind, id);
      toast.success(
        `已撤销作废 ${code}（当前状态：${out.status || '草稿'}）`,
      );
      if (out.warnings?.length) toast.info(out.warnings.join('；'));
      await reloadBoard();
    } catch (err) {
      toast.error(`撤销作废失败：${(err as Error).message}`);
    }
  };

  // ── 采购申请（订单确认自动生成） ──────────────────────────────────────
  const loadPurchaseList = useCallback(async () => {
    setPrLoading(true);
    setPrError(null);
    try {
      setPurchaseRequests(await loadPurchaseRequests());
    } catch (err) {
      // 不许用空数组冒充「没有采购申请」——必须让业务看到是查询失败
      setPrError((err as Error).message || '采购申请加载失败');
    } finally {
      setPrLoading(false);
    }
  }, []);

  // ── 采购相关待办（源自待办中心，按 source_module 筛选） ────────────────
  //
  // 2026-11-26（docs/201 §5）：这里原来读的是 business_todos（系统派发专用表），
  // 导致「订单中心有红点、待办中心一条都没有」。现在两边读同一张 biz_todos，
  // 这个抽屉只是它在订单中心的筛选视图，不再是第二个通道。
  const refreshTodos = useCallback(async () => {
    try {
      const list = await loadBizTodos({ status: 'open', source_module: 'purchase' });
      setTodos(list);
      setTodoUnread(list.length);
    } catch {
      // 待办拉取失败不阻塞订单中心主体，横幅自然不显示
    }
  }, []);

  useEffect(() => {
    if (!real) return;
    void refreshTodos();
  }, [real, refreshTodos]);

  useEffect(() => {
    if (tab === 'purchase' && real) void loadPurchaseList();
  }, [tab, real, loadPurchaseList]);

  const openRfqDialog = async (pr: PurchaseRequestRow) => {
    setRfqTarget(pr);
    setVendorId('');
    setVendors([]);
    setVendorLoading(true);
    try {
      setVendors(await loadVendors());
    } catch (err) {
      toast.error(`供应商加载失败：${(err as Error).message}`);
    } finally {
      setVendorLoading(false);
    }
  };

  const submitRfq = async () => {
    if (!rfqTarget) return;
    if (!vendorId) {
      toast.error('请选择供应商（Odoo 采购单的供应商是必填）');
      return;
    }
    setRfqBusy(true);
    try {
      const out = await createRfqForPurchaseRequest(rfqTarget.id, vendorId);
      toast.success(`已生成采购单 ${out.po.name || out.po.id}`);
      if (out.warnings?.length) toast.info(out.warnings.join('；'));
      setRfqTarget(null);
      await loadPurchaseList();
      await refreshTodos();
    } catch (err) {
      toast.error(`生成采购单失败：${(err as Error).message}`);
    } finally {
      setRfqBusy(false);
    }
  };

  /** 真实模式：点击履约节点完成/撤销（前端预览数据不可写） */
  const toggleMilestone = async (order: TradeOrder, name: string) => {
    if (mutating || !real) return;
    const milestone = order.milestones.find((m) => m.name === name);
    if (!milestone?.mid) return;
    const next: MilestoneWriteStatus =
      milestone.state === 'done' ? 'pending' : 'done';
    setMutating(true);
    try {
      await updateMilestoneStatus(order.id, milestone.mid, next);
      toast.success(
        next === 'done'
          ? `已勾选节点「${name}」`
          : `已撤销节点「${name}」为未开始`,
      );
      if (await reloadBoard()) {
        // splice 后数组元素引用已更新，重新解析详情避免展示旧数据
        setDetailOrder(
          boardOrders.find((item) => item.id === order.id) ?? null,
        );
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '节点更新失败');
    } finally {
      setMutating(false);
    }
  };

  /** 真实模式：一键登记某期应收的全额回款（后端生成 actual 记录并结转） */
  const payReceivable = async (row: ReceivableRow) => {
    if (mutating || !real) return;
    setMutating(true);
    try {
      await registerReceivablePayment(row.id);
      toast.success(
        `已登记 ${row.orderCode} ${row.installment} 收款 ${formatMoney(row.amount, row.currency)}`,
      );
      await reloadBoard();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '收款登记失败');
    } finally {
      setMutating(false);
    }
  };

  const kpis = useMemo(
    () => (boardReady ? getKpis() : null),
    [dataVersion, boardReady],
  );
  /** KPI 视图：故障态一律显示「—」，绝不显示 0（0 会被误读成真实为零） */
  const dash = '—';
  const kpiView = kpis ?? {
    openInquiries: dash,
    pendingQuoteInquiries: dash,
    samplesInTransit: dash,
    receivableOrders: dash,
    inProduction: dash,
    awaitingShipment: dash,
    abnormalOrders: dash,
  };
  const kpiMoney = kpis
    ? `$${kpis.expectedReceivableUsd.toLocaleString('en-US')}`
    : dash;

  const abnormal = useMemo(
    () => (boardReady ? getAbnormalOrders() : []),
    [dataVersion, boardReady],
  );
  const receivableRows = useMemo(
    () => (boardReady ? getReceivableRows() : []),
    [dataVersion, boardReady],
  );
  const recentEvents = useMemo(
    () => (boardReady ? getRecentEvents(6) : []),
    [dataVersion, boardReady],
  );

  /** 全部订单（只按作废单范围过滤）：状态标签的计数与「共 N 张」都以它为准 */
  const orderScoped = useMemo(
    () => boardOrders.filter((order) => hitVoidScope(voidScope, order.status, '全部')),
    [boardOrders, voidScope],
  );

  /**
   * 6 个状态标签的计数（原型 `DB.orders.filter(o => o.status === f).length`）。
   * 按「当前作废单范围」统计，不跟随搜索词——搜索时标签数保持不变，
   * 否则输入一个字所有计数都变成 0，看不出全局分布。
   */
  const orderBucketCounts = useMemo(() => countOrderBuckets(orderScoped), [orderScoped]);

  const orders = useMemo(() => {
    const keyword = orderQuery.trim().toLowerCase();
    const today = todayIso();
    return boardOrders.filter(
      (order) =>
        (orderStatus === '全部' || orderBucketOf(order, today) === orderStatus) &&
        hitVoidScope(voidScope, order.status, orderStatus) &&
        (!keyword ||
          [order.code, order.customer, order.country, order.owner]
            .join(' ')
            .toLowerCase()
            .includes(keyword)),
    );
  }, [orderQuery, orderStatus, voidScope, dataVersion, boardOrders]);

  const inquiries = useMemo(() => {
    const keyword = inqQuery.trim().toLowerCase();
    return boardInquiries.filter(
      (item) =>
        inquiryHitStatus(item.status, inqStatus) &&
        hitVoidScope(voidScope, item.status, inqStatus) &&
        (!keyword ||
          [item.code, item.customer, item.country, item.product, item.owner]
            .join(' ')
            .toLowerCase()
            .includes(keyword)),
    );
  }, [inqQuery, inqStatus, voidScope, dataVersion, boardInquiries]);

  const quotations = useMemo(() => {
    const keyword = quoteQuery.trim().toLowerCase();
    return boardQuotations.filter(
      (item) =>
        (quoteStatus === '全部' ||
          item.status === (quoteStatus as QuotationStatus)) &&
        hitVoidScope(voidScope, item.status, quoteStatus) &&
        (!keyword ||
          [item.code, item.customer, item.owner]
            .join(' ')
            .toLowerCase()
            .includes(keyword)),
    );
  }, [quoteQuery, quoteStatus, voidScope, dataVersion, boardQuotations]);

  /**
   * 询盘 / 报价两个列表的指标条。
   *
   * 这两个列表原型同样只有「状态标签 + 表」，指标条是补齐时加的；
   * 保留是因为它们算的是「当前筛选结果」，与表格自洽，且待办口径有用。
   * 销售订单的指标条已按原型撤掉（数字在「订单总览」）。
   */
  /** 询盘状态标签的计数（与销售订单同一口径：按作废单范围，不跟搜索词） */
  const inquiryCounts = useMemo(() => {
    const base = boardInquiries.filter((item) => hitVoidScope(voidScope, item.status, '全部'));
    const counts: Record<string, number> = { 全部: base.length };
    counts['进行中'] = 0;
    for (const status of INQUIRY_STATUSES) counts[status] = 0;
    for (const item of base) {
      counts[item.status] = (counts[item.status] ?? 0) + 1;
      if (INQUIRY_IN_PROGRESS.includes(item.status)) counts['进行中'] += 1;
    }
    return counts;
  }, [boardInquiries, voidScope]);

  /** 报价状态标签的计数（同上口径） */
  const quotationCounts = useMemo(() => {
    const base = boardQuotations.filter((item) => hitVoidScope(voidScope, item.status, '全部'));
    const counts: Record<string, number> = { 全部: base.length };
    for (const status of QUOTATION_STATUSES) counts[status] = 0;
    for (const item of base) counts[item.status] = (counts[item.status] ?? 0) + 1;
    return counts;
  }, [boardQuotations, voidScope]);

  const samples = useMemo(() => {
    const keyword = sampleQuery.trim().toLowerCase();
    return boardSamples.filter(
      (item) =>
        (sampleStatus === '全部' ||
          item.status === (sampleStatus as SampleStatus)) &&
        (!keyword ||
          [item.code, item.customer, item.product, item.trackingNo]
            .join(' ')
            .toLowerCase()
            .includes(keyword)),
    );
  }, [sampleQuery, sampleStatus, dataVersion, boardSamples]);

  const recvRows = useMemo(
    () =>
      recvState === '全部'
        ? receivableRows
        : receivableRows.filter((row) => row.state === recvState),
    [receivableRows, recvState],
  );

  const inFlightOrders = useMemo(
    () =>
      boardOrders.filter(
        (order) => !['草稿', '已完成', '已取消'].includes(order.status),
      ),
    [dataVersion, boardOrders],
  );

  /** 唤起数字员工：只生成方案/草稿，不直接执行业务动作 */
  const runAi = async (kind: AgentTaskKind, label: string, context: string) => {
    const ok = await invokeDigitalEmployee(kind, context);
    if (ok) {
      toast.success(`已交给数字员工生成${label}，请到 AI 工作台查看`);
      navigate('/chat');
    } else {
      toast.error('未找到可用工作台，请先在 AI 工作台创建会话');
    }
  };

  const orderAiContext = (order: TradeOrder) =>
    [
      `订单号：${order.code}`,
      `客户：${order.customer}（${order.country}）`,
      `状态：${order.status}`,
      `金额：${formatMoney(order.totalAmount, order.currency)}，已收 ${formatMoney(orderReceived(order), order.currency)}，未收 ${formatMoney(orderOutstanding(order), order.currency)}`,
      `贸易条款：${order.incoterm}；付款条款：${order.paymentTerm}`,
      `约定交期：${order.deliveryDate}`,
      `履约节点：${order.milestones.map((m) => `${m.name}${m.state === 'done' ? '✓' : m.state === 'blocked' ? '✗受阻' : m.state === 'active' ? '●进行中' : ''}`).join(' → ')}`,
      order.automations.length
        ? `关联自动化：${order.automations.join('、')}`
        : '',
    ]
      .filter(Boolean)
      .join('\n');

  const nextStepOf = (order: TradeOrder): string => {
    const blocked = order.milestones.find((m) => m.state === 'blocked');
    if (blocked) return `${blocked.name}（受阻）`;
    const active = order.milestones.find((m) => m.state === 'active');
    return active ? active.name : order.status;
  };

  const recvStateLabel = (state: string) =>
    state === 'settled'
      ? '已收齐'
      : state === 'overdue'
        ? '已逾期'
        : state === 'upcoming'
          ? '即将到期'
          : '正常';

  const recvStateTone = (state: string) =>
    state === 'settled'
      ? TONE['已收齐']
      : state === 'overdue'
        ? TONE['已逾期']
        : state === 'upcoming'
          ? TONE['即将到期']
          : TONE['正常'];

  return (
    <div data-neo-page="OrderCenterPage" data-neo-phase2={uiStyle === 'neo' ? 'orders' : undefined} className="min-h-full bg-[#f7f4ee] text-[#2d2923]">
      {/* 标题与页签已上移到悬浮栏（板块名「订单与交付」+ 工作台/询盘/报价/…），
          这里只保留本页的工具区（负责人范围、待办、专家简报），不再重复 h1。 */}
      <PageShell
        // 顶部只剩工具区：左侧给一句口径说明，避免出现"一行空白 + 右侧按钮"的悬空条
        leading={
          <span className="hidden text-xs text-muted-foreground sm:inline">
            数据范围
          </span>
        }
        badge={
          real ? (
            <Badge className="border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-50">
              已接入真实后端数据
            </Badge>
          ) : dataState === 'demo' ? (
            // 示例态的主提示已升为通栏提示条，这里退为次要标记
            <Badge
              className="border-amber-200 bg-amber-50 text-amber-700 hover:bg-amber-50"
              title="显式示例模式（?demo=1 或 localStorage demo-mode=1）"
            >
              示例数据
            </Badge>
          ) : (
            <Badge
              className="border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-50"
              title={dataError || undefined}
            >
              数据不可用
            </Badge>
          )
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {/* 负责人筛选：业务岗默认「我的」；职能岗（采购等）/admin 可切「全部」看全局 */}
            {canSeeAll ? (
              <div className="flex items-center rounded-lg border border-[#ded3c3] bg-[#fcfbf8] p-0.5">
                {(['mine', 'all'] as const).map((scope) => (
                  <button
                    key={scope}
                    type="button"
                    onClick={() => pickScope(scope)}
                    className={
                      ownerScope === scope
                        ? 'rounded-md bg-[#93622d] px-2.5 py-1 text-[11px] font-medium text-white'
                        : 'rounded-md px-2.5 py-1 text-[11px] text-[#675f54] hover:bg-[#f0e9df]'
                    }
                    title={
                      scope === 'mine'
                        ? '只看负责人是我自己的单据'
                        : '看全部负责人的单据（职能岗 / 管理员）'
                    }
                  >
                    {scope === 'mine' ? '我的' : '全部'}
                  </button>
                ))}
              </div>
            ) : null}
            {/* 站内待办常驻入口：以前只在「有未读」时才出现横幅，找不到入口 */}
            {real ? (
              <Button
                size="sm"
                variant="outline"
                className="h-9 gap-1.5 border-[#ded3c3] text-xs"
                onClick={() => setTodoOpen(true)}
              >
                待办
                <span
                  className={
                    todoUnread > 0
                      ? 'rounded-full bg-rose-500 px-1.5 text-[10px] font-semibold text-white'
                      : 'rounded-full bg-[#efe9de] px-1.5 text-[10px] font-semibold text-[#8f8373]'
                  }
                >
                  {todoUnread > 99 ? '99+' : todoUnread}
                </span>
              </Button>
            ) : null}
            <Button
              size="sm"
              className="h-9 bg-[#93622d] text-xs hover:bg-[#7b4f24]"
              onClick={() =>
                void runAi(
                  'intent-assess',
                  '订单经营简报',
                  `【外贸订单经营简报】请基于以下订单中心概览生成经营简报与待处理建议：\n\n在途询盘 ${kpiView.openInquiries} 条（待报价 ${kpiView.pendingQuoteInquiries} 条）\n在途样品 ${kpiView.samplesInTransit} 单\n应收账款订单 ${kpiView.receivableOrders} 单，预计回款约 ${kpiMoney}\n生产中 ${kpiView.inProduction} 单，待出运 ${kpiView.awaitingShipment} 单\n异常订单 ${kpiView.abnormalOrders} 单：\n${abnormal.map((item) => `- ${item.orderCode}（${item.customer}）：${item.reason}`).join('\n') || '无'}\n\n请输出：1）整体经营判断；2）需要今天处理的 3 件事；3）每件事的建议动作与责任人。当前只生成简报，不要执行任何实际操作。`,
                )
              }
            >
              <Sparkles className="mr-1.5 size-3.5" />
              请专家生成订单简报
            </Button>
          </div>
        }
      />

      {/* DemoModeNotice 保持页头兄弟位置：不并入 sticky 页头，避免提示条吸顶改变现状 */}
      {dataState === 'demo' && (
        <DemoModeNotice
          onExit={() => {
            exitDemoMode();
            void refresh();
          }}
        />
      )}
      {dataState === 'real' && demoRequested && (
        <DemoModeNotice
          message="示例模式已开启，但后端实时数据可用，已优先展示真实数据"
          onExit={() => {
            exitDemoMode();
            void refresh();
          }}
        />
      )}

      {/* PageShell 自闭合后，正文用同构 padding 壳。
          【2026-11-23】不再套 `mx-auto max-w-7xl`：全站宽度统一为 ERP 板块口径
          （全宽 + 16/24 边距），见 ui.tsx 的 PageBody 注释。 */}
      <div className="px-4 pt-6 lg:px-6">
      <main className="space-y-4">
        {dataState === 'error' && (
          <DataErrorNotice
            reason={dataError}
            busy={refreshing}
            onRetry={() => void refresh()}
          />
        )}
        {/* 站内待办：通知的「事实」（飞书只是提醒，后置）。有未读才出现，不占常驻空间 */}
        {real && todoUnread > 0 ? (
          <button
            type="button"
            onClick={() => setTodoOpen(true)}
            className="flex w-full items-center gap-2 rounded-xl border border-amber-300/60 bg-amber-50 px-3 py-2 text-left text-xs text-amber-800 hover:bg-amber-100"
          >
            <span className="grid size-4 place-items-center rounded-full bg-rose-500 text-[9px] font-bold text-white">
              {todoUnread > 9 ? '9+' : todoUnread}
            </span>
            <span className="font-semibold">你有 {todoUnread} 项采购待办</span>
            <span className="text-amber-700/80">
              {todos[0]?.title ?? '点击查看'}
            </span>
            <span className="ml-auto text-[10px] text-amber-700/70">查看 →</span>
          </button>
        ) : null}
        <Tabs value={tab} onValueChange={setTab} className="gap-4">
          {/* 【2026-11-23】不再用 NeoModuleNav 的五块大导航：
              它在 1670 宽下把「供应链」挤到第二行，占 122px 高，
              而且与顶部悬浮栏（工作台/询盘/报价/销售订单/单证/项目交付）
              重复表达同一件事。统一走一行视图条，与 ERP、单证两个板块同范式。 */}
          {/* 【2026-11-23 对齐原型】删掉页内标签栏。
              原型销售订单/询盘/报价是三个独立页，导航只有顶部那条
              （工作台 / 询盘 / 报价 / 销售订单 / 单证 / 项目交付）。
              这里再放一条同样的标签栏，等于把同一件事说两遍，
              还会把「应收与回款」「采购申请」带进销售订单页（原型没有）。

              内容仍按路由切换：/orders→总览、/orders/sales→销售订单、
              /orders/inquiries→询盘、/orders/quotes→报价。
              另四个聚合视图（样品管理 / 履约进度 / 物流与单证 / 应收与回款 / 采购申请）
              暂时只能由页内跳转进入，已在 docs/145 记为待迁项，不在导航里做死链。 */}

          {/* ---------- 订单总览 ---------- */}
          <TabsContent value="overview" className="space-y-4">
            {uiStyle === 'neo' && kpis ? <NeoOrderOverview kpis={kpis} orders={boardOrders} abnormal={abnormal} events={recentEvents} quoteCount={boardQuotations.filter((item)=>['待审批','已批准','已发送'].includes(item.status)).length} documentCount={boardDocuments.filter((item)=>item.status!=='齐全').length} receivableMoney={kpiMoney} onTab={setTab} onOrder={openOrderDetail} onNavigate={navigate} /> : <>
            {/* 【原型 ordersHomePage 对齐】8 个指标一排：在途询盘 / 待报价 / 在产订单 / 待出运 /
                待收款 / 异常订单 / 样品在途 / 待补单证。
                第 8 个原型是「业务交接待办」，我们没有交接模型，换成同为待办口径的「待补单证」。 */}
            <section className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 2xl:grid-cols-8">
              <KpiCard
                label="在途询盘"
                value={kpiView.openInquiries}
                hint={kpis ? `待报价 ${kpis.pendingQuoteInquiries} 条` : '数据不可用'}
                icon={ClipboardList}
                tone="text-sky-600"
              />
              <KpiCard
                label="待报价"
                value={kpis ? kpis.pendingQuoteInquiries : dash}
                hint="今日需跟进"
                icon={FileCheck2}
                tone="text-amber-600"
              />
              <KpiCard
                label="在产订单"
                value={kpis ? kpis.inProduction : dash}
                hint="预计本周完工"
                icon={Boxes}
                tone="text-violet-600"
              />
              <KpiCard
                label="待出运"
                value={kpis ? kpis.awaitingShipment : dash}
                hint="等订舱 / 报关"
                icon={Truck}
                tone="text-blue-600"
              />
              <KpiCard
                label="待收款"
                value={kpiMoney}
                hint={kpis ? `${kpiView.receivableOrders} 单在回款中` : '数据不可用'}
                icon={Banknote}
                tone="text-emerald-600"
              />
              <KpiCard
                label="异常订单"
                value={kpiView.abnormalOrders}
                hint="需要立即处理"
                icon={AlertTriangle}
                tone="text-rose-600"
              />
              <KpiCard
                label="样品在途"
                value={kpiView.samplesInTransit}
                hint="待寄出 / 运输中"
                icon={FlaskConical}
                tone="text-sky-600"
              />
              <KpiCard
                label="待补单证"
                value={
                  boardReady
                    ? boardDocuments.filter((item) => item.status !== '齐全').length
                    : dash
                }
                hint="影响报关或收汇"
                icon={FileWarning}
                tone="text-rose-600"
              />
            </section>

            <section className="grid gap-4 xl:grid-cols-[1.35fr_1fr]">
              {/* ── 左栏：履约看板 + 最近订单（原型 dash-col 1） ───────────── */}
              <div className="space-y-4">
                <div className="rounded-2xl border border-[#e4dacc] bg-[#fffdf8] p-4">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <h2 className="text-sm font-bold">订单履约看板</h2>
                      <p className="mt-1 text-[10px] text-[#8f8373]">
                        当前订单在不同阶段的分布
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => navigate('/orders/sales')}
                      className="rounded-lg border border-[#ded3c3] px-2.5 py-1 text-[10px] font-medium text-[#4a4238] hover:bg-[#f7f2e9]"
                    >
                      查看订单 →
                    </button>
                  </div>
                  <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-6">
                    {ORDER_BUCKETS.map((bucket) => (
                      <button
                        key={bucket}
                        type="button"
                        onClick={() => navigate('/orders/sales')}
                        className={`rounded-xl border px-3 py-2 text-left transition-colors ${
                          bucket === '异常'
                            ? 'border-rose-200 bg-rose-50/60 hover:bg-rose-50'
                            : 'border-[#e8dfcf] bg-white hover:bg-[#faf5ea]'
                        }`}
                      >
                        <span className="block text-[10px] text-[#8f8373]">{bucket}</span>
                        <span
                          className={`mt-0.5 block text-lg font-semibold tabular-nums ${
                            bucket === '异常' ? 'text-rose-600' : 'text-[#2d2923]'
                          }`}
                        >
                          {orderBucketCounts[bucket] ?? 0}
                        </span>
                        <span className="block text-[9px] text-[#a2947f]">
                          {bucket === '异常' ? '需处理' : '在途'}
                        </span>
                      </button>
                    ))}
                  </div>
                  {/* 十节点：用最近更新的一单做示例（原型这排是装饰，我们标出数据来源避免误读） */}
                  {boardOrders[0] ? (
                    <div className="mt-4">
                      <p className="mb-1.5 text-[10px] text-[#a2947f]">
                        节点示例：{boardOrders[0].code}
                      </p>
                      <div className="flex flex-wrap gap-1">
                        {boardOrders[0].milestones.map((node) => (
                          <span
                            key={node.name}
                            className={[
                              'rounded-md px-1.5 py-0.5 text-[10px]',
                              node.state === 'done'
                                ? 'bg-emerald-50 text-emerald-700'
                                : node.state === 'active'
                                  ? 'bg-amber-50 text-amber-700'
                                  : 'bg-[#f4efe6] text-[#9a8f7b]',
                            ].join(' ')}
                          >
                            {node.name}
                          </span>
                        ))}
                      </div>
                    </div>
                  ) : null}
                </div>

                <div className="rounded-2xl border border-[#e4dacc] bg-[#fffdf8] p-4">
                  <div className="flex items-baseline justify-between gap-2">
                    <div>
                      <h2 className="text-sm font-bold">最近订单</h2>
                      <p className="mt-1 text-[10px] text-[#8f8373]">按更新时间排序</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => navigate('/orders/sales')}
                      className="rounded-lg border border-[#ded3c3] px-2.5 py-1 text-[10px] font-medium text-[#4a4238] hover:bg-[#f7f2e9]"
                    >
                      全部订单 →
                    </button>
                  </div>
                  <div className="mt-2 divide-y divide-[#f0e9df]">
                    {boardOrders.slice(0, 4).map((order) => (
                      <button
                        key={order.id}
                        type="button"
                        onClick={() => openOrderDetail(order)}
                        className="flex w-full items-center justify-between gap-3 py-2.5 text-left hover:bg-[#fcfaf6]"
                      >
                        <span className="min-w-0">
                          <b className="block truncate text-xs">
                            {order.code} · {order.customer}
                          </b>
                          <span className="mt-0.5 block truncate text-[10px] text-[#958979]">
                            {order.incoterm || '—'} · 交期 {order.deliveryDate || '—'} · 负责人{' '}
                            {order.owner || '未分配'}
                          </span>
                        </span>
                        <span className="flex shrink-0 items-center gap-2">
                          <b className="text-xs">
                            {formatMoney(order.totalAmount, order.currency)}
                          </b>
                          <StatusBadge status={order.status} />
                        </span>
                      </button>
                    ))}
                    {boardOrders.length === 0 ? (
                      <EmptyState
                        variant="classic"
                        className="py-6"
                        icon={Inbox}
                        title="还没有订单"
                        description="报价批准并转为销售订单后，会在这里出现。"
                      />
                    ) : null}
                  </div>
                </div>
              </div>

              {/* ── 右栏：需要处理 + 最近动态 + 快捷入口 ─────────────────── */}
              <div className="space-y-4">
                <div
                  className={`rounded-2xl border p-4 ${
                    abnormal.length > 0
                      ? 'border-rose-200 bg-rose-50/60'
                      : 'border-[#e8dfcf] bg-[#fffdf8]'
                  }`}
                >
                  <div
                    className={`flex items-center gap-2 ${
                      abnormal.length > 0 ? 'text-rose-700' : 'text-[#3d3427]'
                    }`}
                  >
                    {abnormal.length > 0 ? (
                      <AlertTriangle className="size-4" />
                    ) : (
                      <ShieldCheck className="size-4 text-emerald-600" />
                    )}
                    <h2 className="text-sm font-bold">
                      需要处理（{abnormal.length}）
                    </h2>
                  </div>
                  <div className="mt-3 space-y-2">
                    {abnormal.map((item) => (
                      <button
                        key={item.orderCode}
                        type="button"
                        onClick={() => {
                          const order = boardOrders.find(
                            (o) => o.code === item.orderCode,
                          );
                          if (order) openOrderDetail(order);
                        }}
                        className={`flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2.5 text-left ${
                          item.severity === 'high'
                            ? 'bg-white ring-1 ring-rose-200'
                            : 'bg-white/70 ring-1 ring-amber-200'
                        }`}
                      >
                        <span className="min-w-0">
                          <b className="block truncate text-xs">
                            {item.orderCode} · {item.customer}
                          </b>
                          <span className="mt-0.5 block text-[10px] text-rose-700/80">
                            {item.reason}
                          </span>
                        </span>
                        <ArrowUpRight className="size-3.5 shrink-0 text-rose-400" />
                      </button>
                    ))}
                    {abnormal.length === 0 && (
                      <EmptyState
                        variant="classic"
                        className="py-6"
                        icon={ShieldCheck}
                        title="当前没有异常订单"
                        description="节点受阻、回款逾期、单证缺失的订单会自动汇总到这里，需要您处理时才会亮起。"
                      />
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => navigate('/finance/receivables')}
                    className={`mt-3 text-[11px] font-semibold underline-offset-2 hover:underline ${
                      abnormal.length > 0 ? 'text-rose-700' : 'text-[#8a5f2e]'
                    }`}
                  >
                    查看全部应收与回款 →
                  </button>
                </div>

                <div className="rounded-2xl border border-[#e4dacc] bg-[#fffdf8] p-4">
                  <div className="flex items-baseline justify-between gap-2">
                    <h2 className="text-sm font-bold">最近动态</h2>
                    <span className="text-[10px] text-[#a2947f]">
                      共 {recentEvents.length} 条
                    </span>
                  </div>
                  <p className="mt-1 text-[10px] text-[#8f8373]">
                    业务节点与数字员工动作
                  </p>
                  <div className="mt-3 space-y-3">
                    {recentEvents.length === 0 && (
                      <EmptyState
                        variant="classic"
                        className="py-6"
                        icon={Inbox}
                        title="暂无业务动态"
                        description="询盘、报价、样品、单证与回款的每一次流转都会记录在这里。"
                      />
                    )}
                    {recentEvents.map((event, index) => (
                      <div
                        key={`${event.orderCode}-${index}`}
                        className="flex gap-2.5"
                      >
                        <span
                          className={`mt-1.5 size-2 shrink-0 rounded-full ${KIND_DOT[event.kind]}`}
                        />
                        <div className="min-w-0">
                          <p className="truncate text-xs font-semibold">
                            {event.title}
                          </p>
                          <p className="mt-0.5 text-[10px] text-[#978a7a]">
                            {event.date} · {event.orderCode} · {event.customer}
                          </p>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="rounded-2xl border border-[#e8dfcf] bg-[#fffdf8] p-4">
                  <div className="flex items-baseline justify-between gap-2">
                    <h2 className="text-sm font-bold">快捷入口</h2>
                    <span className="text-[10px] text-[#a2947f]">
                      点一下直达对应环节
                    </span>
                  </div>
                  <div className="mt-3 grid grid-cols-2 gap-2.5">
                    {[
                      {
                        label: '询盘管理',
                        hint: '登记与分配询盘',
                        icon: ClipboardList,
                        to: '/orders/inquiries',
                      },
                      {
                        label: '报价管理',
                        hint: '报价与审批',
                        icon: FileCheck2,
                        to: '/orders/quotes',
                      },
                      {
                        label: '销售订单',
                        hint: '订单全流程',
                        icon: Boxes,
                        to: '/orders/sales',
                      },
                      {
                        label: '物流与单证',
                        hint: '报关与收汇单证',
                        icon: Container,
                        to: '/documents',
                      },
                      {
                        label: '应收台账',
                        hint: '账期与收款登记',
                        icon: Banknote,
                        to: '/finance/receivables',
                      },
                      {
                        label: '客户列表',
                        hint: '找客户与联系人',
                        icon: FileWarning,
                        to: '/crm/customers',
                      },
                    ].map((entry) => (
                      <button
                        key={entry.label}
                        type="button"
                        onClick={() => navigate(entry.to)}
                        className="flex items-start gap-2.5 rounded-xl border border-[#e8dfcf] bg-white px-3 py-2.5 text-left transition-colors hover:border-[#c9a97a] hover:bg-[#faf5ea]"
                      >
                        <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg bg-[#faf5ea] text-[#a1743a]">
                          <entry.icon className="size-3.5" />
                        </span>
                        <span className="min-w-0">
                          <b className="block truncate text-xs font-semibold text-[#3d3427]">
                            {entry.label}
                          </b>
                          <span className="mt-0.5 block truncate text-[10px] text-[#9a8f7b]">
                            {entry.hint}
                          </span>
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </section>
            </>}
          </TabsContent>

          {/* ---------- 销售订单 ---------- */}
          <TabsContent value="orders">
            {/* 【原型 orderListPage 对齐，2026-11-23】销售订单列表 = 一行状态标签 + 搜索 + 一张表。
                原型这页**没有 KPI 卡**（那四个数在「订单总览」/orders），原先的 4 张卡已撤掉；
                状态筛选也从下拉框改成原型的 6 个标签（带计数）。 */}
            <section className="overflow-hidden rounded-2xl border border-[#e4dacc] bg-white">
              <div className="flex flex-col gap-2 border-b border-[#ece4d8] p-3 lg:flex-row lg:items-center">
                <StatusChips
                  value={orderStatus}
                  onChange={setOrderStatus}
                  options={['全部', ...ORDER_BUCKETS]}
                  counts={orderBucketCounts}
                />
                <div className="relative lg:ml-auto lg:w-64">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-[#a89b8a]" />
                  <Input
                    value={orderQuery}
                    onChange={(event) => setOrderQuery(event.target.value)}
                    placeholder="搜索订单号、客户"
                    className="h-9 border-[#ded3c3] bg-[#fcfbf8] pl-8 text-xs"
                  />
                </div>
                <VoidScopeSelect value={voidScope} onChange={setVoidScope} />
                {/* 【docs/145 §2.2】原型 orderListPage 右上角「新建订单」→ 三步向导 */}
                <Button size="sm" className="h-9 shrink-0" asChild>
                  <Link to="/orders/sales/new">新建订单</Link>
                </Button>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full min-w-[1080px] text-left">
                  <thead className="bg-[#faf8f4] text-[10px] text-[#8f8373]">
                    <tr>
                      <th className="px-4 py-3 font-medium">订单</th>
                      <th className="px-3 py-3 font-medium">客户</th>
                      <th className="px-3 py-3 font-medium">金额</th>
                      <th className="px-3 py-3 font-medium">状态</th>
                      <th className="px-3 py-3 font-medium">履约进度</th>
                      <th className="px-3 py-3 font-medium">样品</th>
                      <th className="px-3 py-3 font-medium">交期</th>
                      <th className="px-3 py-3 font-medium">已收</th>
                      <th className="px-3 py-3 font-medium">负责人</th>
                      <th className="px-4 py-3 text-right font-medium">操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#f0e9df]">
                    {orders.map((order) => {
                      const done = order.milestones.filter((m) => m.state === 'done').length;
                      const totalNodes = order.milestones.length;
                      const pct = totalNodes ? Math.round((done / totalNodes) * 100) : 0;
                      const linkedSamples = boardSamples.filter(
                        (item) => item.convertedOrderCode === order.code,
                      );
                      const pendingSamples = linkedSamples.filter(
                        (item) => !['已反馈', '已转订单'].includes(item.status),
                      ).length;
                      return (
                        <tr
                          key={order.id}
                          onClick={() => openOrderDetail(order)}
                          className="cursor-pointer text-xs hover:bg-[#fcfaf6]"
                        >
                          <td className="px-4 py-3">
                            {/* 【docs/142 P1】单号进详情整页；行其余位置仍开抽屉（与客户列表同口径） */}
                            <Link
                              to={`/orders/sales/${encodeURIComponent(order.id)}`}
                              className="font-semibold hover:underline"
                              onClick={(e) => e.stopPropagation()}
                            >
                              {order.code}
                            </Link>
                            <span className="mt-0.5 block text-[10px] text-[#958979]">
                              {order.incoterm || '—'}
                            </span>
                          </td>
                          <td className="px-3 py-3">
                            <strong className="block font-semibold">{order.customer}</strong>
                            <span className="text-[10px] text-[#958979]">{order.country}</span>
                          </td>
                          <td className="px-3 py-3">
                            <b>{formatMoney(order.totalAmount, order.currency)}</b>
                          </td>
                          <td className="px-3 py-3">
                            <StatusBadge status={order.status} />
                          </td>
                          <td className="px-3 py-3">
                            <div className="h-1.5 w-[88px] overflow-hidden rounded-full bg-[#e7dfd1]">
                              <span
                                className={[
                                  'block h-full rounded-full',
                                  order.status === '已取消'
                                    ? 'bg-rose-400'
                                    : pct >= 70
                                      ? 'bg-emerald-500'
                                      : 'bg-[#c19a63]',
                                ].join(' ')}
                                style={{ width: `${Math.max(pct, 2)}%` }}
                              />
                            </div>
                            <span className="mt-1 block text-[10px] text-[#958979]">
                              {done} / {totalNodes || '—'} 节点
                            </span>
                          </td>
                          <td className="px-3 py-3">
                            {linkedSamples.length > 0 ? (
                              <>
                                <b className="block">{linkedSamples.length}</b>
                                <span className="text-[10px] text-[#958979]">
                                  {pendingSamples > 0 ? `${pendingSamples} 待反馈` : '全部已反馈'}
                                </span>
                              </>
                            ) : (
                              <span className="text-[10px] text-[#a89b8a]">—</span>
                            )}
                          </td>
                          <td className="px-3 py-3 text-[#675f54]">{order.deliveryDate}</td>
                          <td className="px-3 py-3">
                            {real && !hasOrderDetail(order.id) ? (
                              <span className="text-[10px] text-[#a89b8a]">—</span>
                            ) : (
                              <b>{formatMoney(orderReceived(order), order.currency)}</b>
                            )}
                          </td>
                          <td className="px-3 py-3 text-[#675f54]">
                            {order.owner || <span className="text-[#a89b8a]">未分配</span>}
                          </td>
                          <td className="px-4 py-3 text-right" onClick={(e) => e.stopPropagation()}>
                            <div className="flex items-center justify-end gap-2">
                              {order.status === '已取消' ? (
                                <button
                                  type="button"
                                  className="text-[10px] font-medium text-emerald-600 hover:underline"
                                  onClick={() => void submitUnvoid('orders', order.id, order.code)}
                                >
                                  撤销作废
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  className="text-[10px] font-medium text-rose-600 hover:underline"
                                  onClick={() => {
                                    setVoidReason('');
                                    setVoidTarget({
                                      kind: 'orders',
                                      id: order.id,
                                      code: order.code,
                                    });
                                  }}
                                >
                                  作废
                                </button>
                              )}
                              <Link
                                to={`/orders/sales/${encodeURIComponent(order.id)}`}
                                className="rounded-md border border-[#ded3c3] px-2 py-1 text-[10px] font-medium text-[#4a4238] hover:bg-[#f7f2e9]"
                              >
                                打开
                              </Link>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              {orders.length === 0 ? (
                <EmptyHint
                  text={
                    orderScoped.length > 0
                      ? '没有符合条件的订单；试试切换状态标签或清除搜索'
                      : ownerScope === 'mine'
                        ? '你名下暂无订单（当前只看「我负责的 + 未分配」）'
                        : '还没有订单'
                  }
                />
              ) : null}
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#ece4d8] px-4 py-2 text-[10px] text-[#8f8373]">
                <span>
                  共 {orderScoped.length} 张订单 · 当前显示 {orders.length} 条
                </span>
                <span>状态按履约阶段归并：待生产 / 生产中 / 待出运 / 待尾款 / 已完成 / 异常</span>
              </div>
            </section>
          </TabsContent>

          {/* ---------- 询盘管理 ---------- */}
          <TabsContent value="inquiries">
            <TableCard
              title="询盘管理"
              desc="来源、数量、状态与负责人；目标价/贸易条款未录入时显示 —"
              filters={
                <>
                  <div className="relative sm:w-64">
                    <Input
                      value={inqQuery}
                      onChange={(event) => setInqQuery(event.target.value)}
                      placeholder="搜索询盘号、客户、产品"
                      className="h-9 border-[#ded3c3] bg-[#fcfbf8] pl-8 text-xs"
                    />
                  </div>
                  <StatusChips
                    value={inqStatus}
                    onChange={setInqStatus}
                    options={['全部', '进行中', ...INQUIRY_STATUSES]}
                    counts={inquiryCounts}
                  />
                  <VoidScopeSelect value={voidScope} onChange={setVoidScope} />
                  {/* 【docs/145 §2.2】新建询盘（原型 newInquiryPage） */}
                  <Button size="sm" className="h-9 shrink-0" asChild>
                    <Link to="/orders/inquiries/new">新建询盘</Link>
                  </Button>
                </>
              }
            >
              <table className="w-full min-w-[920px] text-left">
                <thead className="bg-[#faf8f4] text-[10px] text-[#8f8373]">
                  <tr>
                    <th className="px-4 py-3 font-medium">询盘号</th>
                    <th className="px-3 py-3 font-medium">客户 / 国家</th>
                    <th className="px-3 py-3 font-medium">产品 / 数量</th>
                    <th className="px-3 py-3 font-medium">目标价</th>
                    <th className="px-3 py-3 font-medium">条款 / 交期</th>
                    <th className="px-3 py-3 font-medium">来源</th>
                    <th className="px-3 py-3 font-medium">负责人</th>
                    <th className="px-3 py-3 font-medium">优先级</th>
                    <th className="px-4 py-3 text-right font-medium">状态</th>
                    {/* 原型 inquiryListPage 第 9 列「下一步」，我们无 collab/quote 关联字段 → 占位 */}
                    <th className="px-4 py-3 font-medium">下一步</th>
                    <th className="px-4 py-3 text-right font-medium">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#f0e9df]">
                  {inquiries.map((item) => (
                    <tr
                      key={item.id}
                      onClick={() => setDetailInquiry(item)}
                      className="cursor-pointer text-xs hover:bg-[#fcfaf6]"
                    >
                      <td className="px-4 py-3 font-semibold">
                        {item.code}
                        {item.odooNo && item.odooNo !== item.code ? (
                          <span className="ml-1 text-[9px] font-normal text-[#a89b8a]">
                            Odoo {item.odooNo}
                          </span>
                        ) : null}
                      </td>
                      <td className="px-3 py-3">
                        <strong className="block font-semibold">
                          {item.customer}
                        </strong>
                        <span className="text-[10px] text-[#958979]">
                          {item.country}
                        </span>
                      </td>
                      <td className="max-w-40 px-3 py-3">
                        <span className="block truncate">{item.product}</span>
                        <span className="text-[10px] text-[#958979]">
                          {item.qty}
                        </span>
                      </td>
                      <td className="px-3 py-3 text-[#675f54]">
                        {item.targetPrice}
                      </td>
                      <td className="px-3 py-3 text-[#675f54]">
                        <span className="block">{item.incoterm}</span>
                        <span className="text-[10px] text-[#958979]">
                          {item.deliveryTerm}
                        </span>
                      </td>
                      <td className="px-3 py-3 text-[#675f54]">
                        {item.source}
                      </td>
                      <td className="px-3 py-3 text-[#675f54]">{item.owner}</td>
                      <td className="px-3 py-3">
                        <StatusBadge status={item.priority} />
                      </td>
                      <td className="px-4 py-3 text-right">
                        <StatusBadge status={item.status} />
                      </td>
                      <td className="px-4 py-3 text-[#8f8373]">—</td>
                      <td
                        className="whitespace-nowrap px-4 py-3 text-right"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          className="mr-2 text-[10px] font-medium text-primary hover:underline"
                          onClick={() => navigate(`/orders/inquiries/${item.id}`)}
                        >
                          详情
                        </button>
                        {item.voided ? (
                          <button
                            type="button"
                            className="text-[10px] font-medium text-emerald-600 hover:underline"
                            onClick={() =>
                              void submitUnvoid('inquiries', item.id, item.code)
                            }
                          >
                            撤销作废
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="text-[10px] font-medium text-rose-600 hover:underline"
                            onClick={() => {
                              setVoidReason('');
                              setVoidTarget({
                                kind: 'inquiries',
                                id: item.id,
                                code: item.code,
                              });
                            }}
                          >
                            作废
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {inquiries.length === 0 ? (
                <EmptyHint
                  text={
                    boardInquiries.length > 0
                      ? '没有符合条件的在跟询盘；作废询盘已按筛选隐藏，可切换「作废单筛选」查看'
                      : ownerScope === 'mine'
                        ? '你名下暂无询盘（当前只看「我负责的 + 未分配」）'
                        : '没有符合条件的询盘'
                  }
                />
              ) : null}
            </TableCard>
          </TabsContent>

          {/* ---------- 报价管理 ---------- */}
          <TabsContent value="quotations">
            <TableCard
              title="报价管理"
              desc={`版本与有效期；成本/毛利列表不返回时显示 —，低于 ${QUOTE_MARGIN_FLOOR}% 红线标红`}
              filters={
                <>
                  <div className="relative sm:w-64">
                    <Input
                      value={quoteQuery}
                      onChange={(event) => setQuoteQuery(event.target.value)}
                      placeholder="搜索报价号、客户或负责人"
                      className="h-9 border-[#ded3c3] bg-[#fcfbf8] pl-8 text-xs"
                    />
                  </div>
                  <StatusChips
                    value={quoteStatus}
                    onChange={setQuoteStatus}
                    options={['全部', ...QUOTATION_STATUSES]}
                    counts={quotationCounts}
                  />
                  <VoidScopeSelect value={voidScope} onChange={setVoidScope} />
                  {/* 【docs/145 §2.2】新建报价 = 从「跟进中」询盘转出（后端无独立 POST 报价） */}
                  <Button size="sm" className="h-9 shrink-0" asChild>
                    <Link to="/orders/quotes/new">新建报价</Link>
                  </Button>
                </>
              }
            >
              <table className="w-full min-w-[900px] text-left">
                <thead className="bg-[#faf8f4] text-[10px] text-[#8f8373]">
                  <tr>
                    <th className="px-4 py-3 font-medium">报价号 / 版本</th>
                    <th className="px-3 py-3 font-medium">客户</th>
                    <th className="px-3 py-3 font-medium">报价额</th>
                    <th className="px-3 py-3 font-medium">成本</th>
                    <th className="px-3 py-3 font-medium">毛利率</th>
                    <th className="px-3 py-3 font-medium">付款 / 贸易条款</th>
                    <th className="px-3 py-3 font-medium">有效期至</th>
                    <th className="px-3 py-3 font-medium">负责人</th>
                    {/* 原型 quoteListPage 有「更新时间」，我们 updatedAt 是真值 */}
                    <th className="px-3 py-3 font-medium">更新时间</th>
                    <th className="px-4 py-3 text-right font-medium">状态</th>
                    <th className="px-4 py-3 text-right font-medium">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#f0e9df]">
                  {quotations.map((item) => (
                    <tr
                      key={item.id}
                      onClick={() => setDetailQuote(item)}
                      className="cursor-pointer text-xs hover:bg-[#fcfaf6]"
                    >
                      <td className="px-4 py-3">
                        <b className="block font-semibold">{item.code}</b>
                        <span className="text-[10px] text-[#958979]">
                          v{item.version}
                        </span>
                      </td>
                      <td className="px-3 py-3">
                        <strong className="block font-semibold">
                          {item.customer}
                        </strong>
                        <span className="text-[10px] text-[#958979]">
                          {item.country}
                        </span>
                      </td>
                      <td className="px-3 py-3 font-semibold">
                        {formatMoney(item.amount, item.currency)}
                      </td>
                      <td className="px-3 py-3 text-[#675f54]">
                        {item.costAmount == null
                          ? '—'
                          : formatMoney(item.costAmount, item.currency)}
                      </td>
                      <td className="px-3 py-3">
                        <span
                          className={`font-semibold ${item.marginPct != null && item.marginPct < QUOTE_MARGIN_FLOOR ? 'text-rose-600 dark:text-rose-400' : ''}`}
                          title={
                            item.marginPct == null
                              ? '列表接口不返回成本，毛利需在审批环节由服务端校验'
                              : undefined
                          }
                        >
                          {item.marginPct == null
                            ? '—'
                            : `${item.marginPct.toFixed(1)}%`}
                          {item.marginPct != null &&
                          item.marginPct < QUOTE_MARGIN_FLOOR
                            ? ' ⚠'
                            : ''}
                        </span>
                      </td>
                      <td className="max-w-52 px-3 py-3 text-[#675f54]">
                        <span className="block truncate">
                          {item.paymentTerm}
                        </span>
                        <span className="text-[10px] text-[#958979]">
                          {item.incoterm}
                        </span>
                      </td>
                      <td className="px-3 py-3 text-[#675f54]">
                        {item.validUntil}
                      </td>
                      <td className="px-3 py-3 text-[#675f54]">{item.owner}</td>
                      <td className="whitespace-nowrap px-3 py-3 text-[#675f54]">
                        {item.updatedAt || '—'}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <StatusBadge status={item.status} />
                      </td>
                      <td
                        className="whitespace-nowrap px-4 py-3 text-right"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          className="mr-2 text-[10px] font-medium text-primary hover:underline"
                          onClick={() => navigate(`/orders/quotes/${item.id}`)}
                        >
                          详情
                        </button>
                        {item.voided ? (
                          <button
                            type="button"
                            className="text-[10px] font-medium text-emerald-600 hover:underline"
                            onClick={() =>
                              void submitUnvoid('quotations', item.id, item.code)
                            }
                          >
                            撤销作废
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="text-[10px] font-medium text-rose-600 hover:underline"
                            onClick={() => {
                              setVoidReason('');
                              setVoidTarget({
                                kind: 'quotations',
                                id: item.id,
                                code: item.code,
                              });
                            }}
                          >
                            作废
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {quotations.length === 0 ? (
                <EmptyHint
                  text={
                    boardQuotations.length > 0
                      ? '没有符合条件的在跟报价；作废报价已按筛选隐藏，可切换「作废单筛选」查看'
                      : ownerScope === 'mine'
                        ? '你名下暂无报价（当前只看「我负责的 + 未分配」）'
                        : '没有符合条件的报价'
                  }
                />
              ) : null}
              {/* 原型 quoteListPage 的 table-foot：范围/条数 + 毛利率口径 */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#f0e9df] px-4 py-2.5 text-[10px] text-[#8f8373]">
                <span>当前显示 {quotations.length} 条报价（共 {boardQuotations.length} 条）· 按更新时间排序</span>
                <span>毛利率仅在成本已录入时计算，未录入显示「—」，不以 0 代替</span>
              </div>
            </TableCard>
          </TabsContent>

          {/* ---------- 样品管理 ---------- */}
          <TabsContent value="samples">
            <TableCard
              title="样品管理"
              desc="申请、寄送、签收、反馈与转订单"
              filters={
                <>
                  <div className="relative sm:w-64">
                    <Input
                      value={sampleQuery}
                      onChange={(event) => setSampleQuery(event.target.value)}
                      placeholder="搜索样品号、客户、快递单号"
                      className="h-9 border-[#ded3c3] bg-[#fcfbf8] pl-8 text-xs"
                    />
                  </div>
                  <FilterSelect
                    value={sampleStatus}
                    onChange={setSampleStatus}
                    options={['全部', ...SAMPLE_STATUSES]}
                    label="筛选样品状态"
                  />
                </>
              }
            >
              <table className="w-full min-w-[900px] text-left">
                <thead className="bg-[#faf8f4] text-[10px] text-[#8f8373]">
                  <tr>
                    <th className="px-4 py-3 font-medium">样品号</th>
                    <th className="px-3 py-3 font-medium">客户 / 国家</th>
                    <th className="px-3 py-3 font-medium">样品 / 数量</th>
                    <th className="px-3 py-3 font-medium">快递 / 单号</th>
                    <th className="px-3 py-3 font-medium">寄出 / 签收</th>
                    <th className="px-3 py-3 font-medium">反馈 / 转订单</th>
                    <th className="px-3 py-3 font-medium">负责人</th>
                    <th className="px-4 py-3 text-right font-medium">状态</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#f0e9df]">
                  {samples.map((item) => (
                    <tr
                      key={item.id}
                      onClick={() => setDetailSample(item)}
                      className="cursor-pointer text-xs hover:bg-[#fcfaf6]"
                    >
                      <td className="px-4 py-3 font-semibold">{item.code}</td>
                      <td className="px-3 py-3">
                        <strong className="block font-semibold">
                          {item.customer}
                        </strong>
                        <span className="text-[10px] text-[#958979]">
                          {item.country}
                        </span>
                      </td>
                      <td className="max-w-40 px-3 py-3">
                        <span className="block truncate">{item.product}</span>
                        <span className="text-[10px] text-[#958979]">
                          {item.qty}
                        </span>
                      </td>
                      <td className="px-3 py-3 text-[#675f54]">
                        <span className="block">{item.courier}</span>
                        <span className="text-[10px] text-[#958979]">
                          {item.trackingNo}
                        </span>
                      </td>
                      <td className="px-3 py-3 text-[#675f54]">
                        <span className="block">{item.sentAt ?? '—'}</span>
                        <span className="text-[10px] text-[#958979]">
                          {item.receivedAt ?? ''}
                        </span>
                      </td>
                      <td className="max-w-44 px-3 py-3 text-[#675f54]">
                        <span className="block truncate">
                          {item.convertedOrderCode
                            ? `已转 ${item.convertedOrderCode}`
                            : (item.feedbackAt ?? '—')}
                        </span>
                        <span className="block truncate text-[10px] text-[#958979]">
                          {item.feedbackNote ?? ''}
                        </span>
                      </td>
                      <td className="px-3 py-3 text-[#675f54]">{item.owner}</td>
                      <td className="px-4 py-3 text-right">
                        <StatusBadge status={item.status} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {samples.length === 0 ? (
                <EmptyHint text="没有符合条件的样品记录" />
              ) : null}
            </TableCard>
          </TabsContent>

          {/* ---------- 履约进度 ---------- */}
          <TabsContent value="fulfillment" className="space-y-3">
            <p className="text-[11px] text-[#8f8373]">
              十节点履约链路：合同确认 → 定金 → 备料 → 生产 → 质检 → 尾款 → 订舱
              → 报关 → 出运 → 签收
              {real
                ? '（真实数据 · 点击节点可标记完成/撤销）'
                : '（前端预览数据）'}
            </p>
            <div className="grid gap-3 lg:grid-cols-2">
              {inFlightOrders.map((order) => (
                <article
                  key={order.id}
                  className="rounded-2xl border border-[#e4dacc] bg-white p-4"
                >
                  <button
                    type="button"
                    onClick={() => openOrderDetail(order)}
                    className="flex w-full items-center justify-between gap-3 text-left"
                  >
                    <span className="min-w-0">
                      <b className="block truncate text-sm">
                        {order.code} · {order.customer}
                      </b>
                      <span className="mt-0.5 block text-[10px] text-[#978a7a]">
                        {formatMoney(order.totalAmount, order.currency)} ·{' '}
                        {order.incoterm} · 交期 {order.deliveryDate}
                      </span>
                    </span>
                    <StatusBadge status={order.status} />
                  </button>
                  <div className="mt-3 flex flex-wrap gap-1.5">
                    {order.milestones.map((milestone) => {
                      const writable = real && !!milestone.mid;
                      return (
                        <button
                          key={milestone.name}
                          type="button"
                          disabled={!writable || mutating}
                          title={
                            writable
                              ? milestone.state === 'done'
                                ? `${MILESTONE_LABEL[milestone.state]} · 点击撤销`
                                : `${MILESTONE_LABEL[milestone.state]} · 点击标记完成`
                              : MILESTONE_LABEL[milestone.state]
                          }
                          onClick={() =>
                            void toggleMilestone(order, milestone.name)
                          }
                          className={`inline-flex items-center gap-1 rounded-full px-2 py-1 text-[10px] font-medium ${MILESTONE_TONE[milestone.state]} ${writable ? 'cursor-pointer hover:opacity-80' : 'cursor-default'}`}
                        >
                          {milestone.state === 'blocked' ? '✗' : null}
                          {milestone.state === 'done' ? '✓' : null}
                          {milestone.name}
                        </button>
                      );
                    })}
                  </div>
                  <div className="mt-3 flex items-center justify-between text-[10px] text-[#978a7a]">
                    <span>
                      下一步：
                      <b className="text-[#675f54]">{nextStepOf(order)}</b>
                    </span>
                    {order.automations.length ? (
                      <span className="flex items-center gap-1">
                        <Sparkles className="size-3 text-amber-500" />
                        {order.automations.join('、')}
                      </span>
                    ) : null}
                  </div>
                </article>
              ))}
            </div>
            {inFlightOrders.length === 0 ? (
              <EmptyHint text="当前没有在途订单" />
            ) : null}
          </TabsContent>

          {/* ---------- 物流与单证 ---------- */}
          <TabsContent value="documents" className="space-y-4">
            <section className="grid gap-3 md:grid-cols-2">
              {boardOrders.filter((order) => order.shipment).map((order) => (
                <article
                  key={order.id}
                  className="rounded-2xl border border-[#e4dacc] bg-white p-4"
                >
                  <button
                    type="button"
                    onClick={() => openOrderDetail(order)}
                    className="flex w-full items-center justify-between gap-3 text-left"
                  >
                    <span className="min-w-0">
                      <b className="block truncate text-sm">
                        <Truck className="mr-1.5 inline size-3.5 text-cyan-600" />
                        {order.code} · {order.customer}
                      </b>
                      <span className="mt-0.5 block text-[10px] text-[#978a7a]">
                        {order.shipment?.vessel} · {order.shipment?.pol} →{' '}
                        {order.shipment?.pod}
                      </span>
                    </span>
                    <StatusBadge status={order.status} />
                  </button>
                  <div className="mt-3 grid grid-cols-3 gap-2 text-center text-[10px] text-[#978a7a]">
                    <div>
                      <b className="block text-xs text-[#2d2923]">
                        {order.shipment?.etd}
                      </b>
                      开航 ETD
                    </div>
                    <div>
                      <b className="block text-xs text-[#2d2923]">
                        {order.shipment?.eta}
                      </b>
                      到港 ETA
                    </div>
                    <div>
                      <b className="block truncate text-xs text-[#2d2923]">
                        {order.shipment?.tracking ?? '待录入'}
                      </b>
                      提单号 / 跟踪
                    </div>
                  </div>
                </article>
              ))}
            </section>

            {/* 【T39】单证面板：与「单证中心」同一套组件、同一份数据源 */}
            <div className="rounded-2xl border border-[#e4dacc] bg-white p-4">
              <div className="flex flex-wrap items-baseline gap-2">
                <b className="text-sm text-[#2d2923]">出口单证与齐套检查</b>
                <span className="text-[11px] text-[#978a7a]">
                  {detailOrder
                    ? `订单 ${detailOrder.code}：登记 / 审核 / 签发 / 重新签发 / 生成发票与装箱单`
                    : '选择一张订单查看该票单证'}
                </span>
                <Link
                  to="/documents"
                  className="ml-auto text-[11px] text-[#966733] underline decoration-dotted"
                >
                  打开单证中心
                </Link>
              </div>
              <div className="mt-3">
                <DocumentOrderPanel
                  orderId={detailOrder?.id ?? ''}
                  orderNo={detailOrder?.code}
                  readOnly={!real}
                  onChanged={() => {
                    void reloadBoard();
                  }}
                />
              </div>
            </div>
          </TabsContent>

          {/* ---------- 应收与回款 ---------- */}
          <TabsContent value="receivables">
            {/* 【T39 P0-7④】请款前置单证校验 = 软阻断：缺件时提示 + 填原因可继续 */}
            <div className="mb-3 flex flex-wrap items-center gap-2 rounded-xl border border-[#e4dacc] bg-white px-3 py-2">
              <b className="text-xs text-[#2d2923]">新增回款计划</b>
              <span className="text-[10px] text-[#978a7a]">
                提交前会自动做单证齐套校验（不齐会提示，可填原因强制继续）
              </span>
              <button
                type="button"
                disabled={!detailOrder || !real}
                onClick={() => {
                  setPlanAck(null);
                  setPlanReason('');
                  setPlanAmount('');
                  setPlanStage('定金');
                  setPlanOpen(true);
                }}
                className="ml-auto rounded-lg bg-[#966733] px-3 py-1 text-[11px] text-white disabled:opacity-40"
              >
                新增回款计划
              </button>
            </div>
            <section className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
              <KpiCard
                label="预计回款（折 USD）"
                value={kpiMoney}
                hint="未取消订单未收余额"
                icon={Banknote}
                tone="text-emerald-600"
              />
              <KpiCard
                label="逾期笔数"
                value={
                  receivableRows.filter((row) => row.state === 'overdue').length
                }
                hint="超过约定收款日"
                icon={AlertTriangle}
                tone="text-rose-600"
              />
              <KpiCard
                label="7 天内到期"
                value={
                  receivableRows.filter((row) => row.state === 'upcoming')
                    .length
                }
                hint="建议提前确认"
                icon={FileCheck2}
                tone="text-amber-600"
              />
              <KpiCard
                label="未登记凭证"
                value={
                  receivableRows.filter(
                    (row) => row.received > 0 && !row.voucher,
                  ).length
                }
                hint="已收款待登记水单"
                icon={FileWarning}
                tone="text-[#966733]"
              />
            </section>

            <div className="h-4" />

            <TableCard
              title="应收计划与回款记录"
              desc={
                real
                  ? '定金 / 尾款 / 全款 与付款凭证登记（真实数据 · 可一键登记全额收款）'
                  : '定金 / 尾款 / 全款 与付款凭证登记（前端预览数据）'
              }
              filters={
                <FilterSelect
                  value={recvState}
                  onChange={setRecvState}
                  options={['全部', 'overdue', 'upcoming', 'normal', 'settled']}
                  label="筛选回款状态"
                />
              }
            >
              <table className="w-full min-w-[820px] text-left">
                <thead className="bg-[#faf8f4] text-[10px] text-[#8f8373]">
                  <tr>
                    <th className="px-4 py-3 font-medium">订单 / 客户</th>
                    <th className="px-3 py-3 font-medium">期次</th>
                    <th className="px-3 py-3 font-medium">应收</th>
                    <th className="px-3 py-3 font-medium">已收</th>
                    <th className="px-3 py-3 font-medium">到期日</th>
                    <th className="px-3 py-3 font-medium">凭证</th>
                    <th className="px-3 py-3 font-medium">状态</th>
                    <th className="px-4 py-3 text-right font-medium">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#f0e9df]">
                  {recvRows.map((row) => (
                    <tr
                      key={row.id}
                      onClick={() => {
                        const order = boardOrders.find(
                          (item) => item.code === row.orderCode,
                        );
                        if (order) openOrderDetail(order);
                      }}
                      className="cursor-pointer text-xs hover:bg-[#fcfaf6]"
                    >
                      <td className="px-4 py-3">
                        <b className="block font-semibold">{row.orderCode}</b>
                        <span className="text-[10px] text-[#958979]">
                          {row.customer}
                        </span>
                      </td>
                      <td className="px-3 py-3 text-[#675f54]">
                        {row.installment}
                        {/* 【T39】单证未齐时强制提交的留痕标记（定稿口径） */}
                        {row.docOverrideReason ? (
                          <span
                            className="ml-1 rounded bg-amber-100 px-1 py-0.5 text-[9px] text-amber-700"
                            title={`原因：${row.docOverrideReason}`}
                          >
                            单证未齐强制提交
                          </span>
                        ) : null}
                      </td>
                      <td className="px-3 py-3 font-semibold">
                        {formatMoney(row.amount, row.currency)}
                      </td>
                      <td className="px-3 py-3 text-[#675f54]">
                        {formatMoney(row.received, row.currency)}
                      </td>
                      <td className="px-3 py-3 text-[#675f54]">
                        {row.dueDate}
                      </td>
                      <td className="px-3 py-3 text-[#675f54]">
                        {row.received > 0
                          ? row.voucher
                            ? '已登记'
                            : '待登记'
                          : '—'}
                      </td>
                      <td className="px-3 py-3 text-right">
                        <span
                          className={`inline-flex shrink-0 items-center whitespace-nowrap rounded-full px-2 py-1 text-[10px] font-semibold ${recvStateTone(row.state)}`}
                        >
                          {recvStateLabel(row.state)}
                          {row.state === 'overdue'
                            ? ` ${row.overdueDays} 天`
                            : ''}
                        </span>
                      </td>
                      <td
                        className="px-4 py-3 text-right"
                        onClick={(event) => event.stopPropagation()}
                      >
                        {real && row.state !== 'settled' ? (
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-7 border-[#ded3c3] text-[11px]"
                            disabled={mutating}
                            title={`登记 ${row.installment} 全额收款（${formatMoney(row.amount, row.currency)}）`}
                            onClick={() => void payReceivable(row)}
                          >
                            登记收款
                          </Button>
                        ) : (
                          <span className="text-[10px] text-[#b3a692]">—</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {recvRows.length === 0 ? (
                <EmptyHint text="没有符合条件的应收记录" />
              ) : null}
            </TableCard>

            {planOpen ? (
              <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
                <div className="w-full max-w-lg rounded-2xl bg-white p-4 shadow-xl">
                  <h3 className="text-sm font-bold text-[#2d2923]">新增回款计划</h3>
                  <p className="mt-0.5 text-[11px] text-[#978a7a]">
                    订单 {detailOrder?.code ?? '—'} · 提交前自动校验单证齐套
                  </p>
                  {planAck ? (
                    <div className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-[11px] leading-5 text-amber-800">
                      <b>单证未齐套（{planAck.check.score}%）</b>
                      {planAck.check.missing_names ? `：缺 ${planAck.check.missing_names}` : ''}
                      {planAck.check.mismatch.length > 0 ? '；发票金额与订单不一致' : ''}
                      <div className="mt-1 text-amber-700">
                        确认继续请填写原因（不少于 5 个字，会记入订单时间线与单证留痕）：
                      </div>
                      <textarea
                        value={planReason}
                        onChange={(e) => setPlanReason(e.target.value)}
                        rows={2}
                        placeholder="例如：客户同意先收定金，提单稍后补"
                        className="mt-1 w-full rounded-md border border-amber-300 bg-white px-2 py-1 text-[11px]"
                      />
                    </div>
                  ) : null}
                  <div className="mt-2 grid grid-cols-2 gap-2">
                    <label className="text-[11px] text-[#675f54]">
                      金额
                      <input
                        value={planAmount}
                        onChange={(e) => setPlanAmount(e.target.value)}
                        inputMode="decimal"
                        className="mt-1 w-full rounded-md border border-[#e4dacc] px-2 py-1 text-xs"
                      />
                    </label>
                    <label className="text-[11px] text-[#675f54]">
                      期次
                      <select
                        value={planStage}
                        onChange={(e) => setPlanStage(e.target.value)}
                        className="mt-1 w-full rounded-md border border-[#e4dacc] px-2 py-1 text-xs"
                      >
                        {['定金', '尾款', '全款'].map((stage) => (
                          <option key={stage} value={stage}>{stage}</option>
                        ))}
                      </select>
                    </label>
                  </div>
                  <div className="mt-3 flex items-center gap-2">
                    <button
                      type="button"
                      disabled={planBusy}
                      onClick={() => void submitReceivablePlan()}
                      className="rounded-lg bg-[#966733] px-3 py-1.5 text-[11px] text-white disabled:opacity-40"
                    >
                      {planBusy ? '提交中…' : planAck ? '填写原因并继续' : '提交'}
                    </button>
                    <button
                      type="button"
                      onClick={() => { setPlanOpen(false); setPlanAck(null); }}
                      className="rounded-lg border border-[#e4dacc] px-3 py-1.5 text-[11px] text-[#675f54]"
                    >
                      取消
                    </button>
                  </div>
                </div>
              </div>
            ) : null}
          </TabsContent>

          {/* ---------- 采购申请（订单确认 → 自动生成 → 选供应商 → 推 Odoo RFQ）---------- */}
          <TabsContent value="purchase" className="space-y-4">
            {prError ? (
              <DataErrorNotice
                reason={prError}
                busy={prLoading}
                onRetry={() => void loadPurchaseList()}
              />
            ) : null}
            <TableCard
              title="采购申请"
              desc="销售订单确认后自动生成；采购选供应商才生成 Odoo 采购单（RFQ），供应商是必填"
              filters={
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => void loadPurchaseList()}
                  disabled={prLoading}
                >
                  {prLoading ? (
                    <Loader2 className="mr-1.5 size-3.5 animate-spin" />
                  ) : null}
                  刷新
                </Button>
              }
            >
              <table className="w-full min-w-[860px] text-left">
                <thead className="bg-[#faf8f4] text-[10px] text-[#8f8373]">
                  <tr>
                    <th className="px-4 py-3 font-medium">来源订单</th>
                    <th className="px-3 py-3 font-medium">明细</th>
                    <th className="px-3 py-3 font-medium">金额</th>
                    <th className="px-3 py-3 font-medium">采购单号</th>
                    <th className="px-4 py-3 text-right font-medium">状态</th>
                    <th className="px-4 py-3 text-right font-medium">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#f0e9df]">
                  {purchaseRequests.map((pr) => (
                    <tr key={pr.id} className="text-xs hover:bg-[#fcfaf6]">
                      <td className="px-4 py-3 font-semibold">{pr.order_no}</td>
                      <td className="max-w-56 px-3 py-3">
                        <span className="block truncate text-[#675f54]">
                          {pr.items
                            .map((i) => i.name ?? i.product_name ?? '采购品')
                            .join('、') || '—'}
                        </span>
                        <span className="text-[10px] text-[#958979]">
                          {pr.items.length} 项
                        </span>
                      </td>
                      <td className="px-3 py-3 font-semibold">
                        {formatMoney(pr.total_amount, pr.currency as 'USD' | 'EUR')}
                      </td>
                      <td className="px-3 py-3 text-[#675f54]">
                        {pr.po_name ?? '—'}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <StatusBadge status={pr.status} />
                      </td>
                      <td className="px-4 py-3 text-right">
                        {pr.po_id ? (
                          <span className="text-[10px] text-[#a89b8a]">
                            已生成
                          </span>
                        ) : (
                          <button
                            type="button"
                            className="text-[10px] font-medium text-[#966733] hover:underline"
                            onClick={() => void openRfqDialog(pr)}
                          >
                            生成采购单
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {purchaseRequests.length === 0 && !prLoading ? (
                <EmptyHint text="没有采购申请：销售订单确认后会自动生成" />
              ) : null}
              {prLoading && purchaseRequests.length === 0 ? (
                <div className="flex items-center justify-center gap-2 py-8 text-xs text-[#8f8373]">
                  <Loader2 className="size-3.5 animate-spin" /> 加载采购申请…
                </div>
              ) : null}
            </TableCard>
          </TabsContent>
        </Tabs>
      </main>
      </div>

      {/* ---------- 订单详情抽屉 ---------- */}
      <Sheet
        open={detailOrder != null}
        onOpenChange={(open) => !open && setDetailOrder(null)}
      >
        <SheetContent className="w-full gap-0 overflow-y-auto sm:max-w-xl">
          {detailOrder ? (
            <>
              <SheetHeader className="border-b border-[#ece4d8] pb-4">
                <div className="flex items-center gap-2 pr-8">
                  <SheetTitle className="text-base font-bold">
                    {detailOrder.code}
                  </SheetTitle>
                  <StatusBadge status={detailOrder.status} />
                </div>
                <SheetDescription>
                  {detailOrder.customer} · {detailOrder.country} · 负责人{' '}
                  {detailOrder.owner}
                </SheetDescription>
              </SheetHeader>

              <div className="space-y-5 p-4">
                {/* 【T24①】详情按需加载：失败给明确错误 + 重试；加载中给中性提示 */}
                {detailError ? (
                  <div
                    role="alert"
                    className="flex items-center justify-between gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700"
                  >
                    <span>{detailError}</span>
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7 shrink-0 border-red-200 text-[11px] text-red-700"
                      onClick={() => openOrderDetail(detailOrder)}
                    >
                      重试
                    </Button>
                  </div>
                ) : null}
                {detailLoading ? (
                  <div className="flex items-center gap-2 rounded-lg bg-[#f7f4ee] px-3 py-2 text-xs text-[#8f8373]">
                    <Loader2 className="size-3.5 animate-spin" />
                    正在加载订单详情（里程碑 / 收款 / 单证）…
                  </div>
                ) : null}
                <section className="grid grid-cols-2 gap-3 rounded-xl bg-[#f7f4ee] p-3 text-xs">
                  {[
                    ['贸易条款', detailOrder.incoterm],
                    ['付款条款', detailOrder.paymentTerm],
                    ['下单日期', detailOrder.createdAt],
                    ['约定交期', detailOrder.deliveryDate],
                  ].map(([label, value]) => (
                    <div key={label}>
                      <span className="text-[#8f8373]">{label}</span>
                      <b className="mt-0.5 block">{value}</b>
                    </div>
                  ))}
                </section>

                <section>
                  <div className="flex items-end justify-between">
                    <h3 className="text-xs font-bold">收款进度</h3>
                    <span className="text-[10px] text-[#978a7a]">
                      未收{' '}
                      {detailPending
                        ? '—'
                        : formatMoney(
                            orderOutstanding(detailOrder),
                            detailOrder.currency,
                          )}
                    </span>
                  </div>
                  <b className="mt-1.5 block text-lg">
                    {formatMoney(detailOrder.totalAmount, detailOrder.currency)}
                    <span className="ml-2 text-xs font-normal text-emerald-600">
                      已收{' '}
                      {detailPending
                        ? '—（详情加载中）'
                        : formatMoney(
                            orderReceived(detailOrder),
                            detailOrder.currency,
                          )}
                    </span>
                  </b>
                  <div className="mt-2 h-2 overflow-hidden rounded-full bg-[#efe9de]">
                    <div
                      className="h-full rounded-full bg-emerald-500"
                      style={{
                        width: `${detailPending ? 0 : Math.min(100, Math.round((orderReceived(detailOrder) / detailOrder.totalAmount) * 100))}%`,
                      }}
                    />
                  </div>
                </section>

                <section>
                  <h3 className="text-xs font-bold">商品明细</h3>
                  <table className="mt-2 w-full text-xs">
                    <thead className="text-[10px] text-[#8f8373]">
                      <tr>
                        <th className="py-1.5 text-left font-medium">品名</th>
                        <th className="py-1.5 text-right font-medium">数量</th>
                        <th className="py-1.5 text-right font-medium">单价</th>
                        <th className="py-1.5 text-right font-medium">小计</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#f0e9df]">
                      {detailOrder.items.map((item) => (
                        <tr key={item.name}>
                          <td className="py-2">{item.name}</td>
                          <td className="py-2 text-right text-[#675f54]">
                            {item.qty}
                          </td>
                          <td className="py-2 text-right text-[#675f54]">
                            {item.unitPrice}
                          </td>
                          <td className="py-2 text-right font-semibold">
                            {formatMoney(item.amount, detailOrder.currency)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </section>

                <section>
                  <div className="flex items-center justify-between">
                    <h3 className="text-xs font-bold">履约进度</h3>
                    {real ? (
                      <span className="text-[10px] text-[#978a7a]">
                        真实数据 · 点击节点可标记完成/撤销
                      </span>
                    ) : null}
                  </div>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {detailPending ? (
                      <span className="text-[11px] text-[#978a7a]">
                        正在加载履约节点…
                      </span>
                    ) : null}
                    {!detailPending && detailOrder.milestones.length === 0 ? (
                      <span className="text-[11px] text-[#978a7a]">
                        暂无履约节点数据
                      </span>
                    ) : null}
                    {(detailPending ? [] : detailOrder.milestones).map((milestone) => {
                      const writable = real && !!milestone.mid;
                      return (
                        <button
                          key={milestone.name}
                          type="button"
                          disabled={!writable || mutating}
                          title={
                            writable
                              ? milestone.state === 'done'
                                ? `${MILESTONE_LABEL[milestone.state]} · 点击撤销`
                                : `${MILESTONE_LABEL[milestone.state]} · 点击标记完成`
                              : MILESTONE_LABEL[milestone.state]
                          }
                          onClick={() =>
                            void toggleMilestone(detailOrder, milestone.name)
                          }
                          className={`inline-flex items-center gap-1 rounded-full px-2 py-1 text-[10px] font-medium ${MILESTONE_TONE[milestone.state]} ${writable ? 'cursor-pointer hover:opacity-80' : 'cursor-default'}`}
                        >
                          {milestone.state === 'blocked' ? '✗' : null}
                          {milestone.state === 'done' ? '✓' : null}
                          {milestone.name}
                        </button>
                      );
                    })}
                  </div>
                </section>

                {detailOrder.shipment ? (
                  <section className="rounded-xl bg-[#f7f4ee] p-3 text-xs">
                    <h3 className="text-xs font-bold">物流信息</h3>
                    <div className="mt-2 grid grid-cols-2 gap-2">
                      <span className="text-[#8f8373]">船名航次</span>
                      <b>{detailOrder.shipment.vessel}</b>
                      <span className="text-[#8f8373]">航线</span>
                      <b>
                        {detailOrder.shipment.pol} → {detailOrder.shipment.pod}
                      </b>
                      <span className="text-[#8f8373]">ETD / ETA</span>
                      <b>
                        {detailOrder.shipment.etd} / {detailOrder.shipment.eta}
                      </b>
                      <span className="text-[#8f8373]">提单号</span>
                      <b>{detailOrder.shipment.tracking ?? '待录入'}</b>
                    </div>
                  </section>
                ) : null}

                <section>
                  <h3 className="text-xs font-bold">时间线</h3>
                  <div className="mt-2 space-y-3">
                    {detailPending ? (
                      <p className="text-[11px] text-[#978a7a]">
                        正在加载时间线…
                      </p>
                    ) : null}
                    {!detailPending && detailOrder.timeline.length === 0 ? (
                      <p className="text-[11px] text-[#978a7a]">
                        暂无订单事件记录
                      </p>
                    ) : null}
                    {(detailPending ? [] : detailOrder.timeline).map((event, index) => (
                      <div key={index} className="flex gap-2.5">
                        <span
                          className={`mt-1.5 size-2 shrink-0 rounded-full ${KIND_DOT[event.kind]}`}
                        />
                        <div className="min-w-0">
                          <p className="text-xs font-semibold">{event.title}</p>
                          <p className="mt-0.5 text-[10px] text-[#978a7a]">
                            {event.date}
                            {event.detail ? ` · ${event.detail}` : ''}
                          </p>
                        </div>
                      </div>
                    ))}
                  </div>
                </section>

                <section className="flex flex-wrap items-center gap-2 text-[10px] text-[#978a7a]">
                  <span>关联：</span>
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-7 border-[#ded3c3] text-[11px]"
                    onClick={() => navigate('/crm')}
                  >
                    客户档案（CRM）
                  </Button>
                  {detailOrder.automations.map((name) => (
                    <Badge
                      key={name}
                      variant="outline"
                      className="border-[#ded3c3] text-[10px] text-[#675f54]"
                    >
                      {name}
                    </Badge>
                  ))}
                </section>

                <section className="flex flex-wrap gap-2 border-t border-[#ece4d8] pt-4">
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-9 border-[#ded3c3] bg-white text-xs"
                    onClick={() =>
                      void runAi(
                        'delivery-doc',
                        '订单履约跟进建议',
                        `【订单履约跟进】请基于以下订单给出下一步履约行动建议与风险提示：\n\n${orderAiContext(detailOrder)}\n\n请输出：1）当前卡点；2）未来 7 天关键动作清单；3）需要人工确认的事项。当前只生成建议，不要执行任何实际操作。`,
                      )
                    }
                  >
                    <Sparkles className="mr-1.5 size-3.5" />
                    履约跟进建议
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-9 border-[#ded3c3] bg-white text-xs"
                    onClick={() =>
                      void runAi(
                        'sales-script',
                        '催款函草稿',
                        `【生成催款函】请基于以下订单生成一封礼貌、专业的英文催款函草稿：\n\n${orderAiContext(detailOrder)}\n\n语气保持长期合作关系，明确金额、约定日期与付款方式，并附询方便利（如需要形式发票可随时补发）。当前只生成草稿，不要发送。`,
                      )
                    }
                  >
                    <Sparkles className="mr-1.5 size-3.5" />
                    生成催款函
                  </Button>
                </section>
              </div>
            </>
          ) : null}
        </SheetContent>
      </Sheet>

      {/* ---------- 询盘详情 ---------- */}
      <Dialog
        open={detailInquiry != null}
        onOpenChange={(open) => !open && setDetailInquiry(null)}
      >
        <DialogContent className="max-w-lg">
          {detailInquiry ? (
            <>
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2">
                  {detailInquiry.code}
                  <StatusBadge status={detailInquiry.status} />
                </DialogTitle>
              </DialogHeader>
              <div className="space-y-4 text-sm">
                <div className="grid grid-cols-2 gap-3 rounded-xl bg-[#f7f4ee] p-3 text-xs">
                  {[
                    [
                      '客户',
                      `${detailInquiry.customer}（${detailInquiry.country}）`,
                    ],
                    [
                      '产品 / 数量',
                      `${detailInquiry.product} · ${detailInquiry.qty}`,
                    ],
                    ['目标价', detailInquiry.targetPrice],
                    [
                      '条款 / 交期',
                      `${detailInquiry.incoterm} · ${detailInquiry.deliveryTerm}`,
                    ],
                    ['来源', detailInquiry.source],
                    [
                      '负责人 / 优先级',
                      `${detailInquiry.owner} · ${detailInquiry.priority}`,
                    ],
                  ].map(([label, value]) => (
                    <div key={label}>
                      <span className="text-muted-foreground">{label}</span>
                      <b className="mt-1 block">{value}</b>
                    </div>
                  ))}
                </div>
                <p className="text-xs leading-6 text-muted-foreground">
                  {detailInquiry.note}
                </p>
                <div className="flex justify-end">
                  <Button
                    size="sm"
                    onClick={() => {
                      const inquiry = detailInquiry;
                      setDetailInquiry(null);
                      void runAi(
                        'quote-draft',
                        '报价初稿',
                        `【询盘转报价】请基于以下询盘生成报价初稿（含价格、贸易条款、付款方式与有效期建议）：\n\n询盘号：${inquiry.code}\n客户：${inquiry.customer}（${inquiry.country}）\n产品：${inquiry.product}，数量：${inquiry.qty}\n客户目标价：${inquiry.targetPrice}\n贸易条款：${inquiry.incoterm}，交期：${inquiry.deliveryTerm}\n来源：${inquiry.source}\n备注：${inquiry.note}\n\n注意毛利率红线 ${QUOTE_MARGIN_FLOOR}%，输出等待确认的结构化报价草案。`,
                      );
                    }}
                  >
                    <Sparkles className="mr-1.5 size-3.5" />
                    生成报价初稿
                  </Button>
                </div>
              </div>
            </>
          ) : null}
        </DialogContent>
      </Dialog>

      {/* ---------- 报价详情 ---------- */}
      <Dialog
        open={detailQuote != null}
        onOpenChange={(open) => !open && setDetailQuote(null)}
      >
        <DialogContent className="max-w-lg">
          {detailQuote ? (
            <>
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2">
                  {detailQuote.code}
                  <span className="text-xs font-normal text-muted-foreground">
                    v{detailQuote.version}
                  </span>
                  <StatusBadge status={detailQuote.status} />
                </DialogTitle>
              </DialogHeader>
              <div className="space-y-4 text-sm">
                <div className="grid grid-cols-2 gap-3 rounded-xl bg-[#f7f4ee] p-3 text-xs">
                  {[
                    [
                      '客户',
                      `${detailQuote.customer}（${detailQuote.country}）`,
                    ],
                    [
                      '报价额',
                      formatMoney(detailQuote.amount, detailQuote.currency),
                    ],
                    [
                      '成本',
                      detailQuote.costAmount == null
                        ? '—'
                        : formatMoney(
                            detailQuote.costAmount,
                            detailQuote.currency,
                          ),
                    ],
                    [
                      '毛利率',
                      detailQuote.marginPct == null
                        ? '—'
                        : `${detailQuote.marginPct.toFixed(1)}%`,
                    ],
                    ['付款条款', detailQuote.paymentTerm],
                    ['贸易条款', detailQuote.incoterm],
                    ['有效期至', detailQuote.validUntil],
                    ['负责人', detailQuote.owner],
                  ].map(([label, value]) => (
                    <div key={label}>
                      <span className="text-muted-foreground">{label}</span>
                      <b
                        className={`mt-1 block ${label === '毛利率' && detailQuote.marginPct != null && detailQuote.marginPct < QUOTE_MARGIN_FLOOR ? 'text-rose-600 dark:text-rose-400' : ''}`}
                      >
                        {value}
                      </b>
                    </div>
                  ))}
                </div>
                {detailQuote.linkedOrderCode ? (
                  <p className="text-xs text-muted-foreground">
                    已转订单：{detailQuote.linkedOrderCode}
                  </p>
                ) : null}
                <div className="flex justify-end">
                  <Button
                    size="sm"
                    onClick={() => {
                      const quote = detailQuote;
                      setDetailQuote(null);
                      void runAi(
                        'sales-script',
                        '报价函润色',
                        `【润色报价函】请基于以下报价信息生成一封专业英文报价函：\n\n报价号：${quote.code}（v${quote.version}）\n客户：${quote.customer}（${quote.country}）\n金额：${formatMoney(quote.amount, quote.currency)}\n贸易条款：${quote.incoterm}；付款条款：${quote.paymentTerm}\n有效期至：${quote.validUntil}\n\n突出产品与交付优势，报价数字保持不变。当前只生成草稿，不要发送。`,
                      );
                    }}
                  >
                    <Sparkles className="mr-1.5 size-3.5" />
                    润色报价函
                  </Button>
                </div>
              </div>
            </>
          ) : null}
        </DialogContent>
      </Dialog>

      {/* ---------- 样品详情 ---------- */}
      <Dialog
        open={detailSample != null}
        onOpenChange={(open) => !open && setDetailSample(null)}
      >
        <DialogContent className="max-w-lg">
          {detailSample ? (
            <>
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2">
                  {detailSample.code}
                  <StatusBadge status={detailSample.status} />
                </DialogTitle>
              </DialogHeader>
              <div className="space-y-4 text-sm">
                <div className="grid grid-cols-2 gap-3 rounded-xl bg-[#f7f4ee] p-3 text-xs">
                  {[
                    [
                      '客户',
                      `${detailSample.customer}（${detailSample.country}）`,
                    ],
                    [
                      '样品 / 数量',
                      `${detailSample.product} · ${detailSample.qty}`,
                    ],
                    [
                      '快递 / 单号',
                      `${detailSample.courier} · ${detailSample.trackingNo}`,
                    ],
                    ['申请日期', detailSample.appliedAt],
                    [
                      '寄出 / 签收',
                      `${detailSample.sentAt ?? '—'} / ${detailSample.receivedAt ?? '—'}`,
                    ],
                    ['负责人', detailSample.owner],
                  ].map(([label, value]) => (
                    <div key={label}>
                      <span className="text-muted-foreground">{label}</span>
                      <b className="mt-1 block">{value}</b>
                    </div>
                  ))}
                </div>
                {detailSample.feedbackNote ? (
                  <p className="text-xs leading-6 text-muted-foreground">
                    客户反馈（{detailSample.feedbackAt}）：
                    {detailSample.feedbackNote}
                  </p>
                ) : null}
                {detailSample.convertedOrderCode ? (
                  <p className="text-xs text-muted-foreground">
                    已转订单：{detailSample.convertedOrderCode}
                  </p>
                ) : null}
                <div className="flex justify-end">
                  <Button
                    size="sm"
                    onClick={() => {
                      const sample = detailSample;
                      setDetailSample(null);
                      void runAi(
                        'followup-notes',
                        '样品跟进话术',
                        `【样品跟进】请基于以下样品状态生成跟进话术与建议：\n\n样品号：${sample.code}\n客户：${sample.customer}（${sample.country}）\n样品：${sample.product} · ${sample.qty}\n状态：${sample.status}；快递：${sample.courier} ${sample.trackingNo}\n${sample.feedbackNote ? `客户反馈：${sample.feedbackNote}` : '客户尚未反馈。'}\n\n请输出跟进要点与一封简短英文跟进邮件草稿。`,
                      );
                    }}
                  >
                    <Sparkles className="mr-1.5 size-3.5" />
                    生成跟进话术
                  </Button>
                </div>
              </div>
            </>
          ) : null}
        </DialogContent>
      </Dialog>

      {/* ---------- 作废确认（只作废不删：Odoo action_cancel，单号保留） ---------- */}
      <Dialog
        open={voidTarget != null}
        onOpenChange={(open) => {
          if (!open) {
            setVoidTarget(null);
            setVoidReason('');
          }
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base">
              <AlertTriangle className="size-4 text-rose-600" />
              作废 {voidTarget?.code}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3 text-xs leading-6">
            <p className="rounded-lg bg-rose-50 p-3 text-rose-700">
              作废<strong>不是删除</strong>：单据会在 Odoo 里被取消（
              <code>action_cancel</code>），单号与明细都保留，随时可以「撤销作废」。
              已开票或已发货的单据会被拒绝作废。
            </p>
            <label className="block">
              <span className="mb-1 block font-medium text-[#675f54]">
                作废原因（必填，至少 5 个字）
              </span>
              <textarea
                value={voidReason}
                onChange={(e) => setVoidReason(e.target.value)}
                rows={3}
                placeholder="例如：客户取消询价 / 报价条款谈不拢 / 录错客户"
                className="w-full rounded-lg border border-[#e4dacc] bg-[#fcfbf8] p-2 text-xs outline-none focus:border-[#966733]"
              />
            </label>
            <div className="flex justify-end gap-2">
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setVoidTarget(null);
                  setVoidReason('');
                }}
                disabled={voidBusy}
              >
                取消
              </Button>
              <Button
                size="sm"
                variant="destructive"
                onClick={() => void submitVoid()}
                disabled={voidBusy || voidReason.trim().length < 5}
              >
                {voidBusy ? (
                  <Loader2 className="mr-1.5 size-3.5 animate-spin" />
                ) : null}
                确认作废
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* ---------- 生成采购单（Odoo RFQ，供应商必选） ---------- */}
      <Dialog
        open={rfqTarget != null}
        onOpenChange={(open) => !open && setRfqTarget(null)}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="text-base">
              生成采购单 · {rfqTarget?.order_no}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3 text-xs leading-6">
            <p className="text-[#8f8373]">
              采购单会以草稿（RFQ）形式写进 Odoo，单号自动生成，
              <code>origin</code> 指向源销售订单。供应商必须从 Odoo 档案里选。
            </p>
            <label className="block">
              <span className="mb-1 block font-medium text-[#675f54]">
                供应商（Odoo <code>res.partner</code>）
              </span>
              <select
                value={vendorId}
                onChange={(e) => setVendorId(e.target.value)}
                disabled={vendorLoading}
                className="w-full rounded-lg border border-[#e4dacc] bg-[#fcfbf8] px-2 py-1.5 text-xs"
              >
                <option value="">
                  {vendorLoading ? '加载供应商…' : '请选择供应商'}
                </option>
                {vendors.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name}
                    {v.country ? `（${v.country}）` : ''}
                  </option>
                ))}
              </select>
            </label>
            {!vendorLoading && vendors.length === 0 ? (
              <p className="rounded-lg bg-amber-50 p-2 text-amber-700">
                Odoo 里没有供应商档案（<code>supplier_rank &gt; 0</code>），
                请先到 Odoo 采购模块建立供应商。
              </p>
            ) : null}
            <div className="flex justify-end gap-2">
              <Button
                size="sm"
                variant="outline"
                onClick={() => setRfqTarget(null)}
                disabled={rfqBusy}
              >
                取消
              </Button>
              <Button
                size="sm"
                onClick={() => void submitRfq()}
                disabled={rfqBusy || !vendorId}
              >
                {rfqBusy ? (
                  <Loader2 className="mr-1.5 size-3.5 animate-spin" />
                ) : null}
                生成采购单
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* ---------- 站内待办 ---------- */}
      <Dialog open={todoOpen} onOpenChange={setTodoOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="text-base">
              我的待办（{todos.length}）
            </DialogTitle>
          </DialogHeader>
          <div className="max-h-[60vh] space-y-2 overflow-y-auto">
            {todos.length === 0 ? (
              <p className="py-6 text-center text-xs leading-6 text-[#8f8373]">
                暂无待办
                <br />
                <span className="text-[#a89b8a]">
                  销售订单确认后会自动生成采购申请，并给采购员派一条待办
                </span>
              </p>
            ) : (
              todos.map((t) => (
                <div
                  key={t.id}
                  className="rounded-xl border border-[#ece4d8] bg-[#fcfbf8] p-3 text-xs"
                >
                  <div className="flex items-start gap-2">
                    <div className="min-w-0 flex-1">
                      <b className="block truncate">{t.title}</b>
                      <p className="mt-1 text-[11px] leading-5 text-[#8f8373]">
                        {t.detail || '—'}
                      </p>
                      <span className="mt-1 block text-[10px] text-[#a89b8a]">
                        {t.created_at.slice(0, 16).replace('T', ' ')}
                        {t.due_at ? ` · 交期 ${t.due_at}` : ''}
                      </span>
                    </div>
                    <div className="flex flex-col items-end gap-1">
                      {t.source_module === 'purchase' && t.ref_id ? (
                        <button
                          type="button"
                          className="text-[10px] font-medium text-[#966733] hover:underline"
                          onClick={() => {
                            setTodoOpen(false);
                            setTab('purchase');
                          }}
                        >
                          去处理
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="text-[10px] text-[#675f54] hover:underline"
                        onClick={async () => {
                          await setBizTodoStatus(t.id, 'done').catch(() => null);
                          await refreshTodos();
                        }}
                      >
                        标记完成
                      </button>
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
