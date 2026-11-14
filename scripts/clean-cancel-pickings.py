#!/usr/bin/env python3
"""删掉取消状态的残留调拨单（取消订单时 Odoo 会留下 cancel 单，不自动删）。"""
import subprocess

SQL = """
DELETE FROM stock_move_line WHERE picking_id IN (SELECT id FROM stock_picking WHERE state = 'cancel');
DELETE FROM stock_move      WHERE picking_id IN (SELECT id FROM stock_picking WHERE state = 'cancel');
DELETE FROM stock_picking   WHERE state = 'cancel';
SELECT (SELECT count(*) FROM sale_order) so,
       (SELECT count(*) FROM purchase_order) po,
       (SELECT count(*) FROM stock_picking) pick,
       (SELECT count(*) FROM mrp_production) mo,
       (SELECT count(*) FROM stock_quant) quant,
       (SELECT count(*) FROM account_move) mv,
       (SELECT count(*) FROM res_partner WHERE customer_rank>0 OR supplier_rank>0) partners,
       (SELECT count(*) FROM product_template WHERE active) products,
       (SELECT count(*) FROM mrp_bom WHERE active) boms;
"""

r = subprocess.run(['docker', 'exec', '-i', 'waimao-odoo-db', 'psql', '-U', 'odoo', '-d', 'erp_waimao'],
                   input=SQL, text=True, capture_output=True)
print(r.stdout)
if r.returncode:
    print('ERR', r.stderr[:500])
