// 社媒运营后端：LinkedIn 起步。挂载于 /api/business/social。
//
// 设计对齐邮件工作台（business-mail.ts）的成熟模式：
//   - 账号接入（token 加密存储，任何接口不回传凭据）
//   - 内容日历（draft → pending_approval → approved → queued → published / failed）
//   - 发布队列（应用内 worker 扫描，不在 HTTP 请求里同步发布）
//   - 联动：内容可关联 CRM 客户（针对客户/市场的素材），可标记来源建议（海关信号）
//
// 红线（与邮件模块一致）：
//   - token 只写不读；连接状态字段承载一切展示；
//   - LinkedIn 实际发布未接入 API 前不伪造"已发布"——worker 只在账号
//     status='connected' 且配置了发布通道时投递，否则保持 queued 并给出原因。
import { Hono } from 'hono';
import type { Variables } from '../web-context.js';
import { authMiddleware } from '../middleware/auth.js';
import type { AuthUser } from '../types.js';
import { getDb } from '../db.js';
import {
  nowIso,
  randomUUID,
  writeAudit,
  encryptSecret,
} from '../services/business/shared.js';

const social = new Hono<{ Variables: Variables }>();
social.use('*', authMiddleware);

const now = nowIso;

// ── 表结构（幂等） ──────────────────────────────────────────────────────

export function ensureSocialSchema(): void {
  getDb().exec(`
    CREATE TABLE IF NOT EXISTS social_accounts (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL,
      platform TEXT NOT NULL DEFAULT 'linkedin',
      display_name TEXT NOT NULL,
      handle TEXT,
      status TEXT NOT NULL DEFAULT 'disconnected',
      token_cipher TEXT, token_iv TEXT, token_tag TEXT,
      auth_mode TEXT DEFAULT 'api',           -- api|browser（T15 三路线）
      token_expires_at TEXT,
      oauth_state TEXT,
      follower_count INTEGER,
      note TEXT,
      extra_json TEXT,                        -- 【T16】平台扩展字段 JSON（board_id/page_id/ig_user_id/image_url/app_review_passed）
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_social_accounts_owner
      ON social_accounts(owner_user_id, status);

    CREATE TABLE IF NOT EXISTS social_posts (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL,
      account_id TEXT,
      content TEXT NOT NULL,
      hashtags TEXT,
      language TEXT NOT NULL DEFAULT 'en',
      target_market TEXT,
      related_customer_id TEXT,
      source_kind TEXT NOT NULL DEFAULT 'manual',
      source_note TEXT,
      status TEXT NOT NULL DEFAULT 'draft'
        CHECK (status IN ('draft','pending_approval','approved','queued','published','failed','canceled','awaiting_manual','browser_session_expired')),
      fail_reason TEXT,
      publish_channel TEXT DEFAULT 'manual',   -- api|browser|manual（T15）
      awaiting_since TEXT,
      scheduled_at TEXT,
      published_at TEXT,
      post_url TEXT,
      created_by TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_social_posts_owner
      ON social_posts(owner_user_id, status, scheduled_at);
  `);
  // 【T16】老环境列补齐（幂等）：extra_json（平台扩展字段）
  const accountCols = new Set(
    (getDb().prepare('PRAGMA table_info(social_accounts)').all() as Array<{ name: string }>).map((c) => c.name),
  );
  if (!accountCols.has('extra_json')) {
    getDb().exec('ALTER TABLE social_accounts ADD COLUMN extra_json TEXT');
  }
}

// ── 账号 ──────────────────────────────────────────────────────────────────

function rowToAccount(row: Record<string, unknown>): Record<string, unknown> {
  const { token_cipher, token_iv, token_tag, ...rest } = row;
  void token_cipher;
  void token_iv;
  void token_tag;
  return rest;
}

