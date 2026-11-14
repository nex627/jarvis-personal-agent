import sqlite3, json

DB = '/opt/sanshi-waimao/data/db/messages.db'
J = 'web:home-14274396-ec35-4809-b2c7-64ea9ddf137d#agent:57dcd3cf-f81f-4fb2-a777-fd6d5cb0adb9'
AID = '57dcd3cf-f81f-4fb2-a777-fd6d5cb0adb9'

con = sqlite3.connect(DB)
con.row_factory = sqlite3.Row

print('router_state 列:', [c[1] for c in con.execute('PRAGMA table_info(router_state)')])
for r in con.execute("SELECT * FROM router_state WHERE key LIKE '%cursor%'"):
    d = dict(r)
    v = d.get('value') or ''
    print()
    print('key =', d.get('key'), '| len =', len(v))
    try:
        j = json.loads(v)
        for k, val in list(j.items())[:2]:
            print('    ', k, '=>', val)
        print('     共', len(j), '项')
    except Exception:
        print('     raw:', v[:200])
