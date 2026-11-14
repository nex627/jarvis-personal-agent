/** admin 视角的会话列表：web:main 在不在、排第几、最后消息时间对不对。 */
import crypto from 'node:crypto';
import { initDatabase, getDb } from '/opt/sanshi-waimao/dist/db.js';
import { signSessionToken } from '/opt/sanshi-waimao/dist/auth.js';
import { SESSION_COOKIE_NAME_PLAIN } from '/opt/sanshi-waimao/dist/config.js';

await initDatabase();
const db = getDb();
const admin = db.prepare("SELECT id FROM users WHERE username='waimaoadmin'").get();
const sid = 'ls-' + crypto.randomBytes(8).toString('hex');
const n = new Date();
db.prepare(`INSERT INTO user_sessions (id,user_id,ip_address,user_agent,created_at,expires_at,last_active_at) VALUES (?,?,?,?,?,?,?)`)
  .run(sid, admin.id, '127.0.0.1', 'ls', n.toISOString(),
    new Date(Date.now() + 6e5).toISOString(), n.toISOString());
const cookie = `${SESSION_COOKIE_NAME_PLAIN}=${signSessionToken(sid)}`;

const r = await fetch('http://127.0.0.1:3010/api/groups', { headers: { cookie } });
const j = await r.json();
const groups = j.groups || {};
const rows = Object.entries(groups).map(([jid, g]) => ({
  jid,
  name: g.name,
  kind: g.kind,
  t: g.lastMessageTime || '',
  msg: String(g.lastMessage || '').slice(0, 30),
}));
rows.sort((a, b) => String(b.t).localeCompare(String(a.t)));

console.log(`admin 能看到 ${rows.length} 个会话（按最后消息时间倒序）\n`);
for (const [i, x] of rows.entries()) {
  const hit = x.jid === 'web:main' ? '  ★★ 测试记录在这 ★★' : '';
  console.log(`${String(i + 1).padStart(2)}. ${x.t.slice(0, 19)}  ${x.kind.padEnd(5)} ${x.name.padEnd(22)} ${x.jid}${hit}`);
}

const main = rows.find((x) => x.jid === 'web:main');
console.log('\nweb:main 在列表里:', main ? `是，第 ${rows.indexOf(main) + 1} 位，最后消息 ${main.t}` : '否');

db.prepare('DELETE FROM user_sessions WHERE id=?').run(sid);
