#!/usr/bin/env python3
"""查 /clear 在库里留下什么，以及消息 sequence 是否连续（判断前端为什么可能显示不全）。"""
import sqlite3

DB = '/opt/sanshi-waimao/data/db/messages.db'
con = sqlite3.connect(DB)
con.row_factory = sqlite3.Row

cols = [c[1] for c in con.execute('PRAGMA table_info(messages)')]
print('messages 列:', cols)

print('\n═══ /clear 相关记录 ═══')
for r in con.execute("""
    SELECT rowid rid, timestamp, is_from_me, substr(content,1,60) c,
           '-' AS seq
      FROM messages
     WHERE chat_jid='web:main'
       AND (content LIKE '%clear%' OR content LIKE '%context_reset%' OR content LIKE '%已清空%')
     ORDER BY rowid"""):
    print(f"  #{r['rid']} {r['timestamp'][:19]} from_me={r['is_from_me']} seq={r['seq']}  {r['c']}")

print('\n═══ sequence 连续性（前端按 sequence 分页）═══')
rows = list(con.execute("""
    SELECT rowid rid, timestamp, is_from_me
      FROM messages WHERE chat_jid='web:main' ORDER BY rowid"""))
prev = None
gaps = []
for r in rows:
    s = None
    if s is None:
        gaps.append(f"  #{r['rid']} {r['timestamp'][:19]} sequence=NULL")
        continue
    if prev is not None and s != prev + 1:
        gaps.append(f"  #{r['rid']} {r['timestamp'][:19]} seq {prev} → {s}（跳 {s - prev - 1}）")
    prev = s
print(f'  共 {len(rows)} 条；异常 {len(gaps)} 处')
for g in gaps[:12]:
    print(g)

print('\n═══ 是否有隐藏/软删除标记 ═══')
extra = [c for c in cols if c in ('hidden', 'deleted', 'deleted_at', 'archived', 'visible')]
print('  相关列:', extra or '无')
if extra:
    for c in extra:
        n = con.execute(f"SELECT COUNT(*) FROM messages WHERE chat_jid='web:main' AND {c} IS NOT NULL AND {c}!=0").fetchone()[0]
        print(f'    {c}: {n} 条非默认')

print('\n═══ 首末 5 条（确认没被裁）═══')
for r in con.execute("SELECT rowid rid, timestamp, is_from_me, substr(content,1,44) c FROM messages WHERE chat_jid='web:main' ORDER BY rowid LIMIT 4"):
    print(f"  首 #{r['rid']} {r['timestamp'][:19]} {r['c']}")
for r in con.execute("SELECT rowid rid, timestamp, is_from_me, substr(content,1,44) c FROM messages WHERE chat_jid='web:main' ORDER BY rowid DESC LIMIT 4"):
    print(f"  末 #{r['rid']} {r['timestamp'][:19]} {r['c']}")
