// Authentication and authorization middleware

import {
  lastActiveCache,
  LAST_ACTIVE_DEBOUNCE_MS,
  getCachedSessionWithUser,
  invalidateSessionCache,
} from '../web-context.js';
import { updateSessionLastActive, deleteUserSession } from '../db.js';
import {
  isSessionExpired,
  verifySessionToken,
  setSessionCookie,
} from '../auth.js';
import type { AuthUser, Permission } from '../types.js';
import { hasPermission } from '../permissions.js';
import {
  SESSION_COOKIE_NAME_SECURE,
  SESSION_COOKIE_NAME_PLAIN,
} from '../config.js';
import { logger } from '../logger.js';
import { resolveUserOrg } from '../orgs/org-context.js';
// 【能力位】user 对象注入实时能力勾选（DB 直读，5 次请求微缓存）
// 【权限双模式】改注入「有效能力位」：full 模式组织恒全 4 位（菜单不隔离），
// caps 模式按勾选——前端 capsOnly 菜单过滤随模式自动适配
import { effectiveCapsOfUserId } from '../orgs/capabilities.js';

import type { OrgRole } from '../types.js';

const _capsCache = new Map<string, { caps: string[]; at: number }>();
const CAPS_TTL_MS = 5000;

function cachedCaps(userId: string): string[] {
  const hit = _capsCache.get(userId);
  if (hit && Date.now() - hit.at < CAPS_TTL_MS) return hit.caps;
  const caps = effectiveCapsOfUserId(userId);
  _capsCache.set(userId, { caps, at: Date.now() });
  if (_capsCache.size > 500) _capsCache.delete(_capsCache.keys().next().value as string);
  return caps;
}

export function invalidateCapsCache(userId?: string): void {
  if (userId) _capsCache.delete(userId);
  else _capsCache.clear();
}

/**
 * Extract ALL values for a given cookie name from the raw Cookie header.
 * Browsers may send duplicate cookies (same name, different attributes)
 * when old and new cookies coexist. parseCookie() only keeps one value,
 * but we need to try all of them to handle migration scenarios.
 */
export function getAllCookieValues(
  cookieHeader: string | undefined,
  name: string,
): string[] {
  if (!cookieHeader) return [];
  const values: string[] = [];
  const prefix = name + '=';
  for (const part of cookieHeader.split(';')) {
    const trimmed = part.trim();
    if (trimmed.startsWith(prefix)) {
      values.push(trimmed.slice(prefix.length));
    }
  }
  return values;
}

/**
 * Try to verify a session token from a list of cookie values.
 * Returns { token, legacy } where `legacy` is true when an unsigned
 * legacy cookie was accepted (caller should re-issue the cookie).
 */
export function tryVerifyAny(
  values: string[],
): { token: string; legacy: boolean } | null {
  for (const v of values) {
    const verified = verifySessionToken(v);
    if (verified) return verified;
  }
  return null;
}

