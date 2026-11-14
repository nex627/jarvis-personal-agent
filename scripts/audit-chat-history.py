#!/usr/bin/env python3
"""盘点前台会话（web:main）的测试记录：范围、时间、内容概要。"""
import sqlite3

DB = '/opt/sanshi-waimao/data/db/messages.db'
con = sqlite3.connect(DB)
con.row_factory = sqlite3.Row

print('═══ web:main 消息盘点 ═══')
row = con.execute(
    "SELECT COUNT(*) n, MIN(timestamp) a, MAX(timestamp) b FROM messages WHERE chat_jid='web:main'"
).fetchone()
print(f"  总 {row['n']} 条  从 {row['a']} 到 {row['b']}")

print('\n── 按天统计 ──')
for r in con.execute("""
    SELECT substr(timestamp,1,10) d, is_from_me f, COUNT(*) n
      FROM messages WHERE chat_jid='web:main'
     GROUP BY d, f ORDER BY d, f"""):
    print(f"  {r['d']}  {'AI' if r['f'] else '用户':<4} {r['n']:>4} 条")

print('\n── 所有用户消息（判断测了几轮）──')
for r in con.execute("""
    SELECT rowid rid, timestamp t, substr(content,1,70) c
      FROM messages WHERE chat_jid='web:main' AND is_from_me=0
     ORDER BY rowid"""):
    mark = ''
    if 'clear' in (r['c'] or '').lower():
        mark = '  ← 清上下文'
    print(f"  #{r['rid']:<5} {r['t'][:19]}  {mark}{(r['c'] or '').replace(chr(10),' ')}")

print('\n── 含业务卡片的 AI 消息 ──')
cnt = 0
for r in con.execute("""
    SELECT rowid rid, timestamp t, channel_context cc, substr(content,1,40) c
      FROM messages
     WHERE chat_jid='web:main' AND is_from_me=1 AND channel_context LIKE '%bizCard%'
     ORDER BY rowid"""):
    cnt += 1
    import json
    try:
        cc = json.loads(r['cc'])
        cards = (cc.get('bizCard') or {}).get('cards') or []
        kinds = {}
        for c in cards:
            k = (c.get('data') or c).get('kind', '?')
            kinds[k] = kinds.get(k, 0) + 1
        print(f"  #{r['rid']:<5} {r['t'][:19]}  {len(cards)} 张 {kinds}")
    except Exception:
        print(f"  #{r['rid']:<5} {r['t'][:19]}  (解析失败)")
print(f'  共 {cnt} 条带卡片的消息')

print('\n── 其他会话（有没有测试记录散落别处）──')
for r in con.execute("""
    SELECT chat_jid, COUNT(*) n, MIN(timestamp) a, MAX(timestamp) b
      FROM messages
     WHERE chat_jid LIKE 'web:%' AND chat_jid NOT LIKE '%#task:%'
     GROUP BY chat_jid ORDER BY b DESC LIMIT 10"""):
    print(f"  {r['chat_jid']:<52} {r['n']:>4} 条  {r['a'][:10]} → {r['b'][:10]}")
