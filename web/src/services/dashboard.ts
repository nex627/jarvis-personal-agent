// HC-OWN ──────────────────────────────────────────────────────────────────
// 本平台新增文件（非上游文件，请勿被上游覆盖）。需求: HC-AGENT-02 / HC-UI-01
// 用途: 经营看板数据服务 —— 浏览器经网关 /odoo/ 反代到 ai-odoo-tools(:8802)
// 换 harness 时的迁移依据: hc-manifest/REQUIREMENTS.md
// ──────────────────────────────────────────────────────────────────
/**
 * 经营看板数据层
 *
 * 数据物理位置：网关 `/odoo/<聚合服务路径>` → ai-odoo-tools(:8802) → Odoo(:8069)。
 * 前端在引擎（/saas/t/<t>/hc/）内，必须用**门户基址**拼出网关路径，
 * 不能走引擎自己的 /api/（那是引擎后端，不是网关）。
 *
 * 门禁：`features.dashboards`（网关侧，与 erp 解耦）。未开通时网关返回 403 HTML。
 * 本服务把 403 翻译成可读的「未开通」错误，页面据此展示友好态。
 */
/**
 * 外贸版没有 SaaS 网关，不能用 `portalUrl('odoo/api/odoo/…')` 那套路径拼接
 * （那条路依赖网关把 /odoo/ 反代到看板服务）。
 *
 * 改法：走引擎自己的代理端点 `/api/odoo-dash/*`，由引擎服务端转发到
 * ai-odoo-tools(:8802)。这样前端与引擎同源，鉴权沿用引擎会话。
 * 🔴 后端需要实现该代理；未实现时 dashFetch 会得到 404，页面按「未开通」降级。
 */
export function odooDashUrl(path: string): string {
  const clean = path.replace(/^\/+/, '');
  return `/api/odoo-dash/${clean}`;
}

export interface DashboardError extends Error {
  status: number;
  offline?: boolean;
}

export async function dashFetch<T>(path: string): Promise<T> {
  const url = odooDashUrl(path);
  let res: Response;
  try {
    res = await fetch(url, { credentials: 'include' });
  } catch {
    const err = new Error('网络异常：无法连接经营看板服务（网关不可达）') as DashboardError;
    err.status = 0;
    err.offline = true;
    throw err;
  }
  // 网关未开通 dashboards：返回 403 + HTML（非 JSON）
  if (res.status === 403) {
    const err = new Error('本租户未开通「经营看板」，请联系管理员开启 dashboards 功能') as DashboardError;
    err.status = 403;
    throw err;
  }
  if (!res.ok) {
    const body = await res.json().catch(() => ({} as Record<string, unknown>));
    const err = new Error((body.error as string) || res.statusText || '请求失败') as DashboardError;
    err.status = res.status;
    throw err;
  }
  /* ⚠️ 不能直接 res.json()：网关在「路由没命中 / 未登录」时会返回 index.html（200 + HTML），
   *    直接解析会抛 `Unexpected token '<', "<!-- HC-" ...`，用户看到的就是一坨乱码。
   *    这里先取文本，非 JSON 时翻译成能看懂的话。 */
  const text = await res.text();
  try {
    return JSON.parse(text) as T;
  } catch {
    const isHtml = text.trimStart().startsWith('<');
    const err = new Error(
      isHtml
        ? '经营看板接口返回了网页而不是数据（多为网关未开通 dashboards，或该实例没接网关）。'
        : `经营看板返回了非 JSON 内容：${text.slice(0, 80)}`,
    ) as DashboardError;
    err.status = res.status;
    throw err;
  }
}

/* ── 制造计划与排期 ── */
export interface MoItem {
  mo: string;
  state: string;
  product: string | null;
  qtyPlanned: number;
  dateStart: string | null;
  dateDeadline: string | null;
  dateFinished: string | null;
  origin: string | null;
  delayed: boolean;
  missing: { productId: number; product: string; need: number; have: number }[];
}
export interface ManufacturingData {
  items: MoItem[];
  summary: { byState: Record<string, number>; total: number; openCount: number; delayedCount: number };
  bomCount: number;
  lowMaterial: { productId: number; need: number; have: number; gap: number; product: string }[];
}
export const getManufacturing = () => dashFetch<ManufacturingData>('manufacturing');

/* ── 进销存 ── */
export interface SaleRow {
  order: string; state: string; customer: string | null;
  amount: number; currency: string | null; date: string | null;
  promise: string | null; invoice: string | null;
}
export interface PurchaseRow {
  order: string; state: string; supplier: string | null;
  amount: number; date: string | null; planned: string | null;
}
export interface PickingRow {
  picking: string; state: string; type: string | null;
  partner: string | null; scheduled: string | null; origin: string | null;
}
export interface InventoryRow { product: string | null; productId: number | null; qty: number }
export interface TradeData {
  sales: SaleRow[]; purchases: PurchaseRow[]; pickings: PickingRow[]; inventory: InventoryRow[];
  summary: {
    saleByState: Record<string, number>; purchaseByState: Record<string, number>;
    pickingByState: Record<string, number>; saleTotal: number; purchaseTotal: number;
    pickingTotal: number; inventoryRows: number; saleAmount: number; purchaseAmount: number;
  };
}
export const getTrade = () => dashFetch<TradeData>('trade');