function loadOwnedAccount(user: AuthUser, id: string): Record<string, unknown> | null {
  const row = getDb()
    .prepare('SELECT * FROM social_accounts WHERE id = ?')
    .get(id) as Record<string, unknown> | undefined;
  if (!row) return null;
  if (user.role !== 'admin' && row.owner_user_id !== user.id) return null;
  return row;
}

social.get('/accounts', (c) => {
  ensureSocialSchema();
  const user = c.get('user') as AuthUser;
  const rows = (
    user.role === 'admin'
      ? getDb().prepare('SELECT * FROM social_accounts ORDER BY created_at DESC').all()
      : getDb()
          .prepare('SELECT * FROM social_accounts WHERE owner_user_id = ? ORDER BY created_at DESC')
          .all(user.id)
  ) as Record<string, unknown>[];
  return c.json({ accounts: rows.map(rowToAccount) });
});

social.post('/accounts', async (c) => {
  ensureSocialSchema();
  const user = c.get('user') as AuthUser;
  const body = (await c.req.json().catch(() => null)) as {
    platform?: string;
    display_name?: string;
    handle?: string;
    access_token?: string;
    note?: string;
    /** 【T16】平台扩展字段（board_id/page_id/ig_user_id/image_url/app_review_passed/file_ref） */
    extra?: Record<string, unknown>;
  } | null;
  const displayName = String(body?.display_name ?? '').trim();
  if (!displayName) return c.json({ error: '账号名称必填' }, 400);
  const platform = String(body?.platform ?? 'linkedin').trim() || 'linkedin';
  const token = String(body?.access_token ?? '').trim();

  const id = randomUUID();
  const enc = token ? encryptSecret(token) : null;
  getDb()
    .prepare(
      `INSERT INTO social_accounts
       (id, owner_user_id, platform, display_name, handle, status,
        token_cipher, token_iv, token_tag, note, extra_json, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      id,
      user.id,
      platform,
      displayName,
      String(body?.handle ?? '').trim() || null,
      token ? 'connected' : 'disconnected',
      enc?.cipher ?? null,
      enc?.iv ?? null,
      enc?.tag ?? null,
      String(body?.note ?? '').trim() || null,
      body?.extra && typeof body.extra === 'object' ? JSON.stringify(body.extra) : null,
      now(),
      now(),
    );
  writeAudit({
    ownerUserId: user.id,
    actorId: user.id,
    objectType: 'social_account',
    objectId: id,
    action: 'create',
    afterSummary: `社媒账号 ${displayName}（${platform}）`,
  });
  const row = getDb().prepare('SELECT * FROM social_accounts WHERE id = ?').get(id);
  return c.json({ account: rowToAccount(row as Record<string, unknown>) }, 201);
});

social.post('/accounts/:id/test', (c) => {
  ensureSocialSchema();
  const user = c.get('user') as AuthUser;
  const row = loadOwnedAccount(user, c.req.param('id'));
  if (!row) return c.json({ error: '账号不存在' }, 404);
  // 连接测试：LinkedIn API 未实接前，只验证 token 是否已配置，不伪造在线状态。
  const hasToken = Boolean(row.token_cipher);
  return c.json({
    ok: hasToken,
    status: hasToken ? 'connected' : 'disconnected',
    message: hasToken
      ? 'Token 已配置（LinkedIn 发布通道接入后即可投递）'
      : '尚未配置 Access Token',
  });
});

social.delete('/accounts/:id', (c) => {
  ensureSocialSchema();
  const user = c.get('user') as AuthUser;
  const row = loadOwnedAccount(user, c.req.param('id'));
  if (!row) return c.json({ error: '账号不存在' }, 404);
  getDb().prepare('DELETE FROM social_accounts WHERE id = ?').run(String(row.id));
  getDb()
    .prepare(`UPDATE social_posts SET status='draft', account_id=NULL, updated_at=? WHERE account_id=?`)
    .run(now(), String(row.id));
  writeAudit({
    ownerUserId: user.id,
    actorId: user.id,
    objectType: 'social_account',
    objectId: String(row.id),
    action: 'delete',
    afterSummary: `社媒账号 ${String(row.display_name)}`,
  });
  return c.json({ ok: true });
});

// ── 内容日历（posts） ──────────────────────────────────────────────────────

const POST_PUBLIC_COLUMNS = `id, owner_user_id, account_id, content, hashtags, language,
  target_market, related_customer_id, source_kind, source_note, status, fail_reason,
  scheduled_at, published_at, post_url, created_by, created_at, updated_at`;

function loadOwnedPost(user: AuthUser, id: string): Record<string, unknown> | null {
  const row = getDb()
    .prepare('SELECT * FROM social_posts WHERE id = ?')
    .get(id) as Record<string, unknown> | undefined;
  if (!row) return null;
  if (user.role !== 'admin' && row.owner_user_id !== user.id) return null;
  return row;
}

social.get('/posts', (c) => {
  ensureSocialSchema();
  const user = c.get('user') as AuthUser;
  const status = String(c.req.query('status') ?? '').trim();
  const base = user.role === 'admin' ? '' : 'WHERE owner_user_id = ?';
  const params = user.role === 'admin' ? [] : [user.id];
  const statusClause = status ? `AND status = ?` : '';
  const rows = getDb()
    .prepare(
      `SELECT ${POST_PUBLIC_COLUMNS} FROM social_posts ${base} ${base && statusClause ? statusClause.replace('AND', base ? 'AND' : 'AND') : statusClause}
       ORDER BY COALESCE(scheduled_at, created_at) DESC LIMIT 500`,
    )
    .all(...(status ? [...params, status] : params)) as Record<string, unknown>[];
  return c.json({ posts: rows });
});

social.post('/posts', async (c) => {
  ensureSocialSchema();
  const user = c.get('user') as AuthUser;
  const body = (await c.req.json().catch(() => null)) as {
    content?: string;
    hashtags?: string;
    language?: string;
    target_market?: string;
    related_customer_id?: string;
    account_id?: string;
    scheduled_at?: string;
    source_kind?: string;
    source_note?: string;
  } | null;
  const content = String(body?.content ?? '').trim();
  if (!content) return c.json({ error: '内容不能为空' }, 400);
  const id = randomUUID();
  getDb()
    .prepare(
      `INSERT INTO social_posts
       (id, owner_user_id, account_id, content, hashtags, language, target_market,
        related_customer_id, source_kind, source_note, status, scheduled_at,
        created_by, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?, 'draft', ?, ?, ?, ?)`,
    )
    .run(
      id,
      user.id,
      body?.account_id?.trim() || null,
      content,
      String(body?.hashtags ?? '').trim() || null,
      String(body?.language ?? 'en').trim() || 'en',
      String(body?.target_market ?? '').trim() || null,
      body?.related_customer_id?.trim() || null,
      String(body?.source_kind ?? 'manual').trim() || 'manual',
      String(body?.source_note ?? '').trim() || null,
      body?.scheduled_at?.trim() || null,
      user.id,
      now(),
      now(),
    );
  const row = getDb()
    .prepare(`SELECT ${POST_PUBLIC_COLUMNS} FROM social_posts WHERE id = ?`)
    .get(id);
  return c.json({ post: row }, 201);
});

/** 状态机流转：draft→pending_approval→approved→queued→(published|failed)；draft/canceled 可任意进入 canceled。 */
const TRANSITIONS: Record<string, string[]> = {
  draft: ['pending_approval', 'canceled'],
  pending_approval: ['approved', 'draft', 'canceled'],
  approved: ['queued', 'canceled'],
  queued: ['published', 'failed', 'canceled'],
  published: [],
  failed: ['queued', 'canceled'],
  canceled: ['draft'],
};

function transitionPost(
  user: AuthUser,
  postId: string,
  next: 'pending_approval' | 'approved' | 'queued' | 'published' | 'failed' | 'canceled' | 'draft',
  extra?: { fail_reason?: string; post_url?: string; published_at?: string },
): { ok: true } | { ok: false; status: number; error: string } {
  const row = loadOwnedPost(user, postId);
  if (!row) return { ok: false, status: 404, error: '内容不存在' };
  const cur = String(row.status);
  if (!(TRANSITIONS[cur] ?? []).includes(next)) {
    return { ok: false, status: 400, error: `不允许从 ${cur} 变更为 ${next}` };
  }
  getDb()
    .prepare(
      `UPDATE social_posts SET status=?, fail_reason=?, post_url=COALESCE(?, post_url),
       published_at=COALESCE(?, published_at), updated_at=? WHERE id=?`,
    )
    .run(
      next,
      extra?.fail_reason ?? null,
      extra?.post_url ?? null,
      extra?.published_at ?? null,
      now(),
      postId,
    );
  return { ok: true };
}

social.post('/posts/:id/submit', (c) => {
  const user = c.get('user') as AuthUser;
  const r = transitionPost(user, c.req.param('id'), 'pending_approval');
  if (!r.ok) return c.json({ error: r.error }, r.status as 400 | 404);
  return c.json({ ok: true });
});

social.post('/posts/:id/approve', (c) => {
  const user = c.get('user') as AuthUser;
  const r = transitionPost(user, c.req.param('id'), 'approved');
  if (!r.ok) return c.json({ error: r.error }, r.status as 400 | 404);
  return c.json({ ok: true });
});

social.post('/posts/:id/queue', (c) => {
  const user = c.get('user') as AuthUser;
  const id = c.req.param('id');
  const row = loadOwnedPost(user, id);
  if (!row) return c.json({ error: '内容不存在' }, 404);
  if (!row.account_id) return c.json({ error: '请先选择发布账号' }, 400);
  const r = transitionPost(user, id, 'queued');
  if (!r.ok) return c.json({ error: r.error }, r.status as 400 | 404);
  return c.json({ ok: true });
});

social.post('/posts/:id/cancel', (c) => {
  const user = c.get('user') as AuthUser;
  const r = transitionPost(user, c.req.param('id'), 'canceled');
  if (!r.ok) return c.json({ error: r.error }, r.status as 400 | 404);
  return c.json({ ok: true });
});

social.delete('/posts/:id', (c) => {
  ensureSocialSchema();
  const user = c.get('user') as AuthUser;
  const row = loadOwnedPost(user, c.req.param('id'));
  if (!row) return c.json({ error: '内容不存在' }, 404);
  getDb().prepare('DELETE FROM social_posts WHERE id = ?').run(String(row.id));
  return c.json({ ok: true });
});

/** 内容建议：把海关信号/客户背景转成发帖建议（不落库，直接给前端展示）。 */
social.get('/suggestions', (c) => {
  ensureSocialSchema();
  const user = c.get('user') as AuthUser;
  void user;
  // 建议 = 近期买家信号 + 员工能力交叉；真实信号来自 customs_buyer_signals（R1-a）
  try {
    const rows = getDb()
      .prepare(
        `SELECT buyer_name, country, signal_type FROM customs_buyer_signals
         ORDER BY created_at DESC LIMIT 5`,
      )
      .all() as Array<{ buyer_name: string; country: string; signal_type: string }>;
    const suggestions = rows.map((r) => ({
      kind: 'customs_signal',
      title: `${r.country} 买家活跃：${r.buyer_name}`,
      reason:
        r.signal_type === 'new_buyer'
          ? '新买家首采，适合发该市场案例帖建立信任'
          : r.signal_type === 'supplier_switch'
            ? '买家换供应商，适合发产能与认证优势帖'
            : '采购量放大，适合发规模化交付实力帖',
      target_market: r.country,
    }));
    return c.json({ suggestions });
  } catch {
    return c.json({ suggestions: [] });
  }
});

social.get('/dashboard', (c) => {
  ensureSocialSchema();
  const user = c.get('user') as AuthUser;
  const scope = user.role === 'admin' ? '' : 'WHERE owner_user_id = ?';
  const params = user.role === 'admin' ? [] : [user.id];
  const count = (status: string): number =>
    (
      getDb()
        .prepare(`SELECT COUNT(*) AS n FROM social_posts ${scope} ${scope ? 'AND' : 'WHERE'} status = ?`)
        .all(...params, status) as Array<{ n: number }>
    )[0]?.n ?? 0;
  return c.json({
    totals: {
      draft: count('draft'),
      pending: count('pending_approval'),
      queued: count('queued'),
      published: count('published'),
      failed: count('failed'),
    },
  });
});

// ============================================================================
// 【T15】三路线发布：状态推进 / 真实校验 / OAuth / 浏览器确认
// ============================================================================

/** POST /posts/:id/publish-now —— 路线 C「一键发布」：返回全文+跳转（前端复制+open）。 */
social.post('/posts/:id/publish-now', (c) => {
  ensureSocialSchema();
  const user = c.get('user') as AuthUser;
  const row = loadOwnedPost(user, c.req.param('id'));
  if (!row) return c.json({ error: '帖子不存在' }, 404);
  if (!['draft', 'approved', 'queued', 'awaiting_manual'].includes(String(row.status))) {
    return c.json({ error: `当前状态「${row.status}」不可一键发布` }, 400);
  }
  const hashtags = String(row.hashtags ?? '')
    .split(/[\s,]+/)
    .filter(Boolean)
    .map((t) => (t.startsWith('#') ? t : `#${t}`))
    .join(' ');
  const fullContent = hashtags ? `${row.content}\n\n${hashtags}` : String(row.content);
  return c.json({
    content: fullContent,
    shareUrl: 'https://www.linkedin.com/feed/?shareActive=true',
    instructions: '全文已复制；LinkedIn 发帖页将打开；粘贴发布后回这里点「标记已发布」',
  });
});

/** POST /posts/:id/confirm-published —— 人工发布完成回执（路线 C 收口）。 */
social.post('/posts/:id/confirm-published', async (c) => {
  ensureSocialSchema();
  const user = c.get('user') as AuthUser;
  const row = loadOwnedPost(user, c.req.param('id'));
  if (!row) return c.json({ error: '帖子不存在' }, 404);
  const body = await c.req.json().catch(() => ({}));
  const postUrl = String(body?.postUrl ?? '').trim() || null;
  getDb()
    .prepare(
      `UPDATE social_posts SET status = 'published', published_at = ?, post_url = COALESCE(?, post_url),
       publish_channel = 'manual', updated_at = ? WHERE id = ?`,
    )
    .run(now(), postUrl, now(), String(row.id));
  writeAudit({
    ownerUserId: user.id,
    actorId: user.id,
    objectType: 'social_post',
    objectId: String(row.id),
    action: 'confirm_published',
    afterSummary: '手动发布完成回执',
  });
  return c.json({ ok: true });
});

/** POST /accounts/:id/verify —— 真实校验（LinkedIn /v2/userinfo；「测试连接」升级）。 */
social.post('/accounts/:id/verify', async (c) => {
  ensureSocialSchema();
  const user = c.get('user') as AuthUser;
  const row = loadOwnedAccount(user, c.req.param('id'));
  if (!row) return c.json({ error: '账号不存在' }, 404);
  const { decryptSecret } = await import('../services/business/shared.js');
  const token = decryptSecret({
    cipher: (row as { token_cipher: string | null }).token_cipher,
    iv: (row as { token_iv: string | null }).token_iv,
    tag: (row as { token_tag: string | null }).token_tag,
  });
  if (!token) return c.json({ ok: false, error: '尚未配置 Access Token' });
  const { verifyToken } = await import('../services/business/linkedin.js');
  const result = await verifyToken(token);
  if (result.ok) {
    getDb()
      .prepare("UPDATE social_accounts SET status = 'connected', updated_at = ? WHERE id = ?")
      .run(now(), String(row.id));
    return c.json({ ok: true, name: result.name, avatarUrl: result.avatarUrl });
  }
  if ((result.error ?? '').includes('过期')) {
    getDb()
      .prepare("UPDATE social_accounts SET status = 'expired', updated_at = ? WHERE id = ?")
      .run(now(), String(row.id));
  }
  return c.json({ ok: false, error: result.error });
});

/** POST /accounts/:id/token —— 简单模式：直接更新 AccessToken（带 60 天有效期）。 */
social.post('/accounts/:id/token', async (c) => {
  ensureSocialSchema();
  const user = c.get('user') as AuthUser;
  const row = loadOwnedAccount(user, c.req.param('id'));
  if (!row) return c.json({ error: '账号不存在' }, 404);
  const body = await c.req.json().catch(() => ({}));
  const token = String(body?.accessToken ?? '').trim();
  const expiresInDays = Number(body?.expiresInDays ?? 60);
  if (!token) return c.json({ error: 'accessToken 必填' }, 400);
  const { encryptSecret } = await import('../services/business/shared.js');
  const enc = encryptSecret(token);
  const expiresAt = new Date(Date.now() + Math.max(1, expiresInDays) * 86400_000).toISOString();
  getDb()
    .prepare(
      `UPDATE social_accounts SET token_cipher = ?, token_iv = ?, token_tag = ?, status = 'connected',
       auth_mode = 'api', token_expires_at = ?, updated_at = ? WHERE id = ?`,
    )
    .run(enc.cipher, enc.iv, enc.tag, expiresAt, now(), String(row.id));
  return c.json({ ok: true, expiresAt });
});

/** GET /accounts/:id/oauth/start —— 标准模式：LinkedIn 授权跳转（需部署方配 CLIENT_ID/SECRET）。 */
social.get('/accounts/:id/oauth/start', (c) => {
  ensureSocialSchema();
  const user = c.get('user') as AuthUser;
  const row = loadOwnedAccount(user, c.req.param('id'));
  if (!row) return c.json({ error: '账号不存在' }, 404);
  const clientId = process.env.LINKEDIN_CLIENT_ID ?? '';
  if (!clientId) return c.json({ error: '部署未配置 LINKEDIN_CLIENT_ID（标准 OAuth 模式不可用）' }, 400);
  const state = randomUUID();
  getDb()
    .prepare('UPDATE social_accounts SET oauth_state = ?, updated_at = ? WHERE id = ?')
    .run(state, now(), String(row.id));
  const redirectUri = `${new URL(c.req.url).origin}/api/business/social/oauth/callback`;
  const url = new URL('https://www.linkedin.com/oauth/v2/authorization');
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('state', state);
  url.searchParams.set('scope', 'openid profile email w_member_social');
  return c.json({ authorizeUrl: url.toString() });
});

/** GET /oauth/callback —— LinkedIn 回调：code 换 token 落库（auth_mode=api）。 */
social.get('/oauth/callback', async (c) => {
  const code = String(c.req.query('code') ?? '');
  const state = String(c.req.query('state') ?? '');
  if (!code || !state) return c.text('缺少 code/state', 400);
  const row = getDb()
    .prepare('SELECT * FROM social_accounts WHERE oauth_state = ?')
    .get(state) as Record<string, unknown> | undefined;
  if (!row) return c.text('state 无效或已过期', 400);
  const clientId = process.env.LINKEDIN_CLIENT_ID ?? '';
  const clientSecret = process.env.LINKEDIN_CLIENT_SECRET ?? '';
  if (!clientId || !clientSecret) return c.text('部署未配置 LinkedIn 客户端凭据', 500);
  try {
    const tokenRes = await fetch('https://www.linkedin.com/oauth/v2/accessToken', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: `${new URL(c.req.url).origin}/api/business/social/oauth/callback`,
        client_id: clientId,
        client_secret: clientSecret,
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!tokenRes.ok) return c.text(`换 token 失败（HTTP ${tokenRes.status}）`, 502);
    const tokenBody = (await tokenRes.json()) as { access_token?: string; expires_in?: number };
    if (!tokenBody.access_token) return c.text('响应缺少 access_token', 502);
    const { encryptSecret } = await import('../services/business/shared.js');
    const enc = encryptSecret(tokenBody.access_token);
    const expiresAt = new Date(Date.now() + (tokenBody.expires_in ?? 5_184_000) * 1000).toISOString();
    getDb()
      .prepare(
        `UPDATE social_accounts SET token_cipher = ?, token_iv = ?, token_tag = ?, status = 'connected',
         auth_mode = 'api', token_expires_at = ?, oauth_state = NULL, updated_at = ? WHERE id = ?`,
      )
      .run(enc.cipher, enc.iv, enc.tag, expiresAt, now(), String(row.id));
    return c.text('授权成功！回到三施工作台「社媒运营」查看账号状态。');
  } catch (err) {
    return c.text(`授权异常：${(err as Error).message}`, 502);
  }
});

/** POST /accounts/:id/browser-session —— 路线 B：上传 li_at cookie（加密保存）。 */
social.post('/accounts/:id/browser-session', async (c) => {
  ensureSocialSchema();
  const user = c.get('user') as AuthUser;
  const row = loadOwnedAccount(user, c.req.param('id'));
  if (!row) return c.json({ error: '账号不存在' }, 404);
  const body = await c.req.json().catch(() => ({}));
  const liAt = String(body?.liAt ?? '').trim();
  if (!/^[\w-]{100,}$/.test(liAt)) {
    return c.json({ error: 'li_at 格式不像有效会话（应为 100+ 位随机串）' }, 400);
  }
  const { saveBrowserSession } = await import('../services/business/linkedin-browser.js');
  saveBrowserSession(String(row.id), user.id, liAt);
  return c.json({
    ok: true,
    riskNotice: '浏览器通道有封号风险：默认每天≤2条、发布需截图确认、随机延迟 30-120 秒。请知悉风险后使用。',
  });
});

/** POST /posts/:id/browser-prepare —— 路线 B 阶段一：截图预览（不发布）。 */
social.post('/posts/:id/browser-prepare', async (c) => {
  ensureSocialSchema();
  const user = c.get('user') as AuthUser;
  const row = loadOwnedPost(user, c.req.param('id'));
  if (!row) return c.json({ error: '帖子不存在' }, 404);
  if (!row.account_id) return c.json({ error: '帖子未关联账号' }, 400);
  const { browserPrepare } = await import('../services/business/linkedin-browser.js');
  const result = await browserPrepare(String(row.account_id), user.id, String(row.content));
  return c.json(result, result.ok ? 200 : 400);
});

/** POST /posts/:id/browser-confirm —— 路线 B 阶段二：确认后随机延迟 30-120s 再点击。 */
social.post('/posts/:id/browser-confirm', async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const sessionId = String(body?.sessionId ?? '');
  if (!sessionId) return c.json({ error: 'sessionId 必填' }, 400);
  const { browserConfirm } = await import('../services/business/linkedin-browser.js');
  const result = await browserConfirm(sessionId);
  if (result.ok) {
    getDb()
      .prepare(
        `UPDATE social_posts SET status = 'published', published_at = ?, publish_channel = 'browser', updated_at = ? WHERE id = ?`,
      )
      .run(now(), now(), c.req.param('id'));
  }
  return c.json(result, result.ok ? 200 : 400);
});

/** POST /posts/:id/browser-cancel —— 路线 B：放弃预览（释放浏览器）。 */
social.post('/posts/:id/browser-cancel', async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const sessionId = String(body?.sessionId ?? '');
  if (sessionId) {
    const { browserCancel } = await import('../services/business/linkedin-browser.js');
    await browserCancel(sessionId);
  }
  return c.json({ ok: true });
});


export default social;
