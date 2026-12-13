/**
 * 社媒运营 · MCP 端点实现（docs/221 S4）
 *
 * 零依赖：只用 Node 内置 crypto。不 import 平台任何源码 —— 独立维护。
 * 身份来自平台反代注入的 x-sanshi-* 头 + HMAC 时间签名；
 * 直连应用端口（如 8903）没有签名 → 401，因此无法绕过组织门禁。
 *
 * 工具声明在平台 app_tools 表登记；这里只实现，不自描述来源。
 */
import { createHmac, timingSafeEqual, randomUUID } from 'node:crypto';

// 222：不能做成模块常量 —— ESM 的 import 求值早于 server.mjs 解析 .env，
// 常量会永远拿到默认值 'dev-app-tool-secret'（本地容器靠 env_file 注入 environ 掩盖了这个问题）。
// 延迟到调用时读取，测试服/systemd 与本地容器行为一致。
const appSecret = () => String(process.env.APP_TOOL_SECRET || 'dev-app-tool-secret');

/** 验平台反代注入的头，返回 { orgId, userId, appId } 或 null。 */
export function verifyPlatformHeaders(headers, now = Date.now()) {
  const orgId = headers['x-sanshi-org-id'];
  const userId = headers['x-sanshi-user-id'];
  const appId = headers['x-sanshi-app-id'];
  const ts = Number(headers['x-sanshi-ts']);
  const sig = headers['x-sanshi-sig'];
  if (!orgId || !userId || !appId || !ts || !sig) return null;
  if (Math.abs(now - ts) > 5 * 60 * 1000) return null;
  const expect = createHmac('sha256', appSecret()).update(`${orgId}|${userId}|${appId}|${ts}`).digest('base64url');
  if (String(sig).length !== expect.length) return null;
  if (!timingSafeEqual(Buffer.from(sig), Buffer.from(expect))) return null;
  return { orgId, userId, appId };
}

// ── 工具清单：必须与平台 app_tools 登记逐字一致 ────────────────────────────
export const TOOLS = [
  {
    name: 'list_accounts',
    description: '列出当前组织在 Social Growth 中已配置的社媒账号，含平台、显示名、句柄和连接状态。不需要参数。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'list_posts',
    description: '查询内容日历里的帖子。可按状态筛选：draft（草稿）、pending_approval（待审批）、approved（已通过）、queued（已排队）、published（已发布）、canceled（已取消）。',
    inputSchema: {
      type: 'object',
      properties: {
        status: {
          type: 'string',
          description: '按状态筛选；不传则返回全部',
          enum: ['draft', 'pending_approval', 'approved', 'queued', 'published', 'failed', 'canceled', 'awaiting_manual'],
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'create_post',
    description: '在 Social Growth 内容日历里新建一条内容草稿。新建后状态为 draft，不会自动发布。',
    inputSchema: {
      type: 'object',
      properties: {
        content: { type: 'string', description: '正文内容，必填' },
        hashtags: { type: 'string', description: '话题标签，空格或逗号分隔，可选' },
        language: { type: 'string', description: '语言代码，默认 en' },
        target_market: { type: 'string', description: '目标市场，可选' },
        account_id: { type: 'string', description: '关联账号 id，可选' },
        scheduled_at: { type: 'string', description: '计划发布时间（ISO 8601），可选' },
      },
      required: ['content'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_dashboard',
    description: '查看当前组织的内容数据概览：草稿、待审批、已排队、已发布、失败的帖子数量。不需要参数。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
];

const TOOL_BY_NAME = new Map(TOOLS.map((t) => [t.name, t]));

function ok(id, result) {
  return { jsonrpc: '2.0', id, result };
}
function err(id, code, message) {
  return { jsonrpc: '2.0', id, error: { code, message } };
}
function textResult(text, isError = false) {
  return { content: [{ type: 'text', text }], ...(isError ? { isError: true } : {}) };
}

/**
 * 处理一条 JSON-RPC 请求。
 * @param {object} req  { jsonrpc, id, method, params }
 * @param {object} ctx  { db, userId, POST_COLS, now, randomUUID, audit }
 */
export function handleMcpRpc(req, ctx) {
  const id = req?.id ?? null;
  if (req?.jsonrpc !== '2.0') return err(id, -32600, 'Invalid Request');

  switch (req.method) {
    case 'initialize':
      return ok(id, {
        protocolVersion: '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'social-growth', version: '1.0.0' },
      });

    case 'notifications/initialized':
      return ok(id, {});

    case 'tools/list':
      return ok(id, { tools: TOOLS });

    case 'tools/call': {
      const name = req.params?.name;
      const args = req.params?.arguments || {};
      const tool = TOOL_BY_NAME.get(name);
      if (!tool) return ok(id, textResult(`未知工具：${name}`, true));
      try {
        return ok(id, callTool(name, args, ctx));
      } catch (e) {
        return ok(id, textResult(`工具执行失败：${e?.message || e}`, true));
      }
    }

    default:
      return err(id, -32601, `Method not found: ${req.method}`);
  }
}

function callTool(name, args, { db, userId, POST_COLS, now }) {
  const uid = userId;
  switch (name) {
    case 'list_accounts': {
      const rows = db.prepare('SELECT * FROM social_accounts WHERE owner_user_id=? ORDER BY created_at DESC').all(uid);
      return textResult(JSON.stringify({
        accounts: rows.map((r) => ({
          id: r.id, platform: r.platform, display_name: r.display_name,
          handle: r.handle, status: r.status,
        })),
      }, null, 2));
    }
    case 'list_posts': {
      const status = String(args.status || '').trim();
      const rows = status
        ? db.prepare(`SELECT ${POST_COLS} FROM social_posts WHERE owner_user_id=? AND status=? ORDER BY COALESCE(scheduled_at,created_at) DESC LIMIT 500`).all(uid, status)
        : db.prepare(`SELECT ${POST_COLS} FROM social_posts WHERE owner_user_id=? ORDER BY COALESCE(scheduled_at,created_at) DESC LIMIT 500`).all(uid);
      return textResult(JSON.stringify({ posts: rows, total: rows.length }, null, 2));
    }
    case 'create_post': {
      const content = String(args.content || '').trim();
      if (!content) return textResult('参数校验失败：content 必填', true);
      const id = randomUUID();
      db.prepare(`INSERT INTO social_posts
        (id,owner_user_id,account_id,content,hashtags,language,target_market,source_kind,source_note,status,scheduled_at,created_by,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,'draft',?,?,?,?)`).run(
        id, uid, String(args.account_id || '').trim() || null, content,
        String(args.hashtags || '').trim() || null, String(args.language || 'en').trim() || 'en',
        String(args.target_market || '').trim() || null, 'mcp', '由工作台对话创建',
        String(args.scheduled_at || '').trim() || null, uid, now(), now(),
      );
      const row = db.prepare(`SELECT ${POST_COLS} FROM social_posts WHERE id=?`).get(id);
      return textResult(JSON.stringify({ created: true, post: row }, null, 2));
    }
    case 'get_dashboard': {
      const count = (st) => db.prepare('SELECT COUNT(*) n FROM social_posts WHERE owner_user_id=? AND status=?').get(uid, st).n;
      return textResult(JSON.stringify({
        totals: {
          draft: count('draft'), pending: count('pending_approval'), queued: count('queued'),
          published: count('published'), failed: count('failed'),
        },
      }, null, 2));
    }
    default:
      return textResult(`未知工具：${name}`, true);
  }
}
