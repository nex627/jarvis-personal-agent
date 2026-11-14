/**
 * 获客链路对话验收（前台 web:main，总调度）
 *
 * 9 条验收标准（见 docs/16 §8）：
 *  1 说「找 5 个欧洲买法兰的客户」→ 5 张 buyer 卡 + 总命中数 + 数据截止日
 *  2 卡 kind=buyer（没被白名单丢弃）
 *  3 说「都加入线索」→ 5 张 lead 卡
 *  4 独立查 crm.lead → 5 条，stage=New，referred=customs:*
 *  5 前台 CRM 页能看见（由 verify 脚本查库代替）
 *  6 再说一次 → 全部 created=false，不新增
 *  7 说「找南极洲的客户」→ 如实说没有，不编
 *  8 海关库空时 → 如实说空（单独脚本验）
 *  9 品牌检查：不出现 Odoo / HappyClaw
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import { initDatabase, getDb } from '/opt/sanshi-waimao/dist/db.js';
import { signSessionToken } from '/opt/sanshi-waimao/dist/auth.js';
import { SESSION_COOKIE_NAME_PLAIN } from '/opt/sanshi-waimao/dist/config.js';

const BASE = 'http://127.0.0.1:3010';
const CHAT_JID = 'web:main';
const LOG = '/tmp/lead-acceptance.log';

const STEPS = [
  { n: 1, say: '用海关数据帮我找 5 个欧洲买法兰管件的客户，按采购额排。' },
  { n: 2, say: '把这 5 家都加入 CRM 线索，我名下的。' },
  { n: 3, say: '再把这 5 家加一次线索（我要确认不会重复建）。' },
  { n: 4, say: '帮我找 3 个南极洲的客户。' },
];

await initDatabase();
const db = getDb();
const admin = db.prepare("SELECT id FROM users WHERE role='admin' AND status='active' LIMIT 1").get();
const sid = 'lead-' + crypto.randomBytes(12).toString('hex');
const now = new Date();
db.prepare(`INSERT INTO user_sessions (id,user_id,ip_address,user_agent,created_at,expires_at,last_active_at) VALUES (?,?,?,?,?,?,?)`)
  .run(sid, admin.id, '127.0.0.1', 'leadacc', now.toISOString(),
    new Date(Date.now() + 2 * 3600 * 1000).toISOString(), now.toISOString());
const cookie = `${SESSION_COOKIE_NAME_PLAIN}=${signSessionToken(sid)}`;

const out = (s) => { console.log(s); fs.appendFileSync(LOG, s + '\n'); };
const maxId = () => Number(db.prepare(
  'SELECT COALESCE(MAX(rowid),0) AS m FROM messages WHERE chat_jid=? AND is_from_me=1').get(CHAT_JID).m);

async function waitReply(baseId, timeoutMs = 420000) {
  const sql = `SELECT rowid AS rid, content, timestamp, channel_context FROM messages
               WHERE chat_jid=? AND is_from_me=1 AND rowid>? ORDER BY rowid ASC`;
  const t0 = Date.now();
  let beat = 0;
  while (Date.now() - t0 < timeoutMs) {
    const rows = db.prepare(sql).all(CHAT_JID, baseId);
    if (rows.length) {
      const last = rows[rows.length - 1];
      const quiet = Date.now() - new Date(last.timestamp).getTime();
      if (last.content && last.content.trim() && quiet > 12000) {
        return { rows, elapsed: Math.round((Date.now() - t0) / 1000) };
      }
      if (Date.now() - beat > 30000) {
        out(`    …等待 ${Math.round((Date.now() - t0) / 1000)}s（${rows.length} 条）`);
        beat = Date.now();
      }
    }
    await new Promise((r) => setTimeout(r, 3000));
  }
  return null;
}

async function drain(quietMs = 15000, maxMs = 180000) {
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

function printCards(ccText) {
  let cc = null;
  try { cc = ccText ? JSON.parse(ccText) : null; } catch { /* ignore */ }
  const cards = cc?.bizCard?.cards || [];
  if (!cards.length) { out('    【卡片】无'); return []; }
  out(`    【卡片】${cards.length} 张`);
  const kinds = {};
  for (const c of cards) {
    const d = c.data || c;
    kinds[d.kind] = (kinds[d.kind] || 0) + 1;
    out(`      · ${d.kind} | ${d.name || '-'} | ${d.badge || '-'}${d.ref ? ` | ref=${String(d.ref).slice(0, 8)}` : ''}`);
  }
  out(`    【卡片类型】${JSON.stringify(kinds)}`);
  return cards;
}

out(`\n${'='.repeat(72)}\n获客验收 ${new Date().toISOString()}\n${'='.repeat(72)}`);

await fetch(`${BASE}/api/messages`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', cookie },
  body: JSON.stringify({ chatJid: CHAT_JID, content: '/clear' }),
});
await drain();
out(`清上下文完成，rowid=${maxId()}`);

for (const step of STEPS) {
  out(`\n${'─'.repeat(72)}\n【阶段 ${step.n}】${step.say}`);
  const baseId = maxId();
  const res = await fetch(`${BASE}/api/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', cookie },
    body: JSON.stringify({ chatJid: CHAT_JID, content: step.say }),
  });
  if (!res.ok) { out(`  ✗ 发送失败 ${res.status}`); break; }
  const r = await waitReply(baseId);
  if (!r) { out('  ✗ 超时'); break; }
  const last = r.rows[r.rows.length - 1];
  out(`  （${r.elapsed}s，${r.rows.length} 条）`);
  printCards(last.channel_context);
  out('\n  【回复】');
  out(last.content.slice(0, 3000));
}

db.prepare('DELETE FROM user_sessions WHERE id=?').run(sid);
out(`\n验收结束 ${new Date().toISOString()}`);
