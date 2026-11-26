import { getDb } from '../../db.js';

export function ensureMailSchema(): void {
  getDb().exec(`
    -- ===== 邮件业务层 =====
    -- 凭据安全：SMTP 密码 AES-256-GCM 加密存储（credential_* 三元组），任何接口不回传。
    CREATE TABLE IF NOT EXISTS mail_accounts (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL,
      email_address TEXT NOT NULL,
      display_name TEXT,
      provider TEXT,
      smtp_host TEXT,
      smtp_port INTEGER,
      smtp_secure INTEGER DEFAULT 1,
      imap_host TEXT,
      imap_port INTEGER,
      username TEXT,
      credential_cipher TEXT,
      credential_iv TEXT,
      credential_tag TEXT,
      webmail_url TEXT,
      status TEXT NOT NULL DEFAULT 'active',  -- active|disabled
      last_sync_at TEXT,
      last_test_at TEXT,
      last_test_ok INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_mail_accounts_owner ON mail_accounts(owner_user_id, status);

    CREATE TABLE IF NOT EXISTS mail_campaigns (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL,
      account_id TEXT,
      name TEXT NOT NULL,
      subject TEXT,
      body TEXT,
      status TEXT NOT NULL DEFAULT 'draft',   -- draft|pending_approval|approved|queued|paused|completed|canceled
      total_recipients INTEGER NOT NULL DEFAULT 0,
      sent_count INTEGER NOT NULL DEFAULT 0,
      failed_count INTEGER NOT NULL DEFAULT 0,
      daily_limit INTEGER DEFAULT 200,
      per_minute_limit INTEGER DEFAULT 10,
      scheduled_at TEXT,
      scheduled_start_at TEXT,                -- 【T17-B2】定时开始（worker 只发已到点的）
      version INTEGER NOT NULL DEFAULT 1,
      created_by TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_mail_campaigns_owner ON mail_campaigns(owner_user_id, status);

    CREATE TABLE IF NOT EXISTS mail_campaign_recipients (
      id TEXT PRIMARY KEY,
      campaign_id TEXT NOT NULL,
      customer_id TEXT,
      email TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending', -- pending|suppressed|sent|failed
      reason TEXT,
      sent_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_mail_recipients_campaign ON mail_campaign_recipients(campaign_id, status);

    CREATE TABLE IF NOT EXISTS mail_messages (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL,
      account_id TEXT,
      direction TEXT NOT NULL DEFAULT 'out',  -- out|in
      message_id TEXT,
      thread_id TEXT,
      customer_id TEXT,
      campaign_id TEXT,
      to_addr TEXT,
      from_addr TEXT,
      subject TEXT,
      snippet TEXT,
      body TEXT,                              -- 来信解码后全文（收件箱展开阅读）
      status TEXT DEFAULT 'sent',             -- queued|sent|failed|bounced|replied
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      sent_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_mail_messages_owner ON mail_messages(owner_user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_mail_messages_inbox ON mail_messages(owner_user_id, direction, created_at DESC);

    CREATE TABLE IF NOT EXISTS mail_delivery_events (
      id TEXT PRIMARY KEY,
      message_id TEXT,
      campaign_id TEXT,
      event_type TEXT NOT NULL,               -- sent|delivered|opened|clicked|replied|bounced|failed|unsubscribed
      detail TEXT,
      occurred_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_mail_events_campaign ON mail_delivery_events(campaign_id, occurred_at DESC);

    CREATE TABLE IF NOT EXISTS mail_suppressions (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL,
      email TEXT NOT NULL,
      reason TEXT NOT NULL DEFAULT 'manual',  -- unsubscribe|complaint|hard_bounce|manual
      customer_id TEXT,
      note TEXT,
      created_by TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(owner_user_id, email)
    );
  `);
}
