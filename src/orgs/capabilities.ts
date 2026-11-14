/**
 * 席位能力位（capability bits）——组织内职能隔离核心（2026-10 能力位方案）。
 *
 * 设计要点：
 * - users.capabilities TEXT 列存 JSON 数组，取值：
 *     trade      业务（询价/报价/订单/客户，默认人人有）
 *     purchase   采购（采购单/供应商/应付）
 *     production 生产（排产/出入库/库存）
 *     finance    财务（应收/应付/财务驾驶舱）
 * - NULL / 空数组 → 仅 trade（向后兼容：存量账号行为不变）
 * - org_owner / org_manager / 平台 admin 恒有全部能力位（管理视角不受限）
 * - 判定入口唯一：hasCap(user, cap)；路由内联守卫：capGate(cap)
 * - 用户对象上的 capabilities 由 ensureSessionUserCaps 注入（session 缓存失效
 *   后自然刷新；改勾选后 invalidateOrgContextCache 立即生效）
 */
import { getDb, getOrgPermissionMode } from '../db.js';
import { resolveUserOrg } from './org-context.js';
import type { AuthUser } from '../types.js';

export const CAP_KEYS = ['trade', 'purchase', 'production', 'finance'];

export const CAP_LABELS: Record<string, string> = {
  trade: '业务',
  purchase: '采购',
  production: '生产',
  finance: '财务',
};

/** 解析 DB 存储值为合法能力位数组（容错：脏数据静默清洗）。 */
export function parseCaps(raw: unknown): string[] {
  if (!raw) return [];
  let arr: unknown = raw;
  if (typeof raw === 'string') {
    try {
      arr = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(arr)) return [];
  return (arr as unknown[]).map(String).filter((s) => CAP_KEYS.includes(s));
}

/** 用户是否拥有某能力位。
 * 【权限双模式】组织 permission_mode='full'（默认）时恒 true——满权限原模式，
 * 全员全流程仅账号数据隔离；'caps' 时按勾选判定（管理角色恒 true）。 */
export function hasCap(
  user: Pick<AuthUser, 'id' | 'role'> & { capabilities?: string[] | null },
  cap: string,
): boolean {
  if (!CAP_KEYS.includes(cap)) return false;
  if (user.role === 'admin') return true;
  // 组织管理账号全能力（可见性已有独立口径，不在此限）
  let orgId: string | null = null;
  try {
    const ctx = resolveUserOrg(user.id);
    if (ctx) {
      orgId = ctx.org_id;
      if (ctx.org_role === 'org_owner' || ctx.org_role === 'org_manager') return true;
      // 满权限原模式：能力位判定恒通过（2026-11 双模式方案）
      if (ctx.permission_mode === 'full') return true;
    }
  } catch {
    /* org 解析失败按勾选判定 */
  }
  // 防御：上下文缓存窗口外仍按 DB 实时模式判定（脏缓存不放大权限）
  if (!orgId || getOrgPermissionMode(orgId) === 'full') return true;
  const caps = parseCaps(user.capabilities);
  if (caps.length === 0) return cap === 'trade'; // 缺省仅业务
  return caps.includes(cap);
}

/** 从 DB 实时读用户能力位（写路径二次校验用，防 session 缓存滞后）。 */
export function capsOfUserId(userId: string): string[] {
  const row = getDb().prepare('SELECT capabilities FROM users WHERE id = ?').get(String(userId)) as
    | { capabilities?: string | null }
    | undefined;
  return row ? parseCaps(row.capabilities) : [];
}
/**
 * 【权限双模式】用户对外呈现的有效能力位（/api/auth/me 与成员列表共用口径）。
 * - 平台 admin / org_owner / org_manager → 全 4 位
 * - full 模式组织成员 → 全 4 位（满权限原模式：前端菜单不隔离）
 * - caps 模式组织成员 → 按勾选（空 = 仅业务）
 * - 无组织个人账号 → 全 4 位（原单人模式行为不变）
 */
export function effectiveCapsOfUserId(userId: string): string[] {
  try {
    const ctx = resolveUserOrg(userId);
    if (!ctx) return [...CAP_KEYS];
    if (ctx.org_role === 'org_owner' || ctx.org_role === 'org_manager') return [...CAP_KEYS];
    if (ctx.permission_mode === 'full') return [...CAP_KEYS];
  } catch {
    return [...CAP_KEYS];
  }
  return capsOfUserId(userId);
}

/** 能力位路由守卫：无能力统一 404（隐藏功能存在性，防探测）。 */
export function capGate(cap: string) {
  return async (c: any, next: any) => {
    const user = c.get('user');
    if (!user || !hasCap(user, cap)) {
      return c.json({ error: 'Not Found' }, 404);
    }
    await next();
  };
}
