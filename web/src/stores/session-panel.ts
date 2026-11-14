// 会话侧边栏全局状态 — 左侧栏顶部按钮跨组件控制右侧【直接对话】面板显隐。
// UnifiedSidebar 的开关按钮与 ChatView 的会话面板分属不同组件树层级，
// 经此 store 联动（与 resource-panel 同模式）。

import { create } from 'zustand';

interface SessionPanelState {
  open: boolean;
  toggle: () => void;
  setOpen: (v: boolean) => void;
}

/**
 * 会话面板的默认展开状态（桌面优先）。
 *
 * 窄桌面（768~1023px）时左侧导航 + 会话面板会把对话列挤压到无法阅读，
 * 故默认收起；≥1024px 宽屏保持默认展开（与历史行为一致）。
 * 该值仅作组件初始值：用户手动展开/收起后不会被覆盖，也不监听 resize
 * 强制收起（保持实现简单，避免打断用户操作）。SSR 无 window 时按展开处理。
 */
const defaultOpen = typeof window !== 'undefined' ? window.innerWidth >= 1024 : true;

export const useSessionPanelStore = create<SessionPanelState>((set) => ({
  open: defaultOpen,
  toggle: () => set((s) => ({ open: !s.open })),
  setOpen: (v) => set({ open: v }),
}));
