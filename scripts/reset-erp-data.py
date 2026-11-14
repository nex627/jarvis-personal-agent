#!/usr/bin/env python3
"""
清理 ERP 验收/测试数据（保留基线：客户、产品、BOM、供应商、会计配置）。

🔴 为什么用 SQL 而不是 ORM unlink：
   Odoo 的 done 出库单 / 已过账凭证不允许 unlink，ORM 会直接拒绝；
   要做「重跑验收」就必须把这些抹掉，而这是验收环境（有 pg_dump 备份），
   允许绕开业务校验。**生产环境绝不能用这个脚本。**

步骤：停 Odoo 容器（避免并发写）→ SQL 清理 → 起容器。
"""
import subprocess, sys

DB = 'erp_waimao'
CONTAINER = 'waimao-odoo'

SQL = r"""
BEGIN;

\echo '── 清理前'
SELECT 'sale.order' t, count(*) FROM sale_order
UNION ALL SELECT 'purchase.order', count(*) FROM purchase_order
UNION ALL SELECT 'account.move', count(*) FROM account_move
UNION ALL SELECT 'account.payment', count(*) FROM account_payment
UNION ALL SELECT 'stock.picking', count(*) FROM stock_picking
UNION ALL SELECT 'mrp.production', count(*) FROM mrp_production
UNION ALL SELECT 'stock.quant', count(*) FROM stock_quant;

-- 1. 生产：工单 → 工序
DELETE FROM mrp_workorder;

-- 2. 库存：估值层 → 明细行 → 移动 → 单据（先子后父，避免外键）
--    🔴 估值层表不一定存在（库存估值模块未开启时没有），用 to_regclass 判一下，
--       否则整个事务会因 "relation does not exist" 回滚。
DO $$
BEGIN
  IF to_regclass('stock_valuation_layer') IS NOT NULL THEN
    DELETE FROM stock_valuation_layer;
  END IF;
END $$;
DELETE FROM stock_move_line;
DELETE FROM stock_move;
DELETE FROM stock_picking;

-- 3. 会计：核销 → 收付款 → 凭证行 → 凭证
--    🔴 不先删 account_partial_reconcile / account_full_reconcile，
--       删 account_move_line 会报 "still referenced from account_partial_reconcile"（实测）。
DELETE FROM account_partial_reconcile;
DELETE FROM account_full_reconcile;
DELETE FROM account_payment;
DELETE FROM account_move_line;
DELETE FROM account_move;

-- 4. 生产工单（stock_move.production_id 已随上面删掉）
DELETE FROM mrp_production;

-- 5. 销售 / 采购：先子后父
DELETE FROM sale_order_line;
DELETE FROM sale_order;
DELETE FROM purchase_order_line;
DELETE FROM purchase_order;

-- 6. 库存余额（保留产品档案，稍后重灌初始库存）
DELETE FROM stock_quant;

-- 7. 归档前几轮验收/测试造出来的产品
UPDATE product_template SET active = false WHERE default_code LIKE 'OPS-IMP-%';

-- 7. 单号序列回零，重跑时从 S00001 / P00001 / WH-IN-00001 开始（便于肉眼核对）
--    🔴 Odoo 19 的列名是 number_next（不是 17 的 number_next_actual），
--       写错会让整个事务回滚 —— 这里按列存在性动态拼 SQL。
DO $$
DECLARE col text;
BEGIN
  SELECT column_name INTO col FROM information_schema.columns
   WHERE table_name = 'ir_sequence'
     AND column_name IN ('number_next', 'number_next_actual')
   LIMIT 1;
  IF col IS NOT NULL THEN
    EXECUTE format($f$
      UPDATE ir_sequence SET %I = 1
       WHERE id IN (SELECT res_id FROM ir_model_data
                    WHERE model = 'ir.sequence'
                      AND (name LIKE 'seq_sale%%' OR name LIKE 'seq_purchase%%'
                           OR name LIKE 'seq_delivery%%' OR name LIKE 'seq_incoming%%'))
    $f$, col);
  END IF;
END $$;

COMMIT;

\echo '── 清理后'
SELECT 'sale.order' t, count(*) FROM sale_order
UNION ALL SELECT 'purchase.order', count(*) FROM purchase_order
UNION ALL SELECT 'account.move', count(*) FROM account_move
UNION ALL SELECT 'account.payment', count(*) FROM account_payment
UNION ALL SELECT 'stock.picking', count(*) FROM stock_picking
UNION ALL SELECT 'mrp.production', count(*) FROM mrp_production
UNION ALL SELECT 'stock.quant', count(*) FROM stock_quant;

\echo '── 保留的基线'
SELECT 'res.partner(业务)' t, count(*) FROM res_partner WHERE customer_rank > 0 OR supplier_rank > 0
UNION ALL SELECT 'product.template(有效)', count(*) FROM product_template WHERE active
UNION ALL SELECT 'mrp.bom(有效)', count(*) FROM mrp_bom WHERE active;
"""


def sh(cmd, **kw):
    return subprocess.run(cmd, text=True, capture_output=True, **kw)


def main():
    print('① 停 Odoo 容器（避免清理期间有写入）')
    r = sh(['docker', 'stop', CONTAINER])
    print('  ', (r.stdout or r.stderr).strip()[:120])

    print('② 执行清理 SQL')
    r = sh(['docker', 'exec', '-i', 'waimao-odoo-db', 'psql', '-U', 'odoo', '-d', DB,
            '-v', 'ON_ERROR_STOP=1'], input=SQL)
    print(r.stdout.strip())
    if r.returncode != 0:
        print('✗ SQL 失败:', r.stderr.strip()[:2000])
        print('③ 仍然启动容器')
        sh(['docker', 'start', CONTAINER])
        sys.exit(1)

    print('③ 启动 Odoo 容器')
    r = sh(['docker', 'start', CONTAINER])
    print('  ', (r.stdout or r.stderr).strip()[:120])
    print('\n完成。接下来跑 seed 重灌初始库存。')


if __name__ == '__main__':
    main()
