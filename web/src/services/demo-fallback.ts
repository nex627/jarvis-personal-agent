// 本地「真实为空 → 回退样例」机制（docs/145 §3.1 / §5 第三层 #3）
//
// 背景：本地 Odoo 库只落了部分模块（订单 / 客户 / 采购 / 发票有真实数据），
// 报价、项目、单证、收付款、邮件活动、网站内容这几块是空的。原型截图里那些
// 金额、进度、单证份数都是原型自带的样例，于是「版式做完了但看起来差很多」。
//
// 这个机制在 **HTTP 读接口** 这一层兜底：GET 返回「真实但为空」时，换成样例数据，
// 并让页面顶部出现一条通栏提示（DemoFallbackBanner），明确告知这不是真实业务。
//
// 四条红线：
//   1. 只拦 GET。写操作（POST/PUT/PATCH/DELETE）一律不碰，绝不伪造成功。
//   2. 只在「真实可用但为空」时兜底。接口报错仍然报错——错误不能被样例盖住。
//   3. 只覆盖登记过的路径（见 demo-fallback-fixtures.ts），不做通配。
//   4. 默认只在本地实例（localhost / 127.0.0.1）启用；线上要显式打开才生效。
//
// 关掉：提示条上的「只看真实数据」，等价于 localStorage['demo-fallback']='0'。

import { DEMO_FALLBACK_ENTRIES } from './demo-fallback-fixtures';

export const DEMO_FALLBACK_KEY = 'demo-fallback';
const DEMO_FALLBACK_EVENT = 'demo-fallback-change';

export interface DemoFallbackHit {
  /** 命中的路径（如 /api/business/quotations） */
  path: string;
  /** 给用户看的模块名（如「报价单」） */
  label: string;
}

/** 已命中回退的路径 → 模块名（按当前页面路径分组，避免跨页串味） */
const hitsByPage = new Map<string, Map<string, string>>();

function currentPageKey(): string {
  if (typeof window === 'undefined') return '';
  return window.location.pathname;
}

function notify(): void {
  if (typeof window === 'undefined') return;
  try {
    window.dispatchEvent(new CustomEvent(DEMO_FALLBACK_EVENT));
  } catch {
    /* 老浏览器忽略 */
  }
}

/** 本地实例判定：默认只在本地启用，线上要显式开 */
function isLocalInstance(): boolean {
  if (typeof window === 'undefined') return false;
  const host = window.location.hostname;
  return (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local')
  );
}

/**
 * 回退是否启用。
 * 优先级：localStorage 显式值 > 本地实例默认开 > 其它环境默认关。
 */
export function isDemoFallbackEnabled(): boolean {
  if (typeof window === 'undefined') return false;
  // `?demo=1` 是既有的「显式示例模式」入口，这里复用它来临时恢复回退——
  // 用户点了「只看真实数据」之后，加一个参数就能改回来，不必翻控制台。
  try {
    if (new URLSearchParams(window.location.search).get('demo') === '1') return true;
  } catch {
    /* 非浏览器环境忽略 */
  }
  try {
    const raw = window.localStorage.getItem(DEMO_FALLBACK_KEY);
    if (raw === '1') return true;
    if (raw === '0') return false;
  } catch {
    /* 隐私模式：走默认值 */
  }
  return isLocalInstance();
}

/** 开关回退；true=空库时显示样例，false=只显示真实（空态） */
export function setDemoFallbackEnabled(enabled: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(DEMO_FALLBACK_KEY, enabled ? '1' : '0');
  } catch {
    /* ignore */
  }
  if (!enabled) hitsByPage.clear();
  notify();
}

/** 订阅回退状态变化（开关切换 / 新页面命中样例时触发） */
export function subscribeDemoFallback(listener: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const handler = () => listener();
  window.addEventListener(DEMO_FALLBACK_EVENT, handler);
  // 多标签页同步：另一个标签关掉了回退，这里也要跟着变
  const storageHandler = (e: StorageEvent) => {
    if (e.key === DEMO_FALLBACK_KEY) listener();
  };
  window.addEventListener('storage', storageHandler);
  return () => {
    window.removeEventListener(DEMO_FALLBACK_EVENT, handler);
    window.removeEventListener('storage', storageHandler);
  };
}

/** 当前页面命中的回退模块名（去重） */
export function demoFallbackLabelsFor(pagePath: string): string[] {
  const page = hitsByPage.get(pagePath);
  if (!page) return [];
  return Array.from(new Set(page.values()));
}

/** 全站命中过的模块名（提示条上的「本页之外」计数用） */
export function demoFallbackLabelsAll(): string[] {
  const all = new Set<string>();
  for (const page of hitsByPage.values()) {
    for (const label of page.values()) all.add(label);
  }
  return Array.from(all);
}

/** 清空命中记录（关掉回退或调试时用） */
export function clearDemoFallbackHits(): void {
  hitsByPage.clear();
  notify();
}

function recordHit(rawPath: string, label: string): void {
  const page = currentPageKey();
  let entry = hitsByPage.get(page);
  if (!entry) {
    entry = new Map<string, string>();
    hitsByPage.set(page, entry);
  }
  if (entry.get(rawPath) === label) return;
  entry.set(rawPath, label);
  notify();
}

/** 样例数据条目：命中路径 / 空值判定 / 样例构造 */
export interface DemoFallbackEntry {
  /** 精确匹配的路径（不含 basePath 与 query），如 /api/business/quotations */
  path: string;
  /** 模块名（提示条上展示） */
  label: string;
  /** 判断这次响应算不算「真实但为空」 */
  isEmpty: (payload: unknown) => boolean;
  /** 样例数据（形状必须与真实接口一致，页面才能照常渲染） */
  build: () => unknown;
  /**
   * 限定生效的前端路由前缀。不填=所有页面。
   * 用途：订单中心的销售订单页也会顺带拉一次报价单（同一条数据管线），
   * 但那一页并不展示报价，不能因此挂上「报价单样例」的通栏。
   */
  routes?: string[];
}

// 放在文件底部 import 会形成循环依赖，这里用延迟引入：
// fixtures 只依赖类型与纯数据，不依赖本文件。
function findEntry(pathname: string): DemoFallbackEntry | undefined {
  return DEMO_FALLBACK_ENTRIES.find((entry) => entry.path === pathname);
}

/** 该条目是否对当前前端路由生效（routes 未填=全站生效） */
function entryAppliesToCurrentRoute(entry: DemoFallbackEntry): boolean {
  if (!entry.routes?.length) return true;
  if (typeof window === 'undefined') return false;
  const here = window.location.pathname;
  return entry.routes.some((prefix) => here === prefix || here.startsWith(`${prefix}/`));
}

/**
 * 给 GET 响应做一次「空 → 样例」替换。
 * 任何异常都必须原样返回 payload：兜底逻辑不能成为新的故障点。
 */
export function applyDemoFallback<T>(path: string, payload: T): T {
  try {
    if (!payload || typeof payload !== 'object') return payload;
    const pathname = path.split('?')[0];
    const entry = findEntry(pathname);
    if (!entry) return payload;
    if (!isDemoFallbackEnabled()) return payload;
    if (!entryAppliesToCurrentRoute(entry)) return payload;
    if (!entry.isEmpty(payload)) return payload;
    const demo = entry.build();
    if (!demo) return payload;
    recordHit(pathname, entry.label);
    return demo as T;
  } catch {
    return payload;
  }
}
