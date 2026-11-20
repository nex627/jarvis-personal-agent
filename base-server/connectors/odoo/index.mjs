/**
 * Odoo 连接器 · 六动词实现（docs/weave/71 号 §三、72 号 §四）
 *
 * 为什么要有这层：factory.mjs 里原来直接写 JSON-RPC，第二个厂商（MES 很可能不是 Odoo）
 * 进来就必须复制一遍工厂核心。抽成六个动词后，工厂只认动词，不认厂商。
 *
 *   search(domain…)      查列表（含 total / truncated 判定所需信息）
 *   read(ids, fields)    按 id 读
 *   write(ids, values)   写，可带 expect.write_date 做乐观锁
 *   create(values)       建一条（无 rev 可依赖，幂等靠上层）
 *   probe(model, fields) 元数据自检（fields_get）
 *   link(model, id, …)   反查关联链路（68 号 correlation 用）
 *   watch(since)         轮询增量（Odoo 无 webhook，68 号事件源）
 *   health()             探活（67 号 §五）
 *
 * 所有厂商异常在这里收敛成 { ok:false, code }，不把 JSON-RPC 的堆栈漏给上层。
 */
import { fail } from '../../errors.mjs';

const BASE = () => process.env.ODOO_BASE_URL || 'http://127.0.0.1:8069';
const DB = () => process.env.ODOO_DB || 'odoo';
const USER = () => process.env.ODOO_USER || 'admin';
const PASS = () => process.env.ODOO_PASSWORD || 'admin';

const TIMEOUT_MS = Number(process.env.ODOO_TIMEOUT_MS || 8000);

export const vendor = 'odoo';
/** 该厂商是否支持某能力（manifest 对账 / 68 号用） */
export const capabilities = { search: true, read: true, write: true, create: true, probe: true, link: true, watch: false };

let _uid = null;
let _lastMs = 0;
/** 元数据缓存（A7：fields_get 每次请求都打 Odoo 会拖垮它） */
const _fieldCache = new Map(); // model → { at, fields }
const FIELD_TTL = Number(process.env.ODOO_FIELD_TTL_MS || 300_000);

function resetLogin() { _uid = null; }

/** 底层 JSON-RPC。超时用 AbortController——Odoo 卡住时不能无限等 */
async function rpc(service, method, args, id = 1) {
  const started = Date.now();
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), TIMEOUT_MS);
  try {
    const r = await fetch(`${BASE()}/jsonrpc`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'call', id, params: { service, method, args } }),
      signal: ac.signal,
    });
    const j = await r.json();
    _lastMs = Date.now() - started;
    return j;
  } finally {
    clearTimeout(timer);
  }
}

async function login() {
  if (_uid) return _uid;
  const j = await rpc('common', 'login', [DB(), USER(), PASS()]);
  if (!j.result) throw new Error('ODOO_LOGIN_FAILED');
  _uid = j.result;
  return _uid;
}

/** execute_kw wrapper：登录失效自动重登一次 */
async function exec(model, method, args = [], kwargs = null) {
  const call = async () => {
    const uid = await login();
    return rpc('object', 'execute_kw', [DB(), uid, PASS(), model, method, args, ...(kwargs ? [kwargs] : [])], 2);
  };
  let j = await call();
  if (j.error && /session|access denied|AccessDenied|SessionExpired/i.test(JSON.stringify(j.error))) {
    resetLogin();
    j = await call();
  }
  return j;
}

/** 厂商错误收敛：只回 code，完整内容留在上层日志（带 trace_id） */
function vendorError(j, op) {
  const raw = JSON.stringify(j.error || {});
  const e = new Error(`ODOO_${op}_FAILED`);
  e.vendorDetail = raw.slice(0, 600);
  e.vendorKind = /timeout|abort/i.test(raw) ? 'TIMEOUT' : 'REJECTED';
  return e;
}

/** 动词 1：search */
export async function search({ model, domain = [], fields = ['id'], limit = 80, offset = 0, order = null, withTotal = false }) {
  const kwargs = { fields, limit, offset };
  if (order) kwargs.order = order;
  const j = await exec(model, 'search_read', [domain], kwargs);
  if (j.error) throw vendorError(j, 'SEARCH');
  const rows = j.result || [];
  let total = null;
  if (withTotal) {
    const c = await exec(model, 'search_count', [domain]);
    if (!c.error) total = c.result;
  }
  return { rows, total, ms: _lastMs };
}

/** 动词 2：read */
export async function read({ model, ids, fields }) {
  if (!ids || !ids.length) return { rows: [], ms: 0 };
  const j = await exec(model, 'read', [ids], { fields });
  if (j.error) throw vendorError(j, 'READ');
  return { rows: j.result || [], ms: _lastMs };
}

/**
 * 动词 3：write
 * expect.write_date 存在时，先用带 write_date 的 domain 反查该行——
 * 查不到即说明别人改过了，返回 STALE（不写）。这比"先 GET 再 PUT"少了大部分 TOCTOU 窗口，
 * 但仍不是数据库级事务（Odoo 的 write 只接受 ids），这一点在 67 号文档里写明。
 *
 * expect.domain（可选）：权限行过滤片段。写前用同一 domain 再确认一次，
 * 防止"读的时候在范围内、写的时候已被移出范围（换了负责人）"。查不到返回 OUT_OF_SCOPE。
 */
