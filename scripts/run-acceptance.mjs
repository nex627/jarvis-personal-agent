/**
 * 12 阶段验收批处理（v2）：逐条发消息、等回复、记录卡片，全程留在前台会话 web:main。
 *
 * 🔴 v1 的两个时序 bug（已修）：
 *   1. `/clear` 的回复 "context_reset" 比等待时间回来得晚，被当成阶段 1 的回复；
 *      紧接着阶段 1 的真正回复又被当成阶段 2 的回复 —— 整条链错位一格。
 *   2. 用 `timestamp > since` 判本轮消息不可靠（上一轮回复可能刚好在 since 之后到），
 *      改成用**自增 rowid** 定位：发送前记住 max(rowid)，只看 id > 它的行。
 *
 * 用法：node run-acceptance.mjs
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import { initDatabase, getDb } from '/opt/sanshi-waimao/dist/db.js';
import { signSessionToken } from '/opt/sanshi-waimao/dist/auth.js';
import { SESSION_COOKIE_NAME_PLAIN } from '/opt/sanshi-waimao/dist/config.js';

const BASE = 'http://127.0.0.1:3010';
const CHAT_JID = 'web:main';
const LOG = '/tmp/acceptance-run2.log';

const STEPS = [
  {
    n: 1,
    say: '客户 EURASIA 口述下单，要 6 个料：板式平焊法兰 DN200 100 个、板式平焊法兰 DN150 400 个、石墨垫片 DN200 100 个、螺栓螺母 Grade 8.8 DN200 1000 套、椭圆法兰 DN600 厚34 5 个、同心大小头 XS 4X3/4 无缝 1000 个。交货日 2026-11-20。先建草稿，别确认。',
  },
  { n: 2, say: '先跑核料，看齐套率。' },
  { n: 3, say: '自制那几项按缺多少做多少展开到底层原料，钢板和钢管各要多少？' },
  { n: 4, say: '先发询价单，别转采购单。' },
  { n: 5, say: '5 张询价单我都导出了，价格就按现在这个。确认这 5 张成采购单，货按已到货处理（收货入库）。' },
  { n: 6, say: '货到了，现在齐套率多少？' },
  { n: 7, say: '差的建工单，先草稿。' },
  { n: 8, say: '不用补工序，我们这几种件是标准件，车间按老工艺直接做，不按系统工时排。原料都到齐了，这 3 张工单直接投产：DN200 法兰 60 个、DN150 法兰 110 个、大小头 200 个。' },
  { n: 9, say: '车间报完工：3 张工单的数量全部做完了，入库。' },
  { n: 10, say: '把销售订单确认掉，整单发出去。' },
  { n: 11, say: '给我对账：订单金额、采购合计、入库单、工单、出库单、期末库存。' },
];

await initDatabase();
const db = getDb();
const admin = db.prepare("SELECT id FROM users WHERE role='admin' AND status='active' LIMIT 1").get();
const sid = 'acc3-' + crypto.randomBytes(12).toString('hex');
const now = new Date();
db.prepare(`INSERT INTO user_sessions (id,user_id,ip_address,user_agent,created_at,expires_at,last_active_at) VALUES (?,?,?,?,?,?,?)`)
  .run(sid, admin.id, '127.0.0.1', 'acceptance3', now.toISOString(),
    new Date(Date.now() + 3 * 3600 * 1000).toISOString(), now.toISOString());
const cookie = `${SESSION_COOKIE_NAME_PLAIN}=${signSessionToken(sid)}`;

const out = (s) => {
  console.log(s);
  fs.appendFileSync(LOG, s + '\n');
};

/** 当前会话里 AI 消息的最大 rowid。 */
function maxId() {
  const r = db.prepare('SELECT COALESCE(MAX(rowid),0) AS m FROM messages WHERE chat_jid = ? AND is_from_me = 1')
    .get(CHAT_JID);
  return Number(r.m);
}

/**
 * 等「本轮」回复：只看 rowid > baseId 的 AI 消息，
 * 且最后一条超过 12 秒没有新消息才算定稿。
 */
