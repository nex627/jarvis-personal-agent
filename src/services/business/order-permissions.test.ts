import { describe, expect, it } from 'vitest';

import { canPushOrderToErp } from './order-permissions.js';

const admin = { id: 'u-admin', role: 'admin' as const };
const sales = { id: 'u-sales', role: 'member' as const };
const finance = { id: 'u-finance', role: 'member' as const };

describe('canPushOrderToErp（docs/171 B4）', () => {
  it('admin 可以推任何人的单', () => {
    expect(canPushOrderToErp(admin, { owner_user_id: 'u-sales' })).toBe(true);
    expect(canPushOrderToErp(admin, { owner_user_id: '' })).toBe(true);
  });

  it('负责人可以推自己的单', () => {
    expect(canPushOrderToErp(sales, { owner_user_id: 'u-sales' })).toBe(true);
  });

  it('职能岗（data_scope=all 但非负责人）不能推别人的单', () => {
    // 关键回归：能"看见"不等于能"写 Odoo"
    expect(canPushOrderToErp(finance, { owner_user_id: 'u-sales' })).toBe(false);
  });

  it('公海单（无负责人）只有 admin 能推', () => {
    expect(canPushOrderToErp(sales, { owner_user_id: '' })).toBe(false);
    expect(canPushOrderToErp(sales, { owner_user_id: null })).toBe(false);
    expect(canPushOrderToErp(sales, {})).toBe(false);
  });

  it('缺行或缺用户一律拒绝', () => {
    expect(canPushOrderToErp(null, { owner_user_id: 'u-sales' })).toBe(false);
    expect(canPushOrderToErp(sales, null)).toBe(false);
  });
});
