/**
 * 海江项目 · 两个 MCP server（标书 / 核算）· v2
 *
 * 零依赖：只用 Node 内置 http / https / fs。
 * 端口：8905 = haijiang_bid，8906 = haijiang_material。
 *
 * v2 变更（2026-12-09，老牛拍板"做真实抓取 + 做成本工具"）：
 *  - bid.search_notices：改为**真实抓取**中国政府采购网「公开招标公告」栏目列表
 *    （地方 + 中央，支持翻页、关键词本地过滤）。不再返回硬编码假数据。
 *  - bid.extract_fields / bid.build_response：支持传 detailUrl **实抓详情页**。
 *  - material.cost_estimate：新增，重量 → **分项成本（元）**，内置演示参考价表。
 *  - material.price_table：新增，公开单价表便于追溯。
 *  - 所有抓取失败都**如实报错**，绝不偷偷回退成假样本。
 *
 * 边界（写死，不许越过）：
 *  - 只覆盖 ccgp 两个栏目，不承诺"全网"。
 *  - 材料成本为演示参考价，非正式报价。
 *  - 照片只给类型/数量，不推重量。
 */
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
// 导出口径唯一实现：采集脚本与线索导入共用同一份 leads-export.mjs
import { normUrl, parseRound, projectKey, openLeadsDb, exportLeads } from './leads-export.mjs';

/* ── 查重改真库（v2.3，2026-12-10）────────────────────────────────────
   之前 bid.check_project_unique 查的是 16 条虚构 SAMPLE_STORE，与平台侧
   /base-test/leads 页的查重（bid-api，读 leads.db 的 bid_documents 表）
   答案不一致 —— 平台说"冲突"、对话说"清晰"，现场讲完平台再讲对话就崩。
   现在两边读同一张表，对齐同一套 projectKey 口径。

   对齐细节：
   · projectKey() 用 leads-export.mjs 同一份（去轮次标记 + 去标点 + 小写）
   · 排除 abandoned（平台侧同口径）
   · 只看"别人"：自己的记录不算冲突，单独报 mine；条例三十四条的粒度
   · 告警不拦截：conflict=true 只是建议，最终由人裁决
   ───────────────────────────────────────────────────────────────────── */
const ORG_LABEL = (code) => {
  if (!code) return '未登记';
  const m = /^HJ-([A-Z])$/i.exec(String(code));
  return m ? `海江-${m[1].toUpperCase()} 公司` : String(code);
};
import { createRequire } from 'node:module';

// ESM 里没有 require，用 createRequire 拿到内置模块加载能力（node:sqlite 等）
const require = createRequire(import.meta.url);

const DATA_DIR = process.env.HAIJIANG_DATA_DIR || '/app/data/haijiang';
const log = (...a) => console.log('[haijiang-mcp]', ...a);
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

// ============================================================
// 一、HTTP 抓取（跟跳转 + 超时 + 明确错误）
// ============================================================
function httpGet(url, { referer = '', timeout = 20000, maxRedirects = 5 } = {}) {
  return new Promise((resolve) => {
    let hops = 0;
    const go = (u, ref) => {
      let p;
      try { p = new URL(u); } catch (e) { return resolve({ ok: false, code: 'BAD_URL', message: String(e.message) }); }
      const lib = p.protocol === 'https:' ? https : http;
      const req = lib.request({
        hostname: p.hostname,
        port: p.port || (p.protocol === 'https:' ? 443 : 80),
        path: p.pathname + p.search,
        method: 'GET',
        timeout,
        headers: {
          'User-Agent': UA,
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'zh-CN,zh;q=0.9',
          'Accept-Encoding': 'identity',
          'Connection': 'close',
          ...(ref ? { Referer: ref } : {}),
        },
      }, (res) => {
        if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && hops < maxRedirects) {
          hops++;
          const next = new URL(res.headers.location, u).toString();
          res.resume();
          return go(next, u);
        }
        const chunks = [];
        res.on('data', (c) => { if (chunks.length < 600) chunks.push(c); });
        res.on('end', () => {
          const buf = Buffer.concat(chunks);
          const text = buf.toString('utf8');
          if (/访问过于频繁|频繁访问|验证码|安全验证/.test(text)) {
            return resolve({ ok: false, code: 'UPSTREAM_RATE_LIMITED', message: '源站限流或拒绝访问', status: res.statusCode });
          }
          if (res.statusCode !== 200) {
            return resolve({ ok: false, code: 'UPSTREAM_ERROR', message: `HTTP ${res.statusCode}`, status: res.statusCode });
          }
          resolve({ ok: true, text, url: u });
        });
      });
      req.on('error', (e) => resolve({ ok: false, code: 'UPSTREAM_TIMEOUT', message: e.code || e.message }));
      req.on('timeout', () => { req.destroy(); resolve({ ok: false, code: 'UPSTREAM_TIMEOUT', message: '请求超时' }); });
      req.end();
    };
    go(url, referer);
  });
}

// ============================================================
// 一·补、HTTP POST JSON（河北平台 ES 检索用）
// ============================================================
function httpPostJson(url, bodyObj, { referer = '', timeout = 20000 } = {}) {
  return new Promise((resolve) => {
    let p;
    try { p = new URL(url); } catch (e) { return resolve({ ok: false, code: 'BAD_URL', message: String(e.message) }); }
    const body = JSON.stringify(bodyObj);
    const lib = p.protocol === 'https:' ? https : http;
    const req = lib.request({
      hostname: p.hostname,
      port: p.port || (p.protocol === 'https:' ? 443 : 80),
      path: p.pathname + p.search,
      method: 'POST',
      timeout,
      headers: {
        'User-Agent': UA,
        'Content-Type': 'application/json;charset=UTF-8',
        'Accept': 'application/json, text/javascript, */*; q=0.01',
        'Accept-Language': 'zh-CN,zh;q=0.9',
        'Content-Length': Buffer.byteLength(body),
        'Connection': 'close',
        ...(referer ? { Referer: referer, Origin: new URL(referer).origin } : {}),
      },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        if (res.statusCode !== 200) {
          return resolve({ ok: false, code: 'UPSTREAM_ERROR', message: `HTTP ${res.statusCode}`, status: res.statusCode, text: text.slice(0, 200) });
        }
        resolve({ ok: true, text });
      });
    });
    req.on('error', (e) => resolve({ ok: false, code: 'UPSTREAM_TIMEOUT', message: e.code || e.message }));
    req.on('timeout', () => { req.destroy(); resolve({ ok: false, code: 'UPSTREAM_TIMEOUT', message: '请求超时' }); });
    req.write(body);
    req.end();
  });
}

// 按目标 URL 的 origin 猜一个合理的 Referer：河北平台/ccgp 都校验 Referer，抓错就 403
function refererFor(url) {
  try {
    const u = new URL(url);
    if (/hebei\.gov\.cn$/i.test(u.hostname)) return `${u.origin}/fullsearch.html`;
    if (/ccgp\.gov\.cn$/i.test(u.hostname)) return `${u.origin}/`;
    return `${u.origin}/`;
  } catch {
    return '';
  }
}

// ============================================================
// 二、ccgp 中国政府采购网 · 栏目列表抓取（真实）
// ============================================================
const CCGP = {
  origin: 'http://www.ccgp.gov.cn',
  channels: {
    local: { path: '/cggg/dfgg/gkzb/', name: '中国政府采购网·地方·公开招标' },
    central: { path: '/cggg/zygg/gkzb/', name: '中国政府采购网·中央·公开招标' },
  },
};

function decodeEnt(s) {
  return String(s || '')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&ldquo;/g, '“').replace(/&rdquo;/g, '”');
}

function parseCcgpList(html, pageUrlStr) {
  const items = [];
  const re = /<li>\s*<a\s+href="([^"]+\.htm)"[^>]*title="([^"]*)"[^>]*>[\s\S]*?发布时间[：:]\s*<em>([^<]*)<\/em>[\s\S]*?地域[：:]\s*<em>([^<]*)<\/em>[\s\S]*?采购人[：:]\s*<em>([^<]*)<\/em>/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    items.push({
      title: decodeEnt(m[2]).trim(),
      detailUrl: new URL(m[1], pageUrlStr).toString(),
      publishDate: m[3].trim(),
      region: m[4].trim(),
      purchaser: decodeEnt(m[5]).trim(),
    });
  }
  return items;
}

// 翻页：index_1.htm = 第2页，index_2.htm = 第3页
function pageUrl(channelPath, pageIdx) {
  if (pageIdx === 0) return CCGP.origin + channelPath;
  return CCGP.origin + channelPath + `index_${pageIdx}.htm`;
}

async function crawlCcgpNotices({ keyword = '', limit = 10, channels = ['local', 'central'], maxPages = 2 } = {}) {
  const collected = [];
  const usedSources = [];
  const errors = [];
  for (const ch of channels) {
    const conf = CCGP.channels[ch];
    if (!conf) continue;
    for (let pg = 0; pg < maxPages; pg++) {
      const url = pageUrl(conf.path, pg);
      const r = await httpGet(url, { referer: CCGP.origin + '/' });
      if (!r.ok) {
        errors.push({ channel: conf.name, page: pg + 1, code: r.code, message: r.message });
        break;
      }
      if (!usedSources.includes(conf.name)) usedSources.push(conf.name);
      const items = parseCcgpList(r.text, url).map((x) => ({ ...x, source: conf.name }));
      collected.push(...items);
      if (items.length === 0) break;
      await new Promise((s) => setTimeout(s, 800));
    }
  }
  const kw = String(keyword || '').trim();
  let matched = collected;
  if (kw) matched = collected.filter((x) => (x.title + x.purchaser + x.region).includes(kw));
  const seen = new Set();
  const uniq = [];
  for (const x of matched) {
    if (seen.has(x.detailUrl)) continue;
    seen.add(x.detailUrl);
    uniq.push(x);
  }
  return {
    keyword: kw || '(全部)',
    sources: usedSources,
    live: true,
    fetchedAt: new Date().toISOString(),
    scanned: collected.length,
    count: Math.min(uniq.length, limit),
    notices: uniq.slice(0, limit),
    ...(errors.length ? { warnings: errors } : {}),
  };
}

// ============================================================
// 二·补、河北公共资源交易平台 · ES 全文检索（真实）
//
// 为什么加这个源：
//   海江在唐山，河北本地项目的主战场是省公共资源交易平台，比 ccgp 更对口；
//   而且实测腾讯云 IDC 出口 IP 被 ccgp 全站 403 拦截（首页/栏目/详情都拦），
//   河北平台可正常访问，因此在服务器部署时河北是一号源、ccgp 降为备源。
//
// 接口：POST /inteligentsearchnew/rest/esinteligentsearch/getFullTextDataNew
//   参数坑（已踩）：字段名是 inc_wd / exc_wd（不是 inc_wds），
//   且 **必须传 fields**（"不传则搜索无效，返回空"），否则任何关键词都返回同一批数据。
//   只搜标题用 fields:'title'，噪声最小。
// ============================================================
const HEB = {
  origin: 'http://szj.hebei.gov.cn',
  searchPath: '/inteligentsearchnew/rest/esinteligentsearch/getFullTextDataNew',
  referer: 'http://szj.hebei.gov.cn/fullsearch.html',
};

// 只要"能投"的公告：排掉中标结果、候选人、更正、终止这类已结束/非招标的
const HEB_NON_TENDER = /中标|结果|成交|候选人|更正|澄清|终止|废标|流标|合同|验收|出租|拍卖/;

