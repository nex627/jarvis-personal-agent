/**
 * 通用智能应用工厂 · 后端核心（docs/weave/64 号契约 · 67 号 W2 接入基线）
 *
 * 职责：
 *   1. 配方仓库：从 recipes/*.json 读 canonical 视图配方（*.manifest.json 不是配方）
 *   2. R1 门禁：配方里绝不出现厂商模型名 / 字段名（只允许在 connectors/<vendor>/**）
 *   3. R2 四方对账：配方 ⇄ connector ⇄ manifest 静态一致；运行时再用 probe 核对底座真字段
 *   4. 取数：任何 appKey 只要有配方 + 映射即可出数，不写新代码
 *   5. 写回：双白名单 → 取值校验 → 归属反查 → 乐观锁 → 写底座 → 回读 → 审计
 *
 * 边界（W2 之后）：
 *   - 本文件**不认识任何厂商**：所有底座交互都走 connectors 的六动词
 *     （search / read / write / probe / link / watch）。
 *   - 认证、限流、幂等键解析在路由层；这里只做「参数 → 结果」。
 *   - 审计只经 audit.mjs，不许自己拼 JSON 写文件（67 号 §一）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fail, traceId as newTrace } from './errors.mjs';
import * as audit from './audit.mjs';
import * as circuit from './circuit.mjs';
import * as ratelimit from './ratelimit.mjs';
import * as idem from './idem.mjs';
import * as perm from './perm.mjs';
import * as identity from './identity.mjs';
import * as orgScope from './orgScope.mjs';
import { getProvider, DEFAULT_VENDOR } from './connectors/index.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RECIPES_DIR = path.join(ROOT, 'recipes');
const CONNECTORS_DIR = path.join(ROOT, 'base-server/connectors');

/** 健康检查缓存（67 号 §五：30s，避免刷页面把底座打满） */
const HEALTH_TTL_MS = Number(process.env.HEALTH_TTL_MS ?? 30_000);
/** 写请求是否强制带 rev（67 号 §12.2：W3 收口起默认开，`REV_REQUIRED=0` 才关）
 *  默认开而不是默认关：默认关意味着"忘了配就是没防线"，且本地/线上行为不一致。 */
const REV_REQUIRED = process.env.REV_REQUIRED !== '0';

/** R1：canonical 配方里禁止出现的厂商痕迹 */
const VENDOR_MODEL = /\b[a-z_]+\.[a-z_]+\b/; // 形如 crm.lead / sale.order
const VENDOR_FIELD = /\b(stage_id|partner_id|user_id|expected_revenue|amount_total|date_deadline|create_uid|write_uid|res_partner|crm_lead|sale_order)\b/;

const MF_SUFFIX = '.manifest.json';
const POLICY_SUFFIX = '.policy.json';

// ══════════════════════════════════════════════════════════════════════════
// 配方 / 映射 / 声明
// ══════════════════════════════════════════════════════════════════════════

/** 读所有配方（canonical），按 id 索引。manifest 文件不是配方，必须跳过。 */
export function listRecipes() {
  if (!fs.existsSync(RECIPES_DIR)) return {};
  const out = {};
  for (const f of fs.readdirSync(RECIPES_DIR)) {
    if (!f.endsWith('.json') || f.endsWith(MF_SUFFIX) || f.endsWith(POLICY_SUFFIX)) continue;
    try {
      const recipe = JSON.parse(fs.readFileSync(path.join(RECIPES_DIR, f), 'utf8'));
      if (recipe && recipe.id) out[recipe.id] = recipe;
    } catch (e) {
      console.error(`[factory] 配方 ${f} 解析失败: ${e.message}`);
    }
  }
  return out;
}

/** 应用声明（67 号 §四）。缺失时返回 null，由 checkR2 判为不一致。 */
export function loadManifest(appKey) {
  const p = path.join(RECIPES_DIR, `${appKey}${MF_SUFFIX}`);
  if (!fs.existsSync(p)) return null;
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch (e) {
    console.error(`[factory] manifest ${appKey} 解析失败: ${e.message}`);
    return null;
  }
}

/**
 * 加载某 app 的厂商映射（厂商痕迹唯一允许出现的地方）。
 * 厂商从 manifest.connector 取，缺省 odoo —— 这是「换厂商只换一个字段」的落点。
 */
export function loadConnector(appKey) {
  const mf = loadManifest(appKey);
  const vendor = (mf && mf.connector) || DEFAULT_VENDOR;
  const p = path.join(CONNECTORS_DIR, vendor, `${appKey}.json`);
  if (!fs.existsSync(p)) return null;
  try {
    const conn = JSON.parse(fs.readFileSync(p, 'utf8'));
    conn.vendor = conn.vendor || vendor;
    return conn;
  } catch (e) {
    console.error(`[factory] connector ${vendor}/${appKey} 解析失败: ${e.message}`);
    return null;
  }
}

/**
 * 多视图配方（docs/103）：connector 的 `views` 段让一个配方读多个 Odoo 模型
 * （库存=台账+单据、财务=发票+收付款）。两个聚合工具：
 *
 *   mergeSpec(conn)   把顶层 + 所有视图的映射并成一份"自检视角"，供 checkR2 / manifest / scope 自检用
 *   resolveSpec(conn, view)  按 view 参数选中单个视图，供取数/写回/新建运行期用
 *
 * 无 views 段的配方（crm/sale/product/purchase）：两者都返回顶层 conn 本身，行为零变化。
 * 顶层 conn 自身也保留一份完整映射（多视图配方里等于默认视图），这样老调用方不传 view 也能工作。
 */
function viewSpecs(conn) {
  if (!conn || !conn.views || typeof conn.views !== 'object') return [];
  return Object.entries(conn.views).map(([key, v]) => ({ key, spec: v }));
}

/** 静态自检视角：所有视图的字段/写/建映射并集，models/stages 也并起来 */
export function mergeSpec(conn) {
  const specs = viewSpecs(conn).map((x) => x.spec);
  if (!specs.length) return conn;
  const merged = { ...conn };
  const fields = { ...(conn.fields || {}) };
  const write = { ...(conn.write || {}) };
  let createFields = { ...((conn.create && conn.create.fields) || {}) };
  let createDefaults = { ...((conn.create && conn.create.defaults) || {}) };
  const stages = [...(conn.stages || [])];
  const stageKeys = new Set(stages.map((s) => s.key));
  for (const s of specs) {
    Object.assign(fields, s.fields || {});
    Object.assign(write, s.write || {});
    Object.assign(createFields, (s.create && s.create.fields) || {});
    Object.assign(createDefaults, (s.create && s.create.defaults) || {});
    for (const st of s.stages || []) if (!stageKeys.has(st.key)) { stageKeys.add(st.key); stages.push(st); }
  }
  merged.fields = fields;
  merged.write = write;
  if (Object.keys(createFields).length) merged.create = { fields: createFields, defaults: createDefaults };
  if (stages.length) merged.stages = stages;
  return merged;
}

/** 运行期视角：选中一个视图 spec；view 缺失/非法时回落到顶层 conn（默认视图） */
export function resolveSpec(conn, view) {
  const specs = viewSpecs(conn);
  if (!specs.length) return { spec: conn, view: null };
  const hit = view ? specs.find((x) => x.key === view) : null;
  if (hit) return { spec: { ...conn, ...hit.spec }, view: hit.key };
  return { spec: conn, view: null };
}

/** R1 静态门禁：返回违规项数组，空的表示通过
 *  只扫「字段声明 + 视图字段引用 + 导航 key」——能力名(caps)与 meta 描述允许带点/厂商词，
 *  否则 biz.crm.read 这类 canonical 能力名会误报。 */