export async function write({ model, ids, values, expect = null }) {
  if (expect && Array.isArray(expect.domain) && expect.domain.length) {
    const scoped = await exec(model, 'search_read', [[['id', 'in', ids], ...expect.domain]], { fields: ['id'], limit: ids.length });
    if (scoped.error) throw vendorError(scoped, 'SCOPE_CHECK');
    if ((scoped.result || []).length !== ids.length) return { ok: false, code: 'OUT_OF_SCOPE' };
  }
  if (expect && expect.write_date) {
    const hit = await exec(model, 'search_read', [[['id', 'in', ids], ['write_date', '=', expect.write_date]]], { fields: ['id', 'write_date'], limit: ids.length });
    if (hit.error) throw vendorError(hit, 'LOCK_CHECK');
    if ((hit.result || []).length !== ids.length) {
      const cur = await read({ model, ids, fields: ['id', 'write_date'] });
      return { ok: false, code: 'STALE', current: cur.rows };
    }
  }
  const j = await exec(model, 'write', [ids, values]);
  if (j.error) throw vendorError(j, 'WRITE');
  return { ok: true, written: j.result, ms: _lastMs };
}

/**
 * 动词 3.5：create —— 建一条，返回新 id。
 *
 * 与 write 的根本区别：**没有 rev 可依赖**。改错了还能用版本号发现，建重复了就是两条真数据，
 * 所以幂等键在上层是必填（67 号 §十四），这一层只负责把 canonical 值翻译成底座字段并建出来。
 * 必填/枚举校验不在这里做——那是 factory 白名单与 validatePatch 的职责，connector 只管翻译。
 */
export async function create({ model, values }) {
  const j = await exec(model, 'create', [values]);
  if (j.error) throw vendorError(j, 'CREATE');
  // Odoo 的 create 返回 id（个别版本返回数组），两种都收
  const id = Array.isArray(j.result) ? j.result[0] : j.result;
  return { ok: true, id, ms: _lastMs };
}

/** 动词 4：probe —— 字段自检（带缓存，A7） */export async function probe({ model, fields = [], useCache = true }) {
  const hit = _fieldCache.get(model);
  let all;
  if (useCache && hit && Date.now() - hit.at < FIELD_TTL) {
    all = hit.fields;
  } else {
    const j = await exec(model, 'fields_get', [], { attributes: ['type', 'string', 'required', 'readonly'] });
    if (j.error) throw vendorError(j, 'PROBE');
    all = j.result || {};
    _fieldCache.set(model, { at: Date.now(), fields: all });
  }
  const present = {};
  const missing = [];
  for (const f of fields) {
    if (all[f]) present[f] = { type: all[f].type, required: !!all[f].required, readonly: !!all[f].readonly };
    else missing.push(f);
  }
  return { ok: missing.length === 0, model, present, missing, fieldsTotal: Object.keys(all).length, ms: _lastMs };
}

/** 清缓存（改完配置 / 验收脚本用） */
export function clearProbeCache() { _fieldCache.clear(); }

/**
 * 动词 5：link —— 按关联字段反查链路
 * links: [{ field: 'opportunity_id', model: 'sale.order' }]
 */
export async function link({ model, id, links = [] }) {
  const out = [];
  for (const l of links) {
    try {
      const j = await exec(l.to || model, 'search_read', [[[l.field, '=', id]]], { fields: ['id', 'display_name'], limit: 20 });
      if (!j.error) out.push({ model: l.to || model, field: l.field, rows: j.result || [] });
    } catch { /* 单条链路失败不影响其余 */ }
  }
  return { links: out, ms: _lastMs };
}

/**
 * 动词 6：watch —— 轮询增量（Odoo 无 webhook，68 号事件源）
 * 返回 since 之后被改过的行，按 write_date 升序。
 */
export async function watch({ model, since, fields = ['id', 'write_date'], limit = 50 }) {
  const domain = since ? [['write_date', '>', since]] : [];
  const j = await exec(model, 'search_read', [domain], { fields, limit, order: 'write_date asc' });
  if (j.error) throw vendorError(j, 'WATCH');
  return { rows: j.result || [], ms: _lastMs, source: 'poll' };
}

/** 探活：不登录失败就抛，返回布尔与耗时（67 号 §五，只回布尔不泄露数据） */
export async function health() {
  const started = Date.now();
  try {
    const j = await rpc('common', 'version', []);
    if (!j.result) return { ok: false, ms: Date.now() - started };
    return { ok: true, ms: Date.now() - started, version: j.result.server_version || null };
  } catch {
    return { ok: false, ms: Date.now() - started };
  }
}

/** 上层需要时拿 envelope 用 */
export function toEnvelope(e) {
  const kind = e && e.vendorKind;
  if (kind === 'TIMEOUT') return fail('CONNECTOR_DOWN', { message: '业务底座响应超时' });
  return fail('ODOO_REJECTED');
}

export const _internal = { exec, rpc, resetLogin };
