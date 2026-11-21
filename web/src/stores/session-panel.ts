// 对话列表（ChatView 左侧会话栏）的全局显隐状态。
//
// 经典版桌面是四层横向结构：全局业务导航 + 工作区栏 + 对话列表 + 对话区。
// 窄桌面同时展开三层会把对话区压到无法阅读，所以：
//   · ≥1280px 默认展开；
//   · 768–1279px 默认收起，但 ChatView 顶栏和工作区栏始终保留开关；
//   · 用户手动选择后写入 localStorage，刷新/重进工作台保持。
// SSR 无 window 时按展开处理。

import { create } from 'zustand';

const STORAGE_KEY = 'sanshi-session-panel-open';

interface SessionPanelState {
  open: boolean;
  toggle: () => void;
  setOpen: (v: boolean) => void;
}

function readInitialOpen(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (saved === '1') return true;
    if (saved === '0') return false;
  } catch {
    /* 隐私模式下读取失败，退回按宽度判断 */
  }
  return window.innerWidth >= 1280;
}

function persistOpen(open: boolean) {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, open ? '1' : '0');
  } catch {
    /* 写失败不影响本次会话内的开合 */
  }
}

export const useSessionPanelStore = create<SessionPanelState>((set) => ({
  open: readInitialOpen(),
  toggle: () =>
    set((state) => {
      const open = !state.open;
      persistOpen(open);
      return { open };
    }),
  setOpen: (open) => {
    persistOpen(open);
    set({ open });
  },
}));
