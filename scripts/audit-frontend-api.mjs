/** 用真实端点验证：前台能不能翻到那 80 条测试记录。 */
import crypto from 'node:crypto';
import { initDatabase, getDb } from '/opt/sanshi-waimao/dist/db.js';
import { signSessionToken } from '/opt/sanshi-waimao/dist/auth.js';
import { SESSION_COOKIE_NAME_PLAIN } from '/opt/sanshi-waimao/dist/config.js';

await initDatabase();
const db = getDb();
const admin = db.prepare("SELECT id FROM users WHERE username='waimaoadmin'").get();
const sid = 'aud-' + crypto.randomBytes(8).toString('hex');
const n = new Date();
db.prepare(`INSERT INTO user_sessions (id,user_id,ip_address,user_agent,created_at,expires_at,last_active_at) VALUES (?,?,?,?,?,?,?)`)
  .run(sid, admin.id, '127.0.0.1', 'aud', n.toISOString(),
    new Date(Date.now() + 6e5).toISOString(), n.toISOString());
const cookie = `${SESSION_COOKIE_NAME_PLAIN}=${signSessionToken(sid)}`;
const get = async (p) => {
  const r = await fetch('http://127.0.0.1:3010' + p, { headers: { cookie } });
  const t = await r.text();
  let j; try { j = JSON.parse(t); } catch { j = { _raw: t.slice(0, 200) }; }
  return { s: r.status, j };
};

const JID = encodeURIComponent('web:main');
console.log('=== 第一页（前台默认请求）===');
let r = await get(`/api/groups/${JID}/messages?limit=50`);
console.log(`  状态 ${r.s}  返回 ${(r.j.messages || []).length} 条  hasMore=${r.j.hasMore}`);
if (r.j.messages?.length) {
  const asc = [...r.j.messages].reverse();
  console.log(`  时间范围 ${String(asc[0].timestamp).slice(0, 19)} → ${String(asc[asc.length - 1].timestamp).slice(0, 19)}`);
  console.log('  最后 3 条用户消息：');
  for (const m of asc.filter((x) => !x.is_from_me).slice(-3)) {
    console.log(`    ${String(m.timestamp).slice(0, 19)}  ${String(m.content || '').slice(0, 50)}`);
  }
}

console.log('\n=== 往前翻（模拟上滑加载）===');
// 🔴 接口返回 DESC（最新在前）=> 往回翻要用**最后一条（最旧）**的 sequence，不是第一条
let before = r.j.messages?.length ? r.j.messages[r.j.messages.length-1].sequence ?? r.j.messages[r.j.messages.length-1].timestamp : null;
let total = (r.j.messages || []).length;
for (let i = 0; i < 6 && before; i += 1) {
  const q = typeof before === 'number'
    ? `beforeSequence=${before}&limit=50`
    : `before=${encodeURIComponent(String(before))}&limit=50`;
  const p = await get(`/api/groups/${JID}/messages?${q}`);
  const rows = p.j.messages || [];
  if (!rows.length) { console.log(`  第 ${i + 2} 页：空，翻到底`); break; }
  total += rows.length;
  const asc = [...rows].reverse();
  console.log(`  第 ${i + 2} 页：${rows.length} 条，${String(asc[0].timestamp).slice(0, 19)} → ${String(asc[asc.length - 1].timestamp).slice(0, 19)}`);
  before = rows[rows.length-1].sequence ?? rows[rows.length-1].timestamp;
  if (!p.j.hasMore) { console.log('  hasMore=false，到顶'); break; }
}
console.log(`\n  可翻到总计 ≈ ${total} 条（库里 80 条）`);

console.log('\n=== 会话列表端点是哪个 ===');
for (const p of ['/api/groups', '/api/workspaces', '/api/sessions']) {
  const t = await get(p);
  console.log(`  ${p} → ${t.s}`);
  if (t.s === 200) {
    const arr = Array.isArray(t.j) ? t.j : (t.j.groups || t.j.chats || t.j.items || []);
    for (const c of arr.slice(0, 6)) {
      console.log(`     ${c.jid || c.id}  ${c.name || ''}  ${c.last_message_time || c.lastMessageTime || ''}`);
    }
  }
}

db.prepare('DELETE FROM user_sessions WHERE id=?').run(sid);
