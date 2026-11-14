/**
 * WEAVE · 1a 后端骨架（M8）
 *
 * 契约：docs/weave/28-开发实施契约.md；决策：19 号台账（20 条已拍完）。
 *
 * 这一层只做三件事：
 *   ① 启动期幂等建表 / 补列（纯新增，不动既有 CHECK，不动既有数据）
 *   ② 能力 / 服务 / 绑定 / 主动式提案 / 审核 的数据读写与硬校验
 *   ③ 两组 HTTP 端点（前台 API / 后台 CONSOLE_API），由 server.mjs 分发
 *
 * 硬边界（19 §四，无人值守期间不放宽）：
 *   - 不做 hosted 构建机 / per-app 网络 / 配额执行 / A2A 网关 / Watchdog
 *   - visibility 补 platform、apps.status 状态机属破坏性迁移，
 *     本模块只检测是否完成，未完成返回 schema_migration_required，不擅自重建表
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { db, now, uid, one, all, run, parseJson } from './db.mjs';
import * as consoleAuth from './console.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const API = '/base-sdk/v1';
export const CONSOLE_API = '/console/v1';

// ---------------------------------------------------------------- 建表 / 补列
function columnsOf(table) {
  return all(`PRAGMA table_info(${table})`).map((c) => c.name);
}
function ensureColumn(table, column, ddl) {
  if (!columnsOf(table).includes(column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
  }
}
function tableExists(name) {
  return all("SELECT name FROM sqlite_master WHERE type='table' AND name=?", name).length > 0;
}

/** sql/m8-weave.sql 的等价 DDL。必须排在 ensureEmbedSchema() 之后调用。 */
export function ensureWeaveSchema() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS capabilities (
      subject_id   TEXT NOT NULL,
      kind         TEXT NOT NULL CHECK (kind IN ('agent', 'tool')),
      tags         TEXT NOT NULL DEFAULT '[]',
      does         TEXT,
      does_not     TEXT,
      input_schema TEXT,
      scope        TEXT NOT NULL DEFAULT 'owner'
                   CHECK (scope IN ('owner', 'org', 'platform')),
      available    INTEGER NOT NULL DEFAULT 1,
      cost_hint    REAL NOT NULL DEFAULT 0,
      org_id       TEXT,
      owner_id     TEXT,
      created_at   TEXT NOT NULL,
      updated_at   TEXT NOT NULL,
      PRIMARY KEY (subject_id, kind)
    );
    CREATE INDEX IF NOT EXISTS idx_cap_org_avail ON capabilities(org_id, available);
    CREATE INDEX IF NOT EXISTS idx_cap_scope     ON capabilities(scope, available);

    CREATE TABLE IF NOT EXISTS services (
      id             TEXT PRIMARY KEY,
      org_id         TEXT,
      name           TEXT NOT NULL,
      kind           TEXT NOT NULL DEFAULT 'shared'
                     CHECK (kind IN ('sidecar', 'shared', 'dedicated', 'external')),
      endpoint       TEXT,
      tenant_key     TEXT,
      credential_ref TEXT,
      visibility     TEXT NOT NULL DEFAULT 'org'
                     CHECK (visibility IN ('platform', 'org', 'app_list')),
      health         TEXT NOT NULL DEFAULT 'unknown'
                     CHECK (health IN ('unknown', 'healthy', 'degraded', 'down')),
      status         TEXT NOT NULL DEFAULT 'active'
                     CHECK (status IN ('active', 'suspended')),
      owner_by       TEXT,
      created_at     TEXT NOT NULL,
      updated_at     TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_svc_org ON services(org_id, status);

    CREATE TABLE IF NOT EXISTS app_service_bindings (
      id           TEXT PRIMARY KEY,
      app_id       TEXT NOT NULL,
      service_id   TEXT NOT NULL REFERENCES services(id),
      tenant_value TEXT,
      scopes       TEXT NOT NULL DEFAULT '[]',
      quota        TEXT NOT NULL DEFAULT '{}',
      status       TEXT NOT NULL DEFAULT 'pending_review'
                   CHECK (status IN ('pending_review', 'active', 'revoked')),
      granted_by   TEXT,
      granted_at   TEXT,
      created_at   TEXT NOT NULL,
      UNIQUE (app_id, service_id)
    );
    CREATE INDEX IF NOT EXISTS idx_asb_app ON app_service_bindings(app_id, status);

    CREATE TABLE IF NOT EXISTS agent_bindings (
      id                TEXT PRIMARY KEY,
      agent_resource_id TEXT NOT NULL,
      subject_type      TEXT NOT NULL CHECK (subject_type IN ('user', 'org')),
      subject_id        TEXT NOT NULL,
      tenant_value      TEXT,
      credential_ref    TEXT,
      quota             TEXT NOT NULL DEFAULT '{}',
      status            TEXT NOT NULL DEFAULT 'active'
                        CHECK (status IN ('active', 'suspended', 'revoked')),
      granted_by        TEXT,
      granted_at        TEXT,
      created_at        TEXT NOT NULL,
      UNIQUE (agent_resource_id, subject_type, subject_id)
    );
    CREATE INDEX IF NOT EXISTS idx_ab_subject ON agent_bindings(subject_type, subject_id, status);

    CREATE TABLE IF NOT EXISTS action_proposals (
      id           TEXT PRIMARY KEY,
      org_id       TEXT NOT NULL,
      user_id      TEXT NOT NULL,
      action_type  TEXT NOT NULL CHECK (action_type IN ('read_only', 'write', 'cross_org')),
      risk_class   TEXT NOT NULL CHECK (risk_class IN ('low', 'medium', 'high')),
      title        TEXT NOT NULL,
      payload      TEXT NOT NULL DEFAULT '{}',
      mode         TEXT NOT NULL DEFAULT 'observe'
                   CHECK (mode IN ('observe', 'auto')),
      status       TEXT NOT NULL DEFAULT 'pending'
                   CHECK (status IN ('pending', 'approved', 'rejected', 'expired', 'executed')),
      decided_by   TEXT,
      decided_at   TEXT,
      decided_note TEXT,
      created_at   TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_ap_org_status ON action_proposals(org_id, status, created_at);

    CREATE TABLE IF NOT EXISTS app_reviews (
      id          TEXT PRIMARY KEY,
      app_id      TEXT NOT NULL,
      org_id      TEXT NOT NULL,
      from_status TEXT,
      to_status   TEXT NOT NULL,
      decision    TEXT NOT NULL CHECK (decision IN ('submit', 'approve', 'reject', 'auto_approved')),
      note        TEXT,
      actor       TEXT NOT NULL,
      created_at  TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_review_app ON app_reviews(app_id, created_at);
  `);

  // P8 责任不转移：按环节回放「谁接的、谁交的」
  // 30 号 G1：原实现只补了前两列，却没有任何 UPDATE 写它们；
  // delivered_at 甚至没建列，响应里的 delivered_at 是现算的假值。补齐三列。
  if (tableExists('tasks')) {
    ensureColumn('tasks', 'accepted_by', 'TEXT');
    ensureColumn('tasks', 'delivered_by', 'TEXT');
    ensureColumn('tasks', 'delivered_at', 'TEXT');
  }
  // P16 派生即冻结 / P11 通用智能体每人一份 / P10 分身语义
  if (tableExists('agent_profiles')) {
    ensureColumn('agent_profiles', 'is_default', 'INTEGER DEFAULT 0');
    ensureColumn('agent_profiles', 'visibility', "TEXT DEFAULT 'private'");
    ensureColumn('agent_profiles', 'derived_from', 'TEXT');
  }
}

/**
 * 检测破坏性迁移（scripts/migrate-m8.mjs）是否已完成。
 * SQLite 的 CHECK 不能 ALTER，所以只能从 sqlite_master 的建表 SQL 文本判断。
 */
export function schemaStatus() {
  const resSql = one("SELECT sql FROM sqlite_master WHERE type='table' AND name='resources'")?.sql || '';
  const appSql = one("SELECT sql FROM sqlite_master WHERE type='table' AND name='apps'")?.sql || '';
  return {
    visibility_platform: resSql.includes("'platform'"),
    app_status_machine: appSql.includes("'review'") && appSql.includes("'draft'"),
  };
}

// ---------------------------------------------------------------- 错误
export class WeaveError extends Error {
  constructor(status, code, reason) {
    super(reason || code);
    this.status = status;
    this.code = code;
  }
}
const deny = (status, code, reason) => { throw new WeaveError(status, code, reason); };

// ---------------------------------------------------------------- 能力登记表
/** 组织视图：只给 available=1 且 scope 允许的能力；input_schema 不外泄。 */
export function listCapabilities({ orgId, userId, includeUnavailable = false, full = false }) {
  // full = 平台后台视图：不加 org 过滤（org_id = NULL 在 SQL 里永远为假，
  // 若沿用前台那句会把所有「归属某组织」的能力全漏掉，返回看似成功的空数组）。
  const rows = full
    ? all(
      `SELECT * FROM capabilities
        WHERE (available = 1 OR ? = 1)
        ORDER BY kind, subject_id`,
      includeUnavailable ? 1 : 0,
    )
    : all(
      `SELECT * FROM capabilities
        WHERE (org_id = ? OR org_id IS NULL) AND (available = 1 OR ? = 1)
        ORDER BY kind, subject_id`,
      orgId, includeUnavailable ? 1 : 0,
    );
  return rows
    .filter((r) => r.scope !== 'owner' || r.owner_id === userId || full)
    .map((r) => ({
      subject_id: r.subject_id,
      kind: r.kind,
      tags: parseJson(r.tags, []),
      does: r.does,
      does_not: r.does_not,   // 13 §7：只进 prompt，不参与硬过滤
      scope: r.scope,
      available: r.available,
      cost_hint: r.cost_hint,
      ...(full ? { input_schema: parseJson(r.input_schema, null), org_id: r.org_id, owner_id: r.owner_id } : {}),
    }));
}

/** 平台侧下架：只置 available=0，绝不删行（可恢复、可审计）。 */
export function disableCapability(subjectId, kind = 'agent') {
  const r = run('UPDATE capabilities SET available = 0, updated_at = ? WHERE subject_id = ? AND kind = ?',
    now(), subjectId, kind);
  if (r.changes === 0) deny(404, 'not_found', '能力不存在');
  return { subject_id: subjectId, kind, available: 0 };
}

export function upsertCapability(input) {
  const subjectId = String(input.subject_id || '').trim();
  const kind = String(input.kind || 'agent');
  if (!subjectId) deny(400, 'bad_request', 'subject_id 必填');
  if (!['agent', 'tool'].includes(kind)) deny(400, 'bad_request', 'kind 只允许 agent/tool');
  const scope = String(input.scope || 'owner');
  if (!['owner', 'org', 'platform'].includes(scope)) deny(400, 'bad_request', 'scope 非法');
  const t = now();
  run(
    `INSERT INTO capabilities
       (subject_id, kind, tags, does, does_not, input_schema, scope, available,
        cost_hint, org_id, owner_id, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(subject_id, kind) DO UPDATE SET
       tags=excluded.tags, does=excluded.does, does_not=excluded.does_not,
       input_schema=excluded.input_schema, scope=excluded.scope,
       available=excluded.available, cost_hint=excluded.cost_hint,
       org_id=excluded.org_id, owner_id=excluded.owner_id, updated_at=excluded.updated_at`,
    subjectId, kind,
    JSON.stringify(input.tags || []), input.does ?? null, input.does_not ?? null,
    input.input_schema === undefined ? null : JSON.stringify(input.input_schema),
    scope, input.available === 0 ? 0 : 1, Number(input.cost_hint || 0),
    input.org_id ?? null, input.owner_id ?? null, t, t,
  );
  return { subject_id: subjectId, kind };
}

// ---------------------------------------------------------------- 服务注册表
const SERVICE_PUBLIC = ['id', 'name', 'kind', 'visibility', 'health', 'status'];
const SERVICE_SECRET = ['endpoint', 'credential_ref', 'tenant_key'];

/**
 * P5：组织视图只给摘要。平台级共享服务（org_id IS NULL 或 visibility='platform'）可见。
 * 永不返回 endpoint / credential_ref / tenant_key。
 */
export function listServices({ orgId, full = false }) {
  // 同上：后台视图要跨组织看全部，不能套前台的 org 过滤。
  const rows = full
    ? all('SELECT * FROM services ORDER BY name')
    : all(
      `SELECT * FROM services
        WHERE (org_id = ? OR org_id IS NULL OR visibility = 'platform')
          AND status = 'active'
        ORDER BY name`,
      orgId,
    );
  if (full) return rows;
  return rows.map((r) => Object.fromEntries(
    SERVICE_PUBLIC.map((k) => [k, r[k]]).filter(([, v]) => v !== undefined),
  ));
}
export const SERVICE_SECRET_FIELDS = SERVICE_SECRET;

export function createService(input) {
  const name = String(input.name || '').trim();
  if (!name) deny(400, 'bad_request', '服务名称必填');
  if (!['sidecar', 'shared', 'dedicated', 'external'].includes(input.kind || 'shared')) {
    deny(400, 'bad_request', 'kind 只允许 sidecar/shared/dedicated/external');
  }
  if (!['platform', 'org', 'app_list'].includes(input.visibility || 'org')) {
    deny(400, 'bad_request', 'visibility 只允许 platform/org/app_list');
  }
  const id = uid('svc');
  const t = now();
  run(
    `INSERT INTO services
       (id, org_id, name, kind, endpoint, tenant_key, credential_ref,
        visibility, health, status, owner_by, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    id, input.org_id ?? null, name,
    input.kind || 'shared', input.endpoint ?? null, input.tenant_key ?? null,
    input.credential_ref ?? null, input.visibility || 'org',
    input.health || 'unknown', 'active', input.owner_by ?? null, t, t,
  );
  return { id };
}

// ---------------------------------------------------------------- 绑定与隔离键
/** 14 §4.1 / 15 §3.2：边界参数一律服务端推导，客户端自带一律拒绝。 */
export function assertNoTenantOverride(body) {
  for (const k of ['db', 'db_name', 'company_id', 'tenant', 'tenant_value', 'org_id']) {
    if (body && Object.prototype.hasOwnProperty.call(body, k)) {
      deny(400, 'tenant_value_immutable', `调用方不得自带 ${k}；隔离值由服务端从会话与绑定推导`);
    }
  }
}

/** tenant_value 由服务端拼装，至少含 org_id；坐席级数据再加 user_id（P14 两级键）。 */
export function deriveTenantValue({ orgId, userId = null }) {
  return userId ? `org=${orgId};user=${userId}` : `org=${orgId}`;
}

export function createAppServiceBinding({ appId, serviceId, orgId, scopes, quota, grantedBy }) {
  const svc = one('SELECT id FROM services WHERE id = ?', serviceId);
  if (!svc) deny(404, 'not_found', '服务不存在');
  const id = uid('asb');
  run(
    `INSERT INTO app_service_bindings
       (id, app_id, service_id, tenant_value, scopes, quota, status, granted_by, granted_at, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(app_id, service_id) DO UPDATE SET
       tenant_value=excluded.tenant_value, scopes=excluded.scopes, quota=excluded.quota,
       status='pending_review', granted_by=NULL, granted_at=NULL`,
    id, appId, serviceId, deriveTenantValue({ orgId }),
    JSON.stringify(scopes || []), JSON.stringify(quota || {}),
    'pending_review', grantedBy ?? null, null, now(),
  );
  return { id, app_id: appId, service_id: serviceId, status: 'pending_review' };
}

export function approveBinding(bindingId, actor) {
  const r = run(
    "UPDATE app_service_bindings SET status='active', granted_by=?, granted_at=? WHERE id=?",
    actor, now(), bindingId,
  );
  if (r.changes === 0) deny(404, 'not_found', '绑定不存在');
  return { id: bindingId, status: 'active' };
}

/** 调用前必须过这一关：未审核绑定不产生任何外部连接（15 §6 第 7 条）。 */
export function requireActiveBinding(appId, serviceId) {
  const b = one(
    'SELECT * FROM app_service_bindings WHERE app_id=? AND service_id=?',
    appId, serviceId,
  );
  if (!b || b.status !== 'active') deny(409, 'binding_not_approved', '绑定未审核或已撤销，禁止调用');
  return { tenant_value: b.tenant_value, scopes: parseJson(b.scopes, []), quota: parseJson(b.quota, {}) };
}

/** 组织视图：只看与本组织相关的绑定，凭据引用不下发。 */
export function listAgentBindings(orgId) {
  return all(
    `SELECT id, agent_resource_id, subject_type, subject_id, tenant_value,
            quota, status, granted_by, granted_at, created_at
       FROM agent_bindings
      WHERE tenant_value LIKE ? OR subject_id = ?
      ORDER BY created_at DESC`,
    `%org=${orgId}%`, orgId,
  );
}

export function createAgentBinding({ agentResourceId, subjectType, subjectId, orgId, userId, credentialRef, quota, grantedBy }) {
  const id = uid('ab');
  run(
    `INSERT INTO agent_bindings
       (id, agent_resource_id, subject_type, subject_id, tenant_value,
        credential_ref, quota, status, granted_by, granted_at, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(agent_resource_id, subject_type, subject_id) DO UPDATE SET
       tenant_value=excluded.tenant_value, credential_ref=excluded.credential_ref,
       quota=excluded.quota, status='active', granted_by=excluded.granted_by, granted_at=excluded.granted_at`,
    id, agentResourceId, subjectType, subjectId,
    deriveTenantValue({ orgId, userId: subjectType === 'user' ? userId : null }),
    credentialRef ?? null, JSON.stringify(quota || {}), 'active', grantedBy ?? null, now(), now(),
  );
  return { id, status: 'active' };
}

// ---------------------------------------------------------------- 主动式 observe（P20）
const RISK = { read_only: 'low', write: 'medium', cross_org: 'high' };

/**
 * observe 只落库不执行；auto 只对低风险只读动作开放，且必须组织管理员显式开。
 * cross_org 永远 observe 起步 + 人工确认（19 §四 P20）。
 */
export function createActionProposal({ orgId, userId, userRole, actionType, title, payload, mode }) {
  if (!['read_only', 'write', 'cross_org'].includes(actionType)) {
    deny(400, 'bad_request', 'action_type 只允许 read_only/write/cross_org');
  }
  const wantAuto = mode === 'auto';
  if (wantAuto && actionType === 'cross_org') {
    deny(403, 'action_auto_denied', '跨组织动作不允许 auto，必须 observe + 人工确认');
  }
  if (wantAuto && userRole !== 'admin' && userRole !== 'owner') {
    deny(403, 'action_approval_required', 'auto 档须由组织管理员显式开启');
  }
  const effectiveMode = wantAuto ? 'auto' : 'observe';
  // 只有「auto + 只读」才允许直接执行；其余一律 pending 等批准。
  const autoExecute = effectiveMode === 'auto' && actionType === 'read_only';
  const id = uid('ap');
  run(
    `INSERT INTO action_proposals
       (id, org_id, user_id, action_type, risk_class, title, payload, mode, status, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?)`,
    id, orgId, userId, actionType, RISK[actionType], String(title || '').trim(),
    JSON.stringify(payload || {}), effectiveMode,
    autoExecute ? 'executed' : 'pending', now(),
  );
  return { id, mode: effectiveMode, risk_class: RISK[actionType], status: autoExecute ? 'executed' : 'pending' };
}

export function listActionProposals(orgId, status = null) {
  return status
    ? all('SELECT * FROM action_proposals WHERE org_id=? AND status=? ORDER BY created_at DESC', orgId, status)
    : all('SELECT * FROM action_proposals WHERE org_id=? ORDER BY created_at DESC', orgId);
}

export function decideActionProposal({ id, orgId, actor, decision, note }) {
  const p = one('SELECT * FROM action_proposals WHERE id=? AND org_id=?', id, orgId);
  if (!p) deny(404, 'not_found', '提案不存在');
  if (p.status !== 'pending') deny(409, 'proposal_already_decided', '该提案已处理');
  if (!['approve', 'reject'].includes(decision)) deny(400, 'bad_request', 'decision 只允许 approve/reject');
  if (p.action_type === 'cross_org' && !actor) {
    deny(403, 'action_approval_required', '跨组织动作必须人工确认');
  }
  const status = decision === 'approve' ? 'approved' : 'rejected';
  run('UPDATE action_proposals SET status=?, decided_by=?, decided_at=?, decided_note=? WHERE id=?',
    status, actor, now(), note ?? null, id);
  return { id, status };
}

// ---------------------------------------------------------------- 分级审核（P3）
/**
 * visibility='org' 免审直接 active；'platform' 强制 review 分支等平台批准。
 * 若破坏性迁移未执行，platform 档与 review 状态都落不了库 —— 明确报错而不是静默降级。
 */
export function submitApp({ appId, orgId, actor }) {
  const app = one('SELECT * FROM apps WHERE id=? AND org_id=?', appId, orgId);
  if (!app) deny(404, 'not_found', '应用不存在');
  const res = one('SELECT visibility FROM resources WHERE id=?', app.product_id);
  const vis = res?.visibility || 'team';
  const s = schemaStatus();
  if (vis === 'platform' && !s.visibility_platform) {
    deny(409, 'schema_migration_required', 'platform 档需先执行 node scripts/migrate-m8.mjs --apply');
  }
  const needsReview = vis === 'platform';
  if (needsReview && !s.app_status_machine) {
    deny(409, 'schema_migration_required', 'review 状态需先执行 node scripts/migrate-m8.mjs --apply');
  }
  const to = needsReview ? 'review' : 'active';
  run('UPDATE apps SET status=? WHERE id=?', to, appId);
  run(
    'INSERT INTO app_reviews (id, app_id, org_id, from_status, to_status, decision, note, actor, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
    uid('rev'), appId, orgId, app.status, to,
    needsReview ? 'submit' : 'auto_approved', null, actor, now(),
  );
  return { app_id: appId, visibility: vis, status: to, needs_review: needsReview };
}

export function listPendingReviews() {
  return all(
    `SELECT a.id, a.org_id, a.name, a.slug, a.status, r.visibility, a.created_at
       FROM apps a LEFT JOIN resources r ON r.id = a.product_id
      WHERE a.status = 'review'
      ORDER BY a.created_at`,
  );
}

export function reviewApp({ appId, actor, decision, note }) {
  const app = one('SELECT * FROM apps WHERE id=?', appId);
  if (!app) deny(404, 'not_found', '应用不存在');
  if (app.status !== 'review') deny(409, 'review_not_required', '该应用不在待审状态');
  if (!['approve', 'reject'].includes(decision)) deny(400, 'bad_request', 'decision 只允许 approve/reject');
  const to = decision === 'approve' ? 'active' : 'draft';
  run('UPDATE apps SET status=? WHERE id=?', to, appId);
  run(
    'INSERT INTO app_reviews (id, app_id, org_id, from_status, to_status, decision, note, actor, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
    uid('rev'), appId, app.org_id, 'review', to, decision, note ?? null, actor, now(),
  );
  return { app_id: appId, status: to };
}

// ---------------------------------------------------------------- 通用智能体硬拒（23 §1.2）
/**
 * 通用智能体（is_default=1 / visibility='private'）不可上架、不可被 L2 委托、
 * 不可经 SDK 暴露。三处入口都必须调这里，不能只写在产品说明里。
 */
export function assertPublishable(profileId) {
  const p = one('SELECT id, is_default, visibility FROM agent_profiles WHERE id=?', profileId);
  if (!p) deny(404, 'not_found', '智能体不存在');
  if (p.is_default === 1 || p.visibility === 'private') {
    deny(403, 'general_agent_not_publishable', '通用智能体不可对外服务；请先创建专门的分身');
  }
  return p;
}

/** P16 派生即冻结：复制人格与工具，记 derived_from，之后两边独立演进。 */
export function deriveProfile({ sourceId, ownerId, orgId, name }) {
  const src = one('SELECT * FROM agent_profiles WHERE id=?', sourceId);
  if (!src) deny(404, 'not_found', '源智能体不存在');
  const id = uid('profile');
  const cols = columnsOf('agent_profiles');
  const fields = { id, name: name || `${src.name || '智能体'} · 分身`, prompt: src.prompt, kind: 'service' };
  if (cols.includes('owner_id')) fields.owner_id = ownerId ?? src.owner_id ?? null;
  if (cols.includes('product_id')) fields.product_id = src.product_id ?? null;
  if (cols.includes('is_default')) fields.is_default = 0;
  if (cols.includes('visibility')) fields.visibility = 'private';
  if (cols.includes('derived_from')) fields.derived_from = sourceId;
  const keys = Object.keys(fields);
  run(`INSERT INTO agent_profiles (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`,
    ...keys.map((k) => fields[k]));
  return { id, derived_from: sourceId, name: fields.name };
}

// ---------------------------------------------------------------- 品牌名（补 07 P1-16）
/**
 * 运营可配、热生效；SDK 组件只渲染接口给的值，不硬编码品牌词。
 * 真来源是 data/config/appearance.json（src/runtime-config.ts 同源），不是 features 表 ——
 * features 表是 tenant/key/enabled 三元开关，没有 value 列。
 * 每轮读文件而不缓存：运营改外观配置后不用重启（resolveRunnerBrandName 同款语义）。
 */
export function brandName() {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(root, 'data/config/appearance.json'), 'utf8'));
    if (typeof raw.aiName === 'string' && raw.aiName.trim()) return raw.aiName.trim();
  } catch { /* 文件不存在 / 损坏 → 回落 */ }
  return String(process.env.ASSISTANT_NAME || '三施智造');
}

