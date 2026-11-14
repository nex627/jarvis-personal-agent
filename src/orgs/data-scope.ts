import type { AuthUser } from '../types.js';

/**
 * 数据全局可见 / 可操作判定。
 *
 * 2026-11-07 业务修正：订单中心要求「业务岗（销售）按负责人隔离，
 * 职能岗（采购 / 单证 / 车间 / 财务）看全部数据并可做后续动作」。
 * 原先只有 admin 能越过负责人隔离，导致采购等角色登录后订单中心是 0 行。
 *
 * 口径：
 *   - admin 恒全局（与历史行为一致）；
 *   - 其余账号看 users.data_scope：'all' = 全局（职能岗），'self' = 仅自己（业务岗，默认）。
 *
 * 该判定同时用于「读路径」（列表 / 详情可见性）与「写路径」（loadOwnedRow 等），
 * 即职能岗既能看到全公司单据，也能在其上做后续动作（接单 / 确认采购 / 导出单证等）。
 */
export function hasGlobalDataAccess(
  user: AuthUser | undefined | null,
): boolean {
  if (!user) return false;
  if (user.role === 'admin') return true;
  return user.data_scope === 'all';
}

/** 归一化 data_scope 取值（缺省即 'self'，隔离优先）。 */
export function parseDataScope(v: unknown): 'self' | 'all' {
  return v === 'all' ? 'all' : 'self';
}
