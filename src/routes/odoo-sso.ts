/**
 * Odoo 免密跳转（WorkHub × Odoo 双身份三视图）
 *
 * 职责单一：给已登录的 WorkHub 用户签一张 60 秒有效的 Odoo 门票，
 * 前端拿到 URL 后 window.open 新窗口直达 Odoo 后台，用户看不到密码页。
 *
 * 契约（与 Odoo addon `workhub_brand` 的 /auth/workhub-ticket 一一对应）：
 *   GET <ODOO_BASE>/auth/workhub-ticket?user=<login>&ts=<unix秒>&sig=<hex>&next=<path>
 *   sig = HMAC-SHA256(WORKHUB_SSO_SECRET, "<login>|<ts>")，TTL 60s
 *
 * 安全边界：
 *   - 本端点必须登录态（authMiddleware），未登录一律 401；
 *   - 密钥只在本进程内使用，**永不**返回给前端；
 *   - next 只放行站内相对路径，防开放重定向。
 *
 * ⚠️ 上线前必改：换强随机 WORKHUB_SSO_SECRET（两侧同步）、强制 HTTPS、
 *    Odoo 侧加 nonce 防重放（当前 60s 内同票理论可重放一次，内网可接受）。
 */
import crypto from 'crypto';

import { Hono } from 'hono';

import { logger } from '../logger.js';
import { authMiddleware } from '../middleware/auth.js';
import type { AuthUser } from '../types.js';
import type { Variables } from '../web-context.js';

const odooSsoRoutes = new Hono<{ Variables: Variables }>();

const ODOO_BASE = (process.env.ODOO_BASE_URL || 'http://127.0.0.1:8069').replace(
  /\/+$/,
  '',
);

/**
 * 🔴 2026-10-31（D-046）：**服务端**访问 Odoo 的地址 ≠ **浏览器**访问 Odoo 的地址。
 *
 * `ODOO_BASE_URL` 是给引擎进程自己用的：容器里必须写 `http://host.docker.internal:8069`
 * （容器内的 127.0.0.1 是它自己）。但这个值一旦被拼进**返回给浏览器**的 URL，
 * 用户的电脑根本解析不了 `host.docker.internal` ⇒ 点「业务后台」直接
 * `HTTP ERROR 502`（实测：宿主机 ping 该域名直接"找不到主机"）。
 *
 * 所以另起一个**只用于拼接浏览器 URL** 的地址：
 *   - 本地：`http://127.0.0.1:8069`（compose 里注入，宿主机端口已映射）
 *   - 线上：不设 ⇒ 回落 `ODOO_BASE_URL`（线上那份是分叉版，返回相对路径 `/erp/...`）
 *
 * 不设时回落 `ODOO_BASE_URL`，保证单机直跑（无容器）时行为与改动前一致。
 *
 * ⚠️⚠️ 若要把**本文件**同步到线上，必须先确认 ODOO_BASE_URL 是什么：
 *   线上引擎是宿主进程，`127.0.0.1:8069` 对它是真的 Odoo，但对**用户浏览器**是
 *   用户自己的电脑 ⇒ 回落出来的 URL 一样打不开。线上要么显式设
 *   `ODOO_PUBLIC_BASE_URL=https://<租户域名>/erp`，要么沿用分叉版的相对路径方案。
 */
const ODOO_PUBLIC_BASE = (
  process.env.ODOO_PUBLIC_BASE_URL || ODOO_BASE
).replace(/\/+$/, '');

const SSO_SECRET =
  process.env.WORKHUB_SSO_SECRET || 'workhub-sso-dev-secret-2026';
const TICKET_TTL_SEC = parseInt(process.env.WORKHUB_SSO_TTL || '60', 10);
const DEFAULT_NEXT = '/web';

/**
 * WorkHub 账号 → Odoo login。
 *
 * 外贸版（waimao）单租户，账号形如 waimaoadmin / chief01 / doc01 / pur01 / salesa，
 * **没有** hc.* 前缀约定（那是三施 SaaS 租户的旧约定）。规则：
 *   - 用户名本身已是合法 login ⇒ 直接用（Odoo 侧存在即命中）
 *   - 其余一律用 admin，Odoo 的 SSO 控制器还会二次回落 admin，保证"按一下就进去"
 *
 * 不做「前缀强加」：那会让外贸版所有人都落到 admin，
 * 后续若要按岗位分权，应在 Odoo 建同名账号，本函数无需再改。
 */
function toOdooLogin(user: AuthUser): string {
  const name = (user.username || '').trim().toLowerCase();
  if (!name) return 'admin';
  return name;
}

/** 只接受站内相对路径；任何可疑输入一律回默认落地页。 */
function safeNext(raw: string | undefined): string {
  const v = (raw || '').trim();
  if (!v) return DEFAULT_NEXT;
  if (!v.startsWith('/') || v.startsWith('//')) return DEFAULT_NEXT;
  if (/[\r\n\\]/.test(v)) return DEFAULT_NEXT;
  return v;
}

odooSsoRoutes.get('/ticket', authMiddleware, (c) => {
  const user = c.get('user') as AuthUser;
  if (!user) return c.json({ error: 'Unauthorized' }, 401);

  const login = toOdooLogin(user);
  const ts = Math.floor(Date.now() / 1000);
  const sig = crypto
    .createHmac('sha256', SSO_SECRET)
    .update(`${login}|${ts}`)
    .digest('hex');
  const next = safeNext(c.req.query('next'));

  const url =
    `${ODOO_PUBLIC_BASE}/auth/workhub-ticket` +
    `?user=${encodeURIComponent(login)}` +
    `&ts=${ts}` +
    `&sig=${sig}` +
    `&next=${encodeURIComponent(next)}`;

  logger.info(
    { userId: user.id, login, next, odooPublicBase: ODOO_PUBLIC_BASE },
    '[odoo-sso] ticket issued',
  );

  return c.json({
    url,
    login,
    next,
    expiresIn: TICKET_TTL_SEC,
    odooBase: ODOO_BASE,
    /** 浏览器可直接访问的 Odoo 基址；前端降级跳转用它（不能用 odooBase，那是容器内地址）。 */
    publicBase: ODOO_PUBLIC_BASE,
  });
});

/**
 * 只读探活：给前端（管理页/自检）确认两侧配置是否对齐，不泄漏密钥。
 */
odooSsoRoutes.get('/status', authMiddleware, (c) => {
  return c.json({
    odooBase: ODOO_BASE,
    /** 浏览器视角地址（与 odooBase 不同时说明走了容器/反代；前端降级跳转用它）。 */
    publicBase: ODOO_PUBLIC_BASE,
    ttl: TICKET_TTL_SEC,
    secretConfigured: !!process.env.WORKHUB_SSO_SECRET,
  });
});

export default odooSsoRoutes;
