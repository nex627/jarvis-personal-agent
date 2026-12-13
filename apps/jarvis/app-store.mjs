/**
 * 贾维斯 · AnyApp 数据层（docs/265）
 *
 * 方案：每个实体一张物理表（app_<key>_<entity>），字段是真实列；
 * 定义存 apps 表，装置关系存 app_installs 表。Odoo 范式。
 *
 * 零依赖：只用 node:sqlite / node:crypto。
 * 安全：表名与列名全部来自 schema 里校验过的 slug，永不用外部字符串拼 SQL。
 * 隔离：所有数据查询强制 (org_id, user_id)。
 */
import { db, nowMs, newId } from './data-store.mjs';

/** 一期字段类型白名单（docs/265 §3）。不在表里 → FIELD_TYPE_UNKNOWN。 */
export const FIELD_TYPES = {
  text: { label: '文本', sql: 'TEXT' },
  number: { label: '数字', sql: 'REAL' },
  money: { label: '金额', sql: 'REAL' },
  date: { label: '日期', sql: 'TEXT' },
  datetime: { label: '日期时间', sql: 'TEXT' },
  bool: { label: '是/否', sql: 'INTEGER' },
  select: { label: '单选', sql: 'TEXT' },
  ref: { label: '关联', sql: 'TEXT' },
  tags: { label: '标签', sql: 'TEXT' },
};

const SLUG_RE = /^[a-z][a-z0-9_]{1,31}$/;
// 视图 key 比实体名多一层后缀（`<entity>_detail`），放宽到 40 位。
const VIEW_KEY_RE = /^[a-z][a-z0-9_]{1,39}$/;

/**
 * docs/266 §4.3：views 缺失时的默认视图。
 * 每实体一个 list（前 4 个非 ref 字段，primary 在前）+ 一个 detail（全字段 + 反查 related）。
 */
function defaultViews(ents) {
  const views = [];
  let home = null;
  for (const [ek, ent] of Object.entries(ents)) {
    const fields = ent.fields;
    const prim = fields.find((f) => f.primary === true);
    const listFields = [];
    if (prim) listFields.push(prim.key);
    for (const f of fields) {
      if (listFields.length >= 4) break;
      if (f.type === 'ref' || f.key === prim?.key) continue;
      listFields.push(f.key);
    }
    const lk = `${ek}_list`;
    views.push({ key: lk, label: ent.label || ek, type: 'list', entity: ek, fields: listFields });

    const related = [];
    for (const [srcKey, src] of Object.entries(ents)) {
      for (const f of src.fields) {
        if (f.type === 'ref' && f.target === ek) {
          related.push({ entity: srcKey, foreignKey: f.key, label: src.label || srcKey });
        }
      }
    }
    views.push({
      key: `${ek}_detail`, label: ent.label || ek, type: 'detail', entity: ek,
      fields: fields.map((f) => f.key),
      ...(related.length ? { related } : {}),
    });
    if (!home) home = lk;
  }
  return views;
}

db.exec(`
  CREATE TABLE IF NOT EXISTS apps (
    id          TEXT PRIMARY KEY,
    title       TEXT NOT NULL,
    icon        TEXT,
    schema_json TEXT NOT NULL,
    status      TEXT NOT NULL DEFAULT 'active',
    owner_org   TEXT,
    owner_user  TEXT,
    created_at  INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS app_installs (
    org_id       TEXT NOT NULL,
    user_id      TEXT NOT NULL,
    app_key      TEXT NOT NULL,
    installed_at INTEGER NOT NULL,
    PRIMARY KEY (org_id, user_id, app_key)
  );
`);

/* docs/266 §5：老库补归属列。owner 为 NULL = 内置应用（seed 的 4 个），所有人可见。 */
{
  const cols = db.prepare('PRAGMA table_info(apps)').all().map((c) => c.name);
  if (!cols.includes('owner_org')) db.exec('ALTER TABLE apps ADD COLUMN owner_org TEXT');
  if (!cols.includes('owner_user')) db.exec('ALTER TABLE apps ADD COLUMN owner_user TEXT');
}

const err = (code, reason) => Object.assign(new Error(reason), { code });

