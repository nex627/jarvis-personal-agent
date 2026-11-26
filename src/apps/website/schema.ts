import { getDb } from '../../db.js';

/** 幂等加列：用 PRAGMA table_info 判断，已存在则跳过（旧库平滑升级）。 */
function addColumnIfMissing(table: string, column: string, ddl: string): void {
  const columns = getDb().prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (columns.some((item) => item.name === column)) return;
  getDb().exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
}

export function ensureWebsiteSchema(): void {
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS site_keywords (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL,
      keyword TEXT NOT NULL,
      engine TEXT NOT NULL DEFAULT 'seo',        -- seo | geo
      language TEXT NOT NULL DEFAULT 'en',
      target_market TEXT,
      intent TEXT,                                -- commercial | informational | comparison
      monthly_volume INTEGER,
      difficulty INTEGER,
      status TEXT NOT NULL DEFAULT 'active',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_site_keywords_owner
      ON site_keywords(owner_user_id, engine, status);

    CREATE TABLE IF NOT EXISTS site_pages (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL,
      page_type TEXT NOT NULL DEFAULT 'product',  -- product|solution|faq|factory|about
      slug TEXT NOT NULL,
      language TEXT NOT NULL DEFAULT 'en',
      title TEXT NOT NULL,
      meta_description TEXT,
      h1 TEXT,
      body_markdown TEXT,
      jsonld TEXT,                                 -- 生成的 JSON-LD（结构化数据）
      target_keyword TEXT,
      geo_question TEXT,                           -- GEO：本页回答的 AI 引擎问题
      status TEXT NOT NULL DEFAULT 'draft'
        CHECK (status IN ('draft','pending_review','approved','exported','canceled')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(owner_user_id, slug, language)
    );
    CREATE INDEX IF NOT EXISTS idx_site_pages_owner
      ON site_pages(owner_user_id, status, page_type);

    CREATE TABLE IF NOT EXISTS site_profiles (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL UNIQUE,
      domain TEXT,
      brand_name TEXT,
      platform TEXT NOT NULL DEFAULT 'unknown',        -- wordpress|shopify|custom|unknown
      primary_market TEXT,
      languages TEXT NOT NULL DEFAULT '["en"]',        -- JSON array
      launch_status TEXT NOT NULL DEFAULT 'planning',  -- planning|building|live
      sitemap_url TEXT,
      gsc_status TEXT NOT NULL DEFAULT 'not_connected',-- not_connected|connected|imported
      ga4_status TEXT NOT NULL DEFAULT 'not_connected',
      notes TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS site_briefs (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL,
      keyword_id TEXT,
      primary_keyword TEXT NOT NULL,
      title TEXT NOT NULL,
      intent TEXT,
      outline TEXT,           -- JSON array
      faq_questions TEXT,     -- JSON array
      schema_type TEXT NOT NULL DEFAULT 'Product',
      internal_links TEXT,    -- JSON array
      target_words INTEGER,
      priority INTEGER NOT NULL DEFAULT 2,
      status TEXT NOT NULL DEFAULT 'backlog'
        CHECK (status IN ('backlog','assigned','drafting','review','approved','published','recheck','canceled')),
      assignee TEXT,
      due_at TEXT,
      page_id TEXT,
      note TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_site_briefs_owner ON site_briefs(owner_user_id, status);

    CREATE TABLE IF NOT EXISTS geo_prompts (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL,
      prompt TEXT NOT NULL,
      stage TEXT NOT NULL DEFAULT 'comparison',  -- awareness|comparison|verification|transaction
      market TEXT,
      language TEXT NOT NULL DEFAULT 'en',
      priority INTEGER NOT NULL DEFAULT 2,
      status TEXT NOT NULL DEFAULT 'active',     -- active|archived
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_geo_prompts_owner ON geo_prompts(owner_user_id, status);

    CREATE TABLE IF NOT EXISTS geo_citations (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL,
      prompt_id TEXT NOT NULL,
      engine TEXT NOT NULL DEFAULT 'chatgpt',    -- chatgpt|perplexity|google_ai_overview|gemini|copilot|other
      checked_at TEXT NOT NULL,
      brand_mentioned INTEGER NOT NULL DEFAULT 0,
      cited_url TEXT,
      competitors TEXT,   -- JSON array
      evidence TEXT,
      notes TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_geo_citations_prompt ON geo_citations(prompt_id, checked_at);
  `);

  // 旧库列升级（幂等）：指标字段全部可空——没有数据就是 null，不是 0。
  addColumnIfMissing('site_keywords', 'cluster', 'TEXT');
  addColumnIfMissing('site_keywords', 'priority', 'INTEGER DEFAULT 2');
  addColumnIfMissing('site_keywords', 'current_rank', 'INTEGER');
  addColumnIfMissing('site_keywords', 'ranking_url', 'TEXT');
  addColumnIfMissing('site_keywords', 'clicks_28d', 'INTEGER');
  addColumnIfMissing('site_keywords', 'impressions_28d', 'INTEGER');
  addColumnIfMissing('site_keywords', 'ctr', 'REAL');
  addColumnIfMissing('site_keywords', 'coverage', "TEXT DEFAULT 'none'");
  addColumnIfMissing('site_keywords', 'source', "TEXT DEFAULT 'manual'");
  addColumnIfMissing('site_keywords', 'last_checked_at', 'TEXT');

  addColumnIfMissing('site_pages', 'published_url', 'TEXT');
  addColumnIfMissing('site_pages', 'published_at', 'TEXT');
  addColumnIfMissing('site_pages', 'word_count', 'INTEGER');
  addColumnIfMissing('site_pages', 'schema_type', 'TEXT');
  addColumnIfMissing('site_pages', 'health_score', 'INTEGER');
  addColumnIfMissing('site_pages', 'health_issues', 'TEXT');
  addColumnIfMissing('site_pages', 'last_audit_at', 'TEXT');
}
