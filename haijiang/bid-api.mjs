// 海江投标链路 API（零依赖，node:http + node:sqlite + node:zlib）
//
// 为什么单独一个服务，不改底座 base-server：
//   底座是平台公共代码（3000+ 行，别人在改），不该为一个客户演示往里塞路由。
//   这个服务只做四件事，挂了也不影响平台其他页面。
//
// 端口 9207，nginx 把 /base-test/hj-api/ 反代到这里（见部署说明）。
//
// 四个端点：
//   GET  /requirements?leadId=&fresh=1   实抓公告并拆条款（调 9205 的 bid.build_response，逻辑只一份）
//   GET  /uniqueness?projectKey=&bidderOrg=  查重三态
//   POST /register                        登记标书（写 bid_documents）
//   POST /docx                            生成标书初稿 .docx（二进制下载）
import http from 'node:http';
import fs from 'node:fs';
import nodePath from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import zlib from 'node:zlib';
import { buildDocx } from './docx-builder.mjs';
import { exportLeads, WEB_ROOT } from './leads-export.mjs';

const PORT = Number(process.env.HJ_API_PORT || 9207);
const DB_FILE = process.env.HJ_DB_FILE || '/opt/haijiang/data/leads.db';
const MCP_URL = process.env.HJ_MCP_URL || 'http://127.0.0.1:9205/';
const BIND = process.env.HJ_BIND || '0.0.0.0';

/* 采集：与定时任务跑同一个脚本，参数也一致，避免"手动采的和自动采的不是一回事" */
/* 本机联调默认值：部署在 /opt/haijiang 时脚本与数据都在 v8，本机则指向仓库 haijiang/ 目录
   （chat 2026-12-16：本地没设 HJ_CRAWL_SCRIPT 时默认 /opt/haijiang/crawl-daily.mjs 不存在，
   Node 报 MODULE_NOT_FOUND，stderr 最后一行是 Node.js v22.23.4——页面就显示'采集未完成：Node.js v22.23.4'）*/
const HJ_DIR = nodePath.dirname(fileURLToPath(import.meta.url));
const IS_WIN = process.platform === 'win32';
const CRAWL_SCRIPT = process.env.HJ_CRAWL_SCRIPT || nodePath.join(HJ_DIR, 'crawl-daily.mjs');
/* 脚本工作目录与数据目录：本地联调必须可覆盖，否则读的是线上路径 */
const CRAWL_CWD = process.env.HJ_CRAWL_CWD || HJ_DIR;
const CRAWL_DATA_DIR = process.env.HAIJIANG_DATA_DIR || (IS_WIN ? nodePath.join(HJ_DIR, 'db') : '/opt/haijiang/data');
const CRAWL_DAYS = process.env.HJ_CRAWL_DAYS || '90';
const CRAWL_DAYS_NUM = Number(CRAWL_DAYS) || 90;
const CRAWL_WEB_DIR = process.env.HJ_CRAWL_WEB_DIR || (IS_WIN ? nodePath.join(HJ_DIR, 'webdata', 'leads') : '/opt/sanshi-base-test/web/dist/leads');

const db = new DatabaseSync(DB_FILE);

db.exec(`
CREATE TABLE IF NOT EXISTS bid_documents (
  id            TEXT PRIMARY KEY,
  project_key   TEXT NOT NULL,
  notice_id     TEXT,
  bidder_org    TEXT NOT NULL,
  title         TEXT NOT NULL,
  status        TEXT NOT NULL,
  owner         TEXT,
  response_json TEXT,
  file_path     TEXT,
  created_at    TEXT NOT NULL,
  submitted_at  TEXT,
  note          TEXT
);
CREATE INDEX IF NOT EXISTS idx_bid_doc_project ON bid_documents(project_key);

/* ── P0（2026-12-14）：投标项目实体 ──────────────────────────────────
   此前"项目"只活在前端 useState 里，刷新即丢。现在落库，页面才有真状态。
   ux_bid_project_active 是"转项目幂等"的根：同一招标项目只能有一个在投项目。 */
CREATE TABLE IF NOT EXISTS bid_projects (
  id            TEXT PRIMARY KEY,
  project_key   TEXT NOT NULL,
  lead_id       TEXT NOT NULL,
  notice_id     TEXT,
  title         TEXT NOT NULL,
  purchaser     TEXT,
  region        TEXT,
  budget_yuan   INTEGER,
  deadline      TEXT,
  round         INTEGER DEFAULT 1,
  match_score   INTEGER,
  match_band    TEXT,
  match_reasons TEXT,
  owner         TEXT,
  bidder_org    TEXT NOT NULL DEFAULT 'HJ-A',
  status        TEXT NOT NULL DEFAULT 'claimed',
  result        TEXT NOT NULL DEFAULT 'pending',
  result_at     TEXT,
  done_sections TEXT,
  generated_sections TEXT,   -- 已生成骨架的章号（与「成稿」done_sections 区分）
  generated_at TEXT,
  done_checks   TEXT,
  created_at    TEXT NOT NULL,
  moved_at      TEXT,
  submitted_at  TEXT,
  note          TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_bid_project_active
  ON bid_projects(project_key) WHERE status <> 'abandoned';
CREATE INDEX IF NOT EXISTS idx_bid_project_status ON bid_projects(status);

CREATE TABLE IF NOT EXISTS bid_parse_results (
  project_id    TEXT PRIMARY KEY,
  status        TEXT NOT NULL DEFAULT 'pending',
  engine        TEXT,
  scoring_json  TEXT,
  blockers_json TEXT,
  go_no_go      TEXT,
  parsed_at     TEXT,
  error         TEXT
);

CREATE TABLE IF NOT EXISTS bid_doc_uploads (
  id          TEXT PRIMARY KEY,
  project_id  TEXT NOT NULL,
  file_name   TEXT NOT NULL,
  file_size   INTEGER,
  mime        TEXT,
  stored_path TEXT,
  parse_status TEXT DEFAULT 'pending',   -- pending / parsing / done / failed
  parse_note  TEXT,
  uploaded_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_bdoc_proj ON bid_doc_uploads(project_id);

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
CREATE INDEX IF NOT EXISTS idx_audit_entity ON audit_log(entity, entity_id);
`);

/* ── 工具 ────────────────────────────────────────────────────────────── */
const json = (res, code, body) => {
  const buf = Buffer.from(JSON.stringify(body), 'utf8');
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': buf.length,
    'cache-control': 'no-store',
  });
  res.end(buf);
};

const readBody = (req, limit = 2 * 1024 * 1024) =>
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
      } catch (e) {
        reject(new Error('invalid json'));
      }
    });
    req.on('error', reject);
  });

const nowIso = () => new Date().toISOString();

/* 招标项目归一化：判断「是不是同一个项目」（2026-12-16 同一项目不能重复投标）。
   在 leads 的 projectKey 口径上再去掉轮次（第二次/重新招标）与公告类型（变更/更正/澄清），
   保留标段/包信息（不同标段视为不同投标对象）。 */
