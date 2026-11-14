import { create } from 'zustand';
import { api } from '../api/client';

// --- Types ---

export interface DecisionChainNode {
  name: string;
  role: string;
  attitude: string;
}

export interface CommRecord {
  date: string;
  channel: string;
  summary: string;
}

export interface StageHistoryEntry {
  stage: string;
  at: string;
  note: string;
}

export interface CrmCustomer {
  id: string;
  owner_user_id: string;
  name: string;
  company_type: string;
  industry: string;
  region: string;
  contact_name: string;
  contact_title: string;
  contact_phone: string;
  /**
   * 客户邮箱（Odoo `res.partner.email` 优先，回落 `crm.lead.email_from`）。
   * 可能是多地址拼接串（`;` `；` `,` ` / ` 混用），**原样保留**；
   * 发信时由后端取第一个有效地址。
   */
  email?: string;
  source: string;
  stage: string;
  intent_product: string;
  budget_estimate: string;
  key_requirements: string;
  follow_up_records: string;
  next_follow_up_at: string;
  tags: string[];
  attachments: string[];
  is_demo: boolean;
  created_at: string;
  updated_at: string;
  // ── 360° 全景档案 ──
  business_profile?: string;
  decision_chain?: DecisionChainNode[];
  comm_records?: CommRecord[];
  risk_notes_360?: string;
  competitor_info?: string;
  intent_level?: string;
  deal_probability?: number;
  lifecycle_stage?: string;
  stage_history?: StageHistoryEntry[];
  /**
   * 公海 / 私海。
   * 🔴 语义与 Odoo 严格一致（2026-11-05 修正）：**公海 = Odoo 侧 `user_id` 为空**。
   * 判定只用 `odoo_user_id`，不看 `owner_user_id` —— 后者是经映射翻译的引擎用户 id，
   * 映射缺失时为空串，拿它判会把「有负责人但引擎不认识」错算成公海。
   */
  pool?: 'public' | 'private';
  /** Odoo 原始负责人 uid（`crm.lead.user_id`，未分配时为 null） */
  odoo_user_id?: number | null;
  /** 有 Odoo 负责人，但 `crm_user_map` 无此 uid ⇒ 引擎认不出是谁（不是公海） */
  owner_unmapped?: boolean;
  /**
   * Odoo 真实阶段名（新建 / 已评估 / 提案 / 赢得）。
   * 🔴 2026-11-05：**这是页面上唯一该展示的阶段文案**。`stage` / `lifecycle_stage`
   * 是引擎内部派生的语义（线索/意向/方案/落地），只用于预警和计算，不直接给人看——
   * 否则会出现"Odoo 里在「提案」、页面显示「方案」"的两套话术。
   */
  odoo_stage_name?: string;
  /** 阶段中文展示名（后端已把英文标准名本地化） */
  odoo_stage_label?: string;
  odoo_stage_id?: number | null;
  /** 该阶段在 Odoo 里是否算成交（`crm.stage.is_won`） */
  odoo_is_won?: boolean;
  /** 展示用阶段名（后端 shape 给，等于 odoo_stage_name，缺省回落 stage） */
  stage_label?: string;
  /** 归属人显示名（后端列表附带，admin 全量视图区分客户在谁名下） */
  owner_name?: string;
  /** 推进生命周期阶段时随请求传递的备注（仅写入 stage_history，不落列） */
  stage_change_note?: string;
  /** 软删除时间（回收站视图可见；NULL=有效客户） */
  deleted_at?: string | null;
}

/** 一条 Odoo 阶段（`crm.stage`）。阶段名的唯一真源，前端不自造枚举。 */
export interface OdooStage {
  id: number;
  /** Odoo 原始名（与数据匹配用） */
  name: string;
  /** 中文展示名（后端已本地化，界面显示这个） */
  label: string;
  /** 该阶段是否算成交（`crm.stage.is_won`） */
  is_won: boolean;
}

