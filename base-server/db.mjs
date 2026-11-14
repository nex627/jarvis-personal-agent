/**
 * 本地 DEV 底座 · 数据层
 *
 * 红线（INSTANCE.md / 强制规范总纲 N1 例外二）：
 *   - 只允许读 config/instance.dev.json 里登记的本地 mock 库
 *   - 生产连接串为 null 才允许启动；本地库绝不回灌服务器
 *   - ledger 只追加，靠 sql/m0-migration.sql 的 TRIGGER 硬拦，不在代码里update/delete
 *
 * 所有业务表查询都带 org_id（总纲 D3）。org_id = tenants.name。
 */
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cfg = JSON.parse(fs.readFileSync(path.join(root, 'config', 'instance.dev.json'), 'utf8'));

if (cfg.instance !== 'DEV' || cfg.mode !== 'local') {
  throw new Error('拒绝启动：只允许本地 DEV 实例');
}
if (cfg.db?.production_path || cfg.odoo?.base_url || cfg.safety?.allow_production_db) {
  throw new Error('拒绝启动：配置里出现生产连接信息（N1 红线）');
}

const dbPath = path.join(root, cfg.db.path);
if (!fs.existsSync(dbPath)) {
  throw new Error('缺少本地 mock 库。先跑：node scripts/verify-mock.mjs --fresh && node scripts/seed-dev.mjs');
}

export const db = new DatabaseSync(dbPath);
db.exec('PRAGMA foreign_keys = ON');

export const now = () => new Date().toISOString();
export const uid = (prefix) => `${prefix}_${randomUUID().slice(0, 8)}`;
export const one = (sql, ...args) => db.prepare(sql).get(...args);
export const all = (sql, ...args) => db.prepare(sql).all(...args);
export const run = (sql, ...args) => db.prepare(sql).run(...args);

export function parseJson(text, fallback) {
  if (!text) return fallback;
  try { return JSON.parse(text); } catch { return fallback; }
}

/** 余额 = 流水求和。永远不改历史记录，退款是负数流水。 */
export function balanceOf(orgId, userId) {
  const row = one(
    'SELECT COALESCE(SUM(amount), 0) AS b FROM ledger WHERE org_id = ? AND charged_to = ?',
    orgId, userId
  );
  return Number(row?.b ?? 0);
}

/** 四档可见性：private / shared / team / org。只有这一套值（总纲 P1）。 */
export function visible(resource, user) {
  if (user.role === 'admin') return true;
  if (resource.visibility === 'org') return true;
  if (resource.visibility === 'private') return resource.owner_id === user.user_id;
  const shared = parseJson(resource.shared_with, { users: [], teams: [] });
  const inUsers = Array.isArray(shared.users) && shared.users.includes(user.user_id);
  const inTeams = !!user.team_id && Array.isArray(shared.teams) && shared.teams.includes(user.team_id);
  if (resource.visibility === 'shared') return inUsers || inTeams;
  if (resource.visibility === 'team') return inTeams || resource.owner_id === user.user_id;
  return false;
}

/** 权限判定后的资源读取：org 边界在 SQL 层先卡住，再判可见性。 */
export function readableResource(orgId, resourceId, types, user) {
  const placeholders = types.map(() => '?').join(',');
  const row = one(
    `SELECT id, org_id, type, product_id, owner_id, name, summary, endpoint,
            visibility, shared_with, price, origin, status, created_at
       FROM resources
      WHERE org_id = ? AND id = ? AND type IN (${placeholders}) AND status = 'active'`,
    orgId, resourceId, ...types
  );
  if (!row) return null;
  return visible(row, user) ? row : null;
}
