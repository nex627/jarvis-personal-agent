#!/usr/bin/env python3
"""把 web:main 的完整测试记录导出成一个可读的 HTML（对话气泡 + 卡片）。

用途：用户要在前台看「完整测试记录」，但前台默认只加载最新 50 条、
昨天的两轮 ERP 验收翻起来费劲。这份 HTML 是同一个库的完整快照，点开即读。
"""
import sqlite3, json, html, re, io

DB = '/opt/sanshi-waimao/data/db/messages.db'
OUT = '/opt/sanshi-waimao/test-records.html'
con = sqlite3.connect(DB)
con.row_factory = sqlite3.Row

rows = list(con.execute(
    "SELECT rowid rid, timestamp t, is_from_me me, content c, channel_context cc "
    "FROM messages WHERE chat_jid='web:main' ORDER BY rowid"))

ICON = {
    'sale': '📋', 'mo': '🏭', 'picking': '🚚', 'product': '📦', 'partner': '👥',
    'bom': '🧾', 'routing': '⚙️', 'rfq': '📨', 'po': '📥', 'invoice': '💰',
    'lead': '🎯', 'buyer': '🌍', 'quote': '🧮',
}
LABEL = {
    'sale': '销售订单', 'mo': '生产工单', 'picking': '调拨单', 'product': '物料档案',
    'partner': '往来单位', 'bom': '物料清单', 'routing': '工艺路线', 'rfq': '询价单',
    'po': '采购单', 'invoice': '发票', 'lead': '线索', 'buyer': '潜在客户', 'quote': '报价单',
}
TONE = {
    'amber': '#b45309', 'green': '#047857', 'blue': '#0369a1', 'red': '#b91c1c',
}

def md_lite(s):
    """极简 markdown → HTML：粗体、行内代码、标题、列表、表格、换行。"""
    s = html.escape(s or '')
    s = re.sub(r'^### (.+)$', r'<h4>\1</h4>', s, flags=re.M)
    s = re.sub(r'^## (.+)$', r'<h3>\1</h3>', s, flags=re.M)
    s = re.sub(r'\*\*(.+?)\*\*', r'<strong>\1</strong>', s)
    s = re.sub(r'`([^`]+)`', r'<code>\1</code>', s)
    s = re.sub(r'^- (.+)$', r'<li>\1</li>', s, flags=re.M)
    s = re.sub(r'(<li>.*?</li>\n?)+', lambda m: '<ul>' + m.group(0) + '</ul>', s, flags=re.S)
    # 表格
    lines = s.split('\n')
    out, tbl = [], []
    def flush():
        if not tbl: return
        if len(tbl) >= 2:
            cells = [c for c in tbl[0].split('|') if c.strip()]
            head = '<tr>' + ''.join(f'<th>{c.strip()}</th>' for c in cells) + '</tr>'
            body = ''
            for ln in tbl[2:]:
                cs = [c for c in ln.split('|') if c.strip()]
                body += '<tr>' + ''.join(f'<td>{c.strip()}</td>' for c in cs) + '</tr>'
            out.append(f'<table>{head}{body}</table>')
        tbl.clear()
    for ln in lines:
        if ln.strip().startswith('|'):
            tbl.append(ln.strip())
        else:
            flush()
            out.append(ln)
    flush()
    s = '\n'.join(out)
    s = s.replace('\n\n', '</p><p>').replace('\n', '<br>')
    return f'<p>{s}</p>'

