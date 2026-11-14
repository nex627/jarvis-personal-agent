#!/usr/bin/env python3
"""从库里导出「测试记录索引」：哪段时间跑了什么、出了哪些卡、对应哪些单据号。"""
import sqlite3, json, re

DB = '/opt/sanshi-waimao/data/db/messages.db'
con = sqlite3.connect(DB)
con.row_factory = sqlite3.Row

rows = list(con.execute("""
    SELECT rowid rid, timestamp t, is_from_me me, content c, channel_context cc
      FROM messages WHERE chat_jid='web:main' ORDER BY rowid"""))

print('# 测试记录索引（前台可回看）\n')
print('> 来源：`web:main`（waimaoadmin 的主会话），共 %d 条。' % len(rows))
print('> 前台怎么看：登录 waimaoadmin → 左侧会话列表第 1 项「waimaoadmin Home」→ 往上滑加载更多（每页 50 条）。\n')

# 按「时间间隔 > 20 分钟」切轮次。
# 🔴 不能按 context_reset 切：一次验收里会反复 /clear 重试，
#    按它切会把一轮 12 阶段切成 8 个碎片（实测），索引就没法看了。
#    context_reset 只在轮内标一个「清上下文」位置。
from datetime import datetime

sessions = []
cur = None
prev_ts = None
for r in rows:
    ts = r['t']
    gap = False
    if prev_ts:
        a = datetime.fromisoformat(prev_ts.replace('Z', '+00:00'))
        b = datetime.fromisoformat(ts.replace('Z', '+00:00'))
        gap = (b - a).total_seconds() > 1200
    if cur is None or gap:
        if cur:
            sessions.append(cur)
        cur = {'start': ts, 'msgs': []}
    cur['msgs'].append(r)
    prev_ts = ts
if cur:
    sessions.append(cur)

# 给每一轮起名（按首条用户消息 + 卡片特征）
def label_of(s):
    users = [m for m in s['msgs'] if not m['me']]
    cards = {}
    for m in s['msgs']:
        if m['me'] and m['cc']:
            try:
                cc = json.loads(m['cc'])
                for c in (cc.get('bizCard') or {}).get('cards') or []:
                    k = (c.get('data') or c).get('kind', '?')
                    cards[k] = cards.get(k, 0) + 1
            except Exception:
                pass
    first = (users[0]['c'] or '')[:40].replace('\n', ' ') if users else '(无用户消息)'
    if cards.get('buyer'):
        return f'获客链路测试（{first}…）', cards
    if cards.get('rfq') and cards.get('picking'):
        return f'12 阶段 ERP 验收（{first}…）', cards
    return f'{first}…', cards

print('| # | 时间段 | 条数 | 内容 | 卡片 |')
print('|---|---|---|---|---|')
for i, s in enumerate(sessions, 1):
    name, cards = label_of(s)
    a = s['start'][:16].replace('T', ' ')
    b = s['msgs'][-1]['t'][:16].replace('T', ' ')
    card_s = ', '.join(f'{k}×{v}' for k, v in sorted(cards.items())) or '—'
    print(f"| {i} | {a} → {b[11:]} | {len(s['msgs'])} | {name} | {card_s} |")

print('\n---\n')
print('## 逐轮明细\n')
for i, s in enumerate(sessions, 1):
    name, cards = label_of(s)
    print(f"### 第 {i} 轮 · {s['start'][:16].replace('T',' ')} · {name}\n")
    for m in s['msgs']:
        t = m['t'][11:16]
        if not m['me']:
            print(f"- **{t} 用户**：{(m['c'] or '')[:120]}")
        else:
            c = (m['c'] or '').strip()
            if c == 'context_reset':
                print(f"- `{t}` 上下文已清除")
                continue
            # 抽单据号
            ids = sorted(set(re.findall(r'\b(?:S\d{5}|P\d{5}|WH/[A-Z]+/\d{5}|WH/MO/\d{5}|INV/\d{4}/\d{5}|MO/\d{5})\b', c)))
            kinds = []
            if m['cc']:
                try:
                    cc = json.loads(m['cc'])
                    for cc2 in (cc.get('bizCard') or {}).get('cards') or []:
                        d = cc2.get('data') or cc2
                        kinds.append(f"{d.get('kind')}:{d.get('name')}")
                except Exception:
                    pass
            line = f"- `{t}` AI 回复 {len(c)} 字"
            if ids:
                line += f"，单据 {' / '.join(ids[:6])}"
            if kinds:
                line += f"，卡片 {len(kinds)} 张（{'; '.join(kinds[:5])}）"
            print(line)
    print()
