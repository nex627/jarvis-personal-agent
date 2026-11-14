// HC-OWN ──────────────────────────────────────────────────────────────────
// 本平台新增文件。需求: CRM-ODOO-01（CRM 数据层整合到 Odoo）
// 用途: 引擎进程内直连 Odoo 的 JSON-RPC 访问层（读/写/批量）。
//   - 租户库路由：复用引擎 ALS 的 currentTenant()，映射到 erp_<tenant> 库名；
//     default 租户回落 ODOO_DB 环境变量（本地开发）。
//   - 会话缓存：每库一个 uid，401/AccessDenied 自动重登一次。
//   - 不经过 ai-odoo-tools（那是看板聚合服务），引擎自己是 Odoo 的第一公民客户端。
//   - JSON-2 影子通道：ODOO_RPC_MODE=json2 时切到 /json/2 + Bearer（改造点 C1~C5 见 docs/67），
//     默认 jsonrpc，上方原逻辑零改动；292 处调用方零改动。
// 安全：凭据只从环境变量读取（ODOO_PASSWORD / JSON-2 用 ODOO_API_KEY，
//   服务器上收敛在 /opt/waimao-odoo/.env），永不返回给前端、不落日志。
// ──────────────────────────────────────────────────────────────────────────
import fs from 'node:fs';
import { currentTenant } from '../tenant-context.js';
import { logger } from '../logger.js';

const ODOO_BASE = (process.env.ODOO_BASE_URL || 'http://127.0.0.1:8069').replace(/\/+$/, '');
const ODOO_DB_DEFAULT = process.env.ODOO_DB || 'erp_waimao';
const ODOO_USER = process.env.ODOO_USER || 'waimao_api';

/**
 * 密码解析：env 优先；否则读 /opt/waimao-odoo/.env（600，与工具服务同源）。
 * 🔴 不能只在模块加载时读一次——systemd 环境可能没注入，运行时兜底读文件。
 */
let _passwordCache: string | null = null;
function odooPassword(): string {
  if (_passwordCache !== null) return _passwordCache;
  if (process.env.ODOO_PASSWORD) {
    _passwordCache = process.env.ODOO_PASSWORD;
    return _passwordCache;
  }
  try {
    const env = fs.readFileSync('/opt/waimao-odoo/.env', 'utf8');
    // waimao 部署把口令存在 ODOO_MASTER_PASSWORD，两种键都认。
    const m =
      env.match(/^ODOO_PASSWORD\s*=\s*(\S+)/m) ||
      env.match(/^ODOO_MASTER_PASSWORD\s*=\s*(\S+)/m);
    _passwordCache = m ? m[1] : '';
  } catch {
    _passwordCache = '';
  }
  return _passwordCache;
}
const DB_RE = /^[a-z0-9_]{1,64}$/;

/** 租户 → Odoo 库名。erp_mingyang / erp_sanshi；default 走默认库（本地/单租户）。 */
export function odooDbForTenant(): string {
  let tenant: string | undefined;
  try {
    tenant = currentTenant();
  } catch {
    tenant = undefined;
  }
  if (!tenant || tenant === 'default') return ODOO_DB_DEFAULT;
  const db = `erp_${tenant}`;
  return DB_RE.test(db) ? db : ODOO_DB_DEFAULT;
}

interface JsonRpcError extends Error {
  odooName?: string;
}

