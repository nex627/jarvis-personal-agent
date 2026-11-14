#!/usr/bin/env python3
"""清掉所有验收/探针留下的凭证（草稿或取消），保留真实业务单据。"""
import subprocess

SQL = """
\\echo '-- 现状'
SELECT id, name, move_type, state, amount_total FROM account_move ORDER BY id;

DELETE FROM account_move_line
 WHERE move_id IN (SELECT id FROM account_move WHERE state IN ('draft', 'cancel'));
DELETE FROM account_move WHERE state IN ('draft', 'cancel');

\\echo '-- 清理后'
SELECT id, name, move_type, state, amount_total FROM account_move ORDER BY id;
SELECT count(*) AS total_moves FROM account_move;
"""

r = subprocess.run(['docker', 'exec', '-i', 'waimao-odoo-db', 'psql', '-U', 'odoo', '-d', 'erp_waimao'],
                   input=SQL, text=True, capture_output=True)
print(r.stdout)
if r.returncode:
    print('ERR', r.stderr[:500])
