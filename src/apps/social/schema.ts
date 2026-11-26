import { getDb } from '../../db.js';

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
