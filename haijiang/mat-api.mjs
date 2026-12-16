// 海江核算 API（mat-api，2026-12-10 P-新增向导）
//
// 与 bid-api（9207）同模式：零依赖 node:http，只为核算模块服务，挂了不影响平台其他页面。
// 端口 9208，nginx /base-test/mat-api/ 反代到这里（照抄 hj-api 的 location）。
//
// 为什么需要这个服务而不让前端直连 9206：
//   9206 是 MCP（JSON-RPC），跨域与参数封装都不适合浏览器直连；
//   且向导需要「一次请求走完 extract_bom → calc_weight → cost_estimate」三步链，
//   在服务端串好，前端拿一个结果。
//
// 端点：
//   POST /estimate   { rows: [[...]] }  清单全链核算（extract→calc→cost 串三步）
//   GET  /price      价表（转发 material.price_table）
//   POST /visual     { note } 照片通道占位：只返回口径说明，不假造数字
import http from 'node:http';
import fs from 'node:fs';
import nodePath from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';

const PORT = Number(process.env.MAT_API_PORT || 9208);
const DB_FILE = process.env.MAT_DB_FILE || '/opt/haijiang/data/materials.db';

/* ── P0（2026-12-14）：估量项目实体 ──────────────────────────────────
   此前估量数据全在 web/public/materials-data.json 里，页面只读、不能写。
   现在落库：项目可建、可改状态、可回填过磅；静态 JSON 只作首次种子。
   mat_measurements 单开一张表而不是一个字段 —— 分批过磅、复磅都要留痕，
   否则"真实偏差"算不准（历史项目页就靠它）。 */
