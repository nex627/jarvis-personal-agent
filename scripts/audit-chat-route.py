#!/usr/bin/env python3
"""查清「用户在前台实际打开哪个会话」——测试记录写进了 web:main，但前台可能是别的 jid。"""
import sqlite3

DB = '/opt/sanshi-waimao/data/db/messages.db'
con = sqlite3.connect(DB)
con.row_factory = sqlite3.Row

print('═══ users ═══')
for r in con.execute("SELECT id, username, role, status FROM users ORDER BY created_at LIMIT 20"):
    print(f"  {r['id']}  {r['username']:<16} {r['role']:<8} {r['status']}")

print('\n═══ chats / groups 目录（如果表存在）═══')
tabs = [t[0] for t in con.execute(
    "SELECT name FROM sqlite_master WHERE type='table' AND (name LIKE '%chat%' OR name LIKE '%group%')")]
print('  相关表:', tabs)
for t in tabs:
    if t in ('messages',):
        continue
    try:
        cols = [c[1] for c in con.execute(f'PRAGMA table_info({t})')]
        rows = list(con.execute(f'SELECT * FROM {t} LIMIT 6'))
        print(f'\n  ── {t} 列={cols[:10]}')
        for r in rows:
            d = dict(r)
            show = {k: (str(v)[:40] if v is not None else None) for k, v in list(d.items())[:8]}
            print('    ', show)
    except Exception as e:
        print(f'  {t} 读取失败: {e}')

print('\n═══ 所有 web:* 会话的首条用户消息（判断哪个是前台主会话）═══')
jids = [r[0] for r in con.execute(
    "SELECT DISTINCT chat_jid FROM messages WHERE chat_jid LIKE 'web:%' AND chat_jid NOT LIKE '%#task:%'")]
for j in jids:
    first = con.execute(
        "SELECT content, timestamp FROM messages WHERE chat_jid=? ORDER BY rowid LIMIT 1", (j,)).fetchone()
    last = con.execute(
        "SELECT timestamp FROM messages WHERE chat_jid=? ORDER BY rowid DESC LIMIT 1", (j,)).fetchone()
    n = con.execute("SELECT COUNT(*) FROM messages WHERE chat_jid=?", (j,)).fetchone()[0]
    c = (first['content'] or '').replace('\n', ' ')[:60] if first else ''
    print(f"  {j:<52} {n:>4}条  首条: {c}")
