/**
 * 海江标书线索台账 · 每日采集（演示版）
 *
 * 定位：给客户演示，一次跑完就有可看的东西，不依赖"跑两周积累"。
 *
 * 用法：
 *   node crawl-daily.mjs               # 30 天窗口，落库 + 导出 json
 *   node crawl-daily.mjs --days=7      # 只采最近 7 天发布的
 *   node crawl-daily.mjs --dry         # 只抓不落库
 *
 * 落库：{DATA_DIR}/leads.db
 * 导出：{WEB_DIR}/leads.json  ← 静态页面直接读，不需要后端
 *
 * 零依赖，只用 Node 内置。node >= 22（node:sqlite）
 */
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import { fixHebUrl, normUrl, parseRound, projectKey, openLeadsDb, exportLeads } from './leads-export.mjs';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { DatabaseSync } = require('node:sqlite');

// ===== 配置 =====
const DATA_DIR = process.env.HAIJIANG_DATA_DIR || '/opt/haijiang/data';
const WEB_DIR = process.env.HAIJIANG_WEB_DIR || '/opt/sanshi-base-test/web/dist/leads';
// 平台内页面读 dist 根的 leads-data.json（WEB_DIR 的上一级）
const WEB_ROOT = process.env.HAIJIANG_WEB_ROOT || path.join(WEB_DIR, '..');
const DB_FILE = path.join(DATA_DIR, 'leads.db');
const ARGS = process.argv.slice(2);
// 默认 90 天：能覆盖"同一项目三次招标"的完整链条（雄安标段一 09-23 首招 → 10-29 二次 → 11-30 三次），
// 这是演示里最有说服力的素材，30 天会把前两轮切掉。
const DAYS = Number((ARGS.find((a) => a.startsWith('--days=')) || '--days=90').split('=')[1]) || 90;
const DRY = ARGS.includes('--dry');
const DATE_FROM = new Date(Date.now() - DAYS * 86400000).toISOString().slice(0, 10);
const DATE_TO = new Date().toISOString().slice(0, 10);

const log = (...a) => console.log('[leads]', ...a);
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

const HEB = {
  origin: 'http://szj.hebei.gov.cn',
  searchPath: '/inteligentsearchnew/rest/esinteligentsearch/getFullTextDataNew',
  referer: 'http://szj.hebei.gov.cn/fullsearch.html',
};

// 只要"能投"的公告：排掉中标结果、候选人、更正、终止这类已结束/非招标
const NON_TENDER = /中标|结果|成交|候选人|更正|澄清|终止|废标|流标|合同|验收|出租|拍卖/;

// 关键词三层
const L1 = ['配电箱', '配电柜', '低压成套', '开关柜', 'GGD', '箱式变电站', '箱变'];
const L2 = ['环网柜', '电缆分支箱', '电表箱', '双电源', '母线槽', '动力柜', '控制柜'];
const L3_SIGNAL = /施工总承包|监理|设计|土建|市政公用工程/;

// ===== HTTP =====
function httpPostJson(url, body, { timeout = 25000 } = {}) {
  return new Promise((resolve) => {
    let p;
    try { p = new URL(url); } catch (e) { return resolve({ ok: false, message: String(e.message) }); }
    const lib = p.protocol === 'https:' ? https : http;
    const payload = JSON.stringify(body);
    const req = lib.request({
      hostname: p.hostname,
      port: p.port || 80,
      path: p.pathname + p.search,
      method: 'POST',
      timeout,
      headers: {
        'User-Agent': UA,
        'Content-Type': 'application/json;charset=UTF-8',
        'Accept': 'application/json, text/plain, */*',
        'Accept-Language': 'zh-CN,zh;q=0.9',
        'Content-Length': Buffer.byteLength(payload),
        'Referer': HEB.referer,
        'Origin': HEB.origin,
        'Connection': 'close',
      },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        if (res.statusCode !== 200) return resolve({ ok: false, message: `HTTP ${res.statusCode}` });
        resolve({ ok: true, text });
      });
    });
    req.on('timeout', () => { req.destroy(); resolve({ ok: false, message: 'TIMEOUT' }); });
    req.on('error', (e) => resolve({ ok: false, message: e.message }));
    req.write(payload);
    req.end();
  });
}

