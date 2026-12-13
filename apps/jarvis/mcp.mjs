/**
 * 贾维斯 · MCP 端点实现（docs/242 §2）
 *
 * 零依赖：只用 Node 内置 crypto；不 import 底座源码、不 import 引擎源码。
 * 身份来自平台反代注入的 x-sanshi-* 头 + HMAC 时间签名；
 * 直连应用端口（8904）没有有效签名 → 401，无法绕过组织门禁。
 *
 * 工具清单在 tools/list 恰好 2 个（CR-021 §S2）；
 * get_date_info 仅作为 tools/call 的兼容别名，不进清单。
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { allRows } from './data-store.mjs';

// 222 的坑：不能做模块常量。ESM import 求值早于 server.mjs 解析 .env，
// 常量会永远拿到默认值。延迟到调用时读。
const appSecret = () => String(process.env.APP_TOOL_SECRET || 'dev-app-tool-secret');

/** 验平台反代注入的头，返回 { orgId, userId, appId } 或 null。 */
export function verifyPlatformHeaders(headers, now = Date.now()) {
  const h = (key) => {
    const v = headers?.[key];
    return Array.isArray(v) ? v[0] : v;
  };
  const orgId = h('x-sanshi-org-id');
  const userId = h('x-sanshi-user-id');
  const appId = h('x-sanshi-app-id');
  const ts = Number(h('x-sanshi-ts'));
  const sig = h('x-sanshi-sig');
  if (!orgId || !userId || !appId || !ts || !sig) return null;
  if (!Number.isFinite(ts) || Math.abs(now - ts) > 5 * 60 * 1000) return null;
  const expect = createHmac('sha256', appSecret())
    .update(`${orgId}|${userId}|${appId}|${ts}`)
    .digest('base64url');
  const given = String(sig);
  if (given.length !== expect.length) return null;
  if (!timingSafeEqual(Buffer.from(given), Buffer.from(expect))) return null;
  return { orgId, userId, appId };
}

// ── 工具清单：必须与 CR-021 §S2 逐字一致 ──────────────────────────────────
export const TOOLS = [
  {
    name: 'query',
    description: '查询当前用户的记录、目标、待办与长期记忆并聚合。当用户问"怎么样""多少""几次""趋势""最近记了什么"时调用。what 留空返回最近记录。',
    inputSchema: {
      type: 'object',
      properties: {
        what: { type: 'string', description: '查询关键词（如"卧推""支出""睡眠"）；留空返回最近 10 条记录' },
        condition: { type: 'string', description: '查询条件（如"本周""最近一个月"）' },
        aggregate: {
          type: 'string',
          enum: ['summary', 'trend', 'count', 'sum', 'avg'],
          description: '聚合方式：summary 摘要 / trend 趋势 / count 计数 / sum 求和 / avg 平均',
        },
      },
      required: ['condition'],
      additionalProperties: false,
    },
  },
  {
    name: 'getDateInfo',
    description: '获取当前日期、时间、星期与时间戳。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
];

/** 兼容原仓库 snake_case 调用；不进 tools/list。 */
const CALL_ALIASES = Object.freeze({ get_date_info: 'getDateInfo' });
const TOOL_BY_NAME = new Map(TOOLS.map((t) => [t.name, t]));

function ok(id, result) { return { jsonrpc: '2.0', id, result }; }
function err(id, code, message) { return { jsonrpc: '2.0', id, error: { code, message } }; }
function textResult(text, isError = false) {
  return { content: [{ type: 'text', text }], ...(isError ? { isError: true } : {}) };
}

/**
 * 处理一条 JSON-RPC 请求。
 * @param {object} req  { jsonrpc, id, method, params }
 * @param {object} ctx  { orgId, userId, appId }
 */
export function handleMcpRpc(req, ctx) {
  const id = req?.id ?? null;
  if (req?.jsonrpc !== '2.0') return err(id, -32600, 'Invalid Request');

  switch (req.method) {
    case 'initialize':
      return ok(id, {
        protocolVersion: '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'jarvis', version: '1.0.0' },
      });
    case 'notifications/initialized':
      return ok(id, {});
    case 'tools/list':
      return ok(id, { tools: TOOLS });
    case 'tools/call': {
      const rawName = String(req.params?.name || '');
      const name = CALL_ALIASES[rawName] || rawName;
      if (!TOOL_BY_NAME.has(name)) {
        return ok(id, textResult(`Tool "${rawName}" not found`, true));
      }
      try {
        return ok(id, callTool(name, req.params?.arguments || {}, ctx));
      } catch (e) {
        return ok(id, textResult(`工具执行失败：${e?.message || e}`, true));
      }
    }
    default:
      return err(id, -32601, `Method not found: ${req.method}`);
  }
}

function callTool(name, args, { orgId, userId }) {
  switch (name) {
    case 'getDateInfo':
      return dateInfoResult();
    case 'query':
      return queryResult(args, orgId, userId);
    default:
      return textResult(`Tool "${name}" not found`, true);
  }
}

function dateInfoResult() {
  const now = new Date();
  const weekdays = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
  const info = {
    date: now.toLocaleDateString('zh-CN'),
    time: now.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }),
    weekday: weekdays[now.getDay()],
    timestamp: now.getTime(),
  };
  const payload = {
    success: true,
    data: info,
    display: { type: 'text', content: `当前时间：${info.date} ${info.weekday} ${info.time}` },
  };
  return textResult(JSON.stringify(payload, null, 2));
}

