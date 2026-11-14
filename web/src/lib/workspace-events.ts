/**
 * 工作区弹窗事件总线（T20②）：侧栏 → ChatView 的最小通信。
 *   弹窗状态在 ChatView 内部（不提升），侧栏 dispatch CustomEvent；
 *   ChatView useEffect 监听并打开对应弹窗。改动最小、无跨组件状态耦合。
 */

export const WORKSPACE_OPEN_SETTINGS = 'workspace-open-settings';
export const WORKSPACE_OPEN_BINDING = 'workspace-open-binding';

export function openWorkspaceSettings(): void {
  window.dispatchEvent(new CustomEvent(WORKSPACE_OPEN_SETTINGS));
}

export function openWorkspaceBinding(): void {
  window.dispatchEvent(new CustomEvent(WORKSPACE_OPEN_BINDING));
}
