import { replaceInApp, stripBasePath, withBasePath } from '../utils/url';
import { applyDemoFallback } from '../services/demo-fallback';

const REQUEST_TIMEOUT_MS = 8000;

export interface ApiError {
  status: number;
  message: string;
  /** 机器可读的错误码（后端统一 envelope 的 error.code，如 STALE_ROW / RATE_LIMITED） */
  code?: string;
  /** 限流时后端回的 Retry-After 秒数 */
  retryAfter?: number;
  body?: Record<string, unknown>;
}

export async function apiFetch<T>(
  path: string,
  options?: RequestInit & { timeoutMs?: number },
): Promise<T> {
  const requestPath = /^https?:\/\//i.test(path)
    ? path
    : withBasePath(path.startsWith('/') ? path : `/${path}`);
  const {
    timeoutMs: customTimeout,
    signal: externalSignal,
    ...fetchOptions
  } = options ?? {};
  const controller = new AbortController();
  const isFormData = fetchOptions.body instanceof FormData;
  const timeoutMs =
    customTimeout ?? (isFormData ? 120_000 : REQUEST_TIMEOUT_MS);
  let abortCause: 'caller' | 'timeout' | null = null;
  const abortRequest = (cause: 'caller' | 'timeout') => {
    if (controller.signal.aborted) return;
    abortCause = cause;
    controller.abort();
  };
  const timeout = setTimeout(() => abortRequest('timeout'), timeoutMs);
  const abortFromCaller = () => abortRequest('caller');
  if (externalSignal?.aborted) {
    abortFromCaller();
  } else {
    externalSignal?.addEventListener('abort', abortFromCaller, { once: true });
  }

  // FormData 时不设 Content-Type，让浏览器自动加 multipart boundary
  const headers = isFormData
    ? (fetchOptions.headers ?? {})
    : { 'Content-Type': 'application/json', ...fetchOptions.headers };

  try {
    let res: Response;
    try {
      res = await fetch(requestPath, {
        credentials: 'include',
        ...fetchOptions,
        headers,
        signal: controller.signal,
      });
    } catch (err) {
      if (abortCause === 'caller') {
        throw { status: 499, message: 'Request cancelled' } as ApiError;
      }
      if (abortCause === 'timeout') {
        throw { status: 408, message: 'Request timeout' } as ApiError;
      }
      throw { status: 0, message: 'Network error' } as ApiError;
    }

    if (res.status === 401) {
      // Avoid redirect loop if already on the login page
      const currentPath = stripBasePath(window.location.pathname);
      if (!currentPath.startsWith('/login')) {
        replaceInApp('/login');
      }
      throw new Error('Unauthorized');
    }
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      if (res.status === 403 && body.code === 'PASSWORD_CHANGE_REQUIRED') {
        const currentPath = stripBasePath(window.location.pathname);
        if (!currentPath.startsWith('/settings')) {
          replaceInApp('/settings');
        }
      }
      // 两种错误形状并存：
      //   老接口 { ok:false, code, reason }（reason 是人读的）
      //   工厂新 envelope { error:{ code, message, retryable, trace_id } }
      // 早年这里直接把 body.error 当字符串用，遇到对象会变成 "[object Object]"，
      // 所以集中在这里收敛一次，页面只管 e.message / e.code。
      const raw = body as { error?: unknown; code?: unknown; reason?: unknown };
      const errObj = raw.error && typeof raw.error === 'object' ? (raw.error as Record<string, unknown>) : null;
      const message =
        (typeof raw.error === 'string' && raw.error) ||
        (errObj && typeof errObj.message === 'string' && errObj.message) ||
        (typeof raw.reason === 'string' && raw.reason) ||
        res.statusText;
      const code =
        (errObj && typeof errObj.code === 'string' && errObj.code) ||
        (typeof raw.code === 'string' && raw.code) ||
        undefined;
      const retryAfter = Number(res.headers.get('retry-after')) || undefined;
      throw { status: res.status, message, code, retryAfter, body } as ApiError;
    }
    if (res.status === 204) return undefined as T;
    // 路径写错时（如漏掉 /api 前缀）会命中 SPA 兜底返回 200 HTML，
    // 解析 JSON 失败会被上层静默吞掉——显式抛错便于发现此类问题。
    const ct = res.headers.get('content-type') || '';
    if (!ct.includes('application/json')) {
      throw {
        status: res.status,
        message: `Invalid API response (content-type: ${ct || 'none'}) for ${requestPath}`,
      } as ApiError;
    }
    const body = (await res.json()) as unknown;
    // 「真实可用但为空」的读接口按登记表换成样例（本地默认开，见
    // services/demo-fallback.ts）；写操作与非登记路径一律原样返回。
    const isRead = !fetchOptions.method || fetchOptions.method === 'GET';
    return (isRead ? applyDemoFallback(path, body) : body) as T;
  } catch (err) {
    // Fetch resolves as soon as response headers arrive. Keep cancellation and
    // timeout active through body consumption as well, and normalize an abort
    // raised by response.json() the same way as an abort before headers.
    if (abortCause === 'caller') {
      throw { status: 499, message: 'Request cancelled' } as ApiError;
    }
    if (abortCause === 'timeout') {
      throw { status: 408, message: 'Request timeout' } as ApiError;
    }
    throw err;
  } finally {
    clearTimeout(timeout);
    externalSignal?.removeEventListener('abort', abortFromCaller);
  }
}

/**
 * 按上传字节数推算请求超时，避免大文件在慢网络下被固定的 120s 超时误杀。
 * 以 20KB/s 的保守下限估算，最少 120s，最多 10min（与后端 requestTimeout 对齐）。
 */
export function computeUploadTimeoutMs(bytes: number): number {
  return Math.min(
    10 * 60_000,
    Math.max(120_000, Math.ceil(bytes / (20 * 1024)) * 1000),
  );
}

export const api = {
  get: <T>(path: string) => apiFetch<T>(path),
  post: <T>(path: string, body?: unknown, timeoutMs?: number) =>
    apiFetch<T>(path, {
      method: 'POST',
      body: body ? JSON.stringify(body) : undefined,
      ...(timeoutMs ? { timeoutMs } : {}),
    }),
  put: <T>(path: string, body?: unknown) =>
    apiFetch<T>(path, {
      method: 'PUT',
      body: body ? JSON.stringify(body) : undefined,
    }),
  patch: <T>(path: string, body?: unknown, timeoutMs?: number) =>
    apiFetch<T>(path, {
      method: 'PATCH',
      body: body ? JSON.stringify(body) : undefined,
      ...(timeoutMs ? { timeoutMs } : {}),
    }),
  delete: <T>(path: string) => apiFetch<T>(path, { method: 'DELETE' }),
  uploadFiles: async <T>(
    path: string,
    files: FileList,
    extraFields?: Record<string, string>,
  ) => {
    const formData = new FormData();
    let totalBytes = 0;
    for (const file of files) {
      formData.append('files', file);
      totalBytes += file.size;
    }
    if (extraFields)
      for (const [k, v] of Object.entries(extraFields)) formData.append(k, v);
    // 不设 Content-Type，浏览器自动加 boundary
    return apiFetch<T>(path, {
      method: 'POST',
      body: formData,
      headers: {},
      timeoutMs: computeUploadTimeoutMs(totalBytes),
    });
  },
};
