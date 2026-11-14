/**
 * /api/org + /api/orgs/admin 客户端封装。
 * 客户侧（org_owner）：只含组织级聚合数字字段——数据红线：零对话内容、
 * 零成员私有客户；文案零技术术语（积分/额度/充值/兑换）。
 */

import { api } from './client';

// ─── 客户侧（org_owner 域） ────────────────────────────────────────────────

export interface OrgOverview {
  orgId: string;
  name: string;
  plan: 'free' | 'standard' | 'upgrade' | 'flagship' | string;
  planLabel: string;
  status: 'active' | 'read_only' | 'disabled' | string;
  validTo: string | null;
  crmSharingEnabled: boolean;
  seatsUsed: number;
  seatsLimit: number;
  monthlySeatCap: number;
  balance: number;
  grantedBalance: number;
  month: string;
  /** 组织角色（org_owner；导航 orgOwnerOnly 过滤依据） */
  orgRole?: string | null;
}
export interface OrgMemberRow {
  userId: string;
  username: string;
  displayName: string;
  orgRole: string | null;
  status: string;
  createdAt: string;
  monthUsed: number;
  requestCount: number;
  /** 【数据范围】self=仅自己负责的（业务岗）/ all=全公司（采购等职能岗） */
  dataScope?: 'self' | 'all';
}

export interface OrgWalletTxItem {
  id: number;
  type: string;
  amount: number;
  balance_after: number;
  reason: string;
  reference_type: string | null;
  created_at: string;
}

export interface OrgMemberUsage {
  user_id: string;
  username: string | null;
  display_name: string | null;
  credits_used: number;
  request_count: number;
}

export interface OrgDailyUsage {
  date: string;
  peak_credits: number;
  valley_credits: number;
  total_credits: number;
  request_count: number;
}

export const orgApi = {
  getOverview: () => api.get<OrgOverview>('/api/org/overview'),
  getMembers: () => api.get<{ members: OrgMemberRow[]; month: string }>('/api/org/members'),
  createInvite: () => api.post<{ code: string }>('/api/org/members/invite'),
  deactivateMember: (userId: string, reason?: string) =>
    api.post<{ ok: boolean }>(`/api/org/members/${userId}/deactivate`, {
      reason,
    }),
  reactivateMember: (userId: string) =>
    api.post<{ ok: boolean }>(`/api/org/members/${userId}/reactivate`),
  /** 【数据范围】切换成员可见范围：self=只看自己的 / all=全公司（职能岗） */
  setMemberDataScope: (userId: string, dataScope: 'self' | 'all') =>
    api.patch<{ ok: boolean; userId: string; dataScope: 'self' | 'all' }>(
      `/api/org/members/${userId}/data-scope`,
      { dataScope },
    ),
  reassignChannel: (accountId: string, targetUserId: string) =>
    api.post<{ ok: boolean }>(
      `/api/org/channel-accounts/${accountId}/reassign`,
      { targetUserId },
    ),
  getWalletTransactions: (limit = 50, offset = 0) =>
    api.get<{
      items: OrgWalletTxItem[];
      total: number;
      limit: number;
      offset: number;
    }>(`/api/org/wallet/transactions?limit=${limit}&offset=${offset}`),
  getMonthlyUsage: (month?: string) =>
    api.get<{ month: string; items: OrgMemberUsage[] }>(
      `/api/org/usage/monthly${month ? `?month=${month}` : ''}`,
    ),
  getDailyUsage: (from?: string, to?: string) =>
    api.get<{ from: string; to: string; items: OrgDailyUsage[] }>(
      `/api/org/usage/daily${from ? `?from=${from}` : ''}${to ? `&to=${to}` : ''}`,
    ),
  updateSettings: (patch: { name?: string; crmSharingEnabled?: boolean }) =>
    api.patch<{ ok: boolean }>('/api/org/settings', patch),
  // 端云分工（edge）T03：组织数据安全开关
  getEdgeSwitches: () =>
    api.get<{
      maskingEnabled: boolean;
      pureLocalChat: boolean;
      recoveryCodeRv: number;
    }>('/api/org/edge/switches'),
  updateEdgeSwitches: (patch: { maskingEnabled?: boolean; pureLocalChat?: boolean }) =>
    api.put<{ ok: boolean }>('/api/org/edge/switches', patch),
  shareCustomer: (customerId: string) =>
    api.post<{ ok: boolean; shared: boolean }>(
      `/api/org/crm-sharing/${customerId}`,
    ),
  unshareCustomer: (customerId: string) =>
    api.delete<{ ok: boolean; shared: boolean }>(
      `/api/org/crm-sharing/${customerId}`,
    ),
};

// ─── 管理后台（manage_billing 域） ─────────────────────────────────────────

export interface AdminOrgSummary {
  org_id: string;
  name: string;
  owner_user_id: string;
  plan: string;
  status: string;
  valid_to: string | null;
  seats_used: number;
  seats_limit: number;
  balance: number;
  granted_balance: number;
  month_consumed: number;
  customs_used: number;
  customs_limit: number;
  created_at: string;
}

