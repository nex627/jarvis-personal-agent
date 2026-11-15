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
};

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
