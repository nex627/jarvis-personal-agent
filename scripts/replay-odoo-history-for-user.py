#!/usr/bin/env python3
"""
把 waimaoadmin 的 web:main 会话（80 条，含 90 张业务卡片）搬到
**waimaobu 账号「直接对话」里的一个独立会话**，让他登录就能看到。

为什么是 agents 表而不是 registered_groups：
  实测该版本前台的「直接对话」面板列的是 `agents` 表里 kind='conversation'
  的行（"新对话" 就是其中一条），不是工作区列表；建 registered_groups
  在界面上**没有任何入口**（已踩过，白折腾）。

数据落点：`<home_jid>#agent:<agentId>` —— 这是该面板里每条会话真正的 chat_jid。
坑：引擎启动时的外键自检会 `DELETE FROM messages WHERE chat_jid NOT IN
(SELECT jid FROM chats)`（db.ts:1001），所以**虚拟 jid 也必须写 chats**，
否则重启后整批消失。

用法：python3 replay-odoo-history-for-user.py [--commit]
"""
import json
import os
import shutil
import sqlite3
import sys
import uuid
from datetime import datetime

DB = '/opt/sanshi-waimao/data/db/messages.db'
SRC = 'web:main'
USER = 'waimaobu'
THREAD_NAME = 'Odoo 验收记录（11-04）'
OLD_REPLAY_JID = 'web:replay-odoo-1104'   # 上一版错误方案留下的注册会话，顺手清掉

RUN = '--commit' in sys.argv

if RUN:
    stamp = datetime.now().strftime('%Y%m%d-%H%M%S')
    bak_dir = f'/opt/backup_db_{stamp}'
    os.makedirs(bak_dir, exist_ok=True)
    shutil.copy2(DB, f'{bak_dir}/messages.db')
    print(f'✔ 备份：{bak_dir}/messages.db')

con = sqlite3.connect(DB)
con.row_factory = sqlite3.Row
now = datetime.utcnow().strftime('%Y-%m-%dT%H:%M:%S.000Z')

u = con.execute('SELECT id, username, display_name FROM users WHERE username = ?', (USER,)).fetchone()
if not u:
    sys.exit(f'找不到账号 {USER}')
uid = u['id']
home_jid = f'web:home-{uid}'
home = con.execute('SELECT * FROM registered_groups WHERE jid = ?', (home_jid,)).fetchone()
if not home:
    sys.exit(f'找不到 {USER} 的 home 会话')
print(f'✔ 账号：{u["username"]}（{u["display_name"]}）')
print(f'✔ home：{home_jid}')

# ── 1. 找/建会话行（agents, kind=conversation）
existing = con.execute(
    "SELECT id FROM agents WHERE chat_jid = ? AND name = ? AND kind = 'conversation'",
    (home_jid, THREAD_NAME),
).fetchone()
agent_id = existing['id'] if existing else str(uuid.uuid4())
virtual_jid = f'{home_jid}#agent:{agent_id}'
print(f'✔ 会话行：{agent_id}（{"复用" if existing else "新建"}）→ {virtual_jid}')

# ── 2. 取源消息
src_rows = con.execute('''
    SELECT m.*, s.sequence AS seq
    FROM message_ingest_sequences s
    JOIN messages m ON m.chat_jid = s.chat_jid AND m.id = s.message_id
    WHERE m.chat_jid = ?
    ORDER BY s.sequence
''', (SRC,)).fetchall()
if not src_rows:
    sys.exit('源会话没有消息，终止')
print(f'✔ 源消息 {len(src_rows)} 条（{src_rows[0]["timestamp"][:19]} → {src_rows[-1]["timestamp"][:19]}）')

if not RUN:
    print('\n[预览] 未写入。加 --commit 执行。')
    sys.exit(0)

# ── 3. 清旧数据（幂等）
for jid in (virtual_jid, OLD_REPLAY_JID):
    n = con.execute('DELETE FROM messages WHERE chat_jid = ?', (jid,)).rowcount
    con.execute('DELETE FROM message_ingest_sequences WHERE chat_jid = ?', (jid,))
    if n:
        print(f'✔ 清掉 {jid} 旧消息 {n} 条')
con.execute('DELETE FROM message_ingest_sequences WHERE chat_jid = ? AND message_id NOT IN (SELECT id FROM messages WHERE chat_jid = ?)',
            (virtual_jid, virtual_jid))
con.execute('DELETE FROM registered_groups WHERE jid = ?', (OLD_REPLAY_JID,))
con.execute('DELETE FROM chats WHERE jid = ?', (OLD_REPLAY_JID,))

# ── 4. 会话行 upsert
cols = [c[1] for c in con.execute('PRAGMA table_info(agents)')]
vals = {
    'id': agent_id,
    'group_folder': home['folder'],
    'chat_jid': home_jid,
    'name': THREAD_NAME,
    'prompt': '',
    'status': 'idle',
    'created_by': uid,
    'created_at': now,
    'completed_at': None,
    'result_summary': None,
    'last_im_jid': None,
    'spawned_from_jid': None,
    'source_kind': 'manual',
    'thread_id': None,
    'root_message_id': None,
    'title_source': 'manual',
    'last_active_at': src_rows[-1]['timestamp'],
    'kind': 'conversation',
}
con.execute('INSERT OR REPLACE INTO agents (%s) VALUES (%s)'
            % (','.join(cols), ','.join('?' * len(cols))),
            [vals.get(c) for c in cols])
print('✔ 已写 agents 会话行')

# ── 5. chats 行（防启动清理）
con.execute('INSERT OR REPLACE INTO chats (jid, name, last_message_time) VALUES (?,?,?)',
            (virtual_jid, THREAD_NAME, src_rows[-1]['timestamp']))

# ── 6. 复制消息（触发器自动分配 ingest 序列，不要手动插）
msg_cols = [c[1] for c in con.execute('PRAGMA table_info(messages)')]
copied = 0
for r in src_rows:
    d = {c: r[c] for c in msg_cols}
    d['id'] = str(uuid.uuid4())
    d['chat_jid'] = virtual_jid
    d['source_jid'] = virtual_jid
    con.execute('INSERT INTO messages (%s) VALUES (%s)'
                % (','.join(msg_cols), ','.join('?' * len(msg_cols))),
                [d[c] for c in msg_cols])
    copied += 1

con.commit()
chk = con.execute('SELECT COUNT(*) n, MIN(timestamp) a, MAX(timestamp) b FROM messages WHERE chat_jid = ?',
                  (virtual_jid,)).fetchone()
print(f'✔ 已复制 {copied} 条 | 回读 {chk["n"]} 条，{chk["a"][:19]} → {chk["b"][:19]}')
print(f'✔ 会话 id = {agent_id}')
con.close()