const tableName = (appKey, entityKey) => `app_${appKey}_${entityKey}`;
const q = (ident) => `"${ident}"`; // 仅用于已校验过的 slug

/**
 * docs/267 §5：SQLite 原生错误 → 中文业务码。
 * 定义与物理表不一致时（SELECT 的列 / 表不存在），用户不该看到
 * `no such column: "note" - should this be a string literal...` 这种英文。
 */
const DRIFT_REASON = '应用定义与数据表不一致，请重建应用或联系管理员';
function guard(fn) {
  try {
    return fn();
  } catch (e) {
    // node:sqlite 的原生错误也带 code（ERR_SQLITE_ERROR），所以先看文案再看 code。
    if (/no such (column|table)/i.test(String(e?.message || e))) {
      throw err('SCHEMA_DRIFT', DRIFT_REASON);
    }
    throw e; // 业务错误原样上抛，其余不吞
  }
}

/* ───────────────────────── 定义校验 ───────────────────────── */

export function validateSchema(input) {
  const s = input && typeof input === 'object' ? input : null;
  if (!s) throw err('SCHEMA_INVALID', 'schema 必须是对象');

  const id = String(s.id || '');
  if (!SLUG_RE.test(id)) throw err('SCHEMA_INVALID', 'id 必须是 2–32 位小写字母/数字/下划线，且以字母开头');
  if (!String(s.title || '').trim()) throw err('SCHEMA_INVALID', 'title 必填');

  const ents = s.entities && typeof s.entities === 'object' ? s.entities : null;
  if (!ents || !Object.keys(ents).length) throw err('SCHEMA_INVALID', 'entities 至少声明一个实体');

  for (const [entKey, ent] of Object.entries(ents)) {
    if (!SLUG_RE.test(entKey)) throw err('SCHEMA_INVALID', `实体名不合法: ${entKey}`);
    const fields = Array.isArray(ent?.fields) ? ent.fields : null;
    if (!fields || !fields.length) throw err('SCHEMA_INVALID', `实体 ${entKey} 没有字段`);

    const seen = new Set();
    let primaries = 0;
    for (const f of fields) {
      const key = String(f?.key || '');
      if (!SLUG_RE.test(key)) throw err('SCHEMA_INVALID', `字段名不合法: ${entKey}.${key || '(空)'}`);
      if (seen.has(key)) throw err('SCHEMA_INVALID', `字段重复: ${entKey}.${key}`);
      seen.add(key);

      const type = String(f?.type || '');
      if (!Object.hasOwn(FIELD_TYPES, type)) throw err('FIELD_TYPE_UNKNOWN', `未知字段类型: ${type}`);
      if (!String(f?.label || '').trim()) throw err('SCHEMA_INVALID', `字段缺 label: ${entKey}.${key}`);

      if (type === 'select' && (!Array.isArray(f.options) || !f.options.length)) {
        throw err('SCHEMA_INVALID', `select 字段必须有 options: ${entKey}.${key}`);
      }
      if (type === 'ref') {
        const target = String(f?.target || '');
        if (!target || !Object.hasOwn(ents, target)) {
          throw err('SCHEMA_INVALID', `ref 目标实体不存在: ${entKey}.${key} → ${target || '(空)'}`);
        }
      }
      if (f.primary === true) primaries += 1;
    }
    if (primaries !== 1) {
      throw err('SCHEMA_INVALID', `实体 ${entKey} 必须恰好有一个 primary 字段（当前 ${primaries} 个）`);
    }
  }

  // docs/266 §4.3：views 可省，按实体自动生成（list + detail，ref 自动补 related）。
  const given = Array.isArray(s.views) ? s.views.filter((v) => v && typeof v === 'object') : [];
  const views = given.length ? given : defaultViews(ents);

  const viewKeys = new Set();
  for (const v of views) {
    const vk = String(v?.key || '');
    if (!VIEW_KEY_RE.test(vk)) throw err('SCHEMA_INVALID', `视图名不合法: ${vk || '(空)'}`);
    if (viewKeys.has(vk)) throw err('SCHEMA_INVALID', `视图重复: ${vk}`);
    viewKeys.add(vk);

    if (v.type !== 'list' && v.type !== 'detail') {
      throw err('SCHEMA_INVALID', `一期只支持 list / detail 视图，收到: ${v.type}`);
    }
    const ent = ents[v?.entity];
    if (!ent) throw err('SCHEMA_INVALID', `视图 ${vk} 引用了不存在的实体: ${v.entity || '(空)'}`);

    const declared = new Set(ent.fields.map((f) => f.key));
    for (const fk of Array.isArray(v.fields) ? v.fields : []) {
      if (!declared.has(fk)) throw err('SCHEMA_INVALID', `视图 ${vk} 引用了未声明字段: ${v.entity}.${fk}`);
    }

    for (const rel of Array.isArray(v.related) ? v.related : []) {
      const target = ents[rel?.entity];
      if (!target) throw err('SCHEMA_INVALID', `视图 ${vk} 的 related 引用了不存在的实体: ${rel?.entity}`);
      const fkField = target.fields.find((f) => f.key === rel?.foreignKey);
      if (!fkField) throw err('SCHEMA_INVALID', `related.foreignKey 未声明: ${rel?.entity}.${rel?.foreignKey}`);
      if (fkField.type !== 'ref' || fkField.target !== v.entity) {
        throw err('SCHEMA_INVALID', `related.foreignKey 必须是指向 ${v.entity} 的 ref`);
      }
    }
  }

  if (s.home && !viewKeys.has(String(s.home))) {
    throw err('SCHEMA_INVALID', `home 指向不存在的视图: ${s.home}`);
  }

  return {
    id,
    title: String(s.title).trim(),
    icon: s.icon ? String(s.icon).slice(0, 16) : null,
    entities: ents,
    views,
    home: s.home ? String(s.home) : views[0].key,
  };
}