async function rpc(db: string, service: string, method: string, args: unknown[]): Promise<unknown> {
  if (!odooPassword()) throw new Error('Odoo 未配置：缺少 ODOO_PASSWORD（见 /opt/workhub/.env）');
  let res: Response;
  try {
    res = await fetch(`${ODOO_BASE}/jsonrpc`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        method: 'call',
        params: { service, method, args },
        id: Date.now(),
      }),
      signal: AbortSignal.timeout(15000),
    });
  } catch (e) {
    throw new Error(`Odoo 连接失败：${ODOO_BASE} 不可达（${(e as Error).message}）`);
  }
  const body = (await res.json().catch(() => null)) as
    | { result?: unknown; error?: { data?: { name?: string; message?: string }; message?: string } }
    | null;
  if (!body) throw new Error(`Odoo ${res.status}：返回非 JSON`);
  if (body.error) {
    const d = body.error.data || {};
    const name = d.name || body.error.message || 'OdooError';
    const msg = (d.message || '').split('\n')[0];
    const err = new Error(`Odoo ${name}${msg ? ' — ' + msg : ''}`) as JsonRpcError;
    err.odooName = name;
    throw err;
  }
  return body.result;
}

const uids = new Map<string, number>();

async function login(db: string): Promise<number> {
  const uid = (await rpc(db, 'common', 'login', [db, ODOO_USER, odooPassword()])) as number;
  if (!uid) throw new Error(`Odoo 401：${ODOO_USER}@${db} 登录失败（账号/密码/库名）`);
  uids.set(db, uid);
  logger.info({ db }, '[odoo-client] logged in');
  return uid;
}

async function withUid<T>(fn: (db: string, uid: number) => Promise<T>): Promise<T> {
  const db = odooDbForTenant();
  let uid = uids.get(db);
  if (!uid) uid = await login(db);
  try {
    return await fn(db, uid);
  } catch (e) {
    const err = e as JsonRpcError;
    if (/AccessDenied|401|Session expired/i.test(err.message || '')) {
      uids.delete(db);
      const fresh = await login(db);
      return await fn(db, fresh);
    }
    throw e;
  }
}

/** execute_kw： Odoo ORM 万能调用。method ∈ search_read | create | write | unlink | read | fields_get … */
export async function odooCallKw<T = unknown>(
  model: string,
  method: string,
  args: unknown[] = [],
  kwargs: Record<string, unknown> = {},
): Promise<T> {
  // 影子开关默认关：不改 env 时走上方原 /jsonrpc 实现（docs/67 §六）。
  // 按模型灰度（docs/71 §六）：json2 仅对白名单模型生效，其余自动回落 jsonrpc。
  if (rpcModeFor(model) === 'json2') return (await json2Request(model, method, args, kwargs)) as T;
  return withUid(async (db, uid) => {
    return (await rpc(db, 'object', 'execute_kw', [
      db,
      uid,
      odooPassword(),
      model,
      method,
      args,
      kwargs,
    ])) as T;
  });
}

/** 批量：同模型一次 create/write 多条（Odoo 原生批量，少一次往返）。 */
export async function odooBatch(model: string, method: 'create' | 'write' | 'unlink', payload: unknown): Promise<unknown> {
  if (rpcModeFor(model) === 'json2') return json2Request(model, method, [payload], {});
  return withUid(async (db, uid) => {
    return rpc(db, 'object', 'execute_kw', [db, uid, odooPassword(), model, method, [payload]]);
  });
}

export function odooHealthy(): boolean {
  // 灰度模式下只要任一通道可用即视为健康（json2 用 key，回落通道用口令）。
  if (rpcMode() === 'json2') return Boolean(ODOO_BASE && (odooApiKey() || odooPassword()));
  return Boolean(odooPassword() && ODOO_BASE);
}

// ══════════════════════════════════════════════════════════════════════════
// JSON-2 影子通道（C1~C5）· 默认 ODOO_RPC_MODE=jsonrpc，本段不生效
// 方案 / 实测 / 拍板见 docs/67；线上核验见 docs/66 §六。改动只落本文件。
// ══════════════════════════════════════════════════════════════════════════

type Json2Body = Record<string, unknown>;
type Json2Adapter = (args: unknown[], kwargs: Record<string, unknown>) => Json2Body;

function rpcMode(): 'jsonrpc' | 'json2' {
  return process.env.ODOO_RPC_MODE === 'json2' ? 'json2' : 'jsonrpc';
}

