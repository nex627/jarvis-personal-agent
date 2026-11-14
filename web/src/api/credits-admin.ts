/**
 * /api/credits/admin 客户端封装（管理侧五面板）。
 * 管理员视图允许内部计量字段（费率版本、token 上限等）。
 */

import { api } from './client';

// ─── 客户管理 ───────────────────────────────────────────────

export interface CreditCustomerRow {
  user_id: string;
  username: string;
  display_name: string;
  role: string;
  status: string;
  created_at: string;
  balance: number;
  total_granted: number;
  total_consumed: number;
  today_used: number;
  last_usage_at: string | null;
}

export interface CreditAdjustResult {
  ok: boolean;
  balanceAfter: number;
  amount: number;
}

// ─── 费率配置 ───────────────────────────────────────────────

export interface CreditRateConfigView {
  version: number;
  peak_input_per_m: number;
  peak_input_cached_per_m: number;
  peak_output_per_m: number;
  valley_input_per_m: number;
  valley_input_cached_per_m: number;
  valley_output_per_m: number;
  peak_start_hour: number;
  peak_end_hour: number;
  daily_cap_credits: number;
  low_balance_threshold: number;
  output_token_cap: number;
  effective_from: string;
  created_by: string | null;
  created_at: string;
}

export type CreditRatePatch = Partial<Omit<CreditRateConfigView, 'version' | 'effective_from' | 'created_by' | 'created_at'>>;

// ─── 兑换码批次 ─────────────────────────────────────────────

export interface CreditBatchRow {
  id: string;
  face_value: number;
  quantity: number;
  note: string;
  created_by: string;
  created_at: string;
  used_count: number;
  voided_count: number;
  expired_count: number;
  unused_count: number;
  used_credits: number;
  unused_credits: number;
  voided_credits: number;
  expired_credits: number;
}

export interface CreditBatchStats {
  batchId: string;
  total: number;
  totalFaceValue: number;
  used: { count: number; credits: number };
  unused: { count: number; credits: number };
  voided: { count: number; credits: number };
  expired: { count: number; credits: number };
}

export interface RedeemRecordItem {
  code: string;
  batch_id: string;
  face_value: number;
  redeemed_by: string;
  redeemed_at: string;
  note: string;
  username: string | null;
}

// ─── 报表 / 告警 ────────────────────────────────────────────

export interface CreditDailyRow {
  user_id: string;
  username: string | null;
  date: string;
  peak_credits: number;
  valley_credits: number;
  total_credits: number;
  request_count: number;
}

export interface CreditAlertRow {
  user_id: string;
  username: string;
  display_name: string;
  balance: number;
  last_usage_at: string | null;
  handled: boolean;
  handled_by: string | null;
  handled_note: string | null;
  handled_at: string | null;
}

export const creditsAdminApi = {
  // 客户管理
  listCustomers: () =>
    api.get<{ items: CreditCustomerRow[] }>('/api/credits/admin/customers'),
  setCustomerStatus: (userId: string, status: 'active' | 'disabled') =>
    api.post<{ ok: boolean }>(`/api/credits/admin/customers/${userId}/status`, {
      status,
    }),
  adjustCredits: (userId: string, amount: number, reason: string) =>
    api.post<CreditAdjustResult>(
      `/api/credits/admin/customers/${userId}/adjust`,
      { amount, reason },
    ),

  // 费率配置
  getRateConfig: () =>
    api.get<CreditRateConfigView>('/api/credits/admin/rate-config'),
  updateRateConfig: (patch: CreditRatePatch) =>
    api.post<CreditRateConfigView>('/api/credits/admin/rate-config', patch),

  // 兑换码批次
  listBatches: () =>
    api.get<{ items: CreditBatchRow[] }>('/api/credits/admin/redeem-batches'),
  createBatch: (params: { faceValue: number; quantity: number; note: string }) =>
    api.post<{ batchId: string; codes: string[] }>(
      '/api/credits/admin/redeem-batches',
      params,
    ),
  getBatchStats: (batchId: string) =>
    api.get<CreditBatchStats>(`/api/credits/admin/redeem-batches/${batchId}`),
  voidCode: (code: string) =>
    api.post<{ ok: boolean }>(`/api/credits/admin/redeem-codes/${code}/void`),
  listRedeemRecords: (query: { batchId?: string } = {}) =>
    api.get<{ items: RedeemRecordItem[]; total: number }>(
      `/api/credits/admin/redeem-records${query.batchId ? `?batchId=${encodeURIComponent(query.batchId)}` : ''}`,
    ),

  // 报表
  dailyReport: (from: string, to: string, userId?: string) =>
    api.get<{ from: string; to: string; items: CreditDailyRow[] }>(
      `/api/credits/admin/report/daily?from=${from}&to=${to}${userId ? `&userId=${encodeURIComponent(userId)}` : ''}`,
    ),

  // 告警
  listAlerts: () =>
    api.get<{ items: CreditAlertRow[] }>('/api/credits/admin/alerts'),
  handleAlert: (userId: string, note?: string) =>
    api.post<{ ok: boolean }>(`/api/credits/admin/alerts/${userId}/handle`, {
      ...(note ? { note } : {}),
    }),
};

/** 触发浏览器下载（CSV 端点带鉴权 cookie，直接 fetch → blob → 下载）。 */
export async function downloadCreditsCsv(
  path: string,
  filename: string,
): Promise<void> {
  const res = await fetch(path, { credentials: 'include' });
  if (!res.ok) throw new Error(`下载失败 (${res.status})`);
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
