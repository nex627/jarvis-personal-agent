/**
 * 通用应用权限引擎（docs/weave/66 号 §四 / §十四）
 *
 * 三层分工，这一层是**引擎**：
 *   · 策略随应用走   recipes/<app>.policy.json
 *   · 授予在组织里   app_members / app_member_teams / app_scope_overrides
 *   · 引擎全平台一份 resolveSubject / can / scopeDomain  ← 本文件
 *
 * 五条铁律（每条都对应一次真实会踩的坑）：
 *   1. **失败关闭**：没有角色 → NO_ROLE，绝不默认给 defaultRole（默认放行 = 默认开权限）。
 *   2. **看不到 ≠ 没数据**：self 档未对上业务系统身份 → ODOO_UNBOUND，不返回空列表
 *      （空列表在界面上长得像"这个应用没数据"，排查会从错的地方开始）。
 *   3. **all 不是写一句就生效**：策略里 scope:"all" 只表示"可被授予"，实际需要
 *      app_scope_overrides 里有组织管理员的显式记录（R-P3），否则降为 team 并记 escalation。
 *   4. **身份对应不归前台**：用户第一次鉴权时按邮箱懒匹配（identity.tryAutoBind），
 *      没有任何人需要去挑"这个人是业务系统里的哪个账号"（§14.0）。
 *   5. **策略错误启动即炸**：R-P1~R-P6 在 selfCheck 里过一遍，配错了不带病上线。
 *
 * 本文件不认识任何厂商：行过滤要用的归属字段由 connector.scope 声明（§五）。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { now, uid as newId, one, all, run, db } from './db.mjs';
import { fail, statusOf, traceId as newTrace } from './errors.mjs';
import * as audit from './audit.mjs';
import * as identity from './identity.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/** 策略目录可覆盖：副本演练/灰度时不必改动 recipes/（与 AUDIT_DIR 同款） */
const POLICY_DIR = process.env.POLICY_DIR
  ? path.resolve(process.env.POLICY_DIR)
  : path.join(ROOT, 'recipes');

const PERM = '/base-sdk/v1/app/perm';
const POLICY_SUFFIX = '.policy.json';

/** 对象级动作全集（首版定死；新增动作要同时改 66 号 §三 与前端渲染） */
export const ACTIONS = ['read', 'write', 'advance', 'create', 'export'];
const SCOPES = ['self', 'team', 'all'];
/** 宽度序：多角色取最宽（R-P4） */
const WIDTH = { self: 0, team: 1, all: 2 };