/* ── CRM ── */
export interface CrmLead {
  lead: string; stage: string; customer: string | null;
  revenue: number; priority: string; deadline: string | null;
  overdue: boolean; created: string | null;
}
export interface CrmData {
  stages: { name: string; sequence: number }[];
  byStage: Record<string, number>;
  items: CrmLead[];
  total: number;
}
export const getCrm = () => dashFetch<CrmData>('crm');

/* ── 预警中心 ── */
export interface AlertItem {
  type: 'delay' | 'material' | 'crm' | 'system';
  severity: 'high' | 'mid' | 'low';
  title: string;
  message: string;
  ref: string | null;
  due: string;
  acked: boolean;
}
export interface AlertsData {
  generatedAt: string | null;
  count: number;
  unacked: number;
  items: AlertItem[];
}
export const getAlerts = () => dashFetch<AlertsData>('alerts');

export async function ackAlert(type: string, ref: string | null): Promise<void> {
  const url = odooDashUrl('alerts/ack');
  try {
    await fetch(url, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type, ref }),
    });
  } catch {
    /* ack 失败不阻塞 UI，下次刷新会重新拉取 */
  }
}

/* ── 毛利（已确认销售 − 产品标准成本）── */
export interface ProfitProductRow {
  productId: number;
  product: string;
  revenue: number;
  cost: number;
  margin: number;
  marginPct: number;
}
export interface ProfitRecentRow {
  order: string;
  customer: string | null;
  revenue: number;
  date: string | null;
}
export interface ProfitData {
  summary: {
    revenue: number;
    cost: number;
    margin: number;
    marginPct: number;
    orderCount: number;
    costMaintained: boolean;
  };
  topProducts: ProfitProductRow[];
  recent: ProfitRecentRow[];
}
export const getProfit = () => dashFetch<ProfitData>('profit');

/* ── 应收（out_invoice 已开票未收 + 账龄）── */
export interface ReceivableItem {
  invoice: string;
  customer: string | null;
  total: number;
  residual: number;
  invoiceDate: string | null;
  days: number | null;
  overdue: boolean;
  paymentState: string | null;
}
export interface ReceivableData {
  summary: {
    count: number;
    totalResidual: number;
    buckets: Record<string, number>;
  };
  items: ReceivableItem[];
}
export const getReceivable = () => dashFetch<ReceivableData>('receivable');

/* ── 待办（流程卡在等我们处理的单子；只读）──────────────────────────
 * 与 alerts（异常告警）是两件事：
 *   alerts = 出问题了（延期/缺料/逾期未到货）→ 被动告警
 *   tasks  = 轮到你了（草稿没确认、货到了没验、料到了没开工）→ 主动待办
 * 每条 item 自带 `ask`：前端点「去处理」时把它写进对话草稿，
 * 由 AI 走既有意图确认门禁（先复述 → 人点头 → 才执行）。**绝不一键批量执行。**
 */
export interface TaskItem {
  type: string;
  ref: string;
  title: string;
  subtitle: string;
  amount?: number;
  currency?: string | null;
  qty?: number;
  /** 该做的时间点（YYYY-MM-DD）；null 表示这类没有明确日期 */
  due: string | null;
  /** 剩余天数：正=还剩，负=已过，null=无日期 */
  days: number | null;
  overdue: boolean;
  orderedAt: string | null;
  /** 点「去处理」时发给 AI 的一句话（后端生成，带上下文） */
  ask: string;
}
export interface TaskGroup {
  type: string;
  label: string;
  hint: string;
  count: number;
  overdue: number;
  amount?: number;
  items: TaskItem[];
  error?: string;
}
export interface TasksData {
  generatedAt: string;
  db: string;
  summary: {
    total: number;
    overdue: number;
    dueToday: number;
    groups: { type: string; label: string; count: number; overdue: number; amount?: number }[];
  };
  groups: TaskGroup[];
}
export const getTasks = () => dashFetch<TasksData>('tasks');

/* ── 制造流程全景（11 节点端到端链路）───────────────��───────────
 * 与 alerts/tasks 的分工：
 *   alerts = 规则引擎的「当下告警」，可 ack；
 *   tasks  = 「轮到你了」的待办；
 *   pipeline = 按业务链路顺序看「每一步走没走通」，带卡点与推荐指令。
 * 节点状态全部由后端用 Odoo 数据算出，不依赖 AI 输出。
 */
export interface PipelineStage {
  key: string;
  name: string;
  agent: string;
  status: 'red' | 'yellow' | 'green' | 'gray';
  metric: string;
  /** 判定依据（人话），客户问"为什么是红的"时直接给他看 */
  basis: string;
  refs: string[];
}

export interface PipelineBlocker {
  stage: string;
  stage_name: string;
  severity: 'high' | 'mid' | 'low';
  reason: string;
  refs: string[];
  impact: string;
  /** 推荐处置指令，可直接复制发给对应智能体 */
  suggest_ask: string;
  agent: string;
}

export interface PipelineData {
  generatedAt: string;
  db: string;
  today: string;
  stages: PipelineStage[];
  blockers: PipelineBlocker[];
  summary: {
    total: number; red: number; yellow: number; green: number; gray: number;
    blockerCount: number; highBlockers: number;
  };
  verdict: string;
}

export const getPipeline = () => dashFetch<PipelineData>('pipeline');
