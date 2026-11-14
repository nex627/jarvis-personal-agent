import { Permission, PermissionTemplateKey, UserRole } from './types.js';

export const ALL_PERMISSIONS: Permission[] = [
  'manage_system_config',
  'manage_group_env',
  'manage_users',
  'manage_invites',
  'view_audit_log',
  'manage_billing',
];

export const PERMISSION_TEMPLATES: Record<
  PermissionTemplateKey,
  {
    key: PermissionTemplateKey;
    label: string;
    role: UserRole;
    permissions: Permission[];
  }
> = {
  admin_full: {
    key: 'admin_full',
    label: '管理员（全权限）',
    role: 'admin',
    permissions: [...ALL_PERMISSIONS],
  },
  member_basic: {
    key: 'member_basic',
    label: '普通成员（基础权限）',
    role: 'member',
    permissions: [],
  },
  ops_manager: {
    key: 'ops_manager',
    label: '运维管理员（配置+工作区环境）',
    role: 'member',
    permissions: ['manage_system_config', 'manage_group_env'],
  },
  user_admin: {
    key: 'user_admin',
    label: '用户管理员（用户+邀请码+审计）',
    role: 'member',
    permissions: ['manage_users', 'manage_invites', 'view_audit_log'],
  },
};

export const ROLE_DEFAULT_PERMISSIONS: Record<UserRole, Permission[]> = {
  admin: [...ALL_PERMISSIONS],
  member: [],
};

/**
 * 客户账号判定：已归属组织且非平台超管。
 * 客户（含组织主账号）一律不得持有平台级权限——否则可进管理后台改系统配置、
 * 查看/操作其他组织（越权）。该判定是服务端硬校验的唯一口径。
 */
export function isCustomerAccount(user: {
  org_id?: string | null;
  role?: UserRole | string;
}): boolean {
  return Boolean(user.org_id) && user.role !== 'admin';
}

/** 返回权限列表中的平台级权限（用于拒绝客户账号持有）。 */
export function platformPermissionViolations(
  permissions: readonly string[] | undefined | null,
): string[] {
  if (!permissions || permissions.length === 0) return [];
  return permissions.filter((p) => (ALL_PERMISSIONS as string[]).includes(p));
}

export function normalizePermissions(input: unknown): Permission[] {
  if (!Array.isArray(input)) return [];
  const set = new Set<Permission>();
  for (const value of input) {
    if (typeof value !== 'string') continue;
    if ((ALL_PERMISSIONS as string[]).includes(value)) {
      set.add(value as Permission);
    }
  }
  return Array.from(set);
}

export function getDefaultPermissions(role: UserRole): Permission[] {
  return [...(ROLE_DEFAULT_PERMISSIONS[role] || [])];
}

export function resolveTemplate(
  template: PermissionTemplateKey | undefined,
): { role: UserRole; permissions: Permission[] } | null {
  if (!template) return null;
  const item = PERMISSION_TEMPLATES[template];
  if (!item) return null;
  return { role: item.role, permissions: [...item.permissions] };
}

export function hasPermission(
  user: { role: UserRole; permissions: Permission[] },
  permission: Permission,
): boolean {
  if (user.role === 'admin') return true;
  return user.permissions.includes(permission);
}
