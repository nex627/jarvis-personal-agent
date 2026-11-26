// 外贸业务后端真实接口客户端（驾驶舱 §4.8 / 设备授权 §4.7）。
// 全部为非抛出封装：单接口失败返回 { ok:false }，由页面决定回退与提示，
// 不在组件里散落 try/catch。真实失败不得伪造数据。

import { api } from '../api/client';

export type ApiResult<T> = { ok: true; data: T } | { ok: false; error: string };

/** 非抛出 GET：401 已由 apiFetch 统一跳登录，这里只兜业务失败 */
export async function tryGet<T>(path: string): Promise<ApiResult<T>> {
  try {
    return { ok: true, data: await api.get<T>(path) };
  } catch (err) {
    const message =
      err && typeof err === 'object' && 'message' in err
        ? String((err as { message: unknown }).message)
        : '网络错误';
    return { ok: false, error: message };
  }
}

// ── 驾驶舱（/api/business/cockpit/*）────────────────────────────────────────

export interface CockpitCard {
  key: string;
  label: string;
  value: number;
  extra?: { amount_due?: number };
  drill_down: string;
}

export interface CockpitOverview {
  cards: CockpitCard[];
}

export interface CockpitFunnelStage {
  stage: string;
  count: number;
  drill_down: string;
}

export interface CockpitFunnel {
  stages: CockpitFunnelStage[];
}

export interface CockpitOrders {
  // 金额按币种分组（D2）：同一状态在每个币种下各一行
  by_status: Array<{
    status: string;
    currency: string | null;
    n: number;
    amount: number;
  }>;
  delayed_orders: Array<{
    id: string;
    order_no: string;
    status: string;
    ship_date: string | null;
  }>;
  overdue_receivables: Array<{
    id: string;
    order_id: string;
    stage: string | null;
    amount: number;
    currency: string;
    due_date: string;
    order_no: string;
  }>;
  drill_down: string;
}

export interface CockpitMail {
  daily: Array<{ day: string; n: number }>;
  top_campaigns: Array<{
    id: string;
    name: string;
    status: string;
    total_recipients: number;
    sent_count: number;
    failed_count: number;
  }>;
  /** 真实打开像素回源计数；未配置追踪域名时为 0 */
  opens: number;
  tracking_base_url_set: boolean;
  clicks: string;
  drill_down: string;
}

export interface CockpitAutomation {
  by_status: Array<{ status: string; n: number }>;
  recent_runs: Array<{
    automation_id: string;
    name: string;
    task_id: string;
    run_status: string;
    scheduled_for: string | null;
    completed_at: string | null;
  }>;
  drill_down: string;
}

export interface CockpitAlerts {
  due_followups: Array<{
    id: string;
    name: string;
    next_follow_up_at: string | null;
  }>;
  expiring_quotations: Array<{
    id: string;
    quotation_no: string;
    valid_until: string | null;
    total_amount: number;
    currency: string;
  }>;
  delayed_orders: Array<{
    id: string;
    order_no: string;
    status: string;
    ship_date: string | null;
  }>;
  overdue_receivables: Array<{
    id: string;
    amount: number;
    currency: string;
    due_date: string;
    order_no: string;
  }>;
  failed_automation_runs: Array<{
    id: string;
    name: string;
    run_status: string;
    completed_at: string | null;
  }>;
}

export interface CockpitCurrencyAmount {
  currency: string;
  n: number;
  amount: number;
}

/** 老板驾驶舱一屏聚合（/cockpit/owner）：今日必办/钱/客户资产/交付/触达/团队/健康 */
export interface CockpitOwner {
  today: {
    followups_due_today: number;
    followups_overdue: number;
    quotations_expiring_3d: number;
    campaigns_pending_approval: number;
    grants_pending_approval: number;
    todos_open: number;
  };
  money: {
    receivable_all: CockpitCurrencyAmount[];
    receivable_overdue: CockpitCurrencyAmount[];
    received_this_month: CockpitCurrencyAmount[];
    orders_won_this_month: CockpitCurrencyAmount[];
  };
  customers: {
    total: number;
    private: number;
    public_pool: number;
    stagnant: number;
    recycle_overdue: number;
    recycle_soon: number;
  };
  delivery: { orders_open: number; orders_delayed: number };
  outreach: {
    sent_7d: number;
    opened_7d: number;
    replied_7d: number;
    failed_7d: number;
    campaigns_queued: number;
    tracking_enabled: boolean;
  };
  team: Array<{
    user_id: string;
    name: string;
    customers_private: number;
    orders_won_month: number;
    orders_won_amount_month: number;
    overdue_followups: number;
    mails_7d: number;
  }>;
  health: {
    automation_failed_7d: number;
    mail_accounts_unhealthy: number;
    automations_published: number;
    pending_approvals: number;
  };
  generated_at: string;
}

const BASE = '/api/business';

export const cockpitApi = {
  overview: () => tryGet<CockpitOverview>(`${BASE}/cockpit/overview`),
  funnel: () => tryGet<CockpitFunnel>(`${BASE}/cockpit/funnel`),
  orders: () => tryGet<CockpitOrders>(`${BASE}/cockpit/orders`),
  mail: () => tryGet<CockpitMail>(`${BASE}/cockpit/mail`),
  automation: () => tryGet<CockpitAutomation>(`${BASE}/cockpit/automation`),
  alerts: () => tryGet<CockpitAlerts>(`${BASE}/cockpit/alerts`),
  owner: () => tryGet<CockpitOwner>(`${BASE}/cockpit/owner`),
};

// ── 待办中心（/api/business/todos）─────────────────────────────────────────
//
// 2026-11-26（docs/201 §5）：原来采购申请待办走 `/business/business-todos`
// 这条专用通道（另一张表），待办中心看不到。现在系统派发也写 `biz_todos`，
// 用 `source_module` 区分来源，页面按需筛：订单中心取 `purchase`，
// 待办中心不传则是全部。这里不再有「第二套待办接口」。

export interface BizTodoRow {
  id: string;
  owner_user_id: string;
  created_by: string | null;
  kind: 'work' | 'approval' | 'notice';
  title: string;
  detail: string | null;
  source_module: string | null;
  ref_id: string | null;
  priority: 'urgent' | 'high' | 'normal' | 'low';
  due_at: string | null;
  status: 'open' | 'done' | 'approved' | 'rejected';
  created_at: string;
  updated_at: string;
  owner_name?: string;
  creator_name?: string;
  ref_name?: string | null;
}

/** 待办列表。`source_module` 只做筛选，不是新口径：不传=全部。 */
export async function loadBizTodos(params: {
  status?: string;
  kind?: string;
  scope?: 'mine' | 'created' | 'all';
  source_module?: string;
} = {}): Promise<BizTodoRow[]> {
  const qs = new URLSearchParams();
  if (params.status) qs.set('status', params.status);
  if (params.kind) qs.set('kind', params.kind);
  if (params.scope) qs.set('scope', params.scope);
  if (params.source_module) qs.set('source_module', params.source_module);
  const res = await api.get<{ todos: BizTodoRow[] }>(`${BASE}/todos?${qs.toString()}`);
  return res.todos ?? [];
}

/** 改待办状态（合并式 PUT：只传要改的字段，其余保持）。 */
export async function setBizTodoStatus(
  id: string,
  status: BizTodoRow['status'],
): Promise<void> {
  await api.put(`${BASE}/todos/${encodeURIComponent(id)}`, { status });
}