/** 结构指纹：判断同 key 的 app 是否同构（不含文案，只看字段形状）。 */
function shapeOf(schema) {
  const out = {};
  for (const [ek, ent] of Object.entries(schema.entities)) {
    out[ek] = ent.fields.map((f) => `${f.key}:${f.type}`).sort().join('|');
  }
  return JSON.stringify(out);
}

/* ───────────────────────── 建表 ───────────────────────── */

function ensureTables(schema) {
  for (const [entKey, ent] of Object.entries(schema.entities)) {
    const t = tableName(schema.id, entKey);
    const cols = ent.fields.map((f) => `${q(f.key)} ${FIELD_TYPES[f.type].sql}`).join(',\n    ');
    db.exec(`
      CREATE TABLE IF NOT EXISTS ${q(t)} (
        id         TEXT PRIMARY KEY,
        org_id     TEXT NOT NULL,
        user_id    TEXT NOT NULL,
        ${cols},
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS ${q('idx_' + t + '_owner')}
        ON ${q(t)} (org_id, user_id, created_at DESC);
    `);
  }
}

/* ───────────────────────── 定义 CRUD ───────────────────────── */

export function createApp(orgId, userId, input) {
  const schema = validateSchema(input);
  const existing = db.prepare('SELECT schema_json, owner_org, owner_user FROM apps WHERE id=?').get(schema.id);

  if (existing) {
    // docs/266 §5：id 全局唯一。内置（owner 为 NULL）或别人的 id 不能被覆盖/复用。
    let cur = null;
    try { cur = JSON.parse(existing.schema_json); } catch { /* 坏定义 */ }
    const mine = existing.owner_user !== null && String(existing.owner_user) === String(userId)
      && String(existing.owner_org) === String(orgId);
    const where = existing.owner_user === null ? '是内置应用' : (mine ? '已存在' : '已被占用');
    if (!cur || !mine || shapeOf(cur) !== shapeOf(schema)) {
      throw err('APP_SCHEMA_CONFLICT', `app_key「${schema.id}」${where}，请换个 id`);
    }
  } else {
    const ts = nowMs();
    db.prepare(`INSERT INTO apps (id, title, icon, schema_json, status, owner_org, owner_user, created_at, updated_at)
                VALUES (?,?,?,?, 'active', ?, ?, ?, ?)`)
      .run(schema.id, schema.title, schema.icon, JSON.stringify(schema),
           String(orgId), String(userId), ts, ts);
    ensureTables(schema);
  }

  db.prepare('INSERT OR IGNORE INTO app_installs (org_id, user_id, app_key, installed_at) VALUES (?,?,?,?)')
    .run(String(orgId), String(userId), schema.id, nowMs());
  return schema;
}