export interface AdminExpiringOrg {
  org_id: string;
  name: string;
  plan: string;
  valid_to: string;
  days_left: number;
  balance: number;
  status: string;
  urgent: boolean;
}

export const orgsAdminApi = {
  listOrgs: (month?: string) =>
    api.get<{ month: string; items: AdminOrgSummary[] }>(
      `/api/orgs/admin/orgs${month ? `?month=${month}` : ''}`,
    ),
  openOrg: (input: {
    ownerUserId: string;
    plan: string;
    validTo?: string | null;
    note?: string;
  }) => api.post<{ org: AdminOrgSummary }>('/api/orgs/admin/orgs', input),
  changePlan: (
    orgId: string,
    input: { plan: string; validTo?: string | null; note?: string },
  ) =>
    api.post<{ org: AdminOrgSummary }>(
      `/api/orgs/admin/orgs/${orgId}/plan`,
      input,
    ),
  renewOrg: (orgId: string, input: { validTo: string; note?: string }) =>
    api.post<{ org: AdminOrgSummary }>(
      `/api/orgs/admin/orgs/${orgId}/renew`,
      input,
    ),
  setExtraSeats: (
    orgId: string,
    input: { extraSeats: number; note?: string },
  ) =>
    api.post<{ org: AdminOrgSummary }>(
      `/api/orgs/admin/orgs/${orgId}/extra-seats`,
      input,
    ),
  /** 删除组织（仅限无积分流水的测试/错开户；有流水会被后端拒绝） */
  deleteOrg: (orgId: string, note?: string) =>
    api.delete<{ deleted: boolean; orgName: string; membersUnbound: number }>(
      `/api/orgs/admin/orgs/${orgId}${note ? `?note=${encodeURIComponent(note)}` : ''}`,
    ),
  setStatus: (orgId: string, status: string, note?: string) =>
    api.post<{ org: AdminOrgSummary }>(
      `/api/orgs/admin/orgs/${orgId}/status`,
      { status, note },
    ),
  createFreeTrialInvite: (expiresInDays?: number) =>
    api.post<{ code: string }>('/api/orgs/admin/invites/free-trial', {
      expiresInDays,
    }),
  listExpiring: (days = 30) =>
    api.get<{ withinDays: number; items: AdminExpiringOrg[] }>(
      `/api/orgs/admin/orgs/expiring?days=${days}`,
    ),
  monthlyReport: (month?: string) =>
    api.get<{
      month: string;
      orgs: AdminOrgSummary[];
      members: Array<OrgMemberUsage & { org_id: string; org_name: string }>;
    }>(
      `/api/orgs/admin/orgs/report/monthly${month ? `?month=${month}` : ''}`,
    ),
  /** 席位规划预览（升级 vs 加席，开户向导与增购弹窗共用） */
  seatPlan: (input: {
    plan: 'free' | 'standard' | 'upgrade' | 'flagship';
    extraSeats?: number;
    targetSeats: number;
  }) =>
    api.post<{
      currentSeats: number;
      targetSeats: number;
      paths: Array<{
        action: string;
        plan: string;
        seats: number;
        cost: number;
        extraSeats: number;
        recommended: boolean;
        label: string;
      }>;
      recommended: {
        action: string;
        plan: string;
        seats: number;
        cost: number;
        label: string;
      };
    }>('/api/orgs/admin/orgs/seat-plan', input),
  /** 客户开户（建账号 + 开组织 + 加席 + 赠送，一次完成，幂等） */
  onboard: (input: {
    idempotencyKey?: string;
    orgName: string;
    industry?: string;
    username: string;
    password: string;
    displayName?: string;
    phone?: string;
    email?: string;
    notes?: string;
    plan: 'standard' | 'upgrade' | 'flagship';
    validFrom?: string;
    validTo: string;
    extraSeats?: number;
  }) =>
    api.post<{
      result: {
        onboardId: string;
        orgId: string;
        orgName: string;
        username: string;
        password: string;
        plan: string;
        seats: number;
        validFrom: string;
        validTo: string;
        giftCredits: number;
        idempotent: boolean;
      };
    }>('/api/orgs/admin/orgs/onboard', input),
  /** 带宽观测报表（端云分工 T05 / Q6 口径：组织月均带宽 + 活跃席位） */
  bandwidthReport: (months = 2) =>
    api.get<{
      baselineMonth: string;
      currentMonth: string;
      rows: Array<{
        orgId: string;
        orgName: string;
        month: string;
        uploadBytes: number;
        dedupedBytes: number;
        messageCount: number;
        activeSeats: number;
        isBaselineMonth: boolean;
      }>;
    }>(`/api/orgs/admin/edge/bandwidth-report?months=${months}`),
  dailyReport: (orgId: string, from?: string, to?: string) =>
    api.get<{ orgId: string; from: string; to: string; items: OrgDailyUsage[] }>(
      `/api/orgs/admin/orgs/report/daily?orgId=${orgId}${from ? `&from=${from}` : ''}${to ? `&to=${to}` : ''}`,
    ),
};