// ===== URL 修正 & 归一化 =====
// 踩过的坑：ES 给的 /jydt/... 404，加 /hbggfwpt 前缀才 200
// ===== 轮次解析（演示卖点：招到第三次说明前两次流标）=====
const CN_NUM = { '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9, '十': 10 };
// ===== 字段解析 =====
function parseFields(text) {
  const t = String(text || '').replace(/\s+/g, ' ');
  const ORG_SUFFIX = '(?:公司|集团|医院|中心|学院|大学|学校|政府|管理局|管理处|委员会|研究院|研究所|设计院|供电所|厂|局|站|所|厅|部|委)';
  const grabOrg = (keys, maxLen = 30) => {
    for (const k of keys) {
      const re = new RegExp(`${k}(?:名称)?\\s*(?:为|是|[：:])\\s*([^\\s，。；、：:（）()]{2,${maxLen}}${ORG_SUFFIX})`);
      const m = re.exec(t);
      if (m) return m[1].trim();
    }
    return null;
  };

  let budgetYuan = null;
  const bm = /(?:预算金额|采购预算|项目预算|最高限价|招标控制价|最高投标限价)[^\d]{0,12}[￥¥]?\s*([\d,.]+)\s*(万元|元)/.exec(t);
  if (bm) budgetYuan = Math.round(parseFloat(bm[1].replace(/,/g, '')) * (bm[2] === '万元' ? 10000 : 1));

  let deadline = null;
  const dlRes = [
    /(?:提交投标文件截止时间|投标截止时间|响应文件提交截止时间|提交响应文件截止时间|递交投标文件截止时间|投标文件递交截止时间)[^0-9]{0,40}(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日\s*(\d{1,2})\s*[:：时点]\s*(\d{1,2})/,
    /(?:提交投标文件截止时间|投标截止时间|递交投标文件截止时间)[^0-9]{0,50}(\d{4})\s*[年\-\/.]\s*(\d{1,2})\s*[月\-\/.]\s*(\d{1,2})\s*日?\s*(\d{1,2})\s*[:：时点]\s*(\d{1,2})/,
    /(?:开标时间|开启时间)[^0-9]{0,40}(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日\s*(\d{1,2})\s*[:：时点]\s*(\d{1,2})/,
    /(?:截止时间|递交截止)[^0-9]{0,40}(\d{4})\s*[年\-/]\s*(\d{1,2})\s*[月\-/]\s*(\d{1,2})\s*日?\s*(\d{1,2})\s*[:：时点]\s*(\d{1,2})/,
  ];
  for (const re of dlRes) {
    const m = re.exec(t);
    if (m) {
      deadline = `${m[1]}-${String(m[2]).padStart(2, '0')}-${String(m[3]).padStart(2, '0')} ${String(m[4]).padStart(2, '0')}:${String(m[5]).padStart(2, '0')}`;
      break;
    }
  }

  return {
    budgetYuan,
    deadline,
    purchaser: grabOrg(['招标人', '采购人', '项目单位', '采购单位', '建设单位'], 30) || '',
    agency: grabOrg(['招标代理机构', '代理机构', '采购代理机构', '招标代理'], 30) || '',
  };
}

// ===== 详情页抓取（补截止时间/预算/代理机构）=====
// 为什么必须抓：ES 列表页的 content 只是摘要（前几百字），
// 「投标截止时间」在正文后半段。实测 157 条里只从摘要拿到 1 条截止时间，
// 而"还剩几天"是演示最核心的列 —— 不抓详情页，这一列全是空的。
function httpGet(url, { timeout = 12000 } = {}) {
  return new Promise((resolve) => {
    let p;
    try { p = new URL(url); } catch (e) { return resolve({ ok: false, message: String(e.message) }); }
    const lib = p.protocol === 'https:' ? https : http;
    const req = lib.request({
      hostname: p.hostname,
      port: p.port || (p.protocol === 'https:' ? 443 : 80),
      path: p.pathname + p.search,
      method: 'GET',
      timeout,
      headers: {
        'User-Agent': UA,
        'Accept': 'text/html,application/xhtml+xml',
        'Accept-Language': 'zh-CN,zh;q=0.9',
        'Accept-Encoding': 'identity',
        'Referer': HEB.referer,
        'Connection': 'close',
      },
    }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        return resolve(httpGet(new URL(res.headers.location, url).toString(), { timeout }));
      }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        if (res.statusCode !== 200) return resolve({ ok: false, message: `HTTP ${res.statusCode}` });
        resolve({ ok: true, html: Buffer.concat(chunks).toString('utf8') });
      });
    });
    req.on('timeout', () => { req.destroy(); resolve({ ok: false, message: 'TIMEOUT' }); });
    req.on('error', (e) => resolve({ ok: false, message: e.message }));
    req.end();
  });
}

