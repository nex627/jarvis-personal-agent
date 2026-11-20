/**
 * 应用角色 / 主体映射接口客户端（66 号 §13.5）
 *
 * 与 api/orgs.ts 同一条边界：这是「组织管理员在配自己组织的事」，
 * 所以每个请求都带 X-Base-Org，服务端按成员关系重算管理员身份 ——
 * 前端传什么都不构成越权。
 *
 * 错误形状是工厂那套 envelope（{ error: { code, message, retryable, trace_id } }），
 * 这里统一收敛成 PermApiError，页面只读 message 与 code。
 */
import { withBasePath } from '../utils/url';
import { getActiveOrg } from './activeOrg';

export type BindStatus = 'bound' | 'unmapped';
export type MatchedBy = 'email' | 'username' | 'manual';

export interface OdooBinding {
  user_id: string;
  username: string;
  role: string;
  email: string | null;
  member_status: string;
  is_active: number;
  status: BindStatus;
  odoo_uid: number | null;
  odoo_login: string | null;
  matched_by: MatchedBy | null;
  mapped_at: string | null;
}

export interface OdooMapResult {
  org_id: string;
  items: OdooBinding[];
  stats: { total: number; bound: number; unmapped: number };
}

export interface OdooCandidate {
  odoo_uid: number;
  login: string;
  name: string;
  email: string | null;
  bound_to: string | null;
}

export interface AutoMatchResult {
  matched: Array<{ user_id: string; odoo_uid: number; odoo_login: string; matched_by: MatchedBy }>;
  skipped_manual: string[];
  unmatched: string[];
  conflicts: Array<{ user_id: string; odoo_uid: number; odoo_login: string; held_by: string }>;
}

export interface PermApiError {
  status: number;
  code?: string;
  message: string;
}

// ── 应用角色（66 号 §十四）──────────────────────────────────────────────
// 这一层只有"谁是什么角色、看多大范围"；身份对应由服务端自动完成，
// 前端不出现账号选择器（用户 11-18 14:41 的口径）。
export type Scope = 'self' | 'team' | 'all';

export interface PolicyRole {
  key: string;
  label: string;
  caps: string[];
  scope: Scope;
}

export interface AppPolicy {
  app_key: string;
  version: number;
  object: string;
  objects: Record<string, { label?: string; actions: string[] }>;
  roles: PolicyRole[];
  defaultRole: string | null;
  scopeRules: Record<string, { grantableBy: string[]; reason: string }> | null;
}

export interface PermMember {
  user_id: string;
  username: string;
  org_role: string;
  email: string | null;
  /** 业务系统身份是否已就绪；未就绪时 code 说明缺什么，而不是"没有权限" */
  identity: {
    ready: boolean;
    code: 'NO_EMAIL' | 'NO_MATCH' | null;
    odoo_login: string | null;
    matched_by: string | null;
  };
  roles: string[];
  teams: string[];
  scope_override: 'all' | null;
}

export interface PermMembersResult {
  ok: true;
  app_key: string;
  policy: AppPolicy;
  items: PermMember[];
  stats: { total: number; identified: number; granted: number };
}

export interface MyPerm {
  ok: true;
  app_key: string;
  actions: Record<string, boolean>;
  scope: Scope;
  roles: string[];
  scopeNote: string | null;
}

const P = '/base-sdk/v1/app/perm';

/**
 * 组织业务域绑定（73 号 W3.1）。
 * 不在 /app/perm 下：它不是"授权"，是"这组织的数据属于谁"，
 * 所以单独一个路径，也单独一个类型 —— 免得有人把它当权限字段去读写。
 */
export interface OrgScopeCompany { id: number; name: string | null; source: string }
export interface OrgScopeResult {
  ok: true;
  org_id: string;
  bound: boolean;
  companies: OrgScopeCompany[];
  code: string | null;
  stale?: number[];
  live?: { id: number; name: string }[];
}

