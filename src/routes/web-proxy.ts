// 网页代理转发 — 资源面板「网页预览」的数据源。
//
// 服务端抓取目标 URL 并重写相对链接为代理地址，解决 iframe 跨域限制。
// 安全：
//  - 仅 http/https 协议；解析后 IP 落在内网/保留网段直接拒绝（SSRF 防护）
//  - 域名黑名单（metadata/内网服务/云元数据常见目标）
//  - member（演示模式）仅可访问预设演示白名单域名；admin 开放任意公网地址
//  - 响应剥离 script/服务端 cookie，CSP sandbox，仅做静态内容预览

import { Hono } from 'hono';
import { lookup } from 'node:dns/promises';
import { logger } from '../logger.js';
import { authMiddleware } from '../middleware/auth.js';
import type { AuthUser } from '../types.js';
import type { Variables } from '../web-context.js';

/** 演示模式（member）可访问的预设演示域名 */
const DEMO_ALLOWLIST_HOSTS = new Set([
  'sanshiai.com',
  'www.sanshiai.com',
  'www.baidu.com',
  'baike.baidu.com',
  'www.gov.cn',
  'www.miit.gov.cn',
  'www.stats.gov.cn',
]);

/** 高危域名黑名单（云元数据 / 内网服务 / 本机回环别名） */
const HOST_DENYLIST = [
  '.internal',
  '.local',
  'localhost',
  'metadata.google.internal',
  'instance-data',
  '169.254.169.254',
];

/** 内网/保留网段（SSRF 防护核心） */
function isPrivateIp(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((p) => Number.isNaN(p))) {
    // IPv6 —— 仅放行公网格式，回环保留段全拒
    const lower = ip.toLowerCase();
    return (
      lower === '::' ||
      lower === '::1' ||
      lower.startsWith('fc') ||
      lower.startsWith('fd') ||
      lower.startsWith('fe80') ||
      lower.startsWith('::ffff:127.') ||
      lower.startsWith('::ffff:10.') ||
      lower.startsWith('::ffff:172.') ||
      lower.startsWith('::ffff:192.168.')
    );
  }
  const [a, b] = parts;
  if (a === 10 || a === 127 || a === 0) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 169 && b === 254) return true; // link-local / 云元数据
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  return false;
}

interface ProxyTarget {
  url: URL;
  host: string;
}

/** 校验并解析目标地址；不合法抛出带原因的错误 */
async function validateTarget(
  rawUrl: string,
  allowAnyHost: boolean,
): Promise<ProxyTarget> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new ProxyError('网址格式不正确', 400);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ProxyError('仅支持 http/https 网址', 400);
  }
  const host = url.hostname.toLowerCase();
  if (HOST_DENYLIST.some((d) => host === d || host.endsWith(d))) {
    throw new ProxyError('该地址不允许访问', 403);
  }
  if (!allowAnyHost && !DEMO_ALLOWLIST_HOSTS.has(host)) {
    throw new ProxyError(
      '演示模式仅支持预设演示网址，请切换管理员账号或联系管理员',
      403,
    );
  }
  // 域名解析后校验 IP（防 DNS rebinding：解析结果落内网直接拒）
  let ips: string[];
  try {
    const result = await lookup(host, { all: true });
    ips = result.map((r) => r.address);
  } catch {
    throw new ProxyError('域名解析失败，请检查网址', 502);
  }
  if (ips.some((ip) => isPrivateIp(ip))) {
    throw new ProxyError('该地址不允许访问（内网地址）', 403);
  }
  return { url, host };
}

class ProxyError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

const MAX_BODY_BYTES = 5 * 1024 * 1024; // 5MB 上限
const FETCH_TIMEOUT_MS = 12_000;