// ── query：移植原仓库逻辑，数据源改为应用自有 records 表 ────────────────────

const TIME_WORDS = ['今天', '这周', '本周', '上周', '最近', '本月', '这个月', '今年'];

function parseCondition(condition) {
  const text = String(condition || '');
  let timeRange = '';
  // 先按长词优先命中，避免"最近一个月"被"最近"截断后天数取错
  for (const word of ['这个月', '最近', '这周', '本周', '上周', '今天', '本月', '今年']) {
    if (text.includes(word)) { timeRange = text; break; }
  }
  // 原仓库把整串 condition 当关键词，导致"最近7天 支出"因"最近7天"永远匹配不上而返回空。
  // 这里剔除时间片段，只留真正的关键词。
  const keywords = text
    .replace(/\d+\s*天|[Cc]?近\s*\d+\s*[天周月]|最近|这周|本周|上周|今天|这个月|本月|今年/g, '')
    .split(/[\s,，、]+/)
    .filter((w) => w.length > 1 && !TIME_WORDS.includes(w));
  return { timeRange, keywords };
}

function filterByCondition(rows, condition) {
  if (!condition) return rows;
  const { timeRange, keywords } = parseCondition(condition);
  let filtered = rows;
  if (timeRange) {
    const now = Date.now();
    const day = 24 * 60 * 60 * 1000;
    if (timeRange.includes('今天')) {
      const start = new Date().setHours(0, 0, 0, 0);
      filtered = filtered.filter((r) => r.created_at >= start);
    } else if (timeRange.includes('这周') || timeRange.includes('本周')) {
      filtered = filtered.filter((r) => r.created_at >= now - 7 * day);
    } else if (timeRange.includes('上周')) {
      filtered = filtered.filter((r) => r.created_at >= now - 14 * day && r.created_at < now - 7 * day);
    } else if (timeRange.includes('最近')) {
      const days = Number(timeRange.match(/(\d+)\s*天/)?.[1] || 7);
      filtered = filtered.filter((r) => r.created_at >= now - days * day);
    } else if (timeRange.includes('本月') || timeRange.includes('这个月')) {
      const d = new Date();
      filtered = filtered.filter((r) => r.created_at >= new Date(d.getFullYear(), d.getMonth(), 1).getTime());
    } else if (timeRange.includes('今年')) {
      const d = new Date();
      filtered = filtered.filter((r) => r.created_at >= new Date(d.getFullYear(), 0, 1).getTime());
    }
  }
  if (keywords.length) {
    filtered = filtered.filter((r) => {
      const text = `${r.content || ''} ${r.tags || ''}`.toLowerCase();
      return keywords.some((k) => text.includes(k.toLowerCase()));
    });
  }
  return filtered;
}

function extractAmount(row) {
  if (Number.isFinite(row.amount)) return row.amount;
  const content = String(row.content || '');
  const patterns = [
    /(\d+(?:\.\d+)?)\s*[元圆角分]/,
    /花了?\s*(\d+(?:\.\d+)?)/,
    /(\d+(?:\.\d+)?)\s*kg/i,
    /(\d+(?:\.\d+)?)\s*公里/,
    /(\d+(?:\.\d+)?)\s*小时/,
    /(\d+(?:\.\d+)?)\s*次/,
    /(\d+(?:\.\d+)?)\s*组/,
  ];
  for (const p of patterns) {
    const m = content.match(p);
    if (m) return Number(m[1]);
  }
  const m = content.match(/(\d+(?:\.\d+)?)/);
  return m ? Number(m[1]) : 0;
}

function brief(rows) {
  return rows.slice(0, 5).map((r, i) => {
    const date = new Date(r.created_at).toLocaleDateString('zh-CN');
    return `${i + 1}. ${r.content} (${date})`;
  }).join('\n');
}

