#!/usr/bin/env python3
"""实测 Odoo 的汇率语义：建一张 USD 发票，看折算到公司币（CNY）的金额。

🔴 为什么必须实测：Odoo 的 res.currency.rate.rate 是「1 公司币 = rate 该外币」，
   方向和多数人直觉相反（凭直觉填 6.718 会让 100 美元变成 14.9 人民币）。
   这种错**不报错**，只在报表里悄悄错掉，所以只能靠实测钉死。
"""
import xmlrpc.client

env = {}
for line in open('/opt/waimao-odoo/.env'):
    line = line.strip()
    if line and not line.startswith('#') and '=' in line:
        k, v = line.split('=', 1)
        env[k.strip()] = v.strip()
PWD = env.get('ODOO_MASTER_PASSWORD') or env.get('ODOO_PASSWORD')
u = xmlrpc.client.ServerProxy('http://127.0.0.1:8069/xmlrpc/2/common').authenticate(
    'erp_waimao', 'waimao_api', PWD, {})
M = xmlrpc.client.ServerProxy('http://127.0.0.1:8069/xmlrpc/2/object', allow_none=True)
KW = lambda m, meth, a, kw={}: M.execute_kw('erp_waimao', u, PWD, m, meth, a, kw)

print('=== res.currency.rate 的算得字段 ===')
for r in KW('res.currency.rate', 'search_read', [[]],
            {'fields': ['id', 'name', 'rate', 'company_rate', 'inverse_company_rate'],
             'order': 'id desc', 'limit': 4}):
    print(' ', r)
print('  （company_rate = 1 公司币换多少外币；inverse_company_rate = 1 外币换多少公司币）')

print('\n=== 字段说明 ===')
f = KW('res.currency.rate', 'fields_get', [],
       {'attributes': ['string', 'help']})
for k in ('rate', 'company_rate', 'inverse_company_rate'):
    if k in f:
        print(f'  {k}: {f[k].get("string")}')
        h = str(f[k].get('help') or '')[:200].replace('\n', ' ')
        if h:
            print(f'    help: {h}')

# 实测：造一张 USD 发票 100，看 balance（公司币）
print('\n=== 实测：USD 100 的发票折成多少 CNY ===')
partner = KW('res.partner', 'search_read',
             [[['customer_rank', '>', 0], ['active', '=', True]]],
             {'fields': ['id', 'name'], 'limit': 1})[0]
usd = KW('res.currency', 'search_read', [[['name', '=', 'USD']]], {'fields': ['id']})[0]
move = KW('account.move', 'create', [{
    'move_type': 'out_invoice',
    'partner_id': partner['id'],
    'invoice_date': '2026-11-04',
    'currency_id': usd['id'],
    'invoice_line_ids': [[0, 0, {'name': 'RATE PROBE', 'quantity': 1, 'price_unit': 100}]],
}])
row = KW('account.move', 'read', [[move]], {'fields': ['name', 'amount_total', 'currency_id']})[0]
lines = KW('account.move.line', 'search_read',
           [[['move_id', '=', move], ['display_type', '=', 'product']]],
           {'fields': ['price_subtotal', 'balance', 'amount_currency', 'debit']})
print(f"  发票 {row['name'] or '(草稿)'}  USD 总额 = {row['amount_total']}")
for l in lines:
    print(f"    行：外币={l['amount_currency']}  本币 balance={l['balance']}  借方={l['debit']}")
    if l['amount_currency']:
        implied = abs(l['balance'] / l['amount_currency'])
        print(f"    ⇒ 隐含汇率 1 USD = {implied:.4f} CNY")

# 清理探针发票
try:
    KW('account.move', 'button_cancel', [[move]])
    KW('account.move', 'unlink', [[move]])
    print('  探针发票已清理')
except Exception as e:
    print('  清理失败（需手工处理）:', str(e)[:120])
