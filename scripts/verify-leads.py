#!/usr/bin/env python3
"""获客链路独立对账：直接查 Odoo，不采信 AI 口述。"""
import xmlrpc.client, json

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

print('═' * 60)
print('① 海关来源线索（应为 5 条，不多不少）')
print('═' * 60)
leads = KW('crm.lead', 'search_read',
           [[['referred', 'like', 'customs:']]],
           {'fields': ['id', 'name', 'stage_id', 'partner_id', 'expected_revenue',
                       'user_id', 'referred', 'active'],
            'context': {'active_test': False}, 'order': 'id'})
for l in leads:
    print(f"  #{l['id']:<3} {l['name'][:44]:<46} {l['stage_id'][1] if l['stage_id'] else '-':<8} "
          f"负责人={l['user_id'][1] if l['user_id'] else '公海':<10} 预期={l['expected_revenue']:>12,.0f}")
    print(f"       血缘={l['referred'][:40]}  客户={l['partner_id'][1] if l['partner_id'] else '-'}")

print(f'\n  线索总数 = {len(leads)}')
ok_count = len(leads) == 5

print('\n' + '═' * 60)
print('② 幂等校验：有没有重复（同名多条）')
print('═' * 60)
names = {}
for l in leads:
    names[l['name']] = names.get(l['name'], 0) + 1
dups = {k: v for k, v in names.items() if v > 1}
print(f'  重复名称: {dups if dups else "无"}')
ok_idem = not dups

print('\n' + '═' * 60)
print('③ 客户档案是否被复用（不该给同一家建多个 partner）')
print('═' * 60)
pids = [l['partner_id'][0] for l in leads if l['partner_id']]
print(f'  关联客户 id: {pids}  去重后 {len(set(pids))} 个')
ok_partner = len(pids) == len(set(pids))

print('\n' + '═' * 60)
print('④ 阶段与负责人（应为 New 阶段，负责人=当前账号）')
print('═' * 60)
bad_stage = [l['name'] for l in leads if not l['stage_id'] or l['stage_id'][1] != 'New']
bad_owner = [l['name'] for l in leads if not l['user_id']]
print(f'  非 New 阶段: {bad_stage if bad_stage else "无"}')
print(f'  无负责人: {bad_owner if bad_owner else "无"}')
ok_stage = not bad_stage
ok_owner = not bad_owner

print('\n' + '═' * 60)
print('⑤ 线索详情接口（前台点开要能读）')
print('═' * 60)
import urllib.request
for lid in [l['id'] for l in leads[:2]]:
    try:
        r = urllib.request.urlopen(
            f'http://127.0.0.1:8802/api/odoo/detail/lead?name=x&ref={lid}', timeout=10)
        d = json.loads(r.read())
        print(f"  #{lid} → stage={d.get('stage')} 来源={d.get('source')} "
              f"画像={str(d.get('customs_profile_id'))[:8]} 客户={d.get('customer')}")
    except Exception as e:
        print(f'  #{lid} 失败: {e}')

print('\n' + '═' * 60)
print('判定')
print('═' * 60)
for name, ok in [('线索恰好 5 条', ok_count), ('无重复', ok_idem),
                 ('客户档案无冗余', ok_partner), ('阶段=New', ok_stage),
                 ('有负责人', ok_owner)]:
    print(f"  {'✓' if ok else '✗'} {name}")
