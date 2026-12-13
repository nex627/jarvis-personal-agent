/**
 * 221 S1：把 social-growth 的工具清单登记到平台（幂等）。
 *
 * 跑法：node scripts/seed-221-tools.mjs
 *
 * 清单来源 = docs/221 §3.1。每个工具的 inputSchema 必须与
 * 应用将来实现在 /mcp 的 tools/list 逐字一致（平台下发前做一致性探测）。
 */
import { ensureAppToolsTable, registerAppTool, listAppTools } from '../base-server/appTools.mjs';

ensureAppToolsTable();

const TOOLS = [
  {
    name: 'list_accounts',
    description: '列出当前组织在 Social Growth 中已配置的社媒账号，含平台、显示名、句柄和连接状态。不需要参数。',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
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
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
];

let fail = 0;
for (const t of TOOLS) {
  const r = registerAppTool('social-growth', t);
  console.log(`${r.ok ? 'OK  ' : 'FAIL'} ${t.name}${r.ok ? '' : ' — ' + r.error}`);
  if (!r.ok) fail += 1;
}
const listed = listAppTools('social-growth');
console.log(`\n平台登记完成：${listed.length} 个工具 — ${listed.map((t) => t.name).join(', ')}`);
process.exit(fail ? 1 : 0);
