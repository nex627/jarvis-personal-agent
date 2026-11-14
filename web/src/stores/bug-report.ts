import { create } from 'zustand';

/**
 * 问题反馈对话框的全局开关（T23）。
 *
 * 背景：反馈入口从侧栏底部图标移入「我的」弹出菜单——菜单在 UserCard，
 * 对话框需在全局挂载（AppLayout）一处即可，避免每个入口各挂一份。
 */
interface BugReportState {
  open: boolean;
  setOpen: (open: boolean) => void;
}

export const useBugReportStore = create<BugReportState>((set) => ({
  open: false,
  setOpen: (open) => set({ open }),
}));
