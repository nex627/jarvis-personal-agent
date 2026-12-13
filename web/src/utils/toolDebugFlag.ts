/**
 * 工具调试模式的开关状态（2026-11-29）。
 *
 * 为什么单独一个模块、且在 main.tsx 里**最先执行**：
 *   `/chat/<folder>?debug=1` 进入后，路由/工作台会重写地址（实测 location.search 变空），
 *   等组件挂载再读 query 就晚了。所以入口处抓一次，落到 sessionStorage，全局只认标记。
 *
 * 语义：
 *   `?debug=1` 开（会话内一直有效，直到关标签或 `?debug=0`）
 *   `?debug=0` 关，并清掉已选应用
 * 为什么不能只靠 URL：`/chat` → `/chat/<jid>` 跳转会丢 query，横幅会闪没。
 */
export const TOOL_DEBUG_ON_KEY = 'sanshi:toolDebugOn';
export const TOOL_DEBUG_APP_KEY = 'sanshi:toolDebugApp';

/** 读 `debug` 参数；兼容 hash 路由（`/#/chat/x?debug=1`）。 */
function readDebugQuery(): string {
  try {
    const direct = new URLSearchParams(window.location.search).get('debug');
    if (direct) return direct;
    const hash = window.location.hash || '';
    const q = hash.indexOf('?');
    return q >= 0 ? new URLSearchParams(hash.slice(q + 1)).get('debug') || '' : '';
  } catch {
    return '';
  }
}

/** 入口处调用一次：把 URL 意图翻译成 sessionStorage 标记。 */
export function syncToolDebugFromUrl(): void {
  const q = readDebugQuery();
  try {
    if (q === '1') {
      sessionStorage.setItem(TOOL_DEBUG_ON_KEY, '1');
    } else if (q === '0') {
      sessionStorage.removeItem(TOOL_DEBUG_ON_KEY);
      sessionStorage.removeItem(TOOL_DEBUG_APP_KEY);
    }
  } catch { /* 隐私模式下忽略 */ }
}

export function isToolDebugOn(): boolean {
  try { return sessionStorage.getItem(TOOL_DEBUG_ON_KEY) === '1'; } catch { return false; }
}

export function turnOffToolDebug(): void {
  try {
    sessionStorage.removeItem(TOOL_DEBUG_ON_KEY);
    sessionStorage.removeItem(TOOL_DEBUG_APP_KEY);
  } catch { /* ignore */ }
}