// ══════════════════════════════════════════════════════════════════════════
// 建表（与 sql/m10-app-perm.sql 同款 DDL；老数据卷不跑迁移也不会在第一个请求上炸）
// ══════════════════════════════════════════════════════════════════════════
export function ensurePermSchema() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS app_members (
      id TEXT PRIMARY KEY, org_id TEXT NOT NULL, app_key TEXT NOT NULL,
      user_id TEXT NOT NULL, role_key TEXT NOT NULL,
      granted_by TEXT NOT NULL, granted_at TEXT NOT NULL,
      UNIQUE (org_id, app_key, user_id, role_key)
    );
    CREATE INDEX IF NOT EXISTS idx_app_members_user ON app_members(org_id, app_key, user_id);
    CREATE INDEX IF NOT EXISTS idx_app_members_app  ON app_members(org_id, app_key);

    CREATE TABLE IF NOT EXISTS app_scope_overrides (
      id TEXT PRIMARY KEY, org_id TEXT NOT NULL, app_key TEXT NOT NULL,
      user_id TEXT NOT NULL, scope TEXT NOT NULL,
      reason TEXT NOT NULL, granted_by TEXT NOT NULL, granted_at TEXT NOT NULL,
      UNIQUE (org_id, app_key, user_id)
    );

    CREATE TABLE IF NOT EXISTS app_member_teams (
      org_id TEXT NOT NULL, app_key TEXT NOT NULL, user_id TEXT NOT NULL,
      team_ref TEXT NOT NULL,
      PRIMARY KEY (org_id, app_key, user_id, team_ref)
    );

    CREATE TABLE IF NOT EXISTS app_policy_versions (
      id TEXT PRIMARY KEY, app_key TEXT NOT NULL, version INTEGER NOT NULL,
      sha256 TEXT NOT NULL, actor TEXT NOT NULL, created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_policy_versions_app ON app_policy_versions(app_key, created_at);
  `);
}

// ══════════════════════════════════════════════════════════════════════════
// 策略文件：加载 + R-P1~R-P6 自检
// ══════════════════════════════════════════════════════════════════════════

/** appKey → { sha, result }：按内容哈希缓存，文件一改自动失效 */
const policyCache = new Map();

export function policyPath(appKey) {
  return path.join(POLICY_DIR, `${appKey}${POLICY_SUFFIX}`);
}

/**
 * 读策略文件。返回 { ok, policy, sha, path } 或 { ok:false, issues }。
 * 不抛：调用方要能把"策略缺失/写坏"变成启动失败或 POLICY_INVALID 响应。
 */
export function loadPolicy(appKey) {
  const file = policyPath(appKey);
  if (!fs.existsSync(file)) {
    return { ok: false, issues: [`策略缺失：recipes/${appKey}${POLICY_SUFFIX}（没有策略的应用 = 谁都用不了）`] };
  }
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    return { ok: false, issues: [`策略读取失败：${e.message}`] };
  }
  const sha = crypto.createHash('sha256').update(text).digest('hex');
  const hit = policyCache.get(appKey);
  if (hit && hit.sha === sha) return hit.result;

  let policy;
  try {
    policy = JSON.parse(text);
  } catch (e) {
    return { ok: false, issues: [`策略不是合法 JSON：${e.message}`] };
  }
  const result = { ok: true, appKey, policy, sha, path: file };
  policyCache.set(appKey, { sha, result });
  return result;
}

/** 主对象名：policy.objects 只有一个 key（§14.2） */
export function primaryObject(policy) {
  const keys = Object.keys((policy && policy.objects) || {});
  return keys.length === 1 ? keys[0] : null;
}

/**
 * 策略自检（R-P1~R-P6）。纯函数：不读库、不发请求，便于验收脚本直接喂坏样本。
 * @returns {string[]} 违规说明；空数组表示通过
 */
export function validatePolicy(appKey, policy, { recipe, conn } = {}) {
  const bad = [];
  if (!policy || typeof policy !== 'object') return ['策略不是对象'];

  if (policy.app !== appKey) bad.push(`策略 app=${policy.app} 与文件名 ${appKey} 不一致`);
  if (!Number.isInteger(policy.version) || policy.version < 1) bad.push('策略 version 必须是 ≥1 的整数');

  const objects = policy.objects || {};
  const objKeys = Object.keys(objects);
  if (objKeys.length !== 1) {
    bad.push(`首版一个应用只能有一个主对象，当前声明了 ${objKeys.length} 个（${objKeys.join(', ') || '空'}）`);
  }
  const objKey = objKeys[0] || null;
  const declaredObject = conn && conn.scope && conn.scope.object;
  if (objKey && !declaredObject) {
    bad.push(`connector 未声明 scope.object，策略里的对象 ${objKey} 无从对齐`);
  } else if (objKey && declaredObject && objKey !== declaredObject) {
    bad.push(`策略对象 ${objKey} 与 connector.scope.object=${declaredObject} 不一致`);
  }

  const objDef = objKey ? objects[objKey] : null;
  const actions = (objDef && objDef.actions) || [];
  if (!actions.length) bad.push(`对象 ${objKey || '?'} 没有声明任何动作`);
  for (const a of actions) {
    if (!ACTIONS.includes(a)) bad.push(`对象 ${objKey} 的动作 ${a} 不在允许集内（${ACTIONS.join('/')}）`);
  }
  // R-P2：export 是 list 的 ?export=1，不是独立视图（§14.3）
  // 视图 key 可语义化（docs/103 多视图：quant/picking/invoice/payment），故按 type 判定而非写死 key=list。
  const hasListView = recipe && recipe.views && Object.values(recipe.views).some((v) => v && v.type === 'list');
  if (actions.includes('export') && !hasListView) {
    bad.push('声明了 export 动作，但配方没有 list 类型视图（导出以列表为数据源）');
  }
  // advance 只能落在阶段字段上，否则声明了也做不到
  // conn 由调用方注入 mergeSpec 后的合并映射（多视图配方阶段散在各 views）。
  if (actions.includes('advance')) {
    const hasStage = Object.values((conn && conn.write) || {}).some((s) => s && s.type === 'stage');
    if (!hasStage) bad.push('声明了 advance 动作，但 connector.write 里没有 stage 类型映射（推阶段无处可写）');
  }
  // create 必须有 connector 的 create 映射，否则"声明了能建"但实际无处可建
  if (actions.includes('create') && !(conn && conn.create && conn.create.fields
    && Object.keys(conn.create.fields).length)) {
    bad.push('声明了 create 动作，但 connector 没有 create.fields 映射（新建无处可落）');
  }

  const roles = policy.roles || [];
  if (!Array.isArray(roles) || !roles.length) bad.push('策略没有任何角色');
  const roleKeys = new Set();
  for (const r of roles) {
    if (!r || !r.key) { bad.push('角色缺 key'); continue; }
    if (roleKeys.has(r.key)) bad.push(`角色 key 重复：${r.key}`);
    roleKeys.add(r.key);
    if (!SCOPES.includes(r.scope)) bad.push(`角色 ${r.key} 的 scope=${r.scope} 不合法（${SCOPES.join('/')}）`);
    const caps = r.caps || [];
    if (!caps.length) bad.push(`角色 ${r.key} 没有任何 caps`);
    for (const c of caps) {
      const [o, a] = String(c).split('.');
      // R-P5：caps 只能作用于本应用声明的对象
      if (o !== objKey) bad.push(`角色 ${r.key} 的 cap ${c} 指向未声明的对象 ${o}`);
      else if (a !== '*' && !actions.includes(a)) bad.push(`角色 ${r.key} 的 cap ${c} 用了未声明的动作 ${a}`);
    }
    // team 档必须真的能落地，否则运行时才 SCOPE_UNSUPPORTED
    if (r.scope === 'team' && !(conn && conn.scope && conn.scope.team && conn.scope.team.path)) {
      bad.push(`角色 ${r.key} 用 team 档，但 connector 未声明 scope.team.path`);
    }
  }
  if (policy.defaultRole && !roleKeys.has(policy.defaultRole)) {
    bad.push(`defaultRole=${policy.defaultRole} 不在角色列表里`);
  }
  // 有 all 档角色，就必须写清"谁能批"
  if (roles.some((r) => r.scope === 'all') && !(policy.scopeRules && policy.scopeRules.all)) {
    bad.push('存在 scope=all 的角色，但缺少 scopeRules.all（谁能授予 all 必须写清）');
  }
  return bad;
}

/**
 * 启动自检：配方 ⇒ 策略必须存在且合法。
 * @param {{listRecipes:Function, loadConnector:Function}} deps  由 factory 注入（避免与 factory 循环依赖）
 */
export function selfCheck(deps) {
  const recipes = deps.listRecipes();
  const out = [];
  for (const appKey of Object.keys(recipes)) {
    const pol = loadPolicy(appKey);
    if (!pol.ok) { out.push({ app: appKey, ok: false, issues: pol.issues }); continue; }
    const issues = validatePolicy(appKey, pol.policy, { recipe: recipes[appKey], conn: deps.loadConnector(appKey) });
    out.push({ app: appKey, ok: issues.length === 0, issues });
  }
  return out;
}

/** 策略版本只记变化（§14.7）：每次启动都插一行会把这张表变成噪声 */
export function recordPolicyVersions(deps) {
  const out = [];
  for (const appKey of Object.keys(deps.listRecipes())) {
    const pol = loadPolicy(appKey);
    if (!pol.ok) continue;
    try {
      const last = one(
        'SELECT sha256 FROM app_policy_versions WHERE app_key = ? ORDER BY created_at DESC, rowid DESC LIMIT 1',
        appKey,
      );
      if (last && last.sha256 === pol.sha) { out.push({ app: appKey, changed: false }); continue; }
      run(
        'INSERT INTO app_policy_versions (id, app_key, version, sha256, actor, created_at) VALUES (?,?,?,?,?,?)',
        newId('polv'), appKey, Number(pol.policy.version) || 1, pol.sha, 'system', now(),
      );
      out.push({ app: appKey, changed: true });
    } catch (e) {
      console.error(`[perm] 策略版本记录失败（${appKey}）: ${e.message}`);
      out.push({ app: appKey, changed: false, skipped: true });
    }
  }
  return out;
}

// ══════════════════════════════════════════════════════════════════════════
// 主体解析
// ══════════════════════════════════════════════════════════════════════════

/** 权限类拒绝统一落 perm 流（§七）：安全复盘只看一个文件，不用去翻每个应用的审计 */
export function denied({ user, appKey, cap, code, row = null, traceId = null, meta = null }) {
  audit.audit({
    kind: 'deny',
    trace_id: traceId,
    actor: audit.actorOf(user),
    app: 'perm',
    cap: cap || null,
    row,
    result: 'denied',
    code,
    meta: { app_key: appKey, ...(meta || {}) },
  });
}

/** 角色定义查表 */
function roleDefs(policy, roleKeys) {
  const byKey = new Map((policy.roles || []).map((r) => [r.key, r]));
  return roleKeys.map((k) => byKey.get(k)).filter(Boolean);
}

/**
 * 解析请求者：底座 user → { roles, caps, scope, odooUid, teams, actions }。
 * 返回值要么是 subject，要么是错误 envelope（调用方 `if (s.error) return s`）。
 */
export async function resolveSubject(user, appKey, opt = {}) {
  const traceId = opt.traceId || newTrace();
  const orgId = String((user && user.org_id) || '').trim();
  const userId = String((user && user.user_id) || '').trim();
  if (!orgId || !userId) return fail('BAD_REQUEST', { traceId, message: '缺少组织或用户身份' });

  const pol = loadPolicy(appKey);
  if (!pol.ok) {
    console.error(`[perm] trace=${traceId} 策略不可用（${appKey}）: ${pol.issues.join('; ')}`);
    return fail('POLICY_INVALID', { traceId, extra: { app_key: appKey, issues: pol.issues } });
  }
  const policy = pol.policy;
  const objKey = primaryObject(policy);
  const objDef = policy.objects[objKey];
  if (!objKey || !objDef) return fail('POLICY_INVALID', { traceId, extra: { app_key: appKey } });

  const granted = all(
    'SELECT role_key FROM app_members WHERE org_id = ? AND app_key = ? AND user_id = ?',
    orgId, appKey, userId,
  ).map((r) => r.role_key);

  const defs = roleDefs(policy, granted);
  // 策略改过、角色被删：授予行还在，但已无定义 —— 这种情况必须失败关闭，不能"按残留行放行"
  if (!defs.length) {
    denied({ user, appKey, cap: `${objKey}.read`, code: 'NO_ROLE', traceId, meta: { stale_grants: granted } });
    return fail('NO_ROLE', { traceId, extra: granted.length ? { stale_grants: granted } : undefined });
  }

  const roles = defs.map((r) => r.key);
  const caps = new Set();
  for (const r of defs) {
    for (const c of r.caps || []) {
      const [o, a] = String(c).split('.');
      if (o !== objKey) continue; // R-P5
      if (a === '*') for (const x of objDef.actions) caps.add(`${o}.${x}`);
      else caps.add(`${o}.${a}`);
    }
  }

  // 多角色取最宽（R-P4）
  let scope = defs.reduce((w, r) => (WIDTH[r.scope] > WIDTH[w] ? r.scope : w), 'self');
  let scopeNote = null;
  if (scope === 'all') {
    const ov = one(
      "SELECT scope FROM app_scope_overrides WHERE org_id = ? AND app_key = ? AND user_id = ? AND scope = 'all'",
      orgId, appKey, userId,
    );
    if (!ov) {
      // R-P3：策略写 all 只代表"可被授予"；没有显式授予就降级，并留下提权尝试
      scope = 'team';
      scopeNote = 'all-not-granted';
      audit.audit({
        kind: 'escalation',
        trace_id: traceId,
        actor: audit.actorOf(user),
        app: 'perm',
        cap: `${objKey}.read`,
        result: 'denied',
        code: 'SCOPE_ESCALATION_DENIED',
        meta: { app_key: appKey, attempted: 'all', downgraded_to: 'team', roles },
      });
    }
  }

  const teams = all(
    'SELECT team_ref FROM app_member_teams WHERE org_id = ? AND app_key = ? AND user_id = ?',
    orgId, appKey, userId,
  ).map((r) => r.team_ref);
  if (scope === 'team' && !teams.length && !scopeNote) scopeNote = 'no-team';

  // self 档才需要业务系统身份：懒匹配就在这里发生（§14.0）
  let odooUid = null;
  if (scope === 'self') {
    const cached = identity.odooUidOf(orgId, userId);
    if (cached) {
      odooUid = cached.uid;
    } else {
      const bound = await identity.tryAutoBind({ orgId, userId, actor: user, traceId });
      if (bound.ok) {
        odooUid = bound.uid;
      } else {
        denied({
          user, appKey, cap: `${objKey}.read`, code: 'ODOO_UNBOUND', traceId,
          meta: { reason: bound.code },
        });
        return fail('ODOO_UNBOUND', {
          traceId,
          message: bound.code === 'NO_EMAIL'
            ? '你的账号还没填邮箱，无法自动对上业务系统身份；请让组织管理员补全后再试'
            : '业务系统里没有匹配你邮箱的账号，请联系组织管理员',
          extra: { reason: bound.code },
        });
      }
    }
  }

  return {
    userId, orgId, appKey, policy, objectKey: objKey, object: objDef,
    roles, caps, scope, scopeNote, teams, odooUid, sha: pol.sha, traceId,
  };
}

/** 能力判定：caps 在解析时已按对象展开，这里只做集合查询 */
export function can(subject, cap) {
  return !!(subject && subject.caps && subject.caps.has(String(cap)));
}

/** 下发给前端的动作位：页面只读这个，不做任何权限判断 */
export function actionsOf(subject) {
  const out = {};
  for (const a of ACTIONS) out[a] = can(subject, `${subject.objectKey}.${a}`);
  return out;
}

/**
 * 行过滤：返回可直接拼进 domain 的片段。
 *   self → [[ownerPath,'=',odooUid]]
 *   team → [[teamPath,'in',[...ids]]]（空数组 = 空集，不是"不过滤"）
 *   all  → null（只保留 connector 自己的 domain）
 * 返回 { domain } 或 { error }。
 */
export function scopeDomain(subject, conn, traceId = null) {
  if (!subject) return { error: fail('BAD_REQUEST', { traceId, message: '缺少权限主体' }) };
  if (subject.scope === 'all') return { domain: null };

  const sc = conn && conn.scope;
  if (!sc) {
    denied({ user: { user_id: subject.userId, org_id: subject.orgId }, appKey: subject.appKey, cap: `${subject.objectKey}.read`, code: 'SCOPE_UNSUPPORTED', traceId });
    return { error: fail('SCOPE_UNSUPPORTED', { traceId, extra: { app_key: subject.appKey, scope: subject.scope } }) };
  }

  if (subject.scope === 'self') {
    if (!sc.owner || !sc.owner.path) {
      denied({ user: { user_id: subject.userId, org_id: subject.orgId }, appKey: subject.appKey, cap: `${subject.objectKey}.read`, code: 'SCOPE_UNSUPPORTED', traceId });
      return { error: fail('SCOPE_UNSUPPORTED', { traceId, extra: { app_key: subject.appKey, scope: 'self' } }) };
    }
    if (subject.odooUid == null) {
      return { error: fail('ODOO_UNBOUND', { traceId }) };
    }
    return { domain: [[sc.owner.path, '=', subject.odooUid]] };
  }

  // team
  if (!sc.team || !sc.team.path) {
    denied({ user: { user_id: subject.userId, org_id: subject.orgId }, appKey: subject.appKey, cap: `${subject.objectKey}.read`, code: 'SCOPE_UNSUPPORTED', traceId });
    return { error: fail('SCOPE_UNSUPPORTED', { traceId, extra: { app_key: subject.appKey, scope: 'team' } }) };
  }
  const src = sc.teamSource || null;
  const ids = [...new Set(
    (subject.teams || [])
      .filter((ref) => (src ? String(ref).startsWith(src + ':') : true))
      .map((ref) => Number(String(ref).split(':').pop()))
      .filter((n) => Number.isInteger(n) && n > 0),
  )];
  return { domain: [[sc.team.path, 'in', ids]] };
}

// ══════════════════════════════════════════════════════════════════════════
// 授予（组织管理员）
// ══════════════════════════════════════════════════════════════════════════

/** 成员 × 应用 × 角色 + 身份就绪状态（授予页唯一的数据源） */
export function members(orgId, appKey) {
  const pol = loadPolicy(appKey);
  if (!pol.ok) return fail('POLICY_INVALID', { extra: { app_key: appKey, issues: pol.issues } });
  const policy = pol.policy;
  const roleSet = new Set((policy.roles || []).map((r) => r.key));

  const bindings = new Map(identity.listBindings(orgId).items.map((b) => [b.user_id, b]));
  const grants = all('SELECT user_id, role_key FROM app_members WHERE org_id = ? AND app_key = ?', orgId, appKey);
  const teamRows = all('SELECT user_id, team_ref FROM app_member_teams WHERE org_id = ? AND app_key = ?', orgId, appKey);
  const overrides = all("SELECT user_id, scope FROM app_scope_overrides WHERE org_id = ? AND app_key = ? AND scope = 'all'", orgId, appKey);

  const grantMap = new Map();
  for (const g of grants) {
    if (!roleSet.has(g.role_key)) continue; // 策略里已删的角色不显示（脏数据不该出现在界面上）
    if (!grantMap.has(g.user_id)) grantMap.set(g.user_id, []);
    grantMap.get(g.user_id).push(g.role_key);
  }
  const teamMap = new Map();
  for (const t of teamRows) {
    if (!teamMap.has(t.user_id)) teamMap.set(t.user_id, []);
    teamMap.get(t.user_id).push(t.team_ref);
  }
  const ovSet = new Set(overrides.map((o) => o.user_id));

  const items = [...bindings.values()]
    .filter((b) => b.is_active !== 0)
    .map((b) => {
      const bound = b.status === 'bound';
      return {
        user_id: b.user_id,
        username: b.username,
        org_role: b.role,
        email: b.email || null,
        identity: {
          ready: bound,
          code: bound ? null : (b.email ? 'NO_MATCH' : 'NO_EMAIL'),
          odoo_login: b.odoo_login || null,
          matched_by: b.matched_by || null,
        },
        roles: grantMap.get(b.user_id) || [],
        teams: teamMap.get(b.user_id) || [],
        scope_override: ovSet.has(b.user_id) ? 'all' : null,
      };
    });

  return {
    ok: true,
    app_key: appKey,
    policy: {
      version: policy.version,
      object: primaryObject(policy),
      objects: policy.objects,
      roles: policy.roles,
      defaultRole: policy.defaultRole || null,
    },
    items,
    stats: {
      total: items.length,
      identified: items.filter((i) => i.identity.ready).length,
      granted: items.filter((i) => i.roles.length).length,
    },
  };
}

/**
 * 覆盖式授予（§14.4）：整组替换该人在该应用下的角色与团队。
 * role_keys 为空 = 撤销全部角色（不需要单独的 revoke 端点，避免两套语义不同步）。
 */
export function grant({ orgId, appKey, userId, roleKeys, teams, actor, deps }) {
  const traceId = newTrace();
  const pol = loadPolicy(appKey);
  if (!pol.ok) return fail('POLICY_INVALID', { traceId, extra: { app_key: appKey, issues: pol.issues } });
  const policy = pol.policy;
  const objKey = primaryObject(policy);
  const roleSet = new Set((policy.roles || []).map((r) => r.key));

  const acc = one('SELECT user_id, username FROM accounts WHERE tenant = ? AND user_id = ?', orgId, userId);
  if (!acc) return fail('BAD_ROW_REF', { traceId, message: '这个成员不在该组织里' });

  const wanted = [...new Set((roleKeys || []).map(String))];
  for (const k of wanted) {
    if (!roleSet.has(k)) {
      return fail('POLICY_INVALID', { traceId, message: `策略里没有角色 ${k}`, extra: { app_key: appKey, roles: [...roleSet] } });
    }
  }

  const conn = deps && deps.loadConnector ? deps.loadConnector(appKey) : null;
  const teamSrc = conn && conn.scope && conn.scope.teamSource ? conn.scope.teamSource : null;
  const teamList = [...new Set((teams || []).map(String))].filter(Boolean);
  if (teamList.length) {
    if (!(conn && conn.scope && conn.scope.team)) {
      return fail('POLICY_INVALID', { traceId, message: '这个应用不支持团队范围，不应提交 teams' });
    }
    for (const ref of teamList) {
      if (!/^[a-z_.]+:\d+$/.test(ref) || (teamSrc && !ref.startsWith(teamSrc + ':'))) {
        return fail('INVALID_VALUE', { traceId, message: `团队引用格式不对：${ref}（应形如 ${teamSrc || 'model'}:1）` });
      }
    }
  }

  const before = {
    roles: all('SELECT role_key FROM app_members WHERE org_id=? AND app_key=? AND user_id=?', orgId, appKey, userId).map((r) => r.role_key),
    teams: all('SELECT team_ref FROM app_member_teams WHERE org_id=? AND app_key=? AND user_id=?', orgId, appKey, userId).map((r) => r.team_ref),
  };

  const ts = now();
  db.exec('BEGIN IMMEDIATE');
  try {
    run('DELETE FROM app_members WHERE org_id=? AND app_key=? AND user_id=?', orgId, appKey, userId);
    for (const k of wanted) {
      run(
        'INSERT INTO app_members (id, org_id, app_key, user_id, role_key, granted_by, granted_at) VALUES (?,?,?,?,?,?,?)',
        newId('am'), orgId, appKey, userId, k, actor?.user_id || 'system', ts,
      );
    }
    run('DELETE FROM app_member_teams WHERE org_id=? AND app_key=? AND user_id=?', orgId, appKey, userId);
    for (const ref of teamList) {
      run('INSERT INTO app_member_teams (org_id, app_key, user_id, team_ref) VALUES (?,?,?,?)', orgId, appKey, userId, ref);
    }
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    console.error(`[perm] 授予失败: ${e.message}`);
    return fail('INTERNAL', { traceId });
  }

  audit.audit({
    kind: 'grant',
    trace_id: traceId,
    actor: audit.actorOf(actor),
    app: 'perm',
    cap: `${objKey}.grant`,
    row: `user:${userId}`,
    result: 'ok',
    meta: { app_key: appKey, org_id: orgId, target: userId, roles: wanted, teams: teamList, before },
  });

  return { ok: true, item: { user_id: userId, username: acc.username, roles: wanted, teams: teamList }, trace_id: traceId };
}

/** all 档显式授予 / 撤销（R-P3 的唯一入口，必须写理由） */
export function setOverride({ orgId, appKey, userId, granted, reason, actor }) {
  const traceId = newTrace();
  const pol = loadPolicy(appKey);
  if (!pol.ok) return fail('POLICY_INVALID', { traceId, extra: { app_key: appKey, issues: pol.issues } });
  const objKey = primaryObject(pol.policy);
  const acc = one('SELECT user_id, username FROM accounts WHERE tenant = ? AND user_id = ?', orgId, userId);
  if (!acc) return fail('BAD_ROW_REF', { traceId, message: '这个成员不在该组织里' });

  if (granted) {
    const why = String(reason || '').trim();
    if (why.length < 4) return fail('INVALID_VALUE', { traceId, message: '授予「全组织可见」必须写明理由（至少 4 个字）' });
    run(
      `INSERT INTO app_scope_overrides (id, org_id, app_key, user_id, scope, reason, granted_by, granted_at)
       VALUES (?,?,?,?,?,?,?,?)
       ON CONFLICT(org_id, app_key, user_id) DO UPDATE SET
         scope = excluded.scope, reason = excluded.reason,
         granted_by = excluded.granted_by, granted_at = excluded.granted_at`,
      newId('aso'), orgId, appKey, userId, 'all', why, actor?.user_id || 'system', now(),
    );
  } else {
    run("DELETE FROM app_scope_overrides WHERE org_id=? AND app_key=? AND user_id=? AND scope='all'", orgId, appKey, userId);
  }

  audit.audit({
    kind: granted ? 'grant' : 'override_revoke',
    trace_id: traceId,
    actor: audit.actorOf(actor),
    app: 'perm',
    cap: `${objKey}.scope_all`,
    row: `user:${userId}`,
    result: 'ok',
    meta: { app_key: appKey, org_id: orgId, target: userId, scope: 'all', granted: !!granted, reason: reason || null },
  });
  return { ok: true, item: { user_id: userId, scope: granted ? 'all' : null }, trace_id: traceId };
}

// ══════════════════════════════════════════════════════════════════════════
// 路由：/base-sdk/v1/app/perm/{policy,members,grant,override,me}
// ══════════════════════════════════════════════════════════════════════════

function send(res, status, obj, headers = {}) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body), ...headers });
  res.end(body);
  return true;
}
function sendErr(res, env) {
  send(res, statusOf(env.error.code), env, { 'X-Trace-Id': env.error.trace_id });
  return true;
}
function readBody(req) {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (c) => { raw += c; if (raw.length > 1e6) req.destroy(); });
    req.on('end', () => { try { resolve(raw ? JSON.parse(raw) : {}); } catch { resolve({}); } });
    req.on('error', () => resolve({}));
  });
}
function headerOf(req, name) {
  const v = req.headers[name];
  return Array.isArray(v) ? v[0] : (v || null);
}

/**
 * 挂载点（§14.8）。返回 true 表示已处理。
 * deps: { loadConnector } 由 server 注入，避免 perm ⇄ factory 循环依赖。
 */
export async function routes(req, res, pathname, user, deps = {}) {
  if (!pathname.startsWith(PERM + '/')) return false;
  const tail = pathname.slice(PERM.length);
  const m = req.method;
  const url = new URL(req.url || '/', 'http://local');
  const traceId = headerOf(req, 'x-trace-id') || newTrace();

  const gate = (orgId) => {
    if (!orgId) return fail('BAD_REQUEST', { traceId, message: '缺少 org_id' });
    const v = identity.canAdminOrg(orgId, user);
    if (v.ok) return null;
    denied({ user, appKey: url.searchParams.get('app_key') || '-', cap: null, code: 'FORBIDDEN', traceId, meta: { path: pathname, method: m } });
    return fail('FORBIDDEN', { traceId, message: v.message });
  };

  // ── 角色清单（授予页渲染选项）──────────────────────────────────────────
  if (tail === '/policy' && m === 'GET') {
    const appKey = String(url.searchParams.get('app_key') || '').trim();
    if (!appKey) return sendErr(res, fail('BAD_REQUEST', { traceId, message: '缺少 app_key' }));
    const pol = loadPolicy(appKey);
    if (!pol.ok) return sendErr(res, fail('POLICY_INVALID', { traceId, extra: { app_key: appKey, issues: pol.issues } }));
    const p = pol.policy;
    send(res, 200, {
      ok: true,
      app_key: appKey,
      version: p.version,
      object: primaryObject(p),
      objects: p.objects,
      roles: p.roles,
      defaultRole: p.defaultRole || null,
      scopeRules: p.scopeRules || null,
    });
    return true;
  }

  // ── 成员 × 角色（授予页主表）───────────────────────────────────────────
  if (tail === '/members' && m === 'GET') {
    const orgId = String(url.searchParams.get('org_id') || user.org_id || '').trim();
    const appKey = String(url.searchParams.get('app_key') || '').trim();
    if (!appKey) return sendErr(res, fail('BAD_REQUEST', { traceId, message: '缺少 app_key' }));
    const d = gate(orgId);
    if (d) return sendErr(res, d);
    const out = members(orgId, appKey);
    if (out.error) return sendErr(res, out);
    send(res, 200, out);
    return true;
  }

  // ── 覆盖式授予 ─────────────────────────────────────────────────────────
  if (tail === '/grant' && m === 'POST') {
    const b = await readBody(req);
    const orgId = String(b.org_id || user.org_id || '').trim();
    const d = gate(orgId);
    if (d) return sendErr(res, d);
    if (!b.app_key || !b.user_id) return sendErr(res, fail('BAD_REQUEST', { traceId, message: '缺少 app_key / user_id' }));
    const out = grant({
      orgId, appKey: String(b.app_key), userId: String(b.user_id),
      roleKeys: Array.isArray(b.role_keys) ? b.role_keys : [],
      teams: Array.isArray(b.teams) ? b.teams : [],
      actor: user, deps,
    });
    if (out.error) return sendErr(res, out);
    send(res, 200, out);
    return true;
  }

  // ── all 档显式授予 / 撤销 ──────────────────────────────────────────────
  if (tail === '/override' && m === 'POST') {
    const b = await readBody(req);
    const orgId = String(b.org_id || user.org_id || '').trim();
    const d = gate(orgId);
    if (d) return sendErr(res, d);
    if (!b.app_key || !b.user_id) return sendErr(res, fail('BAD_REQUEST', { traceId, message: '缺少 app_key / user_id' }));
    const out = setOverride({
      orgId, appKey: String(b.app_key), userId: String(b.user_id),
      granted: b.granted !== false, reason: b.reason, actor: user,
    });
    if (out.error) return sendErr(res, out);
    send(res, 200, out);
    return true;
  }

  // ── 我在这应用里的动作位（前端只读这个）───────────────────────────────
  if (tail === '/me' && m === 'GET') {
    const appKey = String(url.searchParams.get('app_key') || '').trim();
    const orgId = String(url.searchParams.get('org_id') || user.org_id || '').trim();
    if (!appKey) return sendErr(res, fail('BAD_REQUEST', { traceId, message: '缺少 app_key' }));
    const s = await resolveSubject({ ...user, org_id: orgId }, appKey, { traceId });
    if (s.error) return sendErr(res, s);
    send(res, 200, {
      ok: true, app_key: appKey,
      actions: actionsOf(s), scope: s.scope, roles: s.roles, scopeNote: s.scopeNote,
    });
    return true;
  }

  return false;
}
