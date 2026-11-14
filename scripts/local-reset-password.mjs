/**
 * 本地版：重置指定账号的密码（只改本地库，不影响线上）。
 *
 * 用法（容器内）：
 *   docker exec waimao-local node /src/scripts/local-reset-password.mjs <用户名> <新密码>
 */
import Database from 'better-sqlite3';
import { hashPassword } from '../dist/auth.js';

const [user, pass] = process.argv.slice(2);
if (!user || !pass) {
  console.error('用法: node local-reset-password.mjs <用户名> <新密码>');
  process.exit(1);
}
if (pass.length < 6) {
  console.error('密码至少 6 位');
  process.exit(1);
}

const db = new Database('/src/data/db/messages.db');
const row = db.prepare('SELECT id, username, display_name FROM users WHERE username = ?').get(user);
if (!row) {
  const all = db.prepare("SELECT username FROM users WHERE deleted_at IS NULL ORDER BY username").all();
  console.error(`没有账号 ${user}。可用账号：${all.map((x) => x.username).join(', ')}`);
  process.exit(1);
}

const hash = await hashPassword(pass);
db.prepare('UPDATE users SET password_hash = ?, must_change_password = 0, updated_at = ? WHERE id = ?')
  .run(hash, new Date().toISOString(), row.id);
db.close();
console.log(`✔ ${row.username}（${row.display_name}）密码已重置`);
