// 数字员工 AI 头像批量生成 — 启动端点（admin）。
//
// 不走定时任务 script 通道：scriptTimeout 全局默认 60s（schema 上限 10min），
// 覆盖不了 26 人串行 ≈ 35min 的批量时长。这里以 detached 子进程直接拉起
// bin/batch.mjs（孤儿进程，主服务重启不影响），进度原子写主工作区
// batch-progress.json，前端经文件下载 API 轮询展示（数字员工中心 + 驾驶舱）。
// 守卫：进度文件 status=running 且 10 分钟内有更新（每完成一人重写一次，
// 单人最长 2×120s 超时重试 + 8s 间隔 ≈ 4.2min < 10min）视为仍在跑，
// 拒绝重复启动；超时无心跳视为进程已死，允许重新拉起。

import { Hono } from 'hono';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { logger } from '../logger.js';
import { authMiddleware, adminRoleMiddleware } from '../middleware/auth.js';
import type { Variables } from '../web-context.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BATCH_SCRIPT = path.resolve(
  __dirname,
  '../../mcp-servers/qwen-image-mcp/bin/batch.mjs',
);
const ASSETS_ROOT = path.resolve(
  __dirname,
  '../../data/groups/main/assets/qwen-image',
);
const PROGRESS_PATH = path.join(ASSETS_ROOT, 'batch-progress.json');
const LOG_PATH = path.join(ASSETS_ROOT, 'batch.log');

const HEARTBEAT_STALE_MS = 10 * 60 * 1000;

interface BatchProgressShape {
  status?: string;
  batch_id?: string;
}

function isBatchAlive(): boolean {
  try {
    const prog: BatchProgressShape = JSON.parse(
      fs.readFileSync(PROGRESS_PATH, 'utf8'),
    );
    if (prog.status !== 'running') return false;
    const stat = fs.statSync(PROGRESS_PATH);
    return Date.now() - stat.mtimeMs < HEARTBEAT_STALE_MS;
  } catch {
    return false;
  }
}

const avatarBatch = new Hono<{ Variables: Variables }>();
avatarBatch.use('*', authMiddleware, adminRoleMiddleware);

avatarBatch.post('/start', async (c) => {
  if (!fs.existsSync(BATCH_SCRIPT)) {
    return c.json({ error: '批量脚本不存在，请联系管理员检查部署' }, 500);
  }
  if (isBatchAlive()) {
    return c.json(
      { error: '批量生成正在进行中，请等待完成后再启动', alreadyRunning: true },
      409,
    );
  }

  // limit：正整数 → 只跑前 N 人（mini 验证）；"2,5" → 指定 id；缺省全量 26 人
  let arg = '';
  const body = await c.req.json().catch(() => ({}) as Record<string, unknown>);
  const limit = (body as Record<string, unknown>)?.limit;
  if (typeof limit === 'number' && Number.isInteger(limit) && limit > 0) {
    arg = String(limit);
  } else if (typeof limit === 'string' && /^\d+(,\d+)*$/.test(limit)) {
    arg = limit;
  }

  fs.mkdirSync(ASSETS_ROOT, { recursive: true });
  const out = fs.openSync(LOG_PATH, 'a');
  const child = spawn(
    process.execPath,
    [BATCH_SCRIPT, ...(arg ? [arg] : [])],
    {
      cwd: ASSETS_ROOT,
      detached: true,
      stdio: ['ignore', out, out],
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        LANG: process.env.LANG || 'en_US.UTF-8',
        TZ: process.env.TZ || 'Asia/Shanghai',
        ...(process.env.QWEN_IMAGE_DEMO
          ? { QWEN_IMAGE_DEMO: process.env.QWEN_IMAGE_DEMO }
          : {}),
      },
    },
  );
  child.unref();
  fs.closeSync(out);
  logger.info({ pid: child.pid, scope: arg || 'all' }, 'avatar batch started');
  return c.json({
    started: true,
    pid: child.pid,
    log: 'assets/qwen-image/batch.log',
  });
});

// 便捷状态端点：进度文件原样返回（前端常规走文件下载 API 轮询，这里留作运维 curl）
avatarBatch.get('/status', (c) => {
  try {
    const prog = JSON.parse(fs.readFileSync(PROGRESS_PATH, 'utf8'));
    return c.json(prog);
  } catch {
    return c.json({ status: 'none' });
  }
});

export default avatarBatch;