/** 归属可见性：自己的 或 内置（owner 为 NULL）。 */
const VISIBLE = '(a.owner_user IS NULL OR (a.owner_org=? AND a.owner_user=?))';
/** 可见条件：装过的 或 内置（内置应用无需安装即可见，否则新用户列表全空）。 */
const ACCESS = '(i.installed_at IS NOT NULL OR a.owner_user IS NULL)';

export function listApps(orgId, userId) {
  const rows = db.prepare(`SELECT a.id, a.title, a.icon, a.schema_json,
                                  COALESCE(i.installed_at, a.created_at) AS installed_at
                           FROM apps a
                           LEFT JOIN app_installs i
                             ON i.app_key = a.id AND i.org_id=? AND i.user_id=?
                           WHERE a.status='active' AND ${ACCESS} AND ${VISIBLE}
                           ORDER BY installed_at DESC`)
    .all(String(orgId), String(userId), String(orgId), String(userId));
  return rows.map((r) => {
    let s = {};
    try { s = JSON.parse(r.schema_json); } catch { /* 坏定义按空 */ }
    const entities = Object.entries(s.entities || {}).map(([k, v]) => ({ key: k, label: v.label || k }));
    return { id: r.id, title: r.title, icon: r.icon, home: s.home || null, entities, installed_at: r.installed_at };
  });
}

export function getApp(orgId, userId, key) {
  const r = db.prepare(`SELECT a.schema_json FROM apps a
                        LEFT JOIN app_installs i
                          ON i.app_key = a.id AND i.org_id=? AND i.user_id=?
                        WHERE a.id=? AND a.status='active' AND ${ACCESS} AND ${VISIBLE}`)
    .get(String(orgId), String(userId), String(key), String(orgId), String(userId));
  if (!r) throw err('APP_NOT_FOUND', '应用不存在');
  try { return JSON.parse(r.schema_json); } catch { throw err('SCHEMA_INVALID', '应用定义损坏'); }
}

/* ───────────────────────── 值转换 ───────────────────────── */

function coerceField(field, raw) {
  const empty = raw === undefined || raw === null || raw === '';
  if (empty) {
    if (field.required) throw err('FIELD_REQUIRED', `${field.label} 必填`);
    return null;
  }
  switch (field.type) {
    case 'text':
    case 'ref':
      return String(raw);
    case 'number':
    case 'money': {
      const n = Number(raw);
      if (!Number.isFinite(n)) throw err('SCHEMA_INVALID', `${field.label} 必须是数字`);
      return n;
    }
    case 'bool':
      return raw === true || raw === 1 || raw === '1' || raw === 'true' ? 1 : 0;
    case 'date':
    case 'datetime': {
      const s = String(raw);
      if (!/^\d{4}-\d{2}-\d{2}([ T]\d{2}:\d{2}(:\d{2})?)?$/.test(s)) {
        throw err('SCHEMA_INVALID', `${field.label} 日期格式应为 YYYY-MM-DD[ HH:mm]`);
      }
      return s;
    }
    case 'select':
      if (!field.options.includes(String(raw))) {
        throw err('FIELD_OPTION_INVALID', `${field.label} 只能是：${field.options.join(' / ')}`);
      }
      return String(raw);
    case 'tags': {
      const arr = Array.isArray(raw) ? raw : String(raw).split(/[,，\s]+/).filter(Boolean);
      return arr.map(String).slice(0, 20);
    }
    default:
      throw err('FIELD_TYPE_UNKNOWN', `未知字段类型: ${field.type}`);
  }
}

/** 逻辑值 → 入库值（tags 存 JSON 串，bool 存 0/1）。 */
function toSql(field, v) {
  if (v === null || v === undefined) return null;
  if (field.type === 'tags') return JSON.stringify(v);
  return v;
}

