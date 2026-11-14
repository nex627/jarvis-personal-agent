/**
 * 三施智能底座（sanshi-base）· 业务层管理接口客户端。
 *
 * 分工（与智能层物理隔离，互不侵入）：
 *   - 智能层：happyclaw 引擎，走 /api/*（AI 工作台 / 自动化 / 数字员工），本文件不碰。
 *   - 业务层：三施底座 base-server，走 /admin/v1（管理面）+ /base-sdk/v1（SDK 面）。
 *
 * dev 时由 vite proxy 把 /admin/v1、/base-sdk/v1 转发到 base-server（默认 8787），
 * 见 vite.config.ts 的 BASE_API_PROXY_TARGET。
 */

import { api } from './client';

// ─── 底座会话（方案 A：登录一次，两边都活）────────────────────────────────
//
// 认证只做一次：happyclaw 引擎的 /api/auth/login。登录成功后由这里把
// 「引擎已认证的 username」兑换成底座会话（base_sid cookie），业务层
// /admin/v1 才有身份。
//
// 为什么不复用 ./client 的 api 客户端：它带全局 401 → 跳 /login 的逻辑，
// 而兑换失败时**绝不能把人踢出登录**（智能层还在正常工作）。所以这里用
// 裸 fetch，失败只返回结果让调用方决定要不要提示。

const BASE_ORG_ID = (import.meta.env.VITE_BASE_ORG_ID as string | undefined) || 'sanshi';
const BASE_EXCHANGE_KEY = import.meta.env.VITE_BASE_EXCHANGE_KEY as string | undefined;

export interface BaseSessionUser {
  user_id: string;
  username: string;
  role: string;
  team_id: string | null;
  avatar_id: string | null;
  org_id: string;
}

export interface BaseSessionResult {
  ok: boolean;
  /** 未配置 BASE_EXCHANGE_KEY 的 DEV 免签模式 */
  trust?: 'keyed' | 'dev-unkeyed';
  user?: BaseSessionUser;
  error?: { code: string; message: string };
}

export async function exchangeBaseSession(input: {
  username: string;
  org_id?: string | null;
  /** 引擎侧角色（admin/member/viewer）。底座据此判定「组织管理员」，见 sessionExchange */
  role?: string | null;
}): Promise<BaseSessionResult> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (BASE_EXCHANGE_KEY) headers['X-Base-Exchange-Key'] = BASE_EXCHANGE_KEY;

  try {
    const res = await fetch('/admin/v1/session', {
      method: 'POST',
      credentials: 'same-origin',
      headers,
      body: JSON.stringify({
        org_id: input.org_id || BASE_ORG_ID,
        username: input.username,
        role: input.role || undefined,
      }),
    });
    const data = (await res.json().catch(() => ({}))) as BaseSessionResult;
    if (!res.ok) {
      return {
        ok: false,
        error: data.error || { code: `http_${res.status}`, message: '底座会话兑换失败' },
      };
    }
    return data;
  } catch (err) {
    return {
      ok: false,
      error: { code: 'network_error', message: err instanceof Error ? err.message : '网络异常' },
    };
  }
}

export async function clearBaseSession(): Promise<void> {
  try {
    await fetch('/admin/v1/session/logout', {
      method: 'POST',
      credentials: 'same-origin',
      keepalive: true,
    });
  } catch {
    /* 登出失败不阻断：引擎侧会话已清，底座 cookie 下次会自然过期 */
  }
}

// ─── 概览 ────────────────────────────────────────────────────────────────

export interface AdminOverviewCounts {
  orgs: number;
  accounts: number;
  agents: number;
  products: number;
  tasks: number;
  ledger: number;
  balance: number;
}

export interface AdminOverview {
  ok: boolean;
  counts: AdminOverviewCounts;
  mode: string;
  model: {
    provider?: string;
    model?: string;
    breaker?: string;
    key_hint?: string;
    [k: string]: unknown;
  } | null;
}

// ─── 组织 / 账号 ─────────────────────────────────────────────────────────

export interface OrgRow {
  org_id: string;
  display_name: string | null;
  status: string;
  created_at: string;
}

export interface AccountRow {
  user_id: string;
  username: string;
  role: string;
  team_id: string | null;
  avatar_resource_id: string | null;
  is_active: number;
  register_status: string;
}

// ─── 积分（账本） ────────────────────────────────────────────────────────

export interface LedgerRow {
  id: number;
  ref_id: string;
  root_ref_id: string | null;
  charged_to: string;
  consumed_by: string;
  product_id: string | null;
  amount: number;
  kind: string;
  unit: string;
  qty: number;
  created_at: string;
}

// ─── 智能体 / 工具 / 产品（统一注册表） ──────────────────────────────────

