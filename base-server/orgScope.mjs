/**
 * 组织 ↔ 业务域（公司）隔离（docs/weave/73 号 · 69 号 W3.1）
 *
 * 这一层和 perm.mjs 是两件事，别混：
 *   · perm.mjs 回答「这个人能不能做这个动作」  → 会被 override 放宽
 *   · 本文件   回答「这行数据属于哪个组织」    → 没有放宽通道
 *
 * 四条不能动的规则（73 号 §3.3 / §3.4）：
 *   1. isoDomain 由工厂拼在 baseDomain **最前**，且不参与 permDomain 的任何放宽
 *      —— 授了 all 也看不见别家公司。
 *   2. 写回的 expect.domain 必须含 isoDomain，否则知道 id 就能改别家的单子。
 *   3. 导出与漏斗共用同一份 baseDomain（漏斗是另一条 search 路径，最容易漏）。
 *   4. 查不到绑定行 → 409 ORG_SCOPE_UNBOUND，**不回落默认公司**
 *      —— 「没配也能跑」正是串数据的成因。
 *
 * 为什么 company 而不是 db：分库要动运维侧 dbfilter，本波不做（§3.5）；
 * company 维度在任何部署形态下都必须正确，所以先钉它。
 */
import { now, one, all, run, db } from './db.mjs';
import { fail, statusOf, traceId as newTrace } from './errors.mjs';
import * as audit from './audit.mjs';
import * as identity from './identity.mjs';

const API = '/base-sdk/v1/app/org-scope';

/**
 * 建表自愈（迁移 m10b 也建同一张表，这里只是"忘了跑迁移也别炸得莫名其妙"）。
 * **注意**：这里只建结构、只统计未绑定组织，**绝不自动补行** ——
 * 自动补行会让"未绑定"这个状态永远消失，而它正是我们想暴露的问题。
 */