// 河北详情页的正文是**逐字包一层 <span>**（`<span>2</span><span>0</span><span>2</span>…`），
// 把所有标签统一换成 \n 会把 "2026-10-22 09:00" 撕成 8 行，正则全废。
// 正解：块级标签才换行，行内标签直接删除（相邻文字自然拼回去）。
function htmlToLines(html) {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<\/?(?:p|div|tr|li|h[1-6]|table|tbody|thead|ul|ol|section|article|header|footer)\b[^>]*>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/t[dh]>/gi, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;|&emsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/[ \t\u3000]+/g, ' ')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

// 并发池：限 4，避免打爆对方站点
async function mapPool(items, limit, fn) {
  const ret = new Array(items.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const idx = i++;
      if (idx >= items.length) return;
      ret[idx] = await fn(items[idx], idx);
    }
  });
  await Promise.all(workers);
  return ret;
}

// 哪些需要抓详情：没截止时间的优先（演示核心列），有截止的跳过
async function enrichDetails(records) {
  const need = records.filter((x) => !x.deadline);
  if (!need.length) return { fetched: 0, filled: 0 };
  log(`补详情页：${need.length} 条缺截止时间，并发 4 抓取…`);
  let filled = 0;
  await mapPool(need, 4, async (x) => {
    const r = await httpGet(x.url);
    if (!r.ok) return;
    const text = htmlToLines(r.html);
    const f = parseFields(text);
    if (f.deadline) { x.deadline = f.deadline; filled++; }
    if (f.budgetYuan && !x.budgetYuan) x.budgetYuan = f.budgetYuan;
    if (f.agency && !x.agency) x.agency = f.agency;
    if (f.purchaser && !x.purchaser) x.purchaser = f.purchaser;
  });
  log(`补详情页完成：${filled}/${need.length} 条拿到截止时间`);
  return { fetched: need.length, filled };
}

