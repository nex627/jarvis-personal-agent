// 动作注册表（docs/201 §17.3）
//
// 只是一个 Map：`defineAction()` 在模块加载时登记，路由按 key 取。
// 没有动态加载、没有配置文件、没有权限矩阵——那些是 §17.11 明确不做的部分。
import type { ActionDef, ActionSummary } from './types.js';

const registry = new Map<string, ActionDef<never, never>>();

/** 登记一个动作。key 重复直接抛错——启动时就炸，别等线上请求才发现。 */
export function defineAction<P, Plan>(def: ActionDef<P, Plan>): ActionDef<P, Plan> {
  if (registry.has(def.key)) {
    throw new Error(`[business-actions] 动作 key 重复：${def.key}`);
  }
  registry.set(def.key, def as unknown as ActionDef<never, never>);
  return def;
}

export function getAction(key: string): ActionDef<never, never> | null {
  return registry.get(key) ?? null;
}

/** 动作清单。幂等键字段名从 idempotencyKey 的源码里猜不靠谱，
 *  所以由动作在定义了自定义键时自己声明；没声明就说明用的是 docNo。 */
export function listActions(): ActionSummary[] {
  return [...registry.values()]
    .map((def) => ({
      key: def.key,
      title: def.title,
      risk: def.risk,
      idempotencyField: def.idempotencyKey ? '(custom)' : 'docNo',
    }))
    .sort((a, b) => a.key.localeCompare(b.key));
}

/** 仅供测试：清空注册表，避免用例之间互相污染。 */
export function __resetRegistryForTest(): void {
  registry.clear();
}