export function checkR1(recipe) {
  const violations = [];
  const scoped = {
    fields: recipe.fields || [],
    views: recipe.views || {},
    navKeys: (recipe.nav || []).flatMap((g) => (g.items || []).map((i) => i.key)),
  };
  const text = JSON.stringify(scoped);
  if (VENDOR_MODEL.test(text)) violations.push('配方字段/视图含 Odoo 模型名（形如 crm.lead），违反 R1');
  if (VENDOR_FIELD.test(text)) violations.push('配方字段/视图含 Odoo 厂商字段名（如 stage_id/expected_revenue），违反 R1');
  if (!recipe.id || !recipe.meta || !recipe.nav || !recipe.views) violations.push('配方缺必填段（id/meta/nav/views）');
  const fields = (recipe.fields || []).map((f) => f.key);
  for (const [viewKey, view] of Object.entries(recipe.views || {})) {
    if (view.type === 'chat') continue;
    for (const f of view.fields || []) {
      if (!fields.includes(f)) violations.push(`视图 ${viewKey} 引用未声明字段 ${f}`);
    }
  }
  return violations;
}

/**
 * R2 静态对账（67 号 §12.10）：配方 ⇄ connector ⇄ manifest 三方必须自洽。
 * 这类错误是配置错误，启动时就该炸，不能等到用户点保存。
 */
export function checkR2(appKey) {
  const issues = [];
  const recipe = listRecipes()[appKey];
  const conn = loadConnector(appKey);
  const mf = loadManifest(appKey);

  if (!recipe) issues.push(`配方缺失：recipes/${appKey}.json`);
  if (!conn) issues.push(`connector 映射缺失（base-server/connectors/*/${appKey}.json）`);
  if (!mf) issues.push(`manifest 缺失：recipes/${appKey}${MF_SUFFIX}`);
  if (!recipe || !conn || !mf) return { ok: false, appKey, issues };

  const vendor = mf.connector || conn.vendor || DEFAULT_VENDOR;
  if (conn.vendor && vendor !== conn.vendor) {
    issues.push(`manifest.connector=${vendor} 与 connector.vendor=${conn.vendor} 不一致`);
  }
  if (!getProvider(vendor)) issues.push(`厂商 ${vendor} 未在 connectors/index.mjs 登记`);

  // 多视图配方用合并视角对账：顶层 + 各视图的映射并集（docs/103 §三.2 第 4 点）
  const mg = mergeSpec(conn);
  const models = (mf.needs && mf.needs.odooModels) || [];
  // 每个视图的 model 都要在 manifest 里声明（否则 probe / 授权说明会漏模型）
  const allModels = [...new Set([conn.model, ...viewSpecs(conn).map((x) => x.spec.model)].filter(Boolean))];
  if (!conn.model) issues.push('connector 缺 model');
  for (const m of allModels) {
    if (!models.includes(m)) issues.push(`manifest.needs.odooModels 缺 ${m}`);
  }

  // manifest 声明的底座字段必须是 connector 真实读取的 path（否则管理员看到的授权说明是假的）。
  // write_date 是工厂固定读取的 rev 来源，不属于 connector 映射，单独放行。
  // path 要看所有 spec 的并集：多视图里同一 canonical key 可能映到不同底座字段
  // （财务 amount：发票=amount_total / 收付款=amount），按 key 合并会丢掉其中一个。
  const paths = new Set(['write_date']);
  const specsForPaths = [conn, ...viewSpecs(conn).map((x) => x.spec)];
  for (const s of specsForPaths) {
    for (const m of Object.values(s.fields || {})) paths.add(m.path);
    for (const m of Object.values(s.write || {})) if (m.path) paths.add(m.path);
  }
  for (const f of (mf.needs && mf.needs.fields) || []) {
    if (!paths.has(f)) issues.push(`manifest 声明字段 ${f} 不在 connector 映射里`);
  }
  // 配方每个字段都要有映射（跨视图并集），否则页面会渲染一列空白
  for (const f of recipe.fields || []) {
    if (!mg.fields || !mg.fields[f.key]) issues.push(`配方字段 ${f.key} 缺 connector 映射`);
  }
  // 可写字段必须有写映射且阶段要有 reverse，否则保存必然失败
  const writeMap = mg.write || {};
  for (const f of recipe.fields || []) {
    if (f.writable && !writeMap[f.key]) issues.push(`配方字段 ${f.key} 标了 writable 但 connector.write 没有映射`);
  }
  // 阶段 reverse：逐 spec 对账。多视图各有自己的阶段集（发票 3 态 / 收付款 5 态），
  // 必须用「该视图声明的 stages，缺省回落到配方 stages」去核对该视图 write 的 reverse。
  // 用全局并集会误判——发票视图不可能有 paid 的 reverse。
  const specsForStages = viewSpecs(conn).length
    ? [{ key: 'top', spec: conn }, ...viewSpecs(conn)]
    : [{ key: 'top', spec: conn }];
  for (const { key: sk, spec: one } of specsForStages) {
    const wm = one.write || {};
    const stagesHere = (one.stages && one.stages.length ? one.stages : recipe.stages || []);
    const keys = new Set(stagesHere.map((s) => (typeof s === 'string' ? s : s.key)));
    for (const [canon, sp] of Object.entries(wm)) {
      if (sp.type !== 'stage') continue;
      const rev = sp.reverse || {};
      for (const k of keys) {
        if (rev[k] == null) issues.push(`[${sk}] 阶段 ${canon}.${k} 缺 reverse 映射（推阶段会失败）`);
      }
    }
  }
  return { ok: issues.length === 0, appKey, issues };
}

/** 装配自检：所有配方过 R1 + 有 connector + R2 三方对账 + 策略（R-P1~R-P6）合法 */
export function selfCheck() {
  const recipes = listRecipes();
  // 策略自检由 perm 负责（对象级动作是它的事），这里只负责把配方/映射喂进去与汇总。
  // 多视图配方喂 mergeSpec 后的合并映射：perm 的 advance/create 静态检查读 conn.write/create，
  // 视图级映射散在各 views 里，不合并会被误判成"没有 stage 映射"。
  const policies = new Map(perm.selfCheck({
    listRecipes,
    loadConnector: (k) => mergeSpec(loadConnector(k)),
  }).map((p) => [p.app, p]));
  return Object.keys(recipes).map((id) => {
    const viol = checkR1(recipes[id]);
    const r2 = checkR2(id);
    const pol = policies.get(id) || { ok: false, issues: ['策略未参与自检'] };
    // 组织隔离自检（73 号）：接了业务数据却不声明 company 字段 = 天生无法隔离。
    // 这条不能留到运行期再判 —— 那时候数据已经串过了。
    // 多视图配方：逐视图检查，每个视图都必须声明 company.field（docs/103 §四）。
    const conn = loadConnector(id);
    let isoIssues = [];
    if (conn) {
      const vs = viewSpecs(conn);
      if (vs.length) {
        for (const { key, spec } of vs) {
          for (const msg of orgScope.validateConnector(`${id}.${key}`, spec)) isoIssues.push(msg);
        }
      } else {
        isoIssues = orgScope.validateConnector(id, conn);
      }
    }
    return {
      id,
      r1: viol.length ? viol : 'PASS',
      connector: !!conn,
      manifest: !!loadManifest(id),
      r2: r2.ok ? 'PASS' : r2.issues,
      policy: pol.ok ? 'PASS' : pol.issues,
      iso: isoIssues.length ? isoIssues : 'PASS',
    };
  });
}

// ══════════════════════════════════════════════════════════════════════════
// 取数：connector 六动词 + 熔断 + 审计 + 限流 + 分页/搜索/截断
// ══════════════════════════════════════════════════════════════════════════

