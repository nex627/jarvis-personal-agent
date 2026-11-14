// 数据源状态机（A 包：数据诚信）
//
// 背景：四个业务页原来在接口失败时静默回退到内置示例数据，界面上只有一枚
// 10px 琥珀徽标区分，用户很容易把示例当成真实业务。这个 hook 把「数据来源」
// 变成显式状态机：
//
//   loading → 首次加载中
//   real    → 真实接口数据可用
//   empty   → 真实接口可用，但结果为空（页面自行渲染空态）
//   error   → 接口失败 **且不是显式示例模式** → 只给原因，**绝不透传示例数据**
//   demo    → 用户显式要求看示例（?demo=1 或 localStorage demo-mode=1）
//
// 关键约束：`source === 'demo'` 只有在「显式示例模式」下才会把 data 交给页面；
// 否则一律降级为 error。这条是数据诚信的底线，不要在调用方绕开。

import { useCallback, useEffect, useRef, useState } from 'react';

export type DataState = 'loading' | 'real' | 'empty' | 'error' | 'demo';

/** fetcher 的返回约定（各页 services 里的 *BoardLoadResult 已符合该形状） */
export interface DataSourcePayload<T> {
  source: 'real' | 'demo';
  /** 失败原因（给用户看的一句话） */
  reason?: string;
  data: T;
}

export interface UseDataSourceOptions<T> {
  /** 触发重新拉取的依赖（如当前用户 id）；默认只在挂载时拉一次 */
  deps?: readonly unknown[];
  /** 判断真实数据是否为空集；返回 true 时 state = 'empty'（data 仍会透传） */
  isEmpty?: (data: T) => boolean;
}

export interface UseDataSourceResult<T> {
  state: DataState;
  data: T | null;
  /** 给用户看的失败原因（state === 'error' 时有值） */
  error: string;
  /** 是否处于显式示例模式（且真的在用示例数据） */
  isDemo: boolean;
  /** 用户是否显式要求示例（?demo=1 或 demo-mode=1），与实际数据源无关 */
  demoRequested: boolean;
  /** 是否可以直接渲染业务数据（real / empty / demo） */
  hasData: boolean;
  /** 请求进行中（首次加载后再次刷新时为 true，不改变 state 以免闪屏） */
  refreshing: boolean;
  /** 重新拉取；返回是否拿到可用数据 */
  refresh: () => Promise<boolean>;
}

/** 示例模式标记（跨页面共享） */
export const DEMO_MODE_STORAGE_KEY = 'demo-mode';

/** 是否处于「显式示例模式」：URL ?demo=1 或 localStorage demo-mode=1 */
export function isExplicitDemoMode(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const fromUrl = new URLSearchParams(window.location.search).get('demo');
    if (fromUrl === '1') return true;
  } catch {
    /* 非浏览器环境忽略 */
  }
  try {
    return window.localStorage.getItem(DEMO_MODE_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

/** 进入显式示例模式（写 localStorage，便于整站一致） */
export function enterDemoMode(): void {
  try {
    window.localStorage.setItem(DEMO_MODE_STORAGE_KEY, '1');
  } catch {
    /* 隐私模式下忽略 */
  }
}

/** 退出显式示例模式（清标记 + 去掉 URL 上的 ?demo=1） */
export function exitDemoMode(): void {
  try {
    window.localStorage.removeItem(DEMO_MODE_STORAGE_KEY);
  } catch {
    /* ignore */
  }
  if (typeof window === 'undefined') return;
  try {
    const url = new URL(window.location.href);
    if (url.searchParams.has('demo')) {
      url.searchParams.delete('demo');
      window.history.replaceState(window.history.state, '', url.toString());
    }
  } catch {
    /* ignore */
  }
}

function errorMessage(err: unknown): string {
  if (typeof err === 'object' && err !== null && 'message' in err) {
    const message = String((err as { message?: unknown }).message ?? '').trim();
    if (message) return message;
  }
  if (typeof err === 'string' && err.trim()) return err.trim();
  return '数据加载失败';
}

/**
 * 统一的数据源 hook。
 *
 * @param fetcher 拉取函数；**建议用 useCallback 包裹并配合 `opts.deps`**，
 *                否则 hook 内部只在 mount / deps 变化时调用（不会每次渲染都拉）。
 */
export function useDataSource<T>(
  fetcher: () => Promise<DataSourcePayload<T>>,
  opts: UseDataSourceOptions<T> = {},
): UseDataSourceResult<T> {
  const [state, setState] = useState<DataState>('loading');
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState('');
  const [refreshing, setRefreshing] = useState(false);

  // fetcher / isEmpty 放 ref：调用方即使传内联函数也不会造成 effect 抖动
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;
  const isEmptyRef = useRef(opts.isEmpty);
  isEmptyRef.current = opts.isEmpty;

  const inFlight = useRef(false);
  const run = useCallback(async (): Promise<boolean> => {
    // 简单去重：同一时刻只保留一次请求（重试按钮连点不会打爆后端）
    if (inFlight.current) return false;
    inFlight.current = true;
    setRefreshing(true);
    try {
      const result = await fetcherRef.current();
      if (result.source === 'real') {
        const isEmpty = isEmptyRef.current?.(result.data) ?? false;
        setData(result.data);
        setError('');
        setState(isEmpty ? 'empty' : 'real');
        return true;
      }
      // ── demo 分支 ──
      if (isExplicitDemoMode()) {
        setData(result.data);
        setError('');
        setState('demo');
        return true;
      }
      // 非显式示例模式：把示例数据挡在门外，只把原因交给页面
      setData(null);
      setError(result.reason?.trim() || '数据加载失败');
      setState('error');
      return false;
    } catch (err) {
      setData(null);
      setError(errorMessage(err));
      setState('error');
      return false;
    } finally {
      inFlight.current = false;
      setRefreshing(false);
    }
  }, []);

  const deps = opts.deps ?? [];
  useEffect(() => {
    void run();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- deps 由调用方声明
  }, deps);

  const isDemo = state === 'demo';
  const hasData = state === 'real' || state === 'empty' || state === 'demo';
  const demoRequested = isExplicitDemoMode();

  return {
    state,
    data,
    error,
    isDemo,
    demoRequested,
    hasData,
    refreshing,
    refresh: run,
  };
}