function normTenderKey(t) {
  return String(t || '')
    .replace(/[（(【\[]\s*第?\s*[一二三四五六七八九十\d]{1,2}\s*次\s*[）)】\]]/g, '')
    .replace(/第[一二三四五六七八九十\d]{1,3}次/g, '')
    .replace(/重新(招标|采购|招标公告)/g, '')
    .replace(/(变更|更正|澄清|补充|答疑|延期)(公告)?/g, '')
    .replace(/(公开招标|邀请招标|竞争性谈判|竞争性磋商|竞争谈判|询价|单一来源)?(招标|采购|谈判|磋商|询价)?公告$/g, '')
    .replace(/[\s\u3000]+/g, '')
    .replace(/[，。、；：！？,.;:!?"'“”‘’（）()\[\]【】《》<>·\-—_/\\|]/g, '')
    .toLowerCase();
}

/* ── 补列迁移（2026-12-15）────────────────────────────────────────────
   CREATE TABLE IF NOT EXISTS 对「已存在的表」不会加列 —— 线上库已经有
   bid_projects，新加的 generated_sections / generated_at 不会自动出现，
   启动就会报 no such column。这里用 PRAGMA 探测后补列，幂等。 */
function ensureColumns(table, cols) {
  try {
    const have = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((r) => r.name));
    for (const [name, ddl] of cols) {
      if (!have.has(name)) {
        db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${ddl}`);
        console.log(`[migrate] ${table}.${name} 已补列`);
      }
    }
  } catch (e) {
    console.warn(`[migrate] ${table} 补列失败：${e.message}`);
  }
}
ensureColumns('bid_projects', [
  ['generated_sections', 'TEXT'],
  ['generated_at', 'TEXT'],
  ['version', 'INTEGER DEFAULT 1'],
  ['result_source', "TEXT DEFAULT ''"],
  // 2026-12-16 写标书（整篇）：标书正文 + 生成状态（idle/generating/done/failed）+ 失败原因
  ['draft_text', 'TEXT'],
  ['draft_status', "TEXT DEFAULT 'idle'"],
  ['draft_at', 'TEXT'],
  ['draft_error', 'TEXT'],
]);
ensureColumns('bid_parse_results', [
  ['reminders_json', 'TEXT'],
  ['summary', 'TEXT'],
]);
ensureColumns('bid_doc_uploads', [
  ['page_count', 'INTEGER'],
  ['text_chars', 'INTEGER'],
  ['text_note', 'TEXT'],
]);

/* ── 2026-12-15 第二轮补齐：引用 / 版本 / 查重 / 断点续传 ─────────── */
db.exec(`
CREATE TABLE IF NOT EXISTS bid_project_refs (
  id           TEXT PRIMARY KEY,
  project_id   TEXT NOT NULL,
  chapter_no   TEXT,
  asset_id     TEXT NOT NULL,
  asset_title  TEXT,
  category     TEXT,
  note         TEXT,
  ref_id       TEXT,
  created_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_bid_refs_proj ON bid_project_refs(project_id);

CREATE TABLE IF NOT EXISTS bid_project_versions (
  id            TEXT PRIMARY KEY,
  project_id    TEXT NOT NULL,
  version_no    INTEGER NOT NULL,
  label         TEXT,
  snapshot_json TEXT NOT NULL,
  created_at    TEXT NOT NULL,
  created_by    TEXT
);
CREATE INDEX IF NOT EXISTS idx_bid_ver_proj ON bid_project_versions(project_id);

CREATE TABLE IF NOT EXISTS bid_dup_state (
  project_id       TEXT PRIMARY KEY,
  blocked          INTEGER DEFAULT 0,
  rewrite_attempts INTEGER DEFAULT 0,
  last_json        TEXT,
  updated_at       TEXT
);

CREATE TABLE IF NOT EXISTS bid_upload_sessions (
  id            TEXT PRIMARY KEY,
  project_id    TEXT NOT NULL,
  file_name     TEXT NOT NULL,
  mime          TEXT,
  total_size    INTEGER NOT NULL,
  received_size INTEGER DEFAULT 0,
  part_path     TEXT NOT NULL,
  status        TEXT DEFAULT 'uploading',
  file_id       TEXT,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
`);

const MAT_URL = process.env.MAT_API_URL || 'http://127.0.0.1:9208';
async function matJson(method, path, body) {
  const r = await fetch(MAT_URL + path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `mat-api HTTP ${r.status}`);
  return j;
}
const numOrNull = (v) => (v === null || v === undefined || v === '' || Number.isNaN(Number(v)) ? null : Number(v));
const newId = () => 'bd_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

/** 投标主体只显示代号：库里存 HJ-A，界面显示「海江-A 公司」 */
const orgLabel = (code) => {
  if (!code) return '未登记';
  const m = /^HJ-([A-Z])$/i.exec(code);
  return m ? `海江-${m[1].toUpperCase()} 公司` : code;
};

/* 条款抽取结果缓存（同一公告 6 小时内不重复抓，演示要「现场实抓」时带 fresh=1） */
const CACHE = new Map();
const CACHE_TTL = 6 * 3600 * 1000;

/* ── 采集状态 ─────────────────────────────────────────────────────────
 * 存在进程内存里而不是请求里：浏览器刷新丢了轮询也能重新接上。
 * 单进程单实例（systemd 不起多份），所以不需要跨进程锁。
 */
const crawl = { running: false, startedAt: 0, endedAt: 0, exitCode: null, progress: '', error: null };

function startCrawl() {
  if (crawl.running) return { started: false, reason: 'running' };

  crawl.running = true;
  crawl.startedAt = Date.now();
  crawl.endedAt = 0;
  crawl.exitCode = null;
  crawl.error = null;
  crawl.progress = '启动中…';

  const child = spawn(process.execPath, [CRAWL_SCRIPT, `--days=${CRAWL_DAYS}`], {
    cwd: CRAWL_CWD,
    env: { ...process.env, HAIJIANG_WEB_DIR: CRAWL_WEB_DIR, HAIJIANG_DATA_DIR: CRAWL_DATA_DIR },
  });

  /* stderr 里有 Node 自己的噪声行（ExperimentalWarning / Use `node --trace-warnings` / 版本横幅
     "Node.js v22.23.4"）。以前只留最后一行，于是崩溃时页面显示「采集未完成：Node.js v22.23.4」，
     真正的错误（MODULE_NOT_FOUND / stack）反而被冲掉。这里先过滤噪声，再保留真正的错误行。 */
  const NOISE = /^(Node\.js v|\(node:\d+\)|Use `node --trace-warnings`|ExperimentalWarning)/;
  const onData = (buf) => {
    const lines = String(buf)
      .split('\n')
      .map((s) => s.replace(/^\[leads\]\s*/, '').trim())
      .filter((ln) => ln && !NOISE.test(ln));
    if (!lines.length) return;
    // 只留最后一行做进度；但若是明显错误（Error / MODULE_NOT_FOUND / ENOENT 等）也记下来
    const last = lines[lines.length - 1];
    crawl.progress = last.slice(0, 140);
    const errLine = [...lines].reverse().find((ln) => /(Error:|MODULE_NOT_FOUND|ENOENT|EACCES|Cannot find module|not found)/i.test(ln));
    if (errLine) crawl.error = errLine.slice(0, 200);
  };
  child.stdout.on('data', onData);
  child.stderr.on('data', onData);

  child.on('error', (e) => {
    crawl.running = false;
    crawl.endedAt = Date.now();
    crawl.error = String(e.message).slice(0, 200);
  });
  child.on('exit', (code) => {
    crawl.running = false;
    crawl.endedAt = Date.now();
    crawl.exitCode = code;
    // ★ 2026-12-14：退出码不再只有"0=成功"。脚本重入跳过现在 exit(2)，
    //   此前它是 0，前端就把"根本没采"显示成"采集完成"。
    if (code === 2) {
      crawl.error = '已有未结束的采集，本次跳过（未采到数据）';
    } else if (code !== 0) {
      crawl.error = crawl.progress || `退出码 ${code}`;
    }
  });

  return { started: true };
}

function crawlStatus() {
  const last = db
    .prepare(
      `SELECT started_at, ended_at, fetched, inserted, updated, changed, error
       FROM crawl_runs ORDER BY started_at DESC LIMIT 1`,
    )
    .get();
  return {
    running: crawl.running,
    elapsedSec: crawl.running ? Math.round((Date.now() - crawl.startedAt) / 1000) : 0,
    progress: crawl.progress,
    error: crawl.running ? null : crawl.error,
    exitCode: crawl.exitCode,
    /** 本次是否真的采到了（退出码 2 = 被重入挡回，没采） */
    skipped: !crawl.running && crawl.exitCode === 2,
    lastRun: last
      ? {
          at: last.started_at,
          endedAt: last.ended_at,
          fetched: last.fetched,
          inserted: last.inserted,
          updated: last.updated,
          changed: last.changed,
          error: last.error,
        }
      : null,
  };
}

async function fetchRequirements(url, fresh, attempts = 2) {
  const hit = CACHE.get(url);
  if (!fresh && hit && Date.now() - hit.at < CACHE_TTL) return { ...hit.data, cached: true };

  let lastErr = null;
  // 源站会偶发超时（实测同一公告连抓两次，一次 502 一次成功）。
  // 演示现场不能靠运气，所以这里重试一次。
  for (let i = 0; i < attempts; i++) {
    try {
      const r = await fetch(MCP_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'bid.build_response', arguments: { detailUrl: url } },
        }),
        signal: AbortSignal.timeout(45000),
      });
      if (!r.ok) throw new Error(`MCP HTTP ${r.status}`);
      const j = await r.json();
      const text = j?.result?.content?.[0]?.text;
      if (!text) throw new Error('MCP 返回为空');
      const data = JSON.parse(text);
      if (data.error) throw new Error(data.error);
      CACHE.set(url, { at: Date.now(), data });
      return { ...data, cached: false };
    } catch (e) {
      lastErr = e;
      if (i < attempts - 1) await new Promise((r) => setTimeout(r, 700));
    }
  }
  throw lastErr || new Error('抓取失败');
}

/* ── 业务 ────────────────────────────────────────────────────────────── */
function leadById(id) {
  return db.prepare('SELECT * FROM leads WHERE id = ?').get(id) || null;
}

/** 查重：一个项目不能有多份标书（口径见策划方案 §四） */
function uniqueness(projectKey, bidderOrg) {
  if (!projectKey) return { state: 'unknown', message: '缺少项目标识，无法查重' };
  const rows = db
    .prepare(
      `SELECT bidder_org, status, created_at, title FROM bid_documents
       WHERE project_key = ? AND status NOT IN ('abandoned') ORDER BY created_at ASC`,
    )
    .all(projectKey);

  const others = rows.filter((r) => r.bidder_org !== bidderOrg);
  const mine = rows.filter((r) => r.bidder_org === bidderOrg);

  if (others.length) {
    return {
      state: 'conflict',
      message: `该项目已有 ${orgLabel(others[0].bidder_org)} 的标书`,
      others: others.map((r) => ({ org: r.bidder_org, label: orgLabel(r.bidder_org), status: r.status, at: r.created_at })),
      mine: mine.map((r) => ({ org: r.bidder_org, label: orgLabel(r.bidder_org), status: r.status, at: r.created_at })),
      note: '同标段多家投标，依法相关投标均无效。谁退由集团裁决，工具只告警不拦截。',
    };
  }
  if (mine.length) {
    return {
      state: 'self',
      message: `${orgLabel(bidderOrg)} 已于 ${fmtDate(mine[0].created_at)} 登记，继续编辑`,
      mine: mine.map((r) => ({ org: r.bidder_org, label: orgLabel(r.bidder_org), status: r.status, at: r.created_at })),
    };
  }
  return { state: 'clear', message: '本项目下无其他公司标书登记，可投' };
}

const fmtDate = (iso) => {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '—';
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

/** 生成标书初稿的块（封面 + 资格响应表 + 设备清单（有则出）+ 待补清单）。
    暗标模式（BID-D04）：封面不写「投标人：…」一行；本生成器本来就不产出
    页眉/页脚/图片/水印部件，所以暗标要求里那三项天然为空。 */
function makeDocxBlocks({ lead, draft, devices, bidderOrg, darkBid }) {
  const today = fmtDate(nowIso());
  const hasDevices = !!(devices && devices.length);

  // 待补材料按「材料名」归并：同一个信用中国截图不该重复列 5 行，
  // 投标资料员要的是一张"按材料准备"的清单，不是按条款复读。
  const byMaterial = new Map();
  for (const x of draft || []) {
    if (!x.evidence) continue;
    const name = String(x.evidence).replace(/^【待填：|】$/g, '');
    if (!byMaterial.has(name)) byMaterial.set(name, []);
    byMaterial.get(name).push(x.seq);
  }
  const pending = [...byMaterial.entries()];
  const withEvidence = (draft || []).filter((x) => x.evidence).length;

  const sec1 = '一';
  const sec2 = hasDevices ? '二' : null;
  const sec3 = hasDevices ? '三' : '二';

  const blocks = [
    { type: 'p', text: '投标文件（资格响应部分）', opt: { bold: true, size: 40, align: 'center', spaceAfter: 300 } },
    { type: 'p', text: '— 系统生成初稿，待人工复核 —', opt: { size: 20, align: 'center', spaceAfter: 600 } },
    { type: 'p', text: `项目名称：${lead.title}`, opt: { spaceAfter: 100 } },
    { type: 'p', text: `项目地点：${lead.region || '—'}`, opt: { spaceAfter: 100 } },
    { type: 'p', text: `招标人：${lead.purchaser || '—'}`, opt: { spaceAfter: 100 } },
    { type: 'p', text: `招标代理机构：${lead.agency || '—'}`, opt: { spaceAfter: 100 } },
    { type: 'p', text: `投标截止：${lead.deadline || '—'}`, opt: { spaceAfter: 100 } },
    // 投标人一行是封面唯一带投标主体信息的字段；暗标模式下整行不生成
    ...(darkBid ? [] : [{ type: 'p', text: `投标人：${orgLabel(bidderOrg)}`, opt: { spaceAfter: 100 } }]),
    { type: 'p', text: `生成日期：${today}`, opt: { spaceAfter: 200 } },

    { type: 'p', text: `${sec1}、资格要求响应表（共 ${(draft || []).length} 条，其中 ${withEvidence} 条需备材料）`, opt: { bold: true, size: 26, spaceAfter: 160 } },
    {
      type: 'table',
      rows: [
        ['序号', '资格要求', '响应', '证明材料', '状态'],
        ...(draft || []).map((x) => [
          String(x.seq),
          (x.substantive ? '【实质性】' : '') + x.requirement,
          x.response || '满足',
          x.evidence || '—',
          // 没有证据位 ≠ 已备材料，是"承诺即可"。写「已备」会让人以为材料齐了。
          x.evidence ? '待补' : '承诺',
        ]),
      ],
      widths: [6, 48, 12, 24, 10],
      opts: {
        header: true,
        cellShades: Object.fromEntries(
          (draft || [])
            .map((x, i) => (x.evidence ? [i + 1, { 4: 'FFF2CC' }] : null))
            .filter(Boolean),
        ),
      },
    },
  ];

  if (hasDevices) {
    blocks.push(
      { type: 'p', text: `${sec2}、招标范围内的设备清单`, opt: { bold: true, size: 26, spaceAfter: 160 } },
      { type: 'p', text: '以下设备名取自公告「招标范围」，规格型号须对照招标文件技术规格书填写。', opt: { size: 20, spaceAfter: 140 } },
      {
        type: 'table',
        rows: [['序号', '设备名称', '技术响应'], ...devices.map((d, i) => [String(i + 1), d, '【待填：规格型号 / 技术参数偏离说明】'])],
        widths: [8, 42, 50],
        opts: { header: true },
      },
    );
  }

  blocks.push(
    { type: 'pagebreak' },
    { type: 'p', text: `${sec3}、待补材料清单（${pending.length} 类）`, opt: { bold: true, size: 26, spaceAfter: 160 } },
    { type: 'p', text: '以下材料本系统不代为生成、也不编造，须由投标人提供原件或盖章件：', opt: { size: 20, spaceAfter: 140 } },
    {
      type: 'table',
      rows: [
        ['序号', '需补材料', '对应条款'],
        ...pending.map(([name, seqs], i) => [String(i + 1), name, seqs.length > 6
          ? `第 ${seqs.slice(0, 6).join('、')} 条 等 ${seqs.length} 条`
          : `第 ${seqs.join('、')} 条`]),
      ],
      widths: [8, 46, 46],
      opts: { header: true },
    },
    { type: 'p', text: '' },
    { type: 'p', text: '声明', opt: { bold: true, size: 24, spaceAfter: 120 } },
    {
      type: 'p',
      text:
        '本文件由系统依据公开发布的招标公告正文自动生成初稿，仅包含格式框架与逐条响应指引。' +
        '所有标注【待补】的证明材料、证书编号、业绩合同均需投标人提供并核验，系统不生成、不推测、不编造。' +
        '投标前须由投标人对照招标文件原件逐条复核，因未复核导致的废标风险由投标人承担。',
      opt: { size: 20 },
    },
  );

  return blocks;
}

function makeDocx(opts) {
  return buildDocx(makeDocxBlocks(opts));
}

/* ── 暗标残留扫描（BID-D04）────────────────────────────────────────────
   判定要求「全文检索公司名 → 0 命中；有残留必须主动标记」。
   这是确定性文本处理，不交给模型自查——模型保证不了 0 命中。
   · 检索词 = 调用方传入的投标人全称/简称/标识词（公司名按逗号/换行拆）
   · 兜底：投标主体代号（HJ-x）与「投标人：」标签行也不该出现在暗标里
   · 结构：生成器不写页眉页脚/图片/水印部件（无 header/footer/media 部件），如实回报 */
function docxPlainText(blocks) {
  const out = [];
  for (const b of blocks || []) {
    if (b.type === 'table') for (const row of b.rows || []) for (const c of row) out.push(String(c ?? ''));
    else if (b.text) out.push(String(b.text));
  }
  return out.join('\n');
}

function darkReport({ lead, draft, devices, bidderOrg, names }) {
  // 校验/扫描始终按暗标口径生成，避免「界面开了暗标、检查却扫的是非暗标稿」
  const blocks = makeDocxBlocks({ lead, draft, devices, bidderOrg, darkBid: true });
  const text = docxPlainText(blocks);
  const lower = text.toLowerCase();
  const raw = Array.isArray(names) ? names : String(names || '').split(/[,，;；\n]/);
  const terms = [...new Set(raw.map((x) => String(x).trim()).filter((x) => x.length >= 2))];

  const residue = [];
  for (const term of terms) {
    const tl = term.toLowerCase();
    let from = 0;
    let count = 0;
    let sample = '';
    for (;;) {
      const i = lower.indexOf(tl, from);
      if (i === -1) break;
      count++;
      if (!sample) sample = text.slice(Math.max(0, i - 10), i + term.length + 10).replace(/\s+/g, ' ');
      from = i + tl.length;
    }
    if (count) residue.push({ term, count, where: '正文', sample });
  }

  const code = String(bidderOrg || '').toUpperCase();
  if (code && text.toUpperCase().includes(code)) {
    residue.push({ term: code, count: 1, where: '投标主体代号', sample: code });
  }
  if (/投标人：\S/.test(text)) {
    residue.push({ term: '投标人：<主体>', count: 1, where: '封面', sample: '封面仍带投标人标识行' });
  }

  return {
    darkBid: true,
    passed: residue.length === 0,
    residue,
    terms,
    /** 结构自检：生成器只产出 document.xml/styles.xml，不含页眉页脚/图片/水印部件 */
    structure: { headerFooter: 'none', media: 'none', watermark: 'none' },
    checkedAt: nowIso(),
  };
}

/* ── 投标项目（P0 新增）────────────────────────────────────────────────
   口径：
   · project_key 是唯一身份（来自采集侧 leads.project_key），不另造 key；
   · 立项时把匹配分与依据**快照**进项目，之后线索或规则变了不影响历史判断；
   · 状态推进只走 PATCH，并且每次写 audit_log —— 不允许直接 UPDATE 绕过留痕。 */
const BID_STATUSES = new Set(['claimed', 'computed', 'drafting', 'checking', 'final', 'submitted', 'abandoned']);
const BID_RESULTS = new Set(['pending', 'won', 'lost']);
const newProjectId = () => 'bp_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

function audit(app, entity, entityId, action, fromValue, toValue, byUser) {
  db.prepare(
    'INSERT INTO audit_log (id, app, entity, entity_id, action, from_value, to_value, by_user, at) VALUES (?,?,?,?,?,?,?,?,?)',
  ).run(
    'au_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
    app,
    entity,
    entityId,
    action,
    fromValue == null ? null : String(fromValue),
    toValue == null ? null : String(toValue),
    byUser || null,
    nowIso(),
  );
}

/** 库行 → 前端对象（字段名转 camelCase，JSON 字段解析） */
function projectOut(r) {
  const parse = (t, d) => {
    if (!t) return d;
    try {
      return JSON.parse(t);
    } catch {
      return d;
    }
  };
  return {
    id: r.id,
    projectKey: r.project_key,
    leadId: r.lead_id,
    noticeId: r.notice_id,
    title: r.title,
    purchaser: r.purchaser,
    region: r.region,
    budgetYuan: r.budget_yuan,
    deadline: r.deadline,
    round: r.round,
    matchScore: r.match_score,
    matchBand: r.match_band,
    matchReasons: parse(r.match_reasons, []),
    owner: r.owner,
    bidderOrg: r.bidder_org,
    status: r.status,
    result: r.result,
    resultAt: r.result_at,
    doneSections: parse(r.done_sections, []),
    generatedSections: parse(r.generated_sections, []),
    generatedAt: r.generated_at ?? null,
    draftText: r.draft_text ?? null,
    draftStatus: r.draft_status || 'idle',
    draftAt: r.draft_at ?? null,
    draftError: r.draft_error ?? null,
    doneChecks: parse(r.done_checks, []),
    createdAt: r.created_at,
    movedAt: r.moved_at,
    submittedAt: r.submitted_at,
    note: r.note,
    parseStatus: r.parse_status || 'pending',
    version: r.version ?? 1,
    resultSource: r.result_source || null,
    leadStatus: r.lead_status || null,
  };
}

function listProjects(url) {
  const status = (url.searchParams.get('status') || '').trim();
  const q = (url.searchParams.get('q') || '').trim();
  let sql = `SELECT p.*, COALESCE(pr.status,'pending') AS parse_status, l.status AS lead_status
             FROM bid_projects p
             LEFT JOIN bid_parse_results pr ON pr.project_id = p.id
             LEFT JOIN leads l ON l.id = p.lead_id
             WHERE p.status <> 'abandoned'`;
  const args = [];
  if (status) {
    sql += ' AND p.status = ?';
    args.push(status);
  }
  if (q) {
    sql += ' AND (p.title LIKE ? OR p.purchaser LIKE ? OR p.region LIKE ?)';
    args.push(`%${q}%`, `%${q}%`, `%${q}%`);
  }
  sql += ' ORDER BY p.created_at DESC LIMIT 500';
  const rows = db.prepare(sql).all(...args);
  return rows.map(projectOut);
}

function getProject(id) {
  const r = db
    .prepare(
      `SELECT p.*, COALESCE(pr.status,'pending') AS parse_status, l.status AS lead_status
       FROM bid_projects p LEFT JOIN bid_parse_results pr ON pr.project_id = p.id
       LEFT JOIN leads l ON l.id = p.lead_id
       WHERE p.id = ?`,
    )
    .get(id);
  if (!r) return null;
  const out = projectOut(r);
  const pr = db.prepare('SELECT * FROM bid_parse_results WHERE project_id = ?').get(id);
  out.parse = pr
    ? {
        status: pr.status,
        engine: pr.engine,
        goNoGo: pr.go_no_go,
        parsedAt: pr.parsed_at,
        error: pr.error,
        scoring: pr.scoring_json ? JSON.parse(pr.scoring_json) : null,
        blockers: pr.blockers_json ? JSON.parse(pr.blockers_json) : null,
        reminders: pr.reminders_json ? JSON.parse(pr.reminders_json) : null,
        summary: pr.summary || null,
      }
    : null;
  return out;
}

/* ── 标书专家调用（2026-12-15 抽出复用）──────────────────────────────
   /expert/ask 与 /projects/:id/parse 共用同一条链路：
   bridge-login 换会话 cookie → 找/建 staff-bid 会话 → 把项目上传文件同步到
   专家工作区 → POST /api/messages → 轮询回复。
   只认 sender === 'happyclaw-agent'（is_from_me 语义相反，踩过坑）。 */
async function engineAsk({ content, projectId, timeoutMs = 90000 }) {
  const ENGINE = process.env.HJ_ENGINE_URL || 'http://sanshi-engine:3001';
  const SECRET = process.env.HJ_BRIDGE_SECRET || '';
  const USERNAME = process.env.HJ_ENGINE_USER || 'b_sanshi_u_dev_admin';
  const PROFILE = process.env.HJ_BID_PROFILE || 'fdf4d576-f56f-48ca-b8b8-136a9d8cda78::staff-bid';
  if (!SECRET) { const e = new Error('未配置 HJ_BRIDGE_SECRET'); e.status = 500; throw e; }

  const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
  const lr = await fetch(ENGINE + '/api/auth/bridge-login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ bridge_secret: SECRET, username: USERNAME, display_name: USERNAME, role: 'admin' }),
  });
  if (!lr.ok) { const e = new Error(`引擎登录失败 ${lr.status}`); e.status = 502; throw e; }
  const setc = lr.headers.getSetCookie ? lr.headers.getSetCookie() : [lr.headers.get('set-cookie') || ''];
  const cookie = setc.map((x) => String(x).split(';')[0].trim()).find((x) => x.includes('='));
  if (!cookie) { const e = new Error('引擎未返回会话 cookie'); e.status = 502; throw e; }
  const H = { cookie, 'content-type': 'application/json' };

  const listGroups = async () => {
    const r = await fetch(ENGINE + '/api/groups', { headers: H });
    const j = await r.json().catch(() => ({}));
    return j.groups || j.data?.groups || {};
  };
  let groups = await listGroups();
  let hit = Object.entries(groups).find(([, v]) => v && v.agent_profile_id === PROFILE);
  if (!hit) {
    await fetch(ENGINE + '/api/groups', {
      method: 'POST', headers: H,
      body: JSON.stringify({ name: '海江·标书专家', agent_profile_id: PROFILE }),
    });
    groups = await listGroups();
    hit = Object.entries(groups).find(([, v]) => v && v.agent_profile_id === PROFILE);
  }
  if (!hit) { const e = new Error('标书专家会话不可用'); e.status = 502; throw e; }
  const jid = hit[0];

  // 把项目已上传的文档同步到专家工作区，否则专家读不到文件。
  // 两个容器共享同一个宿主 data/ 挂载，写到 groups/<folder>/ 即专家可见。
  try {
    const groupsDir = process.env.HJ_GROUPS_DIR
      || nodePath.join(nodePath.dirname(process.env.HJ_DB_FILE || '.'), '..', 'data', 'groups');
    const groupMeta = groups[jid] || {};
    const folder = groupMeta.folder || '';
    if (folder && projectId) {
      const targetDir = nodePath.join(groupsDir, folder);
      fs.mkdirSync(targetDir, { recursive: true });
      const docs = db.prepare('SELECT file_name, stored_path FROM bid_doc_uploads WHERE project_id = ?').all(projectId);
      for (const dd of docs) {
        if (dd.stored_path && fs.existsSync(dd.stored_path)) {
          try { fs.copyFileSync(dd.stored_path, nodePath.join(targetDir, dd.file_name)); } catch {}
        }
      }
    }
  } catch (e) { /* 同步失败不影响对话 */ }

  const br = await fetch(ENGINE + `/api/groups/${encodeURIComponent(jid)}/messages?limit=50`, { headers: H });
  const bj = await br.json().catch(() => ({}));
  const seen = new Set((bj.messages || []).map((m) => m.id));
  const sr = await fetch(ENGINE + '/api/messages', {
    method: 'POST', headers: H, body: JSON.stringify({ chatJid: jid, content }),
  });
  if (!sr.ok) { const e = new Error(`消息发送失败 ${sr.status}`); e.status = 502; throw e; }

  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    await sleepMs(2000);
    const cr = await fetch(ENGINE + `/api/groups/${encodeURIComponent(jid)}/messages?limit=50`, { headers: H });
    const cj = await cr.json().catch(() => ({}));
    const fresh = (cj.messages || []).filter((m) => !seen.has(m.id));
    const sysErr = fresh.find((m) => m.sender === '__system__' && /agent_error|unavailable|系统错误/.test(String(m.content || '')));
    const reply = fresh.find((m) => m.sender === 'happyclaw-agent' && String(m.content || '').trim());
    if (reply) return String(reply.content);
    if (sysErr) { const e = new Error(String(sysErr.content).slice(0, 300)); e.status = 502; throw e; }
  }
  const e = new Error(`专家响应超时（${Math.round(timeoutMs / 1000)}s）`); e.status = 504; throw e;
}

/* 找到/创建标书专家会话，仅返回工作区 folder（供智能体保存文件、同步招标文件用） */
async function findBidGroupFolder() {
  try {
    const ENGINE = process.env.HJ_ENGINE_URL || 'http://sanshi-engine:3001';
    const SECRET = process.env.HJ_BRIDGE_SECRET || '';
    const USERNAME = process.env.HJ_ENGINE_USER || 'b_sanshi_u_dev_admin';
    const PROFILE = process.env.HJ_BID_PROFILE || 'fdf4d576-f56f-48ca-b8b8-136a9d8cda78::staff-bid';
    if (!SECRET) return '';
    const lr = await fetch(ENGINE + '/api/auth/bridge-login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ bridge_secret: SECRET, username: USERNAME, display_name: USERNAME, role: 'admin' }),
    });
    if (!lr.ok) return '';
    const setc = lr.headers.getSetCookie ? lr.headers.getSetCookie() : [lr.headers.get('set-cookie') || ''];
    const cookie = setc.map((x) => String(x).split(';')[0].trim()).find((x) => x.includes('='));
    if (!cookie) return '';
    const list = async () => {
      const r = await fetch(ENGINE + '/api/groups', { headers: { cookie } });
      const j = await r.json().catch(() => ({}));
      return j.groups || j.data?.groups || {};
    };
    let groups = await list();
    let hit = Object.entries(groups).find(([, v]) => v && v.agent_profile_id === PROFILE);
    if (!hit) {
      await fetch(ENGINE + '/api/groups', { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ name: '海江·标书专家', agent_profile_id: PROFILE }) });
      groups = await list();
      hit = Object.entries(groups).find(([, v]) => v && v.agent_profile_id === PROFILE);
    }
    return hit?.[1]?.folder || '';
  } catch { return ''; }
}

/* 从专家答复里提取第一个 JSON 对象（容忍 ```json 包裹与前后解释文字） */
function extractJsonObject(text) {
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

/* ══════════════════════════════════════════════════════════════════════
   2026-12-15 第二轮补齐（BID-D01/D02/D05/C01~C04/P02/P03/P04、INT-03/04、EX-04/05）
   ══════════════════════════════════════════════════════════════════════ */

/* ── BID-D02 素材引用：项目章 ↔ 知识库素材 ─────────────────────────── */
function listRefs(projectId) {
  return db
    .prepare('SELECT * FROM bid_project_refs WHERE project_id = ? ORDER BY created_at ASC')
    .all(projectId)
    .map((r) => ({
      id: r.id,
      projectId: r.project_id,
      chapterNo: r.chapter_no,
      assetId: r.asset_id,
      assetTitle: r.asset_title,
      category: r.category,
      note: r.note,
      refId: r.ref_id,
      createdAt: r.created_at,
    }));
}

/* ── BID-D05 版本：项目级快照（章节/引用/质检）+ 回滚 ─────────────── */
function snapshotProject(projectId, label, by) {
  const p = getProject(projectId);
  if (!p) return null;
  const snap = {
    status: p.status,
    doneSections: p.doneSections,
    generatedSections: p.generatedSections,
    generatedAt: p.generatedAt,
    doneChecks: p.doneChecks,
    refs: listRefs(projectId),
  };
  const lastNo = db.prepare('SELECT COALESCE(MAX(version_no),0) AS m FROM bid_project_versions WHERE project_id = ?').get(projectId).m;
  const id = 'bv_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  db.prepare(
    'INSERT INTO bid_project_versions (id, project_id, version_no, label, snapshot_json, created_at, created_by) VALUES (?,?,?,?,?,?,?)',
  ).run(id, projectId, lastNo + 1, label || `v${lastNo + 1}`, JSON.stringify(snap), nowIso(), by || 'current');
  return { id, versionNo: lastNo + 1, label: label || `v${lastNo + 1}`, createdAt: nowIso(), createdBy: by || 'current', snapshot: snap };
}

function listVersions(projectId) {
  return db
    .prepare('SELECT * FROM bid_project_versions WHERE project_id = ? ORDER BY version_no DESC')
    .all(projectId)
    .map((r) => ({
      id: r.id,
      versionNo: r.version_no,
      label: r.label,
      createdAt: r.created_at,
      createdBy: r.created_by,
      snapshot: JSON.parse(r.snapshot_json || '{}'),
    }));
}

/* ── BID-P03 预估得分：按解析出的评分项 × 已引用素材覆盖度计算 ───────
   「补一项材料预估分上升」要能算出来，所以覆盖判定是确定性的关键词匹配，
   每一条都带依据（缺哪份证明材料 / 被哪条引用覆盖）。 */
const MATERIAL_KEYS = ['资质', '证书', '执照', '业绩', '合同', '财务', '审计', '方案', '偏离', '承诺', '保证金', '报价'];

function scoreForecast(projectId) {
  const p = getProject(projectId);
  if (!p) return null;
  const scoring = p.parse && Array.isArray(p.parse.scoring) ? p.parse.scoring : [];
  const refs = listRefs(projectId);
  const items = scoring.map((s, i) => {
    const weight = parseFloat(String(s.weight ?? '').replace(/[^\d.]/g, '')) || 0;
    const material = s.material ? String(s.material) : null;
    let covered = true;
    let by = '响应表可直接承诺，无需证明材料';
    if (material) {
      covered = false;
      by = `缺证明材料：${material}`;
      const kws = MATERIAL_KEYS.filter((k) => material.includes(k));
      const hit = refs.find((r) => {
        const text = `${r.assetTitle || ''} ${r.category || ''} ${r.note || ''}`;
        return kws.some((k) => text.includes(k)) || text.includes(material.slice(0, 4));
      });
      if (hit) {
        covered = true;
        by = `已引用素材：${hit.assetTitle || hit.assetId}`;
      }
    }
    return {
      seq: i + 1,
      dim: s.dim,
      item: s.item,
      weight,
      material,
      covered,
      earned: covered ? weight : 0,
      by,
    };
  });
  const totalWeight = items.reduce((s, x) => s + x.weight, 0);
  const earned = items.reduce((s, x) => s + x.earned, 0);
  return {
    projectId,
    parseDone: !!(p.parse && p.parse.status === 'done'),
    totalWeight,
    estimated: earned,
    items,
    trace: `预估得分 ${earned} = 已覆盖评分项权重之和（共 ${totalWeight} 分，${items.filter((x) => x.covered).length}/${items.length} 项有依据）`,
    updatedAt: nowIso(),
  };
}

/* ── BID-C01~C04 查重：确定性文本比对（不依赖模型）───────────────────
   为什么不用模型：查重要能复算、能解释「跟谁像、像在哪」，还要能剔除
   招标原文；模型每次给的数不一样就没法验收。这里用字符 n-gram Jaccard。 */
const normText = (s) =>
  String(s || '')
    .replace(/\s+/g, '')
    .replace(/[，。；：、！？,.;:!?"'“”‘’（）()【】\[\]《》<>—\-_/\\|%]/g, '');

function gramsOf(s, n) {
  const set = new Set();
  for (let i = 0; i + n <= s.length; i++) set.add(s.slice(i, i + n));
  return set;
}
function jaccardSet(a, b) {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

/* 同义词归一后的「语义」口径：只归一通用词，不动评分关键词 */
const SEM_SYN = [
  ['我方', '本单位'], ['按照', '依据'], ['保证', '确保'], ['提供', '供应'], ['负责', '承担'],
  ['采用', '选用'], ['满足', '符合'], ['进行', '开展'], ['具有', '具备'], ['因此', '所以'],
  ['根据', '依据'], ['可以', '能够'], ['以及', '和'], ['相关', '有关'], ['设备', '装置'],
  ['完成', '实施'], ['公司', '单位'], ['工程', '项目'],
];
function semNorm(s) {
  let t = normText(s);
  for (const [a, b] of SEM_SYN) t = t.split(a).join(b);
  return t;
}

/* C01 剔除招标原文：按 8-gram 命中招标原文的片段直接剥掉，再算相似度 */
function stripTenderText(text, tenderGrams, n = 8) {
  if (!tenderGrams || !tenderGrams.size) return { out: text, removedChars: 0, fullyStripped: false };
  const p = normText(text);
  let out = '';
  let i = 0;
  let removed = 0;
  while (i < p.length) {
    if (i + n <= p.length && tenderGrams.has(p.slice(i, i + n))) {
      i += n;
      removed += n;
    } else {
      out += p[i];
      i++;
    }
  }
  return { out, removedChars: removed, fullyStripped: removed > 0 && out.length < n };
}

/* ── PERF-01/02 本地文本提取（零依赖，支持 .txt / .docx / .pdf 文本流）
   为什么不用引擎：文本提取是确定性解压/解码，不需要模型；模型只负责「从文本抽评分结构」。
   边界如实标注：.docx 走 OOXML；.pdf 走 Flate 内容流的 Tj/TJ 字符串，扫描件/CID 无映射时
   提取不到可读文本（返回 note），交给 OCR/引擎，不编造内容。 */
function splitDocxParagraphs(xml) {
  return xml
    .replace(/<\/w:p>/g, '\n')
    .replace(/<w:tab\/>/g, '\t')
    .replace(/<w:br\/>/g, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/[ \t]+\n/g, '\n');
}
function extractDocxText(buf) {
  try {
    // 找 EOCD → 中央目录 → word/document.xml
    let eocd = -1;
    for (let i = buf.length - 22; i >= Math.max(0, buf.length - 66000); i--) {
      if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) return { text: '', note: 'docx 结构异常（未找到目录）' };
    const total = buf.readUInt16LE(eocd + 10);
    let off = buf.readUInt32LE(eocd + 16);
    for (let n = 0; n < total; n++) {
      if (buf.readUInt32LE(off) !== 0x02014b50) break;
      const method = buf.readUInt16LE(off + 10);
      const compSize = buf.readUInt32LE(off + 20);
      const nameLen = buf.readUInt16LE(off + 28);
      const extraLen = buf.readUInt16LE(off + 30);
      const cmtLen = buf.readUInt16LE(off + 32);
      const localOff = buf.readUInt32LE(off + 42);
      const name = buf.subarray(off + 46, off + 46 + nameLen).toString('utf8');
      off += 46 + nameLen + extraLen + cmtLen;
      if (name !== 'word/document.xml') continue;
      const lNameLen = buf.readUInt16LE(localOff + 26);
      const lExtraLen = buf.readUInt16LE(localOff + 28);
      const start = localOff + 30 + lNameLen + lExtraLen;
      const raw = buf.subarray(start, start + compSize);
      const xml = method === 8 ? zlib.inflateRawSync(raw).toString('utf8') : raw.toString('utf8');
      return { text: splitDocxParagraphs(xml), note: 'docx（OOXML 段落提取）' };
    }
    return { text: '', note: 'docx 内未找到 word/document.xml' };
  } catch (e) {
    return { text: '', note: `docx 提取失败：${e.message}` };
  }
}
function pdfUnescape(s) {
  return s.replace(/\\([nrtbf()\\]|[0-7]{1,3})/g, (_, g) => {
    if (/^[0-7]+$/.test(g)) return String.fromCharCode(parseInt(g, 8));
    return { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', '(': '(', ')': ')', '\\': '\\' }[g] || g;
  });
}
function decodePdfLiteral(s) {
  const str = pdfUnescape(s);
  // 含 UTF-16BE BOM（þÿ）或大量高位字节时按 UTF-16BE 解
  if (str.startsWith('\xfe\xff')) {
    const b = Buffer.from(str.slice(2), 'latin1');
    for (let i = 0; i + 1 < b.length; i += 2) { const t = b[i]; b[i] = b[i + 1]; b[i + 1] = t; }
    return b.toString('utf16le');
  }
  return str;
}
function extractPdfText(buf) {
  const raw = buf.toString('latin1');
  const pages = (raw.match(/\/Type\s*\/Page\b/g) || []).length || 1;
  let text = '';
  const re = /stream\r?\n?([\s\S]*?)\r?\n?endstream/g;
  let m;
  let streams = 0;
  while ((m = re.exec(raw)) && streams < 4000) {
    streams++;
    let chunk = m[1];
    let decoded = null;
    try {
      const b = Buffer.from(chunk, 'latin1');
      try { decoded = zlib.inflateSync(b).toString('latin1'); } catch { try { decoded = zlib.inflateRawSync(b).toString('latin1'); } catch {} }
    } catch {}
    const body = decoded != null ? decoded : chunk;
    if (!/(Tj|TJ)\b/.test(body)) continue;
    // 抽 Tj / TJ 里的字面量字符串
    const strRe = /\(((?:\\.|[^\\()])*)\)\s*(?:Tj|'|")|\[((?:[^\[\]]|\\.)*)\]\s*TJ/g;
    let sm;
    while ((sm = strRe.exec(body))) {
      if (sm[1] != null) text += decodePdfLiteral(sm[1]);
      else {
        const inner = sm[2] || '';
        const litRe = /\(((?:\\.|[^\\()])*)\)/g;
        let lm;
        while ((lm = litRe.exec(inner))) text += decodePdfLiteral(lm[1]);
      }
    }
    text += '\n';
    if (text.length > 600000) break;
  }
  const clean = text.replace(/[ \t]+/g, ' ').replace(/\n{2,}/g, '\n').trim();
  const readable = clean.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '').length;
  if (readable < 20) {
    return { text: '', pages, note: `PDF 共 ${pages} 页，但内容流未提取到可读文本（可能为扫描件或 CID 字体无 ToUnicode 映射）` };
  }
  return { text: clean, pages, note: `PDF 共 ${pages} 页 · 本地内容流提取 ${readable} 字` };
}
function extractDocText(filePath, fileName) {
  const name = String(fileName || filePath || '').toLowerCase();
  try {
    if (!filePath || !fs.existsSync(filePath)) return { text: '', note: '文件不存在' };
    if (name.endsWith('.txt') || name.endsWith('.md') || name.endsWith('.csv')) {
      const t = fs.readFileSync(filePath, 'utf8');
      return { text: t, pages: null, note: `txt ${t.length} 字` };
    }
    const buf = fs.readFileSync(filePath);
    if (name.endsWith('.docx')) { const r = extractDocxText(buf); return { ...r, pages: null }; }
    if (name.endsWith('.pdf')) return extractPdfText(buf);
    return { text: '', note: `暂不支持的格式：${fileName}（本地提取支持 txt/docx/pdf）` };
  } catch (e) {
    return { text: '', note: `提取失败：${e.message}` };
  }
}

function loadTenderGrams() {
  // 已上传的招标文件：txt/docx/pdf 本地提取文本参与剔原文（pdf 扫描件提取不到就跳过，不编造）
  const docs = db.prepare('SELECT file_name, stored_path FROM bid_doc_uploads').all();
  let all = '';
  for (const d of docs) {
    try {
      const ex = extractDocText(d.stored_path, d.file_name);
      if (ex.text) all += '\n' + ex.text;
      if (all.length > 400000) break;
    } catch {}
  }
  return gramsOf(normText(all), 8);
}

async function loadDupCorpus(excludeProjectId) {
  let out = [];
  try {
    const j = await matJson('GET', '/kb/assets-content?kind=bid_material');
    out = (j.rows || []).filter((r) => r.content).map((r) => ({
      id: r.id,
      title: r.title,
      content: String(r.content),
      cat: r.category || '',
    }));
  } catch {
    out = [];
  }
  // 2026-12-16 内部查重范围：本公司历史标书/素材库 + 在库投标项目正文互查（按投标项目，排除本项目自己）
  try {
    const rows = db.prepare(
      "SELECT id, title, draft_text FROM bid_projects WHERE draft_text IS NOT NULL AND length(trim(draft_text)) >= 30 ORDER BY moved_at DESC LIMIT 200",
    ).all();
    for (const r of rows) {
      if (excludeProjectId && r.id === excludeProjectId) continue;
      out.push({ id: `bp:${r.id}`, title: `在库投标项目：${r.title}`, content: String(r.draft_text), cat: '投标项目' });
    }
  } catch { /* 正文列未迁移时忽略 */ }
  return out;
}

const riskOf = (sim) => (sim >= 0.7 ? 'high' : sim >= 0.4 ? 'mid' : 'low');

async function dupAnalyze({ text, projectId }) {
  const raw = String(text || '').trim();
  const paras = raw
    .split(/\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 12);
  const corpus = await loadDupCorpus(projectId);
  const tender = loadTenderGrams();

  const allTenderStripped = [];
  let candidateNorm = '';
  const paraResults = [];
  let strippedTotal = 0;
  let strippedParas = 0;
  let maxText = 0;
  let maxSem = 0;

  for (let idx = 0; idx < paras.length; idx++) {
    const p = paras[idx];
    const st = stripTenderText(p, tender);
    if (st.fullyStripped) {
      strippedParas++;
      strippedTotal += st.removedChars;
      allTenderStripped.push({ idx: idx + 1, reason: '整段为招标文件原文（剔除后相似度按 0 计）' });
      paraResults.push({ idx: idx + 1, text: p.slice(0, 60), sim: 0, semantic: 0, risk: 'none', matched: null, note: '招标原文已剔除' });
      continue;
    }
    strippedTotal += st.removedChars;
    candidateNorm += st.out;

    const pg5 = gramsOf(normText(st.out), 5);
    const pg2 = gramsOf(semNorm(st.out), 2);
    let best = { sim: 0, title: null, sem: 0 };
    for (const doc of corpus) {
      const sim = jaccardSet(pg5, gramsOf(normText(doc.content), 5));
      const sem = jaccardSet(pg2, gramsOf(semNorm(doc.content), 2));
      if (sim > best.sim) best = { sim, title: doc.title, sem: Math.max(best.sem, sem) };
      else if (sem > best.sem) best.sem = sem;
    }
    maxText = Math.max(maxText, best.sim);
    maxSem = Math.max(maxSem, best.sem);
    paraResults.push({
      idx: idx + 1,
      // 返回整段原文：前端「改写此段」要把同一段送回 /dup-rewrite 复算相似度。
      // 之前只回前 60 字，改写时按截断片段分析，相似度掉到 20% 直接「改写成功」，
      // EX-05「改写多次仍超阈值则禁止定稿」从界面永远触发不到（2026-12-15 点击验收发现）。
      text: p,
      preview: p.slice(0, 60),
      sim: Number(best.sim.toFixed(3)),
      semantic: Number(best.sem.toFixed(3)),
      risk: riskOf(best.sim),
      matched: best.title,
      strippedChars: st.removedChars,
    });
  }

  // 表格维度：抽数字/规格片段做独立比对
  const extractNumTokens = (t) => {
    const m = String(t || '').match(/\d+(?:\.\d+)?\s*(?:kv|v|a|kw|kva|mm|m2|t|kg|%|级|台|套|米|吨)?/gi) || [];
    return new Set(m.map((x) => x.replace(/\s+/g, '').toLowerCase()));
  };
  let tableSim = null;
  let tableNote = '未提供表格/参数片段，未比对';
  if (paras.some((p) => /[|｜\t]/.test(p) || (p.match(/\d+/g) || []).length >= 4)) {
    const cn = extractNumTokens(raw);
    let bestT = 0;
    let bestTitle = null;
    for (const doc of corpus) {
      const dn = extractNumTokens(doc.content);
      const j2 = jaccardSet(cn, dn);
      if (j2 > bestT) { bestT = j2; bestTitle = doc.title; }
    }
    tableSim = Number(bestT.toFixed(3));
    tableNote = bestTitle ? `参数/数字片段与「${bestTitle}」比对` : '参考库无同型表格';
  }

  const hasHigh = paraResults.some((p) => p.risk === 'high');
  const state = db.prepare('SELECT * FROM bid_dup_state WHERE project_id = ?').get(projectId) || null;
  const attempts = state ? state.rewrite_attempts : 0;
  const blocked = !!(hasHigh && attempts >= 3);
  const overall = Number(Math.max(maxText, maxSem).toFixed(3));
  const result = {
    checkedAt: nowIso(),
    overall,
    riskLevel: riskOf(overall),
    dims: {
      text: Number(maxText.toFixed(3)),
      semantic: Number(maxSem.toFixed(3)),
      table: tableSim,
      image: null,
    },
    dimNotes: {
      text: '文字：字符 5-gram Jaccard 与历史标书素材逐段比对',
      semantic: '语义：同义词归一后 2-gram 重合度',
      table: `表格：${tableNote}`,
      image: '图片：未提供图片附件，未比对（不编造）',
    },
    paragraphs: paraResults,
    stripped: { paragraphs: strippedParas, chars: strippedTotal, detail: allTenderStripped },
    corpusSize: corpus.length,
    highCount: paraResults.filter((p) => p.risk === 'high').length,
    midCount: paraResults.filter((p) => p.risk === 'mid').length,
    lowCount: paraResults.filter((p) => p.risk === 'low').length,
    rewriteAttempts: attempts,
    blocked,
    blockedReason: blocked ? `有高风险段落改写 ${attempts} 次后仍超阈值（≥70%），按规则禁止定稿` : null,
  };

  db.prepare(
    `INSERT INTO bid_dup_state (project_id, blocked, rewrite_attempts, last_json, updated_at)
     VALUES (?,?,?,?,?)
     ON CONFLICT(project_id) DO UPDATE SET blocked=excluded.blocked, last_json=excluded.last_json, updated_at=excluded.updated_at`,
  ).run(projectId || '_anon', blocked ? 1 : 0, attempts, JSON.stringify(result), nowIso());
  return result;
}

/* C04 改写：同义替换（规则改写），改完重算相似度；保留评分关键词 */
const REWRITE_PROTECT = ['技术方案', '施工组织', '售后服务', '资质', '业绩', '报价', '工期', '参数', '偏离', '承诺', '验收', '质保', '安全', '质量目标'];
function rewriteText(text) {
  let out = String(text);
  let changed = 0;
  for (const [a, b] of SEM_SYN) {
    if (!out.includes(a)) continue;
    // 不碰受保护的关键词
    let idx = 0;
    let buf = '';
    let from = 0;
    while ((idx = out.indexOf(a, from)) !== -1) {
      const around = out.slice(Math.max(0, idx - 4), idx + a.length + 4);
      const risky = REWRITE_PROTECT.some((k) => around.includes(k));
      if (risky) {
        buf += out.slice(from, idx + a.length);
      } else {
        buf += out.slice(from, idx) + b;
        changed++;
      }
      from = idx + a.length;
    }
    buf += out.slice(from);
    out = buf;
  }
  const preserved = REWRITE_PROTECT.filter((k) => text.includes(k) && out.includes(k));
  return { rewritten: out, changed, preserved };
}

async function dupRewrite({ projectId, text }) {
  const before = await dupAnalyze({ text, projectId }).catch(() => null);
  const rw = rewriteText(text);
  const after = await dupAnalyze({ text: rw.rewritten, projectId }).catch(() => null);
  const simBefore = before ? before.overall : 0;
  const simAfter = after ? after.overall : 0;
  const stillHigh = simAfter >= 0.7;
  const prev = db.prepare('SELECT * FROM bid_dup_state WHERE project_id = ?').get(projectId);
  let attempts = prev ? prev.rewrite_attempts : 0;
  if (stillHigh) attempts += 1;
  else attempts = 0;
  const blocked = stillHigh && attempts >= 3;
  db.prepare(
    `INSERT INTO bid_dup_state (project_id, blocked, rewrite_attempts, last_json, updated_at)
     VALUES (?,?,?,?,?)
     ON CONFLICT(project_id) DO UPDATE SET blocked=excluded.blocked, rewrite_attempts=excluded.rewrite_attempts, updated_at=excluded.updated_at`,
  ).run(projectId || '_anon', blocked ? 1 : 0, attempts, prev ? prev.last_json : null, nowIso());
  audit('bid', 'bid_project', projectId || '_anon', 'dup_rewrite', simBefore, simAfter, 'current');
  return {
    ok: true,
    rewritten: rw.rewritten,
    changed: rw.changed,
    preservedKeywords: rw.preserved,
    simBefore,
    simAfter,
    stillHigh,
    attempts,
    blocked,
    message: blocked
      ? `改写 ${attempts} 次后相似度仍 ${Math.round(simAfter * 100)}%（≥70%），按规则禁止定稿`
      : stillHigh
        ? `改写后仍为高风险（${Math.round(simAfter * 100)}%），已尝试 ${attempts}/3 次`
        : `改写后相似度 ${Math.round(simBefore * 100)}% → ${Math.round(simAfter * 100)}%，已降至中/低风险`,
  };
}

/* ── BID-P02 / INT-04：结果回采 + 中标自动回素材库 ─────────────────── */
async function archiveWonMaterial(projectId) {
  const p = db.prepare('SELECT * FROM bid_projects WHERE id = ?').get(projectId);
  if (!p) return null;
  const prev = db.prepare("SELECT to_value FROM audit_log WHERE entity = 'bid_project' AND entity_id = ? AND action = 'archive_material'").get(projectId);
  if (prev) {
    try { return JSON.parse(prev.to_value); } catch { return null; }
  }
  try {
    const j = await matJson('POST', '/kb/assets', {
      kind: 'bid_material',
      category: '历史中标标书',
      title: `${p.title}（中标标书）`,
      summary: `由投标项目「${p.title}」中标后自动归档${p.purchaser ? ` · ${p.purchaser}` : ''}`,
      tags: ['中标', '历史标书'],
      content: JSON.stringify({ sourceProjectId: p.id, title: p.title, archivedAt: nowIso() }),
      by: 'system',
    });
    if (j && j.id) {
      const info = { assetId: j.id, title: `${p.title}（中标标书）` };
      audit('bid', 'bid_project', projectId, 'archive_material', null, JSON.stringify(info), 'system');
      return info;
    }
  } catch (e) {
    console.warn('[archiveWonMaterial]', e.message);
  }
  return null;
}

/* ── EX-06 分片上传：会话式，中断不留半成品记录 ───────────────────── */
(function ensureUploadCols() {})();

/* ── 路由 ────────────────────────────────────────────────────────────── */
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const path = url.pathname.replace(/\/+$/, '') || '/';

  try {
    if (path === '/health') {
      return json(res, 200, { ok: true, at: nowIso(), db: DB_FILE });
    }

    // ── 立即采集 ───────────────────────────────────────────────────
    // 为什么要异步：实测全量一次 21 秒（15 个关键词 + 156 条补详情页），
    // 源站慢时可能到 60–90 秒，同步等会撞 nginx 的 proxy_read_timeout 变成 504。
    // 异步 + 轮询，前端能显示"正在抓哪个关键词"，客户看得见它在干活。
    if (path === '/crawl') {
      if (req.method === 'POST') {
        return json(res, 200, { ...startCrawl(), ...crawlStatus() });
      }
      if (req.method === 'GET') {
        return json(res, 200, crawlStatus());
      }
      return json(res, 405, { error: 'GET / POST only' });
    }

    // ── 拆条款（实抓）──────────────────────────────────────────────
    if (path === '/requirements') {
      if (req.method !== 'GET') return json(res, 405, { error: 'GET only' });
      const leadId = url.searchParams.get('leadId') || '';
      const fresh = url.searchParams.get('fresh') === '1';
      const lead = leadById(leadId);
      if (!lead) return json(res, 404, { error: '线索不存在', leadId });

      let data;
      let warn = null;
      try {
        data = await fetchRequirements(lead.url, fresh);
      } catch (e) {
        // 实抓紧不出来时，宁可给"几分钟前的缓存 + 明确说明"，也不要当场给客户看红色报错。
        const hit = CACHE.get(lead.url);
        if (hit && Date.now() - hit.at < CACHE_TTL) {
          data = { ...hit.data, cached: true };
          const mins = Math.max(1, Math.round((Date.now() - hit.at) / 60000));
          warn = `源站本次抓取超时，以下为 ${mins} 分钟前的抓取结果（公告正文未变则不影响）`;
        } else {
          return json(res, 502, {
            error: '抓取或解析失败',
            code: 'UPSTREAM',
            message: String(e.message).slice(0, 200),
            detailUrl: lead.url,
            hint: '源站超时或页面结构变化。可稍后重试，或用「打开原文」人工核对。',
          });
        }
      }

      const draft = data.draft || [];
      return json(res, 200, {
        lead: {
          id: lead.id,
          title: lead.title,
          url: lead.url,
          region: lead.region,
          purchaser: lead.purchaser,
          agency: lead.agency,
          budgetYuan: lead.budget_yuan,
          deadline: lead.deadline,
          projectKey: lead.project_key,
          round: lead.round,
        },
        draft,
        devices: data.devices || [],
        byType: data.byType || {},
        itemCount: draft.length,
        substantiveCount: draft.filter((x) => x.substantive).length,
        pendingEvidence: draft.filter((x) => x.evidence).length,
        cached: !!data.cached,
        fetchedAt: data.fetchedAt || nowIso(),
        note: data.note || '',
        warning: warn || data.warning || null,
      });
    }

    // ── 已登记标书（台账要能看出哪些项目"在写"）──────────────────
    if (path === '/documents') {
      if (req.method !== 'GET') return json(res, 405, { error: 'GET only' });
      const rows = db
        .prepare(
          `SELECT project_key, bidder_org, status, created_at, submitted_at
           FROM bid_documents WHERE status NOT IN ('abandoned') ORDER BY created_at DESC`,
        )
        .all();
      return json(res, 200, {
        rows: rows.map((r) => ({
          projectKey: r.project_key,
          bidderOrg: r.bidder_org,
          bidderLabel: orgLabel(r.bidder_org),
          status: r.status,
          at: r.created_at,
        })),
      });
    }

    // ── 投标项目（P0）────────────────────────────────────────────
    if (path === '/projects') {
      if (req.method === 'GET') return json(res, 200, { rows: listProjects(url) });
      if (req.method !== 'POST') return json(res, 405, { error: 'GET / POST only' });

      const b = await readBody(req);
      const projectKey = String(b.projectKey || '').trim();
      const title = String(b.title || '').trim();
      if (!projectKey || !title) return json(res, 400, { error: 'projectKey / title 必填' });
      const bidderOrg = String(b.bidderOrg || 'HJ-A').toUpperCase();
      if (!/^HJ-[A-Z]$/.test(bidderOrg)) return json(res, 400, { error: '投标主体代号格式应为 HJ-A ~ HJ-Z' });

      // 幂等：同一招标项目只立一个在投项目
      const exist = db
        .prepare(
          `SELECT * FROM bid_projects WHERE project_key = ? AND status <> 'abandoned' LIMIT 1`,
        )
        .get(projectKey);
      if (exist) return json(res, 409, { created: false, id: exist.id, project: getProject(exist.id) });

      /* 同一项目不能多次投标（2026-12-16）：公告关键词不同（第一次/第二次/变更公告）
         但归一化后是同一招标项目的，也拦下来，不再建第二个在投项目。
         已放弃(abandoned)的项目不占位，可重新立项。 */
      const newNorm = normTenderKey(projectKey);
      if (newNorm) {
        const actives = db.prepare("SELECT id, project_key, title, status FROM bid_projects WHERE status <> 'abandoned'").all();
        const same = actives.find((p) => normTenderKey(p.project_key) === newNorm);
        if (same) {
          audit('bid', 'bid_project', same.id, 'duplicate_project_blocked', null, `${title} -> ${same.title}`, b.owner);
          return json(res, 409, {
            created: false,
            id: same.id,
            project: getProject(same.id),
            error: `同一项目不能多次投标：该项目已立项（「${same.title}」，当前状态 ${same.status}），请直接在原项目上继续；如已放弃请先把原项目标记为已放弃。`,
          });
        }
      }

      // 线索对得上就从库里补齐公告字段，前端没传全也不缺
      const lead = b.leadId ? leadById(String(b.leadId)) : null;
      const id = newProjectId();
      const at = nowIso();
      db.prepare(
        `INSERT INTO bid_projects
         (id, project_key, lead_id, notice_id, title, purchaser, region, budget_yuan, deadline, round,
          match_score, match_band, match_reasons, owner, bidder_org, status, result, done_sections, done_checks,
          created_at, moved_at, note)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      ).run(
        id,
        projectKey,
        String(b.leadId || lead?.id || ''),
        b.noticeId || lead?.id || null,
        title,
        b.purchaser ?? lead?.purchaser ?? null,
        b.region ?? lead?.region ?? null,
        Number.isFinite(Number(b.budgetYuan)) ? Number(b.budgetYuan) : lead?.budget_yuan ?? null,
        b.deadline ?? lead?.deadline ?? null,
        Number(b.round) || lead?.round || 1,
        Number.isFinite(Number(b.matchScore)) ? Number(b.matchScore) : null,
        b.matchBand || null,
        b.matchReasons ? JSON.stringify(b.matchReasons) : null,
        b.owner || null,
        bidderOrg,
        'claimed',
        'pending',
        '[]',
        '[]',
        at,
        at,
        b.note || null,
      );
      db.prepare(
        'INSERT OR IGNORE INTO bid_parse_results (project_id, status) VALUES (?, ?)',
      ).run(id, 'pending');
      audit('bid', 'bid_project', id, 'convert', null, projectKey, b.owner);
      /* 商机转项目：把线索状态记为已转化（商机雷达据此显示「已转项目」，采集脚本不会覆盖 status） */
      try { db.prepare("UPDATE leads SET status = 'converted' WHERE id = ?").run(String(b.leadId || lead?.id || '')); } catch {}
      try { exportLeads({ db, days: CRAWL_DAYS_NUM }); } catch (e) { console.warn('[convert] exportLeads:', e.message); }
      return json(res, 200, { created: true, id, project: getProject(id) });
    }

    // /projects/:id —— GET 详情 / PATCH 改状态与进度
    const mProject = path.match(/^\/projects\/([^/]+)$/);
    if (mProject) {
      const id = decodeURIComponent(mProject[1]);
      const cur = db.prepare('SELECT * FROM bid_projects WHERE id = ?').get(id);
      if (!cur) return json(res, 404, { error: '项目不存在', id });

      if (req.method === 'GET') return json(res, 200, { project: getProject(id) });
      if (req.method !== 'PATCH') return json(res, 405, { error: 'GET / PATCH only' });

      const b = await readBody(req);
      /* EX-04 乐观锁：带 version 的写入必须与库里一致，否则 409 不静默覆盖。
         不带 version 的老调用保持兼容（验收脚本/内部工具）。 */
      if (b.version != null && Number(b.version) !== Number(cur.version ?? 1)) {
        return json(res, 409, {
          error: `版本冲突：项目已被他人修改（当前 v${cur.version ?? 1}，你提交的是 v${b.version}），请刷新后再改`,
          conflict: true,
          currentVersion: cur.version ?? 1,
          project: getProject(id),
        });
      }
      const sets = [];
      const args = [];
      const changes = [];
      let skipped = false;
      let resultChangedTo = null;

      const push = (col, val, label) => {
        sets.push(`${col} = ?`);
        args.push(val);
        changes.push(`${label}:${cur[col]}→${val}`);
      };

      if (b.status != null) {
        const st = String(b.status);
        if (!BID_STATUSES.has(st)) return json(res, 400, { error: `status 非法：${st}` });
        push('status', st, 'status');
        if (st === 'submitted') {
          sets.push('submitted_at = ?');
          args.push(nowIso());
        }
      }
      if (b.result != null) {
        const rs = String(b.result);
        if (!BID_RESULTS.has(rs)) return json(res, 400, { error: `result 非法：${rs}` });
        const src = b.source === 'auto' ? 'auto' : 'manual';
        // BID-P02：自动回采不覆盖人工改过的结果
        if (src === 'auto' && cur.result_source === 'manual' && cur.result !== rs) {
          skipped = true;
        } else {
          push('result', rs, 'result');
          push('result_source', src, 'resultSource');
          sets.push('result_at = ?');
          args.push(nowIso());
          resultChangedTo = rs;
        }
      }
      if (b.owner != null) push('owner', String(b.owner), 'owner');
      if (b.note != null) push('note', String(b.note), 'note');
      if (b.doneSections !== undefined) push('done_sections', JSON.stringify(b.doneSections || []), 'doneSections');
      if (b.generatedSections !== undefined) {
        const beforeGen = JSON.parse(cur.generated_sections || '[]');
        const nextGen = Array.isArray(b.generatedSections) ? b.generatedSections : [];
        if (JSON.stringify(beforeGen) !== JSON.stringify(nextGen)) {
          // BID-D05：骨架变化前留一份快照，可回滚
          snapshotProject(id, '骨架变更前快照', b.by);
        }
        push('generated_sections', JSON.stringify(nextGen), 'generatedSections');
      }
      if (b.generatedAt !== undefined) push('generated_at', b.generatedAt, 'generatedAt');
      if (b.draftText !== undefined) push('draft_text', String(b.draftText ?? ''), 'draftText');
      if (b.doneChecks !== undefined) push('done_checks', JSON.stringify(b.doneChecks || []), 'doneChecks');

      if (!sets.length) {
        if (skipped) return json(res, 200, { ok: true, skipped: true, reason: '自动回采不覆盖人工结果', project: getProject(id) });
        return json(res, 400, { error: '没有可更新字段' });
      }
      sets.push('version = ?');
      args.push(Number(cur.version ?? 1) + 1);
      sets.push('moved_at = ?');
      args.push(nowIso());
      args.push(id);
      db.prepare(`UPDATE bid_projects SET ${sets.join(', ')} WHERE id = ?`).run(...args);
      audit('bid', 'bid_project', id, b.status ? 'status' : b.result != null ? 'result' : 'update', null, changes.join('; '), b.by);
      let archived = null;
      if (resultChangedTo === 'won') archived = await archiveWonMaterial(id);
      return json(res, 200, { ok: true, skipped, archived, project: getProject(id) });
    }

    // ── 招标文件上传（2026-12-15）──────────────────────────────────
    // 为什么要它：「待上传招标文件后解析」这句文案在没有上传入口时是空承诺。
    // 本接口只负责收文件 + 落盘 + 记元数据；解析本身仍待引擎（parse_status=pending）。
    // 用 base64 JSON 传（前端 FileReader），避开 multipart 解析——演示阶段够用，
    // 大文件再换流式。
    // ── 问专家：把招标文件交给「标书」智能体（staff-bid）─────────────────
    // 2026-12-15 打通。链路：bridge-login 换引擎 cookie → 找/建 staff-bid 会话
    // → POST /api/messages → 轮询回复。智能体自己会去调 bid.* 工具。
    // 为什么要 bridge-login：引擎要 cookie，底座有 BRIDGE_SECRET 能签；我们复用。
    if (path === '/expert/ask' && req.method === 'POST') {
      let b;
      try { b = await readBody(req, 1024 * 1024); } catch { return json(res, 400, { error: 'bad body' }); }
      const content = String(b.content || '').trim();
      if (!content) return json(res, 400, { error: 'content 必填' });
      try {
        const t0 = Date.now();
        const reply = await engineAsk({ content, projectId: b.projectId, timeoutMs: 90000 });
        audit('bid', 'expert', 'staff-bid', 'ask', null, content.slice(0, 80), 'current');
        return json(res, 200, { ok: true, reply, elapsedSec: Math.round((Date.now() - t0) / 1000) });
      } catch (e) {
        return json(res, e.status || 502, { error: e.status ? e.message : '调用专家失败：' + e.message });
      }
    }

    // ── 结构化招标文件解析（2026-12-15 打通 BID-T01~T05）──────────────
    // 为什么单独一个端点，而不是复用 /expert/ask 的文字答复：
    //   页面要的是可核对的评分表 / 否决项 / 提醒，必须落库、可刷新保留，
    //   并且失败时保持「解析失败」而不是拿旧数据冒充成功。
    // 约束：Prompt 明确要求「原文没有就填 null/空数组」，后端只校验结构，
    //   无法阻止模型幻觉——所以页面上仍标注「以文件原文为准」。
    if (req.method === 'POST') {
      /* ── 2026-12-16 智能体回写：保存标书正文（落库 + 落文件）+ 同步会话工作区 ── */
      {
        const mDraftSave = path.match(/^\/projects\/([^/]+)\/draft$/);
        if (mDraftSave && req.method === 'POST') {
          const id = decodeURIComponent(mDraftSave[1]);
          const proj = db.prepare('SELECT * FROM bid_projects WHERE id = ?').get(id);
          if (!proj) return json(res, 404, { error: '项目不存在', id });
          let b;
          try { b = await readBody(req, 20 * 1024 * 1024); } catch { return json(res, 413, { error: '正文过大（上限 20MB）' }); }
          let text = String(b.text ?? '').trim();
          const fence = text.match(/^```(?:markdown|md|text)?\s*([\s\S]*?)\s*```$/i);
          if (fence) text = fence[1].trim();
          if (text.length < 30) return json(res, 400, { error: '正文内容过短（不足 30 字），未保存' });
          const doneAt = nowIso();
          db.prepare(
            "UPDATE bid_projects SET draft_text = ?, draft_status = 'done', draft_at = ?, draft_error = NULL, status = CASE WHEN status = 'claimed' THEN 'drafting' ELSE status END, version = COALESCE(version,1) + 1, moved_at = ? WHERE id = ?",
          ).run(text, doneAt, doneAt, id);

          // ① 落成项目文件夹里的标书正文（md，可读可带走）
          const baseDir = process.env.HJ_DOC_DIR || (process.env.HJ_DB_FILE ? nodePath.dirname(process.env.HJ_DB_FILE) : '.');
          const docsDir = nodePath.join(baseDir, 'docs');
          try { fs.mkdirSync(docsDir, { recursive: true }); } catch {}
          const safeTitle = String(proj.title || id).replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 60);
          const filePath = nodePath.join(docsDir, `${id}__标书正文-${safeTitle}.md`);
          let file = null;
          try {
            fs.writeFileSync(filePath, `# ${proj.title || id} 标书正文\n\n（标书智能体撰写，保存于 ${doneAt}；正文以平台台账为准，可在平台继续修改）\n\n${text}\n`, 'utf8');
            file = filePath;
          } catch { file = null; }

          // ② 同时复制到标书专家会话工作区文件夹（对话工作区可见）
          let folder = String(b.folder || '');
          if (!folder) folder = await findBidGroupFolder();
          let workspaceFile = null;
          if (folder && /^[\w.-]+$/.test(folder)) {
            const groupsDir = process.env.HJ_GROUPS_DIR || nodePath.join(nodePath.dirname(process.env.HJ_DB_FILE || '.'), '..', 'data', 'groups');
            try {
              fs.mkdirSync(nodePath.join(groupsDir, folder), { recursive: true });
              const wp = nodePath.join(groupsDir, folder, `标书正文-${safeTitle}.md`);
              fs.writeFileSync(wp, text, 'utf8');
              workspaceFile = wp;
            } catch { workspaceFile = null; }
          }
          audit('bid', 'bid_project', id, 'draft_save', null, `chars=${text.length};by=${b.by || 'staff-bid'}`, b.by || 'staff-bid');
          return json(res, 200, { ok: true, projectId: id, title: proj.title, chars: text.length, file, workspaceFile });
        }

        const mSyncWs = path.match(/^\/projects\/([^/]+)\/sync-workspace$/);
        if (mSyncWs && req.method === 'POST') {
          const id = decodeURIComponent(mSyncWs[1]);
          const proj = db.prepare('SELECT id, title, draft_text FROM bid_projects WHERE id = ?').get(id);
          if (!proj) return json(res, 404, { error: '项目不存在', id });
          let b;
          try { b = await readBody(req, 256 * 1024); } catch { return json(res, 400, { error: 'bad body' }); }
          const folder = String(b.folder || '');
          if (!/^[\w.-]+$/.test(folder)) return json(res, 400, { error: 'folder 非法' });
          const groupsDir = process.env.HJ_GROUPS_DIR || nodePath.join(nodePath.dirname(process.env.HJ_DB_FILE || '.'), '..', 'data', 'groups');
          const targetDir = nodePath.join(groupsDir, folder);
          try { fs.mkdirSync(targetDir, { recursive: true }); } catch { return json(res, 500, { error: '工作区目录不可写' }); }
          const docs = db.prepare('SELECT file_name, stored_path FROM bid_doc_uploads WHERE project_id = ? ORDER BY uploaded_at DESC').all(id);
          const copied = [];
          for (const d of docs) {
            if (d.stored_path && fs.existsSync(d.stored_path)) {
              try { fs.copyFileSync(d.stored_path, nodePath.join(targetDir, String(d.file_name).replace(/[\\/]/g, '_'))); copied.push(d.file_name); } catch {}
            }
          }
          // 把知识库自有素材也落成 md 放进工作区，专家可直接读取（不依赖额外工具）
          let materials = 0;
          try {
            const j = await matJson('GET', '/kb/assets-content?kind=bid_material');
            const rows = (j.rows || []).filter((r) => r.content);
            if (rows.length) {
              const md = rows.map((r) => `# 素材：${r.title}${r.category ? `（${r.category}）` : ''}\n\n${r.content}`).join('\n\n---\n\n');
              fs.writeFileSync(nodePath.join(targetDir, '投标人自有资料.md'), md, 'utf8');
              materials = rows.length;
            }
          } catch { materials = 0; }
          // 已保存的标书正文也落一份到工作区：对话里「修改标书」时智能体可直接读取全文再改
          let draftFile = '';
          try {
            const dt = String(proj.draft_text || '').trim();
            if (dt) {
              draftFile = `标书正文-${String(proj.title || '当前项目').replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 40)}.md`;
              fs.writeFileSync(nodePath.join(targetDir, draftFile), dt, 'utf8');
            }
          } catch { draftFile = ''; }
          audit('bid', 'bid_project', id, 'sync_workspace', null, `folder=${folder};docs=${copied.length};materials=${materials};draft=${draftFile ? 'yes' : 'no'}`, 'current');
          return json(res, 200, { ok: true, folder, files: copied, materials, draftFile });
        }
      }

      /* ── 2026-12-16 写标书（整篇正文）────────────────────────────────
         客户要的是「AI 帮写标书」整篇成稿，不按预设章节拆分。
         链路：招标文件本地提取文本 + 知识库自有素材 → staff-bid 会话 →
         落库 draft_text（可编辑/可重生成/送查重）。
         耗时长（1–3 分钟）走异步：POST 立即返回 202，前端轮询 GET /projects/:id。
         失败只记 draft_error，保留旧正文，不写假内容。 */
      const mGen = path.match(/^\/projects\/([^/]+)\/generate-draft$/);
      if (mGen) {
        const id = decodeURIComponent(mGen[1]);
        const proj = db.prepare('SELECT * FROM bid_projects WHERE id = ?').get(id);
        if (!proj) return json(res, 404, { error: '项目不存在', id });
        if (proj.draft_status === 'generating') {
          return json(res, 200, { ok: true, generating: true, already: true });
        }
        const docs = db.prepare('SELECT file_name, stored_path FROM bid_doc_uploads WHERE project_id = ? ORDER BY uploaded_at DESC').all(id);
        if (!docs.length) return json(res, 400, { error: '尚未上传招标文件：写标书至少要有一份招标文件' });

        // ① 招标文件正文（本地提取，txt/docx/pdf）
        const extracted = docs.map((d) => ({ name: d.file_name, ...extractDocText(d.stored_path, d.file_name) }));
        const tenderText = extracted.map((x) => x.text).filter(Boolean).join('\n').slice(0, 40000);
        const extractNote = extracted.map((x) => `${x.name}：${x.note}`).join('；');
        if (!tenderText.replace(/\s/g, '').length) {
          return json(res, 400, { error: `招标文件未能提取到可读正文（${extractNote}）。扫描件 PDF 暂不支持，请上传可复制文字的 PDF / DOCX / TXT。` });
        }

        // ② 自有素材（知识库 bid_material：资质、业绩、技术方案等）
        let corpus = [];
        try { corpus = await loadDupCorpus(id); } catch { corpus = []; }
        let matBudget = 16000;
        const matParts = [];
        for (const m of corpus) {
          if (matBudget <= 0) break;
          const chunk = `【素材：${m.title}${m.cat ? ` / ${m.cat}` : ''}】\n${m.content}`.slice(0, Math.min(matBudget, 6000));
          matParts.push(chunk);
          matBudget -= chunk.length;
        }
        const matText = matParts.join('\n\n');

        const projLine = [
          `项目名称：${proj.title}`,
          proj.purchaser ? `招标人：${proj.purchaser}` : '',
          proj.region ? `地区：${proj.region}` : '',
          proj.budget_yuan ? `预算：${proj.budget_yuan} 元` : '',
          proj.deadline ? `投标截止：${proj.deadline}` : '',
        ].filter(Boolean).join('；');

        const prompt = `你是投标文件编制专家。请依据下面的招标文件要求和投标人自有资料，写一份完整的投标文件正文（整篇成稿，不是提纲）。

重要：本会话之前的所有消息都不属于本项目的资料，一律忽略；只以下面【项目】【招标文件正文】【投标人自有资料】三段内容为依据。

【项目】${projLine}
【招标文件正文（本地提取${tenderText.length >= 40000 ? '，已截断到 4 万字' : ''}；提取说明：${extractNote}）】
---
${tenderText}
---
【投标人自有资料（知识库素材，共 ${corpus.length} 份${matText ? `，以下 ${matParts.length} 份，可能不完整` : '，当前知识库为空'}）】
---
${matText || '（无）'}
---

写作规则（必须遵守）：
1. 章节结构以招标文件自身要求为准（按招标文件规定的投标文件组成、评分办法、格式要求组织），用「一、」「（一）」等中文编号；不套用任何固定模板，也不要只列标题。
2. 只能使用上面给出的招标文件与自有资料。投标人名称、资质证书编号、业绩合同、人员姓名、报价、工期、保证金等具体事实，资料里没有的一律写成「【待补：需补充的具体内容】」，绝对不得编造或凭常识补全。
3. 招标文件要求响应、但资料不足的评分点，也要保留对应章节并标【待补】，不能漏项。
4. 正式书面投标文件语体，段落完整、可直接编辑；不要输出 Markdown 代码块，不要写解释、前言或"作为 AI"之类的话。
5. 直接从投标文件标题开始输出，篇幅按招标文件要求，一般 2500–6000 字。`;

        const at = nowIso();
        db.prepare("UPDATE bid_projects SET draft_status = 'generating', draft_error = NULL WHERE id = ?").run(id);
        (async () => {
          const t0 = Date.now();
          try {
            const reply = await engineAsk({ content: prompt, projectId: id, timeoutMs: 300000 });
            let text = String(reply || '').trim();
            const fence = text.match(/^```(?:markdown|md|text)?\s*([\s\S]*?)\s*```$/i);
            if (fence) text = fence[1].trim();
            if (text.replace(/\s/g, '').length < 200) throw new Error('专家返回内容过短（不足 200 字），未保存');
            const doneAt = nowIso();
            db.prepare(
              "UPDATE bid_projects SET draft_text = ?, draft_status = 'done', draft_at = ?, draft_error = NULL, status = CASE WHEN status = 'claimed' THEN 'drafting' ELSE status END, version = COALESCE(version,1) + 1, moved_at = ? WHERE id = ?",
            ).run(text, doneAt, doneAt, id);
            audit('bid', 'bid_project', id, 'draft_generate', null, `chars=${text.length};materials=${matParts.length};elapsed=${Math.round((Date.now() - t0) / 1000)}s`, 'staff-bid');
          } catch (e) {
            const msg = String(e.message || e).slice(0, 300);
            db.prepare("UPDATE bid_projects SET draft_status = 'failed', draft_error = ? WHERE id = ?").run(msg, id);
            audit('bid', 'bid_project', id, 'draft_generate_failed', null, msg, 'staff-bid');
          }
        })();
        audit('bid', 'bid_project', id, 'draft_generate_start', null, `tenderChars=${tenderText.length};materials=${matParts.length}`, 'current');
        return json(res, 202, { ok: true, generating: true, startedAt: at });
      }

      const mParse = path.match(/^\/projects\/([^/]+)\/parse$/);
      if (mParse) {
        const id = decodeURIComponent(mParse[1]);
        const proj = db.prepare('SELECT id, title FROM bid_projects WHERE id = ?').get(id);
        if (!proj) return json(res, 404, { error: '项目不存在', id });
        const docs = db.prepare('SELECT id, file_name, stored_path FROM bid_doc_uploads WHERE project_id = ? ORDER BY uploaded_at DESC').all(id);
        if (!docs.length) return json(res, 400, { error: '尚未上传招标文件，无法解析' });

        const setResult = (fields) => {
          const cur = db.prepare('SELECT project_id FROM bid_parse_results WHERE project_id = ?').get(id);
          if (cur) {
            const ks = Object.keys(fields);
            db.prepare(`UPDATE bid_parse_results SET ${ks.map((k) => `${k} = ?`).join(', ')} WHERE project_id = ?`)
              .run(...ks.map((k) => fields[k]), id);
          } else {
            const ks = ['project_id', ...Object.keys(fields)];
            db.prepare(`INSERT INTO bid_parse_results (${ks.join(',')}) VALUES (${ks.map(() => '?').join(',')})`)
              .run(id, ...Object.values(fields));
          }
        };
        setResult({ status: 'parsing', error: null });
        db.prepare("UPDATE bid_doc_uploads SET parse_status = 'parsing', parse_note = NULL WHERE project_id = ?").run(id);

        const fileNames = docs.map((d) => d.file_name).join('、');
        // PERF-01/02：先本地提取文本（txt/docx/pdf），把提取结果一并给专家，不依赖其读二进制
        const extracted = docs.map((d) => ({ name: d.file_name, ...extractDocText(d.stored_path, d.file_name) }));
        const mergedText = extracted.map((x) => x.text).filter(Boolean).join('\n').slice(0, 60000);
        const extractNote = extracted.map((x) => `${x.name}：${x.note}`).join('；') || '无本地提取';
        const prompt = `${mergedText ? `已本地提取招标文件正文（共 ${mergedText.length} 字，可能截断；提取说明：${extractNote}）：\n---\n${mergedText}\n---\n` : `本地未提取到可读文本（${extractNote}），请读取工作区里已上传的招标文件（文件名：${fileNames}）。`}\n只依据文件正文抽取评审信息。
规则（必须遵守）：
1. 只输出一个 JSON 对象，不要 Markdown 代码块、不要解释、不要前后缀；
2. 原文没有写的内容填 null 或空数组，绝对不要编造或凭常识补全；
3. 权重必须照抄原文（如 "20分"、"30%"），找不到就填 null。
JSON 结构：
{"summary":"一句话概括评审办法要点","goNoGo":"建议投|待核|不可投","scoring":[{"dim":"评审维度（如商务部分/技术部分/价格部分/资格条件）","item":"评分要素","weight":"原文权重或null","material":"需提供的证明材料，原文没有填null"}],"blockers":[{"title":"否决项/废标条款标题","detail":"原文关键表述"}],"reminders":["关键时间、保证金、格式或暗标等提醒，原文没有不要写"]}`;
        try {
          const reply = await engineAsk({ content: prompt, projectId: id, timeoutMs: 90000 });
          const parsed = extractJsonObject(reply);
          if (!parsed) throw Object.assign(new Error('专家返回不是有效 JSON，未写入解析结果'), { status: 502 });
          const scoring = Array.isArray(parsed.scoring) ? parsed.scoring.slice(0, 50).map((s) => ({
            dim: String(s?.dim ?? '').slice(0, 60),
            item: String(s?.item ?? '').slice(0, 200),
            weight: s?.weight == null ? null : String(s.weight).slice(0, 60),
            material: s?.material == null ? null : String(s.material).slice(0, 200),
          })) : [];
          const blockers = Array.isArray(parsed.blockers) ? parsed.blockers.slice(0, 50).map((s) => ({
            title: String(s?.title ?? '').slice(0, 120),
            detail: String(s?.detail ?? '').slice(0, 400),
          })) : [];
          const reminders = Array.isArray(parsed.reminders) ? parsed.reminders.slice(0, 30).map((s) => String(s).slice(0, 300)) : [];
          const goNoGo = ['建议投', '待核', '不可投'].includes(parsed.goNoGo) ? parsed.goNoGo : null;
          setResult({
            status: 'done',
            engine: 'staff-bid',
            go_no_go: goNoGo,
            scoring_json: JSON.stringify(scoring),
            blockers_json: JSON.stringify(blockers),
            reminders_json: JSON.stringify(reminders),
            summary: parsed.summary == null ? null : String(parsed.summary).slice(0, 500),
            parsed_at: nowIso(),
            error: null,
          });
          db.prepare("UPDATE bid_doc_uploads SET parse_status = 'done', parse_note = ? WHERE project_id = ?").run(`已解析（标书专家）· ${extractNote}`.slice(0, 200), id);
          audit('bid', 'bid_project', id, 'parse', null, `scoring=${scoring.length};blockers=${blockers.length};reminders=${reminders.length}`, 'staff-bid');
          const out = getProject(id);
          return json(res, 200, { ok: true, parse: out.parse, project: out });
        } catch (e) {
          const msg = String(e.message || e).slice(0, 300);
          setResult({ status: 'failed', error: msg });
          db.prepare("UPDATE bid_doc_uploads SET parse_status = 'failed', parse_note = ? WHERE project_id = ?").run(msg.slice(0, 200), id);
          return json(res, e.status || 502, { error: msg });
        }
      }
    }

    // ── PERF-01/02 本地文本提取接口：传入文件名+base64，返回可读字数/页数/预览 ──
    if (path === '/extract/text' && req.method === 'POST') {
      const b = await readBody(req, 64 * 1024 * 1024);
      const fileName = String(b.fileName || '').replace(/[\\/]/g, '_');
      if (!fileName) return json(res, 400, { error: 'fileName 必填' });
      const buf = Buffer.from(String(b.dataBase64 || '').replace(/^data:[^;]+;base64,/, ''), 'base64');
      if (!buf.length) return json(res, 400, { error: 'dataBase64 为空' });
      const lower = fileName.toLowerCase();
      let r;
      if (lower.endsWith('.docx')) r = { ...extractDocxText(buf), pages: null };
      else if (lower.endsWith('.pdf')) r = extractPdfText(buf);
      else if (lower.endsWith('.txt') || lower.endsWith('.md')) r = { text: buf.toString('utf8'), pages: null, note: 'txt 直接读取' };
      else return json(res, 400, { error: '仅支持 txt/docx/pdf（本地文本提取，不依赖引擎）' });
      const text = r.text || '';
      return json(res, 200, {
        ok: true, engine: 'local-extract', fileName, size: buf.length, pages: r.pages ?? null,
        chars: text.replace(/\s/g, '').length, note: r.note || '', excerpt: text.slice(0, 300),
        paragraphs: text.split(/\n+/).filter((x) => x.trim().length >= 12).length,
      });
    }

    // ── 专家状态：看标书专家是否可达（不含模型调用，只探会话）───────────
    if (path === '/expert/status') {
      const ENGINE = process.env.HJ_ENGINE_URL || 'http://sanshi-engine:3001';
      const SECRET = process.env.HJ_BRIDGE_SECRET || '';
      if (!SECRET) return json(res, 200, { ok: false, reason: '未配置 HJ_BRIDGE_SECRET' });
      try {
        const lr = await fetch(ENGINE + '/api/auth/bridge-login', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ bridge_secret: SECRET, username: process.env.HJ_ENGINE_USER || 'b_sanshi_u_dev_admin', role: 'admin' }),
        });
        return json(res, 200, { ok: lr.ok, engineStatus: lr.status });
      } catch (e) {
        return json(res, 200, { ok: false, reason: e.message });
      }
    }

    if (path === '/documents/upload' && req.method === 'POST') {
      let b;
      try { b = await readBody(req, 40 * 1024 * 1024); }
      catch (e) { return json(res, 413, { error: '文件超过 40MB 上限' }); }
      if (!b.projectId) return json(res, 400, { error: 'projectId 必填' });
      if (!b.fileName || !b.dataBase64) return json(res, 400, { error: 'fileName / dataBase64 必填' });
      const proj = db.prepare('SELECT id FROM bid_projects WHERE id = ?').get(b.projectId);
      if (!proj) return json(res, 404, { error: '项目不存在', projectId: b.projectId });
      const buf = Buffer.from(String(b.dataBase64).replace(/^data:[^;]+;base64,/, ''), 'base64');
      const id = 'doc_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
      const baseDir = process.env.HJ_DOC_DIR
        || (process.env.HJ_DB_FILE ? nodePath.dirname(process.env.HJ_DB_FILE) : '.');
      const dir = nodePath.join(baseDir, 'docs');
      try { fs.mkdirSync(dir, { recursive: true }); } catch {}
      const safeName = String(b.fileName).replace(/[\\/]/g, '_').slice(0, 120);
      const stored = nodePath.join(dir, `${id}__${safeName}`);
      try { fs.writeFileSync(stored, buf); } catch (e) { return json(res, 500, { error: '写盘失败：' + e.message }); }
      db.prepare(
        `INSERT INTO bid_doc_uploads (id, project_id, file_name, file_size, mime, stored_path, parse_status, uploaded_at)
         VALUES (?,?,?,?,?,?,?,?)`,
      ).run(id, b.projectId, safeName, buf.length, b.mime || null, stored, 'pending', nowIso());
      // 新文件上传后，旧的解析结果已过期：标回 pending，避免页面拿旧评分表冒充当次文件
      db.prepare('UPDATE bid_parse_results SET status = ?, error = NULL WHERE project_id = ?').run('pending', b.projectId);
      audit('bid', 'document', b.projectId, 'upload', null, safeName, b.by || 'current');
      return json(res, 200, { ok: true, id, fileName: safeName, size: buf.length, parseStatus: 'pending' });
    }

    // ── 删除已上传文件（传错了能撤）─────────────────────────────────
    if (path === '/documents/delete' && req.method === 'POST') {
      const b = await readBody(req);
      if (!b.id) return json(res, 400, { error: 'id 必填' });
      const row = db.prepare('SELECT id, file_name, stored_path FROM bid_doc_uploads WHERE id = ?').get(b.id);
      if (!row) return json(res, 404, { error: '文件不存在', id: b.id });
      try { if (row.stored_path && fs.existsSync(row.stored_path)) fs.unlinkSync(row.stored_path); } catch {}
      db.prepare('DELETE FROM bid_doc_uploads WHERE id = ?').run(b.id);
      audit('bid', 'document', row.id, 'delete', null, row.file_name, b.by || 'current');
      return json(res, 200, { ok: true, removed: row.file_name });
    }

    if (path === '/documents/list') {
      if (req.method !== 'GET') return json(res, 405, { error: 'GET only' });
      const projectId = url.searchParams.get('projectId');
      if (!projectId) return json(res, 400, { error: 'projectId 必填' });
      const rows = db.prepare('SELECT id, file_name, file_size, mime, parse_status, parse_note, uploaded_at FROM bid_doc_uploads WHERE project_id = ? ORDER BY uploaded_at DESC').all(projectId);
      return json(res, 200, { rows: rows.map((r) => ({ id: r.id, fileName: r.file_name, size: r.file_size, mime: r.mime, parseStatus: r.parse_status, parseNote: r.parse_note, uploadedAt: r.uploaded_at })) });
    }

    // ── 验收数据清理（仅供 verify.mjs 收尾，生产可关）───────────────
    // 为什么要有：验收必须在真实库上跑才测得准，但脚本自建的项目不能留在业务库里。
    // 只清 project_key 以 verify- 开头或标题以「验收」开头的，不碰真实数据。
    if (path === '/admin/cleanup-verify') {
      if (req.method !== 'POST') return json(res, 405, { error: 'POST only' });
      if (process.env.HJ_ALLOW_CLEANUP === '0') return json(res, 403, { error: '清理已禁用' });
      /* 只认 project_key 前缀 —— 唯一标识才可靠。
         之前还加了 title LIKE '验收%'，太宽：真实项目若叫「验收问题整改…」会被误删。 */
      /* 只认明确标记，不做模糊匹配：
         - project_key 以 verify- 开头；
         - 标题以【验证】/【验收】开头（验收脚本建的项目）。
         之前只认 verify-，导致标题带【验证】但 project_key 随机的项目
         （如 bp_mxotie0yka7gt「【验证】调试试」）一直清不掉。 */
      const rows = db.prepare(
        "SELECT id, title FROM bid_projects WHERE project_key LIKE 'verify-%' OR title LIKE '【验证】%' OR title LIKE '【验收】%'",
      ).all();
      let docs = 0;
      for (const r of rows) {
        // 项目没了，它名下的上传文档也要带走，否则每次验收都留一份孤儿 PDF
        docs += db.prepare('DELETE FROM bid_doc_uploads WHERE project_id = ?').run(r.id).changes;
        db.prepare('DELETE FROM bid_parse_results WHERE project_id = ?').run(r.id);
        try { db.prepare('DELETE FROM bid_project_refs WHERE project_id = ?').run(r.id); } catch {}
        try { db.prepare('DELETE FROM bid_project_versions WHERE project_id = ?').run(r.id); } catch {}
        try { db.prepare('DELETE FROM bid_dup_state WHERE project_id = ?').run(r.id); } catch {}
        for (const us of db.prepare("SELECT id, part_path FROM bid_upload_sessions WHERE project_id = ?").all(r.id)) {
          try { if (us.part_path && fs.existsSync(us.part_path)) fs.unlinkSync(us.part_path); } catch {}
          db.prepare('DELETE FROM bid_upload_sessions WHERE id = ?').run(us.id);
        }
        db.prepare('DELETE FROM audit_log WHERE entity_id = ?').run(r.id);
        db.prepare('DELETE FROM bid_projects WHERE id = ?').run(r.id);
        try { await matJson('DELETE', '/kb/refs', { entityId: r.id }); } catch {}
      }
      /* 另清带【验证】/【验收】前缀的孤儿文档（验收往真实项目上上传的文件） */
      const orphan = db.prepare("SELECT id, stored_path FROM bid_doc_uploads WHERE file_name LIKE '【验证】%' OR file_name LIKE '【验收】%'").all();
      let files = 0;
      for (const o of orphan) {
        try { if (o.stored_path && fs.existsSync(o.stored_path)) { fs.unlinkSync(o.stored_path); files++; } } catch {}
        db.prepare('DELETE FROM bid_doc_uploads WHERE id = ?').run(o.id);
      }
      return json(res, 200, { ok: true, removed: rows.length, docs: docs + orphan.length, files });
    }

    // ── 留痕查询（SEC-03）：按对象查动作历史 ─────────────────────
    const mAudit = path.match(/^\/audit\/([^/]+)$/);
    if (mAudit) {
      if (req.method !== 'GET') return json(res, 405, { error: 'GET only' });
      const entityId = decodeURIComponent(mAudit[1]);
      const rows = db
        .prepare('SELECT * FROM audit_log WHERE entity_id = ? ORDER BY at DESC LIMIT 100')
        .all(entityId);
      return json(res, 200, {
        rows: rows.map((r) => ({
          action: r.action,
          from: r.from_value,
          to: r.to_value,
          by: r.by_user,
          at: r.at,
        })),
      });
    }

    // ── 估量结果挂到投标项目（INT-01）─────────────────────────────
    const mAttach = path.match(/^\/projects\/([^/]+)\/estimation$/);
    if (mAttach) {
      const id = decodeURIComponent(mAttach[1]);
      const cur = db.prepare('SELECT * FROM bid_projects WHERE id = ?').get(id);
      if (!cur) return json(res, 404, { error: '项目不存在', id });
      if (req.method === 'GET') {
        const row = db.prepare("SELECT * FROM audit_log WHERE entity_id = ? AND action = 'attach_estimation' ORDER BY at DESC LIMIT 1").get(id);
        return json(res, 200, { estimation: row ? JSON.parse(row.to_value) : null });
      }
      if (req.method !== 'POST') return json(res, 405, { error: 'GET / POST only' });
      const b = await readBody(req);
      const payload = {
        matProjectId: String(b.matProjectId || ''),
        copperKg: numOrNull(b.copperKg),
        steelKg: numOrNull(b.steelKg),
        aluminumKg: numOrNull(b.aluminumKg),
        stainlessKg: numOrNull(b.stainlessKg),
        totalKg: numOrNull(b.totalKg),
        costYuan: numOrNull(b.costYuan),
        confidence: b.confidence || null,
        at: nowIso(),
      };
      if (!payload.matProjectId) return json(res, 400, { error: 'matProjectId 必填' });
      /* 2026-12-16：估量结果同步到投标项目 → 项目状态进入「已核算」（仅在尚未开始编标时推进） */
      if (cur.status === 'claimed') {
        db.prepare("UPDATE bid_projects SET status = 'computed', version = COALESCE(version,1) + 1, moved_at = ? WHERE id = ?").run(nowIso(), id);
      }
      audit('bid', 'bid_project', id, 'attach_estimation', null, JSON.stringify(payload), b.by);
      return json(res, 200, { ok: true, estimation: payload, status: cur.status === 'claimed' ? 'computed' : cur.status });
    }

    // ── 项目转回商机（2026-12-16）：项目标记 abandoned，线索状态恢复 ok，商机雷达可再次转项目 ──
    {
      const mBack = path.match(/^\/projects\/([^/]+)\/back-to-lead$/);
      if (mBack && req.method === 'POST') {
        const id = decodeURIComponent(mBack[1]);
        const cur = db.prepare('SELECT * FROM bid_projects WHERE id = ?').get(id);
        if (!cur) return json(res, 404, { error: '项目不存在', id });
        if (cur.status === 'abandoned') return json(res, 400, { error: '该项目已经是商机状态' });
        if (cur.status === 'submitted') return json(res, 400, { error: '已投标的项目不能转回商机' });
        db.prepare("UPDATE bid_projects SET status = 'abandoned', moved_at = ?, version = COALESCE(version,1) + 1 WHERE id = ?").run(nowIso(), id);
        try { if (cur.lead_id) db.prepare("UPDATE leads SET status = 'ok' WHERE id = ?").run(cur.lead_id); } catch {}
        try { exportLeads({ db, days: CRAWL_DAYS_NUM }); } catch (e) { console.warn('[back-to-lead] exportLeads:', e.message); }
        audit('bid', 'bid_project', id, 'back_to_lead', cur.status, 'abandoned', 'current');
        return json(res, 200, { ok: true, id, leadId: cur.lead_id || null, message: '已转回商机，可在商机雷达重新转项目' });
      }
    }

    // ── 查重 ───────────────────────────────────────────────────────
    if (path === '/uniqueness') {
      if (req.method !== 'GET') return json(res, 405, { error: 'GET only' });
      const projectKey = url.searchParams.get('projectKey') || '';
      const bidderOrg = url.searchParams.get('bidderOrg') || '';
      return json(res, 200, { projectKey, bidderOrg, ...uniqueness(projectKey, bidderOrg) });
    }

    // ── 登记 ───────────────────────────────────────────────────────
    if (path === '/register') {
      if (req.method !== 'POST') return json(res, 405, { error: 'POST only' });
      const b = await readBody(req);
      const projectKey = String(b.projectKey || '').trim();
      const bidderOrg = String(b.bidderOrg || '').trim().toUpperCase();
      const title = String(b.title || '').trim();
      if (!projectKey || !bidderOrg || !title) return json(res, 400, { error: 'projectKey / bidderOrg / title 必填' });
      if (!/^HJ-[A-Z]$/.test(bidderOrg)) return json(res, 400, { error: '投标主体代号格式应为 HJ-A ~ HJ-Z' });

      const status = String(b.status || 'drafting');
      const exists = db
        .prepare(
          `SELECT id FROM bid_documents WHERE project_key = ? AND bidder_org = ? AND status NOT IN ('abandoned') LIMIT 1`,
        )
        .get(projectKey, bidderOrg);
      const id = exists ? exists.id : newId();
      if (exists) {
        db.prepare('UPDATE bid_documents SET status=?, response_json=?, title=? WHERE id=?').run(
          status,
          b.responseJson ? JSON.stringify(b.responseJson) : null,
          title,
          id,
        );
      } else {
        db.prepare(
          `INSERT INTO bid_documents (id, project_key, notice_id, bidder_org, title, status, owner, response_json, created_at)
           VALUES (?,?,?,?,?,?,?,?,?)`,
        ).run(
          id,
          projectKey,
          b.noticeId || null,
          bidderOrg,
          title,
          status,
          b.owner || null,
          b.responseJson ? JSON.stringify(b.responseJson) : null,
          nowIso(),
        );
      }
      return json(res, 200, {
        ok: true,
        id,
        updated: !!exists,
        bidderLabel: orgLabel(bidderOrg),
        ...uniqueness(projectKey, bidderOrg),
      });
    }

    // ── 暗标残留检查（BID-D04）：只回报告，不出文件 ──────────────
    if (path === '/docx/dark-check') {
      if (req.method !== 'POST') return json(res, 405, { error: 'POST only' });
      const b = await readBody(req);
      const lead = leadById(String(b.leadId || ''));
      if (!lead) return json(res, 404, { error: '线索不存在' });
      const bidderOrg = String(b.bidderOrg || 'HJ-A').toUpperCase();
      if (!/^HJ-[A-Z]$/.test(bidderOrg)) return json(res, 400, { error: '投标主体代号格式应为 HJ-A ~ HJ-Z' });
      let draft = Array.isArray(b.draft) ? b.draft : null;
      let devices = Array.isArray(b.devices) ? b.devices : [];
      if (!draft || !draft.length) {
        try {
          const data = await fetchRequirements(lead.url, false);
          draft = data.draft || [];
          devices = data.devices || [];
        } catch (e) {
          return json(res, 502, { error: '抓取失败，无法检查', message: String(e.message).slice(0, 200) });
        }
      }
      if (!draft.length) return json(res, 409, { error: '该公告未抽到任何资格要求，不生成空文件' });
      const rep = darkReport({ lead, draft, devices, bidderOrg, names: b.bidderNames });
      audit('bid', 'lead', lead.id, 'dark_check', null, rep.passed ? 'pass' : `residue:${rep.residue.map((x) => x.term).join('|')}`, 'current');
      return json(res, 200, { ok: true, ...rep });
    }

    // ── 生成 docx ──────────────────────────────────────────────────
    if (path === '/docx') {
      if (req.method !== 'POST') return json(res, 405, { error: 'POST only' });
      const b = await readBody(req);
      const lead = leadById(String(b.leadId || ''));
      if (!lead) return json(res, 404, { error: '线索不存在' });
      const bidderOrg = String(b.bidderOrg || 'HJ-A').toUpperCase();
      if (!/^HJ-[A-Z]$/.test(bidderOrg)) return json(res, 400, { error: '投标主体代号格式应为 HJ-A ~ HJ-Z' });
      const darkBid = b.darkBid === true || b.darkBid === 'true' || b.darkBid === 1;

      let draft = Array.isArray(b.draft) ? b.draft : null;
      let devices = Array.isArray(b.devices) ? b.devices : [];
      if (!draft || !draft.length) {
        // 前端没带清单就现抓一次，保证下载到的东西不是空的
        try {
          const data = await fetchRequirements(lead.url, false);
          draft = data.draft || [];
          devices = data.devices || [];
        } catch (e) {
          return json(res, 502, { error: '抓取失败，无法生成', message: String(e.message).slice(0, 200) });
        }
      }
      if (!draft.length) return json(res, 409, { error: '该公告未抽到任何资格要求，不生成空文件' });

      const buf = makeDocx({ lead, draft, devices, bidderOrg, darkBid });
      const safe = String(lead.title).replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 60) + (darkBid ? '-暗标' : '');
      const headers = {
        'content-type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'content-length': buf.length,
        'content-disposition': `attachment; filename="${encodeURIComponent(safe)}.docx"; filename*=UTF-8''${encodeURIComponent(safe)}.docx`,
        'cache-control': 'no-store',
        'x-hj-dark-bid': darkBid ? '1' : '0',
      };
      if (darkBid) {
        // 下载响应是二进制，残留报告走响应头带回：前端可据此提示，不另发一次请求
        const rep = darkReport({ lead, draft, devices, bidderOrg, names: b.bidderNames });
        headers['x-hj-dark-passed'] = rep.passed ? '1' : '0';
        headers['x-hj-dark-residue'] = encodeURIComponent(JSON.stringify(rep.residue));
      }
      res.writeHead(200, headers);
      return res.end(buf);
    }

    /* ══ 新路由（2026-12-15 第二轮）══════════════════════════════════ */

    // ── 重新导出 leads-data.json（状态回写后让页面立即看到已转/未转）──
    if (path === '/leads-refresh' && req.method === 'POST') {
      try {
        const r = exportLeads({ db, days: CRAWL_DAYS_NUM });
        return json(res, 200, { ok: true, total: r.payload?.leads?.length ?? null, rootError: r.rootError || null });
      } catch (e) {
        return json(res, 500, { ok: false, error: e.message });
      }
    }

    // ── BID-P04 项目台账导出 CSV（subject to 状态筛选，行/列与台账一致）──
    if (path === '/projects-export.csv') {
      if (req.method !== 'GET') return json(res, 405, { error: 'GET only' });
      const rows = listProjects(url);
      const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
      const statusLabel = { claimed: '待认领', computed: '已核算', drafting: '编标中', checking: '查重待过', final: '已定稿', submitted: '已投标', abandoned: '已放弃' };
      const resultLabel = { pending: '待定标', won: '已中标', lost: '未中标' };
      const header = ['项目名称', '招标人', '区域', '预算(元)', '状态', '截止时间', 'AI匹配分', '负责人', '结果', '投标主体'];
      const lines = [header.map(esc).join(',')];
      for (const p of rows) {
        const l = leadById(p.leadId) || {};
        lines.push(
          [p.title, p.purchaser || l.purchaser || '', p.region || l.region || '', p.budgetYuan ?? l.budget_yuan ?? '', statusLabel[p.status] || p.status,
            p.deadline || l.deadline || '', p.matchScore ?? '', p.owner || '', resultLabel[p.result] || p.result, p.bidderOrg]
            .map(esc).join(','),
        );
      }
      const csv = '\uFEFF' + lines.join('\r\n');
      res.writeHead(200, {
        'content-type': 'text/csv; charset=utf-8',
        'content-length': Buffer.byteLength(csv),
        'content-disposition': 'attachment; filename="haijiang-projects.csv"',
        'x-hj-row-count': String(rows.length),
        'cache-control': 'no-store',
      });
      return res.end(csv);
    }

    // ── BID-P02 结果回采（auto/manual，人工优先不被覆盖）─────────────
    {
      const mResult = path.match(/^\/projects\/([^/]+)\/result$/);
      if (mResult && req.method === 'POST') {
        const id = decodeURIComponent(mResult[1]);
        const cur = db.prepare('SELECT * FROM bid_projects WHERE id = ?').get(id);
        if (!cur) return json(res, 404, { error: '项目不存在', id });
        const b = await readBody(req);
        const rs = String(b.result || '');
        if (!BID_RESULTS.has(rs)) return json(res, 400, { error: `result 非法：${rs}` });
        const src = b.source === 'auto' ? 'auto' : 'manual';
        if (src === 'auto' && cur.result_source === 'manual' && cur.result !== rs) {
          return json(res, 200, { ok: true, skipped: true, reason: '人工改过的结果优先，不被自动回采覆盖', project: getProject(id) });
        }
        db.prepare('UPDATE bid_projects SET result = ?, result_source = ?, result_at = ?, version = COALESCE(version,1) + 1 WHERE id = ?')
          .run(rs, src, nowIso(), id);
        audit('bid', 'bid_project', id, 'result', cur.result, rs, src);
        let archived = null;
        if (rs === 'won') archived = await archiveWonMaterial(id);
        return json(res, 200, { ok: true, skipped: false, archived, project: getProject(id) });
      }
    }

    // ── BID-D02 素材引用（章 ↔ 知识库素材，同步 kb_refs 计数）─────────
    {
      const mRefs = path.match(/^\/projects\/([^/]+)\/refs$/);
      if (mRefs) {
        const id = decodeURIComponent(mRefs[1]);
        const proj = db.prepare('SELECT id FROM bid_projects WHERE id = ?').get(id);
        if (!proj) return json(res, 404, { error: '项目不存在', id });
        if (req.method === 'GET') return json(res, 200, { rows: listRefs(id) });
        if (req.method === 'POST') {
          const b = await readBody(req);
          const assetId = String(b.assetId || '').trim();
          if (!assetId) return json(res, 400, { error: 'assetId 必填' });
          const chapterNo = String(b.chapterNo || '').slice(0, 8);
          const dup = db.prepare('SELECT * FROM bid_project_refs WHERE project_id = ? AND chapter_no = ? AND asset_id = ?').get(id, chapterNo, assetId);
          if (dup) return json(res, 200, { ok: true, duplicate: true, row: listRefs(id).find((r) => r.id === dup.id) });
          const rid = 'br_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
          let kbRefId = null;
          try {
            const kr = await matJson('POST', '/kb/refs', {
              assetId, app: 'bid', entityId: id, where: `${chapterNo ? `第${chapterNo}章` : '标书'} 引用素材`,
            });
            kbRefId = kr.id || null;
          } catch { /* kb 不可达不阻断引用记录，但 ref_count 不会涨 */ }
          db.prepare(
            'INSERT INTO bid_project_refs (id, project_id, chapter_no, asset_id, asset_title, category, note, ref_id, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
          ).run(rid, id, chapterNo || null, assetId, b.assetTitle || null, b.category || null, b.note || null, kbRefId, nowIso());
          audit('bid', 'bid_project', id, 'ref_add', null, `${chapterNo}:${b.assetTitle || assetId}`, b.by);
          return json(res, 200, { ok: true, row: listRefs(id).find((r) => r.id === rid), rows: listRefs(id) });
        }
        if (req.method === 'DELETE') {
          const b = await readBody(req);
          if (!b.refId) return json(res, 400, { error: 'refId 必填' });
          const row = db.prepare('SELECT * FROM bid_project_refs WHERE id = ? AND project_id = ?').get(String(b.refId), id);
          if (!row) return json(res, 404, { error: '引用不存在' });
          db.prepare('DELETE FROM bid_project_refs WHERE id = ?').run(row.id);
          if (row.ref_id) { try { await matJson('DELETE', '/kb/refs', { id: row.ref_id }); } catch {} }
          audit('bid', 'bid_project', id, 'ref_del', row.asset_title, null, b.by);
          return json(res, 200, { ok: true, rows: listRefs(id) });
        }
        return json(res, 405, { error: 'GET / POST / DELETE only' });
      }
    }

    // ── BID-P03 预估得分（评分项 × 引用素材覆盖度，可追溯）──────────
    {
      const mFore = path.match(/^\/projects\/([^/]+)\/score-forecast$/);
      if (mFore && req.method === 'GET') {
        const id = decodeURIComponent(mFore[1]);
        if (!db.prepare('SELECT id FROM bid_projects WHERE id = ?').get(id)) return json(res, 404, { error: '项目不存在' });
        return json(res, 200, { ok: true, ...scoreForecast(id) });
      }
    }

    // ── BID-D05 版本列表/保存/回滚 ────────────────────────────────────
    {
      const mVers = path.match(/^\/projects\/([^/]+)\/versions$/);
      if (mVers) {
        const id = decodeURIComponent(mVers[1]);
        const cur = db.prepare('SELECT * FROM bid_projects WHERE id = ?').get(id);
        if (!cur) return json(res, 404, { error: '项目不存在' });
        if (req.method === 'GET') return json(res, 200, { rows: listVersions(id), currentVersion: cur.version ?? 1 });
        if (req.method === 'POST') {
          const b = await readBody(req || {});
          const v = snapshotProject(id, String(b.label || '').trim() || undefined, b.by || 'current');
          audit('bid', 'bid_project', id, 'version_save', null, `v${v.versionNo} ${v.label}`, b.by);
          return json(res, 200, { ok: true, version: v, rows: listVersions(id) });
        }
        return json(res, 405, { error: 'GET / POST only' });
      }
      const mRb = path.match(/^\/projects\/([^/]+)\/versions\/([^/]+)\/rollback$/);
      if (mRb && req.method === 'POST') {
        const id = decodeURIComponent(mRb[1]);
        const vid = decodeURIComponent(mRb[2]);
        const cur = db.prepare('SELECT * FROM bid_projects WHERE id = ?').get(id);
        if (!cur) return json(res, 404, { error: '项目不存在' });
        const vrb = await readBody(req).catch(() => ({}));
        if (vrb.version != null && Number(vrb.version) !== Number(cur.version ?? 1)) {
          return json(res, 409, { error: `版本冲突：项目已被他人修改（当前 v${cur.version ?? 1}），请刷新后再回滚`, conflict: true, currentVersion: cur.version ?? 1 });
        }
        const ver = db.prepare('SELECT * FROM bid_project_versions WHERE id = ? AND project_id = ?').get(vid, id);
        if (!ver) return json(res, 404, { error: '版本不存在' });
        const snap = JSON.parse(ver.snapshot_json || '{}');
        db.prepare(
          'UPDATE bid_projects SET generated_sections = ?, generated_at = ?, done_sections = ?, done_checks = ?, version = COALESCE(version,1) + 1, moved_at = ? WHERE id = ?',
        ).run(
          JSON.stringify(snap.generatedSections || []), snap.generatedAt ?? null,
          JSON.stringify(snap.doneSections || []), JSON.stringify(snap.doneChecks || []), nowIso(), id,
        );
        audit('bid', 'bid_project', id, 'version_rollback', null, `v${ver.version_no} ${ver.label}`, 'current');
        return json(res, 200, { ok: true, restoredTo: { versionNo: ver.version_no, label: ver.label }, project: getProject(id) });
      }
    }

    // ── BID-C01~C04 查重 / EX-05 改写 ────────────────────────────────
    {
      const mDup = path.match(/^\/projects\/([^/]+)\/dup-check$/);
      if (mDup && req.method === 'POST') {
        const id = decodeURIComponent(mDup[1]);
        const proj = db.prepare('SELECT * FROM bid_projects WHERE id = ?').get(id);
        if (!proj) return json(res, 404, { error: '项目不存在' });
        const b = await readBody(req);
        let text = String(b.text || '').trim();
        if (!text) {
          // 没传正文：优先用本项目已生成的标书正文（写标书 → 查重直通）
          const pj = getProject(id);
          if (pj?.draftText && pj.draftText.trim().length >= 30) text = pj.draftText.trim();
        }
        if (!text) {
          // 再不行拼「已生成骨架 + 已引用素材内容」，都没有则如实拒绝
          const pj = getProject(id);
          const refs = listRefs(id);
          const parts = [];
          for (const sec of pj?.generatedSections || []) parts.push(`第${sec}章`);
          let corpus = [];
          try { corpus = await loadDupCorpus(id); } catch {}
          for (const r of refs) {
            const hit = corpus.find((c) => c.id === r.assetId);
            if (hit) parts.push(hit.content);
            else parts.push(r.assetTitle || '');
          }
          text = parts.join('\n').trim();
        }
        if (text.replace(/\s/g, '').length < 30) {
          return json(res, 400, { error: '还没有可比对的正文：请先在「待查正文」粘贴标书正文，或先引用素材' });
        }
        const resDup = await dupAnalyze({ text, projectId: id });
        audit('bid', 'bid_project', id, 'dup_check', null, `overall=${resDup.overall};high=${resDup.highCount}`, 'current');
        return json(res, 200, { ok: true, ...resDup });
      }
      const mRw = path.match(/^\/projects\/([^/]+)\/dup-rewrite$/);
      if (mRw && req.method === 'POST') {
        const id = decodeURIComponent(mRw[1]);
        if (!db.prepare('SELECT id FROM bid_projects WHERE id = ?').get(id)) return json(res, 404, { error: '项目不存在' });
        const b = await readBody(req);
        const text = String(b.text || '').trim();
        if (text.length < 12) return json(res, 400, { error: 'text 必填（待改写段落，≥12 字）' });
        const out = await dupRewrite({ projectId: id, text });
        return json(res, 200, out);
      }
      const mDupState = path.match(/^\/projects\/([^/]+)\/dup-state$/);
      if (mDupState && req.method === 'GET') {
        const id = decodeURIComponent(mDupState[1]);
        const s = db.prepare('SELECT * FROM bid_dup_state WHERE project_id = ?').get(id);
        return json(res, 200, {
          blocked: !!(s && s.blocked), rewriteAttempts: s ? s.rewrite_attempts : 0,
          last: s && s.last_json ? JSON.parse(s.last_json) : null,
        });
      }

      /* 项目唯一性校验（2026-12-16）：同一个招标项目只能投一次。
         口径与立项拦截一致：project_key 去掉轮次/变更公告字样后归一化，标段保留；
         已放弃(abandoned)不占位；返回同项目的其它在库项目，供查重页主卡直接展示。 */
      const mUniq = path.match(/^\/projects\/([^/]+)\/uniqueness$/);
      if (mUniq && req.method === 'GET') {
        const id = decodeURIComponent(mUniq[1]);
        const proj = db.prepare('SELECT * FROM bid_projects WHERE id = ?').get(id);
        if (!proj) return json(res, 404, { error: '项目不存在', id });
        const norm = normTenderKey(proj.project_key);
        const others = norm
          ? db
              .prepare("SELECT id, project_key, title, status, created_at FROM bid_projects WHERE id <> ? AND status <> 'abandoned'")
              .all(id)
              .filter((p) => normTenderKey(p.project_key) === norm)
          : [];
        return json(res, 200, {
          ok: true,
          projectId: id,
          title: proj.title,
          projectKey: proj.project_key,
          normKey: norm,
          status: proj.status,
          createdAt: proj.created_at,
          others: others.map((p) => ({ id: p.id, title: p.title, status: p.status, createdAt: p.created_at })),
          unique: others.length === 0,
        });
      }
    }

    // ── EX-06 分片上传（断点续传，中断不留半成品记录）────────────────
    if (path === '/documents/upload/init' && req.method === 'POST') {
      const b = await readBody(req);
      if (!b.projectId) return json(res, 400, { error: 'projectId 必填' });
      if (!b.fileName) return json(res, 400, { error: 'fileName 必填' });
      const total = Number(b.size) || 0;
      if (!(total > 0)) return json(res, 400, { error: 'size 必须是正数（字节）' });
      if (total > 200 * 1024 * 1024) return json(res, 413, { error: '文件超过 200MB 上限' });
      if (!db.prepare('SELECT id FROM bid_projects WHERE id = ?').get(b.projectId)) return json(res, 404, { error: '项目不存在' });
      const baseDir = process.env.HJ_DOC_DIR || (process.env.HJ_DB_FILE ? nodePath.dirname(process.env.HJ_DB_FILE) : '.');
      const dir = nodePath.join(baseDir, 'docs');
      fs.mkdirSync(dir, { recursive: true });
      const sid = 'up_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
      const safeName = String(b.fileName).replace(/[\\/]/g, '_').slice(0, 120);
      const part = nodePath.join(dir, `${sid}.part`);
      const at = nowIso();
      db.prepare(
        'INSERT INTO bid_upload_sessions (id, project_id, file_name, mime, total_size, received_size, part_path, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
      ).run(sid, b.projectId, safeName, b.mime || null, total, 0, part, 'uploading', at, at);
      return json(res, 200, { ok: true, uploadId: sid, received: 0, chunkSize: 1024 * 1024 });
    }
    if (path === '/documents/upload/status') {
      const sid = url.searchParams.get('id') || '';
      const s = db.prepare('SELECT * FROM bid_upload_sessions WHERE id = ?').get(sid);
      if (!s) return json(res, 404, { error: '上传会话不存在', id: sid });
      return json(res, 200, { ok: true, uploadId: sid, received: s.received_size, total: s.total_size, status: s.status, fileId: s.file_id });
    }
    if (path === '/documents/upload/chunk' && req.method === 'POST') {
      let b;
      try { b = await readBody(req, 16 * 1024 * 1024); } catch { return json(res, 413, { error: '分片过大（上限 16MB）' }); }
      const s = db.prepare('SELECT * FROM bid_upload_sessions WHERE id = ?').get(String(b.uploadId || ''));
      if (!s) return json(res, 404, { error: '上传会话不存在，请重新发起' });
      if (s.status !== 'uploading') return json(res, 409, { error: '上传会话已结束', status: s.status });
      const offset = Number(b.offset);
      if (!Number.isFinite(offset)) return json(res, 400, { error: 'offset 必填' });
      if (offset !== s.received_size) {
        return json(res, 409, { error: '分片偏移不一致（可续传）', expected: s.received_size, received: s.received_size, conflict: true });
      }
      const buf = Buffer.from(String(b.dataBase64 || '').replace(/^data:[^;]+;base64,/, ''), 'base64');
      if (!buf.length) return json(res, 400, { error: 'dataBase64 为空' });
      if (s.received_size + buf.length > s.total_size) return json(res, 400, { error: '分片超出声明大小' });
      try { fs.appendFileSync(s.part_path, buf); } catch (e) { return json(res, 500, { error: '写盘失败：' + e.message }); }
      const received = s.received_size + buf.length;
      db.prepare('UPDATE bid_upload_sessions SET received_size = ?, updated_at = ? WHERE id = ?').run(received, nowIso(), s.id);
      return json(res, 200, { ok: true, uploadId: s.id, received, total: s.total_size });
    }
    if (path === '/documents/upload/complete' && req.method === 'POST') {
      const b = await readBody(req);
      const s = db.prepare('SELECT * FROM bid_upload_sessions WHERE id = ?').get(String(b.uploadId || ''));
      if (!s) return json(res, 404, { error: '上传会话不存在' });
      if (s.status === 'done') {
        const row = s.file_id ? db.prepare('SELECT * FROM bid_doc_uploads WHERE id = ?').get(s.file_id) : null;
        return json(res, 200, { ok: true, id: s.file_id, fileName: s.file_name, size: s.total_size, duplicate: true, parseStatus: row?.parse_status || 'pending' });
      }
      if (s.received_size !== s.total_size) {
        return json(res, 400, { error: `尚未传完：已收 ${s.received_size} / 共 ${s.total_size} 字节，可续传`, received: s.received_size, total: s.total_size, resume: true });
      }
      const fid = 'doc_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
      const baseDir = process.env.HJ_DOC_DIR || (process.env.HJ_DB_FILE ? nodePath.dirname(process.env.HJ_DB_FILE) : '.');
      const finalPath = nodePath.join(baseDir, 'docs', `${fid}__${s.file_name}`);
      try { fs.renameSync(s.part_path, finalPath); } catch (e) { return json(res, 500, { error: '落盘失败：' + e.message }); }
      db.prepare(
        `INSERT INTO bid_doc_uploads (id, project_id, file_name, file_size, mime, stored_path, parse_status, uploaded_at)
         VALUES (?,?,?,?,?,?,?,?)`,
      ).run(fid, s.project_id, s.file_name, s.total_size, s.mime, finalPath, 'pending', nowIso());
      db.prepare('UPDATE bid_parse_results SET status = ?, error = NULL WHERE project_id = ?').run('pending', s.project_id);
      db.prepare("UPDATE bid_upload_sessions SET status = 'done', file_id = ?, updated_at = ? WHERE id = ?").run(fid, nowIso(), s.id);
      audit('bid', 'document', s.project_id, 'upload', null, `${s.file_name}（续传完成）`, b.by || 'current');
      return json(res, 200, { ok: true, id: fid, fileName: s.file_name, size: s.total_size, parseStatus: 'pending' });
    }
    if (path === '/documents/upload/abort' && req.method === 'POST') {
      const b = await readBody(req);
      const s = db.prepare('SELECT * FROM bid_upload_sessions WHERE id = ?').get(String(b.uploadId || ''));
      if (!s) return json(res, 200, { ok: true, removed: false });
      try { if (s.part_path && fs.existsSync(s.part_path)) fs.unlinkSync(s.part_path); } catch {}
      db.prepare('DELETE FROM bid_upload_sessions WHERE id = ?').run(s.id);
      return json(res, 200, { ok: true, removed: true });
    }

    return json(res, 404, { error: 'not_found', path });
  } catch (e) {
    console.error('[hj-api]', e);
    return json(res, 500, { error: 'internal_error', message: String(e.message).slice(0, 200) });
  }
});

server.listen(PORT, BIND, () => {
  console.log(`[hj-api] listening ${BIND}:${PORT}, db=${DB_FILE}`);
});
