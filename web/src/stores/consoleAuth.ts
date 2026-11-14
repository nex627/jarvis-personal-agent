/**
 * 后台（平台管理端）会话状态。
 *
 * 与 `stores/auth.ts` 是**两套东西**，故意不共用：
 *   · auth.ts         前台的 happyclaw 用户（用户端智能体所在的账号）
 *   · consoleAuth.ts  后台的运营账号（组织开户、分权、积分、派活的人）
 *
 * 两者不互相读取、不互相跳转：前台 401 → /login，后台 401 → /console/login。
 */

import { create } from 'zustand';
import {
  consoleAuthApi,
  getConsoleOrg,
  setConsoleOrg,
  type ConsoleAccount,
  type ConsoleOrg,
} from '../api/console';

interface ConsoleAuthState {
  /** 是否已经问过一次「我是谁」 */
  initialized: boolean;
  checking: boolean;
  account: ConsoleAccount | null;
  orgs: ConsoleOrg[];
  /** 当前视角组织（平台账号可切；组织管理员恒为自己组织） */
  currentOrg: string | null;
  error: string | null;

  check: () => Promise<void>;
  login: (username: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  switchOrg: (orgId: string) => void;
  isPlatform: () => boolean;
}

let checkInFlight: Promise<void> | null = null;

export const useConsoleAuth = create<ConsoleAuthState>((set, get) => ({
  initialized: false,
  checking: true,
  account: null,
  orgs: [],
  currentOrg: getConsoleOrg() || null,
  error: null,

  check: async () => {
    if (checkInFlight) return checkInFlight;
    set({ checking: true });
    checkInFlight = (async () => {
      try {
        const me = await consoleAuthApi.me();
        // 本地记的组织如果已不在可管范围（被停用/换组织），回落到服务端给的那个
        const saved = getConsoleOrg();
        const valid = saved && me.orgs.some((o) => o.org_id === saved);
        const org = valid ? saved : me.current_org || me.orgs[0]?.org_id || null;
        if (org) setConsoleOrg(org);
        set({
          account: me.account,
          orgs: me.orgs,
          currentOrg: org,
          initialized: true,
          checking: false,
          error: null,
        });
      } catch (err) {
        set({
          account: null,
          orgs: [],
          initialized: true,
          checking: false,
          error: (err as { message?: string })?.message || null,
        });
      } finally {
        checkInFlight = null;
      }
    })();
    return checkInFlight;
  },

  login: async (username, password) => {
    const me = await consoleAuthApi.login(username, password);
    const org = me.current_org || me.orgs[0]?.org_id || null;
    setConsoleOrg(org);
    set({
      account: me.account,
      orgs: me.orgs,
      currentOrg: org,
      initialized: true,
      checking: false,
      error: null,
    });
  },

  logout: async () => {
    try {
      await consoleAuthApi.logout();
    } catch {
      /* 网络失败也要把本地状态清掉，否则界面卡在「已登录」 */
    }
    setConsoleOrg(null);
    set({ account: null, orgs: [], currentOrg: null, initialized: true, error: null });
  },

  switchOrg: (orgId) => {
    setConsoleOrg(orgId);
    set({ currentOrg: orgId });
  },

  isPlatform: () => get().account?.role === 'platform',
}));
