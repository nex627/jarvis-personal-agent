/**
 * 组织 store（zustand）：概览/成员/plan/orgRole/席位，供导航与页面联动。
 * 多席位导航过滤依据：orgOwnerOnly（组织管理入口）/ planNotFree（海关数据）。
 */

import { create } from 'zustand';
import {
  orgApi,
  type OrgMemberRow,
  type OrgOverview,
} from '../api/org';

interface OrgState {
  // 概览（导航过滤 + 组织管理页共用）
  overview: OrgOverview | null;
  overviewLoaded: boolean;
  overviewForbidden: boolean;
  // 成员列表
  members: OrgMemberRow[];
  membersMonth: string;
  // 加载态
  loading: boolean;
  error: string | null;

  loadOverview: () => Promise<void>;
  loadMembers: () => Promise<void>;
  refreshAll: () => Promise<void>;
}

export const useOrgStore = create<OrgState>((set, get) => ({
  overview: null,
  overviewLoaded: false,
  overviewForbidden: false,
  members: [],
  membersMonth: '',
  loading: false,
  error: null,

  loadOverview: async () => {
    try {
      const overview = await orgApi.getOverview();
      set({ overview, overviewLoaded: true, overviewForbidden: false });
    } catch (err) {
      const status = (err as { status?: number })?.status;
      // 403 = 非 org_owner（成员/外部），属正常态不是错误
      set({
        overview: null,
        overviewLoaded: true,
        overviewForbidden: status === 403,
      });
    }
  },

  loadMembers: async () => {
    set({ loading: true });
    try {
      const result = await orgApi.getMembers();
      set({
        members: result.members,
        membersMonth: result.month,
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

  refreshAll: async () => {
    await Promise.all([get().loadOverview(), get().loadMembers()]);
  },
}));
