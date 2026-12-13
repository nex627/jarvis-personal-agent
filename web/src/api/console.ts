/**
 * 管理接口客户端（业务层 /admin/v1 + 后台身份域 /console/v1）。
 *
 * ── 2026-11-14 第二轮：三个身份层级，一个业务管理面 ────────────────────
 *   · 平台运营   console 账号（role=platform）→ 后台壳 /console，可跨组织
 *   · 组织管理员 前台账号（引擎 role=admin）  → 前台壳 /org，只限本组织
 *   · 普通成员   前台账号（role=member）      → 无法访问 /admin/v1（403）
 *
 * 所以这份客户端被**两个壳共用**：/console 里带 X-Console-Org 表示"平台
 * 视角切到哪个组织"，前台的 /org 里这个头无意义（服务端只认 console
 * 会话的它）。401 也按当前所在的壳决定跳哪个登录页 —— 后台是另一套账号，
 * 不能把前台的人踢到 /console/login 去。
 *
 * 与 `api/base.ts` 的分工仍是清楚的：
 *   · base.ts  只负责"把引擎已登录的 username 兑换成 base_sid"（/base-sdk/v1 计量面）
 *   · console.ts 负责业务管理读写的全部端点
 */

import { replaceInApp, stripBasePath, withBasePath } from '../utils/url';
import { getActiveOrg } from './activeOrg';
import type {
  AccountRow,
  AdminOverview,
  InboundTaskRow,
  LedgerRow,
  OrgRow,
  PeerOrg,
  ResourceRow,
  TaskRow,
} from './base';

export type {
  AccountRow,
  AdminOverview,
  InboundTaskRow,
  LedgerRow,
  OrgRow,
  PeerOrg,
  ResourceRow,
  TaskRow,
};

// ─── 当前组织（平台账号跨组织视角的唯一开关）─────────────────────────────
const ORG_KEY = 'sanshi.console.org';

export function getConsoleOrg(): string {
  try {
    return localStorage.getItem(ORG_KEY) || '';
  } catch {
    return '';
  }
}

export function setConsoleOrg(orgId: string | null): void {
  try {
    if (orgId) localStorage.setItem(ORG_KEY, orgId);
    else localStorage.removeItem(ORG_KEY);
  } catch {
    /* 隐私模式下 localStorage 不可写：退回「不带头」，后端用会话里记住的组织 */
  }
}

export interface ApiError {
  status: number;
  message: string;
  body?: Record<string, unknown>;
}

interface ConsoleFetchOptions extends RequestInit {
  /** 401 时是否自动跳后台登录页（登录接口本身要关掉） */
  redirectOn401?: boolean;
}

export async function consoleFetch<T>(
  path: string,
  options: ConsoleFetchOptions = {},
): Promise<T> {
  const { redirectOn401 = true, headers: rawHeaders, ...rest } = options;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(rawHeaders as Record<string, string> | undefined),
  };
  const org = getConsoleOrg();
  if (org) headers['X-Console-Org'] = org;
  // 前台切组（组织像群组之后）：/admin/v1 要按「我当前站在哪个组」重算角色。
  // 后台会话不认这个头（服务端只认 X-Console-Org），所以带上也不越权。
  const activeOrg = getActiveOrg();
  if (activeOrg) headers['X-Base-Org'] = activeOrg;

  let res: Response;
  try {
    res = await fetch(withBasePath(path), {
      credentials: 'include',
      ...rest,
      headers,
    });
  } catch (err) {
    throw {
      status: 0,
      message: err instanceof Error ? err.message : '网络异常',
    } as ApiError;
  }

  if (res.status === 401) {
    if (redirectOn401) {
      // 同一个客户端现在服务两个壳（2026-11-14 第二轮）：
      //   · /console/*  平台运营端 → 401 回 /console/login
      //   · 其他地方（前台的 /org/*）→ 不能把人踢到后台登录页，那是另一套账号；
      //     留在原页由调用方提示「未授权」即可。
      const current = stripBasePath(window.location.pathname);
      if (current.startsWith('/console')) replaceInApp('/console/login');
    }
    throw { status: 401, message: '未登录或会话已过期' } as ApiError;
  }

  const ct = res.headers.get('content-type') || '';
  const data = ct.includes('application/json')
    ? await res.json().catch(() => ({}))
    : {};
  if (!res.ok) {
    const body = data as Record<string, unknown>;
    throw {
      status: res.status,
      message:
        (body?.reason as string) ||
        (body?.error as string) ||
        res.statusText ||
        '请求失败',
      body,
    } as ApiError;
  }
  return data as T;
}