const db = new DatabaseSync(DB_FILE);
db.exec(`
CREATE TABLE IF NOT EXISTS mat_projects (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  customer      TEXT,
  scene         TEXT NOT NULL DEFAULT 'bid',
  source        TEXT,
  bid_project_id TEXT,
  confidence    TEXT NOT NULL DEFAULT 'clean_list',
  completeness  INTEGER,
  device_count  INTEGER,
  copper_kg     REAL,
  steel_kg      REAL,
  aluminum_kg   REAL,
  stainless_kg  REAL,
  actual_kg     REAL,
  cost_yuan     REAL,
  coef_product  REAL,
  status        TEXT NOT NULL DEFAULT 'estimating',
  reviewed_by   TEXT,
  reviewed_at   TEXT,
  note          TEXT,
  caveat        TEXT,
  payload_json  TEXT,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_mat_status ON mat_projects(status);

CREATE TABLE IF NOT EXISTS mat_measurements (
  id          TEXT PRIMARY KEY,
  project_id  TEXT NOT NULL,
  actual_kg   REAL NOT NULL,
  weighed_at  TEXT NOT NULL,
  scale_no    TEXT,
  operator    TEXT,
  note        TEXT,
  created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_meas_project ON mat_measurements(project_id);


/* ── 知识库三类资产（KB-01～10，2026-12-14）─────────────────────────
   分库不分表：三张表各自权限，但检索时统一入口（KB-01 一次检索命中三类）。
   证照用 expires_at 判档：≤0 已过期 / ≤30 天 30 档 / ≤90 天 90 档。 */
CREATE TABLE IF NOT EXISTS kb_assets (
  id          TEXT PRIMARY KEY,
  kind        TEXT NOT NULL,       -- bid_material / material_param / certificate
  category    TEXT,                -- 资质证书 / 历史中标标书 / 技术方案库 ...
  title       TEXT NOT NULL,
  summary     TEXT,
  tags        TEXT,                -- JSON array
  content     TEXT,                -- 正文 / 参数 JSON
  ref_count   INTEGER DEFAULT 0,   -- 被引用次数（KB-03）
  owner_scope TEXT DEFAULT 'all',  -- all / bidding / tech / hr（KB 权限）
  expires_at  TEXT,                -- 仅证照
  cert_no     TEXT,
  status      TEXT DEFAULT 'active', -- active / expired / archived
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_kb_kind ON kb_assets(kind);
CREATE INDEX IF NOT EXISTS idx_kb_expires ON kb_assets(expires_at);

CREATE TABLE IF NOT EXISTS kb_refs (
  id         TEXT PRIMARY KEY,
  asset_id   TEXT NOT NULL,
  app        TEXT NOT NULL,       -- bid / mat
  entity_id  TEXT NOT NULL,       -- 项目 id
  where_text TEXT,                -- 引用位置（章节 / 报告段落）
  at         TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_kb_ref_asset ON kb_refs(asset_id);

CREATE TABLE IF NOT EXISTS kb_material_params (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,      -- 设备 / 构件
  spec        TEXT,
  steel_pct   REAL,
  copper_pct  REAL,
  alu_pct     REAL,
  stainless_pct REAL,
  unit_weight TEXT,
  deviation   TEXT,
  samples     INTEGER DEFAULT 0,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_log (
  id         TEXT PRIMARY KEY,
  app        TEXT NOT NULL,
  entity     TEXT NOT NULL,
  entity_id  TEXT NOT NULL,
  action     TEXT NOT NULL,
  from_value TEXT,
  to_value   TEXT,
  by_user    TEXT,
  at         TEXT NOT NULL
);

/* ── 2026-12-15 第二轮补齐 ──────────────────────────────────────── */
CREATE TABLE IF NOT EXISTS kb_param_changes (
  id          TEXT PRIMARY KEY,
  param_id    TEXT NOT NULL,
  param_name  TEXT,
  field       TEXT NOT NULL,
  old_value   TEXT,
  new_value   TEXT,
  by_user     TEXT,
  at          TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_kb_pc_param ON kb_param_changes(param_id);

CREATE TABLE IF NOT EXISTS kb_categories (
  id         TEXT PRIMARY KEY,
  kind       TEXT NOT NULL,
  name       TEXT NOT NULL,
  created_at TEXT NOT NULL
);
`);
/* 幂等补列 */
function ensureCols(table, cols) {
  try {
    const have = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((r) => r.name));
    for (const [name, ddl] of cols) {
      if (!have.has(name)) {
        db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${ddl}`);
        console.log(`[mat migrate] ${table}.${name} 已补列`);
      }
    }
  } catch (e) {
    console.warn(`[mat migrate] ${table}: ${e.message}`);
  }
}
ensureCols('mat_projects', [['version', 'INTEGER DEFAULT 1']]);
ensureCols('kb_assets', [['owner_scope', "TEXT DEFAULT 'all'"]]);
const MCP_URL = process.env.MAT_MCP_URL || 'http://127.0.0.1:9206/';
const BIND = process.env.MAT_BIND || '0.0.0.0';

const json = (res, code, body) => {
  const buf = Buffer.from(JSON.stringify(body), 'utf8');
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': buf.length,
    'cache-control': 'no-store',
    // 同源（经 nginx 同域反代），无需 CORS；留给本地调试
    'access-control-allow-origin': '*',
    'access-control-allow-headers': 'content-type',
    'access-control-allow-methods': 'GET,POST,OPTIONS',
  });
  if (code === 204) res.end();
  else res.end(buf);
};

const readBody = (req, limit = 4 * 1024 * 1024) =>
  new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('invalid json'));
      }
    });
    req.on('error', reject);
  });

/** 调 9206 material.* 工具：params.name + params.arguments（MCP 结构） */
async function mcp(name, args, timeoutMs = 30000) {
  const r = await fetch(MCP_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name, arguments: args || {} },
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!r.ok) throw new Error(`MCP HTTP ${r.status}`);
  const j = await r.json();
  const text = j?.result?.content?.[0]?.text;
  if (!text) throw new Error('MCP 返回为空');
  const data = JSON.parse(text);
  if (data.error) throw new Error(data.error);
  return data;
}

/* ══ 2026-12-16 方案A：详情页上传 → 核算专家识别 → 结果回写项目 ══════════
   链路：桥接登录引擎 → 找到/创建 staff-material 会话 → POST /api/messages
   （图片走 attachments，文本清单走 content）→ 轮询回复 → 只解析 JSON 回写。
   失败不编造：文件照存、结果标失败原因，可重试。 */
const MAT_ENGINE_URL = process.env.HJ_ENGINE_URL || 'http://127.0.0.1:3001';
const MAT_BRIDGE_SECRET = process.env.HJ_BRIDGE_SECRET || '';
const MAT_ENGINE_USER = process.env.HJ_ENGINE_USER || 'b_sanshi_u_dev_admin';
const MAT_PROFILE_ID = process.env.HJ_MAT_PROFILE || 'fdf4d576-f56f-48ca-b8b8-136a9d8cda78::staff-material';
const MAT_UPLOAD_DIR = process.env.MAT_UPLOAD_DIR || nodePath.join(nodePath.dirname(DB_FILE), 'mat_uploads');

function matExtractJson(text) {
  let t = String(text || '').trim();
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) t = fence[1].trim();
  const start = t.indexOf('{');
  if (start < 0) return null;
  let depth = 0; let inStr = false; let esc = false;
  for (let i = start; i < t.length; i++) {
    const ch = t[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
    } else if (ch === '"') inStr = true;
    else if (ch === '{') depth++;
    else if (ch === '}') {
      if (--depth === 0) {
        try { return JSON.parse(t.slice(start, i + 1)); } catch { return null; }
      }
    }
  }
  return null;
}

async function engineAskMat({ content, attachments, timeoutMs = 150000 }) {
  const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
  if (!MAT_BRIDGE_SECRET) { const e = new Error('未配置 HJ_BRIDGE_SECRET'); e.status = 500; throw e; }
  const lr = await fetch(MAT_ENGINE_URL + '/api/auth/bridge-login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ bridge_secret: MAT_BRIDGE_SECRET, username: MAT_ENGINE_USER, display_name: MAT_ENGINE_USER, role: 'admin' }),
  });
  if (!lr.ok) { const e = new Error(`引擎登录失败 ${lr.status}`); e.status = 502; throw e; }
  const setc = lr.headers.getSetCookie ? lr.headers.getSetCookie() : [lr.headers.get('set-cookie') || ''];
  const cookie = setc.map((x) => String(x).split(';')[0].trim()).find((x) => x.includes('='));
  if (!cookie) { const e = new Error('引擎未返回会话 cookie'); e.status = 502; throw e; }
  const H = { cookie, 'content-type': 'application/json' };
  const listGroups = async () => {
    const r = await fetch(MAT_ENGINE_URL + '/api/groups', { headers: H });
    const j = await r.json().catch(() => ({}));
    return j.groups || j.data?.groups || {};
  };
  let groups = await listGroups();
  let hit = Object.entries(groups).find(([, v]) => v && v.agent_profile_id === MAT_PROFILE_ID);
  if (!hit) {
    await fetch(MAT_ENGINE_URL + '/api/groups', {
      method: 'POST', headers: H,
      body: JSON.stringify({ name: '海江·核算专家', agent_profile_id: MAT_PROFILE_ID }),
    });
    groups = await listGroups();
    hit = Object.entries(groups).find(([, v]) => v && v.agent_profile_id === MAT_PROFILE_ID);
  }
  if (!hit) { const e = new Error('核算专家会话不可用'); e.status = 502; throw e; }
  const jid = hit[0];
  const br = await fetch(MAT_ENGINE_URL + `/api/groups/${encodeURIComponent(jid)}/messages?limit=50`, { headers: H });
  const bj = await br.json().catch(() => ({}));
  const seen = new Set((bj.messages || []).map((m) => m.id));
  const payload = { chatJid: jid, content };
  if (Array.isArray(attachments) && attachments.length) payload.attachments = attachments;
  const sr = await fetch(MAT_ENGINE_URL + '/api/messages', {
    method: 'POST', headers: H, body: JSON.stringify(payload),
  });
  if (!sr.ok) { const e = new Error(`消息发送失败 ${sr.status}`); e.status = 502; throw e; }
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    await sleepMs(2000);
    const cr = await fetch(MAT_ENGINE_URL + `/api/groups/${encodeURIComponent(jid)}/messages?limit=50`, { headers: H });
    const cj = await cr.json().catch(() => ({}));
    const fresh = (cj.messages || []).filter((m) => !seen.has(m.id));
    const sysErr = fresh.find((m) => m.sender === '__system__' && /agent_error|unavailable|系统错误/.test(String(m.content || '')));
    const reply = fresh.find((m) => m.sender === 'happyclaw-agent' && String(m.content || '').trim());
    if (reply) return String(reply.content);
    if (sysErr) { const e = new Error(String(sysErr.content).slice(0, 300)); e.status = 502; throw e; }
  }
  const e = new Error(`核算专家响应超时（${Math.round(timeoutMs / 1000)}s）`); e.status = 504; throw e;
}

/** 前端 CSV 解析（服务端只接 JSON rows；xlsx 由前端先转二维数组） */
function parseCsvText(text) {
  const lines = String(text)
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (!lines.length) throw new Error('CSV 为空');
  // 简易解析：演示场景清单一般是 逗号/制表符 分隔，不处理引号内逗号的复杂情况
  const sep = lines[0].includes('\t') ? '\t' : ',';
  return lines.map((l) => l.split(sep).map((c) => c.trim().replace(/^"|"$/g, '')));
}


/* ── 估量项目（P0）────────────────────────────────────────────────────── */
/* 估量项目只有一态：出数即「已出数」（原来的 AI 出数/待复核/已复核三层已去掉；历史库里的旧值按同一态读） */
const MAT_STATUSES = new Set(['estimated']);
const CONFIDENCE = new Set(['clean_list', 'drawing', 'old_drawing', 'count_only']);
const BAND_OF = { clean_list: 0.1, drawing: 0.2, old_drawing: 0.3, count_only: null };
const newMatId = () => 'mp_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const nowIso = () => new Date().toISOString();
const numOrNull = (v) => (v === null || v === undefined || v === '' || Number.isNaN(Number(v)) ? null : Number(v));

/* ── SEC-01/02 最小 RBAC（按请求头 x-hj-role 识别角色，不破坏现有无头调用）──
   角色：admin（缺省）/ bidding 投标组 / tech 技术组 / hr 人事组。
   · 投标组不能读/改材质参数接口（SEC-01，403）
   · kb_assets.owner_scope 控制高敏素材可见性（SEC-02） */
const roleOf = (req) => String(req.headers['x-hj-role'] || '').trim().toLowerCase();
const normRole = (r) => (r === 'admin' || r === 'all' || !r ? 'admin' : r);

function audit(app, entity, entityId, action, fromValue, toValue, byUser) {
  db.prepare(
    'INSERT INTO audit_log (id, app, entity, entity_id, action, from_value, to_value, by_user, at) VALUES (?,?,?,?,?,?,?,?,?)',
  ).run(
    'au_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
    app, entity, entityId, action,
    fromValue == null ? null : String(fromValue),
    toValue == null ? null : String(toValue),
    byUser || null, nowIso(),
  );
}

/** 库行 → 前端对象。payload_json 里放 files/components/zones/params/traces 这些明细 */
function matOut(r) {
  let payload = {};
  if (r.payload_json) {
    try { payload = JSON.parse(r.payload_json) || {}; } catch { payload = {}; }
  }
  const base = {
    id: r.id,
    name: r.name,
    customer: r.customer || '',
    scene: r.scene,
    source: r.source || '',
    bidProjectKey: r.bid_project_id || undefined,
    confidence: r.confidence,
    completeness: r.completeness,
    deviceCount: r.device_count ?? 0,
    copperKg: r.copper_kg,
    steelKg: r.steel_kg,
    aluminumKg: r.aluminum_kg,
    stainlessKg: r.stainless_kg,
    actualKg: r.actual_kg,
    costYuan: r.cost_yuan,
    coefProduct: r.coef_product,
    /* 状态只有一态「已出数」：历史库里的 estimating/pending_review/reviewed 都按同一态返回 */
    status: 'estimated',
    reviewedBy: undefined,
    reviewedAt: undefined,
    note: r.note || '',
    caveat: r.caveat || null,
    updatedAt: r.updated_at,
    version: r.version ?? 1,
    deviceMismatch: payload.deviceMismatch ?? null,
    versions: payload.versions ?? [],
    devices: payload.devices ?? [],
    costBreakdown: payload.costBreakdown,
    files: payload.files,
    components: payload.components,
    conflicts: payload.conflicts,
    zones: payload.zones,
    nameplates: payload.nameplates,
    params: payload.params,
    traces: payload.traces,
  };
  return base;
}

function listMat(url) {
  const status = (url.searchParams.get('status') || '').trim();
  const q = (url.searchParams.get('q') || '').trim();
  let sql = 'SELECT * FROM mat_projects WHERE 1=1';
  const args = [];
  if (status) { sql += ' AND status = ?'; args.push(status); }
  if (q) { sql += ' AND (name LIKE ? OR customer LIKE ?)'; args.push(`%${q}%`, `%${q}%`); }
  sql += ' ORDER BY updated_at DESC LIMIT 500';
  return db.prepare(sql).all(...args).map(matOut);
}

/** 历史校准：预估 vs 实测，偏差与达标判定都在这算，前端不重复算一遍 */
function historyRows() {
  const rows = db
    .prepare(`SELECT * FROM mat_projects WHERE actual_kg IS NOT NULL ORDER BY updated_at DESC`)
    .all();
  return rows.map((r) => {
    const o = matOut(r);
    const est =
      o.copperKg != null || o.steelKg != null
        ? (o.copperKg || 0) + (o.steelKg || 0) + (o.aluminumKg || 0) + (o.stainlessKg || 0)
        : null;
    const actual = o.actualKg;
    const dev = est != null && actual != null && actual > 0 ? (est - actual) / actual : null;
    const band = BAND_OF[o.confidence] ?? null;
    const ok = dev != null && band != null ? Math.abs(dev) <= band : null;
    /* EST-H03 超差归因：不只标「超差」，给出主要偏差材质与可执行的复核建议 */
    let attribution = null;
    if (dev != null && ok === false) {
      const mats = [['铜', o.copperKg], ['钢', o.steelKg], ['铝', o.aluminumKg], ['不锈钢', o.stainlessKg]]
        .filter(([, v]) => v != null && v > 0)
        .sort((a, b) => b[1] - a[1]);
      const top = mats[0] ? mats[0][0] : '主材';
      attribution = {
        material: top,
        text: `主要偏差来自${top}（${top}估量占比最高）；常见原因：图纸余量/弯头未计、版本差、铭牌型号推定`,
        rule: `按「|偏差 ${(Math.abs(dev) * 100).toFixed(1)}%| > ±${Math.round((band || 0) * 100)}%」触发`,
        action: `复核${top}的图纸余量与现场实测，回填复测过磅或在参数库校正对应设备材质占比`,
      };
    }
    return { ...o, estKg: est, dev, band, ok, attribution, measuredCount: db.prepare('SELECT COUNT(*) AS n FROM mat_measurements WHERE project_id = ?').get(r.id).n };
  });
}

/* ── PERF-02 批量 DXF 解析：零依赖读 ASCII DXF 的图层表 / 实体段统计 ── */
function parseDxfText(text) {
  const lines = String(text || '').split(/\r?\n/).map((x) => x.trim());
  const layers = [];
  const entityCounts = {};
  let section = '';
  for (let i = 0; i + 1 < lines.length; i++) {
    if (lines[i] === '0' && lines[i + 1] === 'SECTION') {
      section = lines[i + 3] || '';
      i += 3;
      continue;
    }
    if (lines[i] === '0' && lines[i + 1] === 'ENDSEC') { section = ''; continue; }
    if (section === 'TABLES' && lines[i] === '0' && lines[i + 1] === 'LAYER') {
      // 往后找该 LAYER 记录的组码 2（图层名）
      for (let j = i + 2; j + 1 < Math.min(lines.length, i + 120); j++) {
        if (lines[j] === '0') break;
        if (lines[j] === '2') { layers.push(lines[j + 1]); break; }
      }
    }
    if (section === 'ENTITIES' && lines[i] === '0') {
      const t = lines[i + 1];
      if (t) entityCounts[t] = (entityCounts[t] || 0) + 1;
    }
  }
  const entities = Object.values(entityCounts).reduce((a, b) => a + b, 0);
  return {
    layers: layers.length,
    layersSample: layers.slice(0, 8),
    entities,
    inserts: entityCounts.INSERT || 0,
    lines: entityCounts.LINE || 0,
    polylines: (entityCounts.LWPOLYLINE || 0) + (entityCounts.POLYLINE || 0),
    texts: (entityCounts.TEXT || 0) + (entityCounts.MTEXT || 0),
    entityCounts,
  };
}

/* ── EST-D05 图纸质量兜底：质量不达标拒绝出量（不产生可疑数字）────── */
function qualityOf(files) {
  const list = Array.isArray(files) ? files : [];
  const bad = list.filter((f) => /图层错乱|乱层|未分层|文件损坏|乱码|无法解析/.test(`${f.name || ''} ${f.result || ''}`));
  const scans = list.filter((f) => f.kind === '扫描' || /扫描/.test(String(f.name || '')));
  const checks = [
    {
      key: 'layers',
      name: '图纸图层完整性',
      ok: bad.length === 0,
      detail: bad.length ? `发现质量异常文件：${bad.map((f) => f.name).join('、')}（图层错乱/损坏）` : `已检查 ${list.filter((f) => /dxf|cad|图纸/i.test(`${f.name || ''} ${f.kind || ''}`)).length} 份图纸，未发现图层错乱或损坏`,
    },
    {
      key: 'scan',
      name: '扫描件 / 手改图',
      ok: true,
      level: scans.length ? 'warn' : 'pass',
      detail: scans.length ? `扫描件 ${scans.length} 份：${scans.map((f) => `${f.name}（${f.result || '精度未标'}）`).join('；')}，手写修改处按「待确认」不自动采信` : '无扫描件',
    },
  ];
  const ok = checks.every((c) => c.ok);
  return { ok, canEstimate: ok, verdict: ok ? '可估量（可疑项按档位标注，不承诺精确值）' : '拒绝出量 · 转人工（图纸质量不达标，不产生可疑数字）', checks, checkedAt: nowIso() };
}

/* ── EST-R04 待确认清单：未决冲突 + 低置信铭牌 + 扫描手改 ─────────── */
function confirmListOf(projectRow) {
  let payload = {};
  try { payload = JSON.parse(projectRow.payload_json || '{}') || {}; } catch {}
  const items = [];
  for (const c of payload.conflicts || []) {
    if (c.resolved) continue;
    items.push({
      id: c.id, kind: c.kind, source: 'conflict', text: c.text, impact: c.impact,
      suggestion: c.kind === 'drawing_only' ? '以新版图纸为准 / 现场复核后决定计入或剔除' : c.kind === 'site_only' ? '以现场为准 / 补图后计入' : '拆机核验材质后确认',
    });
  }
  for (const n of payload.nameplates || []) {
    if (n.inferred || (n.conf ?? 1) < 0.6) {
      items.push({ id: `np_${n.group}`, kind: 'nameplate', source: 'nameplate', text: `铭牌置信度 ${n.conf}（${n.group} · ${n.model}）`, impact: '按同类均值推断，未采信', suggestion: '补拍铭牌特写后确认' });
    }
  }
  for (const f of payload.files || []) {
    if (f.kind === '扫描' || /手写/.test(String(f.result || ''))) {
      items.push({ id: `file_${f.name}`, kind: 'scan', source: 'file', text: `${f.name}：${f.result || '扫描件'}`, impact: '扫描/手写修改处不自动采信', suggestion: '人工核对原件后确认' });
    }
  }
  return { count: items.length, items, generatedAt: nowIso() };
}

/* ── KB-05 参数修改影响面：在估项目清单 + 按占比等比估算变化 ──────── */
function paramImpact(paramRow, nextPct) {
  const pcts = {
    steel: numOrNull(nextPct.steelPct) ?? paramRow.steel_pct,
    copper: numOrNull(nextPct.copperPct) ?? paramRow.copper_pct,
    alu: numOrNull(nextPct.aluPct) ?? paramRow.alu_pct,
    stainless: numOrNull(nextPct.stainlessPct) ?? paramRow.stainless_pct,
  };
  const active = db.prepare('SELECT * FROM mat_projects').all();
  const affected = [];
  for (const p of active) {
    let payload = {};
    try { payload = JSON.parse(p.payload_json || '{}') || {}; } catch {}
    const hit = (payload.params || []).find((x) => x && x.name === paramRow.name);
    if (!hit) continue;
    const before = { copperKg: p.copper_kg, steelKg: p.steel_kg, aluminumKg: p.aluminum_kg, stainlessKg: p.stainless_kg };
    const ratio = (oldP, newP) => (oldP > 0 && newP > 0 ? newP / oldP : 1);
    const rC = ratio(paramRow.copper_pct, pcts.copper);
    const rS = ratio(paramRow.steel_pct, pcts.steel);
    const rA = ratio(paramRow.alu_pct, pcts.alu);
    const rSS = ratio(paramRow.stainless_pct, pcts.stainless);
    const after = {
      copperKg: p.copper_kg == null ? null : Math.round(p.copper_kg * rC),
      steelKg: p.steel_kg == null ? null : Math.round(p.steel_kg * rS),
      aluminumKg: p.aluminum_kg == null ? null : Math.round(p.aluminum_kg * rA),
      stainlessKg: p.stainless_kg == null ? null : Math.round(p.stainless_kg * rSS),
    };
    affected.push({ id: p.id, name: p.name, status: p.status, before, after });
  }
  return { param: { id: paramRow.id, name: paramRow.name }, affected, affectedCount: affected.length, nextPct: pcts };
}

/* ── 路由 ────────────────────────────────────────────────────────────── */
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const path = url.pathname.replace(/\/+$/, '') || '/';

  if (req.method === 'OPTIONS') return json(res, 204, {});

  try {
    // 健康检查
    if (path === '/health') return json(res, 200, { ok: true, ts: Date.now() });

    // ── 估量项目（P0）────────────────────────────────────────────
    if (path === '/projects') {
      if (req.method === 'GET') return json(res, 200, { rows: listMat(url) });
      if (req.method !== 'POST') return json(res, 405, { error: 'GET / POST only' });
      const b = await readBody(req);
      const name = String(b.name || '').trim();
      if (!name) return json(res, 400, { error: 'name 必填' });
      const confidence = String(b.confidence || 'clean_list');
      if (!CONFIDENCE.has(confidence)) return json(res, 400, { error: `confidence 非法：${confidence}` });
      const id = newMatId();
      const at = nowIso();
      const payload = {
        versions: b.versions || [],
        devices: b.devices || [],
        deviceMismatch: b.deviceMismatch ?? null,
        costBreakdown: b.costBreakdown,
        files: b.files,
        components: b.components,
        conflicts: b.conflicts,
        zones: b.zones,
        nameplates: b.nameplates,
        params: b.params,
        traces: b.traces,
      };
      db.prepare(
        `INSERT INTO mat_projects
         (id, name, customer, scene, source, bid_project_id, confidence, completeness, device_count,
          copper_kg, steel_kg, aluminum_kg, stainless_kg, actual_kg, cost_yuan, coef_product,
          status, note, caveat, payload_json, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      ).run(
        id, name, b.customer || null, b.scene || 'bid', b.source || null, b.bidProjectId || null,
        confidence, Number(b.completeness) || null, Number(b.deviceCount) || 0,
        numOrNull(b.copperKg), numOrNull(b.steelKg), numOrNull(b.aluminumKg), numOrNull(b.stainlessKg),
        numOrNull(b.actualKg), numOrNull(b.costYuan), numOrNull(b.coefProduct),
        'estimated', b.note || null, b.caveat || null, JSON.stringify(payload), at, at,
      );
      audit('mat', 'mat_project', id, 'create', null, name, b.by);
      return json(res, 200, { created: true, id, project: matOut(db.prepare('SELECT * FROM mat_projects WHERE id = ?').get(id)) });
    }

    // /projects/:id
    const mProj = path.match(/^\/projects\/([^/]+)$/);
    if (mProj) {
      const id = decodeURIComponent(mProj[1]);
      const cur = db.prepare('SELECT * FROM mat_projects WHERE id = ?').get(id);
      if (!cur) return json(res, 404, { error: '项目不存在', id });
      if (req.method === 'GET') return json(res, 200, { project: matOut(cur) });
      if (req.method !== 'PATCH') return json(res, 405, { error: 'GET / PATCH only' });
      const b = await readBody(req);
      /* EX-04 乐观锁：带 version 的写入版本不一致返回 409，不静默覆盖 */
      if (b.version != null && Number(b.version) !== Number(cur.version ?? 1)) {
        return json(res, 409, {
          error: `版本冲突：项目已被他人修改（当前 v${cur.version ?? 1}，你提交的是 v${b.version}），请刷新后再改`,
          conflict: true,
          currentVersion: cur.version ?? 1,
          project: matOut(cur),
        });
      }
      const sets = [];
      const args = [];
      const changes = [];
      const put = (col, val) => { sets.push(`${col} = ?`); args.push(val); changes.push(`${col}:${cur[col]}→${val}`); };

      if (b.status != null) {
        const st = String(b.status);
        if (!MAT_STATUSES.has(st)) return json(res, 400, { error: `status 非法：${st}` });
        put('status', st);
      }
      if (b.actualKg !== undefined) put('actual_kg', numOrNull(b.actualKg));
      if (b.note !== undefined) put('note', b.note);
      if (b.completeness !== undefined) put('completeness', Number(b.completeness));
      if (b.copperKg !== undefined) put('copper_kg', numOrNull(b.copperKg));
      if (b.steelKg !== undefined) put('steel_kg', numOrNull(b.steelKg));
      // 设备台账通道（EST-C02）上传后会回填铝/不锈钢；此前 PATCH 白名单漏了这两列，
      // 铝被静默丢弃（点击验收发现），一并补上。
      if (b.aluminumKg !== undefined) put('aluminum_kg', numOrNull(b.aluminumKg));
      if (b.stainlessKg !== undefined) put('stainless_kg', numOrNull(b.stainlessKg));
      if (b.costYuan !== undefined) put('cost_yuan', numOrNull(b.costYuan));
      if (!sets.length) return json(res, 400, { error: '没有可更新字段' });
      sets.push('version = ?'); args.push(Number(cur.version ?? 1) + 1);
      sets.push('updated_at = ?'); args.push(nowIso()); args.push(id);
      db.prepare(`UPDATE mat_projects SET ${sets.join(', ')} WHERE id = ?`).run(...args);
      audit('mat', 'mat_project', id, b.status ? 'status' : 'update', null, changes.join('; '), b.by);
      return json(res, 200, { ok: true, project: matOut(db.prepare('SELECT * FROM mat_projects WHERE id = ?').get(id)) });
    }

    // /projects/:id/measurements —— 过磅回填；汇总写回 actual_kg
    const mMeas = path.match(/^\/projects\/([^/]+)\/measurements$/);
    if (mMeas) {
      const id = decodeURIComponent(mMeas[1]);
      const cur = db.prepare('SELECT * FROM mat_projects WHERE id = ?').get(id);
      if (!cur) return json(res, 404, { error: '项目不存在', id });
      if (req.method === 'GET') {
        const rows = db.prepare('SELECT * FROM mat_measurements WHERE project_id = ? ORDER BY weighed_at DESC').all(id);
        return json(res, 200, { rows });
      }
      if (req.method !== 'POST') return json(res, 405, { error: 'GET / POST only' });
      const b = await readBody(req);
      const kg = numOrNull(b.actualKg);
      if (!(kg > 0)) return json(res, 400, { error: 'actualKg 必须是正数（kg）' });
      const mid = 'ms_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
      db.prepare(
        'INSERT INTO mat_measurements (id, project_id, actual_kg, weighed_at, scale_no, operator, note, created_at) VALUES (?,?,?,?,?,?,?,?)',
      ).run(mid, id, kg, String(b.weighedAt || nowIso().slice(0, 10)), b.scaleNo || null, b.operator || null, b.note || null, nowIso());
      // 汇总：所有批次之和
      const sum = db.prepare('SELECT SUM(actual_kg) AS s FROM mat_measurements WHERE project_id = ?').get(id).s;
      db.prepare('UPDATE mat_projects SET actual_kg = ?, updated_at = ? WHERE id = ?').run(sum, nowIso(), id);
      audit('mat', 'mat_project', id, 'weigh', cur.actual_kg, kg, b.operator);
      return json(res, 200, { ok: true, id: mid, actualKg: sum, project: matOut(db.prepare('SELECT * FROM mat_projects WHERE id = ?').get(id)) });
    }

    // ── 验收数据清理（verify.mjs 收尾用）───────────────────────────
    if (path === '/admin/cleanup-verify') {
      if (req.method !== 'POST') return json(res, 405, { error: 'POST only' });
      if (process.env.MAT_ALLOW_CLEANUP === '0') return json(res, 403, { error: '清理已禁用' });
      /* 只清脚本自建的白名单形态：名字以「验收」开头，或名字带「（验证样本）」标记。
         绝不能用 %B/%C 这类模糊匹配 —— 会误删「黄骅港…B 区」之类的真实项目。 */
      /* 估量项目没有 project_key，用显式标记「【验证】」前缀；不用「验收%」——
         那是可能出现在真实项目名里的词。 */
      const rows = db.prepare("SELECT id FROM mat_projects WHERE name LIKE '【验证】%'").all();
      let removed = 0;
      for (const r of rows) {
        db.prepare('DELETE FROM mat_measurements WHERE project_id = ?').run(r.id);
        db.prepare('DELETE FROM audit_log WHERE entity_id = ?').run(r.id);
        db.prepare('DELETE FROM mat_projects WHERE id = ?').run(r.id);
        removed++;
      }
      /* 验收自建的素材/引用也要带走（INT-04 中标归档、KB 测试会写知识库） */
      const kbs = db.prepare("SELECT id FROM kb_assets WHERE title LIKE '【验证】%'").all();
      for (const k of kbs) {
        db.prepare('DELETE FROM kb_refs WHERE asset_id = ?').run(k.id);
        db.prepare("DELETE FROM audit_log WHERE entity = 'kb_asset' AND entity_id = ?").run(k.id);
        db.prepare('DELETE FROM kb_assets WHERE id = ?').run(k.id);
      }
      const cats = db.prepare("SELECT id FROM kb_categories WHERE name LIKE '【验证】%'").all();
      for (const c of cats) db.prepare('DELETE FROM kb_categories WHERE id = ?').run(c.id);
      const tps = db.prepare("SELECT id FROM kb_material_params WHERE name LIKE '【验证】%'").all();
      for (const p of tps) {
        db.prepare('DELETE FROM kb_param_changes WHERE param_id = ?').run(p.id);
        db.prepare("DELETE FROM audit_log WHERE entity_id = ?").run(p.id);
        db.prepare('DELETE FROM kb_material_params WHERE id = ?').run(p.id);
      }
      return json(res, 200, { ok: true, removed, kbRemoved: kbs.length });
    }

    // ── 知识库（KB-01～10）────────────────────────────────────────
    if (path === '/kb/overview') {
      if (req.method !== 'GET') return json(res, 405, { error: 'GET only' });
      const cnt = (sql, ...a) => db.prepare(sql).get(...a).c;
      const now = Date.now();
      const certs = db.prepare("SELECT id, title, expires_at FROM kb_assets WHERE kind='certificate' AND status<>'archived'").all();
      const soon = (days) => certs.filter((c) => {
        if (!c.expires_at) return false;
        const d = (new Date(c.expires_at).getTime() - now) / 86400000;
        return d >= 0 && d <= days;
      }).length;
      return json(res, 200, {
        assets: {
          bid_material: cnt("SELECT COUNT(*) c FROM kb_assets WHERE kind='bid_material' AND status<>'archived'"),
          material_param: cnt('SELECT COUNT(*) c FROM kb_material_params'),
          certificate: certs.length,
          archived: cnt("SELECT COUNT(*) c FROM kb_assets WHERE status='archived'"),
        },
        refs: cnt('SELECT COUNT(*) c FROM kb_refs'),
        cert: {
          expired: certs.filter((c) => c.expires_at && new Date(c.expires_at).getTime() < now).length,
          in30: soon(30),
          in90: soon(90),
        },
        recent: db.prepare('SELECT id, kind, title, updated_at FROM kb_assets ORDER BY updated_at DESC LIMIT 5').all(),
      });
    }

    // KB-01 统一检索：三类资产一次命中
    if (path === '/kb/search') {
      if (req.method !== 'GET') return json(res, 405, { error: 'GET only' });
      const q = (url.searchParams.get('q') || '').trim();
      const kind = url.searchParams.get('kind') || '';
      const includeArchived = url.searchParams.get('includeArchived') === '1';
      const role = normRole(roleOf(req));
      const like = `%${q}%`;
      const args = [];
      let sql = `SELECT id, kind, category, title, summary, tags, expires_at, status, ref_count, updated_at, owner_scope
                 FROM kb_assets WHERE 1=1`;
      if (!includeArchived) sql += " AND status <> 'archived'";
      if (role !== 'admin') { sql += " AND COALESCE(owner_scope,'all') IN ('all', ?)"; args.push(role); }
      if (kind) { sql += ' AND kind = ?'; args.push(kind); }
      if (q) { sql += ' AND (title LIKE ? OR summary LIKE ? OR tags LIKE ?)'; args.push(like, like, like); }
      sql += ' ORDER BY ref_count DESC, updated_at DESC LIMIT 100';
      const assets = db.prepare(sql).all(...args).map((r) => ({
        id: r.id, kind: r.kind, category: r.category, title: r.title, summary: r.summary,
        tags: r.tags ? JSON.parse(r.tags) : [], expiresAt: r.expires_at, status: r.status,
        refCount: r.ref_count, updatedAt: r.updated_at, ownerScope: r.owner_scope || 'all',
      }));
      let params2 = [];
      if ((!kind || kind === 'material_param') && normRole(roleOf(req)) !== 'bidding') {
        let psql = 'SELECT * FROM kb_material_params';
        if (q) { psql += ' WHERE name LIKE ? OR spec LIKE ?'; params2 = [like, like]; }
        params2 = db.prepare(psql + ' LIMIT 50').all(...params2).map((r) => ({
          id: r.id, kind: 'material_param', title: r.name, category: '材质参数',
          summary: `${r.spec || ''} · 钢${r.steel_pct ?? '—'}% 铜${r.copper_pct ?? '—'}%`,
          steelPct: r.steel_pct, copperPct: r.copper_pct, aluPct: r.alu_pct,
          stainlessPct: r.stainless_pct, unitWeight: r.unit_weight, deviation: r.deviation,
        }));
      }
      return json(res, 200, { q, assets, params: params2 });
    }

    // KB-02 素材入库 / KB-04 材质参数新增 / KB-06 证照新增
    if (path === '/kb/assets' && req.method === 'POST') {
      const b = await readBody(req);
      const kind = String(b.kind || '');
      if (!['bid_material', 'certificate'].includes(kind)) return json(res, 400, { error: 'kind 必须是 bid_material / certificate' });
      if (!b.title) return json(res, 400, { error: 'title 必填' });
      if (kind === 'certificate' && !b.expiresAt) return json(res, 400, { error: '证照必须填有效期 expiresAt' });
      const id = 'kb_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
      const at = nowIso();
      db.prepare(
        `INSERT INTO kb_assets (id, kind, category, title, summary, tags, content, owner_scope, expires_at, cert_no, status, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      ).run(id, kind, b.category || null, b.title, b.summary || null,
        JSON.stringify(b.tags || []), b.content || null, b.ownerScope || 'all',
        b.expiresAt || null, b.certNo || null, 'active', at, at);
      audit('mat', 'kb_asset', id, 'create', null, `${kind}:${b.title}`, b.by);
      return json(res, 200, { ok: true, id });
    }

    if (path === '/kb/params' && req.method === 'POST') {
      if (normRole(roleOf(req)) === 'bidding') return json(res, 403, { error: '无权限：材质参数接口仅授权角色可访问（SEC-01）' });
      const b = await readBody(req);
      if (!b.name) return json(res, 400, { error: 'name 必填' });
      const id = 'kp_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
      const at = nowIso();
      db.prepare(
        `INSERT INTO kb_material_params (id, name, spec, steel_pct, copper_pct, alu_pct, stainless_pct, unit_weight, deviation, samples, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      ).run(id, b.name, b.spec || null, numOrNull(b.steelPct), numOrNull(b.copperPct),
        numOrNull(b.aluPct), numOrNull(b.stainlessPct), b.unitWeight || null, b.deviation || null,
        Number(b.samples) || 0, at, at);
      audit('mat', 'kb_param', id, 'create', null, b.name, b.by);
      return json(res, 200, { ok: true, id });
    }

    // KB-06 证照台账（含效期分档）
    if (path === '/kb/certificates') {
      if (req.method !== 'GET') return json(res, 405, { error: 'GET only' });
      const now = Date.now();
      const includeArchived = url.searchParams.get('includeArchived') === '1';
      const role = normRole(roleOf(req));
      let csql = "SELECT * FROM kb_assets WHERE kind='certificate'";
      if (!includeArchived) csql += " AND status <> 'archived'";
      const cargs = [];
      if (role !== 'admin') { csql += " AND COALESCE(owner_scope,'all') IN ('all', ?)"; cargs.push(role); }
      csql += ' ORDER BY expires_at ASC';
      const rows = db.prepare(csql).all(...cargs);
      return json(res, 200, {
        rows: rows.map((r) => {
          const d = r.expires_at ? Math.floor((new Date(r.expires_at).getTime() - now) / 86400000) : null;
          const level = r.status === 'archived' ? 'archived' : d == null ? 'unknown' : d < 0 ? 'expired' : d <= 30 ? 'in30' : d <= 90 ? 'in90' : 'ok';
          return { id: r.id, title: r.title, certNo: r.cert_no, expiresAt: r.expires_at, daysLeft: d, level, status: r.status, refCount: r.ref_count, ownerScope: r.owner_scope || 'all' };
        }),
      });
    }

    // KB-07 证照可用性校验（投标侧拦截用）
    if (path === '/kb/cert-check') {
      if (req.method !== 'GET') return json(res, 405, { error: 'GET only' });
      const id = url.searchParams.get('id') || '';
      const row = db.prepare('SELECT * FROM kb_assets WHERE id = ?').get(id);
      if (!row) return json(res, 404, { error: '证照不存在', id });
      const d = row.expires_at ? Math.floor((new Date(row.expires_at).getTime() - Date.now()) / 86400000) : null;
      return json(res, 200, {
        id, title: row.title, expiresAt: row.expires_at, daysLeft: d,
        usable: d != null && d >= 0,
        note: d == null ? '未填有效期，无法判定' : d < 0 ? `已过期 ${-d} 天` : `${d} 天后到期`,
      });
    }

    // KB-08 引用留痕：记录 + 反查
    if (path === '/kb/refs') {
      if (req.method === 'POST') {
        const b = await readBody(req);
        if (!b.assetId || !b.entityId) return json(res, 400, { error: 'assetId / entityId 必填' });
        const id = 'kr_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
        db.prepare('INSERT INTO kb_refs (id, asset_id, app, entity_id, where_text, at) VALUES (?,?,?,?,?,?)')
          .run(id, b.assetId, b.app || 'bid', b.entityId, b.where || null, nowIso());
        db.prepare('UPDATE kb_assets SET ref_count = ref_count + 1 WHERE id = ?').run(b.assetId);
        return json(res, 200, { ok: true, id });
      }
      if (req.method === 'GET') {
        const assetId = url.searchParams.get('assetId');
        const entityId = url.searchParams.get('entityId');
        let sql = 'SELECT * FROM kb_refs';
        const args = [];
        if (assetId) { sql += ' WHERE asset_id = ?'; args.push(assetId); }
        else if (entityId) { sql += ' WHERE entity_id = ?'; args.push(entityId); }
        sql += ' ORDER BY at DESC LIMIT 100';
        return json(res, 200, { rows: db.prepare(sql).all(...args) });
      }
      if (req.method === 'DELETE') {
        const b = await readBody(req);
        let targets = [];
        if (b.id) {
          const r = db.prepare('SELECT * FROM kb_refs WHERE id = ?').get(String(b.id));
          if (r) targets = [r];
        } else if (b.entityId) {
          targets = db.prepare('SELECT * FROM kb_refs WHERE entity_id = ?').all(String(b.entityId));
        } else if (b.assetId) {
          targets = db.prepare('SELECT * FROM kb_refs WHERE asset_id = ?').all(String(b.assetId));
        } else {
          return json(res, 400, { error: 'id / entityId / assetId 任一必填' });
        }
        for (const t of targets) {
          db.prepare('DELETE FROM kb_refs WHERE id = ?').run(t.id);
          db.prepare('UPDATE kb_assets SET ref_count = MAX(0, COALESCE(ref_count,0) - 1) WHERE id = ?').run(t.asset_id);
        }
        return json(res, 200, { ok: true, removed: targets.length });
      }
      return json(res, 405, { error: 'GET / POST / DELETE only' });
    }

    // ── 估量结果同步到投标项目（INT-01）──────────────────────────
    const mSync = path.match(/^\/projects\/([^/]+)\/sync-bid$/);
    if (mSync) {
      if (req.method !== 'POST') return json(res, 405, { error: 'POST only' });
      const id = decodeURIComponent(mSync[1]);
      const cur = db.prepare('SELECT * FROM mat_projects WHERE id = ?').get(id);
      if (!cur) return json(res, 404, { error: '项目不存在', id });
      if (!cur.bid_project_id) return json(res, 400, { error: '该项目不是从投标转入的，没有可同步的目标' });
      const total =
        (cur.copper_kg || 0) + (cur.steel_kg || 0) + (cur.aluminum_kg || 0) + (cur.stainless_kg || 0);
      const target = (process.env.BID_API_URL || 'http://127.0.0.1:9207') + `/projects/${encodeURIComponent(cur.bid_project_id)}/estimation`;
      try {
        const r = await fetch(target, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            matProjectId: cur.id,
            copperKg: cur.copper_kg,
            steelKg: cur.steel_kg,
            aluminumKg: cur.aluminum_kg,
            stainlessKg: cur.stainless_kg,
            totalKg: total,
            costYuan: cur.cost_yuan,
            confidence: cur.confidence,
            by: 'system',
          }),
        });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const bj = await r.json().catch(() => ({}));
        audit('mat', 'mat_project', id, 'sync_bid', null, cur.bid_project_id, 'system');
        return json(res, 200, { ok: true, totalKg: total, bidProjectId: cur.bid_project_id, bidStatus: bj.status || null });
      } catch (e) {
        return json(res, 502, { error: `同步失败：${String(e.message).slice(0, 120)}` });
      }
    }

    // ── 历史校准 ──────────────────────────────────────────────────
    if (path === '/history') {
      if (req.method !== 'GET') return json(res, 405, { error: 'GET only' });
      const rows = historyRows();
      const withDev = rows.filter((x) => x.dev != null);
      const avg = withDev.length ? withDev.reduce((s, x) => s + Math.abs(x.dev), 0) / withDev.length : null;
      return json(res, 200, {
        rows,
        stats: {
          total: rows.length,
          samples: withDev.length,
          avgDev: avg,
          pass: withDev.filter((x) => x.ok).length,
          pending: rows.length - withDev.length,
        },
      });
    }

    /* ══ 2026-12-16 方案A：详情页上传资料/照片 → 核算专家识别 → 结果写回项目 ══
       2026-12-16 第二版：上传只登记（可多次累加），在资料清单点「开始评估」统一识别；可删行、可重新评估
         POST   /projects/:id/uploads           只落盘登记 + 缩略图（不送识别）
         POST   /projects/:id/uploads/evaluate  当前待评估资料一次送核算专家（最多 6 份）
         DELETE /projects/:id/uploads/:fid      删除页面上传资料（内置演示资料不可删）
       - 文件落到 haijiang/db/mat_uploads/<projectId>/
       - 图片随消息作为附件发给核算专家；清单/台账文本、DXF 统计作为文本随消息发送
       - 专家只回 JSON；后端解析后写回 payload.files（逐份结果）；失败不编造，标原因可重试 */
    {
      /* 资料清单缩略图 / 大图：读取本地上传落盘的图片（只允许本项目目录内的图片文件） */
      const mRaw = path.match(/^\/projects\/([^/]+)\/uploads\/raw$/);
      if (mRaw && req.method === 'GET') {
        const id = decodeURIComponent(mRaw[1]);
        const file = String(url.searchParams.get('file') || '');
        if (!file || /[\\/]/.test(file) || file.includes('..')) return json(res, 400, { error: 'file 非法' });
        if (!/\.(png|jpe?g|webp|bmp|gif)$/i.test(file)) return json(res, 400, { error: '仅支持图片预览' });
        const full = nodePath.join(MAT_UPLOAD_DIR, id, file);
        if (!fs.existsSync(full)) return json(res, 404, { error: '文件不存在' });
        const buf = fs.readFileSync(full);
        const mime = /\.png$/i.test(file) ? 'image/png' : /\.webp$/i.test(file) ? 'image/webp' : /\.bmp$/i.test(file) ? 'image/bmp' : /\.gif$/i.test(file) ? 'image/gif' : 'image/jpeg';
        res.writeHead(200, { 'content-type': mime, 'content-length': buf.length, 'cache-control': 'private, max-age=300' });
        return res.end(buf);
      }

      /* ── 2026-12-16 第二版：先上传登记（可多次累加）→ 一起评估 → 可删除 / 重新评估 ──
         · POST   /projects/:id/uploads           { files:[{name,mime,dataBase64}] } 只登记落盘 + 缩略图，不送识别
         · POST   /projects/:id/uploads/evaluate  { all?:boolean, ids?:string[] } 把当前清单待评估资料一次送核算专家
         · DELETE /projects/:id/uploads/:fid      删除一条页面上传的资料（内置演示资料不可删）
         · 同名文件按内容哈希区分：同名同内容 → 覆盖原条并重置为待评估；同名不同内容 → 另起一条，显示名自动加 (2)/(3)
         · 单次评估最多 6 份（超出提示先删除） */
      const UP_MAX = 6;
      const kindForUp = (name, mime) => {
        const n = String(name || '').toLowerCase();
        if (/\.(png|jpe?g|webp|bmp|gif)$/.test(n) || /^image\//.test(String(mime || ''))) return /航拍|正射/.test(String(name)) ? '航拍' : '照片';
        if (n.endsWith('.dxf')) return 'CAD';
        if (n.endsWith('.pdf')) return 'PDF';
        if (/\.(csv|tsv|txt|xlsx|xls)$/.test(n)) return '台账';
        return '扫描';
      };
      const readPl = (cur) => {
        let pl = {};
        try { pl = JSON.parse(cur.payload_json || '{}') || {}; } catch { pl = {}; }
        if (!Array.isArray(pl.files)) pl.files = [];
        return pl;
      };
      const savePl = (id, pl) => db.prepare('UPDATE mat_projects SET payload_json = ?, version = COALESCE(version,1) + 1, updated_at = ? WHERE id = ?')
        .run(JSON.stringify(pl), nowIso(), id);
      const upRows = (pl) => pl.files.filter((f) => f && f.source === '页面上传');
      const imgMimeOf = (name) => /\.png$/i.test(name) ? 'image/png' : /\.webp$/i.test(name) ? 'image/webp' : /\.bmp$/i.test(name) ? 'image/bmp' : /\.gif$/i.test(name) ? 'image/gif' : 'image/jpeg';
      const mkPreview = (id, stored) => `/mat-api/projects/${encodeURIComponent(id)}/uploads/raw?file=${encodeURIComponent(stored)}`;
      const mkId = () => 'f_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      const isImgRec = (name, kind) => /^(照片|航拍)$/.test(String(kind || '')) || /\.(png|jpe?g|webp|bmp|gif)$/i.test(String(name || ''));
      const uniqName = (pl, orig) => {
        const names = new Set(pl.files.map((f) => f && f.name));
        if (!names.has(orig)) return orig;
        const m = orig.match(/^(.*?)(\.[^.]+)?$/);
        const stem = m[1] || orig; const ext = m[2] || '';
        for (let n = 2; n < 100; n++) { const cand = `${stem}(${n})${ext}`; if (!names.has(cand)) return cand; }
        return `${stem}(${Date.now().toString(36)})${ext}`;
      };
      const PENDING_TEXT = '待识别（点「开始识别」后由核算专家识别）';

      /* ── 铭牌/照片识别 → 匹配知识库参数 → 折算金属量（推断档 drawing ±20%，标「推断」留溯源）
         口径（2026-12-16 与用户确认）：
         · 识别出的设备名/型号 匹配 kb_material_params（型号 token 优先，其次中文品名/别名；排除"电缆桥架"误命中"电缆"）
         · 总重：铭牌重量优先（与知识库单重差 >10% 时在溯源里写明冲突并按铭牌计）；无铭牌用知识库单重
         · 材质占比取知识库；知识库单重按米计（如 6.9 kg/m）或多为一台的资料 → 不入主数，列「待补」
         · 同一批资料互相参考：同一设备数量取各资料识别数量的最大值（避免同一台设备在多张图/铭牌里重复计数） */
      const KB_SYN = {
        '三相异步电机': ['三相异步电机', '三相异步电动机', '异步电机', '异步电动机', '电动机', '电机'],
        '低压配电柜': ['低压配电柜', '配电柜', '开关柜', '动力柜'],
        '干式变压器': ['干式变压器', '变压器'],
        '板式冷却器': ['板式冷却器', '冷却器'],
        '动力电缆': ['动力电缆', '电力电缆', '电缆'],
        '除尘机组': ['除尘机组', '除尘器', '除尘'],
      };
      const KB_EXCLUDE = {
        '动力电缆': ['桥架'],
        '三相异步电机': ['发电机', '发电机组'],
      };
      const kbMainLabel = (label) => String(label || '').split(/[（(【\[，,;；:：]/)[0].trim();
      const fmtKg = (kg) => (kg >= 1000 ? `${(kg / 1000).toFixed(2).replace(/0+$/, '').replace(/\.$/, '')} t` : `${Math.round(kg)} kg`);
      const parseKbUnitKg = (unitWeight) => {
        const t = String(unitWeight || '').trim();
        if (!t) return null;
        const perMeter = /(kg|千克|公斤)\s*\/\s*m|每米/i.test(t);
        const m = t.match(/(\d+(?:\.\d+)?)\s*(kg|千克|公斤|t|吨)/i);
        if (!m) return null;
        const kg = /kg|千克|公斤/i.test(m[2]) ? Number(m[1]) : Number(m[1]) * 1000;
        return { kg, perMeter };
      };
      const npWeightKgOf = (f) => {
        const text = `${f.result || ''} ${f.note || ''}`;
        const m = text.match(/(?:原重|重量|自重|净重)\s*[:：]?\s*([0-9]+(?:\.[0-9]+)?)\s*(kg|千克|公斤|t|吨)/i);
        if (!m) return null;
        return /kg|千克|公斤/i.test(m[2]) ? Number(m[1]) : Number(m[1]) * 1000;
      };
      const kbFindFor = (label, kb) => {
        const main = kbMainLabel(label);
        if (!main) return null;
        const up = main.toUpperCase().replace(/\s+/g, '').replace(/[-×—]/g, '');
        for (const k of kb) {
          for (const tok of String(k.spec || '').split(/[\/\s]+/)) {
            const core = tok.toUpperCase().replace(/[-×—\s]/g, '');
            if (core.length >= 4 && /[A-Z]/.test(core) && /\d/.test(core) && up.includes(core)) return k;
          }
        }
        for (const k of kb) {
          const syns = KB_SYN[k.name] || [k.name];
          const ex = KB_EXCLUDE[k.name] || [];
          if (ex.some((w) => main.includes(w))) continue;
          if (syns.some((w) => main.includes(w))) return k;
        }
        return null;
      };
      const inferReport = (files) => {
        const evaluated = (files || []).filter((f) => f && f.state === 'done' && Array.isArray(f.items) && f.items.length);
        if (!evaluated.length) return null;
        const kb = db.prepare('SELECT * FROM kb_material_params').all();
        const devMap = new Map();
        const unmatched = [];
        for (const f of evaluated) {
          const isNp = /铭牌/.test(`${f.result || ''}`) || /铭牌/.test(String(f.name || ''));
          const npKg = isNp ? npWeightKgOf(f) : null;
          for (const it of f.items) {
            const label = String(it?.label || '').trim();
            const k = kbFindFor(label, kb);
            const cnt = it?.count != null && Number.isFinite(Number(it.count)) && Number(it.count) > 0 ? Number(it.count) : null;
            if (!k) { if (label) unmatched.push({ label, from: f.name }); continue; }
            let d = devMap.get(k.id);
            if (!d) { d = { kb: k, qty: 0, qtySrc: null, qtyConf: null, npKg: null, npFile: null, npConf: null, seen: [] }; devMap.set(k.id, d); }
            d.seen.push(`${f.name}${cnt != null ? `（${cnt}）` : ''}`);
            if (cnt != null && cnt > d.qty) { d.qty = cnt; d.qtySrc = f.name; d.qtyConf = it?.confidence ?? null; }
            if (npKg != null && d.npKg == null) { d.npKg = npKg; d.npFile = f.name; d.npConf = it?.confidence ?? null; }
          }
        }
        let c = 0; let s = 0; let a = 0; let ss = 0; let devCount = 0;
        const has = { copper: false, steel: false, alu: false, stainless: false };
        const traces = []; const params = []; const devices = [];
        for (const d of devMap.values()) {
          const kbKg = parseKbUnitKg(d.kb.unit_weight);
          let unitKg = null; let unitSrc = '';
          if (d.npKg != null) {
            unitKg = d.npKg;
            const conflict = kbKg && !kbKg.perMeter && kbKg.kg > 0 && Math.abs(d.npKg - kbKg.kg) / kbKg.kg > 0.1;
            unitSrc = conflict ? `铭牌单重 ${fmtKg(d.npKg)}（知识库单重 ${d.kb.unit_weight} 不一致，按铭牌计）` : `铭牌单重 ${fmtKg(d.npKg)}`;
          } else if (kbKg && !kbKg.perMeter && kbKg.kg > 0) {
            unitKg = kbKg.kg; unitSrc = `知识库单重 ${d.kb.unit_weight}`;
          }
          if (!unitKg || !d.qty) {
            unmatched.push({ label: `${d.kb.name} ${d.kb.spec || ''}`.trim(), from: d.qtySrc || d.seen[0] || '', reason: !unitKg ? (kbKg?.perMeter ? '单重按米计，需长度' : '缺单重') : '识别到设备但台数未确定，需人工确认数量' });
            continue;
          }
          const total = d.qty * unitKg;
          devCount += d.qty;
          devices.push({ type: d.kb.name, spec: d.kb.spec, qty: d.qty, unitKg: Math.round(unitKg), unitWeightSource: d.npKg != null ? 'nameplate' : 'kb' });
          params.push({ kbId: d.kb.id, name: d.kb.name, spec: d.kb.spec, steel: d.kb.steel_pct, copper: d.kb.copper_pct, alu: d.kb.alu_pct, stainless: d.kb.stainless_pct, unitWeight: d.kb.unit_weight, deviation: d.kb.deviation });
          const qtyConf = d.qtyConf;
          const confNote = qtyConf != null && qtyConf < 0.7 ? `数量置信度 ${qtyConf}，建议现场核对` : (qtyConf != null ? `数量置信度 ${qtyConf}` : '数量来自识别结果');
          for (const [mat, pct] of [['铜', d.kb.copper_pct], ['钢', d.kb.steel_pct], ['铝', d.kb.alu_pct], ['不锈钢', d.kb.stainless_pct]]) {
            if (pct == null) continue;
            const kg = (total * Number(pct)) / 100;
            if (mat === '铜') { c += kg; has.copper = true; }
            else if (mat === '钢') { s += kg; has.steel = true; }
            else if (mat === '铝') { a += kg; has.alu = true; }
            else { ss += kg; has.stainless = true; }
            const tons = kg / 1000;
            traces.push({
              material: mat,
              text: `${d.kb.name}${d.kb.spec ? ` ${d.kb.spec}` : ''}：识别 ${d.qty} 台 × ${unitSrc} × ${mat}占比 ${pct}% = ${tons >= 10 ? Math.round(tons).toLocaleString('zh-CN') : tons.toFixed(2)} t`,
              source: `资料清单「${d.qtySrc || d.seen[0]}」识别（${confNote}）${d.npKg != null && d.npFile ? ` · 铭牌「${d.npFile}」` : ''} · 知识库参数 ${d.kb.id}${d.npKg != null ? '（单重以铭牌为准）' : ''} · 按知识库参数推断`,
            });
          }
        }
        if (!devices.length) return null;
        if (unmatched.length) {
          const names = [...new Set(unmatched.filter((u) => !u.reason).map((u) => kbMainLabel(u.label) || u.label).filter(Boolean))];
          const reasons = unmatched.filter((u) => u.reason).map((u) => `${u.label}（${u.reason}）`);
          const parts = [];
          if (names.length) parts.push(`未命中参数库 ${names.length} 项：${names.slice(0, 10).join('、')}${names.length > 10 ? ' 等' : ''}`);
          if (reasons.length) parts.push(`已命中参数库但暂不能计入：${reasons.join('、')}`);
          traces.push({
            material: '待补',
            text: `以下识别项未计入主数——${parts.join('；')}`,
            source: '来自资料清单识别结果 · 未命中项需补参数库单重/材质占比；台数未定项请现场核对后确认数量（或补拍能数清台数的照片）',
          });
        }
        return {
          copperKg: has.copper ? Math.round(c) : null,
          steelKg: has.steel ? Math.round(s) : null,
          aluminumKg: has.alu ? Math.round(a) : null,
          stainlessKg: has.stainless ? Math.round(ss) : null,
          deviceCount: devCount, confidence: 'drawing',
          traces, params, devices,
        };
      };

      const mUp = path.match(/^\/projects\/([^/]+)\/uploads$/);
      if (mUp && req.method === 'POST') {
        const id = decodeURIComponent(mUp[1]);
        const cur = db.prepare('SELECT * FROM mat_projects WHERE id = ?').get(id);
        if (!cur) return json(res, 404, { error: '项目不存在', id });
        let b;
        try { b = await readBody(req, 48 * 1024 * 1024); } catch { return json(res, 413, { error: '文件过大（单次上限约 48MB）' }); }
        const inFiles = Array.isArray(b.files) ? b.files.slice(0, 10) : [];
        if (!inFiles.length) return json(res, 400, { error: 'files 必填（[{ name, dataBase64 }]）' });

        const pl = readPl(cur);
        const existing = upRows(pl);
        const room = UP_MAX - existing.length;
        if (room <= 0) return json(res, 400, { error: `资料清单里已有 ${existing.length} 份上传资料（单次识别上限 ${UP_MAX} 份），请先删除不需要的资料再上传` });
        if (inFiles.length > room) return json(res, 400, { error: `当前最多还能上传 ${room} 份（单次识别上限 ${UP_MAX} 份），本次选了 ${inFiles.length} 份，请删减后再上传` });

        const dir = nodePath.join(MAT_UPLOAD_DIR, id);
        try { fs.mkdirSync(dir, { recursive: true }); } catch {}
        const stamp = Date.now().toString(36) + Math.random().toString(36).slice(2, 4);
        const added = [];
        for (let i = 0; i < inFiles.length; i++) {
          const rawName = String(inFiles[i].name || `file_${i + 1}`).replace(/[\\/]/g, '_').slice(0, 140);
          const mime = String(inFiles[i].mime || '');
          const b64 = String(inFiles[i].dataBase64 || '').replace(/^data:[^;]+;base64,/, '');
          const buf = Buffer.from(b64, 'base64');
          if (!buf.length) return json(res, 400, { error: `「${rawName}」是空文件，请换一个文件` });
          const hash = createHash('sha256').update(buf).digest('hex').slice(0, 24);
          /* 同名判断优先比哈希：同内容 → 覆盖原条（重置为待评估）；不同内容 → 另起一条，名字加序号 */
          const same = pl.files.find((f) => f && f.source === '页面上传' && (f.origName || f.name) === rawName && f.hash === hash);
          const kind = kindForUp(rawName, mime);
          const storedName = `${stamp}${i}_${rawName}`;
          try { fs.writeFileSync(nodePath.join(dir, storedName), buf); } catch { return json(res, 500, { error: `「${rawName}」保存失败，请重试` }); }
          const preview = isImgRec(rawName, kind) ? mkPreview(id, storedName) : undefined;
          if (same) {
            const oldStored = same.stored;
            Object.assign(same, {
              kind, stored: storedName, preview, hash, size: buf.length, mime,
              state: 'pending', ok: false, result: PENDING_TEXT, items: [], note: '',
              at: nowIso(), version: '本次上传',
            });
            if (oldStored && oldStored !== storedName) { try { fs.unlinkSync(nodePath.join(dir, oldStored)); } catch {} }
            added.push({ id: same.id, name: same.name, replaced: true });
          } else {
            const display = uniqName(pl, rawName);
            const rec = {
              id: mkId(), name: display, origName: rawName, kind, state: 'pending', ok: false,
              result: PENDING_TEXT, items: [], note: '',
              version: '本次上传', at: nowIso(), source: '页面上传', stored: storedName, hash, size: buf.length, mime,
              ...(preview ? { preview } : {}),
            };
            pl.files.push(rec);
            added.push({ id: rec.id, name: display, replaced: false });
          }
        }
        savePl(id, pl);
        audit('mat', 'mat_project', id, 'upload_register', null, `${added.length}份 待评估`, 'mat-api');
        return json(res, 200, { ok: true, added: added.length, items: added, project: matOut(db.prepare('SELECT * FROM mat_projects WHERE id = ?').get(id)) });
      }

      const mUpEval = path.match(/^\/projects\/([^/]+)\/uploads\/evaluate$/);
      if (mUpEval && req.method === 'POST') {
        const id = decodeURIComponent(mUpEval[1]);
        const cur = db.prepare('SELECT * FROM mat_projects WHERE id = ?').get(id);
        if (!cur) return json(res, 404, { error: '项目不存在', id });
        let b = {};
        try { b = await readBody(req, 1024 * 1024) || {}; } catch { b = {}; }
        const pl = readPl(cur);
        const ups = upRows(pl);
        if (!ups.length) return json(res, 400, { error: '还没有上传过资料，请先上传' });
        let targets;
        if (b.all === true) targets = ups;
        else if (Array.isArray(b.ids) && b.ids.length) targets = ups.filter((f) => b.ids.includes(f.id));
        else targets = ups.filter((f) => f.state !== 'done');
        if (!targets.length) return json(res, 400, { error: '没有待识别的资料' });
        if (targets.length > UP_MAX) return json(res, 400, { error: `单次识别最多 ${UP_MAX} 份，请先删除多余资料后再识别` });

        const dir = nodePath.join(MAT_UPLOAD_DIR, id);
        const recs = targets.map((f) => {
          const p = f.stored ? nodePath.join(dir, f.stored) : '';
          let buf = null;
          try { buf = p && fs.existsSync(p) ? fs.readFileSync(p) : null; } catch { buf = null; }
          const r = { rec: f, name: f.name, kind: f.kind, buf, text: '', attachNote: '', attach: null };
          if (!buf || !buf.length) { r.attachNote = '文件已丢失或为空，请删除后重新上传'; return r; }
          if (isImgRec(f.name, f.kind)) {
            if (buf.length <= 4 * 1024 * 1024) r.attach = { type: 'image', data: buf.toString('base64'), mimeType: f.mime || imgMimeOf(f.name) };
            else r.attachNote = '图片超过 4MB，未送视觉识别';
          } else if (/\.(csv|tsv|txt)$/i.test(f.name)) {
            r.text = buf.toString('utf8').replace(/^\uFEFF/, '').slice(0, 8000);
          } else if (String(f.kind) === 'CAD' || /\.dxf$/i.test(f.name)) {
            try {
              const x = parseDxfText(buf.toString('utf8'));
              r.text = `DXF 本地解析统计：图层 ${x.layers}、实体 ${x.entities}、块参照 ${x.inserts}（只统计结构，不含设备型号）`;
            } catch (e) { r.text = `DXF 本地解析失败：${e.message}`; }
          } else {
            r.attachNote = '该格式暂不支持自动读取正文（可另存为图片或 CSV/台账）';
          }
          return r;
        });
        const attachments = recs.map((r) => r.attach).filter(Boolean).slice(0, UP_MAX);

        const promptParts = recs.map((r, i) => {
          const lines = [`${i + 1}) 文件名：${r.name}（${r.kind}${r.buf ? `，${(r.buf.length / 1024).toFixed(1)}KB` : ''}）`];
          if (r.text) lines.push(`--- 文本内容（可能截断）---\n${r.text}\n---`);
          if (r.attachNote) lines.push(`说明：${r.attachNote}`);
          return lines.join('\n');
        });
        const prompt = `你是设备残值与材料核算专家。我刚在估量项目「${cur.name}」的资料清单里准备了 ${recs.length} 份资料，请把它们作为同一批资料一起识别（互相参考、数量合并看待），并只输出一个 JSON 对象（不要解释文字、不要 markdown 代码块）：
{"files":[{"name":"文件名","kind":"照片|航拍|CAD|PDF|台账|扫描","ok":true,"result":"一句话结论（设备名称/型号/数量/可见信息）","items":[{"label":"设备或柜号/铭牌型号","count":数量或null,"confidence":0到1,"basis":"判断依据"}],"note":"看不清或缺失的说明"}]}

规则：
1. 只依据本轮给出的内容；看不清、没有的信息写 null 或 ok:false，绝对不要编造。
2. 照片/航拍只能数设备数量、识别柜号/铭牌型号，不能推断铜/钢/铝重量；台账/清单文本可提取设备名称、数量、单重、材质占比（有则提取）。
3. 输出 JSON 的 files 必须逐一覆盖下面每个文件名（name 与上面文件名完全一致）。

重要：忽略本会话之前的消息，只以本次资料为依据。

本次评估资料：
${promptParts.join('\n')}`;

        const failAll = (msg) => {
          const freshPl = readPl(db.prepare('SELECT * FROM mat_projects WHERE id = ?').get(id));
          for (const r of recs) {
            const t = freshPl.files.find((x) => x && x.id === r.rec.id);
            if (!t) continue;
            t.state = 'failed'; t.ok = false;
            t.result = `核算专家识别失败：${msg}`.slice(0, 300);
            t.items = []; t.note = String(r.attachNote || '可重试').slice(0, 200);
            t.evaluatedAt = nowIso();
          }
          savePl(id, freshPl);
          return db.prepare('SELECT * FROM mat_projects WHERE id = ?').get(id);
        };

        let reply;
        try {
          reply = await engineAskMat({ content: prompt, attachments, timeoutMs: 210000 });
        } catch (e) {
          const msg = String(e.message || e).slice(0, 200);
          const row = failAll(msg);
          audit('mat', 'mat_project', id, 'evaluate_failed', null, `${recs.length}份 ${msg}`, 'mat-api');
          return json(res, 502, { error: `核算专家识别失败：${msg}（资料保留在清单，可再点「开始识别」重试）`, project: matOut(row) });
        }

        const parsed = matExtractJson(reply);
        if (!parsed || !Array.isArray(parsed.files)) {
          const row = failAll('核算专家返回内容无法解析为 JSON');
          return json(res, 502, { error: '核算专家返回内容无法解析为 JSON，请重试', raw: String(reply || '').slice(0, 300), project: matOut(row) });
        }

        const aiList = parsed.files;
        const used = new Set();
        const freshPl = readPl(db.prepare('SELECT * FROM mat_projects WHERE id = ?').get(id));
        const results = [];
        for (const r of recs) {
          const t = freshPl.files.find((x) => x && x.id === r.rec.id);
          if (!t) continue;
          let ai = aiList.find((x) => x && String(x.name || '').trim() === r.name);
          if (!ai) {
            const idx = aiList.findIndex((x, k) => x && !used.has(k));
            if (idx >= 0) ai = aiList[idx];
          }
          if (ai) { const k = aiList.indexOf(ai); if (k >= 0) used.add(k); }
          const items = Array.isArray(ai?.items) ? ai.items.slice(0, 30).map((x) => ({
            label: String(x?.label || '').slice(0, 80),
            count: x?.count != null && Number.isFinite(Number(x.count)) ? Number(x.count) : null,
            confidence: x?.confidence != null && Number.isFinite(Number(x.confidence)) ? Math.max(0, Math.min(1, Number(x.confidence))) : null,
            basis: String(x?.basis || '').slice(0, 140),
          })) : [];
          const ok = ai ? ai.ok !== false : false;
          const result = ai
            ? (String(ai.result || '').trim() || (ok ? '已识别（专家未给出摘要）' : '未能识别'))
            : (r.attachNote || '专家未返回该文件的识别结果');
          Object.assign(t, {
            state: ok ? 'done' : 'failed', ok,
            result: result.slice(0, 300), items,
            note: String(ai?.note || r.attachNote || '').slice(0, 200),
            evaluatedAt: nowIso(), version: '本次识别',
          });
          results.push({ id: t.id, name: t.name, ok, result: t.result });
        }
        /* 识别完立即按知识库参数折算写回报告（铭牌重量优先；推断档 drawing ±20%，溯源标「按知识库参数推断」） */
        const inf = inferReport(freshPl.files);
        if (inf) {
          freshPl.traces = inf.traces;
          freshPl.params = inf.params;
          freshPl.devices = inf.devices;
          freshPl.inferredAt = nowIso();
          db.prepare(`UPDATE mat_projects SET copper_kg = ?, steel_kg = ?, aluminum_kg = ?, stainless_kg = ?,
            device_count = ?, confidence = ?, payload_json = ?, version = COALESCE(version,1) + 1, updated_at = ?
            WHERE id = ?`).run(
            inf.copperKg, inf.steelKg, inf.aluminumKg, inf.stainlessKg, inf.deviceCount, inf.confidence,
            JSON.stringify(freshPl), nowIso(), id,
          );
          audit('mat', 'mat_project', id, 'infer_report', null,
            `按知识库参数推断：命中 ${inf.devices.length} 类设备，总金属 ${(inf.copperKg || 0) + (inf.steelKg || 0) + (inf.aluminumKg || 0) + (inf.stainlessKg || 0)} kg`, 'mat-api');
        } else {
          savePl(id, freshPl);
        }
        const row = db.prepare('SELECT * FROM mat_projects WHERE id = ?').get(id);
        const okN = results.filter((x) => x.ok).length;
        audit('mat', 'mat_project', id, 'evaluate', null, `${recs.length}份 成功${okN}份`, 'staff-material');
        return json(res, 200, {
          ok: true, evaluated: results.length, failed: results.length - okN, results,
          inferred: inf ? {
            confidence: inf.confidence,
            totalKg: (inf.copperKg || 0) + (inf.steelKg || 0) + (inf.aluminumKg || 0) + (inf.stainlessKg || 0),
            devices: inf.devices,
          } : null,
          project: matOut(row),
        });
      }

      const mUpDel = path.match(/^\/projects\/([^/]+)\/uploads\/([^/]+)$/);
      if (mUpDel && req.method === 'DELETE') {
        const id = decodeURIComponent(mUpDel[1]);
        const fid = decodeURIComponent(mUpDel[2]);
        const cur = db.prepare('SELECT * FROM mat_projects WHERE id = ?').get(id);
        if (!cur) return json(res, 404, { error: '项目不存在', id });
        const pl = readPl(cur);
        const idx = pl.files.findIndex((f) => f && f.id === fid);
        if (idx < 0) return json(res, 404, { error: '资料不存在或已删除' });
        const target = pl.files[idx];
        if (target.source !== '页面上传') return json(res, 403, { error: '内置演示资料不可删除' });
        pl.files.splice(idx, 1);
        /* 删资料后报告同步重算：还有可折算的设备就重算；之前是推断出来的、现在一份都不命中 → 清空，不留旧数 */
        const infDel = inferReport(pl.files);
        if (infDel) {
          pl.traces = infDel.traces; pl.params = infDel.params; pl.devices = infDel.devices; pl.inferredAt = nowIso();
          db.prepare(`UPDATE mat_projects SET copper_kg = ?, steel_kg = ?, aluminum_kg = ?, stainless_kg = ?,
            device_count = ?, confidence = ?, payload_json = ?, version = COALESCE(version,1) + 1, updated_at = ?
            WHERE id = ?`).run(
            infDel.copperKg, infDel.steelKg, infDel.aluminumKg, infDel.stainlessKg, infDel.deviceCount, infDel.confidence,
            JSON.stringify(pl), nowIso(), id,
          );
        } else if (pl.inferredAt) {
          delete pl.traces; delete pl.params; delete pl.devices; delete pl.inferredAt;
          db.prepare(`UPDATE mat_projects SET copper_kg = NULL, steel_kg = NULL, aluminum_kg = NULL, stainless_kg = NULL,
            device_count = 0, confidence = 'count_only', payload_json = ?, version = COALESCE(version,1) + 1, updated_at = ?
            WHERE id = ?`).run(JSON.stringify(pl), nowIso(), id);
        } else {
          savePl(id, pl);
        }
        if (target.stored) { try { fs.unlinkSync(nodePath.join(MAT_UPLOAD_DIR, id, target.stored)); } catch {} }
        audit('mat', 'mat_project', id, 'upload_delete', null, String(target.name || fid), 'mat-api');
        return json(res, 200, { ok: true, deleted: fid, project: matOut(db.prepare('SELECT * FROM mat_projects WHERE id = ?').get(id)) });
      }
    }

    // ── PERF-02 批量解析图纸（DXF）：多文件一次上传，返回图层/实体/块参照统计 ──
    if (path === '/drawings/parse' && req.method === 'POST') {
      let b;
      try { b = await readBody(req, 64 * 1024 * 1024); } catch { return json(res, 413, { error: '文件过大（单次上限 64MB）' }); }
      const files = Array.isArray(b.files) ? b.files.slice(0, 50) : [];
      if (!files.length) return json(res, 400, { error: 'files 必填（[{ name, dataBase64 }]）' });
      const rows = [];
      let t0 = Date.now();
      for (const f of files) {
        const name = String(f.name || '').replace(/[\\/]/g, '_').slice(0, 160) || 'drawing.dxf';
        const buf = Buffer.from(String(f.dataBase64 || '').replace(/^data:[^;]+;base64,/, ''), 'base64');
        if (!buf.length) { rows.push({ name, ok: false, note: '空文件' }); continue; }
        const head = buf.subarray(0, 6).toString('latin1');
        if (head.startsWith('AutoCAD Binary')) { rows.push({ name, size: buf.length, ok: false, note: '二进制 DXF 暂不支持，请另存为 ASCII DXF' }); continue; }
        try {
          const r = parseDxfText(buf.toString('utf8'));
          const okDxf = /SECTION|ENTITIES|LAYER/.test(buf.subarray(0, Math.min(buf.length, 4096)).toString('utf8')) || r.entities > 0 || r.layers > 0;
          rows.push({
            name, size: buf.length, ok: okDxf,
            ...r,
            note: okDxf ? `${r.layers} 图层 · ${r.entities} 实体（块参照 ${r.inserts}）` : '未识别出 DXF 结构（文件可能损坏或不是 DXF）',
          });
        } catch (e) {
          rows.push({ name, size: buf.length, ok: false, note: `解析失败：${e.message}` });
        }
      }
      const okCount = rows.filter((r) => r.ok).length;
      return json(res, 200, {
        ok: okCount > 0, parsed: okCount, total: rows.length, elapsedMs: Date.now() - t0,
        rows,
        summary: `批量解析 ${rows.length} 份图纸：成功 ${okCount} 份${rows.length - okCount ? `，失败 ${rows.length - okCount} 份` : ''}（本地解析，耗时 ${Date.now() - t0} ms）`,
      });
    }

    // 清单全链核算：前端把 xlsx/csv 解析成 rows（二维数组，首行表头）传上来
    if (path === '/estimate' && req.method === 'POST') {
      const body = await readBody(req);
      /* EST-C02 设备台账通道：按设备台数 × 单重 × 材质占比直接算（不只清单通道） */
      if (Array.isArray(body.items) && body.items.length) {
        let c = 0; let s = 0; let a = 0; let ss = 0;
        const devices = [];
        for (const it of body.items) {
          const qty = Number(it.qty) || 0;
          const uw = Number(it.unitWeightKg) || 0;
          const kg = qty * uw;
          c += (kg * (Number(it.copperPct) || 0)) / 100;
          s += (kg * (Number(it.steelPct) || 0)) / 100;
          a += (kg * (Number(it.aluminumPct ?? it.aluPct) || 0)) / 100;
          ss += (kg * (Number(it.stainlessPct) || 0)) / 100;
          devices.push({ type: String(it.name || '设备'), qty });
        }
        let cost = null;
        try {
          cost = await mcp('material.cost_estimate', { copperKg: Math.round(c), steelKg: Math.round(s), aluminumKg: Math.round(a), devices });
        } catch (e) { cost = { error: String(e.message || e) }; }
        return json(res, 200, {
          channel: 'devices',
          bom: { devices },
          weight: { copperKg: Math.round(c), steelKgEstimate: Math.round(s), aluminumKg: Math.round(a), stainlessKg: Math.round(ss) },
          cost,
          confidence: CONFIDENCE.has(String(body.confidence)) ? body.confidence : 'clean_list',
          computedAt: nowIso(),
        });
      }
      const rows = body.rows;
      if (!Array.isArray(rows) || rows.length < 2) {
        return json(res, 400, { error: '缺少清单数据 rows（二维数组，首行表头）' });
      }
      // 三步链：extract_bom（抽设备）→ calc_weight（算含量）→ cost_estimate（算成本）
      const bom = await mcp('material.extract_bom', { rows });
      const weight = await mcp('material.calc_weight', { rows });
      const devices = (bom.devices || []).map((d) => ({ type: d.deviceName, qty: d.qty }));
      const cost = await mcp('material.cost_estimate', {
        copperKg: weight.copperKg || 0,
        steelKg: weight.steelKgEstimate || 0,
        aluminumKg: weight.aluminumKg || 0,
        devices,
      });
      return json(res, 200, {
        bom,
        weight,
        cost,
        confidence: 'clean_list', // 清单明确 → 一档
        computedAt: new Date().toISOString(),
      });
    }

    // 价表
    if (path === '/price' && req.method === 'GET') {
      const t = await mcp('material.price_table', {});
      return json(res, 200, t);
    }

    // 照片/航拍通道：演示版占位。只返回口径，不假造任何数字。
    if (path === '/visual' && req.method === 'POST') {
      const body = await readBody(req);
      const n = Number(body.deviceHint) || null;
      return json(res, 200, {
        confidence: 'count_only',
        deviceCount: n,
        copperKg: null,
        steelKg: null,
        costYuan: null,
        note:
          '照片/航拍只能数设备数量（按柜顶编号 1AA1、2AA11 数，比数抽屉层可靠）。' +
          '铜在柜体内部，照片物理上拍不到 —— 不承诺含量。含量需开柜清点或拿图纸。',
      });
    }

    /* ══ 2026-12-15 第二轮补齐：KB-05/09/10、EST-C02/C04/D05/R04/R05、SEC-01/02、EX-04、PERF-03 ══ */

    // 查重语料：投标素材正文（含角色过滤）。Kb 缺省也不给投标组看高敏。
    if (path === '/kb/assets-content') {
      if (req.method !== 'GET') return json(res, 405, { error: 'GET only' });
      const kind = url.searchParams.get('kind') || 'bid_material';
      const role = normRole(roleOf(req));
      let sql = "SELECT id, kind, category, title, content, owner_scope FROM kb_assets WHERE kind = ? AND status <> 'archived'";
      const args = [kind];
      if (role !== 'admin') { sql += " AND COALESCE(owner_scope,'all') IN ('all', ?)"; args.push(role); }
      return json(res, 200, { rows: db.prepare(sql).all(...args) });
    }

    // KB-09/10 资产修改 / 归档 / 恢复
    {
      const mAsset = path.match(/^\/kb\/assets\/([^/]+)$/);
      if (mAsset) {
        const id = decodeURIComponent(mAsset[1]);
        const cur = db.prepare('SELECT * FROM kb_assets WHERE id = ?').get(id);
        if (!cur) return json(res, 404, { error: '资产不存在', id });
        if (req.method === 'GET') {
          return json(res, 200, {
            asset: {
              id: cur.id, kind: cur.kind, category: cur.category, title: cur.title, summary: cur.summary,
              tags: cur.tags ? JSON.parse(cur.tags) : [], content: cur.content, ownerScope: cur.owner_scope,
              expiresAt: cur.expires_at, certNo: cur.cert_no, status: cur.status, refCount: cur.ref_count, updatedAt: cur.updated_at,
            },
          });
        }
        if (req.method !== 'PATCH') return json(res, 405, { error: 'GET / PATCH only' });
        const b = await readBody(req);
        const sets = []; const args = []; const changes = [];
        const put = (col, val, label) => { sets.push(`${col} = ?`); args.push(val); const show = (x) => (x == null ? 'null' : String(x).length > 40 ? String(x).slice(0, 40) + '…' : String(x)); changes.push(`${label}:${show(cur[col])}→${show(val)}`); };
        if (b.title !== undefined) put('title', String(b.title).slice(0, 200), 'title');
        if (b.summary !== undefined) put('summary', b.summary == null ? null : String(b.summary).slice(0, 500), 'summary');
        if (b.category !== undefined) put('category', b.category == null ? null : String(b.category).slice(0, 80), 'category');
        if (b.tags !== undefined) put('tags', JSON.stringify(Array.isArray(b.tags) ? b.tags : []), 'tags');
        if (b.content !== undefined) put('content', b.content == null ? null : String(b.content).slice(0, 200000), 'content');
        if (b.status !== undefined) {
          const st = String(b.status);
          if (!['active', 'archived'].includes(st)) return json(res, 400, { error: 'status 只允许 active / archived' });
          put('status', st, 'status');
        }
        if (!sets.length) return json(res, 400, { error: '没有可更新字段' });
        sets.push('updated_at = ?'); args.push(nowIso()); args.push(id);
        db.prepare(`UPDATE kb_assets SET ${sets.join(', ')} WHERE id = ?`).run(...args);
        audit('mat', 'kb_asset', id, b.status === 'archived' ? 'archive' : b.status === 'active' ? 'restore' : 'update', cur.status, changes.join('; '), b.by);
        return json(res, 200, { ok: true, id, status: b.status ?? cur.status, changes });
      }
    }

    // KB-09 分类维护：增 / 改名 / 删（引用按 asset_id，分类变动不影响已有引用）
    if (path === '/kb/categories') {
      const kind = url.searchParams.get('kind') || 'bid_material';
      if (req.method === 'GET') {
        const distinct = db.prepare("SELECT DISTINCT category FROM kb_assets WHERE kind = ? AND category IS NOT NULL AND category <> ''").all(kind);
        for (const d of distinct) {
          if (!db.prepare('SELECT id FROM kb_categories WHERE kind = ? AND name = ?').get(kind, d.category)) {
            db.prepare('INSERT INTO kb_categories (id, kind, name, created_at) VALUES (?,?,?,?)')
              .run('cat_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), kind, d.category, nowIso());
          }
        }
        const rows = db.prepare('SELECT id, kind, name, created_at FROM kb_categories WHERE kind = ? ORDER BY name').all(kind)
          .map((c) => ({ ...c, count: db.prepare('SELECT COUNT(*) c FROM kb_assets WHERE kind = ? AND category = ?').get(kind, c.name).c }));
        return json(res, 200, { rows });
      }
      if (req.method === 'POST') {
        const b = await readBody(req);
        const k = String(b.kind || 'bid_material');
        const name = String(b.name || '').trim();
        if (!name) return json(res, 400, { error: 'name 必填' });
        const ex = db.prepare('SELECT * FROM kb_categories WHERE kind = ? AND name = ?').get(k, name);
        if (ex) return json(res, 200, { ok: true, duplicate: true, id: ex.id });
        const cid = 'cat_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
        db.prepare('INSERT INTO kb_categories (id, kind, name, created_at) VALUES (?,?,?,?)').run(cid, k, name, nowIso());
        audit('mat', 'kb_category', cid, 'create', null, `${k}:${name}`, b.by);
        return json(res, 200, { ok: true, id: cid });
      }
    }
    if (path === '/kb/categories/rename' && req.method === 'POST') {
      const b = await readBody(req);
      const kind = String(b.kind || 'bid_material');
      const from = String(b.from || '').trim();
      const to = String(b.to || '').trim();
      if (!from || !to) return json(res, 400, { error: 'from / to 必填' });
      const c = db.prepare('SELECT * FROM kb_categories WHERE kind = ? AND name = ?').get(kind, from);
      if (c) db.prepare('UPDATE kb_categories SET name = ? WHERE id = ?').run(to, c.id);
      const moved = db.prepare('UPDATE kb_assets SET category = ?, updated_at = ? WHERE kind = ? AND category = ?').run(to, nowIso(), kind, from);
      audit('mat', 'kb_category', c?.id || '-', 'rename', from, to, b.by);
      return json(res, 200, { ok: true, renamedAssets: moved.changes, refsIntact: true });
    }
    if (path === '/kb/categories/delete' && req.method === 'POST') {
      const b = await readBody(req);
      const kind = String(b.kind || 'bid_material');
      const name = String(b.name || '').trim();
      if (!name) return json(res, 400, { error: 'name 必填' });
      const c = db.prepare('SELECT * FROM kb_categories WHERE kind = ? AND name = ?').get(kind, name);
      if (c) db.prepare('DELETE FROM kb_categories WHERE id = ?').run(c.id);
      const cleared = db.prepare('UPDATE kb_assets SET category = NULL, updated_at = ? WHERE kind = ? AND category = ?').run(nowIso(), kind, name);
      audit('mat', 'kb_category', c?.id || '-', 'delete', name, null, b.by);
      return json(res, 200, { ok: true, clearedAssets: cleared.changes, refsIntact: true });
    }

    // KB-05 参数修改影响面 + EST-H02 参数变更记录
    {
      const mImp = path.match(/^\/kb\/params\/([^/]+)\/impact$/);
      if (mImp && req.method === 'GET') {
        if (normRole(roleOf(req)) === 'bidding') return json(res, 403, { error: '无权限：材质参数接口仅授权角色可访问（SEC-01）' });
        const cur = db.prepare('SELECT * FROM kb_material_params WHERE id = ?').get(decodeURIComponent(mImp[1]));
        if (!cur) return json(res, 404, { error: '参数不存在' });
        const q = Object.fromEntries(url.searchParams.entries());
        return json(res, 200, { ok: true, ...paramImpact(cur, { steelPct: q.steelPct, copperPct: q.copperPct, aluPct: q.aluPct, stainlessPct: q.stainlessPct }) });
      }
      // EST-H02 全量参数变更记录（历史项目页展示用；仅授权角色）
      if (path === '/kb/param-changes' && req.method === 'GET') {
        if (normRole(roleOf(req)) === 'bidding') return json(res, 403, { error: '无权限：材质参数接口仅授权角色可访问（SEC-01）' });
        const lim = Math.min(200, Math.max(1, Number(url.searchParams.get('limit')) || 50));
        const rows = db.prepare('SELECT * FROM kb_param_changes ORDER BY at DESC LIMIT ?').all(lim);
        return json(res, 200, { rows: rows.map((r) => ({ id: r.id, paramId: r.param_id, paramName: r.param_name, field: r.field, oldValue: r.old_value, newValue: r.new_value, by: r.by_user, at: r.at })) });
      }
      const mChg = path.match(/^\/kb\/params\/([^/]+)\/changes$/);
      if (mChg && req.method === 'GET') {
        if (normRole(roleOf(req)) === 'bidding') return json(res, 403, { error: '无权限：材质参数接口仅授权角色可访问（SEC-01）' });
        const rows = db.prepare('SELECT * FROM kb_param_changes WHERE param_id = ? ORDER BY at DESC LIMIT 100').all(decodeURIComponent(mChg[1]));
        return json(res, 200, {
          rows: rows.map((r) => ({ id: r.id, paramId: r.param_id, paramName: r.param_name, field: r.field, oldValue: r.old_value, newValue: r.new_value, by: r.by_user, at: r.at })),
        });
      }
      const mParam = path.match(/^\/kb\/params\/([^/]+)$/);
      if (mParam) {
        if (normRole(roleOf(req)) === 'bidding') return json(res, 403, { error: '无权限：材质参数接口仅授权角色可访问（SEC-01）' });
        const id = decodeURIComponent(mParam[1]);
        const cur = db.prepare('SELECT * FROM kb_material_params WHERE id = ?').get(id);
        if (!cur) return json(res, 404, { error: '参数不存在', id });
        if (req.method === 'GET') {
          const changes = db.prepare('SELECT * FROM kb_param_changes WHERE param_id = ? ORDER BY at DESC LIMIT 100').all(id);
          return json(res, 200, { param: cur, changes });
        }
        if (req.method !== 'PATCH') return json(res, 405, { error: 'GET / PATCH only' });
        const b = await readBody(req);
        const map = [
          ['name', 'name', false], ['spec', 'spec', false], ['steelPct', 'steel_pct', true], ['copperPct', 'copper_pct', true],
          ['aluPct', 'alu_pct', true], ['stainlessPct', 'stainless_pct', true], ['unitWeight', 'unit_weight', false],
          ['deviation', 'deviation', false], ['samples', 'samples', true],
        ];
        const sets = []; const args = []; const changes = [];
        for (const [key, col, isNum] of map) {
          if (b[key] === undefined) continue;
          const val = isNum ? numOrNull(b[key]) : (b[key] == null ? null : String(b[key]));
          sets.push(`${col} = ?`); args.push(val);
          changes.push([col, cur[col], val]);
        }
        if (!sets.length) return json(res, 400, { error: '没有可更新字段' });
        const impact = paramImpact(cur, b);
        sets.push('updated_at = ?'); args.push(nowIso()); args.push(id);
        db.prepare(`UPDATE kb_material_params SET ${sets.join(', ')} WHERE id = ?`).run(...args);
        for (const [col, oldV, newV] of changes) {
          db.prepare('INSERT INTO kb_param_changes (id, param_id, param_name, field, old_value, new_value, by_user, at) VALUES (?,?,?,?,?,?,?,?)')
            .run('pc_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), id, cur.name, col, oldV == null ? null : String(oldV), newV == null ? null : String(newV), b.by || 'current', nowIso());
        }
        audit('mat', 'kb_param', id, 'update', null, changes.map(([c, o, n]) => `${c}:${o}→${n}`).join('; '), b.by);
        const applied = [];
        for (const a of impact.affected) {
          const sets2 = []; const args2 = [];
          for (const [k, col] of [['copperKg', 'copper_kg'], ['steelKg', 'steel_kg'], ['aluminumKg', 'aluminum_kg'], ['stainlessKg', 'stainless_kg']]) {
            const nv = a.after[k]; const ov = a.before[k];
            if (nv != null && ov != null && nv !== ov) { sets2.push(`${col} = ?`); args2.push(nv); }
          }
          if (!sets2.length) continue;
          const prow = db.prepare('SELECT payload_json FROM mat_projects WHERE id = ?').get(a.id);
          let pl = {};
          try { pl = JSON.parse(prow.payload_json || '{}') || {}; } catch {}
          for (const pp of pl.params || []) {
            if (!pp || pp.name !== cur.name) continue;
            if (b.steelPct !== undefined) pp.steel = numOrNull(b.steelPct);
            if (b.copperPct !== undefined) pp.copper = numOrNull(b.copperPct);
            if (b.aluPct !== undefined) pp.alu = numOrNull(b.aluPct);
            if (b.stainlessPct !== undefined) pp.stainless = numOrNull(b.stainlessPct);
          }
          sets2.push('payload_json = ?'); args2.push(JSON.stringify(pl));
          sets2.push('version = COALESCE(version,1) + 1');
          sets2.push('updated_at = ?'); args2.push(nowIso()); args2.push(a.id);
          db.prepare(`UPDATE mat_projects SET ${sets2.join(', ')} WHERE id = ?`).run(...args2);
          audit('mat', 'mat_project', a.id, 'recalc_param', null, `${cur.name} 占比调整联动重算`, b.by || 'system');
          applied.push({ id: a.id, name: a.name, before: a.before, after: a.after });
        }
        return json(res, 200, {
          ok: true, id,
          changes: changes.map(([c, o, n]) => ({ field: c, old: o, new: n })),
          affected: impact.affected, affectedCount: impact.affectedCount, applied,
        });
      }
    }

    // EST-D05 质量兜底 / EST-R04 待确认清单 / EST-C04 冲突确认（计入主数+留痕）
    {
      const mQ = path.match(/^\/projects\/([^/]+)\/quality$/);
      if (mQ && req.method === 'GET') {
        const row = db.prepare('SELECT * FROM mat_projects WHERE id = ?').get(decodeURIComponent(mQ[1]));
        if (!row) return json(res, 404, { error: '项目不存在' });
        return json(res, 200, { ok: true, projectId: row.id, ...qualityOf(matOut(row).files) });
      }
      const mCL = path.match(/^\/projects\/([^/]+)\/confirm-list$/);
      if (mCL && req.method === 'GET') {
        const row = db.prepare('SELECT * FROM mat_projects WHERE id = ?').get(decodeURIComponent(mCL[1]));
        if (!row) return json(res, 404, { error: '项目不存在' });
        return json(res, 200, { ok: true, projectId: row.id, ...confirmListOf(row) });
      }
      const mResolve = path.match(/^\/projects\/([^/]+)\/conflicts\/([^/]+)\/resolve$/);
      if (mResolve && req.method === 'POST') {
        const id = decodeURIComponent(mResolve[1]);
        const cid = decodeURIComponent(mResolve[2]);
        const row = db.prepare('SELECT * FROM mat_projects WHERE id = ?').get(id);
        if (!row) return json(res, 404, { error: '项目不存在' });
        const b = await readBody(req);
        let payload = {};
        try { payload = JSON.parse(row.payload_json || '{}') || {}; } catch {}
        const c = (payload.conflicts || []).find((x) => x.id === cid);
        if (!c) return json(res, 404, { error: '冲突项不存在', cid });
        if (c.resolved) return json(res, 200, { ok: true, already: true, project: matOut(row) });
        c.resolved = true;
        c.basis = String(b.basis || '客户已确认').slice(0, 120);
        c.resolvedAt = nowIso();
        const probe = `${c.impact || ''} ${c.text || ''}`;
        const mat = /不锈钢/.test(probe) ? ['stainless', 'stainless_kg'] : /铜/.test(probe) ? ['copper', 'copper_kg'] : /铝/.test(probe) ? ['aluminum', 'aluminum_kg'] : /钢/.test(probe) ? ['steel', 'steel_kg'] : null;
        const mT = probe.match(/(\d+(?:\.\d+)?)\s*(?:t|吨|T)/);
        const kg = mT ? Math.round(parseFloat(mT[1]) * 1000) : 0;
        const added = mat && kg > 0 ? { material: mat[0], kg } : null;
        const sets = ['payload_json = ?'];
        const args = [JSON.stringify(payload)];
        if (added) { sets.push(`${mat[1]} = COALESCE(${mat[1]},0) + ?`); args.push(added.kg); }
        sets.push('version = COALESCE(version,1) + 1');
        sets.push('updated_at = ?'); args.push(nowIso()); args.push(id);
        db.prepare(`UPDATE mat_projects SET ${sets.join(', ')} WHERE id = ?`).run(...args);
        audit('mat', 'mat_project', id, 'conflict_resolve', cid, added ? `确认计入 ${added.material} ${added.kg}kg` : '已确认留痕', b.by || 'current');
        return json(res, 200, { ok: true, resolved: { id: cid, basis: c.basis, added }, project: matOut(db.prepare('SELECT * FROM mat_projects WHERE id = ?').get(id)) });
      }
    }

    // EST-R05 估算表导出 / PERF-03 构件批量导出（CSV，流式写出）
    {
      const mExp = path.match(/^\/projects\/([^/]+)\/export\.csv$/);
      if (mExp && req.method === 'GET') {
        const row = db.prepare('SELECT * FROM mat_projects WHERE id = ?').get(decodeURIComponent(mExp[1]));
        if (!row) return json(res, 404, { error: '项目不存在' });
        const o = matOut(row);
        const band = BAND_OF[o.confidence] ?? null;
        const items = [['铜', o.copperKg], ['钢', o.steelKg], ['铝', o.aluminumKg], ['不锈钢', o.stainlessKg]];
        const total = items.reduce((s, [, v]) => s + (v || 0), 0);
        const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
        const lines = [['材质', '预估净重(kg)', '区间下限(kg)', '区间上限(kg)', '占比(%)'].map(esc).join(',')];
        for (const [label, v] of items) {
          const lo = band != null && v != null ? Math.round(v * (1 - band)) : '';
          const hi = band != null && v != null ? Math.round(v * (1 + band)) : '';
          const pct = v != null && total > 0 ? ((v / total) * 100).toFixed(1) : '';
          lines.push([label, v ?? '', lo, hi, pct].map(esc).join(','));
        }
        lines.push(['合计', total, band != null ? Math.round(total * (1 - band)) : '', band != null ? Math.round(total * (1 + band)) : '', '100.0'].map(esc).join(','));
        lines.push([`误差口径：${band == null ? '无误差带（仅数量）' : `按 ±${Math.round(band * 100)}% 计`}；最终结算以拆解过磅为准，本报告不作为结算依据`, '', '', '', ''].map(esc).join(','));
        const csv = '\uFEFF' + lines.join('\r\n');
        res.writeHead(200, {
          'content-type': 'text/csv; charset=utf-8', 'content-length': Buffer.byteLength(csv),
          'content-disposition': `attachment; filename="mat-estimate.csv"; filename*=UTF-8''${encodeURIComponent(o.name + '-估算表.csv')}`,
          'cache-control': 'no-store',
        });
        return res.end(csv);
      }
      const mComp = path.match(/^\/projects\/([^/]+)\/components\/export\.csv$/);
      if (mComp && req.method === 'GET') {
        const row = db.prepare('SELECT * FROM mat_projects WHERE id = ?').get(decodeURIComponent(mComp[1]));
        if (!row) return json(res, 404, { error: '项目不存在' });
        const o = matOut(row);
        const comps = Array.isArray(o.components) ? o.components : [];
        const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
        const lines = [['序号', '类型', '规格', '数量', '单位', '材质', '来源', '图号/依据', '单重'].map(esc).join(',')];
        comps.forEach((c, i) => {
          lines.push([i + 1, c.type ?? c.name ?? '', c.spec ?? '', c.qty ?? '', c.unit ?? '', c.material ?? '', c.origin ?? '', c.drawingNo ?? c.source ?? '', c.unitWeight ?? ''].map(esc).join(','));
        });
        const csv = '\uFEFF' + lines.join('\r\n');
        res.writeHead(200, {
          'content-type': 'text/csv; charset=utf-8', 'content-length': Buffer.byteLength(csv),
          'content-disposition': `attachment; filename="mat-components.csv"; filename*=UTF-8''${encodeURIComponent(o.name + '-构件清单.csv')}`,
          'x-hj-row-count': String(comps.length), 'cache-control': 'no-store',
        });
        return res.end(csv);
      }
    }

    return json(res, 404, { error: `no route: ${req.method} ${path}` });
  } catch (e) {
    return json(res, 500, { error: String((e && e.message) || e) });
  }
});

server.listen(PORT, BIND, () => {
  console.log(`[mat-api] listening on ${BIND}:${PORT} -> MCP ${MCP_URL}`);
});
