import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
// 必须最先执行：给裸绝对路径的 fetch 补上部署前缀（子路径部署时唯一生效）
import './utils/fetchBase';
import { App } from './App';
import './styles/globals.css';
import './styles/neo-business.css';
import './styles/neo-operations.css';
import './styles/neo-collaboration.css';
import { shouldUseHashRouter } from './utils/url';
import { cleanupLegacyPwaArtifacts } from './utils/legacyPwaCleanup';
// 工具调试开关：必须在 React 挂载前读 URL —— 路由会把 ?debug=1 重写掉
import { syncToolDebugFromUrl } from './utils/toolDebugFlag';

syncToolDebugFromUrl();

if (typeof window !== 'undefined') {
  window.__HAPPYCLAW_HASH_ROUTER__ = shouldUseHashRouter();

  // Prevent pinch-to-zoom on iOS (iOS 10+ ignores user-scalable=no).
  // 多指缩放由 globals.css 的 `touch-action: pan-x pan-y` 声明式拦截；这里只保留
  // iOS Safari 专有的 gesture 事件兜底。此前全局非 passive touchmove 会让每次
  // 触摸滚动都同步等待 JS，直接拖慢移动端滚动。
  document.addEventListener('gesturestart', (e) => e.preventDefault());
  document.addEventListener('gesturechange', (e) => e.preventDefault());
}

if (typeof window !== 'undefined') {
  // HappyClaw no longer uses a Service Worker. Clean up registrations and
  // Cache Storage left by older releases without delaying the first render.
  void cleanupLegacyPwaArtifacts();
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