async function hebSearchNotices({ keyword = '', limit = 10, pages = 1, onlyTender = true } = {}) {
  const kw = String(keyword || '').trim();
  if (!kw) {
    return { ok: false, code: 'NEED_KEYWORD', message: '河北源按关键词检索，keyword 不能为空' };
  }
  const collected = [];
  const errors = [];
  const PAGE = 20;
  for (let pg = 0; pg < pages; pg++) {
    const payload = {
      token: '',
      pn: pg * PAGE,
      rn: PAGE,
      sdt: '',
      edt: '',
      wd: kw,
      inc_wd: '',
      exc_wd: '',
      // 坑：fields 必须传，不传返回空；只传 title 仅匹配标题（"配电柜"全省才 3 条），
      // 传 title;content 才同时搜正文（78 条，且 ssort=title 会让标题命中的排前面）
      fields: 'title;content',
      cnum: '',
      sort: '',
      ssort: 'title',
      cl: 500,
      terminal: '',
      condition: null,
    };
    const r = await httpPostJson(HEB.origin + HEB.searchPath, payload, { referer: HEB.referer });
    if (!r.ok) {
      errors.push({ page: pg + 1, code: r.code, message: r.message });
      break;
    }
    let recs = [];
    try {
      const j = JSON.parse(r.text);
      recs = j?.result?.records || j?.records || [];
    } catch (e) {
      errors.push({ page: pg + 1, code: 'BAD_JSON', message: '返回非 JSON，可能被拦截' });
      break;
    }
    for (const x of recs) {
      const cat = String(x.categoryname || '').trim();
      if (onlyTender && HEB_NON_TENDER.test(cat)) continue;
      const link = String(x.linkurl || '').trim();
      const title = String(x.title || x.titlenew || '').trim();
      const body = String(x.content || '').replace(/<[^>]+>/g, '').replace(/&emsp;|&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
      const f = parsePlainFields(body);
      collected.push({
        title,
        // 用修正后的地址：/hbggfwpt/jydt/... 实测 200，可直接打开核对正文
        detailUrl: link ? fixHebUrl(new URL(link, HEB.origin).toString()) : '',
        detailUrlNote: link ? '已改写为可用路径（原 /jydt/ 在 szj 主机 404，加 /hbggfwpt 前缀可打开）' : '',
        publishDate: String(x.webdate || x.infodate || '').slice(0, 16),
        region: String(x.infod || x.zhuanzai || '河北').trim(),
        purchaser: f.purchaser || '',
        category: cat,
        // 标题里有没有真出现关键词：false 说明只是正文顺带提到，相关性要打折
        titleHit: title.includes(kw),
        fields: f,
        excerpt: body.slice(0, 900),
        source: `河北公共资源交易平台·${cat || '公告'}`,
      });
    }
    if (recs.length === 0) break;
    await new Promise((s) => setTimeout(s, 500));
  }
  const seen = new Set();
  const uniq = [];
  for (const x of collected) {
    const k = x.detailUrl || x.title;
    if (!k || seen.has(k)) continue;
    seen.add(k);
    uniq.push(x);
  }
  return { ok: true, notices: uniq.slice(0, limit), scanned: collected.length, errors };
}

// ============================================================
// 二·四、河北详情页地址修正（2026-12-09 22:30 实测）
// ============================================================
// 踩过的坑（两次）：ES 里的 linkurl 是 /jydt/003001/...，在 szj 主机上 404。
// 一开始以为是"详情页整体不可用"，只能从 ES 的 content 全文凑字段。
// 后来在 UI 实测里，agent 自己试出了正解：加 /hbggfwpt 前缀就能打开。
// 实测（服务器机房出口）：
//   /jydt/003001/…/8a96a884….html          -> 404
//   /hbggfwpt/jydt/003001/…/8a96a884….html -> 200，150,003 B，公告正文完整
// 所以：检索阶段就把地址改写成可用路径；抓取阶段再兜一次，防止旧数据里的裸地址。
function fixHebUrl(u) {
  const s = String(u || '').trim();
  if (!s) return '';
  try {
    const url = new URL(s);
    if (!/hebei\.gov\.cn$/i.test(url.hostname)) return s;
    // 已经是正确前缀就不要重复加
    if (url.pathname.startsWith('/hbggfwpt/')) return s;
    // 只对 /jydt/ 开头的做改写，其它（如首页、fullsearch.html）不动
    if (url.pathname.startsWith('/jydt/')) {
      url.pathname = '/hbggfwpt' + url.pathname;
      return url.toString();
    }
    return s;
  } catch {
    return s;
  }
}

// ============================================================
// 二·五、从「纯文本全文」抽字段（河北索引自带全文，不必抓详情页）
// ============================================================
// 踩过的坑：河北的 linkurl 指向 /jydt/...，但 szj 主机上该路径已 404，真实详情在
// ggzy.hebei.gov.cn（机房出口不可达，DNS 都解析不出来）。好在 ES 的 content 字段
// 就是公告全文，所以检索阶段直接把预算/招标人/截止时间解析出来，不依赖详情页。
function parsePlainFields(text) {
  const t = String(text || '').replace(/\s+/g, ' ');
  // 公告全文是一个长串，"XX：值" 后面紧跟下一段（如 "HBGC-2026-05062.项目名称"），
  // 所以取值要排除分节序号。中文取值靠「机构后缀」锚定，比截长度可靠。
  const ORG_SUFFIX = '(?:公司|集团|医院|中心|学院|大学|学校|政府|管理局|管理处|委员会|研究院|研究所|设计院|供电所|厂|局|站|所|厅|部|委)';
  const grabOrg = (keys, maxLen = 30) => {
    for (const k of keys) {
      // 贪婪匹配到最长机构名（惰性会只取到"河北工程大学"，把"附属医院"丢了）
      const re = new RegExp(`${k}(?:名称)?\\s*(?:为|是|[：:])\\s*([^\\s，。；、：:（）()]{2,${maxLen}}${ORG_SUFFIX})`);
      const m = re.exec(t);
      if (m) return m[1].trim();
    }
    return null;
  };

  let budgetYuan = null;
  const bm = /(?:预算金额|采购预算|项目预算|最高限价|招标控制价)[^\d]{0,12}[￥¥]?\s*([\d,.]+)\s*(万元|元)/.exec(t);
  if (bm) budgetYuan = Math.round(parseFloat(bm[1].replace(/,/g, '')) * (bm[2] === '万元' ? 10000 : 1));

  let deadline = null;
  const dlRes = [
    /(?:提交投标文件截止时间|投标截止时间|响应文件提交截止时间|提交响应文件截止时间|递交投标文件截止时间|投标文件递交截止时间)[^0-9]{0,40}(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日\s*(\d{1,2})\s*[:：时点]\s*(\d{1,2})/,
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
    projectNo: (() => {
      const m = /(?:项目编号|招标编号|采购项目编号|项目编码)\s*[：:]\s*([A-Za-z0-9\-\/().]{4,40})/.exec(t);
      if (!m) return null;
      // 去掉尾部误吞的分节序号（只剥一位数字+点）："HBGC-2026-05062." → "HBGC-2026-0506"
      return m[1].replace(/\d\.$/, '').replace(/[.\-/]+$/, '');
    })(),
    purchaser: grabOrg(['招标人', '采购人', '项目单位', '采购单位', '建设单位'], 30),
    agency: grabOrg(['招标代理机构', '采购代理机构', '代理机构'], 30),
    budgetYuan,
    deadline,
  };
}

// ============================================================
// 三、公告详情解析（真实 HTML）
// ============================================================
function htmlToLines(html) {
  // 踩过的坑（2026-12-09 22:35）：河北详情页的正文是**逐字包一层标签**的
  // （`<span>2</span><span>0</span><span>2</span><span>6</span>-`…），
  // 原来把所有标签统一替换成 '\n'，会把 "2026-10-22 09:00" 撕成 8 行，正则全废。
  // 正解：块级标签才换行，行内标签直接删除（相邻文字自然拼回去）。
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    // 块级 → 换行
    .replace(/<\/?(?:p|div|tr|li|h[1-6]|table|tbody|thead|ul|ol|section|article|header|footer)\b[^>]*>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/t[dh]>/gi, ' ')
    // 行内（span/font/b/strong/em/a/label/i/u/sup/sub 等）→ 删除，文字自动拼接
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&emsp;/g, ' ')
    .replace(/&ldquo;|&rdquo;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .split('\n')
    // 行内连续空格归一（保留行结构）
    .map((s) => s.replace(/[\t ]+/g, ' ').trim())
    .filter(Boolean);
}

function findValue(lines, labels, maxScan = 5) {
  for (let i = 0; i < lines.length; i++) {
    for (const label of labels) {
      const inline = new RegExp(`${label}\\s*[:：]\\s*(.+)`).exec(lines[i]);
      if (inline) return inline[1].trim();
      if (lines[i] === label || lines[i] === label + '：' || lines[i].replace(/\s/g, '') === label.replace(/\s/g, '')) {
        for (let j = i + 1; j <= i + maxScan && j < lines.length; j++) {
          const v = lines[j].trim();
          if (!v) continue;
          if (labels.some((l) => v.startsWith(l.replace(/\\s/g, '')))) continue;
          if (/^[\d年月日时分：:\-.\s￥%（）()]+$/.test(v) && v.length < 4) continue;
          return v;
        }
      }
    }
  }
  return null;
}

function extractNoticeFromHtml(html) {
  const lines = htmlToLines(html);
  const joined = lines.join(' ');
  let budgetYuan = null;
  const bm = /(?:预算金额|采购预算|项目预算)[^\d]{0,10}[￥¥]?\s*([\d,.]+)\s*(万元|元)/.exec(joined);
  if (bm) budgetYuan = Math.round(parseFloat(bm[1].replace(/,/g, '')) * (bm[2] === '万元' ? 10000 : 1));
  let deadline = null;
  const dlPatterns = [
    // 中文格式：2026 年 10 月 22 日 09:00
    /(?:提交投标文件截止时间|投标截止时间|响应文件提交截止时间|提交响应文件截止时间|递交投标文件截止时间)[^0-9]{0,50}(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日\s*(\d{1,2})\s*[:：时点]\s*(\d{1,2})/,
    /(?:开标时间|开启时间)[^0-9]{0,50}(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日\s*(\d{1,2})\s*[:：时点]\s*(\d{1,2})/,
    // 数字格式：2026- 10 - 22 09 : 00（逐字标签拼接后会带空格，全部容忍）
    /(?:提交投标文件截止时间|投标截止时间|响应文件提交截止时间|递交投标文件截止时间|截止时间)[^0-9]{0,50}(\d{4})\s*[年\-\/.]\s*(\d{1,2})\s*[月\-\/.]\s*(\d{1,2})\s*日?\s*(\d{1,2})\s*[:：时点]\s*(\d{1,2})/,
    /(?:开标时间|开启时间)[^0-9]{0,50}(\d{4})\s*[年\-\/.]\s*(\d{1,2})\s*[月\-\/.]\s*(\d{1,2})\s*日?\s*(\d{1,2})\s*[:：时点]\s*(\d{1,2})/,
  ];
  for (const re of dlPatterns) {
    const m = re.exec(joined);
    if (m) {
      deadline = `${m[1]}-${String(m[2]).padStart(2, '0')}-${String(m[3]).padStart(2, '0')} ${String(m[4]).padStart(2, '0')}:${String(m[5]).padStart(2, '0')}`;
      break;
    }
  }
  // 详情页的「项目编号：」后面常常是空的（值放在别的节点），findValue 会误取下一行。
  // 项目编号必须有字母数字才认，纯中文一律判 null —— 宁可空着，也不给错的。
  const rawNo = findValue(lines, ['项目编号', '采购项目编号', '招标编号', '项目编码']);
  const projectNo = rawNo && /^[A-Za-z0-9][A-Za-z0-9\-/._]{3,39}$/.test(rawNo.trim()) ? rawNo.trim() : null;

  // 「XX 已由 …（项目名称）」这种句式里"项目名称"是表头不是值，要排掉
  const rawName = findValue(lines, ['项目名称', '采购项目名称', '招标项目名称']);
  const projectName = rawName && !/(发布时间|信息来源|已由|审批|核准|备案)/.test(rawName) ? rawName : null;

  // 「招标人为 中建三局集团有限公司，招标代理机构为 …」用的是"为"，不是冒号
  const orgByWei = (labels) => {
    for (const label of labels) {
      const re = new RegExp(`${label}(?:名称)?\\s*(?:为|是)\\s*([^，。；,;]{2,40})`);
      const m = re.exec(joined);
      if (m) return m[1].trim();
    }
    return null;
  };

  return {
    projectNo,
    projectName,
    budgetYuan,
    purchaser: orgByWei(['采购人', '招标人', '采购单位']) || findValue(lines, ['采购人名称', '采购人', '招标人', '采购单位'], 6),
    deadline,
    agency: orgByWei(['招标代理机构', '采购代理机构', '代理机构']) || findValue(lines, ['代理机构名称', '采购代理机构', '招标代理机构', '代理机构'], 4),
    region: findValue(lines, ['地域', '所属地区'], 3),
  };
}

// ── 条款抽取 v2（2026-12-10 替换 v1）─────────────────────────────────────
// v1 只认政府采购公告的「特定资格要求：」小节。海江的线索全来自河北公共资源交易平台，
// 那里用「3. 投标人资格要求（1）资质最低要求（2）业绩最低要求（3）信誉要求（4）不得存在…」，
// 实测 v1 在 3 条真实公告上抽出 0 / 0 / 0 条 —— 恰好是海江主战场完全失效。
// v2 按语义切分，不依赖页面行结构。实测同批公告：24 / 24 / 13 条，设备 5 / 5 / 0 类。
const HJ_CN_ORD = '①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳';

function hjToText(html) {
  let t = String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|li|h[1-6]|td|section)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&ldquo;|&rdquo;/g, '"')
    .replace(/&mdash;/g, '—');
  const CJK = '\\u4e00-\\u9fff，。、；：？！（）《》【】“”';
  return t
    .split('\n')
    .map((line) =>
      line.replace(/\s+/g, ' ').replace(new RegExp(`(?<=[${CJK}])\\s+(?=[${CJK}])`, 'g'), '').trim(),
    )
    .filter(Boolean)
    .join('\n');
}

const HJ_SECTION_END =
  /^(?:4|四)[.、．]?\s*(?:招标文件的获取|获取招标文件|招标文件发售)|招标文件的获取|获取招标文件|获取采购文件|领取招标文件|招标文件发售|投标文件的递交|投标文件的提交|递交投标文件|投标文件的领取|发布公告的媒介|发布媒介|(?:5|五)[.、．]\s*(?:投标|开标)|资格审查方式|(?:6|六)[.、．]|获取招标文件的时间|报名时间|投标报名/;

const HJ_TYPE_RULES = [
  [/资质(?:最低)?要求|资质条件|资质等级|资格条件|资格要求/, '资质'],
  [/业绩(?:最低)?要求|业绩条件|同类业绩/, '业绩'],
  [/信誉(?:最低)?要求|信用要求|信誉条件/, '信誉'],
  [/财务(?:状况|要求)|财务能力/, '财务'],
  [/项目负责人|项目经理|建造师|技术负责人|人员(?:要求|配置)/, '人员'],
  [/不得存在|禁止(?:的)?情形|否决投标|废标条款|不得参加/, '禁止情形'],
  [/技术(?:要求|规格|标准|参数)|设备(?:要求|参数)|产品要求/, '技术'],
  [/其他(?:要求|条件)/, '其他'],
];

function hjClassify(title) {
  for (const [re, type] of HJ_TYPE_RULES) if (re.test(title)) return type;
  return '其他';
}

// 证据位 = 「这一条要怎么证明」。判定顺序很关键：
//   ① 条款类别（来自小节标题，如「业绩最低要求」）给默认材料 —— 类别比正文可靠，
//      长句里总会顺带提到别的东西，按正文匹配会把「业绩条款」错配成「项目经理证书」。
//   ② 正文里点名了具体材料（"应提供营业执照""须取得安全生产许可证"）则覆盖默认值。
//   ③ 禁止性条款（不得/否决/不接受）满足方式是承诺书，不产生材料 → null。
// 曾经按正文 keywrod 顺序匹配，实测 32 条里 11 条错配成「联合体协议（如适用）」。
const HJ_TYPE_EVIDENCE = {
  资质: '资质证书副本',
  业绩: '同类业绩合同（含金额页、签章页）',
  信誉: '信用中国查询截图（近 30 天）',
  财务: '近三年审计报告',
  人员: '拟派负责人执业资格证书 + 社保证明',
  技术: '产品检测报告 / 技术参数偏离表',
};

// 只放"材料名"，不放"人/事"关键词 —— 否则长句里出现"项目经理"就把整条判成人员材料
const HJ_MATERIAL_CUES = [
  [/营业执照|独立法人|法人资格|境内注册/, '营业执照副本'],
  [/制造商|生产厂家/, '制造商声明 / 生产许可证'],
  [/强制性认证|CCC|自我声明|强制认证/, '强制性认证产品符合性自我声明 + 检测报告关键页'],
  [/安全生产许可/, '安全生产许可证'],
  [/中小企业|小微企业/, '中小企业声明函'],
  [/ISO\s*9001|质量管理体系/, '质量管理体系认证证书'],
  [/信用中国|失信被执行人|严重违法失信/, '信用中国查询截图（近 30 天）'],
];

function hjEvidenceFor(text, type) {
  const t = String(text || '');
  if (!t) return null;
  if (/不得|禁止|否决|废标|不接受|不允许|无效投标/.test(t)) {
    // 禁止性条款靠承诺满足；只有点名"可查的信用记录"才需要截图
    return /信用中国|失信被执行人|严重违法失信/.test(t) ? '信用中国查询截图（近 30 天）' : null;
  }
  for (const [re, ev] of HJ_MATERIAL_CUES) if (re.test(t)) return ev;
  return HJ_TYPE_EVIDENCE[type] || null;
}

// 实质性要求：漏一条就废标。宁可多标，不可漏标。
function hjSubstantive(text) {
  return /否决|废标|无效投标|实质性(?:要求|响应|内容)|不得|禁止|必须|应当|不予受理|拒绝/.test(text);
}

function hjTidy(s) {
  return String(s || '')
    .replace(/\s+/g, ' ')
    .replace(/^[；;。，,、\s]+/, '')
    .replace(/[；;、]\s*$/, '')
    .trim();
}

function hjSplitItems(seg, type, title, push) {
  const s = String(seg || '').trim();
  if (!s) return;

  const circ = [...s.matchAll(new RegExp(`[${HJ_CN_ORD}]`, 'g'))];
  if (circ.length >= 2) {
    for (let i = 0; i < circ.length; i++) {
      const from = circ[i].index + 1;
      const to = i + 1 < circ.length ? circ[i + 1].index : s.length;
      push(type, title, s.slice(from, to));
    }
    return;
  }

  const alpha = [...s.matchAll(/(?:^|\s)([a-o])\s*[.．、]\s*/g)];
  if (alpha.length >= 3) {
    for (let i = 0; i < alpha.length; i++) {
      const from = alpha[i].index + alpha[i][0].length;
      const to = i + 1 < alpha.length ? alpha[i + 1].index : s.length;
      const piece = s.slice(from, to);
      if (piece.trim().length > 4) push(type, title, piece);
    }
    return;
  }

  const num = [...s.matchAll(/(?:^|\s)(\d{1,2})\s*[.．、]\s*/g)];
  if (num.length >= 2) {
    for (let i = 0; i < num.length; i++) {
      const from = num[i].index + num[i][0].length;
      const to = i + 1 < num.length ? num[i + 1].index : s.length;
      const piece = s.slice(from, to);
      if (piece.trim().length > 4) push(type, title, piece);
    }
    return;
  }

  const sentences = s.split(/[。；;]/).map(hjTidy).filter((x) => x.length > 5);
  if (sentences.length > 1) sentences.forEach((x) => push(type, title, x));
  else push(type, title, s);
}

function extractRequirements(html) {
  const text = hjToText(html);
  const flat = text.replace(/\n/g, ' ');
  const out = [];
  const push = (requireType, title, requirement) => {
    const req = hjTidy(requirement);
    if (!req || req.length < 6) return;
    if (/^的?要求[：:]?$|^如下[：:]?$|^下列|^同时满足/.test(req)) return;
    // 「特定资格要求：无」这类否定式不是条款，是"没有要求"的说明，抽出来只会干扰阅读
    if (/^(?:无|暂无|没有|无要求|无特殊要求|无其他要求|不要求|不作要求|不适用|无此要求)/.test(req) && req.length <= 16) return;
    // 同上，但否定词在句尾：「本项目的特定资格要求：无」
    if (/要求[：:]\s*(?:无|／|\/|—|–|-|不适用|暂无|没有)\s*$/.test(req)) return;
    if (!/[\u4e00-\u9fff]{4,}/.test(req)) return;
    if (out.some((x) => x.requirement === req)) return;
    out.push({
      seq: out.length + 1,
      requireType,
      title: hjTidy(title),
      requirement: req,
      evidence: hjEvidenceFor(req, requireType),
      substantive: hjSubstantive(req),
    });
  };

  const lines = text.split('\n');
  let start = lines.findIndex((s) => /^(?:[0-9一二三四五六七八九十]+[.、．]?\s*)?(?:投标人|申请人|供应商|响应人|竞标人)资格要求/.test(s));
  if (start < 0) start = lines.findIndex((s) => /资格要求如下|资格要求：|资格要求:/.test(s));
  let end = lines.length;
  if (start >= 0) {
    for (let i = start + 1; i < lines.length; i++) {
      if (HJ_SECTION_END.test(lines[i])) { end = i; break; }
    }
    if (end - start > 160) end = start + 160;
  }
  const body = start >= 0 ? lines.slice(start, end).join(' ') : '';

  const SUB = new RegExp(
    `(?:[（(]\\s*([0-9一二三四五六七八九十]{1,2})\\s*[）)]|((?:3|三)?\\.[0-9.]+)|([一二三四五六七八九十]{1,2})[、．.])\\s*` +
      `([^：:。；]{2,18}(?:要求|条件|情形|标准|资格|能力|配置))\\s*[：:]`,
    'g',
  );
  const marks = [];
  let m;
  while ((m = SUB.exec(body)) !== null) marks.push({ at: m.index, len: m[0].length, title: m[4] });

  if (marks.length) {
    for (let i = 0; i < marks.length; i++) {
      const seg = body.slice(marks[i].at + marks[i].len, i + 1 < marks.length ? marks[i + 1].at : body.length);
      hjSplitItems(seg, hjClassify(marks[i].title), marks[i].title, push);
    }
  } else if (body) {
    hjSplitItems(body, '其他', '资格要求', push);
  }

  if (!out.length) {
    const re = /[^。；;]{6,200}(?:不得|禁止|否决|废标|应当具备|须具备|必须具有)[^。；;]{0,160}[。；;]/g;
    let k;
    let guard = 0;
    while ((k = re.exec(flat)) !== null && guard++ < 40) push('其他', '', k[0]);
  }

  return out.map((x, i) => ({ ...x, seq: i + 1 }));
}

// 招标范围里的设备清单（技术规格的落点）
function extractScope(html) {
  const text = hjToText(html);
  const flat = text.replace(/\n/g, ' ');
  const m = /招标范围[：:]\s*([\s\S]{10,600}?)(?:交货期|交货地点|供货期|质量要求|标段划分|$)/.exec(flat);
  if (!m) return [];
  const DEV = /(配电箱|配电柜|电表柜|户内箱|开关柜|环网柜|电缆分支箱|控制箱|消防巡检柜|事故照明切换箱|计量箱|动力箱|双电源切换箱)$/;
  const devices = new Set();
  for (const part of m[1].split(/[、，,。；;]/)) {
    let v = part.trim();
    const segs = v.split('的').map((s) => s.trim()).filter(Boolean);
    if (segs.length > 1) v = segs[segs.length - 1];
    v = v.replace(/^(?:包括|含|所有|全部|详见)/, '').trim();
    if (v.length >= 3 && v.length <= 18 && DEV.test(v)) devices.add(v);
  }
  return [...devices].slice(0, 12);
}

function buildDraft(items) {
  return items.map((it, i) => ({
    seq: i + 1,
    type: it.requireType || '其他',
    title: it.title || '',
    requirement: it.requirement,
    response: '【承诺响应】我方满足该项要求',
    evidence: it.evidence ? `【待填：${it.evidence}】` : '',
    substantive: !!it.substantive,
    fabricated: false,
  }));
}

// ============================================================
// 四、项目唯一性检查（沿用 v1）
// ============================================================
function toHalfWidth(s) { return String(s || '').replace(/[\uff01-\uff5e]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)); }
function normalizeNo(no) { return toHalfWidth(no).replace(/\s+/g, '').toUpperCase().replace(/[（）()]/g, '').trim(); }
function normalizeName(name) { return toHalfWidth(name).replace(/[\u3000-\u303f\uff00-\uffef\u2000-\u206f!-\/:-@\[-`{-~，。、；：？！（）《》【】""''—…·]/g, '').replace(/\s+/g, '').toLowerCase().trim(); }
function bigrams(s) { const set = new Set(), ch = Array.from(s); if (ch.length === 1) set.add(ch[0]); for (let i = 0; i < ch.length - 1; i++) set.add(ch[i] + ch[i + 1]); return set; }
function dice(a, b) { const A = bigrams(normalizeName(a)), B = bigrams(normalizeName(b)); if (!A.size || !B.size) return 0; let n = 0; for (const g of A) if (B.has(g)) n++; return 2 * n / (A.size + B.size); }
function matchProject(a, b) {
  const na = normalizeNo(a.projectNo), nb = normalizeNo(b.projectNo), sim = dice(a.projectName, b.projectName);
  if (na && nb && na === nb) return { same: true, confidence: 'high', reason: '项目编号一致', nameSim: +sim.toFixed(3) };
  if (na && nb && na !== nb && sim >= 0.9) return { same: true, confidence: 'medium', reason: '编号不同但名称高度相似，疑似编号录错', nameSim: +sim.toFixed(3) };
  if (sim >= 0.9) return { same: true, confidence: 'high', reason: '项目名称高度相似', nameSim: +sim.toFixed(3) };
  if (sim >= 0.78) return { same: true, confidence: 'low', reason: '名称中度相似，需人工确认', nameSim: +sim.toFixed(3) };
  if (na && nb && na !== nb) return { same: false, confidence: 'high', reason: '编号不同且名称不相似', nameSim: +sim.toFixed(3) };
  return { same: false, confidence: 'medium', reason: '名称不相似', nameSim: +sim.toFixed(3) };
}
function checkDuplicate(incoming, store) {
  const hits = [];
  for (const r of store) {
    if (r.bidId === incoming.bidId) continue;
    const m = matchProject(incoming, r);
    if (m.same) hits.push({ record: r, ...m });
  }
  if (!hits.length) return { conflict: false, matches: [], reason: '未发现同项目标书，允许登记（最终由人裁决）' };
  const rank = { high: 3, medium: 2, low: 1 };
  hits.sort((x, y) => rank[y.confidence] - rank[x.confidence]);
  return { conflict: true, matches: hits, reason: `发现 ${hits.length} 份同项目标书（${hits.map((h) => h.record.company).join('、')}），请人工裁决，不由系统决定谁投` };
}


/* 真库查重（v2.3）：读 leads.db 的 bid_documents，与平台侧 bid-api 同一张表。
   incoming.projectKey 由 projectKey(projectName) 归一化得出（去轮次/标点/小写），
   与 crawl-daily 写入 leads.project_key、前端登记 bid_documents.project_key 同口径。
   只读打开（readOnly:true）—— 查重是读操作，绝不写库。 */
function uniqRealLeads({ company, projectName }) {
  const key = projectKey(projectName);
  if (!key) return { error: '缺少项目名称，无法查重', code: 'NO_PROJECT_NAME' };
  let db;
  try {
    const { DatabaseSync } = require('node:sqlite');
    db = new DatabaseSync(HJ_DB_FILE, { readOnly: true });
  } catch (e) {
    return { error: `查重库打开失败：${e.message}`, code: 'DB_OPEN_FAIL', projectKey: key };
  }
  try {
    const rows = db
      .prepare(
        `SELECT project_key, bidder_org, title, status, created_at
           FROM bid_documents
          WHERE project_key = ? AND status NOT IN ('abandoned')
          ORDER BY created_at ASC`,
      )
      .all(key);
    const me = String(company || '').trim().toUpperCase();
    const norm = (c) => (/^HJ-[A-Z]$/.test(String(c)) ? String(c).toUpperCase() : c);
    const mine = rows.filter((r) => norm(r.bidder_org) === me);
    const others = rows.filter((r) => norm(r.bidder_org) !== me);
    const hits = others.map((r) => ({
      record: { bidId: '', company: r.bidder_org, companyLabel: ORG_LABEL(r.bidder_org), projectName: r.title },
      same: true,
      confidence: 'high',
      reason: `同项目已有 ${ORG_LABEL(r.bidder_org)} 的标书（状态：${r.status}，登记于 ${String(r.created_at || '').slice(0, 10)}）`,
      nameSim: 1,
    }));
    return {
      projectKey: key,
      source: '真库 leads.db/bid_documents（与平台侧查重同一张表）',
      storeSize: rows.length,
      conflict: others.length > 0,
      selfRegistered: mine.length > 0,
      matches: hits,
      mine: mine.map((r) => ({ company: r.bidder_org, label: ORG_LABEL(r.bidder_org), status: r.status, at: String(r.created_at || '').slice(0, 10) })),
      reason: others.length
        ? `发现 ${others.length} 份其他公司同项目标书（${others.map((r) => ORG_LABEL(r.bidder_org)).join('、')}），同标段多家投标依法相关投标均无效。请人工裁决，不由系统决定谁投`
        : mine.length
          ? `${ORG_LABEL(company)} 已登记过本项目（${String(mine[0].created_at || '').slice(0, 10)}），继续编辑即可`
          : '本项目下无其他公司标书登记，可投',
    };
  } finally {
    try { db.close(); } catch {}
  }
}
// ============================================================
// 五、BOM 抽取 + 重量计算（沿用 v1）
// ============================================================
// 铜排密度取 8.9（GB/T 5585.1-2018 计算口径）。纯铜 8.96，差 0.67%，口径统一按 8.9
const COPPER_DENSITY = 8.9, STEEL_DENSITY = 7.85, PLATE_MM = 2.0;
function parseMeters(v) { const n = parseFloat(String(v || '').replace(/[^\d.]/g, '')); return isNaN(n) ? 0 : n; }

// ============================================================
// 五·补、宽容解析 BOM（v2.2）
// ============================================================
// 踩过的坑：原 extractBom 只认一种很死的 Excel 导出格式（列0 必须 "设备编号：X"、
// 表头必须恰好是"序号"、铜排规格必须 "TMY-120*10"）。线上 agent 传的是自然格式
// （对象数组 / CSV / "120×10 5根 2.6米"），全部解析失败且**静默返回 0**，
// 结果它在 UI 里连续换了 20 种格式重试 —— 用户看到的是长时间无响应。
// 所以：① 解析要宽容；② 解析不出来必须报错，让 agent 停下而不是瞎试。

// 统一把任意输入压成 [{cells, obj}]：字符串(CSV/TSV) | 数组的数组 | 对象数组 | 混合
// 保留 obj（对象行）是为了能按字段名取值 —— "数量:5 + 长度:2.6" 必须相乘，光看数字串会只取一个
function toCellMatrix(input) {
  const pack = (cells, obj) => ({ cells: cells.map((x) => String(x ?? '').trim()), obj: obj || null });
  if (typeof input === 'string') {
    const lines = input.split(/\r?\n/).filter((l) => l.trim());
    const delim = lines.some((l) => l.includes('\t')) ? '\t' : ',';
    return lines.map((l) => pack(l.split(delim)));
  }
  if (!Array.isArray(input)) return [];
  return input.map((row) => {
    if (Array.isArray(row)) return pack(row);
    if (row && typeof row === 'object') return pack(Object.values(row), row);
    return pack([row]);
  });
}

// 宽×厚：分隔符接受 * × x X，且两侧不能粘在更长的数字链上（否则 2200×800×600 会被误判）
const CU_SPEC = /(?<![\d×xX*])(\d{2,3})\s*[×xX*]\s*(\d{1,2})(?![\d×xX*])/;
const BOX_SPEC = /(\d{3,4})\s*[×xX*]\s*(\d{3,4})\s*[×xX*]\s*(\d{3,4})/;

function allNumbers(s) {
  return (String(s).match(/\d+(?:\.\d+)?/g) || []).map(Number);
}

function parseBomLoose(input) {
  const rows = toCellMatrix(input);
  const copperBars = [];
  const steelShells = [];
  const warnings = [];

  // 按字段名取值（对象行才有效）：{数量:5, 长度:2.6} / {数量:13, 单位:"米"}
  const objNum = (obj, keys) => {
    if (!obj) return 0;
    for (const [k, v] of Object.entries(obj)) {
      if (keys.some((kk) => String(k).includes(kk))) {
        const n = parseFloat(String(v).replace(/[^\d.]/g, ''));
        if (!isNaN(n) && n > 0) return n;
      }
    }
    return 0;
  };

  for (const { cells, obj } of rows) {
    const line = cells.join(' ');
    const nums = allNumbers(line);

    // ---- 铜排 ----
    if (/铜母排|铜排|TMY|母线/i.test(line)) {
      const sm = CU_SPEC.exec(line);
      const w = sm ? +sm[1] : 0;
      const t = sm ? +sm[2] : 0;
      if (!sm || w < 10 || w > 300 || t < 2 || t > 40) {
        if (!warnings.some((x) => x.includes('铜排规格'))) {
          warnings.push(`有一行提到铜排但规格认不出来（${line.slice(0, 60)}）；铜排规格请写成 100×10 或 120×10 这种「宽×厚」`);
        }
        continue;
      }
      // 米数优先级：
      // ① 对象里同时有「数量」和「长度/每根」→ 相乘（5根×2.6米=13米）
      // ② "5根 2.6米" 这种写法 → 相乘
      // ③ 有"米/m"单位 → 取该行除规格外的最大数
      // ④ 纯表格 → 取最后一个纯数字列
      let meters = 0;
      const cnt = objNum(obj, ['数量', '根数', '条数', '支数', 'qty', 'count']);
      const each = objNum(obj, ['长度', '每根', '单根', 'length', '米数']);
      // 注意：不要写 /(\d+)×(\d+)\s*米/ 这种分支 —— 会把铜排规格「120×10 米」本身乘成 1200 米
      const mm = /(\d+(?:\.\d+)?)\s*(?:根|条|支|块)\s*[^\d]{0,8}(\d+(?:\.\d+)?)\s*(?:米|m)(?!\d)/i.exec(line);
      if (cnt && each) meters = cnt * each;
      else if (mm) meters = (+mm[1]) * (+mm[2]);
      else if (/(?:米|m)(?!\w)/i.test(line)) {
        const others = nums.filter((n) => n !== w && n !== t && n > 0);
        meters = others.length ? Math.max(...others) : 0;
      } else if (cells.length >= 3) {
        const numCells = cells.filter((c) => /^\d+(?:\.\d+)?$/.test(c)).map(Number);
        meters = numCells.length ? numCells[numCells.length - 1] : 0;
      }
      if (meters > 0) copperBars.push({ name: '铜母排', w, t, qty: meters, unit: '米' });
      else if (!warnings.some((x) => x.includes('铜排米数'))) {
        warnings.push('认出了铜排规格，但米数/根数没认出来；请补「数量+单位(米)」或「5根 2.6米」');
      }
    }

    // ---- 柜体壳体 ----
    if (/壳体|柜体|配电柜|开关柜|GGD|GCS|GCK|MNS|XL-?21|Blokset/i.test(line)) {
      const bm = BOX_SPEC.exec(line);
      if (bm) {
        // 台数：优先「N台」，其次对象里的数量，最后取同行整数（小数不当台数，避免把 2.6 米算成 2.6 台）
        let qty = 0;
        const tm = /(\d+)\s*台/.exec(line);
        if (tm) qty = +tm[1];
        if (!qty) qty = objNum(obj, ['数量', '台数', 'qty', 'count']);
        if (!qty) {
          const dimNums = [+bm[1], +bm[2], +bm[3]];
          const ints = nums.filter((n) => Number.isInteger(n) && !dimNums.includes(n) && n > 0 && n < 500);
          qty = ints.length ? ints[ints.length - 1] : 1;
        }
        steelShells.push({ name: '柜体壳体', spec: `${bm[1]}×${bm[2]}×${bm[3]}`, qty: qty > 0 && qty < 500 ? qty : 1, unit: '台' });
      } else if (!warnings.some((x) => x.includes('柜体尺寸'))) {
        warnings.push('提到了柜体但没给外形尺寸；钢板重量需要「宽×深×高」（如 2200×800×600）');
      }
    }
  }

  const devices = [];
  if (copperBars.length || steelShells.length) {
    devices.push({
      deviceId: 'D1',
      deviceName: '（按输入汇总）',
      size: steelShells[0]?.spec || '',
      qty: steelShells.reduce((s, x) => s + (x.qty || 1), 0) || 1,
      copperBars,
      steelShells,
    });
  }
  return { devices, warnings, rowCount: rows.length };
}

function extractBom(rows, devicesIn = null) {
  const devices = devicesIn || [];
  let current = null, inTable = false;
  for (const r of rows) {
    const c0 = String(r[0] || '').trim(), c1 = String(r[1] || '').trim();
    const dm = c0.match(/设备编号[:：]\s*(\S+)/);
    if (dm) {
      const nm = String(r[6] || '').match(/设备名称[:：]\s*(.+)/);
      current = { deviceId: dm[1], deviceName: nm ? nm[1].trim() : '', size: '', qty: 1, copperBars: [], steelShells: [] };
      devices.push(current); inTable = false; continue;
    }
    if (!current) continue;
    const sm = c0.match(/外形尺寸[:：]\s*(\S+)/); if (sm) current.size = sm[1];
    const qm = c0.match(/数量[:：]\s*(\d+)/) || String(r[3] || '').match(/数量[:：]\s*(\d+)/); if (qm) current.qty = Number(qm[1]);
    if (c0 === '序号' || c0 === '序 号') { inTable = true; continue; }
    if (!inTable) continue;
    if (!/^\d+$/.test(c0)) continue;
    const item = { name: c1, spec: String(r[2] || '').trim(), unit: String(r[3] || '').trim(), qty: parseMeters(r[4]) };
    if (/铜母排|铜排|TMY/i.test(item.name + item.spec)) {
      const m = /TMY[\s-]*(\d+)\s*\*\s*(\d+)/i.exec(item.spec);
      current.copperBars.push({ ...item, w: m ? +m[1] : 0, t: m ? +m[2] : 0 });
    }
    if (/壳体|柜体/.test(item.name) && /GCS|GGD|GCK|MNS|柜/.test(item.spec + item.name)) current.steelShells.push(item);
  }
  return devices;
}
function calcCopperKg(bars) { let t = 0; for (const b of bars) { if (!b.w || !b.t) continue; t += (b.w * b.t * b.qty * 1000) / 1000 * COPPER_DENSITY / 1000; } return t; }
function calcSteelKg(shells, devices) {
  let t = 0;
  for (const s of shells) {
    const dev = devices.find((d) => d.steelShells.includes(s));
    const dim = (dev?.size || s.spec).match(/(\d+)\s*[×xX*]\s*(\d+)\s*[×xX*]\s*(\d+)/);
    if (!dim) continue;
    const [w, d, h] = [+dim[1], +dim[2], +dim[3]];
    const area = 2 * (w * d + w * h + d * h);
    t += (area * PLATE_MM / 1000 * STEEL_DENSITY) / 1000 * (s.qty || 1);
  }
  return t;
}

// ============================================================
// 六、成本估算（v2 新增）· 演示参考价表
// ============================================================
const PRICE_TABLE = {
  version: '2026-12-demo',
  currency: 'CNY',
  updatedAt: '2026-12-09',
  disclaimer: '演示参考价（2026-12 市场中间价区间），非正式报价；实际成本以询价为准，铜价随行就市。',
  materials: {
    copperKg: { price: 78, unit: '元/kg', basis: '电解铜约 75 元/kg + 铜排加工费' },
    steelKg: { price: 5.8, unit: '元/kg', basis: 'Q235 冷轧板市场中间价' },
    aluminumKg: { price: 22, unit: '元/kg', basis: '铝排市场中间价' },
  },
  components: {
    MCCB: { name: '塑壳断路器 MCCB', price: 680, unit: '元/只', basis: '国产主流品牌 250A 档中间价' },
    MCB: { name: '微型断路器 MCB', price: 45, unit: '元/只', basis: '国产 3P 63A 档' },
    ACB: { name: '框架断路器 ACB', price: 4200, unit: '元/只', basis: '国产 1600A 档' },
    SPD: { name: '浪涌保护器 SPD', price: 380, unit: '元/只', basis: '二级 40kA 档' },
    contactor: { name: '接触器', price: 180, unit: '元/只', basis: '国产 63A 档' },
    meter: { name: '电测仪表', price: 260, unit: '元/只', basis: '多功能电力仪表' },
    capacitor: { name: '电容器组', price: 1200, unit: '元/组', basis: '30kvar 组' },
  },
  labor: {
    assembly: { name: '装配调试工时', price: 320, unit: '元/台', basis: '按台计价（含二次接线、调试）' },
  },
  aux: {
    terminal: { name: '端子/导线等辅材', price: 260, unit: '元/台', basis: '按柜打包' },
  },
};

const DEVICE_TEMPLATES = {
  '低压进线柜': { ACB: 1, MCCB: 1, MCB: 0, SPD: 1, meter: 3, contactor: 0 },
  '低压馈线柜': { ACB: 0, MCCB: 4, MCB: 6, SPD: 0, meter: 2, contactor: 0 },
  '低压出线柜': { ACB: 0, MCCB: 4, MCB: 6, SPD: 0, meter: 2, contactor: 0 },
  '低压电容柜': { ACB: 0, MCCB: 1, MCB: 0, SPD: 0, meter: 1, contactor: 6, capacitor: 4 },
  '低压联络柜': { ACB: 1, MCCB: 2, MCB: 0, SPD: 0, meter: 2, contactor: 0 },
  '充电桩电源箱': { ACB: 0, MCCB: 0, MCB: 2, SPD: 1, meter: 1, contactor: 0 },
  '壁挂配电箱': { ACB: 0, MCCB: 0, MCB: 4, SPD: 0, meter: 0, contactor: 0 },
  'unknown': { ACB: 0, MCCB: 2, MCB: 4, SPD: 0, meter: 1, contactor: 0 },
};

function estimateCost({ copperKg = 0, steelKg = 0, aluminumKg = 0, devices = [], includeLabor = true, laborRate = null } = {}) {
  const items = [];
  const push = (category, name, qty, unit, unitPrice, basis, note) => {
    if (!qty || qty <= 0) return;
    items.push({ category, name, qty: +Number(qty).toFixed(2), unit, unitPrice, amount: +(Number(qty) * unitPrice).toFixed(2), priceBasis: basis, ...(note ? { note } : {}) });
  };

  if (copperKg > 0) push('材料', '铜排 TMY', copperKg, 'kg', PRICE_TABLE.materials.copperKg.price, PRICE_TABLE.materials.copperKg.basis);
  if (steelKg > 0) push('材料', '钢板壳体', steelKg, 'kg', PRICE_TABLE.materials.steelKg.price, PRICE_TABLE.materials.steelKg.basis);
  if (aluminumKg > 0) push('材料', '铝排', aluminumKg, 'kg', PRICE_TABLE.materials.aluminumKg.price, PRICE_TABLE.materials.aluminumKg.basis);

  const compCount = {};
  let deviceCount = 0;
  const matchedTypes = [];
  for (const d of devices) {
    const qty = Number(d.qty) || 1;
    deviceCount += qty;
    const tplKey = Object.keys(DEVICE_TEMPLATES).find((k) => k !== 'unknown' && String(d.type || '').includes(k)) || 'unknown';
    matchedTypes.push({ type: d.type || '(未识别)', qty, template: tplKey });
    const tpl = DEVICE_TEMPLATES[tplKey];
    for (const [k, v] of Object.entries(tpl)) compCount[k] = (compCount[k] || 0) + v * qty;
  }
  for (const [k, n] of Object.entries(compCount)) {
    const c = PRICE_TABLE.components[k];
    if (!c || !n) continue;
    push('元器件', c.name, n, c.unit || '只', c.price, c.basis);
  }
  if (deviceCount > 0) {
    const t = PRICE_TABLE.aux.terminal;
    push('元器件', t.name, deviceCount, t.unit, t.price, t.basis);
  }

  if (includeLabor && deviceCount > 0) {
    const L = PRICE_TABLE.labor.assembly;
    push('工时', L.name, deviceCount, L.unit, laborRate || L.price, L.basis);
  }

  const sum = (cat) => +items.filter((i) => i.category === cat).reduce((a, b) => a + b.amount, 0).toFixed(2);
  const materialCost = sum('材料'), componentCost = sum('元器件'), laborCost = sum('工时');
  const total = +(materialCost + componentCost + laborCost).toFixed(2);

  return {
    items,
    deviceCount,
    matchedTypes,
    materialCost,
    componentCost,
    laborCost,
    total,
    priceSource: PRICE_TABLE.disclaimer,
    priceTableVersion: PRICE_TABLE.version,
    caveat: [
      '成本为演示参考价估算，非正式报价。',
      devices.length === 0 ? '未提供设备类型清单，元器件与工时未计，仅含材料费。' : null,
      '照片无法确认型号/品牌/规格时，元器件按同档中间价估，需人工核实后方可用于报价。',
      '铜价波动直接影响材料费，实际以当日询价为准。',
    ].filter(Boolean),
  };
}

// ============================================================
// 七、内置兜底样本（仅用于需要固定输入的重量计算，非搜索假数据）
// ============================================================
const SAMPLE_REQ_HTML = fs.existsSync(path.join(DATA_DIR, 'requirements-source.html'))
  ? fs.readFileSync(path.join(DATA_DIR, 'requirements-source.html'), 'utf8') : '';
let SAMPLE_BOM_ROWS = [];
try { SAMPLE_BOM_ROWS = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'pdc-bom.json'), 'utf8'))[0].rows; } catch {}
// 投标台账（演示样例）：口径 = 海江集团 2026 年在跟/已投项目，一个项目一份标书
// 真实接入时由集团投标系统按同结构导出，工具不改
const SAMPLE_STORE = [
  { bidId: 'HJ-2026-001', company: '海江电气', projectNo: 'SJX-2026-0812-01', projectName: '唐山市丰南区人民医院配电室改造工程' },
  { bidId: 'HJ-2026-002', company: '海江电气', projectNo: 'HBZC-2026-1043', projectName: '曹妃甸港区散货码头低压配电柜采购项目' },
  { bidId: 'HJ-2026-003', company: '海江电力安装', projectNo: 'Z130200261782', projectName: '滦南县第一中学新建教学楼配电工程' },
  { bidId: 'HJ-2026-004', company: '海江电气', projectNo: 'HBZC-2026-0988', projectName: '唐山市路北区老旧小区配电设施改造工程' },
  { bidId: 'HJ-2026-005', company: '海江成套', projectNo: 'HBZC-2026-0876', projectName: '唐山三友集团氯碱车间 GGD 低压柜更新采购' },
  { bidId: 'HJ-2026-006', company: '海江电气', projectNo: 'GGZY-2026-0231', projectName: '迁安市中医院综合楼配电设备采购及安装' },
  { bidId: 'HJ-2026-007', company: '海江电力安装', projectNo: 'HBZC-2026-1155', projectName: '京唐港区集装箱堆场箱变采购项目' },
  { bidId: 'HJ-2026-008', company: '海江电气', projectNo: 'Z130200263204', projectName: '遵化市职业技术教育中心实训楼配电工程' },
  { bidId: 'HJ-2026-009', company: '海江成套', projectNo: 'HBZC-2026-0619', projectName: '唐山钢铁集团冷轧厂 MCC 柜采购' },
  { bidId: 'HJ-2026-010', company: '海江电气', projectNo: 'SJX-2026-0725-01', projectName: '玉田县自来水厂电气自控系统改造项目' },
  { bidId: 'HJ-2026-011', company: '海江电力安装', projectNo: 'HBZC-2026-1391', projectName: '乐亭县滨海小镇安置房配电工程' },
  { bidId: 'HJ-2026-012', company: '海江电气', projectNo: 'Z130200264410', projectName: '唐山市第二医院住院楼低压配电柜更换' },
  { bidId: 'HJ-2026-013', company: '海江成套', projectNo: 'HBZC-2026-0442', projectName: '滦州市污水处理厂电气设备采购' },
  { bidId: 'HJ-2026-014', company: '海江电气', projectNo: 'GGZY-2026-0508', projectName: '唐山南湖景区亮化配电箱采购项目' },
  { bidId: 'HJ-2026-015', company: '海江电力安装', projectNo: 'HBZC-2026-1277', projectName: '丰润区棚户区改造配套电力工程' },
  { bidId: 'HJ-2026-016', company: '海江电气', projectNo: 'SJX-2026-0904-01', projectName: '唐山海港开发区标准厂房配电工程' },
];

// ============================================================
// 七、线索归档（v2.1 新增）· 写入会话工作区
// ============================================================
const GROUPS_DIR = process.env.HAIJIANG_GROUPS_DIR || '/app/data/groups';
const MSG_DB = process.env.HAIJIANG_DB_PATH || '/app/data/db/messages.db';

// 定位当前活跃会话的工作区目录。
// 首选：查消息库，取最近收到消息的那个会话（最准——正在对话的会话必然最新）。
// 兜底：退化为目录 mtime 排序（DB 不可读时）。
function findActiveGroupDir() {
  // ---- 首选：messages.db 最近活跃会话 ----
  try {
    if (fs.existsSync(MSG_DB)) {
      const { DatabaseSync } = require('node:sqlite');
      const db = new DatabaseSync(MSG_DB, { readOnly: true });
      try {
        // 取最近 30 条，逐个映射到 folder，命中第一个已存在的 flow-* 目录即用
        const rows = db.prepare(
          'SELECT chat_jid AS jid, MAX(timestamp) AS ts FROM messages GROUP BY chat_jid ORDER BY ts DESC LIMIT 30'
        ).all();
        const q = db.prepare('SELECT folder, name FROM registered_groups WHERE jid = ? LIMIT 1');
        for (const r of rows) {
          if (!r || !r.jid) continue;
          const g = q.get(r.jid);
          if (!g || !g.folder) continue;
          const full = path.join(GROUPS_DIR, g.folder);
          if (fs.existsSync(full)) {
            return { name: g.folder, full, mtime: 0, via: 'db', chat: g.name || '' };
          }
        }
      } finally { try { db.close(); } catch { /* ignore */ } }
    }
  } catch (e) {
    // 不静默：DB 定位失败要能在 mcp.log 里查到（曾因 ESM 无 require 静默退化为 mtime）
    log('[save_leads] 消息库定位失败，退化为目录 mtime：', e?.message || String(e));
  }

  // ---- 兜底：目录 mtime 最新 ----
  try {
    if (!fs.existsSync(GROUPS_DIR)) return null;
    const dirs = fs.readdirSync(GROUPS_DIR, { withFileTypes: true })
      .filter((d) => d.isDirectory() && d.name.startsWith('flow-'))
      .map((d) => {
        const full = path.join(GROUPS_DIR, d.name);
        try { return { name: d.name, full, mtime: fs.statSync(full).mtimeMs, via: 'mtime', chat: '' }; } catch { return null; }
      })
      .filter(Boolean)
      .sort((a, b) => b.mtime - a.mtime);
    return dirs[0] || null;
  } catch { return null; }
}

function leadField(x, ...keys) {
  for (const k of keys) { const v = x?.[k]; if (v !== undefined && v !== null && String(v).trim() !== '') return String(v).trim(); }
  return '';
}

function mdCell(v) { return String(v ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' '); }

function formatLeadsMarkdown(leads, meta) {
  const L = [];
  L.push(`# ${meta.title}`);
  L.push('');
  L.push('> 本文件由海江标书专家自动生成，数据来自实时抓取的公开招标公告，可逐行核对原文。');
  L.push('');
  L.push('| 项 | 内容 |');
  L.push('|---|---|');
  L.push(`| 生成时间 | ${meta.generatedAt} |`);
  L.push(`| 检索关键词 | ${mdCell(meta.keyword || '(未指定)')} |`);
  L.push(`| 数据来源 | ${mdCell(meta.sources || '中国政府采购网·公开招标')} |`);
  L.push(`| 线索条数 | ${leads.length} |`);
  L.push('');
  L.push('## 线索清单');
  L.push('');
  L.push('| # | 项目名称 | 地区 | 采购人 | 发布时间 | 详情链接 |');
  L.push('|---:|---|---|---|---|---|');
  leads.forEach((x, i) => {
    const title = leadField(x, 'title', 'projectName', 'name');
    const url = leadField(x, 'detailUrl', 'url', 'link');
    L.push(`| ${i + 1} | ${mdCell(title)} | ${mdCell(leadField(x, 'region'))} | ${mdCell(leadField(x, 'purchaser', 'buyer', 'buyerName'))} | ${mdCell(leadField(x, 'publishDate', 'publishAt', 'date'))} | ${url ? `[原文](${url})` : ''} |`);
  });
  L.push('');
  L.push('## 说明');
  L.push('');
  L.push('- 以上均为抓取到的公告标题与元信息，**未做资格符合性判断**；是否能投需核对招标文件资格条款。');
  L.push(`- 抓取范围：${mdCell(meta.sources || 'ccgp 地方+中央公开招标栏目')}，不代表全网全量。`);
  L.push('- 需要我筛掉不相关项、或对某几条抽详情做资格核查，直接说。');
  return L.join('\n');
}

function formatLeadsCsv(leads) {
  const esc = (v) => {
    const s = String(v ?? '').replace(/\r?\n/g, ' ');
    return /[",]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const rows = [['序号', '项目名称', '地区', '采购人', '发布时间', '详情链接']];
  leads.forEach((x, i) => {
    rows.push([
      i + 1,
      leadField(x, 'title', 'projectName', 'name'),
      leadField(x, 'region'),
      leadField(x, 'purchaser', 'buyer', 'buyerName'),
      leadField(x, 'publishDate', 'publishAt', 'date'),
      leadField(x, 'detailUrl', 'url', 'link'),
    ]);
  });
  // BOM 让 Excel 正确识别 UTF-8 中文
  return '\uFEFF' + rows.map((r) => r.map(esc).join(',')).join('\r\n');
}

/* ── 线索入台账（v2.2，2026-12-10）──────────────────────────────────────
   与 bid.save_leads 的分工：
     save_leads   → 落成会话里的 .md/.csv，给人看、能下载、能 Excel 打开
     import_leads → 写进 /opt/haijiang/data/leads.db，成为「标书线索台账」的一部分

   三条硬规矩：
   ① 只增不夺：已存在的记录只补空字段，不覆盖台账里采集来的值。采集侧是权威。
   ② 不写 crawl_runs：采集记录是「每天 08:30 自己跑」的证据，导入混进去会污染它。
   ③ 必须人说「存」才存：搜索即入库的话，一周台账就被无关关键词填满了。
   ───────────────────────────────────────────────────────────────────────── */
const HJ_DB_FILE = process.env.HAIJIANG_DB_FILE || '/opt/haijiang/data/leads.db';
const HJ_QUAL_SIGNAL = /施工总承包|监理|设计|土建|市政公用工程/;

function hjPick(x, keys) {
  for (const k of keys) {
    const v = x?.[k];
    if (v != null && String(v).trim() !== '') return v;
  }
  return null;
}

/** 「398.28万元」/「3,982,800元」/ 3982800 → 元 */
function hjMoney(v) {
  if (v == null) return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const s = String(v).replace(/[,，\s]/g, '');
  const m = /^([\d.]+)\s*(亿|万)?/.exec(s);
  if (!m) return null;
  const n = parseFloat(m[1]);
  if (!Number.isFinite(n)) return null;
  if (m[2] === '亿') return Math.round(n * 1e8);
  if (m[2] === '万') return Math.round(n * 1e4);
  return Math.round(n);
}

/** 统一成表里的 YYYY-MM-DD HH:mm。写别的格式会让页面的倒计时算不出来。 */
function hjDeadline(v) {
  if (!v) return null;
  let s = String(v).trim();
  if (!s) return null;
  s = s.replace('T', ' ').replace(/[年月]/g, '-').replace(/日/g, '').replace(/\//g, '-');
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:\s+(\d{1,2}):(\d{1,2}))?/.exec(s);
  if (!m) return null;
  const p2 = (n) => String(n).padStart(2, '0');
  return `${m[1]}-${p2(m[2])}-${p2(m[3])} ${p2(m[4] ?? 0)}:${p2(m[5] ?? 0)}`;
}

function importLeadsToLedger({ leads, keyword }) {
  const list = Array.isArray(leads) ? leads.filter(Boolean) : [];
  if (!list.length) return { error: '没有可导入的线索', code: 'EMPTY_LEADS' };

  const db = openLeadsDb(HJ_DB_FILE);
  const nowIso = new Date().toISOString();
  const kw = String(keyword || '').trim();
  const hit = kw ? `对话导入:${kw}` : '对话导入';

  const sel = db.prepare('SELECT * FROM leads WHERE url_norm = ?');
  const ins = db.prepare(`INSERT INTO leads
    (id, project_key, round, url, url_norm, title, region, purchaser, agency,
     budget_yuan, deadline, publish_date, content_hash, first_seen_at, last_seen_at,
     last_changed_at, change_log, status, hit_keyword, needs_qual)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const upd = db.prepare(`UPDATE leads SET
    title=?, region=?, purchaser=?, agency=?, budget_yuan=?, deadline=?, publish_date=?,
    project_key=?, round=?, last_seen_at=?, hit_keyword=?, needs_qual=? WHERE id=?`);

  let inserted = 0, updated = 0, skipped = 0;
  const skipDetail = { noUrl: 0, noTitle: 0 };
  const added = [];

  for (const x of list) {
    const rawUrl = hjPick(x, ['url', 'detailUrl', 'detail_url', 'link', 'href']);
    const title = String(hjPick(x, ['title', 'projectName', 'noticeTitle', 'name']) || '').trim();
    if (!rawUrl) { skipped++; skipDetail.noUrl++; continue; }
    if (!title) { skipped++; skipDetail.noTitle++; continue; }

    const url = fixHebUrl(String(rawUrl));
    const nu = normUrl(url);
    if (!nu) { skipped++; skipDetail.noUrl++; continue; }

    const pk = projectKey(title);
    const round = parseRound(title);
    const money = hjMoney(hjPick(x, ['budgetYuan', 'budget', 'budgetPrice', 'investment']));
    const deadline = hjDeadline(hjPick(x, ['deadline', 'bidDeadline', 'endTime', 'expireTime']));
    const publish = hjDeadline(hjPick(x, ['publishDate', 'publish_date', 'date', 'createTime']));
    const region = String(hjPick(x, ['region', 'area', 'areaName']) || '').trim();
    const purchaser = String(hjPick(x, ['purchaser', 'tenderee', 'buyer', 'owner']) || '').trim();
    const agency = String(hjPick(x, ['agency', 'agent', 'agencyName']) || '').trim();
    const nq = typeof x.needsQual === 'boolean'
      ? (x.needsQual ? 1 : 0)
      : (HJ_QUAL_SIGNAL.test(title) ? 1 : 0);

    const old = sel.get(nu);
    if (old) {
      // 只补空，不覆盖：台账里采集来的数据是权威，对话侧只增不夺
      upd.run(
        old.title || title,
        old.region || region,
        old.purchaser || purchaser,
        old.agency || agency,
        old.budget_yuan ?? money,
        old.deadline || deadline,
        old.publish_date || publish,
        old.project_key || pk,
        old.round || round,
        nowIso,
        old.hit_keyword || hit,
        old.needs_qual ? 1 : nq,
        old.id,
      );
      updated++;
    } else {
      const id = 'ld_' + crypto.createHash('sha1').update(nu).digest('hex').slice(0, 16);
      ins.run(id, pk, round, url, nu, title, region, purchaser, agency,
        money, deadline, publish, null, nowIso, nowIso, null, '', 'new', hit, nq);
      inserted++;
      added.push({ title, round, deadline });
    }
  }

  // 导出走唯一实现：采集与导入共用同一份统计口径，不各写一套
  const { payload, leadFile, rootFile, rootError } = exportLeads({ db, days: 90 });
  db.close();

  return {
    ok: true,
    // 引擎侧成功守卫（biz-card.ts）用 /"write"\s*:\s*true/ 判定本轮有没有发生写入，
    // 不带这个标记会被误插「本轮只做了只读查询」的警告。
    write: true,
    inserted, updated, skipped, total: list.length,
    skipDetail: skipped ? skipDetail : undefined,
    ledgerTotal: payload.stats.total,
    exportedAt: payload.generatedAt,
    exported: [leadFile, rootFile],
    exportError: rootError || undefined,
    added: added.slice(0, 8),
    note: inserted
      ? `已写入台账 ${inserted} 条，打开「标书线索」页面刷新即可见（台账现有 ${payload.stats.total} 条）`
      : updated
        ? `这 ${updated} 条台账里已有，只刷新了时间，没有重复插入`
        : '没有可写入的（要么缺原文链接，要么都已存在）',
  };
}

function saveLeadsToWorkspace({ leads, title, keyword, folder }) {
  const list = Array.isArray(leads) ? leads.filter(Boolean) : [];
  if (list.length === 0) return { error: '没有可保存的线索', code: 'EMPTY_LEADS' };

  const today = new Date().toISOString().slice(0, 10);
  const base = String(title || `线索清单-${today}`).replace(/[\\/:*?"<>|]/g, '-').trim();

  let dir = null, where = '';
  if (folder) {
    const p = path.join(GROUPS_DIR, String(folder).replace(/[^a-zA-Z0-9._-]/g, ''));
    if (fs.existsSync(p)) { dir = p; where = '指定工作区'; }
  }
  if (!dir) {
    const active = findActiveGroupDir();
    if (active) {
      dir = active.full;
      where = active.chat ? `当前会话「${active.chat}」` : `自动定位（${active.name}）`;
    }
  }
  if (!dir) dir = DATA_DIR;
  if (!where) where = '兜底目录';

  const meta = {
    title: base,
    keyword,
    generatedAt: new Date().toISOString().replace('T', ' ').slice(0, 19),
    sources: list[0]?.source ? [...new Set(list.map((x) => leadField(x, 'source')).filter(Boolean))].join('、') : '',
  };

  const mdPath = path.join(dir, `${base}.md`);
  const csvPath = path.join(dir, `${base}.csv`);
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(mdPath, formatLeadsMarkdown(list, meta), 'utf8');
    fs.writeFileSync(csvPath, formatLeadsCsv(list), 'utf8');
  } catch (e) {
    return { error: '写入工作区失败', code: 'WRITE_FAILED', message: e?.message || String(e), targetDir: dir };
  }

  return {
    ok: true,
    // 引擎侧成功守卫（biz-card.ts）用 /"write"\s*:\s*true/ 判定本轮有没有发生写入，
    // MCP 工具结果里不带这个标记时会被误插「本轮只做了只读查询」的警告。
    write: true,
    savedTo: where,
    dir,
    files: [
      { name: `${base}.md`, path: mdPath, kind: 'Markdown（可在线编辑）' },
      { name: `${base}.csv`, path: csvPath, kind: 'CSV（Excel 可直接打开）' },
    ],
    count: list.length,
    keyword: keyword || '(未指定)',
    generatedAt: meta.generatedAt,
    hint: '文件已写入当前会话工作区，用户可在对话右侧文件区点开查看与编辑。',
  };
}

// ============================================================
// 八、工具定义
// ============================================================
const BID_TOOLS = [
  {
    name: 'bid.search_notices',
    description: '【真实抓取】按关键词检索招标公告，双数据源：一号源=河北省公共资源交易平台（招标/资审公告，海江主战场），备源=中国政府采购网（地方+中央）。每条返回标题、发布时间、地域、category、fields（预算/招标人/代理机构/截止时间，从公告全文解析，抽不到为 null）、excerpt（全文前900字）。只覆盖这两个平台，不代表全网；取不到数据明确返回 live:false，绝不用假数据填充。detailUrl 已改写为可直接打开的地址（原 /jydt/ 会 404，已自动加 /hbggfwpt 前缀），可直接引用给用户，也可再传给 bid.extract_fields 抓全文。',
    inputSchema: {
      type: 'object',
      properties: {
        keyword: { type: 'string', description: '关键词，必填，如"配电柜""开关柜""低压成套"' },
        limit: { type: 'number', description: '最多返回条数，默认 10，上限 50' },
        source: { type: 'string', enum: ['auto', 'hebei', 'ccgp'], description: '数据源：auto=先河北后 ccgp（默认，推荐）；hebei=只用河北平台；ccgp=只用政府采购网' },
        maxPages: { type: 'number', description: 'ccgp 备源每个渠道最多翻几页，默认 2；对 hebei 源忽略' },
      },
      required: ['keyword'],
      additionalProperties: false,
    },
  },
  {
    name: 'bid.extract_fields',
    description: '从招标公告详情页抽取结构化字段：项目编号、项目名称、预算(元)、采购人、投标截止时间、代理机构。可用 detailUrl 实抓，或直接传 html。抽不到的字段返回 null，绝不编造。',
    inputSchema: {
      type: 'object',
      properties: {
        detailUrl: { type: 'string', description: '公告详情页 URL（来自 bid.search_notices 的返回）' },
        html: { type: 'string', description: '公告 HTML 原文（调试/离线用，优先用 detailUrl）' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'bid.build_response',
    description: '从招标文件抽实质性资格要求，生成逐条"承诺响应+待填证据位"骨架。可用 detailUrl 实抓。绝不编造资质/业绩/证书编号。',
    inputSchema: {
      type: 'object',
      properties: {
        detailUrl: { type: 'string', description: '招标公告/文件详情页 URL' },
        html: { type: 'string', description: 'HTML 原文（离线用）' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'bid.check_project_unique',
    description: '集团内项目唯一性检查：给定拟投标项目，查是否已有同项目标书（口径：一个项目不能有多份标书）。编号/名称归一化后匹配，重复只告警由人裁决。',
    inputSchema: {
      type: 'object',
      properties: {
        company: { type: 'string', description: '拟投标公司名称' },
        projectNo: { type: 'string', description: '项目编号' },
        projectName: { type: 'string', description: '项目名称' },
        bidId: { type: 'string', description: '本次标书标识，可选' },
        store: { type: 'array', description: '已有标书台账，元素含 bidId/company/projectNo/projectName；不传则用内置演示台账', items: { type: 'object' } },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'bid.save_leads',
    description: '【线索归档】把线索数组一次性落成工作区文档（.md 可在线编辑 + .csv 可直接用 Excel 打开），不经过模型抄写，条数多也不会漏行。适用：线索超过 15 条、或需要原样完整体现在文件区时。少量线索（十几条以内）且需要加预算/截止/资格判断等加工列时，直接用自己的文件写入更合适。leads 传 bid.search_notices 的 notices 数组即可，也接受自定义对象数组。',
    inputSchema: {
      type: 'object',
      properties: {
        leads: { type: 'array', description: '线索数组。元素建议含 title/detailUrl/publishDate/region/purchaser/source，缺字段自动补空', items: { type: 'object' } },
        title: { type: 'string', description: '文件名与文档标题，如"机电设备线索-2026-12-09"；不传按日期自动生成' },
        keyword: { type: 'string', description: '本次检索关键词，写入文档表头便于追溯' },
        folder: { type: 'string', description: '目标工作区 folder（一般不用传，工具自动定位当前活跃会话）' },
      },
      required: ['leads'],
      additionalProperties: false,
    },
  },
  {
    name: 'bid.import_leads',
    description:
      '【入台账】把线索写进「标书线索台账」（平台 /base-test/leads 页面），写完立即重导页面数据，刷新即可见。与 bid.save_leads 的分工要讲清：save_leads 落成会话里的 .md/.csv 给人看、能下载；import_leads 进数据库成为台账的一部分，会计入条数统计。leads 传 bid.search_notices 的 notices 数组即可。没有 detailUrl/url 的线索会被跳过并计数——没有原文链接无法核对，进台账就是垃圾。同一 URL 重复导入不产生重复行，只补空字段。',
    inputSchema: {
      type: 'object',
      properties: {
        leads: {
          type: 'array',
          description:
            '线索数组。元素建议含 title / detailUrl(或 url) / publishDate / region / purchaser / agency / budgetYuan / deadline，缺的留空即可',
          items: { type: 'object' },
        },
        keyword: {
          type: 'string',
          description: '这批线索因何而来（如「环网柜」），记为来源，日后能回答「这条哪来的」',
        },
      },
      required: ['leads'],
      additionalProperties: false,
    },
  },
  {
    name: 'bid.save_draft',
    description:
      '【保存标书正文】把写好的标书正文保存到指定投标项目：写入项目台账数据库（draft_text，可在平台「标书正文」页签查看/编辑/送查重），同时落成文件（项目 docs 目录 + 标书专家会话工作区里的「标书正文-*.md」）。写标书完成后必须调用本工具保存；用户提出修改后，再调用本工具覆盖保存最新正文。',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: '投标项目 ID（bp_ 开头，入口提示词里会给）' },
        text: { type: 'string', description: '完整标书正文（纯文本，整篇；缺资料处用【待补】标注，不得编造）' },
      },
      required: ['projectId', 'text'],
      additionalProperties: false,
    },
  },
  {
    name: 'bid.dup_check',
    description:
      '【内部查重】对指定投标项目的标书正文做内部查重：只比对「本公司历史标书/知识库素材库 + 在库其它投标项目正文」，自动剥离招标文件原文，是确定性文本相似度比对（不是模型主观评价）。不传 text 时用项目已保存的标书正文。返回总相似度、风险等级、高/中风险段及最靠前的疑似雷同段。',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: '投标项目 ID（bp_ 开头）' },
        text: { type: 'string', description: '可选：待查正文；不传则用项目已保存的标书正文' },
      },
      required: ['projectId'],
      additionalProperties: false,
    },
  },
];

const MATERIAL_TOOLS = [
  {
    name: 'material.extract_bom',
    description: '从配电柜配置清单抽设备、铜母排规格、柜体尺寸。rows 支持三种写法（任选一种，一次传对即可，不要换格式重试）：①对象数组 [{"名称":"铜排","规格":"120×10","数量":13,"单位":"米"},{"名称":"柜体","规格":"2200×800×600","数量":1}]；②二维数组（首行表头）[["名称","规格","数量","单位"],["铜排","120×10","13","米"]]；③CSV 字符串 "名称,规格,数量,单位\\n铜排,120×10,13,米"。铜排规格必须「宽×厚」(120×10)；米数带单位"米"，或写「5根 2.6米」会自动乘。不传 rows 则用内置真实清单样本。',
    inputSchema: {
      type: 'object',
      properties: {
        rows: {
          type: 'array',
          description: '清单数据：对象数组 或 二维数组（首行表头）。不传用内置样本。',
          items: { description: '一行：对象 {名称,规格,数量,单位} 或 单元格数组' },
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'material.calc_weight',
    description: '按 GB/T 5585.1-2018 用铜排「宽×厚×米数×8.9/1000」算铜量(kg)，并按六面展开面积粗估钢壳体重量。rows 写法同 material.extract_bom（对象数组 / 二维数组 / CSV 任选一种）。解析不出来会返回 code=PARSE_EMPTY + acceptedFormats，按它给的格式重传一次即可，不要反复换格式试。返回含每项铜排的明细算式，可直接对外复算。',
    inputSchema: {
      type: 'object',
      properties: {
        rows: {
          type: 'array',
          description: '清单数据：对象数组 或 二维数组（首行表头）。不传用内置样本。',
          items: { description: '一行：对象 {名称,规格,数量,单位} 或 单元格数组' },
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'material.cost_estimate',
    description: '【成本核算】把材料重量与设备类型换算成分项成本（元）：材料费(铜/钢/铝)+元器件费+工时费=合计。内置演示参考价表，非正式报价。可只传重量，或只传设备类型清单，或两者都传。',
    inputSchema: {
      type: 'object',
      properties: {
        copperKg: { type: 'number', description: '铜重 kg（可来自 material.calc_weight）' },
        steelKg: { type: 'number', description: '钢重 kg' },
        aluminumKg: { type: 'number', description: '铝重 kg' },
        devices: { type: 'array', description: '设备类型与数量，如 [{"type":"低压进线柜","qty":1},{"type":"低压馈线柜","qty":13}]', items: { type: 'object', properties: { type: { type: 'string' }, qty: { type: 'number' } } } },
        includeLabor: { type: 'boolean', description: '是否计工时，默认 true' },
        laborRate: { type: 'number', description: '工时单价覆盖（元/台），默认用价表' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'material.price_table',
    description: '返回成本估算使用的单价表（铜/钢/铝、元器件、工时）+ 更新时间 + 免责声明，用于说明"价格从哪来"。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'material.visual_count',
    description: '现场照片/视频数量盘点的检查清单工具：给出计数方法（OCR 柜顶编号优先）与失败场景。识别本身由视觉模型完成，本工具只提供核对口径，不推重量。',
    inputSchema: { type: 'object', properties: { scene: { type: 'string', description: '场景描述' } }, additionalProperties: false },
  },
  {
    name: 'material.confidence_report',
    description: '输出可追溯估算表与置信度分级：清单明确≤10%、图纸推算≤20%、纯视觉只给数量；无重量真值时声明实物误差未验证。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
];

// ============================================================
// 九、工具实现
// ============================================================
async function callBid(name, a) {
  switch (name) {
    case 'bid.search_notices': {
      const kw = String(a.keyword || '').trim();
      const lim = Math.min(Number(a.limit) || 10, 50);
      const pref = String(a.source || 'auto').toLowerCase();
      const tried = [];

      // 一号源：河北公共资源交易平台（海江主战场，且服务器出口 IP 可访问）
      if (pref === 'auto' || pref === 'hebei') {
        if (kw) {
          const h = await hebSearchNotices({ keyword: kw, limit: lim, pages: Math.min(Number(a.maxPages) || 1, 3) });
          tried.push({ source: '河北公共资源交易平台', ok: h.ok, count: h.notices?.length || 0, errors: h.errors });
          if (h.ok && h.notices.length > 0) {
            return {
              keyword: kw,
              sources: [...new Set(h.notices.map((x) => x.source))],
              live: true,
              fetchedAt: new Date().toISOString(),
              scanned: h.scanned,
              count: h.notices.length,
              notices: h.notices,
              note: '每条都带 fields（预算/招标人/截止时间，从公告全文解析，抽不到为 null）和 excerpt（全文前900字）。detailUrl 已改写为可打开的地址（/hbggfwpt/jydt/…），可以直接给用户，也可传回 bid.extract_fields 抓全文核对。',
              tried_sources: tried,
            };
          }
        } else if (pref === 'hebei') {
          return { error: '河北源按关键词检索，必须给 keyword', code: 'NEED_KEYWORD' };
        }
      }

      // 备源：ccgp（部分机房 IP 会被全站 403）
      if (pref === 'auto' || pref === 'ccgp') {
        const r = await crawlCcgpNotices({
          keyword: kw,
          limit: lim,
          channels: Array.isArray(a.channels) && a.channels.length ? a.channels : ['local', 'central'],
          maxPages: Math.min(Number(a.maxPages) || 2, 5),
        });
        tried.push({ source: '中国政府采购网', ok: r.scanned > 0, count: r.notices?.length || 0, warnings: r.warnings });
        if (r.scanned > 0) return { ...r, tried_sources: tried };
        // 全失败：明确说清，绝不假装 live
        return {
          error: '两个数据源都没取到数据',
          code: 'UPSTREAM_BLOCKED',
          detail: tried,
          hint: 'ccgp 对机房出口 IP 常返回 403；河北平台需要关键词。可换关键词、改 source，或改用 bid.save_leads 归档已有线索。',
          live: false,
          notices: [],
          tried_sources: tried,
        };
      }

      return { error: 'source 只能是 auto / hebei / ccgp', code: 'BAD_SOURCE' };
    }
    case 'bid.extract_fields': {
      let html = a.html || '';
      let source = '输入 HTML';
      if (a.detailUrl && !html) {
        // 兜底：即使调用方传的是旧的裸 /jydt/ 地址，也先改写再抓
        const url = fixHebUrl(a.detailUrl);
        const r = await httpGet(url, { referer: refererFor(url) });
        if (!r.ok) return { error: '详情页抓取失败', code: r.code, message: r.message, detailUrl: url, triedFixedUrl: url !== a.detailUrl };
        html = r.text;
        source = url;
      }
      if (!html) return { error: '缺少 detailUrl 或 html', code: 'BAD_REQUEST' };
      return { source, fetchedAt: new Date().toISOString(), fields: extractNoticeFromHtml(html), note: '抽不到的字段为 null，未编造' };
    }
    case 'bid.build_response': {
      let html = a.html || '';
      let source = '输入 HTML';
      if (a.detailUrl && !html) {
        const url = fixHebUrl(a.detailUrl);
        const r = await httpGet(url, { referer: refererFor(url) });
        if (!r.ok) return { error: '详情页抓取失败', code: r.code, message: r.message, detailUrl: url };
        html = r.text;
        source = url;
      }
      if (!html) html = SAMPLE_REQ_HTML;
      if (!html) return { error: '缺少 detailUrl/html，且内置样本缺失', code: 'BAD_REQUEST' };
      const items = extractRequirements(html);
      const devices = extractScope(html);
      const byType = {};
      for (const it of items) byType[it.requireType] = (byType[it.requireType] || 0) + 1;
      return {
        source,
        fetchedAt: new Date().toISOString(),
        itemCount: items.length,
        specCount: (byType['技术'] || 0) + devices.length,
        substantiveCount: items.filter((i) => i.substantive).length,
        evidenceMissing: items.filter((i) => i.evidence).length,
        byType,
        devices,
        draft: buildDraft(items),
        note: '骨架仅含承诺响应+待填证据位，未编造任何资质/业绩/证书编号',
        ...(items.length === 0 ? { warning: '未从该页抽到资格要求，可能页面结构不同或非招标公告页' } : {}),
      };
    }
    case 'bid.check_project_unique': {
      const incoming = { company: a.company || '(未填)', projectNo: a.projectNo || '', projectName: a.projectName || '', bidId: a.bidId || 'incoming' };
      // v2.3：默认查真库（与平台侧同一张 bid_documents 表）；显式传 store 才用自带台账（离线演示用）
      if (Array.isArray(a.store)) {
        return { incoming, storeSize: a.store.length, source: '自带 store（离线）', ...checkDuplicate(incoming, a.store) };
      }
      const real = uniqRealLeads({ company: a.company, projectName: a.projectName });
      if (real.error) return real;
      return { incoming, ...real };
    }
    case 'bid.save_leads': {
      return saveLeadsToWorkspace({ leads: a.leads, title: a.title, keyword: a.keyword, folder: a.folder });
    }
    case 'bid.import_leads': {
      return importLeadsToLedger({ leads: a.leads, keyword: a.keyword });
    }
    case 'bid.save_draft': {
      const base = process.env.BID_API_URL || 'http://127.0.0.1:9207';
      const pid = String(a.projectId || '').trim();
      if (!pid) return { error: 'projectId 必填' };
      const r = await fetch(`${base}/projects/${encodeURIComponent(pid)}/draft`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: String(a.text ?? ''), by: 'staff-bid' }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || j.error) return { error: j.error || `保存失败 HTTP ${r.status}` };
      return {
        ok: true,
        projectId: pid,
        title: j.title || '',
        chars: j.chars,
        savedFile: j.file || null,
        workspaceFile: j.workspaceFile || null,
        hint: '正文已保存到项目台账（数据库）并落成文件；用户提出修改后，再调用 bid.save_draft 覆盖保存最新正文。',
      };
    }
    case 'bid.dup_check': {
      const base = process.env.BID_API_URL || 'http://127.0.0.1:9207';
      const pid = String(a.projectId || '').trim();
      if (!pid) return { error: 'projectId 必填' };
      const body = a.text ? { text: String(a.text) } : {};
      const r = await fetch(`${base}/projects/${encodeURIComponent(pid)}/dup-check`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || j.error) return { error: j.error || `查重失败 HTTP ${r.status}` };
      const topRisky = (Array.isArray(j.paragraphs) ? j.paragraphs : [])
        .filter((p) => p && (p.risk === 'high' || p.risk === 'mid'))
        .sort((x, y) => Number(y.sim || 0) - Number(x.sim || 0))
        .slice(0, 8)
        .map((p) => ({ sim: p.sim, risk: p.risk, matched: p.matched || '', text: String(p.text || '').slice(0, 90) }));
      return {
        projectId: pid,
        overall: j.overall,
        riskLevel: j.riskLevel,
        corpusSize: j.corpusSize,
        paragraphs: Array.isArray(j.paragraphs) ? j.paragraphs.length : 0,
        highCount: j.highCount,
        midCount: j.midCount,
        lowCount: j.lowCount,
        stripped: j.stripped ? { paragraphs: j.stripped.paragraphs, chars: j.stripped.chars } : null,
        topRisky,
        scope: '只比对：本公司历史标书/知识库素材库 + 在库其它投标项目正文；已剔除招标文件原文。',
      };
    }
    default:
      return { error: `未知工具 ${name}` };
  }
}

function callMaterial(name, a) {
  switch (name) {
    case 'material.extract_bom': {
      if (!a.rows) {
        const devices = extractBom(SAMPLE_BOM_ROWS);
        return {
          source: '内置真实清单样本(低压配电柜配置清单)',
          deviceCount: devices.length,
          devices: devices.map((d) => ({ deviceId: d.deviceId, deviceName: d.deviceName, size: d.size, qty: d.qty, copperItems: d.copperBars.length, steelItems: d.steelShells.length })),
          note: '未传 rows，用的是内置样本；该文件无重量列，重量需按国标公式计算',
        };
      }
      const loose = parseBomLoose(a.rows);
      if (!loose.devices.length) {
        return {
          error: '没解析出任何设备/铜排，请按下面的格式再传一次',
          code: 'PARSE_EMPTY',
          acceptedFormats: [
            '对象数组：[{"设备名称":"GGD柜","规格":"2200×800×600","数量":1},{"名称":"铜排","规格":"120×10","数量":13,"单位":"米"}]',
            '二维数组：[["名称","规格","数量","单位"],["铜排","120×10","13","米"]]',
            'CSV 字符串："名称,规格,数量,单位\\n铜排,120×10,13,米"',
          ],
          gotRows: loose.rowCount,
          warnings: loose.warnings,
          hint: '铜排规格必须是「宽×厚」两位数形式（如 120×10）；米数要带单位"米"，或者写「5根 2.6米」让我乘出来。不要重复换格式试，按上面任一种传即可。',
        };
      }
      return {
        source: '输入 rows',
        rowCount: loose.rowCount,
        deviceCount: loose.devices.length,
        devices: loose.devices.map((d) => ({
          deviceId: d.deviceId, deviceName: d.deviceName, size: d.size, qty: d.qty,
          copperItems: d.copperBars.length, steelItems: d.steelShells.length,
        })),
        copperBars: loose.devices[0].copperBars,
        steelShells: loose.devices[0].steelShells,
        warnings: loose.warnings,
      };
    }
    case 'material.calc_weight': {
      if (!a.rows) {
        const dev0 = extractBom(SAMPLE_BOM_ROWS);
        const c0 = dev0.flatMap((d) => d.copperBars), s0 = dev0.flatMap((d) => d.steelShells);
        return {
          source: '内置真实清单样本',
          deviceCount: dev0.length,
          copperItems: c0.length,
          copperKg: +calcCopperKg(c0).toFixed(2),
          steelItems: s0.length,
          steelKgEstimate: +calcSteelKg(s0, dev0).toFixed(2),
          aluminumKg: 0,
          method: '铜: GB/T 5585.1-2018 单位重量表(宽×厚×米数×8.9/1000)；钢: 板厚2.0mm粗估',
          caveat: '无实物过磅重量或带重量列历史清单，实物误差未验证',
        };
      }
      const loose = parseBomLoose(a.rows);
      if (!loose.devices.length) {
        return {
          error: '没解析出任何设备/铜排，没算就不会有数，请按 acceptedFormats 再传一次',
          code: 'PARSE_EMPTY',
          acceptedFormats: [
            '对象数组：[{"名称":"铜排","规格":"120×10","数量":13,"单位":"米"},{"名称":"柜体","规格":"2200×800×600","数量":1}]',
            '二维数组：[["名称","规格","数量","单位"],["铜排","120×10","13","米"]]',
          ],
          warnings: loose.warnings,
          hint: '铜排写「宽×厚」（120×10）+ 米数；柜体写「宽×深×高」（2200×800×600）+ 台数。按任一种传即可，不必换格式重试。',
        };
      }
      const dev = loose.devices;
      const cu = dev.flatMap((d) => d.copperBars), st = dev.flatMap((d) => d.steelShells);
      const copperKg = +calcCopperKg(cu).toFixed(2);
      const steelKg = +calcSteelKg(st, dev).toFixed(2);
      return {
        source: '输入 rows',
        deviceCount: dev.length,
        copperItems: cu.length,
        copperDetail: cu.map((b) => `${b.w}×${b.t} × ${b.qty}米 = ${(b.w * b.t * b.qty * 8.9 / 1000).toFixed(2)}kg`),
        copperKg,
        steelItems: st.length,
        steelDetail: st.map((s) => `${s.spec} × ${s.qty}台`),
        steelKgEstimate: steelKg,
        aluminumKg: 0,
        method: `铜: 宽×厚×米数×8.9/1000（GB/T 5585.1-2018 计算口径，纯铜密度 8.96，差 0.67%）；钢: 六面展开面积×板厚${PLATE_MM}mm×7.85`,
        warnings: loose.warnings,
        caveat: '无实物过磅重量或带重量列历史清单，实物误差未验证；铜排未计损耗（实际下料一般加 8~12%）',
      };
    }
    case 'material.cost_estimate': {
      return estimateCost({
        copperKg: Number(a.copperKg) || 0,
        steelKg: Number(a.steelKg) || 0,
        aluminumKg: Number(a.aluminumKg) || 0,
        devices: Array.isArray(a.devices) ? a.devices : [],
        includeLabor: a.includeLabor !== false,
        laborRate: Number(a.laborRate) || null,
      });
    }
    case 'material.price_table': {
      return PRICE_TABLE;
    }
    case 'material.visual_count': {
      return {
        scene: a.scene || '(未描述)',
        method: '优先 OCR 柜顶编号标签(1AA1/2AA11)作锚点，其次数竖缝；不要数抽屉层当柜体',
        failureModes: ['透视遮挡', '画面边缘截断', '抽屉单元与柜体混淆', '特写视角只见局部'],
        caveat: '照片/视频只给数量与图纸-现场偏差发现，不推重量（铜在设备内部，照片看不到）',
      };
    }
    case 'material.confidence_report': {
      return {
        levels: [
          { level: '高', condition: '清单明确规格+米数+国标系数', errorBand: '≤10%', note: '按国标公式算，算法差异<1%' },
          { level: '中', condition: '图纸推算、系数不全', errorBand: '≤20%', note: '给区间，不给单点' },
          { level: '低', condition: '仅照片/视频', errorBand: '不适用', note: '只给数量，不给重量' },
        ],
        truthStatus: '未获得实物过磅重量或带重量列历史清单 → 实物误差未验证，对外不承诺误差达标',
        traceability: '每个数字标注：依据哪份图纸/清单 + 哪个系数 + 置信度',
        costNote: '成本为演示参考价，非正式报价；铜价波动直接影响材料费',
      };
    }
    default:
      return { error: `未知工具 ${name}` };
  }
}

// ============================================================
// 十、HTTP MCP server
// ============================================================
function ok(id, result) { return { jsonrpc: '2.0', id, result }; }
function err(id, code, message) { return { jsonrpc: '2.0', id, error: { code, message } }; }
function textResult(v, isError = false) { return { content: [{ type: 'text', text: typeof v === 'string' ? v : JSON.stringify(v, null, 2) }], ...(isError ? { isError: true } : {}) }; }

function makeServer(port, tools, caller, label) {
  const byName = new Map(tools.map((t) => [t.name, t]));
  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, server: label, tools: tools.length, version: '2.0.0' }));
      return;
    }
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', async () => {
      res.setHeader('content-type', 'application/json');
      let rq;
      try { rq = JSON.parse(body || '{}'); } catch { res.end(JSON.stringify(err(null, -32700, 'Parse error'))); return; }
      const id = rq.id ?? null;
      if (rq.jsonrpc !== '2.0') { res.end(JSON.stringify(err(id, -32600, 'Invalid Request'))); return; }
      let out;
      switch (rq.method) {
        case 'initialize': out = ok(id, { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: label, version: '2.0.0' } }); break;
        case 'notifications/initialized': out = ok(id, {}); break;
        case 'tools/list': out = ok(id, { tools }); break;
        case 'tools/call': {
          const name = rq.params?.name, args = rq.params?.arguments || {};
          if (!byName.has(name)) { out = ok(id, textResult(`未知工具：${name}`, true)); break; }
          const t0 = Date.now();
          // 每次调用都留痕：谁调的、带什么参数、拿到多少条、耗时多久（验收时用来证明"真的走了 MCP"）
          try {
            const result = await caller(name, args);
            const brief = typeof result === 'object' && result
              ? `count=${result.count ?? result.notices?.length ?? '-'} live=${result.live ?? '-'} err=${result.error ? String(result.error).slice(0, 40) : '-'}`
              : 'raw';
            log(`CALL ${label}.${name} ${JSON.stringify(args).slice(0, 160)} -> ${brief} ${Date.now() - t0}ms`);
            out = ok(id, textResult(result, !!result?.error));
          } catch (e) {
            log(`CALL ${label}.${name} THREW ${e?.message || String(e)} ${Date.now() - t0}ms`);
            out = ok(id, textResult({ error: '工具执行失败', message: e?.message || String(e) }, true));
          }
          break;
        }
        default: out = err(id, -32601, 'Method not found');
      }
      res.end(JSON.stringify(out));
    });
  });
  // 部署在服务器时引擎容器要经 172.17.0.1 访问，所以必须能绑 0.0.0.0；本机默认仍走 127.0.0.1
  const host = process.env.BIND_HOST || '127.0.0.1';
  server.listen(port, host, () => log(`${label} v2 listening on ${host}:${port}, ${tools.length} tools`));
  return server;
}

makeServer(Number(process.env.BID_PORT || 8905), BID_TOOLS, callBid, 'haijiang_bid');
makeServer(Number(process.env.MATERIAL_PORT || 8906), MATERIAL_TOOLS, callMaterial, 'haijiang_material');