/** 打底座前先过熔断；失败记熔断并收敛成 envelope（绝不把厂商原文透给前端） */
async function callVendor(fn, ctx = {}) {
  const traceId = ctx.traceId || null;
  const g = circuit.guard('odoo');
  if (g.open) {
    return {
      error: fail('CONNECTOR_DOWN', {
        traceId,
        message: `业务底座连接异常（已熔断，约 ${Math.max(1, Math.ceil(g.retryAfterMs / 1000))} 秒后重试）`,
        extra: { retry_after: Math.max(1, Math.ceil(g.retryAfterMs / 1000)) },
      }),
    };
  }
  try {
    const data = await fn();
    circuit.recordSuccess('odoo');
    return { data };
  } catch (e) {
    circuit.recordFailure('odoo', e && e.message);
    // 完整信息只进服务端日志，带 trace_id 便于对照（67 号 §七）
    console.error(`[factory] trace=${traceId || '-'} ${ctx.where || 'vendor'} 失败: ${(e && (e.vendorDetail || e.message)) || e}`);
    const rejected = e && e.vendorKind === 'REJECTED';
    const code = rejected ? 'ODOO_REJECTED' : 'CONNECTOR_DOWN';
    return { error: fail(code, { traceId }) };
  }
}

/** m2o 字段统一拆成 [id, name] / false / 标量三种形态 */
/**
 * 多对一 / 多对多取值 → 显示名。
 *   m2o: [id, '名称']        → '名称'
 *   m2m: [[id,'A'], [id,'B']] → 'A、B'（任务执行人是 m2m，不处理会渲染成 [object Object]）
 *   空:  false / [] / null    → null
 */
const m2oName = (v) => {
  if (!Array.isArray(v) || !v.length) return null;
  if (Array.isArray(v[0])) {
    const names = v.map((x) => (Array.isArray(x) ? x[1] : null)).filter(Boolean);
    return names.length ? names.join('、') : null;
  }
  return v.length > 1 ? v[1] : null;
};
const m2oId = (v) => (Array.isArray(v) ? v[0] : (v === false ? null : v));

/** 底座行 → canonical 行（含 rev，乐观锁靠它） */
/**
 * 多对多显示名补全。
 *
 * Odoo 的 search_read 对 m2m 只返回 id 数组（`user_ids: [5, 2]`），拿去做 m2oName 会得到 "2"。
 * 这里按 connector 里声明的 `m2m: true` + `comodel` 批量读一次名称，把 raw 换成
 * `[[5,'张三'],[2,'李四']]`，再交给 mapRow 的 m2oName 拼成「张三、李四」。
 * 未声明 m2m 的配方走原路径，一条 RPC 都不多。
 */
async function hydrateM2M(provider, spec, rows, traceId) {
  const m2m = Object.values(spec.fields || {}).filter((m) => m.m2m && m.comodel);
  if (!m2m.length) return;
  for (const m of m2m) {
    const ids = [
      ...new Set(rows.flatMap((r) => (Array.isArray(r[m.path]) ? r[m.path] : []))),
    ].filter((x) => typeof x === 'number');
    if (!ids.length) continue;
    const res = await callVendor(
      () => provider.read({ model: m.comodel, ids, fields: ['id', 'display_name'] }),
      { traceId, where: 'm2m' },
    );
    if (res.error || !res.data) continue;
    const byId = new Map((res.data.rows || []).map((x) => [x.id, x.display_name || `#${x.id}`]));
    for (const r of rows) {
      if (Array.isArray(r[m.path])) r[m.path] = r[m.path].map((id) => [id, byId.get(id) || `#${id}`]);
    }
  }
}

function mapRow(recipe, conn, row) {
  const stageLabels = Object.fromEntries((recipe.stages || []).map((s) => [s.key, s.label]));
  const item = { id: `${conn.vendor || 'odoo'}:${conn.model}:${row.id}` };
  for (const [canon, m] of Object.entries(conn.fields || {})) {
    const raw = row[m.path];
    if (m.type === 'stage') {
      // 无阶段（Odoo 里很多历史任务 stage_id 为空）要输出 null，让列显示空，
      // 而不是 {key:'false'}——那样页面上会直接出现 "false"/"null" 字样。
      if (raw === false || raw === null || raw === '' || (Array.isArray(raw) && !raw.length)) {
        item[canon] = null;
        continue;
      }
      // 阶段映射先按 id 再按名称：状态类字段（如 stock.picking.state）raw 就是字符串，
      // 按 id 即按值；而 m2o 阶段（project.task.stage_id）的 id 在不同库里不一样
      // （本地 New=1、测试服也可能是别的 id），只有名称是稳定的，所以名称兜底是必需的。
      const byId = m.map ? m.map[String(m2oId(raw))] : undefined;
      const byName = m.map ? m.map[m2oName(raw)] : undefined;
      const key = byId || byName || String(m2oId(raw));
      item[canon] = { key, label: stageLabels[key] || m2oName(raw) || key };
    } else if (m.type === 'person' || m.m2o) {
      item[canon] = m2oName(raw) || (raw ? String(raw) : null);
    } else if (m.type === 'money' || m.type === 'percent' || m.type === 'date') {
      item[canon] = (raw === false || raw === '' || raw == null) ? null : raw;
    } else {
      item[canon] = raw === false ? null : (raw ?? null);
    }
  }
  // rev = 底座 write_date 原样字符串（67 号 §三：不做时区转换，避免假冲突）
  item.rev = row.write_date || null;
  return item;
}

/** 按配方聚合漏斗（通用，按 stage 分组 + measure 求和） */
export function buildFunnel(recipe, items) {
  const funnelView = recipe.views && recipe.views.funnel;
  if (!funnelView) return null;
  const groupBy = funnelView.groupBy;
  const measure = funnelView.measure;
  const labels = Object.fromEntries((recipe.stages || []).map((s) => [s.key, s.label]));
  const buckets = {};
  for (const it of items) {
    const g = it[groupBy];
    const key = typeof g === 'object' && g ? g.key : String(g ?? 'unknown');
    if (!buckets[key]) buckets[key] = { key, label: labels[key] || (typeof g === 'object' && g ? g.label : null) || key, count: 0, amount: 0 };
    buckets[key].count += 1;
    buckets[key].amount += Number(it[measure] || 0);
  }
  const list = Object.values(buckets);
  // 按阶段分组：沿用配方 stages 的固定顺序（阶段有业务流程含义，不能按数量排）。
  if ((recipe.stages || []).length) {
    return (recipe.stages).map((s) => buckets[s.key] || { key: s.key, label: s.label, count: 0, amount: 0 });
  }
  // 非阶段分组（如产品按分类）：没有固定顺序，按度量值降序取全部分桶。
  return list.sort((a, b) => b.amount - a.amount || b.count - a.count);
}

/**
 * q → 底座 domain（67 号 §12.3）。
 * 只在配方 searchable 且有映射的字段上做 ilike，多字段之间 OR，最多 5 个。
 */
function buildQDomain(recipe, conn, q) {
  const keys = (recipe.fields || [])
    .filter((f) => f.searchable && conn.fields && conn.fields[f.key])
    .slice(0, 5);
  if (!keys.length) return { domain: [], usable: false };
  const conds = keys.map((f) => [conn.fields[f.key].path, 'ilike', q]);
  const ors = new Array(conds.length - 1).fill('|');
  return { domain: [...ors, ...conds], usable: true };
}

const capOf = (recipe, kind) => `biz.${recipe.id}.${kind}`;
const corrOf = (appKey, id) => `${appKey}:${id}`;

