#!/usr/bin/env python3
"""修正 USD 汇率方向 + 复测 + 清理探针发票。

实测结论（2026-11-05）：
  res.currency.rate.rate = 「1 公司币(CNY) = rate 外币」
  ⇒ USD 的 rate 应填 1/6.718 = 0.148854，而不是 6.718。
  填 6.718 会让 USD 100 → CNY 14.89（错 45 倍，且不报错）。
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

CNY_PER_USD = 6.7180          # 2026-11-04 中国外汇交易中心中间价
RATE = round(1 / CNY_PER_USD, 8)

print('=== 清理探针发票 ===')
probes = KW('account.move', 'search_read',
            [[['move_type', '=', 'out_invoice'], ['state', '=', 'draft']]],
            {'fields': ['id', 'name']})
for p in probes:
    try:
        KW('account.move', 'unlink', [[p['id']]])
        print(f"  已删草稿发票 #{p['id']}")
    except Exception as e:
        print(f"  #{p['id']} 删不掉：{str(e)[:100]}")
print(f'  剩余发票数: {KW("account.move", "search_count", [[]])}')

print(f'\n=== 修正 USD 汇率：1 CNY = {RATE} USD（即 1 USD = {CNY_PER_USD} CNY）===')
usd = KW('res.currency', 'search_read', [[['name', '=', 'USD']]], {'fields': ['id']})[0]
company = KW('res.company', 'search_read', [[]], {'fields': ['id']})[0]

old = KW('res.currency.rate', 'search_read',
         [[['currency_id', '=', usd['id']]]], {'fields': ['id', 'rate', 'name']})
if old:
    KW('res.currency.rate', 'unlink', [[r['id'] for r in old]])
KW('res.currency.rate', 'create', [{
    'currency_id': usd['id'],
    'name': '2026-11-04',
    'rate': RATE,
    'company_id': company['id'],
}])
for r in KW('res.currency.rate', 'search_read',
            [[['currency_id', '=', usd['id']]]],
            {'fields': ['name', 'rate', 'company_rate', 'inverse_company_rate']}):
    print(f"  rate={r['rate']}  1 公司币换 {r['company_rate']} 外币  "
          f"1 外币换 {r['inverse_company_rate']:.4f} 公司币（应为 {CNY_PER_USD}）")

print('\n=== 复测：USD 100 折成多少 CNY ===')
partner = KW('res.partner', 'search_read',
             [[['customer_rank', '>', 0], ['active', '=', True]]],
             {'fields': ['id'], 'limit': 1})[0]
move = KW('account.move', 'create', [{
    'move_type': 'out_invoice',
    'partner_id': partner['id'],
    'invoice_date': '2026-11-04',
    'currency_id': usd['id'],
    'invoice_line_ids': [[0, 0, {'name': 'RATE PROBE 2', 'quantity': 1, 'price_unit': 100}]],
}])
lines = KW('account.move.line', 'search_read',
           [[['move_id', '=', move], ['display_type', '=', 'product']]],
           {'fields': ['balance', 'amount_currency']})
l = lines[0]
implied = abs(l['balance'] / l['amount_currency']) if l['amount_currency'] else 0
print(f"  USD 100 → 本币 {abs(l['balance'])}   ⇒ 1 USD = {implied:.4f} CNY")
print(f"  {'✓ 正确' if abs(implied - CNY_PER_USD) < 0.01 else '✗ 仍然不对'}")

try:
    KW('account.move', 'unlink', [[move]])
    print('  探针已清理')
except Exception as e:
    print('  清理失败:', str(e)[:100])
print(f"  最终发票数: {KW('account.move', 'search_count', [[]])}")