/** 把 HTML 里的相对链接重写为经代理的绝对地址（以本服务 origin 为准） */
function rewriteHtml(html: string, baseUrl: URL, selfOrigin: string): string {
  const proxy = (u: string) =>
    `${selfOrigin}/api/web-proxy?url=${encodeURIComponent(u)}`;
  return html
    .replace(/<head(\s[^>]*)?>/i, (m) => `${m}<base href="${baseUrl.toString()}">`)
    .replace(/\son\w+\s*=\s*"[^"]*"/gi, '') // 剥离内联事件（onclick 等）
    .replace(/\son\w+\s*=\s*'[^']*'/gi, '')
    .replace(/<script[\s\S]*?<\/script>/gi, '') // 不执行远端脚本
    .replace(/<meta[^>]+http-equiv=["']?content-security-policy["']?[^>]*>/gi, '')
    .replace(/<link[^>]+rel=["']?preload["']?[^>]*>/gi, '')
    .replace(/href\s*=\s*"([^"]*)"/gi, (m, href: string) =>
      /^#|^javascript:|^data:/i.test(href) ? m : `href="${proxiedHref(href, baseUrl, proxy)}"`,
    );
}

function proxiedHref(
  href: string,
  baseUrl: URL,
  proxy: (u: string) => string,
): string {
  try {
    const abs = new URL(href, baseUrl);
    return proxy(abs.toString());
  } catch {
    return href;
  }
}

const webProxy = new Hono<{ Variables: Variables }>();
webProxy.use('*', authMiddleware);

// 演示白名单（前端下拉用）
webProxy.get('/allowlist', (c) => {
  const user = c.get('user') as AuthUser;
  const isAdmin = user.role === 'admin';
  return c.json({
    isAdmin,
    demoSites: isAdmin ? [] : Array.from(DEMO_ALLOWLIST_HOSTS),
  });
});

webProxy.get('/', async (c) => {
  const user = c.get('user') as AuthUser;
  const isAdmin = user.role === 'admin';
  const rawUrl = c.req.query('url') || '';
  if (!rawUrl) return c.json({ error: '缺少 url 参数' }, 400);

  try {
    const { url } = await validateTarget(rawUrl, isAdmin);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    let resp: Response;
    try {
      resp = await fetch(url.toString(), {
        signal: controller.signal,
        redirect: 'follow',
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
          Accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
          'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
        },
      });
    } finally {
      clearTimeout(timer);
    }

    if (!resp.ok) {
      return c.json(
        { error: `目标站点返回 ${resp.status}` },
        502,
      );
    }

    const contentType = resp.headers.get('content-type') || '';
    // 非 HTML/JSON/文本类不代理（图片等直接走原站更稳）
    if (
      !/text\/html|application\/xhtml|application\/json|text\/plain|text\/xml|application\/xml/.test(
        contentType,
      )
    ) {
      return c.json(
        { error: `暂不支持预览该内容类型（${contentType.split(';')[0]}）` },
        415,
      );
    }

    const finalUrl = resp.url || url.toString();
    const buffer = await resp.arrayBuffer();
    if (buffer.byteLength > MAX_BODY_BYTES) {
      return c.json({ error: '页面内容超过 5MB，暂不支持预览' }, 413);
    }
    const charsetMatch = /charset=([\w-]+)/i.exec(contentType);
    let text: string;
    try {
      text = new TextDecoder(charsetMatch?.[1] || 'utf-8').decode(buffer);
    } catch {
      text = new TextDecoder('utf-8').decode(buffer);
    }

    const isHtml = /text\/html|application\/xhtml/.test(contentType);
    const selfOrigin = new URL(c.req.url).origin;
    const body = isHtml
      ? rewriteHtml(text, new URL(finalUrl), selfOrigin)
      : text;

    return c.body(body, 200, {
      'Content-Type': isHtml
        ? 'text/html; charset=utf-8'
        : contentType,
      // 静态预览沙箱：禁脚本/插件/表单；允许同源代理资源 + 外链图片样式
      'Content-Security-Policy':
        "default-src 'self' data:; script-src 'none'; object-src 'none'; frame-ancestors 'self'; form-action 'none'; img-src * data:; style-src * 'unsafe-inline'; font-src *",
      'X-Content-Type-Options': 'nosniff',
      'X-Proxy-Final-Url': finalUrl,
      'Cache-Control': 'no-store',
    });
  } catch (err) {
    if (err instanceof ProxyError) {
      return c.json({ error: err.message }, err.status as 400);
    }
    if ((err as Error)?.name === 'AbortError') {
      return c.json({ error: '目标站点响应超时' }, 504);
    }
    logger.warn({ err }, 'web proxy failed');
    return c.json({ error: '代理请求失败' }, 502);
  }
});

export default webProxy;
