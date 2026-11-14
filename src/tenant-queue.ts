// 每租户一个 GroupQueue（N2-1）
//
// 为什么必须一租户一实例：`GroupQueue` 的全部状态都以 **chatJid** 为键，
// 而 jid 在进程内**不唯一** —— 每个租户的第一个 admin 都会拿到字面量
// `web:main`、folder 都是 `main`（见 db.ts 的 home group 逻辑）。
// 单实例下两家共用同一条 GroupState：queryId / 进程 / 容器名 / pendingMessages
// / stopped 标志全部互相覆盖，A 的 runner 去轮询 A 的 IPC 目录而消息被写进 B 的，
// 表现是「消息静默丢失」+「发送落到别人的容器」。
//
// 为什么用 Proxy 而不是把 61 个方法改成带租户参数：业务侧 600+ 处 `queue.xxx()`
// 调用点一行都不用改，租户解析收敛在 get 里（与 db.ts 的 Proxy 同一手法）。
//
// 🔴 装配回放：`GroupQueue` 的回调是构造后注入的（setProcessMessagesFn /
// setOnContainerExit / setSerializationKeyResolver ...）。启动期这些调用发生在
// **无租户上下文**下，只会落到一个匿名实例上；新建租户实例时必须把同一批
// 装配再放一遍，否则该租户的队列没有回调 —— 不报错，只是永远不处理消息。
// 这是本文件最容易出错的地方，别删 `wire()` 的回放。

import { GroupQueue } from './group-queue.js';
import { logger } from './logger.js';
import {
  DEFAULT_TENANT_ID,
  TenantContextMissingError,
  currentTenant,
  isSaasMode,
} from './tenant-context.js';

/** 无租户上下文时（启动装配 / 未按租户遍历的调用）使用的独立桶 */
const ANONYMOUS = '__anonymous__';

const instances = new Map<string, GroupQueue>();
/** 启动期的装配调用，用于回放到后续创建的租户实例 */
const wiring: Array<(q: GroupQueue) => void> = [];

/** `setXxx(fn)` 是装配，`setMessageRetrySnapshot(jid, snap)` 不是 */
function isWiringCall(prop: string, args: unknown[]): boolean {
  return /^set[A-Z]/.test(prop) && typeof args[0] === 'function';
}

function tenantForKey(): string {
  const ctx = currentTenant();
  if (ctx !== undefined) return ctx;
  // private：历史单租户行为，永远 default
  if (!isSaasMode()) return DEFAULT_TENANT_ID;
  // saas 下无上下文：启动装配阶段这是正常的；运行期出现则是某处没按租户遍历，
  // 落到匿名桶而不是 default，避免静默读写某个真实租户的队列。
  return ANONYMOUS;
}

function instanceFor(id: string): GroupQueue {
  let q = instances.get(id);
  if (!q) {
    q = new GroupQueue();
    for (const apply of wiring) apply(q);
    instances.set(id, q);
    if (id !== ANONYMOUS) {
      logger.debug({ tenant: id, wired: wiring.length }, 'GroupQueue instance created');
    }
  }
  return q;
}

/**
 * 租户感知的队列。
 *
 * - private：始终是同一个实例，与改造前完全等价
 * - saas：按 ALS 上下文取本租户的实例
 */
export const tenantQueue: GroupQueue = new Proxy({} as GroupQueue, {
  get(_target, prop, _receiver) {
    const owner = tenantForKey();
    const inst = instanceFor(owner);
    const value = Reflect.get(inst, prop, inst) as unknown;
    if (typeof value !== 'function') return value;
    const name = String(prop);
    return (...args: unknown[]) => {
      // 只回放「启动期、无租户」的装配；租户内的临时覆盖不回放给别人
      if (owner === ANONYMOUS && isWiringCall(name, args)) {
        wiring.push((q) => (q as unknown as Record<string, Function>)[name](...args));
      }
      return (value as Function).apply(inst, args);
    };
  },
});

/** 已存在的租户实例 id（测试/诊断用） */
export function listQueueTenants(): string[] {
  return [...instances.keys()];
}

/**
 * 关停所有租户的队列。
 *
 * 不能只用 `queue.shutdown()`：那只会关掉「当前上下文」那一个。进程退出时
 * 每个租户的容器都要被优雅停掉，否则 docker 里留一堆孤儿。
 */
export async function shutdownAllQueues(gracePeriodMs: number): Promise<void> {
  const all = [...instances.entries()];
  if (all.length === 0) return;
  const results = await Promise.allSettled(
    all.map(([id, q]) =>
      q.shutdown(gracePeriodMs).catch((err) => {
        logger.warn({ err, tenant: id }, 'Queue shutdown failed for tenant');
        throw err;
      }),
    ),
  );
  const failed = results.filter((r) => r.status === 'rejected').length;
  logger.info({ tenants: all.length, failed }, 'All tenant queues shut down');
}

/** 测试用：清空实例与装配记录 */
export function resetQueuesForTest(): void {
  instances.clear();
  wiring.length = 0;
}

/** 测试用：取某租户的实例（用于断言装配确实回放了） */
export function __queueInstanceForTest(tenantId: string): GroupQueue | undefined {
  return instances.get(tenantId);
}

/** 诊断：已记录的装配项数量 */
export function queuedWiringCount(): number {
  return wiring.length;
}

export { TenantContextMissingError };