export const authMiddleware = async (c: any, next: any) => {
  const cookieHeader: string | undefined = c.req.header('cookie');
  // Try both cookie names, preferring the secure variant
  let allValues = getAllCookieValues(cookieHeader, SESSION_COOKIE_NAME_SECURE);
  if (allValues.length === 0) {
    allValues = getAllCookieValues(cookieHeader, SESSION_COOKIE_NAME_PLAIN);
  }

  if (allValues.length === 0) {
    return c.json({ error: 'Unauthorized' }, 401);
  }

  const result = tryVerifyAny(allValues);
  if (!result) {
    return c.json({ error: 'Unauthorized' }, 401);
  }

  const { token, legacy } = result;

  const session = getCachedSessionWithUser(token);
  if (!session) {
    invalidateSessionCache(token);
    return c.json({ error: 'Unauthorized' }, 401);
  }

  if (isSessionExpired(session.expires_at)) {
    deleteUserSession(token);
    invalidateSessionCache(token);
    return c.json({ error: 'Session expired' }, 401);
  }

  if (session.status === 'disabled') {
    return c.json({ error: 'Account disabled' }, 403);
  }
  if (session.status === 'deleted') {
    return c.json({ error: 'Account deleted' }, 403);
  }

  // 多席位：disabled 组织成员拦截（登录态即时失效，P0-7②）。
  // read_only 组织不拦登录（可登录查数据/可充值，AI 由积分闸门拦截）。
  try {
    const orgCtx = resolveUserOrg(session.user_id);
    if (orgCtx && orgCtx.status === 'disabled') {
      return c.json({ error: '组织已停用，请联系服务商续费恢复' }, 401);
    }
  } catch {
    /* org 解析失败不阻塞登录（一期口径回落） */
  }

  c.set('user', {
    id: session.user_id,
    username: session.username,
    role: session.role,
    status: session.status,
    display_name: session.display_name,
    permissions: session.permissions,
    must_change_password: session.must_change_password,
    // 【能力位】实时勾选（空数组=仅业务）
    capabilities: cachedCaps(session.user_id),
    // 【数据范围】self=仅自己（业务岗）/ all=全公司（职能岗）
    data_scope: session.data_scope === 'all' ? 'all' : 'self',
  } as AuthUser);
  c.set('sessionId', token);

  // Transparently upgrade unsigned legacy cookie to HMAC-signed
  if (legacy) {
    c.header('Set-Cookie', setSessionCookie(c, token));
    logger.info(
      'Upgraded unsigned session cookie to HMAC-signed for user %s',
      session.username,
    );
  }

  const requestPath = c.req.path;
  const canBypassForcedChange =
    requestPath === '/api/auth/me' ||
    requestPath === '/api/auth/password' ||
    requestPath === '/api/auth/logout' ||
    requestPath === '/api/auth/profile' ||
    requestPath.startsWith('/api/auth/sessions');
  if (session.must_change_password && !canBypassForcedChange) {
    return c.json(
      { error: 'Password change required', code: 'PASSWORD_CHANGE_REQUIRED' },
      403,
    );
  }

  // Low-frequency last_active_at update (every 5 min)
  const now = Date.now();
  const lastUpdate = lastActiveCache.get(token) || 0;
  if (now - lastUpdate > LAST_ACTIVE_DEBOUNCE_MS) {
    lastActiveCache.set(token, now);
    try {
      updateSessionLastActive(token);
    } catch {
      /* best effort */
    }
  }

  await next();
};

export const requirePermission =
  (permission: Permission) => async (c: any, next: any) => {
    const user = c.get('user') as AuthUser;
    if (!hasPermission(user, permission)) {
      return c.json({ error: `Forbidden: ${permission} required` }, 403);
    }
    await next();
  };

/**
 * 组织域角色中间件（RBAC 双层中的组织层，红线§8.7）：
 * 按 users.org_role 判定，不进平台 Permission 枚举。
 * 典型用法：requireOrgRole('org_owner') 保护 /api/org/* 客户侧组织管理域。
 */
export const requireOrgRole =
  (required: OrgRole) => async (c: any, next: any) => {
    const user = c.get('user') as AuthUser;
    if (user.role === 'admin') {
      // 平台超管不受 org 约束（运维直达）
      await next();
      return;
    }
    const orgCtx = resolveUserOrg(user.id);
    if (!orgCtx || orgCtx.org_role !== required) {
      return c.json({ error: 'Forbidden: organization role required' }, 403);
    }
    await next();
  };

/** org_owner 域中间件（组织管理入口通用守卫）。 */
export const orgOwnerMiddleware = requireOrgRole('org_owner');

export const systemConfigMiddleware = requirePermission('manage_system_config');
export const adminRoleMiddleware = async (c: any, next: any) => {
  const user = c.get('user') as AuthUser;
  if (user.role !== 'admin') {
    return c.json({ error: 'Forbidden: admin role required' }, 403);
  }
  await next();
};
export const usersManageMiddleware = requirePermission('manage_users');
export const inviteManageMiddleware = requirePermission('manage_invites');
export const auditViewMiddleware = requirePermission('view_audit_log');
