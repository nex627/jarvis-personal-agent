/**
 * 幂等启用 `main` 会话的 8792 只读 kb MCP（31 号 A 节）。
 *
 * 为什么需要这个脚本：`data/` 整目录被 .gitignore 忽略，会话配置不会进仓库。
 * 换机器 / 重建 data 卷后，光看文档会说「已挂载」，实际却是空的 ——
 * 用这个脚本让配置变更可复现、可回滚。
 *
 *   node scripts/enable-mcp-mount.mjs             # 只写配置（幂等）
 *   node scripts/enable-mcp-mount.mjs --restart   # 写配置后重启 sanshi-engine
 *
 * 验证另跑：node scripts/verify-mcp-mount.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const settingsPath = path.join(process.cwd(), 'data/sessions/main/.claude/settings.json');
const KEY = 'zx-kb-tools';
const SERVER = { type: 'http', url: 'http://host.docker.internal:8792/mcp' };

if (!fs.existsSync(settingsPath)) {
  console.error('找不到会话配置：' + settingsPath);
  console.error('先启动一次 engine 让 data/sessions/main/.claude/ 生成，再跑本脚本。');
  process.exit(1);
}

const raw = fs.readFileSync(settingsPath, 'utf8');
let cfg;
try { cfg = JSON.parse(raw); }
catch (e) { console.error('settings.json 不是合法 JSON：' + e.message); process.exit(1); }

cfg.mcpServers = cfg.mcpServers || {};
const same = JSON.stringify(cfg.mcpServers[KEY] || {}) === JSON.stringify(SERVER);
if (same) {
  console.log(`已是目标配置，未改动：${KEY} → ${SERVER.url}`);
} else {
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  const backup = `${settingsPath}.bak-${stamp}`;
  fs.copyFileSync(settingsPath, backup);
  cfg.mcpServers[KEY] = SERVER;
  fs.writeFileSync(settingsPath, JSON.stringify(cfg, null, 2) + '\n');
  console.log(`已写入 ${KEY} → ${SERVER.url}`);
  console.log('备份：' + path.basename(backup));
}

if (process.argv.includes('--restart')) {
  console.log('重启 sanshi-engine …');
  const r = spawnSync('docker', ['compose', 'restart', 'sanshi-engine'], { stdio: 'inherit' });
  if (r.status !== 0) { console.error('重启失败'); process.exit(1); }
  console.log('已重启。请等待 healthy 后跑 verify-mcp-mount.mjs。');
} else {
  console.log('配置已就位；要让运行中的会话读到它，执行：node scripts/enable-mcp-mount.mjs --restart');
}
