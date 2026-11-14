// 脱离终端的 dev 服务宿主：双击或后台跑，窗口关闭不影响（detached + unref）
import { spawn } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';

const ROOT = path.resolve(import.meta.dirname, '..');
const LOG = path.join(ROOT, '..', 'dev-server.log');
const out = fs.openSync(LOG, 'a');
const child = spawn(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'src/index.ts'], {
  cwd: ROOT,
  env: { ...process.env, WEB_PORT: '3210', CREDITS_ENABLED: 'true', MULTISEAT_ENABLED: 'true', ADMIN_HOST_ONLY_MODE: 'true' },
  detached: true,
  stdio: ['ignore', out, out],
});
child.unref();
console.log('detached PID:', child.pid, '| log:', LOG);
