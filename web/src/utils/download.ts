/**
 * Reliable file download utilities using fetch + blob.
 *
 * The old pattern `<a href="url" download="name">.click()` breaks on:
 *   - iOS Safari / PWA standalone mode (download attr ignored for server URLs)
 *   - Large data URLs (browser size limits)
 *   - Some mobile browsers (programmatic click not honoured)
 *
 * This module always goes through fetch → Blob → ObjectURL which works
 * consistently across all modern browsers and PWA modes.
 */

import { withBasePath } from './url';

export class DownloadError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'DownloadError';
  }
}

async function readDownloadErrorMessage(response: Response): Promise<string> {
  const fallback = `下载失败 (${response.status})`;
  const contentType = response.headers.get('content-type') || '';

  try {
    if (contentType.includes('application/json')) {
      const body = (await response.json()) as {
        error?: unknown;
        message?: unknown;
      };
      const message =
        typeof body.error === 'string'
          ? body.error
          : typeof body.message === 'string'
            ? body.message
            : null;
      return message?.trim() || fallback;
    }

    if (contentType.startsWith('text/plain')) {
      return (await response.text()).trim() || fallback;
    }
  } catch {
    // Keep a safe status-based message when the response body is malformed.
  }

  return fallback;
}

/**
 * Trigger a browser download from a Blob.
 */
function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  // Revoke after a short delay so the browser has time to start the download.
  setTimeout(() => URL.revokeObjectURL(url), 3000);
}

/** Download UTF-8 text generated in the browser (for example a CSV export). */
export function downloadTextFile(
  content: string,
  filename: string,
  mimeType = 'text/plain;charset=utf-8',
): void {
  triggerBlobDownload(new Blob([content], { type: mimeType }), filename);
}

/**
 * 大文件阈值：超过此大小改用浏览器原生下载。
 * blob 路径会把整个文件缓冲进内存后才触发保存，200MB+ 的安装包会
 * 长时间无任何 UI 反馈（看起来像"点击没反应"）；原生下载直接流式
 * 写盘、自带进度条。服务器对下载接口会返回 Content-Disposition:
 * attachment + Accept-Ranges，原生下载/断点续传均可用。
 */
const LARGE_FILE_THRESHOLD = 25 * 1024 * 1024;

/** 用 Range 请求探测文件大小（只取 1 字节，不真正下载） */
async function probeSize(url: string): Promise<number | null> {
  try {
    const res = await fetch(url, {
      credentials: 'include',
      headers: { Range: 'bytes=0-0' },
    });
    if (res.ok || res.status === 206) {
      const contentRange = res.headers.get('content-range');
      const match = contentRange && contentRange.match(/\/(\d+)\s*$/);
      if (match) return Number(match[1]);
      const length = res.headers.get('content-length');
      if (length) return Number(length);
    }
  } catch {
    // 探测失败按未知处理，走原 blob 路径
  }
  return null;
}

/** 浏览器原生下载（流式写盘 + 进度条），依赖服务器 attachment 响应头 */
function triggerNativeDownload(url: string): void {
  const a = document.createElement('a');
  a.href = url;
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

/**
 * Download a file from an API endpoint (or any same-origin URL).
 * Uses fetch with credentials so auth cookies are always included.
 * 大文件自动切换原生下载，避免全量 blob 缓冲。
 */
export async function downloadFromUrl(
  url: string,
  filename: string,
): Promise<void> {
  const fullUrl = url.startsWith('http') ? url : withBasePath(url);
  const size = await probeSize(fullUrl);
  if (size !== null && size > LARGE_FILE_THRESHOLD) {
    triggerNativeDownload(fullUrl);
    return;
  }
  const res = await fetch(fullUrl, { credentials: 'include' });
  if (!res.ok) {
    throw new DownloadError(res.status, await readDownloadErrorMessage(res));
  }
  const blob = await res.blob();
  triggerBlobDownload(blob, filename);
}

/**
 * Download a data-URL (e.g. from html-to-image / canvas) as a file.
 * Converts to Blob first to avoid browser data-URL size limits.
 */
export async function downloadFromDataUrl(
  dataUrl: string,
  filename: string,
): Promise<void> {
  const res = await fetch(dataUrl);
  const blob = await res.blob();
  triggerBlobDownload(blob, filename);
}