export function ensureSchema() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS org_odoo_scope (
      org_id       TEXT    NOT NULL,
      company_id   INTEGER NOT NULL,
      company_name TEXT,
      source       TEXT    NOT NULL CHECK (source IN ('migration-default', 'manual')),
      note         TEXT,
      created_at   TEXT    NOT NULL,
      PRIMARY KEY (org_id, company_id)
    );
    CREATE INDEX IF NOT EXISTS idx_org_scope_company ON org_odoo_scope(company_id);
  `);
  const n = one(
    `SELECT COUNT(*) AS c FROM tenants t
      LEFT JOIN org_odoo_scope s ON s.org_id = t.name
      WHERE s.org_id IS NULL AND t.name IS NOT NULL AND t.name <> ''`,
  );
  const unbound = Number(n && n.c) || 0;
  if (unbound) {
    const sample = all(
      `SELECT t.name FROM tenants t
        LEFT JOIN org_odoo_scope s ON s.org_id = t.name
        WHERE s.org_id IS NULL AND t.name IS NOT NULL AND t.name <> ''
        ORDER BY t.name LIMIT 5`,
    ).map((r) => r.name);
    // 只说事实、不给结论：这些组织用应用时会 409，是设计如此
    console.warn(`[org-scope] ${unbound} 个组织未绑定业务域（示例：${sample.join(', ')}）—— 使用应用时返回 ORG_SCOPE_UNBOUND`);
  }
  return { ok: true, unbound };
}

/** 读绑定：{ ok:true, companies:[{id,name,source}] } | { ok:false, code } */
export function bindingOf(orgId) {
  const id = String(orgId || '').trim();
  if (!id) return { ok: false, code: 'ORG_SCOPE_UNBOUND', companies: [] };
  const rows = all(
    `SELECT company_id, company_name, source, note FROM org_odoo_scope
      WHERE org_id = ? ORDER BY company_id /* org_id */`,
    id,
  );
  if (!rows.length) return { ok: false, code: 'ORG_SCOPE_UNBOUND', companies: [] };
  return {
    ok: true,
    companies: rows.map((r) => ({ id: Number(r.company_id), name: r.company_name || null, source: r.source })),
  };
}

/** 该组织能作用于哪些公司 id（导出/前端提示用） */
export function companyIds(orgId) {
  const b = bindingOf(orgId);
  return b.ok ? b.companies.map((c) => c.id) : [];
}

/**
 * 隔离 domain。返回 { domain } 或 { error }（与 perm.scopeDomain 同款契约，
 * 工厂里两行 if 就能接上）。
 */
export function isoDomain(orgId, conn, traceId = null) {
  const companyCfg = conn && conn.scope && conn.scope.company;
  // 全局共享主数据（docs/103 §八：product.template 的 company_id 全为 false）：
  // 显式声明 global 时不做 company 行过滤，但仍要求组织已绑定业务域 —— 保留 409 防线。
  if (companyCfg && companyCfg.global === true) {
    const b = bindingOf(orgId);
    if (!b.ok) {
      return { error: fail(b.code, { traceId, extra: { org_id: orgId } }) };
    }
    return { domain: [], companies: b.companies, global: true };
  }
  const field = companyCfg && companyCfg.field;
  if (!field) {
    // 配置错误，不是用户错误：不带病跑
    audit.audit({
      kind: 'deny', trace_id: traceId, actor: 'system', app: 'iso',
      result: 'denied', code: 'ORG_SCOPE_UNSUPPORTED',
      meta: { app_key: conn && conn.appKey ? conn.appKey : null, org_id: orgId },
    });
    return { error: fail('ORG_SCOPE_UNSUPPORTED', { traceId }) };
  }
  const b = bindingOf(orgId);
  if (!b.ok) {
    audit.audit({
      kind: 'deny', trace_id: traceId, actor: 'system', app: 'iso',
      result: 'denied', code: b.code,
      meta: { org_id: orgId, app_key: conn && conn.appKey ? conn.appKey : null },
    });
    return { error: fail(b.code, { traceId, extra: { org_id: orgId } }) };
  }
  const ids = b.companies.map((c) => c.id);
  // allowUnset：底座里 company_id 为空（false）= 「不属于任何公司」的共享/历史数据。
  // 这类行如果也被过滤掉，项目管理会丢掉 73/106 条任务（本地实测），用户看到的是"数据不全"而不是"隔离"。
  // 放宽成「属于本组织公司 或 未归属公司」，隔离仍然生效：别家公司的行照样一条都看不到。
  if (companyCfg && companyCfg.allowUnset === true) {
    return { domain: ['|', [field, 'in', ids], [field, '=', false]], companies: b.companies };
  }
  return { domain: [[field, 'in', ids]], companies: b.companies };
}

/** connector 自检：接了业务数据却不声明 company 字段 = 这个应用天生无法隔离 */
export function validateConnector(appKey, conn) {
  const issues = [];
  const hasScope = !!(conn && conn.scope && conn.scope.object);
  if (!hasScope) return issues; // 没声明 scope 的老映射不在本文件管（perm 会报 SCOPE_UNSUPPORTED）
  const cc = conn.scope.company;
  if (cc && cc.global === true) return issues; // 显式豁免的全局主数据（docs/103 §八）
  if (!cc || !cc.field) {
    issues.push(`[${appKey}] connector.scope 缺少 company.field —— 该应用无法做组织隔离（73 号 §3.3）`);
  }
  return issues;
}

// ── HTTP ────────────────────────────────────────────────────────────────────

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
  });
}
function headerOf(req, name) {
  const v = req.headers[name];
  return Array.isArray(v) ? v[0] : (v || null);
}

/**
 * 挂载点。返回 true 表示已处理。
 *
 * GET  /base-sdk/v1/app/org-scope?org_id=xx[&verify=1]   管理员读绑定（verify=1 时向业务系统核对公司是否还在）
 * PUT  /base-sdk/v1/app/org-scope                        { org_id, companies:[id...], note? } 平台运营改绑定
 *
 * PUT 只给平台运营：绑定是隔离边界，改它等于改数据归属，业务侧不能自助（73 号 §五）。
 */
export async function routes(req, res, pathname, user, deps = {}) {
  if (pathname !== API) return false;
  const m = req.method;
  const url = new URL(req.url || '/', 'http://local');
  const traceId = headerOf(req, 'x-trace-id') || newTrace();

  if (m === 'GET') {
    const orgId = String(url.searchParams.get('org_id') || (user && user.org_id) || '').trim();
    if (!orgId) return sendErr(res, fail('BAD_REQUEST', { traceId, message: '缺少 org_id' }));
    const v = identity.canAdminOrg(orgId, user);
    if (!v.ok) return sendErr(res, fail('FORBIDDEN', { traceId, message: v.message }));

    const b = bindingOf(orgId);
    const payload = {
      ok: true,
      org_id: orgId,
      bound: b.ok,
      companies: b.companies,
      // 未绑定不是异常，是一个必须显式呈现的状态
      code: b.ok ? null : b.code,
    };

    if (url.searchParams.get('verify') === '1' && b.ok && typeof deps.listCompanies === 'function') {
      const live = await deps.listCompanies();
      if (live && live.ok) {
        const liveIds = new Set(live.companies.map((c) => Number(c.id)));
        payload.stale = b.companies.filter((c) => !liveIds.has(c.id)).map((c) => c.id);
        payload.live = live.companies;
        // 迁移补的默认行没写公司名（那时还没连 Odoo）。这里只在**响应里**回填显示名，
        // 不回写库 —— 名字是 Odoo 的真相，库里的 company_name 只作离线快照。
        const nameOf = new Map(live.companies.map((c) => [Number(c.id), c.name]));
        payload.companies = b.companies.map((c) => ({ ...c, name: c.name || nameOf.get(c.id) || null }));
      } else {
        payload.verify_error = live && live.code ? live.code : 'VERIFY_FAILED';
      }
    }
    send(res, 200, payload);
    return true;
  }

  if (m === 'PUT') {
    const b = await readBody(req);
    const orgId = String(b.org_id || '').trim();
    if (!orgId) return sendErr(res, fail('BAD_REQUEST', { traceId, message: '缺少 org_id' }));
    if (!user || user.console_role !== 'platform') {
      return sendErr(res, fail('FORBIDDEN', { traceId, message: '只有平台运营可以修改组织业务域绑定' }));
    }
    const ids = Array.isArray(b.companies) ? [...new Set(b.companies.map((x) => Number(x)).filter((x) => Number.isInteger(x) && x > 0))] : null;
    if (!ids || !ids.length) {
      return sendErr(res, fail('BAD_REQUEST', { traceId, message: 'companies 必须是非空的正整数数组（清空绑定会切断该组织的全部业务数据）' }));
    }
    const before = bindingOf(orgId);
    run('DELETE FROM org_odoo_scope WHERE org_id = ? /* org_id */', orgId);
    const ts = now();
    for (const id of ids) {
      run(
        `INSERT INTO org_odoo_scope (org_id, company_id, company_name, source, note, created_at)
         VALUES (?,?,?,?,?,?)`,
        orgId, id, b.names && b.names[id] ? String(b.names[id]) : null, 'manual', b.note ? String(b.note).slice(0, 200) : null, ts,
      );
    }
    audit.audit({
      kind: 'write', trace_id: traceId, actor: audit.actorOf(user), app: 'iso',
      cap: 'org.scope.write', result: 'ok',
      meta: { org_id: orgId, before: before.ok ? before.companies.map((c) => c.id) : [], after: ids },
    });
    send(res, 200, { ok: true, org_id: orgId, companies: companyIds(orgId) });
    return true;
  }

  return sendErr(res, fail('BAD_REQUEST', { traceId, message: '不支持的方法' }));
}
