// 可靠重启脚本：先杀掉占用 3210 的旧进程，再拉起 dev 宿主，并轮询健康检查。
//
// 为什么需要它：scripts/dev-server.mjs 用 detached + unref 启动子进程，
// 计划任务的 Stop/Start 只会结束宿主父进程，**真正的 node 服务会一直活着**，
// 于是新代码（尤其是 dist/ 编译产物）永远不生效——表现为「改了没效果」。
// 用法：node scripts/restart-server.mjs
//
// 注意：在 WorkBuddy 沙箱/自动化命令里运行时，脚本 spawn 出的 detached 子进程
// 可能随命令结束被回收（表现为启动成功后又连不上）。那种环境请改为：
//   ① 先按端口杀掉旧进程（本脚本前半段可复用）
//   ② 再用计划任务启动：Start-ScheduledTask -TaskName SanshiDevServer（任务独立于 shell 存活）
import { execSync, spawn } from 'node:child_process';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const PORT = Number(process.env.WEB_PORT || 3210);

function pidsOnPort(port) {
  try {
    const out = execSync('netstat -ano', { encoding: 'utf8' });
    const pids = new Set();
    for (const line of out.split(/\r?\n/)) {
      if (!line.includes(`:${port}`) || !line.includes('LISTENING')) continue;
      const parts = line.trim().split(/\s+/);
      const pid = parts[parts.length - 1];
      if (/^\d+$/.test(pid) && pid !== '0') pids.add(pid);
    }
    return [...pids];
  } catch {
    return [];
  }
}

const before = pidsOnPort(PORT);
for (const pid of before) {
  try {
    execSync(`taskkill /PID ${pid} /F`, { stdio: 'ignore' });
    console.log(`killed old server pid=${pid}`);
  } catch {
    console.log(`failed to kill pid=${pid} (may already be gone)`);
  }
}
if (before.length === 0) console.log('no listener on port, starting fresh');

const child = spawn(process.execPath, ['scripts/dev-server.mjs'], {
  cwd: ROOT,
  detached: true,
  stdio: 'ignore',
});
child.unref();
console.log('spawned dev-server host, waiting for health…');

const deadline = Date.now() + 90_000;
let ok = false;
while (Date.now() < deadline) {
  try {
    const res = await fetch(`http://127.0.0.1:${PORT}/api/health`).catch(() => null);
    if (res && res.ok) {
      ok = true;
      break;
    }
  } catch {
    /* 还没起来 */
  }
  await new Promise((r) => setTimeout(r, 1500));
}

const after = pidsOnPort(PORT);
console.log(ok ? `✅ healthy on :${PORT} (pid=${after.join(',') || '?'})` : `❌ health check timeout on :${PORT}`);
process.exit(ok ? 0 : 1);