// ---------------------------------------------------------------- HTTP 端点
function send(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}
const ok = (res, obj) => send(res, 200, obj);
function readBody(req) {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (c) => { raw += c; if (raw.length > 1e6) req.destroy(); });
    req.on('end', () => { try { resolve(raw ? JSON.parse(raw) : {}); } catch { resolve({}); } });
  });
}
function cookieOf(req, name) {
  const raw = req.headers.cookie || '';
  for (const part of raw.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return null;
}

/** 前台：需 base_sid（或 console 会话只读）。返回 true 表示已处理。 */
export async function sdkRoutes(req, res, pathname, user) {
  const m = req.method;
  const orgId = user.org_id;
  const isConsole = !!user.console;
  try {
    // ── 能力注册表 ────────────────────────────────────────────────────────
    if (pathname === API + '/capabilities' && m === 'GET') {
      ok(res, { ok: true, items: listCapabilities({ orgId, userId: user.user_id }) });
      return true;
    }
    // 登记能力：归属一律服务端推导，客户端不能指定 org_id / owner_id（同 tenant_value 原则）
    if (pathname === API + '/capabilities' && m === 'POST') {
      const b = await readBody(req);
      if (isConsole) deny(403, 'console_readonly', '后台账号不代客户登记能力');
      assertNoTenantOverride(b);
      if (user.role !== 'admin' && user.role !== 'owner') {
        deny(403, 'org_admin_required', '登记能力需组织管理员（或该能力 owner）');
      }
      ok(res, {
        ok: true,
        ...upsertCapability({ ...b, org_id: orgId, owner_id: user.user_id }),
      });
      return true;
    }
    // ── 服务注册表：组织只给摘要（P5）────────────────────────────────────
    if (pathname === API + '/services' && m === 'GET') {
      ok(res, { ok: true, items: listServices({ orgId }) });
      return true;
    }
    if (pathname === API + '/services' && m === 'POST') {
      const b = await readBody(req);
      if (isConsole) deny(403, 'console_readonly', '后台账号不代客户登记服务');
      assertNoTenantOverride(b);
      if (user.role !== 'admin' && user.role !== 'owner') {
        deny(403, 'org_admin_required', '登记服务需组织管理员');
      }
      if (!b.name) deny(400, 'bad_request', 'name 必填');
      ok(res, { ok: true, ...createService({ ...b, org_id: orgId, owner_by: user.user_id }) });
      return true;
    }
    // ── 共享智能体绑定（P14 / P15）────────────────────────────────────────
    if (pathname === API + '/agent-bindings' && m === 'GET') {
      ok(res, { ok: true, items: listAgentBindings(orgId) });
      return true;
    }
    if (pathname === API + '/agent-bindings' && m === 'POST') {
      const b = await readBody(req);
      if (isConsole) deny(403, 'console_readonly', '后台账号不代客户建绑定');
      assertNoTenantOverride(b);
      if (user.role !== 'admin' && user.role !== 'owner') deny(403, 'org_admin_required', '建绑定需组织管理员');
      if (!b.agent_resource_id || !b.subject_id) deny(400, 'bad_request', 'agent_resource_id / subject_id 必填');
      const subjectType = b.subject_type === 'org' ? 'org' : 'user';
      ok(res, {
        ok: true,
        ...createAgentBinding({
          agentResourceId: b.agent_resource_id, subjectType, subjectId: b.subject_id,
          orgId, userId: subjectType === 'user' ? b.subject_id : null,
          credentialRef: b.credential_ref, quota: b.quota, grantedBy: user.user_id,
        }),
      });
      return true;
    }
    // ── 应用列表 / 提交审核（P3）─────────────────────────────────────────
    if (pathname === API + '/apps' && m === 'GET') {
      const rows = all('SELECT id, org_id, slug, name, kind, status, created_at FROM apps WHERE org_id=? ORDER BY created_at DESC', orgId);
      ok(res, { ok: true, items: rows, schema: schemaStatus() });
      return true;
    }
    const submitMatch = pathname.match(/^\/base-sdk\/v1\/apps\/([^/]+)\/submit$/);
    if (submitMatch && m === 'POST') {
      if (isConsole) deny(403, 'console_readonly', '后台账号不代客户提交应用');
      ok(res, { ok: true, ...submitApp({ appId: submitMatch[1], orgId, actor: user.user_id }) });
      return true;
    }
    // ── 绑定：客户端自带隔离键一律拒绝 ──────────────────────────────────
    if (pathname === API + '/bindings' && m === 'POST') {
      const b = await readBody(req);
      assertNoTenantOverride(b);
      if (user.role !== 'admin' && user.role !== 'owner') {
        deny(403, 'org_admin_required', '只有组织管理员可以创建服务绑定');
      }
      if (!b.app_id || !b.service_id) deny(400, 'bad_request', 'app_id 与 service_id 必填');
      ok(res, {
        ok: true,
        ...createAppServiceBinding({
          appId: b.app_id, serviceId: b.service_id, orgId,
          scopes: b.scopes, quota: b.quota, grantedBy: null,
        }),
      });
      return true;
    }
    // 网关取绑定：未审核不返回 tenant_value
    if (pathname === API + '/bindings/resolve' && m === 'POST') {
      const b = await readBody(req);
      assertNoTenantOverride(b);
      if (!b.app_id || !b.service_id) deny(400, 'bad_request', 'app_id 与 service_id 必填');
      ok(res, { ok: true, ...requireActiveBinding(b.app_id, b.service_id) });
      return true;
    }
    // ── 主动式提案（P20）─────────────────────────────────────────────────
    if (pathname === API + '/action-proposals' && m === 'GET') {
      const status = new URL(req.url, 'http://localhost').searchParams.get('status');
      ok(res, { ok: true, items: listActionProposals(orgId, status) });
      return true;
    }
    if (pathname === API + '/action-proposals' && m === 'POST') {
      const b = await readBody(req);
      if (!b.title) deny(400, 'bad_request', 'title 必填');
      ok(res, {
        ok: true,
        ...createActionProposal({
          orgId, userId: user.user_id,
          userRole: user.org_role || user.role,
          actionType: b.action_type, title: b.title, payload: b.payload, mode: b.mode,
        }),
      });
      return true;
    }
    const decideMatch = pathname.match(/^\/base-sdk\/v1\/action-proposals\/([^/]+)\/decide$/);
    if (decideMatch && m === 'POST') {
      if (user.role !== 'admin' && user.role !== 'owner') deny(403, 'org_admin_required', '批准提案需组织管理员');
      const b = await readBody(req);
      ok(res, {
        ok: true,
        ...decideActionProposal({
          id: decideMatch[1], orgId, actor: user.user_id, decision: b.decision, note: b.note,
        }),
      });
      return true;
    }
    // ── 通用智能体硬拒的三处入口之一：SDK 暴露 ───────────────────────────
    if (pathname === API + '/agents/publish' && m === 'POST') {
      const b = await readBody(req);
      assertPublishable(b.profile_id);
      ok(res, { ok: true, publishable: true });
      return true;
    }
    return false;
  } catch (e) {
    if (e instanceof WeaveError) { send(res, e.status, { ok: false, code: e.code, reason: e.message }); return true; }
    throw e;
  }
}

/** 后台：需 base_console_sid。能力只读 + 下架；服务全字段；应用审核。 */
export async function consoleRoutes(req, res, pathname) {
  const m = req.method;
  const sess = consoleAuth.consoleSessionOf(cookieOf(req, consoleAuth.CONSOLE_COOKIE));
  if (!sess) {
    // 不是本模块的路径，交给主分发
    if (!pathname.startsWith(CONSOLE_API + '/capabilities') &&
        !pathname.startsWith(CONSOLE_API + '/services') &&
        !pathname.startsWith(CONSOLE_API + '/apps')) return false;
    send(res, 401, { ok: false, code: 'console_unauthenticated', reason: '后台未登录' });
    return true;
  }
  const actor = sess.account.username;
  try {
    if (pathname === CONSOLE_API + '/capabilities' && m === 'GET') {
      ok(res, { ok: true, items: listCapabilities({ orgId: null, userId: null, includeUnavailable: true, full: true }) });
      return true;
    }
    const capMatch = pathname.match(/^\/console\/v1\/capabilities\/([^/]+)\/disable$/);
    if (capMatch && m === 'POST') {
      if (sess.account.role !== 'platform') deny(403, 'forbidden', '只有平台运营可以下架能力');
      const kind = new URL(req.url, 'http://localhost').searchParams.get('kind') || 'agent';
      ok(res, { ok: true, ...disableCapability(decodeURIComponent(capMatch[1]), kind) });
      return true;
    }
    if (pathname === CONSOLE_API + '/services' && m === 'GET') {
      ok(res, { ok: true, items: listServices({ orgId: null, full: true }) });
      return true;
    }
    if (pathname === CONSOLE_API + '/apps/reviews' && m === 'GET') {
      ok(res, { ok: true, items: listPendingReviews(), schema: schemaStatus() });
      return true;
    }
    const reviewMatch = pathname.match(/^\/console\/v1\/apps\/([^/]+)\/review$/);
    if (reviewMatch && m === 'POST') {
      if (sess.account.role !== 'platform') deny(403, 'forbidden', '只有平台运营可以审核应用');
      const b = await readBody(req);
      ok(res, { ok: true, ...reviewApp({ appId: reviewMatch[1], actor, decision: b.decision, note: b.note }) });
      return true;
    }
    return false;
  } catch (e) {
    if (e instanceof WeaveError) { send(res, e.status, { ok: false, code: e.code, reason: e.message }); return true; }
    throw e;
  }
}