// ===== 检索一个关键词 =====
async function searchKeyword(kw) {
  const payload = {
    token: '',
    pn: 0,
    rn: 50,
    // sdt/edt 是服务端时间过滤，实测有效：不传时返回 06-11~12-03 的混合结果，
    // 传了就只回窗口内的，省掉本地截断（本地截断会误杀"窗口外但仍在有效期"的）
    sdt: DATE_FROM,
    edt: DATE_TO,
    wd: kw,
    inc_wd: '', exc_wd: '',
    // 坑：fields 必须传，不传返回空；只传 title 只匹配标题（"配电柜"全省才 3 条）
    // 坑：sort/ssort 传 'date' 会 500 Internal Server Error，只能用默认相关度排序
    fields: 'title;content', cnum: '', sort: '', ssort: 'title', cl: 500, terminal: '', condition: null,
  };
  const r = await httpPostJson(HEB.origin + HEB.searchPath, payload);
  if (!r.ok) return { ok: false, kw, message: r.message || `HTTP/空响应`, records: [] };
  let recs = [];
  try {
    const j = JSON.parse(r.text);
    recs = j?.result?.records || j?.records || [];
  } catch { return { ok: false, kw, message: 'BAD_JSON（可能被限流）', records: [] }; }

  const out = [];
  for (const x of recs) {
    const cat = String(x.categoryname || '').trim();
    if (NON_TENDER.test(cat)) continue;
    const link = String(x.linkurl || '').trim();
    if (!link) continue;
    const title = String(x.title || x.titlenew || '').trim();
    if (!title) continue;
    const body = String(x.content || '').replace(/<[^>]+>/g, '').replace(/&emsp;|&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
    const f = parseFields(body);
    const pubRaw = String(x.webdate || x.infodate || '').trim();
    const publishDate = pubRaw ? pubRaw.slice(0, 10) : '';
    out.push({
      url: fixHebUrl(new URL(link, HEB.origin).toString()),
      title,
      region: String(x.infod || x.zhuanzai || '河北').trim(),
      purchaser: f.purchaser,
      agency: f.agency,
      budgetYuan: f.budgetYuan,
      deadline: f.deadline,
      publishDate,
      category: cat,
      keyword: kw,
      round: parseRound(title),
      projectKey: projectKey(title),
      // 正文里出现施工/监理等词 → 提醒可能需资质，避免按纯设备采购误导
      needsQualification: L3_SIGNAL.test(body.slice(0, 3000)),
      titleHit: title.includes(kw),
    });
  }
  return { ok: true, kw, records: out };
}

// ===== 建库 =====
const sha1 = (s) => crypto.createHash('sha1').update(String(s)).digest('hex');

function contentHash(o) {
  return sha1([o.title, o.budgetYuan ?? '', o.deadline ?? '', o.purchaser ?? ''].join('|'));
}

// 变更说明必须是能读的句子，不是"内容变了"
function diffText(old, now) {
  const diffs = [];
  const money = (v) => (v == null ? '未公开' : `${(v / 10000).toFixed(2)} 万`);
  if (String(old.budget_yuan ?? '') !== String(now.budgetYuan ?? '') && (old.budget_yuan != null || now.budgetYuan != null)) {
    diffs.push(`最高限价 ${money(old.budget_yuan)} → ${money(now.budgetYuan)}`);
  }
  if (String(old.deadline ?? '') !== String(now.deadline ?? '') && (old.deadline || now.deadline)) {
    diffs.push(`截止 ${old.deadline || '未公开'} → ${now.deadline || '未公开'}`);
  }
  if (String(old.purchaser ?? '') !== String(now.purchaser ?? '') && now.purchaser) {
    diffs.push(`招标人 ${old.purchaser || '未公开'} → ${now.purchaser}`);
  }
  if (String(old.title ?? '') !== String(now.title ?? '')) {
    diffs.push(`标题调整`);
  }
  return diffs.join('；');
}

// ===== 主流程 =====
// ★ 2026-12-14：整段包 try/finally。此前只在"落库失败 catch"和"全部成功末尾"写 ended_at，
//   中间任何一步抛错（抓详情页超时、导出失败、未捕获异常）都会让这行记录永远 ended_at=null，
//   下一次运行就被上一次的崩溃挡住 —— 锁会自我复制。finally 兜底杜绝这一整类问题。
let CURRENT_RUN = null; // { db, runId }，供 finally 使用
async function main() {
  const t0 = Date.now();
  const db = DRY ? null : openLeadsDb(DB_FILE);
  const runId = sha1(new Date().toISOString()).slice(0, 16);
  const nowIso = new Date().toISOString();

  if (db) {
    db.prepare('INSERT INTO crawl_runs (id, started_at) VALUES (?, ?)').run(runId, nowIso);
  }

  // ── 重入保护（2026-12-14 修）：只认"活着"的运行 ─────────────────────
  // 旧写法只看 ended_at IS NULL，一旦有僵尸行（异常退出没写 ended_at）
  // 就永久卡死：每次采集都被挡回，定时任务也白跑。12-10 那 8 条就是这么来的。
  // 现在加陈旧判定：超过 STALE_MIN 分钟仍没结束的，视为僵尸 ——
  // 补 ended_at 并记 error，然后放行（自愈，不需要人工清库）。
  const STALE_MIN = Number(process.env.CRAWL_STALE_MIN || 30);
  if (db) {
    const staleBefore = new Date(Date.now() - STALE_MIN * 60000).toISOString();
    const stale = db
      .prepare('SELECT id, started_at FROM crawl_runs WHERE ended_at IS NULL AND id != ? AND started_at < ?')
      .all(runId, staleBefore);
    for (const r of stale) {
      db.prepare('UPDATE crawl_runs SET ended_at=?, error=? WHERE id=?').run(
        r.started_at,
        'stale lock, auto-recovered',
        r.id,
      );
    }
    if (stale.length) log(`已回收 ${stale.length} 条僵尸锁（超过 ${STALE_MIN} 分钟未结束）`);

    const running = db
      .prepare('SELECT COUNT(*) c FROM crawl_runs WHERE ended_at IS NULL AND id != ?')
      .get(runId);
    if (running && running.c > 0) {
      log('已有未结束的运行，退出');
      db.prepare('DELETE FROM crawl_runs WHERE id = ?').run(runId);
      // ★ 退出码改 2（非 0）：此前 exit(0) 让 bid-api 判成"成功"，
      //   前端就报"采集完成"——用户完全看不出根本没采。2 = 重入跳过，不是成功。
      process.exit(2);
    }
  }

  if (db) CURRENT_RUN = { db, runId, closed: false };

  const allKw = [...L1, ...L2];
  const collected = new Map(); // url_norm -> record
  const errors = [];

  for (const kw of allKw) {
    // 重试 3 次：实测连续 14 个词时会偶发空响应（对方限流），不重试就会缺词，
    // 缺词会让演示时"搜某个品类搜不到"——这比慢几秒严重得多。
    let r = null;
    for (let attempt = 1; attempt <= 3; attempt++) {
      r = await searchKeyword(kw);
      if (r.ok) break;
      if (attempt < 3) {
        log(`  ${kw} 第 ${attempt} 次失败（${r.message}），1.5s 后重试`);
        await new Promise((s) => setTimeout(s, 1500 * attempt));
      }
    }
    if (!r.ok) {
      errors.push(`${kw}: ${r.message}`);
      log(`  ${kw} 三次均失败: ${r.message}`);
      continue;
    }
    let added = 0;
    for (const rec of r.records) {
      const k = normUrl(rec.url);
      if (!collected.has(k)) {
        collected.set(k, rec);
        added++;
      } else {
        // 同一 URL 被多词命中，补一下关键词记录
        const prev = collected.get(k);
        if (!prev.keyword.includes(kw)) prev.keyword += ',' + kw;
        prev.titleHit = prev.titleHit || rec.titleHit;
      }
    }
    log(`  ${kw}: ${r.records.length} 条，新增入库候选 ${added}`);
    await new Promise((s) => setTimeout(s, 400));
  }

  // 时间窗口过滤：ES 已在服务端按 sdt/edt 过滤，这里只保留一道保险
  // （个别公告 webdate 为空，说明是新发布的，保留）
  const inWindow = [...collected.values()].filter((x) => !x.publishDate || x.publishDate >= DATE_FROM);
  log(`合计命中 ${collected.size} 条，${DAYS} 天窗口内 ${inWindow.length} 条`);

  // 补详情页（拿截止时间）—— 这是"还剩几天"列的数据来源
  await enrichDetails(inWindow);

  let inserted = 0, updated = 0, changed = 0;
  const changes = [];

  if (db) {
    const selByUrl = db.prepare('SELECT * FROM leads WHERE url_norm = ?');
    const ins = db.prepare(`INSERT INTO leads
      (id, project_key, round, url, url_norm, title, region, purchaser, agency, budget_yuan, deadline,
       publish_date, content_hash, first_seen_at, last_seen_at, change_log, status, hit_keyword, needs_qual)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    const upd = db.prepare(`UPDATE leads SET last_seen_at=?, title=?, purchaser=?, agency=?, budget_yuan=?,
      deadline=?, publish_date=?, content_hash=?, last_changed_at=?, change_log=?, needs_qual=?, round=? WHERE id=?`);
    const insCh = db.prepare('INSERT INTO lead_changes (id, lead_id, detail, at) VALUES (?,?,?,?)');

    db.exec('BEGIN');
    try {
      for (const x of inWindow) {
        const k = normUrl(x.url);
        const old = selByUrl.get(k);
        const h = contentHash(x);
        if (!old) {
          const id = sha1(k).slice(0, 16);
          ins.run(
            id, x.projectKey, x.round, x.url, k, x.title, x.region, x.purchaser, x.agency,
            x.budgetYuan, x.deadline, x.publishDate, h, nowIso, nowIso, '',
            'new', x.keyword, x.needsQualification ? 1 : 0,
          );
          inserted++;
        } else {
          updated++;
          // 先合并出「有效值」再比指纹。
          // 踩过的坑：详情页这次没抓到截止时间时 x.deadline 是 null，
          // 直接拿它和旧值比会生成「截止 2026-10-29 → 未公开」这种假变更。
          // 正确做法：新值为空就沿用旧值，只有「拿到不同的新值」才算变了。
          const merged = {
            title: x.title || old.title,
            budgetYuan: x.budgetYuan ?? old.budget_yuan,
            deadline: x.deadline || old.deadline,
            purchaser: x.purchaser || old.purchaser,
            agency: x.agency || old.agency,
            publishDate: x.publishDate || old.publish_date,
          };
          const h = contentHash(merged);
          if (old.content_hash !== h) {
            const d = diffText(old, merged);
            if (d) {
              changed++;
              changes.push({ title: merged.title, detail: d, at: nowIso });
              insCh.run(sha1(nowIso + old.id).slice(0, 16), old.id, d, nowIso);
              upd.run(nowIso, merged.title, merged.purchaser, merged.agency,
                merged.budgetYuan, merged.deadline, merged.publishDate,
                h, nowIso, d, x.needsQualification ? 1 : 0, x.round, old.id);
            } else {
              upd.run(nowIso, merged.title, merged.purchaser, merged.agency,
                merged.budgetYuan, merged.deadline, merged.publishDate,
                h, old.last_changed_at, old.change_log, x.needsQualification ? 1 : 0, x.round, old.id);
            }
          } else {
            upd.run(nowIso, merged.title, merged.purchaser, merged.agency,
              merged.budgetYuan, merged.deadline, merged.publishDate,
              h, old.last_changed_at, old.change_log, x.needsQualification ? 1 : 0, x.round, old.id);
          }
        }
      }
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      log('落库失败，已回滚:', e.message);
      db.prepare('UPDATE crawl_runs SET ended_at=?, error=? WHERE id=?').run(new Date().toISOString(), String(e.message), runId);
      process.exit(1);
    }

    db.prepare('UPDATE crawl_runs SET ended_at=?, fetched=?, inserted=?, updated=?, changed=?, error=? WHERE id=?')
      .run(new Date().toISOString(), collected.size, inserted, updated, changed, errors.join('; ') || null, runId);
  }

  log(`落库完成：新增 ${inserted}，命中存量 ${updated}，有变更 ${changed}，耗时 ${Date.now() - t0}ms`);

  // ===== 导出 JSON（唯一实现在 leads-export.mjs，对话侧导入线索也调它）=====
  if (db) {
    const { payload, leadFile, rootFile, rootError } = exportLeads({ db, days: DAYS });
    log(`已导出 ${leadFile}（${payload.stats.total} 条）`);
    if (rootError) log('同步 leads-data.json 失败:', rootError);
    else log(`已同步 ${rootFile}`);
    db.close();
    // 标记已关：finally 里不再重复操作（此前会报 database is not open）
    if (CURRENT_RUN) CURRENT_RUN.closed = true;
  }
}

/* finally 兜底：正常结束时 ended_at 已写过（EXISTS 检查放手），
   异常结束时这里补写 —— 保证"跑过就一定留结束时间"，锁不会再复制。 */
const finishRun = (err) => {
  if (!CURRENT_RUN) return;
  const { db, runId, closed } = CURRENT_RUN;
  if (closed && !err) {
    CURRENT_RUN = null;
    return;
  }
  try {
    const row = db.prepare('SELECT ended_at FROM crawl_runs WHERE id = ?').get(runId);
    if (row && row.ended_at == null) {
      db.prepare('UPDATE crawl_runs SET ended_at=?, error=COALESCE(error, ?) WHERE id=?').run(
        new Date().toISOString(),
        err ? `crashed: ${String(err).slice(0, 180)}` : null,
        runId,
      );
      log('已补写结束时间（异常退出兜底）');
    }
    db.close();
  } catch (e) {
    log('补写 ended_at 失败:', e && e.message);
  }
  CURRENT_RUN = null;
};

main()
  .then(() => {
    finishRun(null);
  })
  .catch((e) => {
    log('未捕获异常:', (e && e.stack) || e);
    finishRun(e);
    process.exit(1);
  });
