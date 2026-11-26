/**
 * 社媒发布 worker（T15 路线 C 主干 + 路线 A 自动投递）。
 *
 *   business-jobs 每 5 分钟扫描：status='queued' AND scheduled_at<=now
 *     ① 账号 connected 且 auth_mode='api'（有 token）→ 路线 A 真发布
 *        （linkedin.publishPost；401+refresh 失败 → awaiting_manual + 通知）
 *     ② 账号 connected 且 auth_mode='browser' → 保持 queued（浏览器发布由
 *        用户在页面上人工触发 prepare/confirm——服务端不自动跑浏览器）
 *     ③ 其余（disconnected/无凭据）→ awaiting_manual + org_alerts + 邮件提醒
 *
 *   新状态：awaiting_manual（待手动发布）/ browser_session_expired。
 */

import { getDb } from '../../db.js';
import { logger } from '../../logger.js';
import { publishPost, type LinkedInAccount } from './linkedin.js';
import { ensureOrgAlertsTable } from '../edge/defer-service.js';
import { decryptSecret } from './shared.js';
import { sendOneMail } from './mail-send.js';

const SCAN_LIMIT = 20;

/** 幂等建表：posts 状态扩展 + 通知去重（ALTER 走 ensureColumn 语义在调用方 db.ts；此处运行时兜底） */
export function ensureSocialWorkerSchema(): void {
  const db = getDb();
  const cols = (table: string): Set<string> =>
    new Set(
      (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((c) => c.name),
    );
  const postCols = cols('social_posts');
  if (!postCols.has('publish_channel')) {
    db.exec("ALTER TABLE social_posts ADD COLUMN publish_channel TEXT DEFAULT 'manual'"); // api|browser|manual
  }
  if (!postCols.has('awaiting_since')) {
    db.exec('ALTER TABLE social_posts ADD COLUMN awaiting_since TEXT');
  }
  const accountCols = cols('social_accounts');
  if (!accountCols.has('auth_mode')) {
    db.exec("ALTER TABLE social_accounts ADD COLUMN auth_mode TEXT DEFAULT 'api'"); // api|browser
  }
  if (!accountCols.has('token_expires_at')) {
    db.exec('ALTER TABLE social_accounts ADD COLUMN token_expires_at TEXT');
  }
  if (!accountCols.has('oauth_state')) {
    db.exec('ALTER TABLE social_accounts ADD COLUMN oauth_state TEXT');
  }
  // 【T15】状态机升级：CHECK 约束 SQLite 不可 ALTER → 重建表迁移（加 awaiting_manual/browser_session_expired）
  const rebuildNeeded = !awaitingStatusSupported();
  if (rebuildNeeded) {
    const migrate = db.transaction(() => {
      db.exec(`
        CREATE TABLE social_posts_new (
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
          scheduled_at TEXT,
          published_at TEXT,
          post_url TEXT,
          publish_channel TEXT DEFAULT 'manual',
          awaiting_since TEXT,
          created_by TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        INSERT INTO social_posts_new SELECT * FROM social_posts;
        DROP TABLE social_posts;
        ALTER TABLE social_posts_new RENAME TO social_posts;
      `);
      db.exec(
        'CREATE INDEX IF NOT EXISTS idx_social_posts_owner ON social_posts(owner_user_id, status, scheduled_at)',
      );
    });
    migrate();
    logger.info('[social-worker] social_posts rebuilt with extended status set');
  }
  ensureOrgAlertsTable();
}

/** 当前表 CHECK 是否已含 awaiting_manual（探测：插入即回滚的探测列法太重，改读建表 SQL） */
function awaitingStatusSupported(): boolean {
  const row = getDb()
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'social_posts'")
    .get() as { sql: string } | undefined;
  return Boolean(row?.sql.includes('awaiting_manual'));
}

function orgIdOf(userId: string): string | null {
  const row = getDb().prepare('SELECT org_id FROM users WHERE id = ?').get(userId) as
    | { org_id: string | null }
    | undefined;
  return row?.org_id ?? null;
}

function pushAlert(orgId: string | null, userId: string, title: string, detail: string, dedupKey: string): void {
  if (!orgId) return; // 平台账号（无组织）暂无告警面板，靠邮件提醒
  getDb()
    .prepare(
      `INSERT INTO org_alerts (org_id, kind, title, detail, dedup_key, created_at)
       SELECT ?, 'social_publish', ?, ?, ?, ?
       WHERE NOT EXISTS (SELECT 1 FROM org_alerts WHERE dedup_key = ? AND resolved_at IS NULL)`,
    )
    .run(orgId, title, detail, dedupKey, new Date().toISOString(), dedupKey);
}

/** 提醒邮件（复用邮件账号直接发送；无账号静默跳过） */
async function sendReminderEmail(userId: string, subject: string, bodyText: string): Promise<void> {
  try {
    const db = getDb();
    const account = db
      .prepare("SELECT * FROM mail_accounts WHERE owner_user_id = ? AND status = 'active' ORDER BY created_at DESC LIMIT 1")
      .get(userId) as
      | { id: string; email_address: string; display_name: string | null; smtp_host: string | null; smtp_port: number | null; smtp_secure: number | null; username: string | null; credential_cipher: string | null; credential_iv: string | null; credential_tag: string | null }
      | undefined;
    if (!account?.smtp_host) return;
    const password = decryptSecret({
      cipher: account.credential_cipher,
      iv: account.credential_iv,
      tag: account.credential_tag,
    });
    if (!password) return;
    // users 表无 email 列（T15 现场）：收件人 = 该用户第一个活跃邮件账号地址
    const to = account.email_address;
    if (!to) return;
    await sendOneMail({
      account,
      password,
      to,
      subject,
      text: bodyText,
      ownerUserId: userId,
      customerId: null,
      campaignId: null,
    });
    logger.info({ userId }, '[social-worker] reminder email sent');
  } catch (err) {
    logger.warn({ err: (err as Error).message, userId }, '[social-worker] reminder email failed (non-fatal)');
  }
}

/** 单条 queued 帖子处理。返回处置结果。 */
export async function processQueuedPost(post: {
  id: string;
  owner_user_id: string;
  account_id: string | null;
  content: string;
  hashtags: string | null;
}): Promise<'published' | 'awaiting_manual' | 'failed' | 'skipped'> {
  const db = getDb();
  const now = new Date().toISOString();
  const fullContent = post.hashtags
    ? `${post.content}\n\n${String(post.hashtags)
        .split(/[,\s]+/)
        .filter(Boolean)
        .map((t) => (t.startsWith('#') ? t : `#${t}`))
        .join(' ')}`
    : post.content;

  if (!post.account_id) {
    markAwaitingManual(post.id, '未关联发布账号');
    await notifyManual(post, fullContent, '未关联发布账号');
    return 'awaiting_manual';
  }

  const account = db
    .prepare('SELECT * FROM social_accounts WHERE id = ?')
    .get(post.account_id) as unknown as (LinkedInAccount & { status: string; auth_mode: string; platform: string; handle: string | null }) | undefined;
  if (!account) {
    markAwaitingManual(post.id, '关联账号已删除');
    await notifyManual(post, fullContent, '关联账号已删除');
    return 'awaiting_manual';
  }

  // 【T16】多平台路由：linkedin 走原适配器；其余查注册表适配器（统一接口）
  const platform = String(account.platform ?? 'linkedin');
  if (platform !== 'linkedin') {
    const { getSocialAdapter } = await import('../../apps/social/services/index.js');
    const adapter = getSocialAdapter(platform);
    if (!adapter) {
      markAwaitingManual(post.id, `平台 ${platform} 适配器未实现`);
      await notifyManual(post, fullContent, `平台 ${platform} 暂不支持自动发布`);
      return 'awaiting_manual';
    }
    const { decryptSecret } = await import('./shared.js');
    const token = account.token_cipher
      ? decryptSecret({
          cipher: (account as unknown as { token_cipher: string }).token_cipher,
          iv: (account as unknown as { token_iv: string }).token_iv,
          tag: (account as unknown as { token_tag: string }).token_tag,
        })
      : null;
    const socialAccount = {
      id: account.id,
      owner_user_id: post.owner_user_id,
      platform,
      display_name: account.display_name,
      handle: account.handle ?? null,
      token,
      extra: ((account as unknown as { extra_json?: string }).extra_json
        ? JSON.parse(String((account as unknown as { extra_json: string }).extra_json))
        : {}) as Record<string, unknown>,
    };
    if (account.status === 'pending_review') {
      markAwaitingManual(post.id, `${platform} 平台审核未过审（App Review），过审后自动恢复`);
      await notifyManual(post, fullContent, `${platform} 平台审核未过审`);
      return 'awaiting_manual';
    }
    if (account.status !== 'connected' || !token) {
      markAwaitingManual(post.id, `${platform} 账号未连接或缺凭据`);
      await notifyManual(post, fullContent, `${platform} 账号未连接`);
      return 'awaiting_manual';
    }
    const outcome = await adapter.publish(socialAccount, fullContent);
    if (outcome.ok) {
      db.prepare(
        `UPDATE social_posts SET status = 'published', published_at = ?, post_url = ?, publish_channel = 'api', updated_at = ? WHERE id = ?`,
      ).run(now, outcome.postUrl ?? null, now, post.id);
      logger.info({ postId: post.id, platform, postUrl: outcome.postUrl }, '[social-worker] published via platform adapter');
      return 'published';
    }
    if (outcome.pendingReview) {
      markAwaitingManual(post.id, outcome.error ?? '平台未过审');
      await notifyManual(post, fullContent, outcome.error ?? '平台未过审');
      return 'awaiting_manual';
    }
    if (outcome.authFailed) {
      markAwaitingManual(post.id, `${platform} 令牌失效（${outcome.error ?? '认证失败'}），请重新授权`);
      await notifyManual(post, fullContent, `${platform} 令牌失效`);
      return 'awaiting_manual';
    }
    db.prepare(
      "UPDATE social_posts SET status = 'failed', fail_reason = ?, updated_at = ? WHERE id = ?",
    ).run(outcome.error ?? '发布失败', now, post.id);
    return 'failed';
  }

  // ── LinkedIn（原路线 A/B/C 逻辑保留）──
  // 路线 B：浏览器发布由用户页面上人工触发，worker 只提醒
  if ((account as { auth_mode?: string }).auth_mode === 'browser') {
    markAwaitingManual(post.id, '浏览器通道需人工确认发布（账号页发起）');
    await notifyManual(post, fullContent, '浏览器通道需人工确认发布');
    return 'awaiting_manual';
  }

  // 路线 A：官方 API 真发布
  if (account.status === 'connected' && account.token_cipher) {
    const result = await publishPost(account, fullContent);
    if (result.ok) {
      db.prepare(
        `UPDATE social_posts SET status = 'published', published_at = ?, post_url = ?, publish_channel = 'api', updated_at = ? WHERE id = ?`,
      ).run(now, result.postUrl ?? null, now, post.id);
      logger.info({ postId: post.id, postUrl: result.postUrl }, '[social-worker] published via API');
      return 'published';
    }
    if (result.shouldDowngradeToManual) {
      markAwaitingManual(post.id, `令牌过期或无效（${result.error ?? '认证失败'}），请重新授权`);
      await notifyManual(post, fullContent, 'LinkedIn 令牌过期，请重新授权');
      return 'awaiting_manual';
    }
    db.prepare(
      "UPDATE social_posts SET status = 'failed', fail_reason = ?, updated_at = ? WHERE id = ?",
    ).run(result.error ?? '发布失败', now, post.id);
    return 'failed';
  }

  // 路线 C：无 API 凭据 → 待手动发布
  markAwaitingManual(post.id, account.status === 'connected' ? '账号缺 AccessToken' : '账号未连接');
  await notifyManual(post, fullContent, account.status === 'connected' ? '账号缺 AccessToken，可粘贴令牌后改 API 自动发' : '账号未连接');
  return 'awaiting_manual';
}

function markAwaitingManual(postId: string, reason: string): void {
  getDb()
    .prepare(
      `UPDATE social_posts SET status = 'awaiting_manual', fail_reason = ?, awaiting_since = ?, updated_at = ? WHERE id = ?`,
    )
    .run(reason, new Date().toISOString(), new Date().toISOString(), postId);
}

async function notifyManual(
  post: { id: string; owner_user_id: string },
  fullContent: string,
  reason: string,
): Promise<void> {
  const orgId = orgIdOf(post.owner_user_id);
  pushAlert(
    orgId,
    post.owner_user_id,
    'LinkedIn 帖子待手动发布',
    `原因：${reason}。到「社媒运营」页点「一键发布」复制内容并跳转 LinkedIn。`,
    `social-awaiting:${post.id}`,
  );
  await sendReminderEmail(
    post.owner_user_id,
    '【三施外贸】LinkedIn 帖子待手动发布',
    `你有一篇排期帖到点待发布（${reason}）。\n\n打开「社媒运营」页点「一键发布」：复制全文 + 跳转 LinkedIn 粘贴。\n\n—— 帖子全文 ——\n${fullContent}`,
  );
}

/** worker 主扫描（business-jobs 每 5 分钟调一次；失败不抛） */
export async function runSocialPublishScan(): Promise<{
  scanned: number; published: number; awaiting: number; failed: number
}> {
  // 幂等建表（social_posts/accounts 可能尚未创建）+ worker 扩列
  const { ensureSocialSchema } = await import('../../apps/social/schema.js');
  ensureSocialSchema();
  ensureSocialWorkerSchema();
  const result = { scanned: 0, published: 0, awaiting: 0, failed: 0 };
  try {
    const due = getDb()
      .prepare(
        `SELECT id, owner_user_id, account_id, content, hashtags FROM social_posts
         WHERE status = 'queued' AND scheduled_at IS NOT NULL AND scheduled_at <= ?
         ORDER BY scheduled_at ASC LIMIT ?`,
      )
      .all(new Date().toISOString(), SCAN_LIMIT) as Array<{
      id: string;
      owner_user_id: string;
      account_id: string | null;
      content: string;
      hashtags: string | null;
    }>;
    result.scanned = due.length;
    for (const post of due) {
      try {
        const outcome = await processQueuedPost(post);
        if (outcome === 'published') result.published += 1;
        else if (outcome === 'awaiting_manual') result.awaiting += 1;
        else if (outcome === 'failed') result.failed += 1;
      } catch (err) {
        result.failed += 1;
        logger.warn({ err: (err as Error).message, postId: post.id }, '[social-worker] post failed');
      }
    }
    if (result.scanned > 0) {
      logger.info({ ...result }, '[social-worker] scan done');
    }
  } catch (err) {
    logger.warn({ err: (err as Error).message }, '[social-worker] scan error (non-fatal)');
  }
  return result;
}
