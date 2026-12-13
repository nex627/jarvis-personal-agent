// 独立应用 API 客户端：把平台社媒端点前缀重写到本应用 /api/*。
// 401 relogin 时跳回应用自己的授权入口（219 §9：相对前缀，两个地址都成立）。
import { appPath } from '@/lib/appBase';
export interface ApiError extends Error { status?: number; code?: string }

const PREFIX = '/api/business/social/';
function mapUrl(url: string): string {
  const mapped = url.startsWith(PREFIX) ? '/api/' + url.slice(PREFIX.length) : url;
  return mapped.startsWith('/') ? appPath(mapped) : mapped;
}
function goRelogin(): void {
  const origin = new URL(window.location.href).origin;
  window.location.href = origin + appPath('/auth/start');
}
async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(mapUrl(url), {
    method,
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: 'same-origin',
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && (data as { code?: string }).code === 'relogin') {
      goRelogin();
    }
    const err = new Error((data as { error?: string })?.error || `请求失败（HTTP ${res.status}）`) as ApiError;
    err.status = res.status;
    err.code = (data as { code?: string }).code;
    throw err;
  }
  return data as T;
}
export const api = {
  get: <T>(url: string) => request<T>('GET', url),
  post: <T>(url: string, body?: unknown) => request<T>('POST', url, body ?? {}),
  delete: <T>(url: string) => request<T>('DELETE', url),
};
export default api;