/** 主入口：给定 appKey 返回 { ok, recipe, items, funnel, meta, source } */
export async function appData(appKey, opt = {}) {
  const traceId = opt.traceId || newTrace();
  const t0 = Date.now();
  const user = opt.user || {};

  const recipe = listRecipes()[appKey];
  if (!recipe) return fail('NO_RECIPE', { traceId, extra: { appKey } });
  const r1 = checkR1(recipe);
  if (r1.length) return fail('R1_VIOLATION', { traceId, extra: { violations: r1 } });
  const conn = loadConnector(appKey);
  if (!conn) return fail('NO_CONNECTOR', { traceId, extra: { appKey } });
  // 多视图配方：按 ?view= 选中实际要读的模型 spec（docs/103 §三.2）。
  // 非法 view 回落默认视图并在 meta.view 标注，前端可据此对齐。
  const { spec, view } = resolveSpec(conn, opt.view);
  const provider = getProvider(conn.vendor || DEFAULT_VENDOR);
  if (!provider) return fail('NO_CONNECTOR', { traceId, extra: { vendor: conn.vendor } });

  // ── 权限：读也鉴权（66 号 §四）。这里只判一次，写回走同一套 ─────────────
  // 失败关闭：无角色 NO_ROLE、缺动作 NO_CAP、self 未对上身份 ODOO_UNBOUND，
  // 三者都不退化成"返回空列表"（§14.5）。
  const subject = await perm.resolveSubject(user, appKey, { traceId });
  if (subject.error) return subject;
  if (!perm.can(subject, `${subject.objectKey}.read`)) {
    perm.denied({ user, appKey, cap: `${subject.objectKey}.read`, code: 'NO_CAP', traceId, meta: { action: 'read', scope: subject.scope } });
    return fail('NO_CAP', { traceId, extra: { action: 'read' } });
  }
  const scoped = perm.scopeDomain(subject, spec, traceId);
  if (scoped.error) return scoped.error;

  // ── 组织隔离：与权限**分开算**，且排在 baseDomain 最前（73 号 §3.2）──────
  // 它不接受 permDomain 的任何放宽（授了 all 也看不见别家公司），
  // 也不进 app_scope_overrides —— 那本账记的是"谁能看多宽"，不是"这数据属于谁"。
  const iso = orgScope.isoDomain(user.org_id, spec, traceId);
  if (iso.error) return iso.error;
  const isoDomainArr = iso.domain || [];

  // 限流：单用户读（键带 org+app，避免 A 应用吃掉 B 应用的额度）
  const rl = ratelimit.hit(`read:${user.org_id || 'org'}:${user.user_id || 'anon'}:${appKey}`, ratelimit.LIMITS.userReadPerMin);
  if (!rl.ok) {
    audit.auditDeny({ user, app: appKey, cap: capOf(recipe, 'read'), code: 'RATE_LIMITED', traceId });
    return fail('RATE_LIMITED', { traceId, extra: { retry_after: rl.retryAfterSec } });
  }

  const isExport = !!opt.exportMode;
  const maxRows = isExport ? ratelimit.LIMITS.maxExportRows : ratelimit.LIMITS.maxListRows;
  const wanted = Number(opt.limit) > 0 ? Math.floor(Number(opt.limit)) : (isExport ? ratelimit.LIMITS.maxExportRows : ratelimit.LIMITS.defaultListRows);
  const limit = Math.max(1, Math.min(wanted, maxRows)); // 超上限夹住，不报错（meta.limit 回真实值）
  const offset = Math.max(0, Math.floor(Number(opt.offset) || 0));
  const q = typeof opt.q === 'string' ? opt.q.trim().slice(0, 100) : '';

  // 行过滤放在最前：它定义"能看到哪些行"，connector 的 domain 是"这个应用该看哪些行"，
  // q 是"在这一页里找什么"。三者顺序不改变语义，但把权限条件放前面便于审计阅读。
  // isoDomainArr 必须在最前：它是唯一一段任何角色都绕不过去的条件（73 号 §3.2），
  // 一旦有人给 permDomain 加"空数组即不过滤"的优化，它不能被一起抹掉。
  const baseDomain = [...isoDomainArr, ...(scoped.domain || []), ...(spec.domain || [])];
  let qInfo = { usable: true, q };
  if (q) {
    const built = buildQDomain(recipe, spec, q);
    baseDomain.push(...built.domain);
    qInfo = { usable: built.usable, q };
  }

  // ── 阶段导航（64 号配方 `navStages`）──────────────────────────────────
  // 侧栏要按「跟进阶段」分组，且每项带条数（参照主站 CRM 的信息架构）。
  // 阶段 id 反查复用写回那张 reverse 映射表，不另造一套；不认识的 key 直接拒，
  // 避免前端传个拼错的 stage 就"静默返回全部"（那样用户会以为这档有这么多）。
  // 视图可自带 stages（发票 3 态 / 收付款 5 态），覆盖配方 stages；阶段写映射也取当前视图 spec。
  const activeStages = (spec.stages && spec.stages.length) ? spec.stages : (recipe.stages || []);
  const stageRec = (recipe.fields || []).find((f) => f.type === 'stage');
  const stageSpec = stageRec ? (spec.write || {})[stageRec.key] : null;
  let stageFilter = null;
  if (opt.stage && stageSpec) {
    const odooId = (stageSpec.reverse || {})[String(opt.stage)];
    if (odooId == null) {
      return fail('INVALID_VALUE', {
        traceId,
        extra: { field: stageRec.key, allowed: Object.keys(stageSpec.reverse || {}) },
      });
    }
    stageFilter = odooId;
  }
  // 计数用的 domain 快照必须**不含**当前阶段条件，否则每档都只剩"自己那一档"
  const domainForCount = [...baseDomain];
  if (stageFilter != null) baseDomain.push([stageSpec.path, '=', stageFilter]);

  const fieldPaths = [...new Set([
    ...Object.values(spec.fields || {}).map((m) => m.path),
    'write_date',
  ])];

  // 导出：先只数一遍，超上限直接拒（不退化成「悄悄截断」）
  if (isExport) {
    const probe = await callVendor(
      () => provider.search({ model: spec.model, domain: baseDomain, fields: ['id'], limit: 1, offset: 0, withTotal: true }),
      { traceId, where: 'export-count' },
    );
    if (probe.error) return probe.error;
    const total = probe.data.total;
    if (total != null && total > ratelimit.LIMITS.maxExportRows) {
      audit.auditDeny({ user, app: appKey, cap: capOf(recipe, 'export'), code: 'EXPORT_TOO_LARGE', traceId, meta: { total } });
      return fail('EXPORT_TOO_LARGE', {
        traceId,
        extra: { total, max: ratelimit.LIMITS.maxExportRows },
      });
    }
  }

  const res = await callVendor(
    () => provider.search({
      model: spec.model,
      domain: baseDomain,
      fields: fieldPaths,
      limit,
      offset,
      order: spec.order || null,
      withTotal: true,
    }),
    { traceId, where: 'search' },
  );
  if (res.error) return res.error;

  const rows = res.data.rows || [];
  if (rows.length) await hydrateM2M(provider, spec, rows, traceId);
  const items = rows.map((row) => mapRow(recipe, spec, row));
  const total = res.data.total;
  const truncated = total != null ? offset + rows.length < total : rows.length >= limit;

  // 漏斗要覆盖筛选后的全集，不覆盖当前页（67 号 §12.5）
  let funnel = null;
  let funnelPartial = false;
  if (recipe.views && recipe.views.funnel) {
    if (total != null && offset + rows.length >= total) {
      funnel = buildFunnel(recipe, items);
    } else {
      const all = await callVendor(
        () => provider.search({
          model: spec.model,
          domain: baseDomain,
          fields: fieldPaths,
          limit: ratelimit.LIMITS.maxListRows,
          offset: 0,
          order: spec.order || null,
          withTotal: false,
        }),
        { traceId, where: 'funnel' },
      );
      if (all.data) {
        const allItems = (all.data.rows || []).map((row) => mapRow(recipe, spec, row));
        funnel = buildFunnel(recipe, allItems);
        funnelPartial = allItems.length >= ratelimit.LIMITS.maxListRows;
      }
    }
  }

  // 阶段计数：一次请求把每档条数带回去，侧栏才显示得出「新建 3 / 提案 1」。
  // 只在配方声明 navStages 时算（不声明的应用不该为这 4 次 count 付钱）。
  let stageCounts = null;
  if (recipe.navStages && stageSpec) {
    const pairs = await Promise.all((activeStages).map(async (s) => {
      const odooId = (stageSpec.reverse || {})[s.key];
      if (odooId == null) return [s.key, null];
      const r = await callVendor(
        () => provider.search({
          model: spec.model,
          domain: [...domainForCount, [stageSpec.path, '=', odooId]],
          fields: ['id'],
          limit: 1,
          withTotal: true,
        }),
        { traceId, where: 'stage-count' },
      );
      return [s.key, r.data ? r.data.total : null];
    }));
    stageCounts = Object.fromEntries(pairs);
  }

  // 当前视图的 stages / 字段子集要覆盖回配方，前端据此渲染阶段 tab 与列（docs/103 §三.3）。
  // 用浅拷贝，绝不改原配方对象（listRecipes 每次新读，但保持纯函数语义）。
  const viewRecipe = (spec.stages && spec.stages.length)
    ? { ...recipe, stages: spec.stages }
    : recipe;

  const ms = Date.now() - t0;
  const meta = {
    total, limit, offset, truncated,
    q: q || null,
    qIgnored: q ? !qInfo.usable : false,
    funnelPartial,
    stage: stageFilter != null ? String(opt.stage) : null,
    stageCounts,
    view: view || null,
    ms,
    scope: subject.scope,
    roles: subject.roles,
  };

  if (isExport) {
    audit.auditExport({ user, app: appKey, cap: capOf(recipe, 'export'), count: items.length, filter: { q: q || null }, traceId });
  } else {
    audit.auditRead({
      user, app: appKey, cap: capOf(recipe, 'read'),
      count: items.length, ms, traceId, meta: { ...meta, total },
    });
  }

  return {
    ok: true,
    appKey,
    recipe: viewRecipe,
    items,
    funnel,
    meta,
    // 前端只读这三项，不做任何权限判断（66 号 §四 末尾）
    actions: perm.actionsOf(subject),
    scope: subject.scope,
    roles: subject.roles,
    scopeNote: subject.scopeNote,
    // 业务对象名（策略里的 label）：前端「新建商机」这类文案要它，
    // 否则只能拿 meta.title 拼出「新建客户管理」这种别扭字样
    entity: { key: subject.objectKey, label: (subject.object && subject.object.label) || null },
    // 组织业务域（73 号）：前端只用来显示"本组织绑了哪些公司"，不参与任何判断
    org_scope: iso.companies || [],
    source: `${conn.vendor || DEFAULT_VENDOR}-jsonrpc`,
    trace_id: traceId,
  };
}

