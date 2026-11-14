// HC-OWN ──────────────────────────────────────────────────────────────────
// 本平台新增文件（非上游文件，请勿被上游覆盖）。需求: HC-ARCH-01 / A5-②
//
// 按租户的运行时状态（消息游标 / 会话 / 群组）。
//
// 为什么单独成模块：这几份状态原先是 index.ts 里的进程级变量，而 index.ts 是
// 入口文件（import 即执行 main()），无法被单测直接引用。抽出来之后既能被 index
// 复用，也能独立验证隔离性。
//
// 数据源本身在 DB（router_state / sessions / registered_groups），**DB 已按租户
// 分库**；问题只在内存镜像 —— loadState() 只在某一个租户上下文里跑过一次，
// 于是所有租户共用同一份内存。后果隐蔽：拿 A 的游标查 B 的库 → 漏消息（游标太新）
// 或重复处理（太旧），不报错，只是消息不可靠。
//
// 做法：状态装进 Map<tenantId, State>，五个导出变量套 Proxy，每次读写按当前
// 异步上下文的租户解析 —— 业务侧 400+ 处 `sessions[jid]` 的读写无需改动。
// ──────────────────────────────────────────────────────────────────────────

import { currentTenant, DEFAULT_TENANT_ID } from './tenant-context.js';
import type { MessageCursor, RegisteredGroup } from './types.js';

export interface TenantRuntimeState {
  globalMessageCursor: MessageCursor;
  sessions: Record<string, string>;
  registeredGroups: Record<string, RegisteredGroup>;
  lastAgentTimestamp: Record<string, MessageCursor>;
  lastCommittedCursor: Record<string, MessageCursor>;
}

const _tenantRuntime = new Map<string, TenantRuntimeState>();

/**
 * 当前异步上下文的租户；private 下无上下文，回落 default（与历史单租户语义一致）。
 *
 * 🔴 **与 `tenantBucket()`（tenant-collections.ts）的策略不同，不要混用**：
 *   - 本函数：无上下文 → 回落 `default`。同一段无上下文的代码会**静默读写
 *     default 租户的状态**。
 *   - `tenantBucket()`：saas 下无上下文 → `__anonymous__` 独立桶，不碰任何
 *     真实租户（静默不生效，但绝不串数据）。
 *
 * 历史原因：本函数是 A5 阶段引入的，`registeredGroups` / `sessions` 等 400+
 * 处调用都依赖它，改成 fail-closed 会大面积崩，故保留。
 *
 * **新增无上下文调用点前必须确认**：如果那段代码可能在请求之外执行
 * （shutdown / 启动期 / 未包 runForEachTenant 的定时器），不要直接调本函数，
 * 而应显式逐租户遍历。shutdown 系列已经这么做了（见 index.ts 的
 * stopAllStreamingBuffers / disconnectAllTenants / closeAllIpcWatchers /
 * shutdownAllQueues / shutdownTerminals）。
 */
export function runtimeTenantId(): string {
  return currentTenant() ?? DEFAULT_TENANT_ID;
}

function runtimeState(): TenantRuntimeState {
  const t = runtimeTenantId();
  let s = _tenantRuntime.get(t);
  if (!s) {
    s = {
      globalMessageCursor: { timestamp: '', id: '', sequence: 0 },
      sessions: {},
      registeredGroups: {},
      lastAgentTimestamp: {},
      lastCommittedCursor: {},
    };
    _tenantRuntime.set(t, s);
  }
  return s;
}

/** 已分配运行态槽位的租户（诊断 / 测试用） */
export function listRuntimeStateTenants(): string[] {
  return [..._tenantRuntime.keys()];
}

/** 清空某租户（或不传则全部）的运行态，仅测试 / 热重载用 */
export function clearRuntimeState(tenantId?: string): void {
  if (tenantId === undefined) {
    _tenantRuntime.clear();
    return;
  }
  _tenantRuntime.delete(tenantId);
}

/**
 * `Record<string, T>` 形态的租户代理。
 *
 * 必须实现 ownKeys + getOwnPropertyDescriptor：业务侧存在
 * `Object.entries/keys/values(sessions)`、`{ ...sessions }`、`for...in`
 * 这类整体遍历，只做 get/set 会让它们看到空对象。
 * descriptor 统一置 configurable:true，否则 Proxy 的 invariant 检查会抛 TypeError。
 */
function tenantRecordProxy<T>(
  pick: (s: TenantRuntimeState) => Record<string, T>,
): Record<string, T> {
  return new Proxy({} as Record<string, T>, {
    get(_t, prop) {
      const target = pick(runtimeState());
      const v = Reflect.get(target as object, prop);
      return typeof v === 'function'
        ? (v as (...a: unknown[]) => unknown).bind(target)
        : v;
    },
    set(_t, prop, value) {
      return Reflect.set(pick(runtimeState()) as object, prop, value);
    },
    deleteProperty(_t, prop) {
      return Reflect.deleteProperty(pick(runtimeState()) as object, prop);
    },
    has(_t, prop) {
      return Reflect.has(pick(runtimeState()) as object, prop);
    },
    ownKeys() {
      return Reflect.ownKeys(pick(runtimeState()) as object);
    },
    getOwnPropertyDescriptor(_t, prop) {
      const d = Reflect.getOwnPropertyDescriptor(
        pick(runtimeState()) as object,
        prop,
      );
      return d ? { ...d, configurable: true } : undefined;
    },
  });
}

/** 全局消息游标的租户代理（对象形态，只需 get/set/遍历） */
function tenantCursorProxy(): MessageCursor {
  return new Proxy({} as MessageCursor, {
    get(_t, prop) {
      return Reflect.get(runtimeState().globalMessageCursor as object, prop);
    },
    set(_t, prop, value) {
      return Reflect.set(
        runtimeState().globalMessageCursor as object,
        prop,
        value,
      );
    },
    ownKeys() {
      return Reflect.ownKeys(runtimeState().globalMessageCursor as object);
    },
    getOwnPropertyDescriptor(_t, prop) {
      const d = Reflect.getOwnPropertyDescriptor(
        runtimeState().globalMessageCursor as object,
        prop,
      );
      return d ? { ...d, configurable: true } : undefined;
    },
  });
}

export const globalMessageCursor = tenantCursorProxy();
export const sessions = tenantRecordProxy<string>((s) => s.sessions);
export const registeredGroups = tenantRecordProxy<RegisteredGroup>(
  (s) => s.registeredGroups,
);
export const lastAgentTimestamp = tenantRecordProxy<MessageCursor>(
  (s) => s.lastAgentTimestamp,
);
// Recovery-safe cursor: only advances when an agent actually finishes processing.
// recoverPendingMessages() uses this to detect IPC-injected but unprocessed messages.
export const lastCommittedCursor = tenantRecordProxy<MessageCursor>(
  (s) => s.lastCommittedCursor,
);

/** 整体替换当前租户的全局消息游标（原 `globalMessageCursor = x` 的替代） */
export function replaceGlobalMessageCursor(next: MessageCursor): void {
  runtimeState().globalMessageCursor = next;
}

/** 整体替换当前租户的某个 Record（原 `sessions = y` 这类语句的替代） */
export function replaceRuntimeRecord<
  K extends
    | 'sessions'
    | 'registeredGroups'
    | 'lastAgentTimestamp'
    | 'lastCommittedCursor',
>(key: K, next: TenantRuntimeState[K]): void {
  runtimeState()[key] = next;
}