/** 物理行 → 前端统一结构 { id, created_at, updated_at, data }。 */
function rowToData(ent, row) {
  const data = {};
  for (const f of ent.fields) {
    let v = row[f.key];
    if (f.type === 'tags') {
      try { v = v ? JSON.parse(v) : []; } catch { v = []; }
    } else if (f.type === 'bool') {
      v = v ? 1 : 0;
    }
    data[f.key] = v === undefined ? null : v;
  }
  return { id: row.id, created_at: row.created_at, updated_at: row.updated_at, data };
}

function assertRefsExist(orgId, userId, schema, ent, data) {
  for (const f of ent.fields) {
    if (f.type !== 'ref') continue;
    const v = data[f.key];
    if (v === null || v === undefined) continue;
    const t = tableName(schema.id, f.target);
    const hit = guard(() => db.prepare(`SELECT id FROM ${q(t)} WHERE org_id=? AND user_id=? AND id=?`)
      .get(String(orgId), String(userId), String(v)));
    if (!hit) throw err('REF_NOT_FOUND', `${f.label} 指向的记录不存在`);
  }
}

/* ───────────────────────── 行 CRUD（动态表） ───────────────────────── */

export function listAppRows(orgId, userId, key, opts = {}) {
  const schema = getApp(orgId, userId, key);
  const entKey = String(opts.entity || '');
  const ent = schema.entities[entKey];
  if (!ent) throw err('SCHEMA_INVALID', `实体不存在: ${entKey || '(空)'}`);

  const t = tableName(schema.id, entKey);
  const cols = ent.fields.map((f) => q(f.key)).join(', ');
  const limit = Math.min(Math.max(Number(opts.limit) || 50, 1), 200);
  const order = opts.order === 'asc' ? 'ASC' : 'DESC';

  const rows = guard(() => db.prepare(`SELECT id, ${cols}, created_at, updated_at FROM ${q(t)}
                           WHERE org_id=? AND user_id=?
                           ORDER BY created_at ${order} LIMIT ?`)
    .all(String(orgId), String(userId), limit));
  return rows.map((r) => rowToData(ent, r));
}

export function getAppRow(orgId, userId, key, entityKey, rowId) {
  const schema = getApp(orgId, userId, key);
  const ent = schema.entities[String(entityKey)];
  if (!ent) throw err('SCHEMA_INVALID', `实体不存在: ${entityKey}`);
  const t = tableName(schema.id, String(entityKey));
  const cols = ent.fields.map((f) => q(f.key)).join(', ');
  const row = guard(() => db.prepare(`SELECT id, ${cols}, created_at, updated_at FROM ${q(t)}
                          WHERE org_id=? AND user_id=? AND id=?`)
    .get(String(orgId), String(userId), String(rowId)));
  if (!row) throw err('ROW_NOT_FOUND', '记录不存在');
  return rowToData(ent, row);
}

export function insertAppRow(orgId, userId, key, payload) {
  const schema = getApp(orgId, userId, key);
  const entKey = String(payload?.entity || '');
  const ent = schema.entities[entKey];
  if (!ent) throw err('SCHEMA_INVALID', `实体不存在: ${entKey || '(空)'}`);

  const src = payload?.data && typeof payload.data === 'object' ? payload.data : {};
  const data = {};
  for (const f of ent.fields) data[f.key] = coerceField(f, src[f.key]);
  assertRefsExist(orgId, userId, schema, ent, data);

  const id = newId();
  const ts = nowMs();
  const t = tableName(schema.id, entKey);
  const cols = ['id', 'org_id', 'user_id', ...ent.fields.map((f) => f.key), 'created_at', 'updated_at'];
  const vals = [id, String(orgId), String(userId), ...ent.fields.map((f) => toSql(f, data[f.key])), ts, ts];
  guard(() => db.prepare(`INSERT INTO ${q(t)} (${cols.map(q).join(',')}) VALUES (${cols.map(() => '?').join(',')})`)
    .run(...vals));

  return { id, created_at: ts, updated_at: ts, data };
}