/** CRM 首页看板指标（按当前用户可见范围统计） */
export interface CrmPoolStats {
  publicTotal: number;
  privateTotal: number;
  /** 归属不明：Odoo 有负责人但引擎映射表里没有该 uid */
  unmappedTotal?: number;
  newLeads: number;
  pendingFollowUp: number;
  intentCustomers: number;
  wonCustomers: number;
  overdueWarnings: number;
}

/** 客户生命周期 7 阶段（与后端 rules.ts LIFECYCLE_STAGES 同源；「已开发」= 开发信已发出） */
export const LIFECYCLE_STAGES = [
  '线索',
  '已开发',
  '意向',
  '方案',
  '洽谈',
  '落地',
  '续约',
] as const;

export interface BizProject {
  id: string;
  owner_user_id: string;
  name: string;
  customer_id: string | null;
  customer_name?: string | null;
  /** 归属人显示名（管理员全量视图后端附带） */
  owner_name?: string;
  /** 项目名下待办统计（列表接口附带：total=派活总数，open=未完成数） */
  todo_total?: number;
  todo_open?: number;
  stage: string;
  owner_person: string;
  plan_start: string;
  plan_end: string;
  deliverables: string;
  status: string;
  acceptance_milestones: string;
  risk_notes: string;
  attachments: string[];
  task_list: string[];
  proposal_ids: string[];
  is_demo: boolean;
  created_at: string;
  updated_at: string;
}

export interface BizProposal {
  id: string;
  owner_user_id: string;
  name: string;
  industry: string;
  customer_type: string;
  version: string;
  content: string;
  quote: string;
  tags: string[];
  related_project_id: string | null;
  related_customer_id: string | null;
  file_path: string;
  is_demo: boolean;
  created_at: string;
  updated_at: string;
}

export interface DashboardMetrics {
  projectTotal: number;
  projectDelivered: number;
  projectOngoing: number;
  customerTotal: number;
  pendingFollowUp: number;
  highIntent: number;
  savedLaborHours: number;
  agentTaskTotal: number;
}

export interface DashboardSource {
  key: string;
  label: string;
  table: string;
  detail: string;
}

export interface DashboardData {
  window: { days: number; from: string };
  metrics: DashboardMetrics;
  daily: Array<{ date: string; runs: number }>;
  sources?: DashboardSource[];
}

export const CRM_STAGES = [
  '初步接触',
  '需求确认',
  '方案报价',
  '商务谈判',
  '成交签约',
  '搁置流失',
] as const;

export const PROJECT_STAGES = [
  '启动准备',
  '方案确认',
  '实施交付',
  '验收上线',
  '已上线',
] as const;

export const PROJECT_STATUSES = ['进行中', '已交付', '已暂停'] as const;

export const COMPANY_TYPES = ['规上制造', '其他'] as const;

// --- 待办事项中心 ---

export interface BizTodo {
  id: string;
  owner_user_id: string;
  /** 创建/派发人（派活留痕；自建待办=本人） */
  created_by?: string | null;
  kind: 'work' | 'approval' | 'notice';
  title: string;
  detail: string | null;
  source_module: string | null;
  ref_id: string | null;
  priority: 'urgent' | 'high' | 'normal' | 'low';
  due_at: string | null;
  status: 'open' | 'done' | 'approved' | 'rejected';
  customer_value: string | null;
  remark: string | null;
  is_demo: boolean;
  created_at: string;
  updated_at: string;
  /** 负责人显示名（后端附带） */
  owner_name?: string;
  /** 派发人显示名（后端附带） */
  creator_name?: string;
  /** 关联项目名（source_module=project 时后端附带） */
  ref_name?: string | null;
  /** 项目待办聚合接口附带：open 且已过截止时间 */
  overdue?: boolean;
}

export interface Colleague {
  id: string;
  username: string;
  name: string;
}

export type TodoKind = BizTodo['kind'];