def cards_html(cc_text):
    if not cc_text:
        return ''
    try:
        cc = json.loads(cc_text)
    except Exception:
        return ''
    cards = (cc.get('bizCard') or {}).get('cards') or []
    out = []
    for c in cards:
        d = c.get('data') or c
        kind = d.get('kind') or '?'
        tone = TONE.get(d.get('tone') or d.get('badgeTone') or 'amber', TONE['amber'])
        rows_html = ''.join(
            f'<div class="r"><span class="k">{html.escape(str(r[0]))}</span>'
            f'<span class="v">{html.escape(str(r[1]))}</span></div>'
            for r in (d.get('rows') or []) if isinstance(r, (list, tuple)) and len(r) >= 2
        )
        out.append(f'''<div class="card{' pending' if d.get('pending') else ''}">
  <div class="ch"><span class="ic">{ICON.get(kind, '📄')}</span>
    <span class="nm">{html.escape(str(d.get('name') or '—'))}</span>
    <span class="bd" style="color:{tone};border-color:{tone}">{html.escape(str(d.get('badge') or ''))}</span>
  </div>
  <div class="ct">{html.escape(LABEL.get(kind, kind))} · {html.escape(kind)}</div>
  {rows_html}
</div>''')
    return '<div class="cards">' + ''.join(out) + '</div>' if out else ''

# 按 20 分钟切轮次
from datetime import datetime
sessions, cur, prev = [], None, None
for r in rows:
    ts = r['t']
    gap = False
    if prev:
        a = datetime.fromisoformat(prev.replace('Z', '+00:00'))
        b = datetime.fromisoformat(ts.replace('Z', '+00:00'))
        gap = (b - a).total_seconds() > 1200
    if cur is None or gap:
        if cur: sessions.append(cur)
        cur = {'start': ts, 'msgs': []}
    cur['msgs'].append(r)
    prev = ts
if cur: sessions.append(cur)

NAMES = ['第一次 12 阶段 ERP 验收（旧版，暴露 7 个缺陷）',
         '第二次 12 阶段 ERP 验收（修完缺陷重跑）',
         '获客链路测试（失败版 → 修复版 → 单轮验证）']

body = []
for i, s in enumerate(sessions):
    a = s['start'][:16].replace('T', ' ')
    b = s['msgs'][-1]['t'][:16].replace('T', ' ')
    title = NAMES[i] if i < len(NAMES) else f'第 {i+1} 段'
    body.append(f'<div class="round"><div class="rh"><b>第 {i+1} 轮</b> · {title}'
                f'<span class="rt">{a} → {b[11:]} · {len(s["msgs"])} 条</span></div>')
    for m in s['msgs']:
        t = m['t'][11:19]
        c = (m['c'] or '').strip()
        if not m['me']:
            body.append(f'<div class="msg u"><div class="mt">{t} · 用户</div><div class="mb">{md_lite(c)}</div></div>')
        elif c == 'context_reset':
            body.append(f'<div class="reset">— {t} 上下文已清除（历史消息保留）—</div>')
        else:
            cards = cards_html(m['cc'])
            body.append(f'<div class="msg a"><div class="mt">{t} · 总调度</div>'
                        f'<div class="mb">{md_lite(c)}</div>{cards}</div>')
    body.append('</div>')

n_cards = sum(len((json.loads(m['cc']).get('bizCard') or {}).get('cards') or [])
              for m in rows if m['me'] and m['cc'] and 'bizCard' in (m['cc'] or ''))

