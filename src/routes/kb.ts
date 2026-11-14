// 知识库代理路由 — 前端知识库页面的数据源。
//
// kb-web（容器 kb-web，端口 8765）持有鉴权 key；浏览器不直接访问，
// 由本路由服务端携带 key 转发。key 只在服务端读取（KB_KEYS_CONF），
// 任何响应都不回传 key。原知识库存储逻辑零改动。

import { Hono } from 'hono';
import { readFile } from 'node:fs/promises';
import { authMiddleware } from '../middleware/auth.js';
import { logger } from '../logger.js';
import type { AuthUser } from '../types.js';
import type { Variables } from '../web-context.js';

const KB_BASE = process.env.KB_SERVICE_URL || 'http://127.0.0.1:8765';
const KB_KEYS_CONF =
  process.env.KB_KEYS_CONF ||
  '/root/happyclaw/kb-service/knowledge_base/kb_keys.conf';

let cachedKey: { key: string; at: number } | null = null;
const KEY_TTL_MS = 60_000;

/** 读取 FULL key（服务端缓存 60s；读取失败降级为匿名请求） */
async function getFullKey(): Promise<string | null> {
  if (cachedKey && Date.now() - cachedKey.at < KEY_TTL_MS) return cachedKey.key;
  try {
    const text = await readFile(KB_KEYS_CONF, 'utf-8');
    const line =
      text
        .split('\n')
        .find((l) => l.trim().startsWith('FULL=') && l.trim().length > 5) || '';
    const key = line.trim().slice(5).split(',')[0].trim();
    if (key) {
      cachedKey = { key, at: Date.now() };
      return key;
    }
  } catch (err) {
    logger.warn({ err }, 'read kb keys conf failed, fallback anonymous');
  }
  return null;
}

async function kbFetch(
  path: string,
  init?: RequestInit & { timeoutMs?: number },
): Promise<Response> {
  const key = await getFullKey();
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...(key ? { Authorization: `Bearer ${key}` } : {}),
  };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), init?.timeoutMs ?? 15_000);
  try {
    return await fetch(`${KB_BASE}${path}`, {
      ...init,
      headers: { ...headers, ...(init?.headers as Record<string, string>) },
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

const kb = new Hono<{ Variables: Variables }>();
kb.use('*', authMiddleware);

// 库统计（公开口径：文档数 / 业务线分布）
kb.get('/stats', async (c) => {
  try {
    const res = await kbFetch('/api/stats');
    const data = (await res.json()) as Record<string, unknown>;
    return c.json(data);
  } catch (err) {
    logger.error({ err }, 'kb stats proxy failed');
    return c.json({ ok: false, error: '知识库服务暂不可用' }, 502);
  }
});

// 文档列表（支持 filename / business_line 过滤与分页参数透传）
kb.get('/documents', async (c) => {
  const q = c.req.query();
  const params = new URLSearchParams();
  if (q.filename) params.set('filename', q.filename);
  if (q.business_line) params.set('business_line', q.business_line);
  if (q.cred) params.set('cred', q.cred);
  const qs = params.toString();
  try {
    const res = await kbFetch(`/api/list${qs ? `?${qs}` : ''}`);
    const data = (await res.json()) as Record<string, unknown>;
    return c.json(data);
  } catch (err) {
    logger.error({ err }, 'kb list proxy failed');
    return c.json({ ok: false, error: '知识库服务暂不可用' }, 502);
  }
});

// 检索（q 必填；top_k / business_line 等透传，默认 json 格式）
kb.get('/search', async (c) => {
  const q = (c.req.query('q') || '').trim();
  if (!q) return c.json({ ok: false, error: '缺少检索关键词' }, 400);
  const params = new URLSearchParams({ q, fmt: 'json' });
  for (const k of ['top_k', 'max_per_doc', 'min_score', 'business_line', 'tag', 'filename']) {
    const v = c.req.query(k);
    if (v) params.set(k, v);
  }
  try {
    const res = await kbFetch(`/api/ask?${params.toString()}`, {
      timeoutMs: 20_000,
    });
    const data = (await res.json()) as Record<string, unknown>;
    return c.json(data);
  } catch (err) {
    logger.error({ err }, 'kb search proxy failed');
    return c.json({ ok: false, error: '检索超时，请稍后再试' }, 502);
  }
});

// 文档详情片段（管理视角，读取原文 chunk）
kb.get('/doc', async (c) => {
  const user = c.get('user') as AuthUser;
  if (user.role !== 'admin') {
    return c.json({ error: '仅管理员可查看文档原文' }, 403);
  }
  const id = c.req.query('id') || '';
  if (!id) return c.json({ error: '缺少文档 id' }, 400);
  try {
    const res = await kbFetch(
      `/api/doc?${new URLSearchParams({ id })}`,
      { timeoutMs: 15_000 },
    );
    const text = await res.text();
    return c.body(text, 200, { 'Content-Type': 'application/json' });
  } catch (err) {
    logger.error({ err }, 'kb doc proxy failed');
    return c.json({ ok: false, error: '知识库服务暂不可用' }, 502);
  }
});

export default kb;