// ── 按模型灰度（docs/71 §六）────────────────────────────────────────────────
// 背景：S3 实测受限账号（base.group_user + partner_manager）对 35 个模型里 15 个直接 403、
//   16 个只读，`201/287 = 70%` 调用点无法走 json2（docs/71 §三）。而给账号补齐权限会退化成
//   "销售+采购+库存+会计+CRM 全岗"（≈ 全权，与 docs/67 D2 冲突）。
// 方案：json2 只对 `ODOO_JSON2_MODELS` 白名单内的模型生效，其余模型自动回落 jsonrpc。
//   - 未设置 `ODOO_JSON2_MODELS`（或为 `*`）⇒ 行为与旧版完全一致（json2 全量），向后兼容。
//   - 白名单内模型走 key / json2；名单外仍走口令 / jsonrpc，292 处调用方零改动。
//   - 灰度扩缩只需改 env + 重启，不用改代码、不用回滚发布包。
let _json2ModelsCache: { raw: string; set: Set<string> | null } | null = null;

function json2ModelAllowlist(): Set<string> | null {
  const raw = (process.env.ODOO_JSON2_MODELS || '').trim();
  if (_json2ModelsCache && _json2ModelsCache.raw === raw) return _json2ModelsCache.set;
  let set: Set<string> | null;
  if (!raw || raw === '*') {
    set = null; // null = 不限模型（旧的 json2 全量行为）
  } else {
    set = new Set(
      raw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    );
  }
  _json2ModelsCache = { raw, set };
  return set;
}

/** 该模型是否应走 json2。总开关关闭 ⇒ 一律 jsonrpc。导出供本地回归断言（不参与运行时调用链）。 */
export function rpcModeFor(model: string): 'jsonrpc' | 'json2' {
  if (rpcMode() !== 'json2') return 'jsonrpc';
  const allow = json2ModelAllowlist();
  if (allow === null) return 'json2';
  return allow.has(model) ? 'json2' : 'jsonrpc';
}

/** 诊断用：返回当前灰度配置（不暴露 key）。供健康检查 / 日志排查。 */
export function json2GatingStatus(): { mode: 'jsonrpc' | 'json2'; allowlist: string[] | null } {
  const allow = json2ModelAllowlist();
  return { mode: rpcMode(), allowlist: allow ? [...allow].sort() : null };
}

// C1 凭据：env 优先 + 600 文件兜底，与 odooPassword() 同形态（docs/67 §4.1 / D4）
function readApiKeyFromFile(): string {
  try {
    const env = fs.readFileSync('/opt/waimao-odoo/.env', 'utf8');
    return (env.match(/^ODOO_API_KEY\s*=\s*(\S+)/m) || [])[1] || '';
  } catch {
    return '';
  }
}

let _apiKeyCache: string | null = null;
function odooApiKey(): string {
  if (_apiKeyCache === null) _apiKeyCache = process.env.ODOO_API_KEY || readApiKeyFromFile();
  return _apiKeyCache;
}

/** 401 时只重读凭据文件一次：轮换落点以文件为准，避免重启进程（docs/67 §4.3） */
function refreshApiKey(): string {
  _apiKeyCache = readApiKeyFromFile() || process.env.ODOO_API_KEY || '';
  return _apiKeyCache;
}

function compact(obj: Json2Body): Json2Body {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined));
}