async function waitReply(baseId, timeoutMs = 480000) {
  const sql = `SELECT rowid AS rid, content, timestamp, channel_context FROM messages
               WHERE chat_jid = ? AND is_from_me = 1 AND rowid > ?
               ORDER BY rowid ASC`;
  const t0 = Date.now();
  let lastBeat = 0;
  while (Date.now() - t0 < timeoutMs) {
    const rows = db.prepare(sql).all(CHAT_JID, baseId);
    if (rows.length) {
      const last = rows[rows.length - 1];
      const lastTs = new Date(last.timestamp).getTime();
      const quiet = Date.now() - lastTs;
      if (last.content && last.content.trim() && quiet > 12000) {
        return { rows, elapsed: Math.round((Date.now() - t0) / 1000) };
      }
      if (Date.now() - lastBeat > 30000) {
        out(`    …等待中 ${Math.round((Date.now() - t0) / 1000)}s（${rows.length} 条，静默 ${Math.round(quiet / 1000)}s）`);
        lastBeat = Date.now();
      }
    } else if (Date.now() - lastBeat > 30000) {
      out(`    …等待中 ${Math.round((Date.now() - t0) / 1000)}s（暂无回复）`);
      lastBeat = Date.now();
    }
    await new Promise((r) => setTimeout(r, 3000));
  }
  return null;
}

/** 等到「没有新 AI 消息」超过 quietMs，用于清理上一轮残留。 */
async function drain(quietMs = 12000, maxMs = 180000) {
  const t0 = Date.now();
  let last = maxId();
  while (Date.now() - t0 < maxMs) {
    await new Promise((r) => setTimeout(r, 2000));
    const m = maxId();
    const row = db.prepare('SELECT timestamp FROM messages WHERE chat_jid=? AND is_from_me=1 ORDER BY rowid DESC LIMIT 1').get(CHAT_JID);
    const quiet = row ? Date.now() - new Date(row.timestamp).getTime() : quietMs;
    if (m === last && quiet > quietMs) return;
    last = m;
  }
}

function printCards(content) {
  let cc = null;
  try { cc = content ? JSON.parse(content) : null; } catch { /* ignore */ }
  const cards = cc?.bizCard?.cards || [];
  if (!cards.length) { out('    【卡片】无'); return; }
  out(`    【卡片】${cards.length} 张`);
  for (const c of cards) {
    const d = c.data || c;
    out(`      · ${d.kind} | ${d.name || '-'} | ${d.badge || '-'}${d.pending ? ' [pending]' : ''}`);
    for (const r of (d.rows || []).slice(0, 5)) out(`          ${r[0]}：${r[1]}`);
  }
}

out(`\n${'='.repeat(70)}\n验收开始 ${new Date().toISOString()}  会话=${CHAT_JID}\n${'='.repeat(70)}`);

out('\n[清上下文] 发 /clear 并等待完全静默');
await fetch(`${BASE}/api/messages`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', cookie },
  body: JSON.stringify({ chatJid: CHAT_JID, content: '/clear' }),
});
await drain(15000, 120000);
out(`  清完，当前最大 rowid=${maxId()}`);

for (const step of STEPS) {
  out(`\n${'─'.repeat(70)}\n【阶段 ${step.n}】用户：${step.say}`);
  const baseId = maxId();
  const res = await fetch(`${BASE}/api/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', cookie },
    body: JSON.stringify({ chatJid: CHAT_JID, content: step.say }),
  });
  if (!res.ok) {
    out(`  ✗ 发送失败 ${res.status}: ${(await res.text()).slice(0, 300)}`);
    break;
  }
  const r = await waitReply(baseId);
  if (!r) { out('  ✗ 超时无回复'); break; }
  const last = r.rows[r.rows.length - 1];
  out(`  （${r.elapsed}s，${r.rows.length} 条）`);
  printCards(last.channel_context);
  out('\n  【回复】');
  out(last.content.slice(0, 3500));
}

db.prepare('DELETE FROM user_sessions WHERE id=?').run(sid);
out(`\n验收结束 ${new Date().toISOString()}`);