// ─── 后台身份 ────────────────────────────────────────────────────────────
export type ConsoleRole = 'platform' | 'org_admin';

export interface ConsoleAccount {
  id: string;
  username: string;
  display_name: string | null;
  role: ConsoleRole;
  org_scope: string | null;
}

export interface ConsoleOrg {
  org_id: string;
  display_name: string | null;
}

export interface ConsoleMe {
  ok: boolean;
  account: ConsoleAccount;
  orgs: ConsoleOrg[];
  current_org: string | null;
}

export interface ConsoleOperatorRow {
  id: string;
  username: string;
  display_name: string | null;
  role: ConsoleRole;
  org_scope: string | null;
  status: 'active' | 'disabled';
  created_at: string;
  last_login_at: string | null;
}

export interface PlatformOverview {
  ok: boolean;
  scope: string;
  counts: {
    orgs: number;
    accounts: number;
    resources: number;
    tasks: number;
    credits: number;
    console_accounts: number;
    model_calls: number;
  };
  orgs: Array<{
    org_id: string;
    display_name: string | null;
    status: string;
    created_at: string;
    accounts: number;
    resources: number;
    tasks: number;
    credits: number;
  }>;
}

export const consoleAuthApi = {
  login: (username: string, password: string) =>
    consoleFetch<ConsoleMe>('/console/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
      redirectOn401: false,
    }),
  logout: () =>
    consoleFetch<{ ok: boolean }>('/console/v1/auth/logout', {
      method: 'POST',
      redirectOn401: false,
    }),
  me: () =>
    consoleFetch<ConsoleMe>('/console/v1/auth/me', { redirectOn401: false }),
  changePassword: (current_password: string, new_password: string) =>
    consoleFetch<{ ok: boolean }>('/console/v1/auth/password', {
      method: 'POST',
      body: JSON.stringify({ current_password, new_password }),
    }),
};

