import { useCallback, useSyncExternalStore } from 'react';

/**
 * 工作台版本偏好：经典版 / 房间版。
 *
 * - classic：经典工作区 + 对话列表（`ChatPage`，自带工作区栏）；
 * - rooms：扁平对话列表 + 房间看板（`WorkbenchPage` → `AiWorkbench`）。
 *
 * 两种版本共用同一套路由和数据，只切换页面组装方式：
 *   `/chat` 与 `/room/:folder` 由 App.tsx 的 `ChatHomeRoute` / `RoomHomeRoute`
 *   按本偏好二选一渲染。`/chat-classic` 始终是经典版直链，作为回滚入口。
 *
 * 默认值取 `classic`：现在线上 `/chat` 只有房间看板，没有工作区栏与聊天记录列表，
 * 打开就被卡在实验形态里。默认回到经典版（工作区 + 聊天列表），
 * 房间版作为可切换的实验形态保留。
 *
 * 与 `useUiStyle` 分开：uiStyle 管视觉皮肤，本偏好管工作台信息结构。
 */
export type ChatLayout = 'classic' | 'rooms';

const CHAT_LAYOUT_KEY = 'sanshi-chat-layout';
const DEFAULT_LAYOUT: ChatLayout = 'classic';
const listeners = new Set<() => void>();

function notify() {
  listeners.forEach((cb) => cb());
}

function readChatLayout(): ChatLayout {
  if (typeof window === 'undefined') return DEFAULT_LAYOUT;
  const stored = window.localStorage.getItem(CHAT_LAYOUT_KEY);
  return stored === 'classic' || stored === 'rooms' ? stored : DEFAULT_LAYOUT;
}

function subscribe(cb: () => void) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

// 多标签页同步：一个标签切换版本后，其它标签无需刷新也能跟上。
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key === CHAT_LAYOUT_KEY) notify();
  });
}

export function setChatLayout(layout: ChatLayout) {
  if (typeof window === 'undefined') return;
  window.localStorage.setItem(CHAT_LAYOUT_KEY, layout);
  notify();
}

export function useChatLayout() {
  const layout = useSyncExternalStore(
    subscribe,
    readChatLayout,
    () => DEFAULT_LAYOUT,
  );

  const setLayout = useCallback((next: ChatLayout) => {
    setChatLayout(next);
  }, []);

  return { layout, setLayout };
}
