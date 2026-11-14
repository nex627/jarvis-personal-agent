// HC-OWN ──────────────────────────────────────────────────────────────────
// 经营看板代理：/api/odoo-dash/* → ai-odoo-tools(:8802)
//
// 为什么需要这一层：
//   101 的原方案靠 SaaS 网关把 `/odoo/api/odoo/*` 反代到看板服务。
//   外贸版**没有网关**，前端只能同源直连引擎 ⇒ 由引擎做这跳转发。
//   （见 docs/12 §7.2 的结论：外贸版无网关 ⇒ dashFetch 改走 /api/odoo-dash/*）
//
// 设计：
//   - 只读 GET 直通；写方法一律 405（看板是聚合展示，不需要写）
//   - 透传 Cookie：看板服务按会话判断租户
//   - 注入 X-HC-ERP-DB：告诉 8802 用哪个库（外贸版单库，固定 erp_waimao）
//   - 上游不可达时返回 503 + 可读原因，前端据此展示「未开通」态而不是白屏
// ──────────────────────────────────────────────────────────────────────────

import { Hono } from 'hono';
import { authMiddleware } from '../middleware/auth.js';
import type { Variables } from '../web-context.js';
import { logger } from '../logger.js';

const DASH_BASE = (
  process.env.ODOO_DASH_URL || 'http://127.0.0.1:8802'
).replace(/\/+$/, '');
const DASH_DB = process.env.ODOO_DASH_DB || process.env.ODOO_DB || 'erp_waimao';

const odooDash = new Hono<{ Variables: Variables }>();
odooDash.use('*', authMiddleware);

odooDash.all('/*', async (c) => {
  const method = c.req.method.toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') {
    return c.json({ error: '看板为只读接口' }, 405);
  }

  // 去掉 /api/odoo-dash 前缀，拼到上游
  const url = new URL(c.req.url);
  const sub = url.pathname.replace(/^\/api\/odoo-dash\/?/, '');
  const target = `${DASH_BASE}/${sub}${url.search}`;

  const headers: Record<string, string> = {
    Accept: 'application/json',
    'X-HC-ERP-DB': DASH_DB,
  };
  const cookie = c.req.header('cookie');
  if (cookie) headers.Cookie = cookie;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const res = await fetch(target, { method, headers, signal: controller.signal });
    const body = await res.text();
    return new Response(body, {
      status: res.status,
      headers: {
        'Content-Type': res.headers.get('content-type') || 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    });
  } catch (err) {
    const aborted = (err as Error)?.name === 'AbortError';
    logger.warn({ err, target }, '[odoo-dash] 上游不可达');
    return c.json(
      {
        error: aborted ? '看板服务响应超时' : '看板服务不可达',
        hint: `请确认 ${DASH_BASE} 已启动（systemctl status waimao-ai-odoo-tools）`,
      },
      503,
    );
  } finally {
    clearTimeout(timer);
  }
});

export default odooDash;