// C4 参数适配表：具名 kwargs 必须逐方法实测登记，勿按源码猜参数名（docs/67 §五）
// 只登记 docs/67 §5.1/§5.2 实测过的方法；name_get 在 Odoo 19 已移除，禁止使用。
// F7（docs/69 §四）补登：read_group / web_read_group / name_search / check_access_rights /
//   get_metadata / message_subscribe / message_unsubscribe / toggle_active —— 本地 Odoo 19 实测
//   json2 模式 200 且与 jsonrpc 等价；参数名取自 inspect.signature 真实签名（E3 不靠猜）。
//   下列白名单方法**故意不登记**（保持 fail-fast，比透传 403/404 更干净）：
//   · search_fetch / fetch —— Odoo 标记为 private，json2 返回 403、jsonrpc 报“Private methods”，两通道都调不通；
//   · archive / unarchive —— 不是 Odoo ORM 方法（json2 404 / jsonrpc “method does not exist”）。
const MODEL_ADAPTERS: Record<string, Json2Adapter> = {
  search_read: ([domain, fields, offset, limit, order], kw) =>
    compact({ domain: domain ?? [], fields, offset, limit, order, ...kw }),
  search: ([domain, offset, limit, order], kw) => compact({ domain: domain ?? [], offset, limit, order, ...kw }),
  search_count: ([domain], kw) => compact({ domain: domain ?? [], ...kw }),
  fields_get: ([allfields, attributes], kw) => compact({ allfields, attributes, ...kw }),
  default_get: ([fields], kw) => compact({ fields: fields ?? [], ...kw }),
  create: ([vals], kw) => ({ vals_list: Array.isArray(vals) ? vals : [vals], ...kw }),
  // ── F7 补登（@api.model，不需要 ids；参数名=真实签名，见上注释）──
  read_group: ([domain, fields, groupby, offset, limit, orderby, lazy], kw) =>
    compact({ domain: domain ?? [], fields, groupby, offset, limit, orderby, lazy, ...kw }),
  web_read_group: ([domain, groupby, aggregates, limit, offset, order], kw) =>
    compact({ domain: domain ?? [], groupby, aggregates, limit, offset, order, ...kw }),
  name_search: ([name, domain, operator, limit], kw) =>
    compact({ name: name ?? '', domain: domain ?? [], operator, limit, ...kw }),
  check_access_rights: ([operation, raise_exception], kw) =>
    compact({ operation, raise_exception, ...kw }),
};

// recordset 方法：args[0] 提到 ids 特殊参数，其余具名参数来自 args[1] 或调用方 kwargs
const RECORDSET_ADAPTERS: Record<string, (rest: unknown[], kw: Record<string, unknown>) => Json2Body> = {
  read: ([fields], kw) => compact({ fields, ...kw }),
  write: ([vals], kw) => ({ vals: vals ?? {}, ...kw }),
  unlink: (_rest, kw) => ({ ...kw }),
  message_post: (_rest, kw) => ({ ...kw }),
  // ── F7 补登（recordset：ids 由 buildJson2Body 提到顶层；参数名=真实签名）──
  get_metadata: (_rest, kw) => ({ ...kw }),
  message_subscribe: ([partner_ids, subtype_ids], kw) => compact({ partner_ids, subtype_ids, ...kw }),
  message_unsubscribe: ([partner_ids], kw) => compact({ partner_ids, ...kw }),
  toggle_active: (_rest, kw) => ({ ...kw }),
};

/** 与 recordset 同形但数量不定的动作方法：统一 ids + kwargs，逐个确认目标模型存在（docs/67 §5.2） */
function isRecordsetAction(method: string): boolean {
  return /^(action_|button_)/.test(method) || method === 'copy' || method === 'exists';
}

/**
 * C4：把位置 args 翻成 JSON-2 具名 kwargs。未知方法 fail-fast，禁止静默转发（docs/67 D5 / E3）。
 * 导出供 S1 回归脚本对真实实现做逐方法断言（不参与运行时调用链）。
 */
