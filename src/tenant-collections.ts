// 租户分桶的集合与单例（N2-3）
//
// 背景：web 层有一批「以 chatJid 为键」的进程级状态（流式投影、终端会话）。
// chatJid 在进程内**不唯一** —— 每个租户的第一个 admin 都叫 `web:main`。
// 于是 A 刷新页面会收到 B 正在生成的 partialText，B 打开终端会拿到 A 的容器名。
//
// 为什么不改 jid 本身：jid 会入库、进前端 URL、进外部渠道协议。前缀只留在
// 进程内，出圈一律还原成原 jid。
//
// 两个工具：
//   - `TenantMap<V>`   给 Map 加一层租户维度，API 与 Map 一致（含迭代）
//   - `perTenant(fn)`  给类实例加一层租户维度（方法自动 bind 到实例）
//
// 🔴 `perTenant` 的 get 必须把方法 bind 到实例。否则 `this` 指向 Proxy，
// 实例私有字段全部 undefined —— 现象是「调用不报错但状态永远为空」。

import { logger } from './logger.js';
import { DEFAULT_TENANT_ID, currentTenant, isSaasMode } from './tenant-context.js';

/** 无租户上下文时使用的独立桶（启动期 / 未按租户遍历的调用） */
const ANONYMOUS = '__anonymous__';

/**
 * 当前上下文对应的分桶键。
 *
 * private → 恒为 default（与历史单租户行为等价）
 * saas 有上下文 → 该租户
 * saas 无上下文 → 匿名桶，**不回落任何真实租户**（回落等于静默串数据）
 */
export function tenantBucket(): string {
  const ctx = currentTenant();
  if (ctx !== undefined) return ctx;
  return isSaasMode() ? ANONYMOUS : DEFAULT_TENANT_ID;
}

/**
 * 租户维度的 Map。
 *
 * 用法与 `Map` 完全一致：`get/set/has/delete/clear/size` 以及
 * `for (const [k, v] of m)` / `keys()` / `values()` / `entries()`。
 * 迭代只看到**当前租户**的条目，键是原始键（无前缀泄漏）。
 */
export class TenantMap<V> {
  private readonly buckets = new Map<string, Map<string, V>>();

  private bucket(create: boolean): Map<string, V> | undefined {
    const id = tenantBucket();
    let m = this.buckets.get(id);
    if (!m && create) {
      m = new Map<string, V>();
      this.buckets.set(id, m);
    }
    return m;
  }

  get size(): number {
    return this.bucket(false)?.size ?? 0;
  }

  get(key: string): V | undefined {
    return this.bucket(false)?.get(key);
  }

  set(key: string, value: V): this {
    this.bucket(true)!.set(key, value);
    return this;
  }

  has(key: string): boolean {
    return this.bucket(false)?.has(key) ?? false;
  }

  delete(key: string): boolean {
    return this.bucket(false)?.delete(key) ?? false;
  }

  clear(): void {
    this.bucket(false)?.clear();
  }

  keys(): IterableIterator<string> {
    return (this.bucket(false) ?? new Map<string, V>()).keys();
  }

  values(): IterableIterator<V> {
    return (this.bucket(false) ?? new Map<string, V>()).values();
  }

  entries(): IterableIterator<[string, V]> {
    return (this.bucket(false) ?? new Map<string, V>()).entries();
  }

  [Symbol.iterator](): IterableIterator<[string, V]> {
    return this.entries();
  }

  /** 遍历所有租户的条目（仅关停/诊断用；键仍是原始键） */
  allEntries(): Array<[string, string, V]> {
    const out: Array<[string, string, V]> = [];
    for (const [tenant, m] of this.buckets) {
      for (const [k, v] of m) out.push([tenant, k, v]);
    }
    return out;
  }

  /** 已出现的租户桶（测试/诊断） */
  tenants(): string[] {
    return [...this.buckets.keys()];
  }
}

/**
 * 租户维度的 Set。用法与 `Set` 一致。
 */
export class TenantSet<V> {
  private readonly buckets = new Map<string, Set<V>>();

  private bucket(create: boolean): Set<V> | undefined {
    const id = tenantBucket();
    let s = this.buckets.get(id);
    if (!s && create) {
      s = new Set<V>();
      this.buckets.set(id, s);
    }
    return s;
  }

  get size(): number {
    return this.bucket(false)?.size ?? 0;
  }

  add(value: V): this {
    this.bucket(true)!.add(value);
    return this;
  }

