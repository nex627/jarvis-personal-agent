/**
 * 221 S1：平台是工具清单的唯一来源。
 *
 * apps 表登记「有哪些应用」，app_tools 登记「每个应用有哪些工具」。
 * 应用只实现工具，不自行发现 / 上报清单（docs/221 D1）。
 *
 * 核心 server.mjs 只挂 2 行：建表 + 路由。
 */
import { db, run, all, one, now } from './db.mjs';

const TABLE = 'app_tools';

/** 幂等建表。启动调用一次，不重跑迁移。 */
export function ensureAppToolsTable() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS app_tools (
      app_id        TEXT NOT NULL,
      name          TEXT NOT NULL,
      description   TEXT NOT NULL,
      input_schema  TEXT NOT NULL,
      timeout_ms    INTEGER NOT NULL DEFAULT 30000,
      status        TEXT NOT NULL DEFAULT 'active',
      created_at    TEXT NOT NULL,
      updated_at    TEXT NOT NULL,
      PRIMARY KEY (app_id, name)
    );
    CREATE INDEX IF NOT EXISTS idx_app_tools_app ON app_tools(app_id, status);
  `);
}

const NAME_RE = /^[a-z][a-z0-9_]{1,63}$/;

/** 登记或更新一个工具。返回 { ok, error? }。 */
export function registerAppTool(slug, { name, description, inputSchema, timeoutMs = 30000, status = 'active' }) {
  if (!NAME_RE.test(String(name || ''))) return { ok: false, error: 'invalid_name' };
  if (!description || typeof description !== 'string') return { ok: false, error: 'invalid_description' };
  let schema;
  try { schema = typeof inputSchema === 'string' ? JSON.parse(inputSchema) : inputSchema; }
  catch { return { ok: false, error: 'invalid_schema' }; }
  if (!schema || schema.type !== 'object' || !schema.properties) return { ok: false, error: 'invalid_schema' };

  const app = one('SELECT id FROM apps WHERE slug = ?', slug);
  if (!app) return { ok: false, error: 'app_not_found' };

  const t = now();
  run(`INSERT INTO app_tools (app_id, name, description, input_schema, timeout_ms, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(app_id, name) DO UPDATE SET
         description = excluded.description,
         input_schema = excluded.input_schema,
         timeout_ms = excluded.timeout_ms,
         status = excluded.status,
         updated_at = excluded.updated_at`,
    app.id, name, description, JSON.stringify(schema), timeoutMs, status, t, t);
  return { ok: true };
}

/** 平台登记的工具清单；对外返回统一的 camelCase 结构。 */
export function listAppTools(slug) {
  const rows = all(
    `SELECT t.name, t.description, t.input_schema, t.timeout_ms, t.status
       FROM app_tools t JOIN apps a ON a.id = t.app_id
      WHERE a.slug = ? AND t.status = 'active'
      ORDER BY t.name`, slug);
  return rows.map((r) => ({
    name: r.name,
    description: r.description,
    inputSchema: JSON.parse(r.input_schema),
    timeoutMs: r.timeout_ms,
    status: r.status,
  }));
}

/** 下发前的一致性比对：平台登记 vs 应用 tools/list 返回。 */
export function manifestDiff(slug, actualTools) {
  const expected = listAppTools(slug);
  const byName = new Map((actualTools || []).map((t) => [t.name, t]));
  const missing = expected.filter((t) => !byName.has(t.name)).map((t) => t.name);
  const extra = (actualTools || []).filter((t) => !expected.some((e) => e.name === t.name)).map((t) => t.name);
  const mismatched = expected.filter((t) => {
    const a = byName.get(t.name);
    if (!a) return false;
    return a.description !== t.description ||
      JSON.stringify(a.inputSchema) !== JSON.stringify(t.inputSchema);
  }).map((t) => t.name);
  return { ok: !missing.length && !extra.length && !mismatched.length, missing, extra, mismatched };
}