export function buildJson2Body(
  model: string,
  method: string,
  args: unknown[] = [],
  kwargs: Record<string, unknown> = {},
): Json2Body {
  const kw = kwargs || {};
  if (method === 'name_get') {
    throw new Error(`[odoo-client] JSON-2 不支持 ${model}.name_get（Odoo 19 已移除，见 docs/67 §5.1）`);
  }
  if (MODEL_ADAPTERS[method]) return MODEL_ADAPTERS[method](args, kw);

  const ids = args[0];
  if (!Array.isArray(ids)) {
    throw new Error(
      `[odoo-client] JSON-2 未登记方法 ${model}.${method}（见 docs/67 §5.2；未知方法 fail-fast，请切回 ODOO_RPC_MODE=jsonrpc）`,
    );
  }
  const rest = args.slice(1);
  const adapter = RECORDSET_ADAPTERS[method];
  if (adapter) return { ids, ...adapter(rest, kw) };
  if (isRecordsetAction(method)) return { ids, ...kw };
  throw new Error(
    `[odoo-client] JSON-2 未登记方法 ${model}.${method}（见 docs/67 §5.2；未知方法 fail-fast，请切回 ODOO_RPC_MODE=jsonrpc）`,
  );
}

interface Json2Response {
  ok: boolean;
  status: number;
  json: { name?: string; message?: string } & Record<string, unknown>;
}

async function json2Fetch(model: string, method: string, body: Json2Body, key: string): Promise<Json2Response> {
  // C3 库选择：第一天就取 odooDbForTenant()，为 erp_<tenant> 分库留口（docs/67 D6）
  let res: Response;
  try {
    res = await fetch(`${ODOO_BASE}/json/2/${encodeURIComponent(model)}/${encodeURIComponent(method)}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${key}`,
        'X-odoo-database': odooDbForTenant(),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });
  } catch (e) {
    throw new Error(`Odoo 连接失败：${ODOO_BASE} 不可达（${(e as Error).message}）`);
  }
  const parsed = (await res.json().catch(() => null)) as Json2Response['json'] | null;
  return { ok: res.ok, status: res.status, json: parsed || {} };
}

async function json2Request(
  model: string,
  method: string,
  args: unknown[] = [],
  kwargs: Record<string, unknown> = {},
): Promise<unknown> {
  const body = buildJson2Body(model, method, args, kwargs);
  let key = odooApiKey();
  if (!key) throw new Error('Odoo 未配置：缺少 ODOO_API_KEY（见 docs/67 §4.1）');
  let r = await json2Fetch(model, method, body, key);

  // C1/C2：401 = 换 key 重试一次 + 告警；无新 key 则快速失败，绝不沿用旧重登语义（docs/67 F3 / V9）
  if (r.status === 401) {
    const fresh = refreshApiKey();
    if (fresh && fresh !== key) {
      logger.warn({ model, method }, '[odoo-client] JSON-2 401，凭据文件已换新 key，重试一次');
      r = await json2Fetch(model, method, body, fresh);
    } else {
      logger.error({ model, method }, '[odoo-client] JSON-2 401，凭据文件无新 key，快速失败');
    }
  }

  // C2 错误映射：读 HTTP status + {name,message}，保持 odooName / "Odoo <name>" 形状供 classifyError 消费
  if (!r.ok) {
    const name = String(r.json.name || `HTTP${r.status}`);
    let msg = String(r.json.message || '').split('\n')[0];
    // 模型不存在：JSON-2 报 "the model 'x' does not exist"，旧通道报 "Object x doesn't exist"。
    // 不归一会让 classifyError 按 "does not exist" 误判成 missing_field，AI 会去查字段而非模型目录（S1 实测）。
    const mm = /the model ['"]([^'"]+)['"] does not exist/i.exec(msg);
    if (mm) msg = `Object ${mm[1]} doesn't exist`;
    const err = new Error(`Odoo ${name}${msg ? ' — ' + msg : ''}`) as JsonRpcError;
    err.odooName = name;
    throw err;
  }

  // C4 返回值逆变换：JSON-2 的 create 返回 [id]，旧通道返回标量 id；292 处调用方均按 number 消费
  if (method === 'create' && Array.isArray(r.json) && !Array.isArray(args[0])) {
    return (r.json as unknown[])[0];
  }
  return r.json;
}
