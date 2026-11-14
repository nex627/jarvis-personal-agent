/**
 * 只读探测宿主上的 HTTP MCP server（initialize + tools/list），不改任何配置。
 *
 *   node scripts/probe-mcp.mjs
 *
 * 背景：[27](docs/weave/27-第一步核查报告.md) 说「MCP 通道为零」，
 * 那句话准确的含义是「**引擎的三个会话里 mcpServers 全为 {}**」，
 * 不等于「宿主上没有可用的 MCP server」。本脚本把这两件事分开：
 * 宿主服务是否活着（本脚本）／是否已挂进引擎会话（27 号查的 settings.json）。
 *
 * 硬边界不变：即使这里 tools/list 通了，只要引擎会话没挂，
 * 就不能写依赖 MCP 的工具执行链（[19 §四](docs/weave/19-待拍板清单.md)）。
 */
const TARGETS = [
  ['task', 8790],
  ['finance', 8791],
  ['kb', 8792],
  ['sobot', 8793],
];

const HEADERS = {
  'Content-Type': 'application/json',
  Accept: 'application/json, text/event-stream',
};

function parseTools(text) {
  // 兼容 JSON 与 SSE（data: {...}）两种响应
  const payload = text.startsWith('event:') || text.includes('\ndata:')
    ? (text.match(/data:\s*(\{[\s\S]*?\})\s*(?:\n|$)/) || [])[1] || text
    : text;
  try {
    const j = JSON.parse(payload);
    return (j.result?.tools || []).map((t) => t.name);
  } catch {
    const m = payload.match(/"tools"\s*:\s*\[([\s\S]*?)\]/);
    return m ? [...m[1].matchAll(/"name"\s*:\s*"([^"]+)"/g)].map((x) => x[1]) : [];
  }
}

(async () => {
  console.log('宿主 MCP server 只读探测（initialize → tools/list）\n');
  let alive = 0;
  for (const [name, port] of TARGETS) {
    const base = `http://127.0.0.1:${port}/mcp`;
    try {
      const init = await fetch(base, {
        method: 'POST', headers: HEADERS,
        body: JSON.stringify({
          jsonrpc: '2.0', id: 1, method: 'initialize',
          params: {
            protocolVersion: '2024-11-05', capabilities: {},
            clientInfo: { name: 'weave-probe', version: '1' },
          },
        }),
      });
      const sid = init.headers.get('mcp-session-id') || '';
      await init.text();
      if (!sid) {
        console.log(`  ✖ ${name}(:${port})  initialize=${init.status} 无 session id`);
        continue;
      }
      const r2 = await fetch(base, {
        method: 'POST',
        headers: { ...HEADERS, 'Mcp-Session-Id': sid },
        body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
      });
      const tools = parseTools(await r2.text());
      if (r2.ok && tools.length) {
        alive++;
        console.log(`  ✅ ${name}(:${port})  ${tools.length} tools: ${tools.join(', ')}`);
      } else {
        console.log(`  ⚠ ${name}(:${port})  tools/list=${r2.status}，没解析出工具`);
      }
    } catch (e) {
      console.log(`  ✖ ${name}(:${port})  ${e.message}`);
    }
  }
  console.log(`\n结果：${alive}/${TARGETS.length} 个 MCP server 可用。`);
  console.log('注意：这只说明「宿主服务活着」。是否已挂进引擎会话，要查');
  console.log("  docker exec sanshi-engine cat /app/data/sessions/main/.claude/settings.json");
  console.log('未挂之前不要写依赖 MCP 的执行链。');
})();
