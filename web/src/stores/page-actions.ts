import { useEffect, useRef } from 'react';
import { create } from 'zustand';

/**
 * 顶栏操作桥（docs/136 / docs/137）
 *
 * 悬浮栏在 `AppLayout` 里（全局），"新建采购单 / 新建供应商"这类动作属于页面内部
 * （对话框 state 在子组件里）。两层不在同一棵树上，用 store 做桥接：
 * 页面挂载时按 action key 注册回调，悬浮栏按 key 触发；卸载时清空。
 *
 * 为什么不是"按钮直接 navigate"：那只能跳页，不能真的打开新建对话框 —— 就是假按钮。
 * 页面没注册的 key 会退化成**明确提示**（见 BusinessSubNav 的 placeholder），不静默无响应。
 */
interface PageActionsState {
  scope: string | null;
  actions: Record<string, () => void>;
  register: (scope: string, actions: Record<string, () => void>) => void;
  clear: (scope: string) => void;
}

export const usePageActionsStore = create<PageActionsState>((set) => ({
  scope: null,
  actions: {},
  register: (scope, actions) => set({ scope, actions }),
  clear: (scope) => set((s) => (s.scope === scope ? { scope: null, actions: {} } : s)),
}));

/**
 * 在页面/子组件里注册动作。`scope` 用页面 key（与 BusinessSubNav 的 tab.page 一致）。
 *
 * 注册只做一次（挂载时），但回调通过 ref 转发，所以每次渲染的最新闭包都能被调用到 ——
 * 不会出现"注册时捕获了旧 state，点了没反应"。
 */
export function usePageActions(scope: string, actions: Record<string, () => void>) {
  const actionsRef = useRef(actions);
  actionsRef.current = actions;
  const register = usePageActionsStore((s) => s.register);
  const clear = usePageActionsStore((s) => s.clear);

  useEffect(() => {
    const keys = Object.keys(actionsRef.current);
    if (!keys.length) return;
    const wrapped = Object.fromEntries(keys.map((k) => [k, () => actionsRef.current[k]?.()]));
    register(scope, wrapped);
    return () => clear(scope);
  }, [scope, register, clear]);
}