export interface ResourceRow {
  id: string;
  org_id: string;
  type: string;
  product_id: string | null;
  owner_id: string;
  name: string;
  summary: string | null;
  endpoint: string | null;
  visibility: string;
  shared_with: string | null;
  price: number;
  status: string;
  created_at: string;
}

// ─── 跨组织派活 ──────────────────────────────────────────────────────────
//
// 设计（M4）：一条任务两列归属 —— org_id 是派发方，assignee_org_id 是承接方。
// 派发方走 /admin/v1/tasks（只看自己派出去的），承接方走 /admin/v1/tasks/inbound
// （只看派给自己的）。两边都看不到对方组织的其它任何数据。

export interface PeerOrg {
  org_id: string;
  display_name: string | null;
  pending: number;
}

export interface TaskRow {
  id: string;
  title: string;
  type: string;
  requester: string;
  assignee: string;
  avatar_id: string | null;
  status: string;
  flow_ref: string | null;
  updated_at: string;
  deadline: string | null;
  /** 承接方组织；null = 组织内任务 */
  assignee_org_id: string | null;
  assignee_org_name: string | null;
  result_note: string | null;
  dispatched_at: string | null;
  accepted_at: string | null;
}

export interface InboundTaskRow {
  id: string;
  title: string;
  type: string;
  status: string;
  deadline: string | null;
  result_note: string | null;
  from_org_id: string;
  from_org_name: string | null;
  requester: string;
  assignee: string;
  created_at: string;
  dispatched_at: string | null;
  accepted_at: string | null;
  updated_at: string;
}

export const baseAdmin = {
  overview: () => api.get<AdminOverview>('/admin/v1/overview'),

  listOrgs: () => api.get<{ ok: boolean; items: OrgRow[] }>('/admin/v1/orgs'),
  createOrg: (input: { org_id: string; display_name?: string }) =>
    api.post<{ ok: boolean; org_id: string; status: string; admin_user_id: string }>(
      '/admin/v1/orgs',
      input,
    ),

  listAccounts: () =>
    api.get<{ ok: boolean; items: AccountRow[] }>('/admin/v1/accounts'),
  createAccount: (input: {
    username: string;
    role?: string;
    team_id?: string | null;
    org_id?: string;
  }) => api.post<{ ok: boolean }>('/admin/v1/accounts', input),
  updateAccount: (
    userId: string,
    patch: { role?: string; team_id?: string | null; is_active?: boolean },
  ) =>
    api.patch<{ ok: boolean; account: AccountRow }>(
      `/admin/v1/accounts/${encodeURIComponent(userId)}`,
      patch,
    ),

  listLedger: () =>
    api.get<{ ok: boolean; items: LedgerRow[] }>('/admin/v1/ledger'),

  // ─── 跨组织派活（M4） ──────────────────────────────────────────────────
  listTasks: () => api.get<{ ok: boolean; items: TaskRow[] }>('/admin/v1/tasks'),
  listPeerOrgs: () =>
    api.get<{ ok: boolean; items: PeerOrg[] }>('/admin/v1/peer-orgs'),
  listInboundTasks: () =>
    api.get<{ ok: boolean; items: InboundTaskRow[] }>('/admin/v1/tasks/inbound'),
  dispatchTask: (input: {
    to_org_id: string;
    title: string;
    type?: string;
    deadline?: string | null;
  }) =>
    api.post<{ ok: boolean; id: string; to_org_name: string; status: string }>(
      '/admin/v1/tasks/dispatch',
      input,
    ),
  acceptTask: (id: string) =>
    api.post<{ ok: boolean; id: string; status: string }>(
      `/admin/v1/tasks/${encodeURIComponent(id)}/accept`,
      {},
    ),
  deliverTask: (id: string, note: string) =>
    api.post<{ ok: boolean; id: string; status: string }>(
      `/admin/v1/tasks/${encodeURIComponent(id)}/deliver`,
      { note },
    ),
  rejectTask: (id: string, note: string) =>
    api.post<{ ok: boolean; id: string; status: string }>(
      `/admin/v1/tasks/${encodeURIComponent(id)}/reject`,
      { note },
    ),

  listModelCalls: () =>
    api.get<{ ok: boolean; items: Array<Record<string, unknown>> }>(
      '/admin/v1/model-calls',
    ),

  listResources: (type?: string) =>
    api.get<{ ok: boolean; items: ResourceRow[] }>(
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
    api.post<{ ok: boolean; id: string; status: string }>(
      '/base-sdk/v1/register',
      input,
    ),
  invokeAgent: (id: string, input: string, refId?: string) =>
    api.post<Record<string, unknown>>(
      `/base-sdk/v1/agent/${encodeURIComponent(id)}`,
      { input, ref_id: refId },
    ),
};
