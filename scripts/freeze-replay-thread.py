#!/usr/bin/env python3
"""
把回放会话"冻结"：status 置 completed + 清掉重启时被塞进来的恢复消息。

为什么是 completed 而不是 idle：
  src/db.ts:16376 `listActiveConversationAgents()` 只捞
  `status IN ('running','idle')` 的会话，启动恢复逻辑（src/index.ts:19255）
  正是遍历这个列表 —— 只要它是 idle，每次重启都会被判"上次没跑完"，
  塞一条"服务已重启…"并真的触发一次 Agent 运行（实测连跑两次，
  消息从 80 涨到 83）。置 completed 后不再进入恢复列表，历史纯只读。
"""
import json
import sqlite3

DB = '/opt/sanshi-waimao/data/db/messages.db'
J = 'web:home-14274396-ec35-4809-b2c7-64ea9ddf137d#agent:57dcd3cf-f81f-4fb2-a777-fd6d5cb0adb9'
AID = '57dcd3cf-f81f-4fb2-a777-fd6d5cb0adb9'
CUTOFF = '2026-11-04T22:35:44.250Z'   # 源会话最后一条的时间，之后的全是引擎塞的

con = sqlite3.connect(DB)
con.row_factory = sqlite3.Row

n1 = con.execute('''DELETE FROM messages WHERE chat_jid = ?
                    AND (id LIKE 'system-recover-%' OR timestamp > ?)''', (J, CUTOFF)).rowcount
print('清掉引擎塞的消息:', n1)

# 只保留有消息的游标行
con.execute('DELETE FROM message_ingest_sequences WHERE chat_jid = ? AND message_id NOT IN (SELECT id FROM messages WHERE chat_jid = ?)', (J, J))

rows = con.execute('''SELECT m.timestamp, m.id, s.sequence FROM message_ingest_sequences s
                      JOIN messages m ON m.chat_jid = s.chat_jid AND m.id = s.message_id
                      WHERE m.chat_jid = ? ORDER BY s.sequence''', (J,)).fetchall()
print('剩余', len(rows), '条：', rows[0]['timestamp'][:19], '→', rows[-1]['timestamp'][:19])

last = rows[-1]
cursor = {'timestamp': last['timestamp'], 'id': last['id'], 'sequence': last['sequence']}
for key in ('last_committed_cursor', 'last_agent_timestamp'):
    row = con.execute('SELECT value FROM router_state WHERE key = ?', (key,)).fetchone()
    data = json.loads(row['value']) if row and row['value'] else {}
    data[J] = cursor
    con.execute('INSERT OR REPLACE INTO router_state (key, value) VALUES (?,?)',
                (key, json.dumps(data, ensure_ascii=False)))

con.execute("UPDATE agents SET status = 'completed' WHERE id = ?", (AID,))
con.execute('''UPDATE messages SET delivery_status = NULL, delivery_mode = NULL,
               delivery_run_id = NULL, delivery_updated_at = NULL, delivery_priority = 0
               WHERE chat_jid = ?''', (J,))
con.commit()
print('agent status:', con.execute('SELECT status FROM agents WHERE id = ?', (AID,)).fetchone()[0])
print('最终消息数:', con.execute('SELECT COUNT(*) FROM messages WHERE chat_jid = ?', (J,)).fetchone()[0])
con.close()