// ══════════════════════════════════════════════════════════════════════════
// 写回（docs/weave/65 号 · 67 号 §二/§三）
//
// 铁律：
//   1. 双白名单（配方 writable + connector write 映射）之外一律丢弃
//   2. 写前反查归属，防越权改别家数据
//   3. 乐观锁：带 rev 就比对 write_date，不一致 → 409 STALE_ROW 并回当前真值
//   4. 写完必须回读（计算字段以底座为准）
//   5. 每个结果都进审计，成功失败都记
// ══════════════════════════════════════════════════════════════════════════

/** rowRef 形如 odoo:crm.lead:82 —— 前缀模型必须与 connector 一致 */
export function parseRowRef(rowRef, model) {
  const m = /^([a-z_]+):([a-z_.]+):(\d+)$/.exec(String(rowRef || ''));
  if (!m) return { error: 'BAD_ROW_REF' };
  if (m[2] !== model) return { error: 'BAD_ROW_REF' };
  return { id: Number(m[3]) };
}

/** 白名单 + 取值校验：返回 { accepted, dropped, violations } */
export function validatePatch(recipe, conn, patch) {
  const writable = new Set((recipe.fields || []).filter((f) => f.writable).map((f) => f.key));
  const writeMap = conn.write || {};
  const stageKeys = new Set((recipe.stages || []).map((s) => s.key));
  const accepted = {};
  const dropped = [];
  const violations = [];

  for (const [canon, value] of Object.entries(patch || {})) {
    if (!writable.has(canon) || !writeMap[canon]) { dropped.push(canon); continue; }
    const spec = writeMap[canon];
    if (spec.type === 'stage') {
      const key = typeof value === 'object' && value ? value.key : value;
      if (!stageKeys.has(String(key))) {
        violations.push({ field: canon, reason: 'INVALID_VALUE', allowed: [...stageKeys] });
        continue;
      }
      const odooId = (spec.reverse || {})[String(key)];
      if (odooId == null) {
        violations.push({ field: canon, reason: 'NO_REVERSE_MAP', allowed: [...stageKeys] });
        continue;
      }
      accepted[canon] = odooId;
    } else if (spec.type === 'money') {
      const n = Number(value);
      if (!Number.isFinite(n) || n < 0) { violations.push({ field: canon, reason: 'INVALID_VALUE' }); continue; }
      accepted[canon] = n;
    } else if (spec.type === 'date') {
      if (value == null || value === '') { accepted[canon] = false; continue; }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value))) { violations.push({ field: canon, reason: 'INVALID_VALUE' }); continue; }
      accepted[canon] = String(value);
    } else if (spec.type === 'text') {
      const s = String(value ?? '').trim();
      if (!s) { violations.push({ field: canon, reason: 'EMPTY_NOT_ALLOWED' }); continue; }
      accepted[canon] = s;
    } else {
      dropped.push(canon);
    }
  }
  return { accepted, dropped, violations };
}

/** 把 canonical 校验结果翻成底座字段名 → 值 */
function toVendorPatch(conn, accepted) {
  const out = {};
  for (const [canon, val] of Object.entries(accepted)) {
    const spec = (conn.write || {})[canon];
    if (spec) out[spec.path] = val;
  }
  return out;
}

/** 审计里的 from/to 只留标量（阶段取 key），不记完整对象 */
function canonOf(v) {
  if (v && typeof v === 'object' && !Array.isArray(v)) return v.key !== undefined ? v.key : (v.label ?? null);
  return v ?? null;
}

/** 读单行 → canonical（写前取 rev/from、写后回读都用它）
 *  domain 里带上 conn.domain 与权限行过滤：不在可见范围的行读不到，等于顺手做了归属校验。 */
async function readOne(recipe, conn, provider, id, traceId, scopeDomain = null) {
  const r = await callVendor(
    () => provider.search({
      model: conn.model,
      domain: [...(scopeDomain || []), ...(conn.domain || []), ['id', '=', id]],
      fields: [...new Set([...Object.values(conn.fields || {}).map((m) => m.path), 'write_date'])],
      limit: 1,
    }),
    { traceId, where: 'read-one' },
  );
  if (r.error) return { error: r.error };
  const row = (r.data.rows || [])[0];
  return { item: row ? mapRow(recipe, conn, row) : null };
}

/**
 * 写回主入口。
 * @param {string} appKey
 * @param {string} rowRef  odoo:<model>:<id>
 * @param {object} patch   canonical 字段补丁
 * @param {{user?:object, rev?:string, idemKey?:string, traceId?:string}} opt
 */