export const INDUSTRIES = [
  '通用设备制造',
  '黑色金属冶炼',
  '铁路运输设备制造',
  '农用机械制造',
  '汽车零部件制造',
  '化学原料制造',
  '纺织业',
  '其他',
] as const;

// --- Store ---

interface BusinessState {
  customers: CrmCustomer[];
  crmStats: CrmPoolStats | null;
  /** Odoo 阶段清单（crm.stage，按 sequence 排序）。阶段列与筛选的唯一来源。 */
  odooStages: OdooStage[];
  customersLoading: boolean;
  projects: BizProject[];
  projectsLoading: boolean;
  proposals: BizProposal[];
  proposalsLoading: boolean;
  dashboard: DashboardData | null;
  dashboardLoading: boolean;
  todos: BizTodo[];
  todosLoading: boolean;
  overdueTodoIds: string[];
  /** 侧边栏「待办事项中心」红色徽标：当前用户 open 待办总数（待办+审批+通知） */
  openTodoCount: number;
  /** 当前列表视图：mine=与我相关 | created=我派出的 | all=全员（仅管理员） */
  todoScope: 'mine' | 'created' | 'all';
  /** 内部同事简表（派活下拉用） */
  colleagues: Colleague[];
  /** 项目待办聚合：按项目懒加载的「安排了什么、干得怎么样」清单 */
  projectTodos: Record<string, BizTodo[]>;
  loadProjectTodos: (id: string) => Promise<void>;

  loadCustomers: (params?: {
    q?: string;
    stage?: string;
    pool?: 'public' | 'private';
    /** 回收站视图：仅软删客户 */
    trashed?: boolean;
  }) => Promise<void>;
  claimCustomer: (id: string) => Promise<boolean>;
  releaseCustomer: (id: string) => Promise<boolean>;
  assignCustomer: (id: string, userId: string) => Promise<boolean>;
  createCustomer: (data: Partial<CrmCustomer>) => Promise<CrmCustomer | null>;
  updateCustomer: (
    id: string,
    data: Partial<CrmCustomer>,
  ) => Promise<CrmCustomer | null>;
  deleteCustomer: (id: string) => Promise<boolean>;
  restoreCustomer: (id: string) => Promise<boolean>;

  loadProjects: (params?: { q?: string; status?: string }) => Promise<void>;
  createProject: (data: Partial<BizProject>) => Promise<BizProject | null>;
  updateProject: (
    id: string,
    data: Partial<BizProject>,
  ) => Promise<BizProject | null>;
  deleteProject: (id: string) => Promise<boolean>;

  loadProposals: (params?: { q?: string; industry?: string }) => Promise<void>;
  createProposal: (data: Partial<BizProposal>) => Promise<BizProposal | null>;
  updateProposal: (
    id: string,
    data: Partial<BizProposal>,
  ) => Promise<BizProposal | null>;
  deleteProposal: (id: string) => Promise<boolean>;

  loadDashboard: (days?: number) => Promise<void>;
  seedDemo: (force?: boolean) => Promise<string>;

  /** 拉取当前用户 open 待办总数（侧边栏徽标用，独立于列表加载避免相互覆盖） */
  loadOpenTodoCount: () => Promise<void>;
  loadColleagues: () => Promise<void>;
  loadTodos: (params?: {
    kind?: string;
    status?: string;
    scope?: 'mine' | 'created' | 'all';
  }) => Promise<void>;
  /** 已办结列表（done/approved/rejected 三态合并，见实现注释） */
  loadClosedTodos: (params?: {
    scope?: 'mine' | 'created' | 'all';
  }) => Promise<void>;
  createTodo: (
    data: Partial<BizTodo> & { assign_to?: string },
  ) => Promise<BizTodo | null>;
  updateTodo: (id: string, data: Partial<BizTodo>) => Promise<BizTodo | null>;
  approveTodo: (
    id: string,
    action: 'approve' | 'reject',
    remark?: string,
  ) => Promise<BizTodo | null>;
  deleteTodo: (id: string) => Promise<boolean>;
}

