/**
 * 积分中心 store：余额/流水/兑换/状态轮询。
 * 客户侧零技术术语——文案统一"积分余额/组织剩余额度/积分消耗/充值"。
 * 多席位：summary 扩展 orgBalance/monthUsed/monthlyCap/plan/orgRole
 * （blocked 文案适配月上限口径："下月自动恢复"）。
 */

import { create } from 'zustand';
import {
  creditsApi,
  type CreditsStatus,
  type CreditsSummary,
  type CreditsTransactionItem,
} from '../api/credits';

interface CreditsState {
  // 开关与摘要
  status: CreditsStatus | null;
  statusLoaded: boolean;
  summary: CreditsSummary | null;
  // 流水
  transactions: CreditsTransactionItem[];
  transactionsTotal: number;
  // 兑换
  redeeming: boolean;
  redeemError: string | null;
  redeemSuccess: string | null;
  // 加载态
  loading: boolean;
  error: string | null;

  loadStatus: () => Promise<void>;
  loadSummary: () => Promise<void>;
  loadTransactions: (limit?: number, offset?: number) => Promise<void>;
  redeem: (code: string) => Promise<boolean>;
  refreshAll: () => Promise<void>;
  clearRedeemFeedback: () => void;
}

export const useCreditsStore = create<CreditsState>((set, get) => ({
  status: null,
  statusLoaded: false,
  summary: null,
  transactions: [],
  transactionsTotal: 0,
  redeeming: false,
  redeemError: null,
  redeemSuccess: null,
  loading: false,
  error: null,

  loadStatus: async () => {
    try {
      const status = await creditsApi.getStatus();
      set({ status, statusLoaded: true });
    } catch {
      set({ status: { creditsEnabled: false, displayName: '' }, statusLoaded: true });
    }
  },

  loadSummary: async () => {
    try {
      const summary = await creditsApi.getSummary();
      set({ summary, error: null });
    } catch (err) {
      set({ error: (err as { message?: string })?.message ?? '加载失败' });
    }
  },

  loadTransactions: async (limit = 20, offset = 0) => {
    set({ loading: true });
    try {
      const result = await creditsApi.getTransactions(limit, offset);
      set({
        transactions: result.items,
        transactionsTotal: result.total,
        loading: false,
        error: null,
      });
    } catch (err) {
      set({
        loading: false,
        error: (err as { message?: string })?.message ?? '加载失败',
      });
    }
  },

  redeem: async (code: string) => {
    const trimmed = code.trim();
    if (!trimmed) {
      set({ redeemError: '请输入兑换码', redeemSuccess: null });
      return false;
    }
    set({ redeeming: true, redeemError: null, redeemSuccess: null });
    try {
      const result = await creditsApi.redeem(trimmed);
      set({
        redeeming: false,
        redeemSuccess: result.message || '兑换成功，积分已到账',
      });
      // 兑换成功即刷新余额与流水
      await Promise.all([get().loadSummary(), get().loadTransactions()]);
      return true;
    } catch (err) {
      set({
        redeeming: false,
        redeemError: (err as { message?: string })?.message ?? '兑换失败，请稍后再试',
      });
      return false;
    }
  },

  refreshAll: async () => {
    await Promise.all([get().loadSummary(), get().loadTransactions()]);
  },

  clearRedeemFeedback: () => set({ redeemError: null, redeemSuccess: null }),
}));
