#!/usr/bin/env node
/**
 * 引擎用户 ↔ Odoo 用户 映射同步（幂等）
 *
 * 背景：
 *   `crm_user_map` 是「人」的翻译表：引擎 users.id(uuid) ↔ Odoo res_users.id(整数)。
 *   不建这张表，Odoo 返回的 `user_id: [6, "平台管理员"]` 在引擎侧无法翻译成 owner，
 *   于是所有客户都被判成「无负责人」⇒ 全挤进公海，「我的客户」永远是 0。
 *
 * 为什么不用 crm-user-map.ts 里的 seedDefaultUserMapping：
 *   那是个**兜底启发式**（先 hc.sales，再 ODOO_USER，最后最小 uid），
 *   结果往往把引擎 admin 绑到 MCP 集成账号上（该账号在 Odoo 里一条记录都不负责）。
 *   本脚本做的是**按 username == login 精确对齐**，建好账号矩阵后跑一次即可。
 *
 * 用法（在引擎目录下执行，需要能读引擎库 + 连 Odoo）：
 *   cd /opt/sanshi-waimao && set -a && . ./.env && set +a \
 *     && node <本脚本>
 */

import { initDatabase, getDb } from '/opt/sanshi-waimao/dist/db.js';

const BASE = (process.env.ODOO_URL || process.env.ODOO_BASE_URL || 'http://127.0.0.1:8069').replace(/\/+$/, '');
const DB = process.env.ODOO_DB || 'erp_waimao';
const USER = process.env.ODOO_USER || 'waimao_api';
const PWD = process.env.ODOO_PASSWORD || '';

async function rpc(service, method, args) {
  const res = await fetch(`${BASE}/jsonrpc`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', method: 'call', params: { service, method, args }, id: Date.now() }),
  });
  const j = await res.json();
  if (j.error) throw new Error(j.error.data?.message || j.error.message);
  return j.result;
}

const uid = await rpc('common', 'authenticate', [DB, USER, PWD, {}]);
if (!uid) throw new Error(`Odoo 认证失败 ${DB}/${USER}`);

const odooUsers = await rpc('object', 'execute_kw', [DB, uid, PWD, 'res.users', 'search_read',
  [[['active', '=', true]]], { fields: ['id', 'login', 'name'] }]);
const byLogin = new Map(odooUsers.map((u) => [String(u.login).toLowerCase(), u]));
console.log(`Odoo 活跃用户 ${odooUsers.length} 个；引擎连上 ${DB} uid=${uid}\n`);

await initDatabase();
const db = getDb();
db.exec(`
  CREATE TABLE IF NOT EXISTS crm_user_map (
    hc_user_id TEXT PRIMARY KEY,
    odoo_uid   INTEGER NOT NULL UNIQUE,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

const hcUsers = db.prepare('SELECT id, username FROM users WHERE status = ? ORDER BY username').all('active');

let mapped = 0;
let skipped = 0;
for (const u of hcUsers) {
  const login = String(u.username || '').toLowerCase();
  const target = byLogin.get(login);
  if (!target) {
    skipped++;
    continue;
  }
  db.prepare(`
    INSERT INTO crm_user_map (hc_user_id, odoo_uid, updated_at)
    VALUES (?, ?, datetime('now'))
    ON CONFLICT(hc_user_id) DO UPDATE SET odoo_uid = excluded.odoo_uid, updated_at = datetime('now')
  `).run(u.id, target.id);
  console.log(`  ✔ ${u.username.padEnd(16)} → odoo uid ${target.id} (${target.name})`);
  mapped++;
}

console.log(`\n映射完成：${mapped} 条，跳过 ${skipped} 个（Odoo 无同名账号）`);
const total = db.prepare('SELECT COUNT(*) AS n FROM crm_user_map').get();
console.log(`crm_user_map 总条数：${total.n}`);
process.exit(0);