export const useBusinessStore = create<BusinessState>((set, get) => ({
  customers: [],
  crmStats: null,
  odooStages: [],
  customersLoading: false,
  projects: [],
  projectsLoading: false,
  proposals: [],
  proposalsLoading: false,
  dashboard: null,
  dashboardLoading: false,
  todos: [],
  todosLoading: false,
  overdueTodoIds: [],
  openTodoCount: 0,
  todoScope: 'mine',
  colleagues: [],
  projectTodos: {},

  loadProjectTodos: async (id) => {
    try {
      const data = await api.get<{ todos: BizTodo[] }>(
        `/api/business/projects/${id}/todos`,
      );
      set({ projectTodos: { ...get().projectTodos, [id]: data.todos } });
    } catch {
      // 拉取失败置空，展开区会显示「暂无待办」而非报错打断浏览
      set({ projectTodos: { ...get().projectTodos, [id]: [] } });
    }
  },

  loadCustomers: async (params) => {
    set({ customersLoading: true });
    try {
      const qs = new URLSearchParams();
      if (params?.q) qs.set('q', params.q);
      if (params?.stage) qs.set('stage', params.stage);
      if (params?.pool) qs.set('pool', params.pool);
      if (params?.trashed) qs.set('trashed', '1');
      const query = qs.toString();
      const data = await api.get<{
        customers: CrmCustomer[];
        stats: CrmPoolStats | null;
        /** Odoo 阶段清单（按 sequence 排序），阶段列/筛选的唯一来源 */
        stages?: OdooStage[];
        byStage?: Record<string, number>;
      }>(`/api/business/crm/customers${query ? `?${query}` : ''}`);
      set({
        customers: data.customers,
        crmStats: data.stats,
        odooStages: data.stages ?? get().odooStages,
        customersLoading: false,
      });
    } catch {
      set({ customersLoading: false });
    }
  },

  claimCustomer: async (id) => {
    try {
      const res = await api.post<{ customer: CrmCustomer }>(
        `/api/business/crm/customers/${id}/claim`,
      );
      set({
        customers: get().customers.map((c) => (c.id === id ? res.customer : c)),
      });
      return true;
    } catch {
      return false;
    }
  },

  releaseCustomer: async (id) => {
    try {
      const res = await api.post<{ customer: CrmCustomer }>(
        `/api/business/crm/customers/${id}/release`,
      );
      set({
        customers: get().customers.map((c) => (c.id === id ? res.customer : c)),
      });
      return true;
    } catch {
      return false;
    }
  },

  assignCustomer: async (id, userId) => {
    try {
      const res = await api.post<{ customer: CrmCustomer }>(
        `/api/business/crm/customers/${id}/assign`,
        { user_id: userId },
      );
      set({
        customers: get().customers.map((c) => (c.id === id ? res.customer : c)),
      });
      return true;
    } catch {
      return false;
    }
  },

  createCustomer: async (data) => {
    try {
      const res = await api.post<{ customer: CrmCustomer }>(
        '/api/business/crm/customers',
        data,
      );
      set({ customers: [res.customer, ...get().customers] });
      return res.customer;
    } catch {
      return null;
    }
  },

  updateCustomer: async (id, data) => {
    try {
      const res = await api.put<{ customer: CrmCustomer }>(
        `/api/business/crm/customers/${id}`,
        data,
      );
      set({
        customers: get().customers.map((c) => (c.id === id ? res.customer : c)),
      });
      return res.customer;
    } catch {
      return null;
    }
  },

  deleteCustomer: async (id) => {
    try {
      await api.delete(`/api/business/crm/customers/${id}`);
      set({ customers: get().customers.filter((c) => c.id !== id) });
      return true;
    } catch {
      return false;
    }
  },

  restoreCustomer: async (id) => {
    try {
      await api.post(`/api/business/crm/customers/${id}/restore`);
      // 回收站视图：恢复后从已删列表移除（主列表由 loadCustomers 重新拉取）
      set({ customers: get().customers.filter((c) => c.id !== id) });
      return true;
    } catch {
      return false;
    }
  },

  loadProjects: async (params) => {
    set({ projectsLoading: true });
    try {
      const qs = new URLSearchParams();
      if (params?.q) qs.set('q', params.q);
      if (params?.status) qs.set('status', params.status);
      const query = qs.toString();
      const data = await api.get<{ projects: BizProject[] }>(
        `/api/business/projects${query ? `?${query}` : ''}`,
      );
      set({ projects: data.projects, projectsLoading: false });
    } catch {
      set({ projectsLoading: false });
    }
  },

  createProject: async (data) => {
    try {
      const res = await api.post<{ project: BizProject }>(
        '/api/business/projects',
        data,
      );
      set({ projects: [res.project, ...get().projects] });
      return res.project;
    } catch {
      return null;
    }
  },

  updateProject: async (id, data) => {
    try {
      const res = await api.put<{ project: BizProject }>(
        `/api/business/projects/${id}`,
        data,
      );
      set({
        projects: get().projects.map((p) => (p.id === id ? res.project : p)),
      });
      return res.project;
    } catch {
      return null;
    }
  },

  deleteProject: async (id) => {
    try {
      await api.delete(`/api/business/projects/${id}`);
      set({ projects: get().projects.filter((p) => p.id !== id) });
      return true;
    } catch {
      return false;
    }
  },

  loadProposals: async (params) => {
    set({ proposalsLoading: true });
    try {
      const qs = new URLSearchParams();
      if (params?.q) qs.set('q', params.q);
      if (params?.industry) qs.set('industry', params.industry);
      const query = qs.toString();
      const data = await api.get<{ proposals: BizProposal[] }>(
        `/api/business/proposals${query ? `?${query}` : ''}`,
      );
      set({ proposals: data.proposals, proposalsLoading: false });
    } catch {
      set({ proposalsLoading: false });
    }
  },

  createProposal: async (data) => {
    try {
      const res = await api.post<{ proposal: BizProposal }>(
        '/api/business/proposals',
        data,
      );
      set({ proposals: [res.proposal, ...get().proposals] });
      return res.proposal;
    } catch {
      return null;
    }
  },

  updateProposal: async (id, data) => {
    try {
      const res = await api.put<{ proposal: BizProposal }>(
        `/api/business/proposals/${id}`,
        data,
      );
      set({
        proposals: get().proposals.map((p) => (p.id === id ? res.proposal : p)),
      });
      return res.proposal;
    } catch {
      return null;
    }
  },

  deleteProposal: async (id) => {
    try {
      await api.delete(`/api/business/proposals/${id}`);
      set({ proposals: get().proposals.filter((p) => p.id !== id) });
      return true;
    } catch {
      return false;
    }
  },

  loadDashboard: async (days = 30) => {
    set({ dashboardLoading: true });
    try {
      const data = await api.get<DashboardData>(
        `/api/business/dashboard?days=${days}`,
      );
      set({ dashboard: data, dashboardLoading: false });
    } catch {
      set({ dashboardLoading: false });
    }
  },

  seedDemo: async (force = false) => {
    try {
      const res = await api.post<{ message: string }>(
        `/api/business/seed-demo${force ? '?force=1' : ''}`,
      );
      return res.message;
    } catch {
      return '种子数据写入失败';
    }
  },

  loadOpenTodoCount: async () => {
    try {
      const data = await api.get<{ todos: BizTodo[] }>(
        '/api/business/todos?status=open',
      );
      set({ openTodoCount: data.todos.length });
    } catch {
      // 徽标计数失败保持旧值，不打扰主流程
    }
  },

  loadColleagues: async () => {
    try {
      const data = await api.get<{ colleagues: Colleague[] }>(
        '/api/business/colleagues',
      );
      set({ colleagues: data.colleagues });
    } catch {
      // 拉取失败保持旧值，派活下拉仍可用已缓存的名单
    }
  },

  loadTodos: async (params) => {
    set({ todosLoading: true });
    try {
      const qs = new URLSearchParams();
      if (params?.kind) qs.set('kind', params.kind);
      if (params?.status !== undefined) qs.set('status', params.status);
      if (params?.scope) qs.set('scope', params.scope);
      const query = qs.toString();
      const data = await api.get<{
        todos: BizTodo[];
        overdueIds: string[];
        scope: 'mine' | 'created' | 'all';
      }>(`/api/business/todos${query ? `?${query}` : ''}`);
      set({
        todos: data.todos,
        overdueTodoIds: data.overdueIds,
        todoScope: data.scope || 'mine',
        todosLoading: false,
      });
    } catch {
      set({ todosLoading: false });
    }
  },

  /**
   * 已办结列表。
   *
   * 后端 `GET /api/business/todos` 一次只认一个 status（`if (status) conds.push('status = ?')`），
   * 而本系统「已办结」有三种：待办勾完成 = done、审批通过 = approved、审批驳回 = rejected。
   * 所以并发拉三次再合并——**刻意不改后端口径**：改后端要重新构建 + 重启 happyclaw，
   * 重启会掐断所有在跑的会话；前端多两个并发请求就能把这件事办完。
   *
   * 与 loadTodos 的分工：这条只覆盖 todos（列表），不碰 openTodoCount（侧栏徽标另有来源），
   * 也不碰 overdueTodoIds（已办结不存在逾期）。
   */
  loadClosedTodos: async (params) => {
    set({ todosLoading: true });
    try {
      const scope = params?.scope;
      const results = await Promise.all(
        ['done', 'approved', 'rejected'].map((status) => {
          const qs = new URLSearchParams({ status });
          if (scope) qs.set('scope', scope);
          return api.get<{
            todos: BizTodo[];
            overdueIds: string[];
            scope: 'mine' | 'created' | 'all';
          }>(`/api/business/todos?${qs.toString()}`);
        }),
      );
      set({
        todos: results.flatMap((r) => r.todos),
        overdueTodoIds: [],
        todoScope: results[0]?.scope || 'mine',
        todosLoading: false,
      });
    } catch {
      set({ todosLoading: false });
    }
  },

  createTodo: async (data) => {
    try {
      const res = await api.post<{ todo: BizTodo }>(
        '/api/business/todos',
        data,
      );
      // 派出去的待办不进本人「与我相关」列表；非 mine 视图（我派出的/全员）重拉以带上归属装饰
      const scope = get().todoScope;
      if (scope !== 'mine' || data.assign_to) {
        void get().loadTodos({ scope });
      } else {
        set({ todos: [res.todo, ...get().todos] });
      }
      void get().loadOpenTodoCount();
      return res.todo;
    } catch {
      return null;
    }
  },

  updateTodo: async (id, data) => {
    try {
      const res = await api.put<{ todo: BizTodo }>(
        `/api/business/todos/${id}`,
        data,
      );
      set({ todos: get().todos.map((t) => (t.id === id ? res.todo : t)) });
      void get().loadOpenTodoCount();
      return res.todo;
    } catch {
      return null;
    }
  },

  approveTodo: async (id, action, remark) => {
    try {
      const res = await api.post<{ todo: BizTodo }>(
        `/api/business/todos/${id}/approve?action=${action}`,
        { remark: remark || '' },
      );
      set({ todos: get().todos.map((t) => (t.id === id ? res.todo : t)) });
      void get().loadOpenTodoCount();
      return res.todo;
    } catch {
      return null;
    }
  },

  deleteTodo: async (id) => {
    try {
      await api.delete(`/api/business/todos/${id}`);
      set({ todos: get().todos.filter((t) => t.id !== id) });
      void get().loadOpenTodoCount();
      return true;
    } catch {
      return false;
    }
  },
}));