export async function appUpdate(appKey, rowRef, patch, opt = {}) {
  const traceId = opt.traceId || newTrace();
  const t0 = Date.now();
  const user = opt.user || {};
  const rev = opt.rev || null;
  const idemKey = opt.idemKey || null;

  const recipe = listRecipes()[appKey];
  if (!recipe) return fail('NO_RECIPE', { traceId, extra: { appKey } });
  const r1 = checkR1(recipe);
  if (r1.length) return fail('R1_VIOLATION', { traceId, extra: { violations: r1 } });
  const conn = loadConnector(appKey);
  if (!conn) return fail('NO_CONNECTOR', { traceId, extra: { appKey } });
  // 多视图写回：body.view / query.view 选中目标视图 spec；未声明 write 的视图（库存台账）校验会落空拒绝。
  const { spec, view: viewKey } = resolveSpec(conn, opt.view);
  const provider = getProvider(conn.vendor || DEFAULT_VENDOR);
  if (!provider) return fail('NO_CONNECTOR', { traceId, extra: { vendor: conn.vendor } });

  // ── 权限：与读同一套规则（§14.5 / §14.6）──────────────────────────────
  // 阶段字段要 advance，其余要 write；sales 有 write 无 advance ⇒ 不能自己推阶段。
  const subject = await perm.resolveSubject(user, appKey, { traceId });
  if (subject.error) return subject;
  const stageCanon = ((recipe.fields || []).find((f) => f.type === 'stage' && f.writable) || {}).key || null;
  const needsAdvance = !!(stageCanon && patch && Object.prototype.hasOwnProperty.call(patch, stageCanon));
  const requiredAction = needsAdvance ? 'advance' : 'write';
  const requiredCap = `${subject.objectKey}.${requiredAction}`;
  if (!perm.can(subject, requiredCap)) {
    perm.denied({ user, appKey, cap: requiredCap, code: 'NO_CAP', traceId, row: rowRef, meta: { action: requiredAction, scope: subject.scope } });
    // 注意：此处尚未 begin 幂等键，**不能** release —— 那会删掉上一次成功写入的记录
    return fail('NO_CAP', { traceId, extra: { action: requiredAction } });
  }
  const scoped = perm.scopeDomain(subject, spec, traceId);
  if (scoped.error) return scoped.error;
  const iso = orgScope.isoDomain(user.org_id, spec, traceId);
  if (iso.error) return iso.error;
  // 写路径同样带组织边界：否则知道别家行 id 就能改（73 号 §3.3 I-2）。
  // 这个数组会同时用作 readOne 的 domain 与 connector write 的 expect.domain，
  // 两处必须同源 —— 一处漏掉，TOCTOU 那扇门就又开了。
  const scopeDomainArr = [...(iso.domain || []), ...(scoped.domain || [])];

  const ms = () => Date.now() - t0;
  const deny = (code, extra) => {
    audit.auditDeny({ user, app: appKey, cap: capOf(recipe, 'write'), code, row: rowRef, traceId, ms: ms(), meta: extra });
    if (idemKey) idem.release(appKey, idemKey);
    return fail(code, { traceId, extra });
  };

  // 限流：单组织写
  const rl = ratelimit.hit(`write:${user.org_id || 'org'}:${appKey}`, ratelimit.LIMITS.orgWritePerMin);
  if (!rl.ok) {
    audit.auditDeny({ user, app: appKey, cap: capOf(recipe, 'write'), code: 'RATE_LIMITED', row: rowRef, traceId, ms: ms() });
    return fail('RATE_LIMITED', { traceId, extra: { retry_after: rl.retryAfterSec } });
  }

  // 幂等：同 key 同 body 直接重放上次结果，绝不重复写底座
  let idemBodyHash = null;
  if (idemKey) {
    const began = idem.begin(appKey, idemKey, { rowRef: String(rowRef || ''), patch: patch || {}, rev });
    if (began.state === 'conflict' || began.state === 'busy') {
      const code = began.state === 'conflict' ? 'IDEMPOTENCY_CONFLICT' : 'CONFLICT';
      // 注意：这里**不能** release —— 记录属于上一次成功写入，删掉等于把幂等保护作废
      audit.auditDeny({ user, app: appKey, cap: capOf(recipe, 'write'), code, row: rowRef, traceId, ms: ms() });
      return fail(code, { traceId });
    }
    if (began.state === 'replay') {
      audit.auditWrite({
        user, app: appKey, cap: capOf(recipe, 'write'), row: rowRef, patch: null,
        result: 'ok', traceId, correlationId: null, ms: ms(), meta: { idempotentReplay: true },
      });
      const replayed = began.response || { ok: true };
      return { ...replayed, trace_id: traceId, idempotent_replay: true };
    }
    idemBodyHash = began.bodyHash;
  }

  // rowRef 前缀必须匹配当前视图的 model（docs/103 §三.2 第 3 点）：
  // 台账行的 odoo:stock.quant:* 不能拿单据视图去写，反之亦然。
  const ref = parseRowRef(rowRef, spec.model);
  if (ref.error) return deny('BAD_ROW_REF', { expectModel: spec.model, view: viewKey });

  const { accepted, dropped, violations } = validatePatch(recipe, spec, patch);
  if (violations.length) return deny('INVALID_VALUE', { fields: violations });
  if (!Object.keys(accepted).length) return deny('NOTHING_TO_WRITE', { dropped });

  // 顺序有意为之：可达性（授权）→ 契约完整性（rev）→ 时效性（STALE）。
  // 若把 REV_REQUIRED 放前面，越界写会先报「缺 rev」，把 ROW_OUT_OF_SCOPE 这条防线盖住。
  const cur = await readOne(recipe, spec, provider, ref.id, traceId, scopeDomainArr);
  if (cur.error) { if (idemKey) idem.release(appKey, idemKey); return cur.error; }
  if (!cur.item) {
    if (idemKey) idem.release(appKey, idemKey);
    perm.denied({ user, appKey, cap: requiredCap, code: 'ROW_OUT_OF_SCOPE', row: rowRef, traceId, meta: { stage: 'pre-read', scope: subject.scope } });
    return fail('ROW_OUT_OF_SCOPE', { traceId });
  }

  if (!rev && REV_REQUIRED) {
    if (idemKey) idem.release(appKey, idemKey);
    return deny('REV_REQUIRED', {});
  }

  if (rev && cur.item.rev !== rev) {
    if (idemKey) idem.release(appKey, idemKey);
    audit.auditDeny({
      user, app: appKey, cap: capOf(recipe, 'write'), code: 'STALE_ROW', row: rowRef, traceId, ms: ms(),
      meta: { rev, current: cur.item.rev },
    });
    return fail('STALE_ROW', {
      traceId,
      extra: { current: cur.item, rev_current: cur.item.rev, rev_submitted: rev },
    });
  }

  const patchAudit = {};
  for (const canon of Object.keys(accepted)) {
    patchAudit[canon] = { from: canonOf(cur.item[canon]), to: canonOf(patch ? patch[canon] : accepted[canon]) };
  }

  const values = toVendorPatch(spec, accepted);
  const w = await callVendor(
    () => provider.write({
      model: spec.model,
      ids: [ref.id],
      values,
      // write_date 只在调用方给了 rev 时才进 domain：绝不用「刚读到的值」把正常保存判成冲突（67 号 §12.2）。
      // 权限 domain 一律带上：读的时候在范围内、写的时候已被移出范围（换了负责人）必须拒绝而不是照写。
      expect: { ...(rev ? { write_date: rev } : {}), domain: scopeDomainArr },
    }),
    { traceId, where: 'write' },
  );

  if (w.error) {
    if (idemKey) idem.release(appKey, idemKey);
    audit.auditWrite({
      user, app: appKey, cap: capOf(recipe, 'write'), row: rowRef, patch: patchAudit,
      result: 'error', code: w.error.error.code, traceId, correlationId: corrOf(appKey, ref.id), ms: ms(),
    });
    return w.error;
  }

  // 写前反查判定"已不在可见范围"（读取之后被改走了）：与 app 层同一错误码，前端不必分两套
  if (w.data && w.data.ok === false && w.data.code === 'OUT_OF_SCOPE') {
    if (idemKey) idem.release(appKey, idemKey);
    perm.denied({ user, appKey, cap: requiredCap, code: 'ROW_OUT_OF_SCOPE', row: rowRef, traceId, meta: { stage: 'pre-write' } });
    return fail('ROW_OUT_OF_SCOPE', { traceId });
  }

  // 底座在写前反查里判定过期（比 app 层更窄的窗口）
  if (w.data && w.data.ok === false && w.data.code === 'STALE') {
    const fresh = await readOne(recipe, spec, provider, ref.id, traceId, scopeDomainArr);
    if (idemKey) idem.release(appKey, idemKey);
    audit.auditWrite({
      user, app: appKey, cap: capOf(recipe, 'write'), row: rowRef, patch: patchAudit,
      result: 'denied', code: 'STALE_ROW', traceId, correlationId: corrOf(appKey, ref.id), ms: ms(),
    });
    return fail('STALE_ROW', {
      traceId,
      extra: { current: fresh.item || null, rev_submitted: rev },
    });
  }

  // 回读：计算字段（赢单率等）以底座为准，本地猜必错
  const back = await readOne(recipe, spec, provider, ref.id, traceId, scopeDomainArr);
  const item = back.item || null;

  const response = {
    ok: true, appKey, item, patched: Object.keys(accepted), dropped, trace_id: traceId,
    view: viewKey || null,
    rev: item ? item.rev : null,
    actions: perm.actionsOf(subject), scope: subject.scope, roles: subject.roles,
    org_scope: iso.companies || [],
  };
  if (idemKey && idemBodyHash) idem.finish(appKey, idemKey, idemBodyHash, response);

  audit.auditWrite({
    user, app: appKey, cap: capOf(recipe, 'write'), row: rowRef, patch: patchAudit,
    result: 'ok', traceId, correlationId: corrOf(appKey, ref.id), ms: ms(),
    meta: { rev: rev || null, revMissing: !rev, org: user.org_id || null, action: requiredAction, scope: subject.scope },
  });

  return response;
}

