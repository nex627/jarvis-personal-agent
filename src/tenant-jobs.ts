// HC-OWN ──────────────────────────────────────────────────────────────────
// 本平台新增文件（非上游文件，请勿被上游覆盖）。需求: HC-ARCH-01 / A4
// 用途: 常驻后台作业的「按租户遍历」入口。
//
// 背景：库级隔离后，定时任务若无租户上下文，getDb() 会抛
// TenantContextMissingError —— 不会串数据，但功能直接失效。
// 因此凡是要碰 DB 的周期作业，都必须逐个租户在 runWithTenant 内执行。
//
// 用法（保持原有定时器结构，只包住作业体）：
//   timer = setInterval(() => {
//     runForEachTenant('clean-expired-sessions', () => { ...原作业体... });
//   }, 60 * 60 * 1000);
// ──────────────────────────────────────────────────────────────────────────

import fs from 'node:fs';

import { logger } from './logger.js';
import { IS_SAAS, tenantsRootDir } from './config.js';
import {
  DEFAULT_TENANT_ID,
  clearKnownTenants,
  listKnownTenants,
  registerTenant,
  runWithTenant,
} from './tenant-context.js';

/**
 * 刷新「已知租户」注册表，返回当前应服务的租户 id 列表。
 *
 * private：恒为 `['default']`（单租户部署，与历史行为一致）。
 * saas：`HC_TENANTS` 显式声明 ∪ `data/tenants/` 下已存在的目录。
 *
 * 用磁盘扫描而不是引入新的控制库：目录即事实（租户库建出来了就是有租户），
 * 运维只需把目录放进/移出即可增删，不必同步第二份清单。
 */
export function refreshTenantRegistry(): string[] {
  if (!IS_SAAS) {
    return [DEFAULT_TENANT_ID];
  }

  const ids = new Set<string>();

  // 1) 显式声明（优先级最高，用于「库还没建但已要开机作业」的场景）
  for (const raw of (process.env.HC_TENANTS ?? '').split(',')) {
    const id = raw.trim();
    if (id) ids.add(id);
  }

  // 2) 磁盘上已有的租户目录
  const root = tenantsRootDir();
  try {
    if (fs.existsSync(root)) {
      for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        if (entry.name.startsWith('.') || entry.name.startsWith('_')) continue;
        ids.add(entry.name);
      }
    }
  } catch (err) {
    logger.warn({ err, root }, '[tenant-jobs] failed to scan tenant directory');
  }

  // 重建注册表（非法 id 会被 registerTenant 静默丢弃）
  clearKnownTenants();
  for (const id of ids) registerTenant(id);
  return listKnownTenants();
}

/** 当前应服务的租户列表（不刷新，用最近一次 refresh 的结果） */
export function listTenantIdsForJobs(): string[] {
  if (!IS_SAAS) return [DEFAULT_TENANT_ID];
  return listKnownTenants();
}

/**
 * 对每个租户执行一次作业体。
 *
 * 单租户失败不影响其他租户：逐个 try/catch，坏一个租户不会让整轮停摆。
 * 返回值是被执行过的租户数（0 表示当前没有租户，SaaS 冷启动期正常）。
 */
export function runForEachTenant(
  label: string,
  fn: (tenantId: string) => void,
): number {
  const ids = listTenantIdsForJobs();
  if (ids.length === 0) return 0;
  for (const id of ids) {
    try {
      runWithTenant(id, () => fn(id));
    } catch (err) {
      logger.error({ err, tenant: id, job: label }, '[tenant-jobs] job failed');
    }
  }
  return ids.length;
}

/**
 * 异步作业版本：串行执行，等每个租户完成再下一个。
 *
 * 为什么串行：这些作业多为外部 API / IMAP 轮询，并发跑 N 个租户容易触发
 * 上游限流；串行慢一点但稳。单个租户异常同样隔离。
 */
export async function runForEachTenantAsync(
  label: string,
  fn: (tenantId: string) => Promise<void>,
): Promise<number> {
  const ids = listTenantIdsForJobs();
  if (ids.length === 0) return 0;
  for (const id of ids) {
    try {
      await runWithTenant(id, () => fn(id));
    } catch (err) {
      logger.error({ err, tenant: id, job: label }, '[tenant-jobs] job failed');
    }
  }
  return ids.length;
}
