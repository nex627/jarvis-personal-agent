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

/**
 * 表存在与否（带缓存）。
 * 用途：embed.mjs 会在启动时补建 org_app_enables，而 db.mjs 的判定函数可能
 * 在首次请求前就被调用。缺表时应当"判为不可用"而不是抛异常把整个请求打挂。
 */
const _tableCache = new Map();
export function tableExists(name) {
  if (_tableCache.has(name)) return _tableCache.get(name);
  const hit = !!one("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", name);
  _tableCache.set(name, hit);
  return hit;
}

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
      WHERE id = ? AND type IN (${placeholders}) AND status = 'active'`,
    resourceId, ...types
  );
  if (!row) return null;
  // 本组织自有：老规则不变（docs/214 §2）。
  if (row.org_id === orgId) return visible(row, user) ? row : null;
  // 跨组织的唯一放行口：应用内置智能体 + 本组织已启用该应用（docs/214 §3）。
  // 这里不是"放宽 org 边界"——org 边界仍是默认值，只有这一条显式例外。
  return appAgentUsable(orgId, row) ? row : null;
}

// ---------------------------------------------------------------- 应用内置智能体
/**
 * 这行是不是"应用内置智能体"（docs/214 §2）。
 * 判据只有一条：它的 product_id 上有 app 行。没有 app 的产品资源一律不算，
 * 于是存量 16 条组织智能体的行为一字不变。
 */
export function appOfAgent(row) {
  if (!row || row.type !== 'agent' || !row.product_id) return null;
  if (!tableExists('apps')) return null;
  return one('SELECT id, slug, name, status FROM apps WHERE product_id = ?', row.product_id) || null;
}

/**
 * 「本组织能不能用这个应用内置智能体」——全项目唯一的判定口（docs/214 §3）。
 * 刻意不落状态、不读 agent_bindings：唯一真相是 org_app_enables，
 * 于是"关掉应用"立刻生效，不存在第二次写入漏掉导致的残留权限。
 */
export function appAgentUsable(orgId, row) {
  const app = appOfAgent(row);
  if (!app || app.status !== 'active') return false;
  if (!tableExists('org_app_enables')) return false;
  return !!one(
    "SELECT 1 FROM org_app_enables WHERE org_id = ? AND app_id = ? AND status = 'active'",
    orgId, app.id,
  );
}

/** 本组织可用的应用内置智能体 id 集合，供列表 SQL / 批量过滤共用。 */
export function appAgentIdsForOrg(orgId) {
  if (!tableExists('apps') || !tableExists('org_app_enables')) return new Set();
  const rows = all(
    `SELECT r.id
       FROM resources r
       JOIN apps a ON a.product_id = r.product_id AND a.status = 'active'
       JOIN org_app_enables e ON e.app_id = a.id AND e.org_id = ? AND e.status = 'active'
      WHERE r.type = 'agent' AND r.status = 'active'`,
    orgId,
  );
  return new Set(rows.map((r) => r.id));
}