/** docs/260 §4 + docs/261 S4：长期记忆/知识库 md 只读读取，文件不存在跳过。 */
function memoryHits(what) {
  const dir = path.join(String(process.env.DATA_DIR || 'data'), 'memory');
  const out = [];
  for (const [file, label] of [['long-term.md', '长期记忆'], ['wiki.md', '知识库']]) {
    let text = '';
    try { text = fs.readFileSync(path.join(dir, file), 'utf8'); } catch { continue; }
    const lines = text.split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#') && !l.startsWith('<!--') && !l.startsWith('---'))
      .filter((l) => l.toLowerCase().includes(what.toLowerCase()));
    for (const line of lines.slice(0, 5)) out.push(`[${label}] ${line}`);
  }
  return out;
}

/** docs/261 S4：目标/待办也纳入关键词匹配，结果分来源标注。 */
function otherHits(what, orgId, userId) {
  const lower = what.toLowerCase();
  const out = [];
  for (const [table, label] of [['goals', '目标'], ['tasks', '待办']]) {
    let rows = [];
    try { rows = allRows(table, orgId, userId); } catch { continue; }
    for (const r of rows.filter((r) =>
      `${r.title || ''} ${r.content || ''}`.toLowerCase().includes(lower)).slice(0, 5)) {
      out.push(`[${label}] ${r.title || r.content || ''}`);
    }
  }
  return out;
}

function queryResult(args, orgId, userId) {
  const what = String(args.what || '').trim();
  const condition = String(args.condition || '').trim();
  const aggregate = ['summary', 'trend', 'count', 'sum', 'avg'].includes(args.aggregate)
    ? args.aggregate : 'summary';

  // docs/261 §4 S4.1：what 留空 → 最近 10 条记录（不再抛「what 必填」）。
  if (!what) {
    const rows = allRows('records', orgId, userId)
      .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
      .slice(0, 10);
    const lines = rows.map((r, i) =>
      `${i + 1}. [${r.kind || '记录'}] ${r.content || ''} (${new Date(r.created_at).toLocaleDateString('zh-CN')})`);
    const recentText = `最近 ${rows.length} 条记录：\n` + (lines.join('\n') || '（暂无记录）');
    return textResult(JSON.stringify({
      success: true,
      data: { count: rows.length, records: rows },
      display: { type: 'text', content: recentText },
    }, null, 2));
  }

  const all = allRows('records', orgId, userId);
  const byCondition = filterByCondition(all, condition);
  const lowerWhat = what.toLowerCase();
  const matched = byCondition.filter((r) =>
    `${r.content || ''} ${r.tags || ''}`.toLowerCase().includes(lowerWhat));

  let data = {};
  let content = '';
  switch (aggregate) {
    case 'sum': {
      const total = matched.reduce((s, r) => s + extractAmount(r), 0);
      data = { sum: total, count: matched.length, records: matched };
      content = `找到 ${matched.length} 条关于"${what}"的记录，合计 ${total}。`
        + (matched.length ? '\n明细：\n' + brief(matched) : '');
      break;
    }
    case 'avg': {
      const values = matched.map(extractAmount).filter((v) => v > 0);
      const avg = values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0;
      data = { average: Number(avg.toFixed(2)), count: values.length, records: matched };
      content = `"${what}"的平均值：${avg.toFixed(2)}（${values.length} 条有效数据）。`
        + (matched.length ? '\n明细：\n' + brief(matched) : '');
      break;
    }
    case 'trend': {
      const asc = [...matched].sort((a, b) => a.created_at - b.created_at);
      data = { trend: asc, count: matched.length };
      content = matched.length < 2
        ? `"${what}"记录不足，无法分析趋势。\n${brief(asc)}`
        : `${what}的记录趋势（共 ${matched.length} 条）：\n` + brief(asc.slice(-5));
      break;
    }
    case 'summary':
    case 'count':
    default: {
      data = { count: matched.length, records: matched.slice(0, 10), truncated: matched.length > 10 };
      content = `找到 ${matched.length} 条关于"${what}"的记录`
        + (matched.length ? '：\n' + brief(matched) : '。');
      if (matched.length > 5) content += `\n...还有 ${matched.length - 5} 条记录`;
      break;
    }
  }

  // docs/261 §4 S4.2/4.3：目标/待办 + 长期记忆/知识库命中，附在结果末尾。
  const extras = [...otherHits(what, orgId, userId), ...memoryHits(what)];
  if (extras.length) {
    content += '\n其他来源：\n' + extras.join('\n');
    data.other = extras;
  }

  const payload = { success: true, data, display: { type: 'text', content } };
  return textResult(JSON.stringify(payload, null, 2));
}
