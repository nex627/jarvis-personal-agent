/**
 * 组织（群组）接口客户端 · /base-sdk/v1/orgs*
 *
 * 与 api/console.ts 的分工：
 *   · console.ts  管理面（/admin/v1 + /console/v1），要有底座会话或后台会话；
 *   · 这个文件    「人与组织的关系」—— 建组、加入、申请、成员、邀请码。
 *                它对**任何已登录用户**开放（包括还没有组织的人），
 *                因为「自由创建、加入」的前提就是不能要求你先是个管理员。
 *
 * 每个请求都带 X-Base-Org（当前所在组织）。服务端按成员关系重算角色，
 * 前端传什么都不构成越权。
 */
import { withBasePath } from '../utils/url';
import { getActiveOrg } from './activeOrg';

export type OrgRole = 'owner' | 'admin' | 'member' | 'viewer';
export type JoinPolicy = 'open' | 'apply' | 'invite';
export type ReviewStatus = 'pending' | 'approved' | 'rejected';

export interface MyOrg {
  org_id: string;
  display_name: string | null;
  description: string | null;
  org_status: string;
  join_policy: JoinPolicy;
  review_status: ReviewStatus;
  role: OrgRole;
  member_status: string;
  joined_at: string | null;
  is_admin: boolean;
}

export interface OrgMember {
  user_id: string;
  username: string;
  role: OrgRole;
  status: string;
  invited_by: string | null;
  is_active: number;
  joined_at: string | null;
}

export interface OrgInvite {
  code: string;
  role: OrgRole;
  max_uses: number;
  used: number;
  expires_at: string | null;
  revoked: number;
  created_by: string | null;
  created_at: string;
}

export interface JoinRequest {
  id: string;
  org_id: string;
  user_id: string;
  username: string;
  note: string | null;
  status: string;
  created_at: string;
}

export interface OrgDetail {
  org_id: string;
  display_name: string | null;
  description: string | null;
  status: string;
  join_policy: JoinPolicy;
  review_status: ReviewStatus;
  created_by: string | null;
  review_note: string | null;
  dissolved_at: string | null;
  dissolve_reason: string | null;
  created_at: string;
}

export interface OrgApiError {
  status: number;
  code?: string;
  message: string;
}

async function orgFetch<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(options.headers as Record<string, string> | undefined),
  };
  const org = getActiveOrg();
  if (org) headers['X-Base-Org'] = org;

  let res: Response;
  try {
    res = await fetch(withBasePath(path), { credentials: 'include', ...options, headers });
  } catch (err) {
    throw {
      status: 0,
      message: err instanceof Error ? err.message : '网络异常',
    } as OrgApiError;
  }
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    throw {
      status: res.status,
      code: data?.code as string | undefined,
      message: (data?.reason as string) || (data?.error as string) || '请求失败',
    } as OrgApiError;
  }
  return data as T;
}

const P = '/base-sdk/v1';

export const orgsApi = {
  async mine(): Promise<MyOrg[]> {
    const r = await orgFetch<{ items: MyOrg[] }>(`${P}/my-orgs`);
    return r.items;
  },

  async create(input: {
    org_id?: string;
    display_name: string;
    description?: string;
    join_policy?: JoinPolicy;
  }): Promise<{ org: OrgDetail; role: string }> {
    return orgFetch(`${P}/orgs`, { method: 'POST', body: JSON.stringify(input) });
  },

  async join(code: string): Promise<{ org_id: string; role: OrgRole }> {
    return orgFetch(`${P}/orgs/join`, { method: 'POST', body: JSON.stringify({ code }) });
  },

  async apply(orgId: string, note?: string): Promise<{ pending?: boolean; joined?: boolean }> {
    return orgFetch(`${P}/orgs/${encodeURIComponent(orgId)}/apply`, {
      method: 'POST',
      body: JSON.stringify({ note }),
    });
  },

  async leave(orgId: string): Promise<void> {
    await orgFetch(`${P}/orgs/${encodeURIComponent(orgId)}/leave`, { method: 'POST' });
  },

  async detail(orgId: string): Promise<{ org: OrgDetail; me: { role: OrgRole; status: string } }> {
    return orgFetch(`${P}/orgs/${encodeURIComponent(orgId)}`);
  },

  async update(
    orgId: string,
    patch: { display_name?: string; description?: string; join_policy?: JoinPolicy },
  ): Promise<{ org: OrgDetail }> {
    return orgFetch(`${P}/orgs/${encodeURIComponent(orgId)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  },

  async members(orgId: string): Promise<OrgMember[]> {
    const r = await orgFetch<{ items: OrgMember[] }>(
      `${P}/orgs/${encodeURIComponent(orgId)}/members`,
    );
    return r.items;
  },

  async updateMember(
    orgId: string,
    userId: string,
    patch: { role?: OrgRole; status?: string },
  ): Promise<void> {
    await orgFetch(`${P}/orgs/${encodeURIComponent(orgId)}/members/${encodeURIComponent(userId)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  },

  async removeMember(orgId: string, userId: string): Promise<void> {
    await orgFetch(`${P}/orgs/${encodeURIComponent(orgId)}/members/${encodeURIComponent(userId)}`, {
      method: 'DELETE',
    });
  },

  async invites(orgId: string): Promise<OrgInvite[]> {
    const r = await orgFetch<{ items: OrgInvite[] }>(
      `${P}/orgs/${encodeURIComponent(orgId)}/invites`,
    );
    return r.items;
  },

  async createInvite(
    orgId: string,
    input: { role?: OrgRole; max_uses?: number; ttl_hours?: number },
  ): Promise<OrgInvite> {
    const r = await orgFetch<{ invite: OrgInvite }>(
      `${P}/orgs/${encodeURIComponent(orgId)}/invites`,
      { method: 'POST', body: JSON.stringify(input) },
    );
    return r.invite;
  },

  async revokeInvite(orgId: string, code: string): Promise<void> {
    await orgFetch(`${P}/orgs/${encodeURIComponent(orgId)}/invites/${encodeURIComponent(code)}`, {
      method: 'DELETE',
    });
  },

  async joinRequests(orgId: string): Promise<JoinRequest[]> {
    const r = await orgFetch<{ items: JoinRequest[] }>(
      `${P}/orgs/${encodeURIComponent(orgId)}/join-requests`,
    );
    return r.items;
  },

  async decide(orgId: string, requestId: string, decision: 'approve' | 'reject'): Promise<void> {
    await orgFetch(
      `${P}/orgs/${encodeURIComponent(orgId)}/join-requests/${encodeURIComponent(requestId)}/decide`,
      { method: 'POST', body: JSON.stringify({ decision }) },
    );
  },
};
