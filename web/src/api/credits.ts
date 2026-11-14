/**
 * /api/credits 客户端封装。
 * 客户侧响应只含积分字段（后端白名单），类型与之对齐。
 * 多席位扩展：orgBalance/monthUsed/monthlyCap/plan/orgRole（成员视角
 * "组织剩余额度"+本月个人用量进度）。
 */

import { api } from './client';

export interface CreditsSummary {
  balance: number;
  todayUsed: number;
  /** 【已废弃，Q4】仅兼容旧展示；月上限见 monthlyCap */
  dailyCap: number;
  lowBalance: boolean;
  lowBalanceThreshold: number;
  blocked: { reason: string | null } | null;
  /** 多席位：组织剩余额度（数字；multiseat 关闭时无此字段） */
  orgBalance?: number;
  /** 多席位：本月个人用量 */
  monthUsed?: number;
  /** 多席位：席位月上限（300/月；免费 600/月） */
  monthlyCap?: number;
  /** 多席位：组织档位（free/standard/upgrade/flagship） */
  plan?: string | null;
  /** 多席位：组织角色（org_owner/member） */
  orgRole?: string | null;
}

export interface CreditsTransactionItem {
  id: number;
  amount: number;
  balanceAfter: number;
  reason: string;
  createdAt: string;
  kind: '充值' | '消耗';
}

export interface CreditsTransactionsResult {
  items: CreditsTransactionItem[];
  total: number;
  limit: number;
  offset: number;
}

export interface CreditsStatus {
  creditsEnabled: boolean;
  displayName: string;
}

export interface RedeemResponse {
  message: string;
  balance?: number;
}

export const creditsApi = {
  getSummary: () => api.get<CreditsSummary>('/api/credits/my/summary'),
  getTransactions: (limit = 20, offset = 0) =>
    api.get<CreditsTransactionsResult>(
      `/api/credits/my/transactions?limit=${limit}&offset=${offset}`,
    ),
  redeem: (code: string) =>
    api.post<RedeemResponse>('/api/credits/my/redeem', { code }),
  getStatus: () => api.get<CreditsStatus>('/api/credits/status'),
};
