"""
建 Odoo 账号矩阵（幂等，可重复执行）。

用法（在 Odoo 容器内执行）：
    docker exec -i -u odoo -e HC_PWD=xxx <容器> odoo shell -d <库> --no-http \
        --log-level=error < scripts/odoo-account-matrix.py

设计要点：
  1. **幂等**：已存在的账号只补组、重置密码，不重建（保住 partner / 关联单据）。
  2. **login 与外贸版账号一致**：SSO 的 toOdooLogin() 是「用户名小写直传」，
     所以这里 login 必须写外贸版用的那套，否则永远回落 admin。
  3. **组按岗位给最小集**：不要图省事全给 admin，否则「按岗位分权」等于没做。
"""

import os

PWD = os.environ.get('HC_PWD', '')

# 岗位 → (显示名, 组 xmlid 列表)
# 组的选择原则：base.group_user 是所有人必须的（内部用户），其余按岗位。
MATRIX = {
    'waimaoadmin': (
        '平台管理员',
        [
            'base.group_user',
            'base.group_erp_manager',
            'base.group_partner_manager',
            'sales_team.group_sale_manager',
            'purchase.group_purchase_manager',
            'stock.group_stock_manager',
            'mrp.group_mrp_manager',
            'account.group_account_manager',
            'product.group_product_manager',
        ],
    ),
    'chief01': (
        '经营协调专员',
        [
            'base.group_user',
            'base.group_partner_manager',
            'sales_team.group_sale_manager',
            'purchase.group_purchase_manager',
            'stock.group_stock_user',
        ],
    ),
    'pur01': (
        '采购专员',
        [
            'base.group_user',
            'base.group_partner_manager',
            'purchase.group_purchase_user',
            'stock.group_stock_user',
        ],
    ),
    'doc01': (
        '单证专员',
        [
            'base.group_user',
            'account.group_account_user',
            'stock.group_stock_user',
        ],
    ),
    'salesa': ('销售专员 A', ['base.group_user', 'sales_team.group_sale_manager']),
    'salesb': ('销售专员 B', ['base.group_user', 'sales_team.group_sale_manager']),
    'salesc': ('销售专员 C', ['base.group_user', 'sales_team.group_sale_manager']),
    'salesd': ('销售专员 D', ['base.group_user', 'sales_team.group_sale_manager']),
}

Users = env['res.users'].sudo()
created, updated, skipped = [], [], []

for login, (display, group_xmlids) in MATRIX.items():
    groups = []
    for xid in group_xmlids:
        try:
            groups.append(env.ref(xid).id)
        except Exception:
            pass  # 模块未装则该组不存在，跳过（不阻断建号）

    existing = Users.search([('login', '=', login)], limit=1)
    if existing:
        existing.write({
            'name': display,
            'group_ids': [(6, 0, groups)],
            'active': True,
        })
        if PWD:
            existing.password = PWD
        updated.append(login)
    else:
        Users.create({
            'name': display,
            'login': login,
            'email': f'{login}@waimao.local',
            'group_ids': [(6, 0, groups)],
            'password': PWD or None,
        })
        created.append(login)

env.cr.commit()

print('CREATED:', ', '.join(created) or '(none)')
print('UPDATED:', ', '.join(updated) or '(none)')
print('TOTAL:', len(created) + len(updated))
