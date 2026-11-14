#!/usr/bin/env python3
"""删掉取消状态的探针发票（Odoo 对 cancel 的凭证不允许 unlink，只能走 SQL）。"""
import subprocess

SQL = """
DELETE FROM account_move_line WHERE move_id IN (SELECT id FROM account_move WHERE state = 'cancel');
DELETE FROM account_move WHERE state = 'cancel';
SELECT id, name, state FROM account_move;
"""

r = subprocess.run(['docker', 'exec', '-i', 'waimao-odoo-db', 'psql', '-U', 'odoo', '-d', 'erp_waimao'],
                   input=SQL, text=True, capture_output=True)
print(r.stdout)
if r.returncode:
    print('ERR', r.stderr[:400])
