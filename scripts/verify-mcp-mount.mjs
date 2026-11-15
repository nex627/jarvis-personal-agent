/**
 * 31 号 A 节验收：main 会话挂载 zx-mcp-kb-tools (8792) 的只读验证。
 *
 *   node scripts/verify-mcp-mount.mjs
 *
 * 只验证「配置写对 + 宿主/容器内都能 initialize + tools/list」。
 * 按 19 §四 硬边界：挂载验证 ≠ 放行工具执行链，本脚本不调用任何业务工具。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const root = process.cwd();
const settingsPath = path.join(root, 'data/sessions/main/.claude/settings.json');
// 备份由 enable-mcp-mount.mjs 按时间戳生成，不写死文件名（换机器也能跑）。
const backupFiles = fs.readdirSync(path.dirname(settingsPath))
  .filter((f) => f.startsWith('settings.json.bak-'))
  .sort();
const backupPath = backupFiles.length
  ? path.join(path.dirname(settingsPath), backupFiles[backupFiles.length - 1])
  : '';
const URL = 'http://host.docker.internal:8792/mcp';
const EXPECTED_TOOLS = ['kb_scope', 'kb_search'];
const FORBIDDEN_PORTS = [8790, 8791, 8793];

let pass = 0, failCount = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('  ✅ ' + name); }
  else { failCount++; console.log('  ❌ ' + name + (extra ? ' — ' + extra : '')); }
};

const HEADERS = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };

function parsePayload(text) {
  const payload = text.startsWith('event:') || text.includes('\ndata:')
    ? (text.match(/data:\s*(\{[\s\S]*?\})\s*(?:\n|$)/) || [])[1] || text
    : text;
  try {
    const j = JSON.parse(payload);
    return j.result?.tools?.map((t) => t.name) || [];
  } catch {
    const m = payload.match(/"tools"\s*:\s*\[([\s\S]*?)\]/);
    return m ? [...m[1].matchAll(/"name"\s*:\s*"([^"]+)"/g)].map((x) => x[1]) : [];
  }
}

async function listTools(base) {
  const init = await fetch(base, {
    method: 'POST', headers: HEADERS,
    body: JSON.stringify({
      jsonrpc: '2.0', id: 1, method: 'initialize',
      params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'weave-mount-check', version: '1' } },
    }),
  });
  const sid = init.headers.get('mcp-session-id') || '';
  await init.text();
  if (!sid) return { status: init.status, tools: [] };
  const r2 = await fetch(base, {
    method: 'POST', headers: { ...HEADERS, 'Mcp-Session-Id': sid },
    body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
  });
  return { status: r2.status, tools: parsePayload(await r2.text()) };
}

/** 在 engine 容器内跑同一段探测，确认容器网络里 URL 真的可达。 */
function listToolsInEngine() {
  const code = `
    const u=${JSON.stringify(URL)};
    const H={'Content-Type':'application/json',Accept:'application/json, text/event-stream'};
    (async()=>{try{
      const a=await fetch(u,{method:'POST',headers:H,body:JSON.stringify({jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2024-11-05',capabilities:{},clientInfo:{name:'chk',version:'1'}}})});
      const sid=a.headers.get('mcp-session-id')||''; await a.text();
      if(!sid){console.log(JSON.stringify({status:a.status,tools:[]}));return}
      const b=await fetch(u,{method:'POST',headers:{...H,'Mcp-Session-Id':sid},body:JSON.stringify({jsonrpc:'2.0',id:2,method:'tools/list',params:{}})});
      const t=await b.text();
      const p=t.includes('data:')?(t.match(/data:\\s*(\\{[\\s\\S]*?\\})\\s*(?:\\n|$)/)||[])[1]||t:t;
      let tools=[];try{tools=(JSON.parse(p).result?.tools||[]).map(x=>x.name)}catch{}
      console.log(JSON.stringify({status:b.status,tools}));
    }catch(e){console.log(JSON.stringify({status:0,tools:[],error:e.message}))}})();
  `;
  const r = spawnSync('docker', ['exec', 'sanshi-engine', 'node', '-e', code], { encoding: 'utf8' });
  if (r.status !== 0) return { status: 0, tools: [], error: (r.stderr || '').slice(-200) };
  try { return JSON.parse((r.stdout || '').trim().split('\n').pop()); }
  catch { return { status: 0, tools: [], error: (r.stdout || '').slice(-200) }; }
}

(async () => {
  console.log('\n[1] 配置结构（31 号 A 节）');
  let settings = {};
  try { settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8')); }
  catch (e) { console.error('读不到 settings.json：' + e.message); process.exit(1); }
  const servers = settings.mcpServers || {};
  const keys = Object.keys(servers);
  check('mcpServers 恰好挂了一个服务', keys.length === 1, keys.join(','));
  check('挂的是 zx-kb-tools', keys[0] === 'zx-kb-tools', keys[0]);
  const s = servers['zx-kb-tools'] || {};
  check("type='http'（对齐 SDK McpHttpServerConfig）", s.type === 'http', String(s.type));
  check('url 用 host.docker.internal', s.url === URL, String(s.url));
  check('未挂 8790/8791/8793 三个服务',
    FORBIDDEN_PORTS.every((p) => !JSON.stringify(servers).includes(':' + p)));
  check('原有 env 四条开关保留', Object.keys(settings.env || {}).length >= 4);
  check('回滚备份存在', backupFiles.length > 0, backupFiles.join(','));
  check('备份里没有该 MCP 项（可一键回退）',
    !!backupPath && !Object.prototype.hasOwnProperty.call(
      JSON.parse(fs.readFileSync(backupPath, 'utf8')).mcpServers || {}, 'zx-kb-tools'));

  console.log('\n[2] 宿主侧 8792 tools/list');
  try {
    const r = await listTools('http://127.0.0.1:8792/mcp');
    check('initialize + tools/list 成功', r.status === 200 && r.tools.length > 0,
      `status=${r.status} tools=${r.tools.join(',')}`);
    check('含 kb_scope / kb_search', EXPECTED_TOOLS.every((t) => r.tools.includes(t)), r.tools.join(','));
    check('只暴露只读工具（无写操作名）',
      r.tools.every((t) => !/create|update|delete|write|push/i.test(t)), r.tools.join(','));
  } catch (e) { check('宿主 8792 可达', false, e.message); }

  console.log('\n[3] engine 容器内 tools/list（容器网络）');
  const inEng = listToolsInEngine();
  check('容器内 initialize + tools/list 成功', inEng.status === 200 && inEng.tools.length > 0,
    `status=${inEng.status} tools=${(inEng.tools || []).join(',')} ${inEng.error || ''}`);
  check('容器内也能列到两个 kb 工具',
    EXPECTED_TOOLS.every((t) => (inEng.tools || []).includes(t)), (inEng.tools || []).join(','));

  console.log('\n[4] 不退化');
  for (const [name, url] of [
    ['8787 base-server', 'http://127.0.0.1:8787/dev/whoami'],
    ['3001 engine', 'http://127.0.0.1:3001/api/auth/status'],
  ]) {
    try { const r = await fetch(url); check(name + ' 仍 200', r.status === 200, String(r.status)); }
    catch (e) { check(name + ' 仍 200', false, e.message); }
  }

  console.log(`\n结果：${pass} 通过 / ${failCount} 失败`);
  console.log('注意：挂载验证 ≠ 放行工具执行链（19 §四 硬边界仍未解除）。');
  process.exit(failCount ? 1 : 0);
})();