export function updateAppRow(orgId, userId, key, entityKey, rowId, patch) {
  const schema = getApp(orgId, userId, key);
  const ent = schema.entities[String(entityKey)];
  if (!ent) throw err('SCHEMA_INVALID', `实体不存在: ${entityKey}`);
  const t = tableName(schema.id, String(entityKey));

  const cols = ent.fields.map((f) => q(f.key)).join(', ');
  const cur = guard(() => db.prepare(`SELECT id, ${cols} FROM ${q(t)} WHERE org_id=? AND user_id=? AND id=?`)
    .get(String(orgId), String(userId), String(rowId)));
  if (!cur) throw err('ROW_NOT_FOUND', '记录不存在');

  const src = patch && typeof patch === 'object' ? patch : {};
  const data = {};
  for (const f of ent.fields) {
    // 未声明的 key 天然被忽略（只遍历 schema 声明字段）
    data[f.key] = coerceField(f, Object.hasOwn(src, f.key) ? src[f.key] : cur[f.key]);
  }
  assertRefsExist(orgId, userId, schema, ent, data);

  const ts = nowMs();
  const sets = ent.fields.map((f) => `${q(f.key)}=?`).join(',');
  const vals = [...ent.fields.map((f) => toSql(f, data[f.key])), ts, String(orgId), String(userId), String(rowId)];
  guard(() => db.prepare(`UPDATE ${q(t)} SET ${sets}, updated_at=? WHERE org_id=? AND user_id=? AND id=?`).run(...vals));

  return { id: String(rowId), updated_at: ts, data };
}

export function deleteAppRow(orgId, userId, key, entityKey, rowId) {
  const schema = getApp(orgId, userId, key);
  const ent = schema.entities[String(entityKey)];
  if (!ent) throw err('SCHEMA_INVALID', `实体不存在: ${entityKey}`);
  const t = tableName(schema.id, String(entityKey));
  const r = guard(() => db.prepare(`DELETE FROM ${q(t)} WHERE org_id=? AND user_id=? AND id=?`)
    .run(String(orgId), String(userId), String(rowId)));
  if (!r.changes) throw err('ROW_NOT_FOUND', '记录不存在');
  return { deleted: r.changes };
}

/** 某 app 各实体的行数（技能页「我的应用」卡片用）。 */
export function appCounts(orgId, userId, key) {
  const schema = getApp(orgId, userId, key);
  const out = {};
  for (const entKey of Object.keys(schema.entities)) {
    const t = tableName(schema.id, entKey);
    const r = guard(() => db.prepare(`SELECT count(*) n FROM ${q(t)} WHERE org_id=? AND user_id=?`)
      .get(String(orgId), String(userId)));
    out[entKey] = r?.n || 0;
  }
  return out;
}

/** 物理表清单（验收/运维用）。 */
export function listTables(appKey) {
  return db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE ?")
    .all(`app_${appKey}_%`).map((r) => r.name);
}

/* ───────────────────── 改定义：加字段（docs/267 §5 方案 A） ───────────────────── */

/**
 * 校验一个新字段（复刻 validateSchema 里字段循环的规则，但允许额外约束）。
 * 返回可直接落库的字段对象（只留白名单键，避免把前端塞的垃圾写进定义）。
 */
function normalizeNewField(schema, ent, input) {
  const f = input && typeof input === 'object' ? input : {};
  const key = String(f.key || '');
  if (!SLUG_RE.test(key)) {
    throw err('SCHEMA_INVALID', '字段名必须是 2–32 位小写字母/数字/下划线，且以字母开头');
  }
  if (ent.fields.some((x) => x.key === key)) {
    throw err('FIELD_EXISTS', `字段已存在: ${key}`);
  }

  const type = String(f.type || '');
  if (!Object.hasOwn(FIELD_TYPES, type)) {
    throw err('FIELD_TYPE_UNKNOWN', `未知字段类型: ${type || '(空)'}`);
  }
  const label = String(f.label || '').trim();
  if (!label) throw err('SCHEMA_INVALID', `字段缺 label: ${key}`);

  // 一个实体只能有一个 primary，加字段永远不许抢。
  if (f.primary === true) throw err('SCHEMA_INVALID', '不能新增第二个主字段（primary 只能在建应用时指定）');

  const out = { key, label, type };

  if (type === 'select') {
    const options = Array.isArray(f.options) ? f.options.map((o) => String(o).trim()).filter(Boolean) : [];
    if (!options.length) throw err('SCHEMA_INVALID', `select 字段必须有 options: ${key}`);
    out.options = [...new Set(options)].slice(0, 20);
  }
  if (type === 'ref') {
    const target = String(f.target || '');
    if (!target || !Object.hasOwn(schema.entities, target)) {
      throw err('SCHEMA_INVALID', `ref 目标实体不存在: ${key} → ${target || '(空)'}`);
    }
    out.target = target;
  }

  // SQLite 的 ADD COLUMN 不能加「NOT NULL 且无默认值」——老行只能是 NULL。
  // 所以 required 一律忽略：必填只在表单层生效，不写进 DDL。
  return out;
}