  has(value: V): boolean {
    return this.bucket(false)?.has(value) ?? false;
  }

  delete(value: V): boolean {
    return this.bucket(false)?.delete(value) ?? false;
  }

  clear(): void {
    this.bucket(false)?.clear();
  }

  values(): IterableIterator<V> {
    return (this.bucket(false) ?? new Set<V>()).values();
  }

  [Symbol.iterator](): IterableIterator<V> {
    return this.values();
  }

  /** 已出现的租户桶（测试/诊断） */
  tenants(): string[] {
    return [...this.buckets.keys()];
  }
}

/**
 * 租户维度的普通对象（`Record<string, V>`）。
 *
 * 业务侧直接 `record[key]` / `record[key] = v` / `delete record[key]`，
 * 一行都不用改。Proxy 同时实现 `ownKeys` 与 `getOwnPropertyDescriptor`，
 * 否则 `Object.keys/entries`、`{...record}`、`for...in`、`JSON.stringify`
 * 会看到空对象 —— 这个坑 `tenant-runtime.ts` 已经踩过一次。
 */
export class TenantRecord<V> {
  private readonly buckets = new Map<string, Record<string, V>>();

  private bucket(create: boolean): Record<string, V> | undefined {
    const id = tenantBucket();
    let r = this.buckets.get(id);
    if (!r && create) {
      r = Object.create(null) as Record<string, V>;
      this.buckets.set(id, r);
    }
    return r;
  }

  /** 供内部与测试直接取当前租户的裸对象 */
  raw(): Record<string, V> {
    return this.bucket(true)!;
  }

  keys(): string[] {
    return Object.keys(this.bucket(false) ?? {});
  }

  tenants(): string[] {
    return [...this.buckets.keys()];
  }
}

/**
 * 构造一个 `TenantRecord` 的 Proxy，调用方当作普通对象使用。
 */
export function tenantRecord<V>(): Record<string, V> {
  const store = new TenantRecord<V>();
  return new Proxy(Object.create(null) as Record<string, V>, {
    get(_t, prop) {
      if (typeof prop === 'symbol') return undefined;
      return store.raw()[prop];
    },
    set(_t, prop, value) {
      if (typeof prop === 'symbol') return false;
      store.raw()[prop] = value as V;
      return true;
    },
    deleteProperty(_t, prop) {
      if (typeof prop === 'symbol') return false;
      delete store.raw()[prop];
      return true;
    },
    has(_t, prop) {
      return typeof prop === 'string' ? prop in store.raw() : false;
    },
    ownKeys() {
      return Reflect.ownKeys(store.raw());
    },
    getOwnPropertyDescriptor(_t, prop) {
      const value = typeof prop === 'string' ? store.raw()[prop] : undefined;
      if (value === undefined) return undefined;
      return { value, writable: true, enumerable: true, configurable: true };
    },
  }) as Record<string, V>;
}

/**
 * 每租户一个实例的代理。
 *
 * @param factory 建实例（**不要**在 factory 里做需要租户上下文的 IO，
 *   它可能在启动期被调用）
 * @param name 注册名，用于关停与诊断
 */
const registries = new Map<string, Map<string, object>>();

export function perTenant<T extends object>(factory: () => T, name: string): T {
  const instances = new Map<string, T>();
  registries.set(name, instances as Map<string, object>);
  function instanceFor(id: string): T {
    let inst = instances.get(id);
    if (!inst) {
      inst = factory();
      instances.set(id, inst);
      if (id !== ANONYMOUS) logger.debug({ tenant: id, name }, 'tenant instance created');
    }
    return inst;
  }

  return new Proxy({} as T, {
    get(_target, prop) {
      const inst = instanceFor(tenantBucket());
      const value = Reflect.get(inst as object, prop, inst) as unknown;
      if (typeof value !== 'function') return value;
      return (value as Function).bind(inst);
    },
  });
}

/** 遍历某个受管对象的所有租户实例（关停/诊断用） */
export function forEachPerTenantInstance(
  name: string,
  fn: (instance: object, tenantId: string) => void,
): number {
  const instances = registries.get(name);
  if (!instances) return 0;
  let n = 0;
  for (const [tenant, inst] of instances) {
    fn(inst, tenant);
    n += 1;
  }
  return n;
}

/** 已创建的租户实例 id（测试/诊断用） */
export function listPerTenantInstances(name: string): string[] {
  return [...(registries.get(name)?.keys() ?? [])];
}
