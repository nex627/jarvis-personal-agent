/**
 * 子路径部署的请求前缀补丁（VITE_BASE_PATH=/base-test/ 这类）。
 *
 * 为什么需要：vite 的 `base` 只改静态资源与路由，**不会改运行时手写的** `fetch('/api/xxx')`。
 * 项目里有几十处这样的裸绝对路径（配额卡、文档预览、知识图谱、会话兑换……），
 * 逐个改成 withBasePath 既容易漏，也会把业务代码污染成路径计算。
 * 这里在入口统一补一次前缀，业务代码保持"按根路径写"的直觉。
 *
 * 生效范围：仅当构建时 APP_BASE !== '/'。根路径部署下本文件是纯直通，
 * 不包裹、不改写、零行为变化。
 *
 * 已知边界：只覆盖 fetch。WebSocket / EventSource 另有各自的构造入口，
 * 需要时在对应位置用 withBasePath 拼，不要在这里猜。
 */
import { APP_BASE } from './url';

const PREFIXES = ['/api', '/admin/v1', '/base-sdk/v1', '/sdk/v1'];
const BASE_NO_SLASH = APP_BASE === '/' ? '' : APP_BASE.replace(/\/$/, '');

function needsBase(pathname: string): boolean {
  if (!BASE_NO_SLASH) return false;
  if (pathname.startsWith(`${BASE_NO_SLASH}/`)) return false;
  return PREFIXES.some(
    (p) => pathname === p || pathname.startsWith(`${p}/`) || pathname.startsWith(`${p}?`),
  );
}

if (BASE_NO_SLASH && typeof window !== 'undefined') {
  const origFetch = window.fetch.bind(window);

  window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    if (typeof input === 'string' && needsBase(input)) {
      return origFetch(BASE_NO_SLASH + input, init);
    }
    if (input instanceof URL && needsBase(input.pathname)) {
      const next = new URL(BASE_NO_SLASH + input.pathname + input.search, input.origin);
      return origFetch(next, init);
    }
    if (typeof Request !== 'undefined' && input instanceof Request) {
      const u = new URL(input.url);
      if (needsBase(u.pathname)) {
        const next = new URL(BASE_NO_SLASH + u.pathname + u.search, u.origin);
        return origFetch(new Request(next, input), init);
      }
    }
    return origFetch(input as RequestInfo, init);
  }) as typeof window.fetch;
}