/**
 * 加一个字段：一次同步三处（物理列 / entities.fields / views[].fields）。
 * 前端 0 行改动，列表和详情靠视图快照跟着长。
 *
 * 顺序必须是「先 ALTER 再写定义」：反过来失败态就是 docs/267 阶段 A 的裸 SQL 报错；
 * 先 ALTER 失败最多多一个空列，页面不崩。这里再加一层事务，两边都不留残渣。
 */
export function addField(orgId, userId, appKey, entityKey, input) {
  const key = String(appKey || '');
  if (!SLUG_RE.test(key)) throw err('APP_NOT_FOUND', '应用不存在');

  const row = db.prepare("SELECT schema_json, owner_org, owner_user FROM apps WHERE id=? AND status='active'").get(key);
  if (!row) throw err('APP_NOT_FOUND', '应用不存在');

  // 归属：owner 为 NULL = 内置应用（seed 的 4 个），不允许任何人改。
  if (row.owner_user === null) throw err('APP_READONLY', '内置应用不能改定义');
  if (String(row.owner_user) !== String(userId) || String(row.owner_org) !== String(orgId)) {
    throw err('APP_FORBIDDEN', '只能修改自己创建的应用');
  }

  let schema;
  try { schema = JSON.parse(row.schema_json); } catch { throw err('SCHEMA_INVALID', '应用定义损坏'); }
  const ek = String(entityKey || '');
  const ent = schema.entities?.[ek];
  if (!ent) throw err('SCHEMA_INVALID', `实体不存在: ${ek || '(空)'}`);

  const field = normalizeNewField(schema, ent, input);
  const t = tableName(key, ek);
  const exists = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(t);
  if (!exists) throw err('SCHEMA_DRIFT', DRIFT_REASON);

  // 视图同步：detail 全加；list 仅在未满 4 列时加（满列保护，手机一屏）。
  const views = Array.isArray(schema.views) ? schema.views : [];
  const touched = views.filter((v) => v && v.entity === ek);
  const listFull = touched.some((v) => v.type === 'list' && Array.isArray(v.fields) && v.fields.length >= 4);

  db.exec('BEGIN');
  try {
    db.exec(`ALTER TABLE ${q(t)} ADD COLUMN ${q(field.key)} ${FIELD_TYPES[field.type].sql}`);
    ent.fields.push(field);

    let listAdded = 0;
    let detailCount = 0;
    for (const v of touched) {
      if (!Array.isArray(v.fields)) v.fields = [];
      if (v.type === 'detail') {
        v.fields.push(field.key);
        detailCount += 1;
      } else if (v.type === 'list' && v.fields.length < 4) {
        v.fields.push(field.key);
        listAdded += 1;
      }
    }

    db.prepare('UPDATE apps SET schema_json=?, updated_at=? WHERE id=?')
      .run(JSON.stringify(schema), nowMs(), key);
    db.exec('COMMIT');

    return { field, views: { listAdded, detailCount, listFull } };
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch { /* 已回滚 */ }
    // duplicate column / 表被删：物理结构与定义对不上（原生错误也带 code，先看文案）
    if (/duplicate column|no such table/i.test(String(e?.message || e))) throw err('SCHEMA_DRIFT', DRIFT_REASON);
    throw e;
  }
}
