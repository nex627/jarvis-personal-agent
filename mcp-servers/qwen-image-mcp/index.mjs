#!/usr/bin/env node
/**
 * qwen-image-mcp — Sanshi-Claw 数字员工头像生成 MCP 服务（stdio）
 * 实现全部在 core.mjs（与批量脚本 bin/batch.mjs 共享）。
 * 对外仅暴露 agent_generate_avatar；成功后写入 pending「待领取」标记。
 */
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import {
  isDemoMode, readCreds, RATE_LIMIT_PER_MIN, generateOne,
} from './core.mjs';
const MAX_COUNT = 2;

function structuredError(toolCallId, err) {
  const payload = {
    type: 'qwen_image_alert',
    tool: 'agent_generate_avatar',
    call_id: toolCallId,
    code: err.code || 'UNKNOWN',
    message: String(err.message || err).slice(0, 500),
    at: new Date().toISOString(),
  };
  console.error(JSON.stringify(payload)); // MCP stderr → 主进程日志
  pushAlert(payload);
  return { ok: false, error: { code: payload.code, message: payload.message, retried: Boolean(err.retried) } };
}

async function pushAlert(payload) {
  const url = process.env.HAPPYCLAW_WS_ALERT_URL;
  if (!url) return;
  try {
    const { WebSocket } = await import('ws').catch(() => ({}));
    if (!WebSocket) return;
    const ws = new WebSocket(url);
    const timer = setTimeout(() => ws.terminate(), 3_000);
    ws.on('open', () => { ws.send(JSON.stringify(payload)); ws.close(); clearTimeout(timer); });
    ws.on('error', () => clearTimeout(timer));
    ws.on('close', () => clearTimeout(timer));
  } catch { /* 告警链路失败不影响主流程 */ }
}

async function generateAvatar(args, toolCallId) {
  const agentName = String(args.agent_name || '').trim();
  const dept = String(args.dept || '').trim();
  const rawStyleRef = args.style_ref_asset_id;
  const styleRefAssetId =
    rawStyleRef == null || rawStyleRef === '' || rawStyleRef === 'null' || rawStyleRef === 'None'
      ? null : String(rawStyleRef);
  const countRaw = Number(args.count ?? 1);

  if (!agentName) return structuredError(toolCallId, { code: 'INVALID_PARAM', message: 'agent_name is required' });
  if (!Number.isInteger(countRaw) || countRaw < 1 || countRaw > MAX_COUNT) {
    return structuredError(toolCallId, { code: 'INVALID_PARAM', message: `count must be integer in [1, ${MAX_COUNT}]` });
  }

  // 模拟演示模式：占位资产，禁止外呼
  if (isDemoMode()) {
    const assets = Array.from({ length: countRaw }, (_, i) => ({
      asset_id: `qimg_demo_${Date.now()}_${Math.random().toString(16).slice(2, 10)}`,
      demo: true,
      note: '模拟演示占位资产，未调用外部 API',
      agent_name: agentName, dept, style_locked: Boolean(styleRefAssetId), variant: i + 1,
    }));
    return { ok: true, demo: true, model: 'qwen-image-3.0-pro', assets };
  }

  const assets = [];
  for (let variant = 1; variant <= countRaw; variant++) {
    const r = await generateOne({ agentName, dept, styleRefAssetId, variant });
    if (!r.ok) return structuredError(toolCallId, { ...r.error, retried: true });
    assets.push({ asset_id: r.asset.asset_id, file_path: r.asset.file_path, variant });
  }
  return {
    ok: true, demo: false, model: 'qwen-image-3.0-pro',
    style_locked: Boolean(styleRefAssetId),
    note: '图片已写入资产库并标记待领取；引用 file_path（相对工作区）即可在聊天中以 Markdown 图片展示',
    assets,
  };
}

const server = new Server(
  { name: 'qwen-image-mcp', version: '1.1.0' },
  { capabilities: { tools: {} } },
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: 'agent_generate_avatar',
      description:
        '为数字员工生成真人商务照片头像（qwen-image-3.0-pro）。全员统一真人照片风格：秘书用更正式高级的职场秘书写实模板，其他岗位按部门差异化真人企业员工照（五官清晰、职业着装、干净背景、企业员工照质感）；传入 style_ref_asset_id 可锁定画风。count 最大 2。' +
        '重要约束：只允许引用返回的 asset_id / file_path（相对工作区路径，可用 Markdown 图片语法 ![](file_path) 展示）；' +
        '严禁把任何外部临时 URL（如 OSS/阿里云下载链接）写入回复或用于其他工具调用；不需要对生成结果做视觉自检。',
      inputSchema: {
        type: 'object',
        properties: {
          agent_name: { type: 'string', description: '数字员工名称（如：秘书、市场部专员小播）' },
          dept: { type: 'string', description: '所属部门（如：财务部、市场部、总调度中枢）' },
          style_ref_asset_id: { type: ['string', 'null'], description: '参考图资产ID（可选）：锁定画风' },
          count: { type: 'integer', description: '生成数量，1-2，默认 1' },
        },
        required: ['agent_name', 'dept'],
      },
    },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;
  if (name !== 'agent_generate_avatar') {
    return { content: [{ type: 'text', text: JSON.stringify({ ok: false, error: { code: 'UNKNOWN_TOOL', message: name } }) }], isError: true };
  }
  const result = await generateAvatar(args || {}, `call_${Date.now()}`);
  return { content: [{ type: 'text', text: JSON.stringify(result) }], isError: result.ok === false };
});

const transport = new StdioServerTransport();
await server.connect(transport);
console.error(`[qwen-image-mcp] v1.1.0 started, demo=${isDemoMode()}, async=${readCreds().async}, ratelimit=${RATE_LIMIT_PER_MIN}/min`);
