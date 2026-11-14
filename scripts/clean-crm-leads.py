#!/usr/bin/env python3
"""清掉海关获客验收产生的 CRM 数据（线索 + 自动建的客户档案），供重跑。

只删 referred 以 customs: 开头的线索，以及**没有任何线索引用**的对应 partner。
真实的 EURASIA 不受影响。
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

leads = KW('crm.lead', 'search_read',
           [[['referred', 'like', 'customs:']]],
           {'fields': ['id', 'name', 'partner_id', 'active'], 'context': {'active_test': False}})
print(f'找到海关线索 {len(leads)} 条')
pids = {l['partner_id'][0] for l in leads if l['partner_id']}

if leads:
    ids = [l['id'] for l in leads]
    KW('crm.lead', 'unlink', [ids], {'context': {'active_test': False}})
    print(f'已删线索 {len(ids)} 条')

# 删掉这次自动建的空壳客户（只删没有其它线索引用的）
removed = 0
for pid in pids:
    others = KW('crm.lead', 'search_count',
                [[['partner_id', '=', pid]]], {'context': {'active_test': False}})
    if others:
        print(f'  客户 {pid} 还有 {others} 条线索，保留')
        continue
    so = KW('sale.order', 'search_count', [[['partner_id', '=', pid]]])
    if so:
        print(f'  客户 {pid} 有销售订单，保留')
        continue
    try:
        KW('res.partner', 'unlink', [[pid]])
        removed += 1
    except Exception as e:
        print(f'  客户 {pid} 删不掉（{str(e)[:60]}），保留')
print(f'已删客户档案 {removed} 个')

print('\n现状：')
print('  线索合计:', KW('crm.lead', 'search_count', [[]]))
print('  客户(业务):', KW('res.partner', 'search_count',
                     [[['customer_rank', '>', 0], ['active', '=', True]]]))
for r in KW('crm.lead', 'search_read', [[]], {'fields': ['id', 'name']}):
    print('   ·', r['id'], r['name'])