export async function fetchOrgScope(orgId: string): Promise<OrgScopeResult> {
  const headers: Record<string, string> = {};
  const org = getActiveOrg();
  if (org) headers['X-Base-Org'] = org;
  const res = await fetch(
    // verify=1：顺带向业务系统核对公司名与"是否已被删"，只在展示时做，不批量刷
    withBasePath(`/base-sdk/v1/app/org-scope?org_id=${encodeURIComponent(orgId)}&verify=1`),
    { credentials: 'include', headers },
  );
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const env = (data?.error || {}) as { code?: string; message?: string };
    throw { status: res.status, code: env.code, message: env.message || '请求失败' } as PermApiError;
  }
  return data as unknown as OrgScopeResult;
}

async function permFetch<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(options.headers as Record<string, string> | undefined),
  };
  const org = getActiveOrg();
  if (org) headers['X-Base-Org'] = org;

  let res: Response;
  try {
    res = await fetch(withBasePath(P + path), { credentials: 'include', ...options, headers });
  } catch (err) {
    throw { status: 0, message: err instanceof Error ? err.message : '网络异常' } as PermApiError;
  }
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const env = (data?.error || {}) as { code?: string; message?: string };
    throw {
      status: res.status,
      code: env.code,
      message: env.message || '请求失败',
    } as PermApiError;
  }
  return data as T;
}

export const permApi = {
  async odooMap(orgId: string): Promise<OdooMapResult> {
    const r = await permFetch<OdooMapResult>(`/odoo-map?org_id=${encodeURIComponent(orgId)}`);
    return r;
  },

  async candidates(orgId: string, q = ''): Promise<OdooCandidate[]> {
    const r = await permFetch<{ items: OdooCandidate[] }>(
      `/odoo-candidates?org_id=${encodeURIComponent(orgId)}&q=${encodeURIComponent(q)}`,
    );
    return r.items;
  },

  async auto(orgId: string, byUsername = false): Promise<AutoMatchResult> {
    return permFetch<AutoMatchResult>('/odoo-auto', {
      method: 'POST',
      body: JSON.stringify({ org_id: orgId, by_username: byUsername }),
    });
  },

  async bind(orgId: string, userId: string, odooUid: number): Promise<void> {
    await permFetch('/odoo-bind', {
      method: 'POST',
      body: JSON.stringify({ org_id: orgId, user_id: userId, odoo_uid: odooUid }),
    });
  },

  async unbind(orgId: string, userId: string): Promise<void> {
    await permFetch('/odoo-unbind', {
      method: 'POST',
      body: JSON.stringify({ org_id: orgId, user_id: userId }),
    });
  },

  async setEmail(orgId: string, userId: string, email: string): Promise<void> {
    await permFetch('/member-email', {
      method: 'POST',
      body: JSON.stringify({ org_id: orgId, user_id: userId, email }),
    });
  },

  // ── 应用角色（授予）。teams 传纯数字 id，引用格式（crm.team:1）由服务端按
  //    connector.scope.teamSource 拼 —— 前端不该知道厂商表名。
  async policy(appKey: string): Promise<AppPolicy & { ok: true }> {
    return permFetch<AppPolicy & { ok: true }>(`/policy?app_key=${encodeURIComponent(appKey)}`);
  },

  async members(orgId: string, appKey: string): Promise<PermMembersResult> {
    return permFetch<PermMembersResult>(
      `/members?org_id=${encodeURIComponent(orgId)}&app_key=${encodeURIComponent(appKey)}`,
    );
  },

  async grant(orgId: string, appKey: string, userId: string, roleKeys: string[], teamIds: string[]): Promise<void> {
    await permFetch('/grant', {
      method: 'POST',
      body: JSON.stringify({ org_id: orgId, app_key: appKey, user_id: userId, role_keys: roleKeys, teams: teamIds }),
    });
  },

  async override(orgId: string, appKey: string, userId: string, granted: boolean, reason: string): Promise<void> {
    await permFetch('/override', {
      method: 'POST',
      body: JSON.stringify({ org_id: orgId, app_key: appKey, user_id: userId, granted, reason }),
    });
  },

  async me(appKey: string, orgId?: string): Promise<MyPerm> {
    const q = new URLSearchParams({ app_key: appKey });
    if (orgId) q.set('org_id', orgId);
    return permFetch<MyPerm>(`/me?${q.toString()}`);
  },
};
