/**
 * 贾维斯 · 应用自有数据层（docs/242 §3）
 *
 * 零依赖：只用 Node 内置 node:sqlite / node:crypto / node:fs。
 * 不 import 底座源码、不写平台库、不写引擎库。
 * 隔离键固定为 (org_id, user_id) —— CR-021 §S3 + docs/236。
 */
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(HERE, 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });

/** @type {DatabaseSync} */
export const db = new DatabaseSync(path.join(DATA_DIR, 'jarvis.db'));
db.exec('PRAGMA journal_mode = WAL');
db.exec('PRAGMA foreign_keys = ON');

db.exec(`
  CREATE TABLE IF NOT EXISTS records (
    id          TEXT PRIMARY KEY,
    org_id      TEXT NOT NULL,
    user_id     TEXT NOT NULL,
    domain      TEXT NOT NULL DEFAULT 'wealth',
    kind        TEXT,
    content     TEXT NOT NULL,
    amount      REAL,
    tags        TEXT,
    created_at  INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_records_owner
    ON records (org_id, user_id, created_at DESC);

  CREATE TABLE IF NOT EXISTS goals (
    id           TEXT PRIMARY KEY,
    org_id       TEXT NOT NULL,
    user_id      TEXT NOT NULL,
    domain       TEXT NOT NULL DEFAULT 'wealth',
    title        TEXT NOT NULL,
    description  TEXT,
    status       TEXT NOT NULL DEFAULT 'active',
    target_date  TEXT,
    created_at   INTEGER NOT NULL,
    updated_at   INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_goals_owner
    ON goals (org_id, user_id, status, created_at DESC);

  CREATE TABLE IF NOT EXISTS tasks (
    id          TEXT PRIMARY KEY,
    org_id      TEXT NOT NULL,
    user_id     TEXT NOT NULL,
    domain      TEXT NOT NULL DEFAULT 'assistant',
    title       TEXT NOT NULL,
    status      TEXT NOT NULL DEFAULT 'pending',
    due_at      TEXT,
    created_at  INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_tasks_owner
    ON tasks (org_id, user_id, status, created_at DESC);
`);

/** 表配置：白名单列 / 必填 / 默认值 / 可过滤列。 */
export const TABLES = {
  records: {
    cols: ['domain', 'kind', 'content', 'amount', 'tags'],
    required: ['content'],
    defaults: { domain: 'wealth', kind: null, amount: null, tags: null },
    filters: ['domain'],
  },
  goals: {
    cols: ['domain', 'title', 'description', 'status', 'target_date'],
    required: ['title'],
    defaults: { domain: 'wealth', description: null, status: 'active', target_date: null },
    filters: ['domain', 'status'],
  },
  tasks: {
    cols: ['domain', 'title', 'status', 'due_at'],
    required: ['title'],
    defaults: { domain: 'assistant', status: 'pending', due_at: null },
    filters: ['domain', 'status'],
  },
};

export const nowMs = () => Date.now();
export const newId = () => randomUUID();

function assertTable(table) {
  if (!Object.hasOwn(TABLES, table)) throw new Error(`未知数据表: ${table}`);
}

/**
 * 插入一行。payload 只取白名单列，tags 数组自动 JSON 序列化。
 */
export function insertRow(table, orgId, userId, payload = {}) {
  assertTable(table);
  const cfg = TABLES[table];
  for (const key of cfg.required) {
    if (!String(payload[key] ?? '').trim()) throw new Error(`缺少必填字段: ${key}`);
  }
  const values = { ...cfg.defaults };
  for (const key of cfg.cols) {
    if (payload[key] !== undefined) values[key] = payload[key];
  }
  if (table === 'records' && Array.isArray(values.tags)) values.tags = JSON.stringify(values.tags);
  if (values.amount !== null && values.amount !== undefined) {
    const n = Number(values.amount);
    if (!Number.isFinite(n)) throw new Error('amount 必须是数字');
    values.amount = n;
  }

  const id = newId();
  const ts = nowMs();
  const cols = ['id', 'org_id', 'user_id', ...cfg.cols, 'created_at', 'updated_at'];
  const vals = [id, String(orgId ?? ''), String(userId ?? ''), ...cfg.cols.map((k) => values[k]), ts, ts];
  const sql = `INSERT INTO ${table} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`;
  db.prepare(sql).run(...vals);
  return getRow(table, orgId, userId, id);
}

/** 取单条（带归属过滤）。 */
export function getRow(table, orgId, userId, id) {
  assertTable(table);
  return db.prepare(`SELECT * FROM ${table} WHERE org_id=? AND user_id=? AND id=?`)
    .get(String(orgId ?? ''), String(userId ?? ''), String(id ?? '')) || null;
}

/**
 * 列表查询（强制归属过滤）。filters 只允许配置过的列，避免 SQL 注入。
 */
export function listRows(table, orgId, userId, opts = {}) {
  assertTable(table);
  const cfg = TABLES[table];
  const where = ['org_id=?', 'user_id=?'];
  const args = [String(orgId ?? ''), String(userId ?? '')];
  for (const key of cfg.filters) {
    const val = opts[key];
    if (val !== undefined && val !== null && String(val).trim()) {
      where.push(`${key}=?`);
      args.push(String(val).trim());
    }
  }
  const limit = Math.min(Math.max(Number(opts.limit) || 100, 1), 500);
  return db.prepare(`SELECT * FROM ${table} WHERE ${where.join(' AND ')} ORDER BY created_at DESC LIMIT ?`)
    .all(...args, limit);
}

/** 取该用户全部记录（MCP query 用，仍强制归属过滤）。 */
export function allRows(table, orgId, userId) {
  assertTable(table);
  return db.prepare(`SELECT * FROM ${table} WHERE org_id=? AND user_id=? ORDER BY created_at DESC`)
    .all(String(orgId ?? ''), String(userId ?? ''));
}

/** 关闭库（验收脚本重启模拟用）。 */
export function closeDb() {
  try { db.close(); } catch { /* 已关 */ }
}
