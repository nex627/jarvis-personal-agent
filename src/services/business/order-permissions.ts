// 订单写操作的权限判定（docs/171 B4）。
//
// 抽成纯函数的原因：`push-to-erp` 会用 `loadOwnedRow` 取行，而它按
// `data_scope === 'all'` 直接放行（采购/单证/财务等职能岗）。推单会建出真实的
// Odoo `sale.order`（触发库存预留与发票链），因此必须再判一次「admin 或负责人」。
//
// 单测：`order-permissions.test.ts`（本机没有可用的非管理员账号，403 分支不靠
// 造临时用户验证 —— 那样的账号在本仓库没有删除接口，会留残留）。

import type { AuthUser } from '../../types.js';

export interface OwnedRow {
  owner_user_id?: unknown;
}

/** admin 或订单负责人本人；其他人（含 `data_scope='all'` 的职能岗）一律不允许。 */
export function canPushOrderToErp(
  user: Pick<AuthUser, 'id' | 'role'> | null | undefined,
  row: OwnedRow | null | undefined,
): boolean {
  if (!user || !row) return false;
  if (user.role === 'admin') return true;
  const owner = row.owner_user_id == null ? '' : String(row.owner_user_id);
  return owner !== '' && owner === user.id;
}