// ══════════════════════════════════════════════════════════════════════════
// 新建（65 号 §九 / 67 号 §十四）
// ══════════════════════════════════════════════════════════════════════════

/**
 * 新建的字段校验。与 validatePatch 同口径，但白名单是 `conn.create.fields`，并按 `required` 判必填。
 * 日期留空表示"不填"，**不写 false** —— write 里空日期是"清空"，两者语义不同，不能共用一段。
 */
export function validateCreate(recipe, conn, payload) {
  const map = (conn.create && conn.create.fields) || {};
  const accepted = {};
  const dropped = [];
  const violations = [];

  for (const [canon, value] of Object.entries(payload || {})) {
    const spec = map[canon];
    if (!spec) { dropped.push(canon); continue; }
    if (spec.type === 'money') {
      const n = Number(value);
      if (!Number.isFinite(n) || n < 0) { violations.push({ field: canon, reason: 'INVALID_VALUE' }); continue; }
      accepted[canon] = n;
    } else if (spec.type === 'date') {
      if (value == null || value === '') continue;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value))) { violations.push({ field: canon, reason: 'INVALID_VALUE' }); continue; }
      accepted[canon] = String(value);
    } else if (spec.type === 'text') {
      const s = String(value ?? '').trim();
      if (!s) { violations.push({ field: canon, reason: 'EMPTY_NOT_ALLOWED' }); continue; }
      accepted[canon] = s;
    } else if (spec.type === 'stage') {
      const keys = new Set((recipe.stages || []).map((s) => s.key));
      const key = typeof value === 'object' && value ? value.key : value;
      const odooId = (spec.reverse || {})[String(key)];
      if (!keys.has(String(key)) || odooId == null) { violations.push({ field: canon, reason: 'INVALID_VALUE' }); continue; }
      accepted[canon] = odooId;
    } else {
      dropped.push(canon);
    }
  }
  for (const [canon, spec] of Object.entries(map)) {
    if (spec.required && accepted[canon] == null) violations.push({ field: canon, reason: 'REQUIRED' });
  }
  return { accepted, dropped, violations };
}

/**
 * 新建一条业务记录。
 *
 * 与 appUpdate 的差别（每一条都不是"少写点代码"）：
 *   1. **没有 rev**：改错能发现是覆盖，建重复了没有版本号能合回去 → 幂等键必填，不是可选。
 *   2. **必须注入公司**：不注入就落 API 账号默认公司，等于把数据写进别人家（73 号边界作废）。
 *   3. **必须注入负责人**：不注入就挂 admin，而 `scope: self` 是按负责人过滤的 —— 销售建完自己看不见。
 *   4. 白名单来自 `conn.create.fields`，不是 `recipe.writable`（新建的必填面与可改面本来就不同）。
 */
