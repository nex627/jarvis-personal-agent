#!/usr/bin/env python3
"""
把回放会话的「已消费游标」推进到末尾，让引擎启动恢复不再把它当成
"上次没跑完、还有 80 条待处理"。

背景（实测）：
  src/index.ts:19255 附近的启动恢复逻辑，对 status='running' 的会话
  （或 lastCommittedCursor 落后于消息的会话）会：
    ① 插一条 "服务已重启，正在恢复上次未完成的任务..."
    ② 把 status 打回 running → 前端侧栏显示"正在生成回复"
    ③ 真的触发一次 Agent 运行
  新造的虚拟 jid 没有游标 ⇒ committedCursor 为空 ⇒ 80 条全被当成待处理。
  游标存在 router_state 表的 JSON 里（key = last_committed_cursor /
  last_agent_timestamp），格式 {timestamp, id, sequence}。
"""
import json
import sqlite3

DB = '/opt/sanshi-waimao/data/db/messages.db'
J = 'web:home-14274396-ec35-4809-b2c7-64ea9ddf137d#agent:57dcd3cf-f81f-4fb2-a777-fd6d5cb0adb9'
AID = '57dcd3cf-f81f-4fb2-a777-fd6d5cb0adb9'

con = sqlite3.connect(DB)
con.row_factory = sqlite3.Row

# 1) 删掉引擎插入的恢复提示
n = con.execute("DELETE FROM messages WHERE chat_jid = ? AND id LIKE 'system-recover-%'", (J,)).rowcount
print('删除恢复提示:', n)

# 2) 取最后一条（按 ingest 序列），作为游标
last = con.execute('''
    SELECT m.timestamp, m.id, s.sequence
    FROM message_ingest_sequences s
    JOIN messages m ON m.chat_jid = s.chat_jid AND m.id = s.message_id
    WHERE m.chat_jid = ?
    ORDER BY s.sequence DESC LIMIT 1
''', (J,)).fetchone()
if not last:
    raise SystemExit('没有消息，无法定位游标')
cursor = {'timestamp': last['timestamp'], 'id': last['id'], 'sequence': last['sequence']}
print('游标 →', cursor)

# 3) 写进两张游标表
for key in ('last_committed_cursor', 'last_agent_timestamp'):
    row = con.execute('SELECT value FROM router_state WHERE key = ?', (key,)).fetchone()
    data = json.loads(row['value']) if row and row['value'] else {}
    data[J] = cursor
    con.execute('INSERT OR REPLACE INTO router_state (key, value) VALUES (?,?)',
                (key, json.dumps(data, ensure_ascii=False)))
    print(f'✔ {key} 已写入（共 {len(data)} 项）')

# 4) 会话状态归位
con.execute("UPDATE agents SET status = 'idle' WHERE id = ?", (AID,))
# 5) 投递状态清空（历史回放不是待投递队列）
con.execute('''UPDATE messages SET delivery_status = NULL, delivery_mode = NULL,
               delivery_run_id = NULL, delivery_updated_at = NULL, delivery_priority = 0
               WHERE chat_jid = ?''', (J,))

con.commit()
print('剩余消息数:', con.execute('SELECT COUNT(*) FROM messages WHERE chat_jid = ?', (J,)).fetchone()[0])
print('agent status:', con.execute('SELECT status FROM agents WHERE id = ?', (AID,)).fetchone()[0])
con.close()