/** 后台账号（能进管理端的人）—— 只有平台运营能管。 */
export const consoleOperators = {
  list: () =>
    consoleFetch<{ ok: boolean; items: ConsoleOperatorRow[] }>(
      '/console/v1/accounts',
    ),
  create: (input: {
    username: string;
    password: string;
    display_name?: string;
    role: ConsoleRole;
    org_scope?: string | null;
  }) =>
    consoleFetch<{ ok: boolean; id: string }>('/console/v1/accounts', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  patch: (id: string, patch: { password?: string; status?: string; display_name?: string }) =>
    consoleFetch<{ ok: boolean }>(
      `/console/v1/accounts/${encodeURIComponent(id)}`,
      { method: 'PATCH', body: JSON.stringify(patch) },
    ),
};

// ─── 平台治理：组织（群组）审核 / 解散 ─────────────────────────────────
//
// 2026-11-14 第三轮：组织像群组 —— 用户自己建，平台只做两件治理动作。
// 所以后台这一页不是「开组织」的表单，而是「审批队列 + 解散」。
export interface ConsoleOrgRow {
  org_id: string;
  display_name: string | null;
  status: string;
  created_at: string;
  join_policy: 'open' | 'apply' | 'invite';
  review_status: 'pending' | 'approved' | 'rejected';
  created_by: string | null;
  review_note: string | null;
  dissolved_at: string | null;
  dissolve_reason: string | null;
  members: number;
}

export const consoleOrgs = {
  list: () =>
    consoleFetch<{ ok: boolean; items: ConsoleOrgRow[] }>('/console/v1/orgs'),
  review: (orgId: string, decision: 'approve' | 'reject', note?: string) =>
    consoleFetch<{ ok: boolean }>(
      `/console/v1/orgs/${encodeURIComponent(orgId)}/review`,
      { method: 'POST', body: JSON.stringify({ decision, note }) },
    ),
  dissolve: (orgId: string, reason: string) =>
    consoleFetch<{ ok: boolean }>(
      `/console/v1/orgs/${encodeURIComponent(orgId)}/dissolve`,
      { method: 'POST', body: JSON.stringify({ reason }) },
    ),
};

// ─── 业务管理（/admin/v1 + /base-sdk/v1）────────────────────────────────
export const consoleAdmin = {
  overview: () => consoleFetch<AdminOverview>('/admin/v1/overview'),
  platformOverview: () => consoleFetch<PlatformOverview>('/console/v1/overview'),

  listOrgs: () => consoleFetch<{ ok: boolean; items: OrgRow[] }>('/admin/v1/orgs'),
  createOrg: (input: { org_id: string; display_name?: string }) =>
    consoleFetch<{ ok: boolean; org_id: string; status: string; admin_user_id: string }>(
      '/admin/v1/orgs',
      { method: 'POST', body: JSON.stringify(input) },
    ),

  listAccounts: () =>
    consoleFetch<{ ok: boolean; items: AccountRow[] }>('/admin/v1/accounts'),
  createAccount: (input: {
    username: string;
    role?: string;
    team_id?: string | null;
    org_id?: string;
  }) =>
    consoleFetch<{ ok: boolean }>('/admin/v1/accounts', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  updateAccount: (
    userId: string,
    patch: { role?: string; team_id?: string | null; is_active?: boolean },
  ) =>
    consoleFetch<{ ok: boolean; account: AccountRow }>(
      `/admin/v1/accounts/${encodeURIComponent(userId)}`,
      { method: 'PATCH', body: JSON.stringify(patch) },
    ),

  listLedger: () =>
    consoleFetch<{ ok: boolean; items: LedgerRow[] }>('/admin/v1/ledger'),

  listTasks: () => consoleFetch<{ ok: boolean; items: TaskRow[] }>('/admin/v1/tasks'),
  listPeerOrgs: () =>
    consoleFetch<{ ok: boolean; items: PeerOrg[] }>('/admin/v1/peer-orgs'),
  listInboundTasks: () =>
    consoleFetch<{ ok: boolean; items: InboundTaskRow[] }>('/admin/v1/tasks/inbound'),
  dispatchTask: (input: {
    to_org_id: string;
    title: string;
    type?: string;
    deadline?: string | null;
  }) =>
    consoleFetch<{ ok: boolean; id: string; to_org_name: string; status: string }>(
      '/admin/v1/tasks/dispatch',
      { method: 'POST', body: JSON.stringify(input) },
    ),
  acceptTask: (id: string) =>
    consoleFetch<{ ok: boolean; id: string; status: string }>(
      `/admin/v1/tasks/${encodeURIComponent(id)}/accept`,
      { method: 'POST', body: '{}' },
    ),
  deliverTask: (id: string, note: string) =>
    consoleFetch<{ ok: boolean; id: string; status: string }>(
      `/admin/v1/tasks/${encodeURIComponent(id)}/deliver`,
      { method: 'POST', body: JSON.stringify({ note }) },
    ),
  rejectTask: (id: string, note: string) =>
    consoleFetch<{ ok: boolean; id: string; status: string }>(
      `/admin/v1/tasks/${encodeURIComponent(id)}/reject`,
      { method: 'POST', body: JSON.stringify({ note }) },
    ),

  listModelCalls: () =>
    consoleFetch<{ ok: boolean; items: Array<Record<string, unknown>> }>(
      '/admin/v1/model-calls',
    ),

  listResources: (type?: string) =>
    consoleFetch<{ ok: boolean; items: ResourceRow[] }>(
      `/base-sdk/v1/resources${type ? `?type=${encodeURIComponent(type)}` : ''}`,
    ),
  registerResource: (input: {
    type: string;
    name: string;
    product_id?: string | null;
    visibility?: string;
    price?: number;
    summary?: string;
    endpoint?: string;
  }) =>
    consoleFetch<{ ok: boolean; id: string; status: string }>(
      '/base-sdk/v1/register',
      { method: 'POST', body: JSON.stringify(input) },
    ),
  invokeAgent: (id: string, input: string, refId?: string) =>
    consoleFetch<Record<string, unknown>>(
      `/base-sdk/v1/agent/${encodeURIComponent(id)}`,
      { method: 'POST', body: JSON.stringify({ input, ref_id: refId }) },
    ),

  // ── 应用市场（93 号 §二 · 2026-11-19 15:42）──────────────────────────
  // 平台 = 智能应用市场，只负责两件事：上架、记账。
  //   · 应用不归属组织，归属是账号（owner_user_id）
  //   · 能不能用由 org_app_enables 决定（平台开启 / 组织申请）
  // 注意：这里管 apps 表的外接应用；/app/factory/apps 管 app_registry 的内部配方应用。

  /** 平台视角：全部应用。mine=true 只看我维护的。 */
  listConnectedApps: (mine = false) =>
    consoleFetch<{ ok: boolean; items: ConnectedApp[]; scope: string }>(
      `/admin/v1/apps${mine ? '?mine=1' : ''}`,
    ),
  createConnectedApp: (input: {
    name: string;
    slug: string;
    summary?: string;
    entry_url?: string;
    origin_allow?: string[];
    kind?: 'external' | 'internal';
  }) =>
    consoleFetch<{ ok: boolean; app: ConnectedApp; app_secret: string; note: string }>(
      '/admin/v1/apps',
      { method: 'POST', body: JSON.stringify(input) },
    ),
  rotateConnectedAppSecret: (id: string) =>
    consoleFetch<{ ok: boolean; app_secret: string; note: string }>(
      `/admin/v1/apps/${encodeURIComponent(id)}/secret`,
      { method: 'POST', body: '{}' },
    ),
  /**
   * 改资料（93 号 §四①′）：只传要改的字段，其余保持原样。
   * 刻意用 PATCH —— 用 PUT 的话，界面上没动的字段会被当成"要清空"。
   */
  updateConnectedApp: (
    id: string,
    patch: { name?: string; entry_url?: string | null; origin_allow?: string[] },
  ) =>
    consoleFetch<{ ok: boolean; app: ConnectedApp; note: string }>(
      `/admin/v1/apps/${encodeURIComponent(id)}`,
      { method: 'PATCH', body: JSON.stringify(patch) },
    ),
  suspendConnectedApp: (id: string) =>
    consoleFetch<{ ok: boolean; id: string; status: string }>(
      `/admin/v1/apps/${encodeURIComponent(id)}/suspend`,
      { method: 'POST', body: '{}' },
    ),
  /** 转交维护人：账号离职/团队变更，应用与密钥都不动。 */
  transferConnectedAppOwner: (id: string, ownerUserId: string | null) =>
    consoleFetch<{ ok: boolean; app: ConnectedApp }>(
      `/admin/v1/apps/${encodeURIComponent(id)}/owner`,
      { method: 'POST', body: JSON.stringify({ owner_user_id: ownerUserId }) },
    ),

  /** 这个应用开了哪些组织。 */
  listConnectedAppEnables: (id: string) =>
    consoleFetch<{ ok: boolean; items: AppEnable[] }>(
      `/admin/v1/apps/${encodeURIComponent(id)}/enables`,
    ),
  /** 平台开启 / 收回：status = active | revoked。 */
  setConnectedAppEnable: (
    id: string,
    input: { org_id: string; status: 'active' | 'revoked'; note?: string },
  ) =>
    consoleFetch<{ ok: boolean; enable: AppEnable }>(
      `/admin/v1/apps/${encodeURIComponent(id)}/enables`,
      { method: 'POST', body: JSON.stringify(input) },
    ),

  /** 组织视角：市场目录 + 本组织的启用状态（none/pending/active/revoked）。 */
  listAppMarket: () =>
    consoleFetch<{ ok: boolean; items: MarketApp[]; org_id: string }>('/admin/v1/market'),
  /** 219 §9.10：普通成员可读的本组织应用入口（只含 active + 有 entry_url）。 */
  listMyApps: () =>
    consoleFetch<{ ok: boolean; items: MarketApp[] }>('/base-sdk/v1/my/apps'),
  /** 组织发起启用申请，等平台审批。 */
  requestAppEnable: (slug: string, note?: string) =>
    consoleFetch<{ ok: boolean; enable: AppEnable; note: string }>(
      `/admin/v1/market/${encodeURIComponent(slug)}/request`,
      { method: 'POST', body: JSON.stringify({ note }) },
    ),
};

/** 外接智能应用（apps 表）——与内部配方应用（app_registry）区分。 */
export interface ConnectedApp {
  id: string;
  /** 遗留列：创建时所属组织，不参与任何判定，别拿它做隔离。 */
  org_id?: string;
  /** 归属：维护人账号。平台保留所有权，可转交。 */
  owner_user_id?: string | null;
  slug: string;
  name: string;
  summary?: string;
  kind?: 'external' | 'internal';
  entry_url?: string | null;
  origin_allow?: string[];
  status?: string;
  product_id?: string;
  /** 已开启该应用的组织数（列表接口带出，免逐个展开）。 */
  enabled_orgs?: number;
}

/** 组织启用关系的一行。 */
export interface AppEnable {
  org_id: string;
  app_id: string;
  status: 'pending' | 'active' | 'revoked';
  requested_by?: string | null;
  requested_at?: string | null;
  enabled_by?: string | null;
  enabled_at?: string | null;
  revoked_by?: string | null;
  revoked_at?: string | null;
  note?: string | null;
  slug?: string;
  name?: string;
}

/** 组织视角的市场目录行。 */
export interface MarketApp {
  id: string;
  slug: string;
  name: string;
  kind?: string;
  entry_url?: string | null;
  owner_user_id?: string | null;
  enable_status: 'none' | 'pending' | 'active' | 'revoked';
  requested_at?: string | null;
  enabled_at?: string | null;
}

/** 兼容旧页面的命名（pages/admin/* 原样复用，只换 import 来源）。 */
export const baseAdmin = consoleAdmin;

// ─── 平台注册表（31 号 B 节）─────────────────────────────────────────────
//
// 端点在 28 §二 已定稿，本批只补消费方。三个视图都是「平台视角」：
//   · capabilities / services 走 /console/v1，用 full=true 的全平台视图
//   · apps/reviews 带 schema 标记（迁移是否已 apply）
// 后台账号不能代客户登记能力/服务（服务端 console_readonly 403），
// 所以这里**只有只读列表 + 两个治理动作**，没有任何 create/upsert 方法。

export interface ConsoleCapabilityRow {
  subject_id: string;
  kind: string;
  tags: string[];
  does: string | null;
  does_not: string | null;
  scope: string;
  available: number | boolean;
  cost_hint: string | null;
  /** 仅后台 full 视图返回 */
  input_schema: Record<string, unknown> | null;
  org_id: string | null;
  owner_id: string | null;
}

export interface ConsoleServiceRow {
  id: string;
  name: string;
  org_id: string | null;
  status: string | null;
  visibility: string | null;
  endpoint: string | null;
  credential_ref: string | null;
  tenant_key: string | null;
  [key: string]: unknown;
}

export interface ConsoleAppReviewRow {
  id: string;
  org_id: string;
  name: string;
  slug: string;
  status: string;
  visibility: string | null;
  created_at: string;
}

export interface ConsoleReviewSchema {
  visibility_platform: boolean;
  app_status_machine: boolean;
}

export const consoleRegistry = {
  capabilities: () =>
    consoleFetch<{ ok: boolean; items: ConsoleCapabilityRow[] }>(
      '/console/v1/capabilities',
    ),
  disableCapability: (id: string, kind = 'agent') =>
    consoleFetch<{ ok: boolean } & Record<string, unknown>>(
      `/console/v1/capabilities/${encodeURIComponent(id)}/disable?kind=${encodeURIComponent(kind)}`,
      { method: 'POST', body: '{}' },
    ),
  services: () =>
    consoleFetch<{ ok: boolean; items: ConsoleServiceRow[] }>(
      '/console/v1/services',
    ),
  reviews: () =>
    consoleFetch<{
      ok: boolean;
      items: ConsoleAppReviewRow[];
      schema: ConsoleReviewSchema;
    }>('/console/v1/apps/reviews'),
  reviewApp: (id: string, decision: 'approve' | 'reject', note: string) =>
    consoleFetch<{ ok: boolean; app_id: string; status: string }>(
      `/console/v1/apps/${encodeURIComponent(id)}/review`,
      { method: 'POST', body: JSON.stringify({ decision, note }) },
    ),
};
