// 线索导出的唯一实现（2026-12-10）
//
// 为什么要有这个文件：crawl-daily.mjs 每天采集完要导出 leads-data.json，
// 而对话侧（haijiang-mcp）导入线索后也要导出。两边各写一份"看起来一样"的导出，
// 今天一致、下周统计口径就漂了。
// 上一次就是这么栽的：只写 dist/leads/leads.json，平台内页面读的是 dist/leads-data.json，
// 结果「每天自动采集」在页面上从未生效，靠手动 cp 才看起来一致。
//
// 这个模块的输入**只有 db**：窗口内的行、运行记录、轮次链，全部从表里查出来。
// 不接收调用方的中间状态，所以 crawl 和 mcp 谁先谁后、谁调谁都不会有分歧。
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const WEB_DIR = process.env.HAIJIANG_WEB_DIR || '/opt/sanshi-base-test/web/dist/leads';
// 平台内页面读 dist 根的 leads-data.json（WEB_DIR 的上一级）
export const WEB_ROOT = process.env.HAIJIANG_WEB_ROOT || path.join(WEB_DIR, '..');
const DB_FILE = process.env.HAIJIANG_DB_FILE || '/opt/haijiang/data/leads.db';

/** 打开（并确保建好）线索库。crawl 与 mcp 必须共用这一份 DDL，否则两边建出不同的表。 */
export function openLeadsDb(file = DB_FILE) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS leads (
      id TEXT PRIMARY KEY,
      project_key TEXT NOT NULL,
      round INTEGER DEFAULT 1,
      url TEXT NOT NULL,
      url_norm TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,
      region TEXT DEFAULT '',
      purchaser TEXT DEFAULT '',
      agency TEXT DEFAULT '',
      budget_yuan REAL,
      deadline TEXT,
      publish_date TEXT,
      content_hash TEXT,
      first_seen_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL,
      last_changed_at TEXT,
      change_log TEXT DEFAULT '',
      status TEXT DEFAULT 'new',
      hit_keyword TEXT DEFAULT '',
      needs_qual INTEGER DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_leads_first_seen ON leads(first_seen_at);
    CREATE INDEX IF NOT EXISTS idx_leads_pk ON leads(project_key);
    CREATE TABLE IF NOT EXISTS lead_changes (
      id TEXT PRIMARY KEY,
      lead_id TEXT NOT NULL,
      detail TEXT NOT NULL,
      at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_changes_lead ON lead_changes(lead_id);
    CREATE TABLE IF NOT EXISTS crawl_runs (
      id TEXT PRIMARY KEY,
      started_at TEXT NOT NULL,
      ended_at TEXT,
      fetched INTEGER DEFAULT 0,
      inserted INTEGER DEFAULT 0,
      updated INTEGER DEFAULT 0,
      changed INTEGER DEFAULT 0,
      error TEXT
    );
  `);
  return db;
}

/* ── URL 归一化：采集与导入共用，否则同一条公告会变成两条 ─────────────── */
export function fixHebUrl(u) {
  const s = String(u || '').trim();
  if (!s) return '';
  try {
    const url = new URL(s, 'https://www.hebpr.gov.cn');
    if (!/hebei\.gov\.cn$/i.test(url.hostname)) return url.toString();
    if (url.pathname.startsWith('/hbggfwpt/')) return url.toString();
    if (url.pathname.startsWith('/jydt/')) {
      url.pathname = '/hbggfwpt' + url.pathname;
      return url.toString();
    }
    return url.toString();
  } catch {
    return s;
  }
}

export function normUrl(u) {
  try {
    const x = new URL(u);
    x.hash = '';
    x.search = '';
    let s = x.toString();
    if (s.endsWith('/')) s = s.slice(0, -1);
    return s.replace(/^http:/, 'https:').toLowerCase();
  } catch {
    return String(u || '').toLowerCase();
  }
}

const CN_NUM = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };

/** 「（二次）（第3次）」→ 2 / 3；认不出就是 1 */
export function parseRound(title) {
  const t = String(title || '');
  const m = /[（(【\[]\s*第?\s*([一二三四五六七八九十]|\d{1,2})\s*次\s*[）)】\]]/.exec(t);
  if (m) {
    const v = m[1];
    const n = /^\d+$/.test(v) ? parseInt(v, 10) : CN_NUM[v] || 1;
    if (n >= 1 && n <= 20) return n;
  }
  return 1;
}

/** 去轮次标记 + 去标点空白 + 小写。查重以它为单位，所以轮次不能参与。 */
export function projectKey(title) {
  return String(title || '')
    .replace(/[（(【\[]\s*第?\s*[一二三四五六七八九十\d]{1,2}\s*次\s*[）)】\]]/g, '')
    .replace(/[\s\u3000]+/g, '')
    .replace(/[，。、；：！？,.;:!?"'“”‘’（）()\[\]【】《》<>·\-—_/\\|]/g, '')
    .toLowerCase();
}

function roundKey(byKey, x) {
  if (!byKey.has(x.projectKey)) byKey.set(x.projectKey, []);
  byKey.get(x.projectKey).push(x);
}

/**
 * 读库 → 构造页面 payload → 写两处 JSON。
 * days: 页面显示的窗口天数（与「采集近 N 天」同一个口径，免得两处说法不一致）。
 * 返回 payload，调用方可以拿 stats 做日志。
 */
export function exportLeads({ db, days = 90 }) {
  const rows = db
    .prepare(
      `SELECT * FROM leads WHERE status != 'ignored' ORDER BY
       CASE WHEN deadline IS NULL OR deadline = '' THEN 1 ELSE 0 END, deadline ASC, first_seen_at DESC`,
    )
    .all();
  const runs = db.prepare('SELECT * FROM crawl_runs ORDER BY started_at DESC LIMIT 10').all();
  const chs = db
    .prepare(
      `SELECT c.detail, c.at, l.title, l.url FROM lead_changes c JOIN leads l ON l.id=c.lead_id
       ORDER BY c.at DESC LIMIT 20`,
    )
    .all();

  const nowMs = Date.now();
  const withDays = rows.map((r) => {
    const dl = r.deadline ? new Date(r.deadline.replace(' ', 'T') + ':00') : null;
    const daysLeft = dl && Number.isFinite(dl.getTime()) ? Math.ceil((dl.getTime() - nowMs) / 86400000) : null;
    return {
      id: r.id,
      title: r.title,
      url: r.url,
      region: r.region,
      purchaser: r.purchaser,
      agency: r.agency,
      budgetYuan: r.budget_yuan,
      deadline: r.deadline,
      publishDate: r.publish_date,
      round: r.round,
      projectKey: r.project_key,
      firstSeenAt: r.first_seen_at,
      lastChangedAt: r.last_changed_at,
      changeLog: r.change_log,
      status: r.status,
      hitKeyword: r.hit_keyword,
      needsQual: !!r.needs_qual,
      daysLeft,
      isNew: r.first_seen_at >= new Date(nowMs - 3 * 86400000).toISOString(),
    };
  });

  const lastRun = runs[0] || null;
  const prevRun = runs[1] || null;

  // 「新增」的口径必须诚实：首采时全部都是新入库的，直接拿 first_seen_at 算会得到 157/157，
  // 客户一眼看出是假的。所以以「上一次运行开始时间」为界；没有上一次运行 → 标记为 null（首采）。
  const prevRunAt = prevRun ? prevRun.started_at : null;
  const freshCount = prevRunAt ? withDays.filter((x) => x.firstSeenAt > prevRunAt).length : null;

  // 同一项目的招标轮次链 —— 演示最值钱的部分，只有持续存数据才看得见。
  const byKey = new Map();
  for (const x of withDays) roundKey(byKey, x);

  const projects = [...byKey.entries()]
    .map(([key, arr]) => {
      const sorted = arr
        .slice()
        .sort((a, b) => (a.publishDate || '').localeCompare(b.publishDate || '') || a.round - b.round);
      // 按轮次去重：同一轮可能有多个标段的公告（「1标段（二次）、3标段（二次）」），
      // 不去重的话链条上会出现两个「第2次」，看着像 bug。
      const byRound = new Map();
      for (const x of sorted) {
        if (!byRound.has(x.round)) {
          byRound.set(x.round, {
            round: x.round,
            title: x.title,
            url: x.url,
            publishDate: x.publishDate,
            budgetYuan: x.budgetYuan,
            deadline: x.deadline,
            daysLeft: x.daysLeft,
            notices: 1,
          });
        } else {
          const p = byRound.get(x.round);
          p.notices++;
          // 同一轮里取最晚的那条公告作代表（信息通常最全）
          p.title = x.title;
          p.url = x.url;
          p.publishDate = x.publishDate;
          p.budgetYuan = p.budgetYuan ?? x.budgetYuan;
          p.deadline = p.deadline ?? x.deadline;
        }
      }
      const rounds = [...byRound.values()].sort((a, b) => a.round - b.round);
      const maxRound = Math.max(...arr.map((x) => x.round));
      const minRound = Math.min(...arr.map((x) => x.round));
      return {
        projectKey: key,
        maxRound,
        minRound,
        count: arr.length,
        rounds,
        title: rounds[rounds.length - 1].title,
        truncated: minRound > 1, // 前几轮在窗口外时链不完整，页面要说明
      };
    })
    .filter((p) => p.rounds.length >= 2 || p.maxRound >= 2)
    .sort((a, b) => b.rounds.length - a.rounds.length || b.maxRound - a.maxRound);

  const payload = {
    generatedAt: new Date().toISOString(),
    windowDays: days,
    coverage: '河北公共资源交易平台（仅此一源，不含全国）',
    stats: {
      total: withDays.length,
      open: withDays.filter((x) => !(x.daysLeft != null && x.daysLeft < 0)).length,
      fresh: freshCount,
      reTender: withDays.filter((x) => x.round >= 2).length,
      nearDeadline: withDays.filter((x) => x.daysLeft !== null && x.daysLeft >= 0 && x.daysLeft <= 7).length,
      needsQual: withDays.filter((x) => x.needsQual).length,
      totalBudget: withDays.reduce((s, x) => s + (x.budgetYuan || 0), 0),
      runCount: runs.length,
      lastRunAt: lastRun ? lastRun.started_at : null,
      lastRunError: lastRun ? lastRun.error : null,
      lastRunInserted: lastRun ? lastRun.inserted : 0,
    },
    leads: withDays,
    projects,
    changes: chs,
    runs: runs.map((r) => ({
      at: r.started_at,
      fetched: r.fetched,
      inserted: r.inserted,
      updated: r.updated,
      changed: r.changed,
      error: r.error,
    })),
  };

  const body = JSON.stringify(payload, null, 2);
  const leadFile = path.join(WEB_DIR, 'leads.json');
  const rootFile = path.join(WEB_ROOT, 'leads-data.json');
  let rootError = null;

  fs.mkdirSync(WEB_DIR, { recursive: true });
  fs.writeFileSync(leadFile, body, 'utf8');

  // 平台内页面（React 版 LeadsPage，路由 /base-test/leads）读的是 dist/leads-data.json，
  // 不是 dist/leads/leads.json。只写前者会导致「采集了但页面不变」。
  try {
    fs.writeFileSync(rootFile, body, 'utf8');
  } catch (e) {
    rootError = e && e.message;
  }

  return { payload, leadFile, rootFile, rootError };
}
