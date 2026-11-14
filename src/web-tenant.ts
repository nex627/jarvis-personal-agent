// Web 层的租户判定（N1）
//
// 为什么单独成文件：`/api/*` 走 Hono 中间件，租户上下文由中间件建立；但
// WebSocket 的 upgrade 与之后每一帧都是独立 socket 事件，不经过中间件链。
// 这层判定原本写在 web.ts 里，无法单测（web.ts 导入即挂载全部路由）。
//
// 抽出来的都是纯函数：不碰 db、不碰 ALS 状态，租户来源与模式由调用方注入。
// 这样单测可以直接断言「SaaS 下解析不到租户必须拒绝」这条安全规则。

import {
  DEFAULT_TENANT_ID,
  currentTenant,
  resolveTenantFromHeaders,
  runWithTenant,
} from './tenant-context.js';
import { IS_SAAS } from './config.js';

export interface TenantResolutionDeps {
  /** 是否 SaaS 模式。测试注入，生产用 IS_SAAS。 */
  isSaas: boolean;
  /** 请求头 → 租户。测试注入，生产用 resolveTenantFromHeaders。 */
  resolveFromHeaders?: (
    headers: Record<string, string | string[] | undefined> | undefined,
  ) => string | undefined;
  /** 当前 ALS 租户。测试注入，生产用 currentTenant。 */
  current?: () => string | undefined;
}

const defaultDeps: TenantResolutionDeps = {
  isSaas: IS_SAAS,
  resolveFromHeaders: resolveTenantFromHeaders,
  current: currentTenant,
};

/**
 * 解析 WebSocket 连接所属租户。
 *
 * - 有网关注入的头 → 该租户
 * - private 模式 → 通常 undefined（无租户概念，调用方不包 ALS）
 * - SaaS 模式且解析不到 → **undefined，调用方必须拒绝连接**
 *
 * 🔴 SaaS 下解析失败不能回落 default：那等于让没有上下文的连接进入消息
 * 循环，第一次查库就抛错；若将来有人「修」成回落，就变成静默读写 default
 * 租户 —— 跨租户写入里最危险的形态。
 */
export function resolveConnectionTenant(
  headers: Record<string, string | string[] | undefined> | undefined,
  deps: TenantResolutionDeps = defaultDeps,
): string | undefined {
  const fromHeader = (deps.resolveFromHeaders ?? resolveTenantFromHeaders)(headers);
  if (fromHeader) return fromHeader;
  if (deps.isSaas) return undefined;
  return (deps.current ?? currentTenant)();
}

/** SaaS 下握手阶段解析不到租户必须拒绝。private 永不拒绝。 */
export function shouldRejectConnection(
  tenantId: string | undefined,
  deps: Pick<TenantResolutionDeps, 'isSaas'> = defaultDeps,
): boolean {
  return deps.isSaas && tenantId === undefined;
}

/**
 * 有租户就包一层 ALS，没有就直通。
 *
 * private 模式下 tenantId 恒为 undefined ⇒ **不进 ALS**，保证未改造前的
 * 「无上下文 + 回落 default」路径与历史完全一致（零行为变化）。
 */
export function withTenant<T>(tenantId: string | undefined, fn: () => T): T {
  return tenantId === undefined ? fn() : runWithTenant(tenantId, fn);
}

/**
 * 本次广播的目标租户。
 *
 * SaaS 下无 ALS 上下文（例如尚未按租户遍历的定时器）时返回 undefined，
 * 调用方**丢弃这次广播**（fail-closed），而不是按 default 发出去。
 * private 下恒为 default，与历史行为一致。
 */
export function broadcastTargetTenant(
  deps: Pick<TenantResolutionDeps, 'isSaas' | 'current'> = defaultDeps,
): string | undefined {
  const current = (deps.current ?? currentTenant)();
  if (current !== undefined) return current;
  return deps.isSaas ? undefined : DEFAULT_TENANT_ID;
}

/** 该客户端是否应收到目标租户的广播。跨租户必须为 false（且不触发会话校验）。 */
export function shouldDeliverToClient(
  clientTenant: string | undefined,
  targetTenant: string | undefined,
): boolean {
  if (targetTenant === undefined) return false;
  if (clientTenant === undefined) return false;
  return clientTenant === targetTenant;
}
