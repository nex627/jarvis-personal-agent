import { tenantBucket } from './tenant-collections.js';

type LockState = {
  tail: Promise<void>;
  references: number;
};

const capabilityLocks = new Map<string, LockState>();

export function userCapabilityLockKey(userId: string): string {
  return `user:${userId}`;
}

export const SYSTEM_CAPABILITY_LOCK_KEY = 'system';

async function acquireCapabilityLock(rawKey: string): Promise<() => void> {
  // 🔴 按租户隔离（N4-4）：`'system'` 是全局互斥键。两家共用一把时，A 的
  // 系统级 capability 变更会把 B 的同类变更排队（持锁跨 await 时等待被放大）。
  // 前缀加在内部，调用点与字典序（防死锁的那一套）都不用动。
  const key = `${tenantBucket()}\u0000${rawKey}`;
  let state = capabilityLocks.get(key);
  if (!state) {
    state = { tail: Promise.resolve(), references: 0 };
    capabilityLocks.set(key, state);
  }
  state.references += 1;
  const previous = state.tail;
  let releaseGate!: () => void;
  const gate = new Promise<void>((resolve) => {
    releaseGate = resolve;
  });
  state.tail = previous.then(() => gate);
  await previous;

  let released = false;
  return () => {
    if (released) return;
    released = true;
    releaseGate();
    state!.references -= 1;
    if (state!.references === 0 && capabilityLocks.get(key) === state) {
      capabilityLocks.delete(key);
    }
  };
}

/**
 * Serializes Agent policy validation/commit with capability mutations. Keys
 * are acquired lexically so operations spanning system + user scopes cannot
 * deadlock with single-scope mutations.
 */
export async function withCapabilityScopeLocks<T>(
  keys: string[],
  operation: () => Promise<T> | T,
): Promise<T> {
  const ordered = Array.from(new Set(keys)).sort();
  const releases: Array<() => void> = [];
  try {
    for (const key of ordered) releases.push(await acquireCapabilityLock(key));
    return await operation();
  } finally {
    for (let index = releases.length - 1; index >= 0; index -= 1) {
      releases[index]();
    }
  }
}