export async function appCreate(appKey, payload, opt = {}) {
  const traceId = opt.traceId || newTrace();
  const t0 = Date.now();
  const user = opt.user || {};
  const idemKey = opt.idemKey || null;
  const ms = () => Date.now() - t0;

  const recipe = listRecipes()[appKey];
  if (!recipe) return fail('NO_RECIPE', { traceId, extra: { appKey } });
  const r1 = checkR1(recipe);
  if (r1.length) return fail('R1_VIOLATION', { traceId, extra: { violations: r1 } });

  const conn = loadConnector(appKey);
  if (!conn) return fail('NO_CONNECTOR', { traceId, extra: { appKey } });
  const { spec, view: viewKey } = resolveSpec(conn, opt.view);
  const map = (spec.create && spec.create.fields) || {};
  if (!Object.keys(map).length) {
    return fail('BAD_REQUEST', { traceId, message: '这个应用没有声明新建映射，不能新建' });
  }
  const provider = getProvider(conn.vendor || DEFAULT_VENDOR);
  if (!provider) return fail('NO_CONNECTOR', { traceId, extra: { vendor: conn.vendor } });
  if (provider.capabilities && provider.capabilities.create === false) {
    return fail('BAD_REQUEST', { traceId, message: '当前业务底座不支持新建' });
  }

  const subject = await perm.resolveSubject(user, appKey, { traceId });
  if (subject.error) return subject;
  const cap = `${subject.objectKey}.create`;
  if (!perm.can(subject, cap)) {
    perm.denied({ user, appKey, cap, code: 'NO_CAP', traceId, meta: { action: 'create' } });
    return fail('NO_CAP', { traceId, extra: { action: 'create' } });
  }

  if (!idemKey) {
    return fail('BAD_REQUEST', { traceId, message: '新建必须带 X-Idempotency-Key（重复提交会建出两条）' });
  }

  const rl = ratelimit.hit(`create:${user.org_id || 'org'}:${appKey}`, ratelimit.LIMITS.orgWritePerMin);
  if (!rl.ok) {
    audit.auditDeny({ user, app: appKey, cap, code: 'RATE_LIMITED', traceId, ms: ms(), meta: { action: 'create' } });
    return fail('RATE_LIMITED', { traceId, extra: { retry_after: rl.retryAfterSec } });
  }

  const began = idem.begin(appKey, idemKey, { op: 'create', payload: payload || {} });
  if (began.state === 'conflict' || began.state === 'busy') {
    const code = began.state === 'conflict' ? 'IDEMPOTENCY_CONFLICT' : 'CONFLICT';
    audit.auditDeny({ user, app: appKey, cap, code, traceId, ms: ms(), meta: { action: 'create' } });
    return fail(code, { traceId });
  }
  if (began.state === 'replay') {
    audit.auditWrite({
      user, app: appKey, cap, row: null, patch: null, result: 'ok', traceId, ms: ms(),
      meta: { idempotentReplay: true, action: 'create' }, kind: 'create',
    });
    return { ...(began.response || { ok: true }), trace_id: traceId, idempotent_replay: true };
  }
  const idemBodyHash = began.bodyHash;

  const deny = (code, extra) => {
    idem.release(appKey, idemKey);
    audit.auditDeny({ user, app: appKey, cap, code, traceId, ms: ms(), meta: { action: 'create', ...extra } });
    return fail(code, { traceId, extra });
  };

  const { accepted, dropped, violations } = validateCreate(recipe, spec, payload);
  if (violations.length) return deny('INVALID_VALUE', { fields: violations });

  // ── 注入：公司与负责人（前端传了也覆盖）────────────────────────────────
  const bind = orgScope.bindingOf(user.org_id);
  if (!bind.ok) return deny('ORG_SCOPE_UNBOUND', {});
  if (bind.companies.length !== 1) {
    // 多公司组织不猜：猜错就是把数据写进别的公司，这比"建不出来"严重得多
    return deny('BAD_REQUEST', { reason: '这个组织绑定了多个业务公司，新建需要指定公司（当前不支持）' });
  }
  // 负责人注入：只有当视图 scope 声明了 owner 字段才做（产品/台账模型没有 user_id，
  // 注入不存在的字段会让 Odoo 直接拒建）。有 owner 才需要解析 odooUid。
  const ownerPath = (spec.scope && spec.scope.owner && spec.scope.owner.path) || null;
  if (ownerPath && !subject.odooUid) {
    // 为什么不能只看 subject.odooUid：perm.resolveSubject 只在 scope=self 时才解析身份
    // （读 self 需要按 odoo uid 过滤），而 owner 是 scope=all —— 角色越高反而越拿不到 odooUid。
    // 新建必须知道"负责人是谁"，与可见范围无关，所以这里独立解析一次，口径与懒匹配一致。
    const cached = identity.odooUidOf(user.org_id, user.user_id);
    if (cached) {
      subject.odooUid = cached.uid;
    } else {
      const ab = await identity.tryAutoBind({ orgId: user.org_id, userId: user.user_id, actor: user, traceId });
      if (!ab.ok) {
        return deny('ODOO_UNBOUND', {
          reason: ab.code,
          message: ab.code === 'NO_EMAIL'
            ? '你的账号还没填邮箱，无法对上业务系统身份；请让组织管理员补全后再新建'
            : '业务系统里没有匹配你邮箱的账号，请联系组织管理员',
        });
      }
      subject.odooUid = ab.uid;
    }
  }

  const values = {};
  for (const [canon, val] of Object.entries(accepted)) values[map[canon].path] = val;
  values.company_id = bind.companies[0].id;
  if (ownerPath && subject.odooUid) values[ownerPath] = subject.odooUid;

  // 默认阶段：当前视图的第一个阶段。不设就走 Odoo 默认，可能落在已归档阶段上
  const stageField = (recipe.fields || []).find((f) => f.type === 'stage');
  if (stageField) {
    const first = ((spec.stages && spec.stages.length ? spec.stages : recipe.stages) || [])[0];
    const stageSpec = (spec.write || {})[stageField.key];
    const odooId = first && stageSpec ? (stageSpec.reverse || {})[first.key] : null;
    if (odooId != null) values[stageSpec.path] = odooId;
  }
  // 团队归属：有就注入（scope=team 时新行没团队 = 建完自己就看不见）
  const teamPath = (spec.scope && spec.scope.team && spec.scope.team.path) || null;
  const teamIds = (subject.teams || []).map((t) => Number(String(t).split(':').pop())).filter((n) => n > 0);
  if (teamPath && teamIds.length && values[teamPath] == null) values[teamPath] = teamIds[0];

  // connector 声明的固定值（crm：type=opportunity，不设就建出"线索"）
  for (const [path, val] of Object.entries(spec.create.defaults || {})) values[path] = val;

  const c = await callVendor(() => provider.create({ model: spec.model, values }), { traceId, where: 'create' });
  if (c.error) {
    idem.release(appKey, idemKey);
    audit.auditWrite({
      user, app: appKey, cap, row: null, patch: null, result: 'error', code: c.error.error.code,
      traceId, ms: ms(), meta: { action: 'create' }, kind: 'create',
    });
    return c.error;
  }
  const newId = c.data.id;
  const newRef = `${spec.model}:${newId}`;

  // 回读：Odoo 会给新行补默认值（probability / team_id / date_deadline），本地猜必错。
  // **只用组织边界，不再叠一层可见范围**：这行是刚建的、create 权限已经校验过；
  // 再按 scope 拦一次会让新建变黑洞（team 范围下新行 team_id 为空 → 建完自己读不回来）。
  // 公司边界必须留：跨公司读不回来本来就是对的（73 号）。
  const iso = orgScope.isoDomain(user.org_id, spec, traceId);
  if (iso.error) return iso.error;
  const back = await readOne(recipe, spec, provider, newId, traceId, iso.domain || []);
  const item = back.item || null;

  const response = {
    ok: true, appKey, row: newRef, item,
    created: Object.keys(accepted), dropped, trace_id: traceId,
    view: viewKey || null,
    rev: item ? item.rev : null,
    actions: perm.actionsOf(subject), scope: subject.scope, roles: subject.roles,
    org_scope: bind.companies,
  };
  idem.finish(appKey, idemKey, idemBodyHash, response);

  audit.auditWrite({
    user, app: appKey, cap, row: newRef, patch: null,
    result: 'ok', traceId, correlationId: corrOf(appKey, newId), ms: ms(),
    // 只记字段名，不记值：商机名里可能有客户信息，真值已经在 Odoo 里，审计不需要副本
    meta: {
      action: 'create', fields: Object.keys(accepted),
      org: user.org_id || null, company: values.company_id, scope: subject.scope,
    },
    kind: 'create',
  });

  return response;
}

// ══════════════════════════════════════════════════════════════════════════
// 健康检查（67 号 §五 / §12.6）
// ══════════════════════════════════════════════════════════════════════════

const _healthCache = new Map(); // appKey → { at, body }

/** 清健康缓存（写操作后 / 验收用） */
export function clearHealthCache() {
  _healthCache.clear();
}

/**
 * 免登录健康检查：只回布尔、耗时、熔断状态与缺失字段名，**不回任何业务数据**。
 */
export async function appHealth(appKey, opt = {}) {
  const hit = _healthCache.get(appKey);
  if (hit && Date.now() - hit.at < HEALTH_TTL_MS) return hit.body;

  const traceId = opt.traceId || newTrace();
  const recipe = listRecipes()[appKey];
  const conn = recipe ? loadConnector(appKey) : null;
  const mf = recipe ? loadManifest(appKey) : null;
  const recipeOk = Boolean(recipe) && checkR1(recipe).length === 0;
  const r2 = recipe ? checkR2(appKey) : { ok: false, issues: ['应用不存在'] };

  let connector = { ok: false, ms: 0 };
  const g = circuit.guard('odoo');
  if (g.open) {
    connector = { ok: false, ms: 0, circuitOpen: true, retryAfterMs: g.retryAfterMs };
  } else {
    const provider = getProvider((conn && conn.vendor) || DEFAULT_VENDOR);
    connector = provider ? await provider.health() : { ok: false, ms: 0 };
    if (connector.ok) circuit.recordSuccess('odoo');
    else circuit.recordFailure('odoo', 'health');
  }

  // 运行时对账：manifest 声明的字段在底座是否真的存在（Odoo 不可达时不可判定，记 unknown 而不是失败）
  // 多视图配方按每个视图自己的 model + 字段子集 probe（不同模型字段不同，合起来探会全 missing）。
  let missingInVendor = null;
  if (connector.ok && conn && mf && mf.needs && Array.isArray(mf.needs.fields) && mf.needs.fields.length) {
    const provider = getProvider(conn.vendor || DEFAULT_VENDOR);
    try {
      const vs = viewSpecs(conn);
      if (vs.length) {
        const missing = new Set();
        for (const { spec } of vs) {
          const fields = Object.values(spec.fields || {}).map((m) => m.path);
          if (!fields.length) continue;
          const pr = await provider.probe({ model: spec.model, fields });
          for (const f of (pr.missing || [])) missing.add(`${spec.model}.${f}`);
        }
        missingInVendor = [...missing];
      } else {
        const pr = await provider.probe({ model: conn.model, fields: mf.needs.fields });
        missingInVendor = pr.missing || [];
      }
    } catch {
      missingInVendor = null;
    }
  }

  const manifestOk = r2.ok && (!missingInVendor || missingInVendor.length === 0);
  const ok = connector.ok && recipeOk && manifestOk;

  const body = {
    ok,
    trace_id: traceId,
    app: appKey,
    connector: { ok: connector.ok, ms: connector.ms, ...(connector.circuitOpen ? { circuitOpen: true, retryAfterMs: connector.retryAfterMs } : {}) },
    recipe: { ok: recipeOk },
    manifest: { ok: manifestOk, issues: r2.issues || [], missingInVendor },
    circuit: circuit.snapshot('odoo'),
    checkedAt: audit.paths.isoNow(),
  };
  _healthCache.set(appKey, { at: Date.now(), body });
  return body;
}