page = f'''<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>测试记录 · 完整对话回放</title>
<style>
:root {{ --bg:#f7f7f8; --fg:#1a1a1a; --sub:#6b7280; --line:#e5e7eb; --card:#fff; --accent:#2563eb; }}
* {{ box-sizing:border-box; }}
body {{ margin:0; background:var(--bg); color:var(--fg);
  font:14px/1.7 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif; }}
.wrap {{ max-width:900px; margin:0 auto; padding:28px 18px 80px; }}
h1 {{ font-size:22px; margin:0 0 6px; }}
.meta {{ color:var(--sub); font-size:13px; margin-bottom:22px; }}
.meta b {{ color:var(--fg); }}
.hint {{ background:#fff; border:1px solid var(--line); border-left:3px solid var(--accent);
  border-radius:6px; padding:12px 14px; margin-bottom:24px; font-size:13px; }}
.round {{ margin-bottom:34px; }}
.rh {{ font-size:15px; padding:10px 0 12px; border-bottom:2px solid var(--line); margin-bottom:16px; }}
.rt {{ float:right; color:var(--sub); font-size:12px; font-weight:400; }}
.msg {{ margin:14px 0; }}
.msg.u {{ text-align:right; }}
.msg.u .mb {{ background:#dcfce7; display:inline-block; text-align:left; max-width:78%;
  padding:10px 14px; border-radius:12px 12px 2px 12px; }}
.msg.a .mb {{ background:#fff; border:1px solid var(--line); padding:12px 16px;
  border-radius:12px 12px 12px 2px; max-width:88%; }}
.msg.a .mb p {{ margin:0 0 8px; }}
.mt {{ font-size:11px; color:var(--sub); margin-bottom:4px; }}
.msg.u .mt {{ text-align:right; }}
.mb code {{ background:#f3f4f6; padding:1px 5px; border-radius:3px; font-size:12px;
  font-family:ui-monospace,Consolas,monospace; }}
.mb table {{ border-collapse:collapse; margin:8px 0; font-size:13px; width:100%; }}
.mb th,.mb td {{ border:1px solid var(--line); padding:5px 9px; text-align:left; }}
.mb th {{ background:#f9fafb; font-weight:600; }}
.mb ul {{ margin:6px 0; padding-left:20px; }}
.mb h3,.mb h4 {{ font-size:14px; margin:12px 0 6px; }}
.reset {{ text-align:center; color:var(--sub); font-size:12px; margin:18px 0;
  padding:6px; border-top:1px dashed var(--line); border-bottom:1px dashed var(--line); }}
.cards {{ display:grid; grid-template-columns:repeat(auto-fill,minmax(260px,1fr));
  gap:10px; margin-top:12px; }}
.card {{ background:var(--card); border:1px solid var(--line); border-radius:8px; padding:11px 13px; }}
.card.pending {{ border-style:dashed; opacity:.85; }}
.ch {{ display:flex; align-items:center; gap:7px; margin-bottom:6px; }}
.ic {{ font-size:16px; }}
.nm {{ font-weight:600; font-size:13px; flex:1; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }}
.bd {{ font-size:11px; border:1px solid; border-radius:10px; padding:1px 7px; white-space:nowrap; }}
.ct {{ font-size:11px; color:var(--sub); margin-bottom:8px; }}
.r {{ display:flex; justify-content:space-between; gap:10px; font-size:12.5px; padding:2px 0;
  border-bottom:1px solid #f3f4f6; }}
.r:last-child {{ border-bottom:none; }}
.k {{ color:var(--sub); flex-shrink:0; }}
.v {{ text-align:right; font-weight:500; }}
</style></head><body><div class="wrap">
<h1>测试记录 · 完整对话回放</h1>
<div class="meta">共 <b>{len(rows)}</b> 条消息 · <b>{n_cards}</b> 张业务卡片 ·
时间跨度 <b>{rows[0]['t'][:16].replace('T',' ')} → {rows[-1]['t'][:16].replace('T',' ')}</b></div>
<div class="hint">
这份是 <code>web:main</code> 会话的完整快照（与前台同一个库）。<br>
在前台看：登录 <b>waimaoadmin</b> → 左侧第 1 项「waimaoadmin Home」→ 打开后默认只显示最新 50 条，
<b>往上滚</b>会继续加载（昨天两轮 ERP 验收在最早的 56 条里）。<br>
卡片是纯静态渲染，不能点「查看详情」—— 交互要走前台。
</div>
{''.join(body)}
</div></body></html>'''

io.open(OUT, 'w', encoding='utf-8').write(page)
print(f'已生成 {OUT}（{len(page)} 字节，{len(rows)} 条消息，{n_cards} 张卡）')
