// 执行模式策略 —— 唯一判定出口
//
// 为什么单独一个文件：home 工作区的「用 host 还是 container」原本散在两处
// （db.ts ensureUserHomeGroup 建组时、index.ts loadState 启动重算时），
// 谁都不认识「这台机器到底有没有 Docker」。于是出现了一个必然失败的组合：
// 服务器上的引擎没有 docker CLI，member 的 home 却按策略进 container 模式，
// 一条消息都发不出去（docs/107 §六 / docs/108）。
//
// 现在把判定收成一处：以后再加条件（比如按订阅档位、按租户开关），
// 只改这里，不存在「另一处忘了改」的可能（docs/106 的教训）。

import {
  ALLOW_MEMBER_HOST_WITHOUT_DOCKER,
  isDockerAvailable,
} from './config.js';
import { logger } from './logger.js';
import type { ExecutionMode } from './types.js';

/** 引擎只有两档角色，底座的 owner 在会话构造时已归一成 admin。 */
export type HomeRole = 'admin' | 'member';

/** 把任意外部输入收敛成合法角色；不合法按 member 处理（不报错，避免登录链路被一个字段打挂）。 */
export function normalizeHomeRole(value: unknown): HomeRole {
  return value === 'admin' ? 'admin' : 'member';
}

/**
 * home 工作区应有的执行模式。
 *
 * - admin → host（管理员需要直接操作宿主机上的工作目录）
 * - member + Docker 可用 → container（隔离是本意，不动）
 * - member + Docker 不可用 + 显式开关 → host + 告警（放弃隔离，换取可用）
 * - member + Docker 不可用 + 无开关 → 保持 container（失败，但不偷偷放宽权限）
 *
 * 最后一条是刻意选择的"宁可不可用，也不静默放弃隔离"：host 模式意味着 agent
 * 能直接读写宿主机工作目录，这个让步必须由部署方用 ALLOW_MEMBER_HOST_WITHOUT_DOCKER
 * 显式声明，不能由代码替人决定（docs/108 §2.2）。
 */
export async function homeExecutionModeForRole(
  role: HomeRole,
): Promise<ExecutionMode> {
  if (role === 'admin') return 'host';

  if (await isDockerAvailable()) return 'container';

  if (ALLOW_MEMBER_HOST_WITHOUT_DOCKER) {
    logger.warn(
      { role, flag: 'ALLOW_MEMBER_HOST_WITHOUT_DOCKER' },
      'member home 降级为 host 执行：Docker 不可用，容器模式会 spawn 失败（docs/108）',
    );
    return 'host';
  }

  logger.error(
    { role },
    'member home 需要容器执行，但本机没有 Docker，且未开启 ALLOW_MEMBER_HOST_WITHOUT_DOCKER —— ' +
      '这些工作区发消息会失败。要么装 Docker，要么显式开启该开关放弃隔离（docs/108 §2.2）',
  );
  return 'container';
}
