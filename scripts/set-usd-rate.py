#!/usr/bin/env python3
"""配置 USD→CNY 汇率（2026-11-04 中国外汇交易中心中间价 6.7180）。

🔴 为什么要配：Odoo 里 USD 的 rate 原本是 1.0（与 CNY 等同），
   等于把 1 美元当 1 人民币记账 —— 所有跨币种金额、应收应付折算、报价换算全错，
   而且**不报错、不告警**，只是数字悄悄错掉。

rate 语义：1 外币 = rate 本位币（本位币 = CNY），所以 USD 的 rate 应是 6.7180。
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

RATE = 6.7180
DATE = '2026-11-04'

print('=== 配置前 ===')
for c in KW('res.currency', 'search_read', [[['name', 'in', ['USD', 'CNY', 'EUR']]]],
            {'fields': ['id', 'name', 'rate', 'active']}):
    print(' ', c)

usd = KW('res.currency', 'search_read', [[['name', '=', 'USD']]], {'fields': ['id']})[0]
company = KW('res.company', 'search_read', [[]], {'fields': ['name', 'currency_id']})[0]
print(f"\n公司本位币 = {company['currency_id'][1]}（rate 语义：1 外币 = rate 本位币）")

# 先删同一天已有的 USD 汇率（避免多条并存导致取哪条不确定）
old = KW('res.currency.rate', 'search_read',
         [[['currency_id', '=', usd['id']], ['name', '=', DATE]]], {'fields': ['id', 'rate']})
if old:
    KW('res.currency.rate', 'unlink', [[r['id'] for r in old]])
    print(f'删除同日旧汇率 {len(old)} 条')

rid = KW('res.currency.rate', 'create', [{
    'currency_id': usd['id'],
    'name': DATE,
    'rate': RATE,
    'company_id': company['id'],
}])
print(f'已写入 USD 汇率 id={rid}：1 USD = {RATE} CNY（{DATE} 中间价）')

print('\n=== 配置后 ===')
for c in KW('res.currency', 'search_read', [[['name', 'in', ['USD', 'CNY', 'EUR']]]],
            {'fields': ['id', 'name', 'rate', 'active', 'inverse_rate']}
            if False else {'fields': ['id', 'name', 'rate', 'active']}):
    print(' ', c)

print('\n=== 反向验算（用 Odoo 自己的换算）===')
try:
    r = KW('res.currency', 'read', [[usd['id']]], {'fields': ['rate']})
    print(f"  USD.rate = {r[0]['rate']}   ⇒ 100 美元 ≈ {round(100 / r[0]['rate'], 2)} 人民币")
except Exception as e:
    print('  读取失败:', str(e)[:100])
