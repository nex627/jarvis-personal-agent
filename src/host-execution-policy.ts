import type { User } from './types.js';
import {
  ALLOW_MEMBER_HOST_WITHOUT_DOCKER,
  dockerAvailabilityCached,
} from './config.js';

const revokingHostPrivilegeUserIds = new Set<string>();

export function beginHostPrivilegeRevocation(userId: string): void {
  revokingHostPrivilegeUserIds.add(userId);
}

export function endHostPrivilegeRevocation(userId: string): void {
  revokingHostPrivilegeUserIds.delete(userId);
}

/**
 * Host execution is a live privilege, not a property inherited forever from
 * a workspace row. Callers must resolve the user from the database at the
 * point of execution and pass that current record here.
 */
export function canExecuteOnHost(
  owner: (Pick<User, 'role' | 'status'> & { id?: string }) | null | undefined,
): boolean {
  if (!owner || owner.status !== 'active') return false;
  if (owner.id && revokingHostPrivilegeUserIds.has(owner.id)) return false;
  if (owner.role === 'admin') return true;

  // 部署方显式声明「本机没有 Docker，成员也跑 host」时，执行层必须同步放行。
  // 否则会出现三重矛盾：工作区是 host、/api/messages 放行、agent 却在启动时报
  // "Host execution requires a currently active administrator owner"（docs/108 §2.2.1）。
  // 缓存为 null（尚未探测）时保守返回 false。
  return ALLOW_MEMBER_HOST_WITHOUT_DOCKER && dockerAvailabilityCached() === false;
}

export const HOST_EXECUTION_FORBIDDEN_ERROR =
  'Host execution requires a currently active administrator owner';
