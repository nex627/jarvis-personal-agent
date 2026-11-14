// 独立站 SEO/GEO 增长看板后端。挂载于 /api/business/website。
//
// ── 产品边界（重要，请勿越界实现）────────────────────────────────────────────
// 建站与页面生产由数字员工「建站专家」在会话里执行；本模块**不是建站系统**，
// 只负责看板侧的数据层，共五块：
//   1. 站点档案：域名 / 平台 / 主推市场 / 语言 / GSC 与 GA4 接入状态
//   2. 关键词资产：SEO（Google 搜索词）与 GEO（AI 引擎引用型查询）两类，
//      带排名、点击、展示、覆盖率与内容来源
//   3. 内容 brief 流水线：backlog → assigned → drafting → review → approved → published → recheck
//   4. GEO 抽查记录：AI 引擎回答里是否提及品牌、是否引用我方 URL、出现了哪些竞品
//   5. 技术 SEO 规则体检：meta / title / H1 / JSON-LD / slug / 正文完整性等确定性规则
//
// ── 数据诚实原则（不可妥协）──────────────────────────────────────────────────
// 严禁伪造排名或流量：任何没有真实数据的指标一律返回 null，绝不返回 0 冒充。
// 0 的语义是「查过了，确实是零」；null 的语义是「没有数据」。前端必须区分展示。
//
// 关键词与抽查数据由数字员工（建站岗）在会话里生成/采集后落库，本模块只管结构与状态。
//
// ── 出参约定（前端 web/src/components/website 按此消费）──────────────────────
//   1. 无数据一律 null；计数类字段（总数/条数）才允许 0。
//   2. priority：库里 INTEGER，接口对外**一律输出数字** 1 高 / 2 中 / 3 低（库里 NULL 按默认档 2 输出）；
//      入参兼容数字与 'high'|'medium'|'low'（含 urgent/normal 等近义写法），标签入库前换算成 1/2/3。
//   3. brief 的 outline / faq_questions / internal_links 以库里的 JSON 字符串返回
//      （前端直接拼进会话消息），另给 *_list 数组便于逐条渲染。
//   4. GEO 抽查主字段为 brand_mentioned(0/1) / cited_url / competitors(**数组**) / notes，
//      同时给 mentioned(布尔) / url / note / competitors_text(逗号串) 展示别名；
//      competitors 入参既接受数组也接受「逗号/分号/换行」分隔的字符串。
//   5. gaps / striking 直接返回关键词行，并补 keyword_id / volume / rank 三个便捷别名。
import { Hono } from 'hono';
import type { Variables } from '../web-context.js';
import { authMiddleware } from '../middleware/auth.js';
import type { AuthUser } from '../types.js';
import { getDb } from '../db.js';
import { nowIso, randomUUID, parseJsonArray } from '../services/business/shared.js';

const website = new Hono<{ Variables: Variables }>();
website.use('*', authMiddleware);

const now = nowIso;

// ── 行类型（与表结构一一对应，供 better-sqlite3 结果断言使用）─────────────────

interface KeywordRow {
  id: string;
  owner_user_id: string;
  keyword: string;
  engine: string;
  language: string;
  target_market: string | null;
  intent: string | null;
  monthly_volume: number | null;
  difficulty: number | null;
  status: string;
  cluster: string | null;
  priority: number;
  current_rank: number | null;
  ranking_url: string | null;
  clicks_28d: number | null;
  impressions_28d: number | null;
  ctr: number | null;
  coverage: string;
  source: string;
  last_checked_at: string | null;
  created_at: string;
  updated_at: string;
}

interface PageRow {
  id: string;
  owner_user_id: string;
  page_type: string;
  slug: string;
  language: string;
  title: string;
  meta_description: string | null;
  h1: string | null;
  body_markdown: string | null;
  jsonld: string | null;
  target_keyword: string | null;
  geo_question: string | null;
  status: string;
  published_url: string | null;
  published_at: string | null;
  word_count: number | null;
  schema_type: string | null;
  health_score: number | null;
  health_issues: string | null;
  last_audit_at: string | null;
  created_at: string;
  updated_at: string;
}

interface BriefRow {
  id: string;
  owner_user_id: string;
  keyword_id: string | null;
  primary_keyword: string;
  title: string;
  intent: string | null;
  outline: string | null;
  faq_questions: string | null;
  schema_type: string;
  internal_links: string | null;
  target_words: number | null;
  priority: number;
  status: string;
  assignee: string | null;
  due_at: string | null;
  page_id: string | null;
  note: string | null;
  created_at: string;
  updated_at: string;
}

interface ProfileRow {
  id: string;
  owner_user_id: string;
  domain: string | null;
  brand_name: string | null;
  platform: string;
  primary_market: string | null;
  languages: string;
  launch_status: string;
  sitemap_url: string | null;
  gsc_status: string;
  ga4_status: string;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

interface PromptRow {
  id: string;
  owner_user_id: string;
  prompt: string;
  stage: string;
  market: string | null;
  language: string;
  priority: number;
  status: string;
  created_at: string;
  updated_at: string;
}

interface CitationRow {
  id: string;
  owner_user_id: string;
  prompt_id: string;
  engine: string;
  checked_at: string;
  brand_mentioned: number;
  cited_url: string | null;
  competitors: string | null;
  evidence: string | null;
  notes: string | null;
  created_at: string;
}

// ── 建表与幂等迁移 ──────────────────────────────────────────────────────────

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

// ── 通用小工具 ──────────────────────────────────────────────────────────────

/** 数据隔离范围：admin 读全量（现状保留），普通用户只看自己的。 */
function scope(user: AuthUser, column = 'owner_user_id'): { sql: string; params: unknown[] } {
  if (user.role === 'admin') return { sql: '', params: [] };
  return { sql: ` AND ${column} = ?`, params: [user.id] };
}

function text(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (value === null || value === undefined) return '';
  return String(value).trim();
}

function optionalText(value: unknown): string | null {
  const value_ = text(value);
  return value_ ? value_ : null;
}

function numeric(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function integer(value: unknown): number | null {
  const parsed = numeric(value);
  return parsed === null ? null : Math.round(parsed);
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

/** 百分比（0–100，一位小数）；分母为 0 返回 null——分母为 0 意味着没有数据。 */
function percent(part: number, total: number): number | null {
  if (!Number.isFinite(part) || !Number.isFinite(total) || total <= 0) return null;
  return round1((part / total) * 100);
}

const COVERAGE_VALUES = ['none', 'planned', 'live'] as const;
type Coverage = (typeof COVERAGE_VALUES)[number];

function normalizeCoverage(value: unknown): Coverage | null {
  const raw = text(value).toLowerCase();
  return (COVERAGE_VALUES as readonly string[]).includes(raw) ? (raw as Coverage) : null;
}

/**
 * 优先级：库里存整数（1 高 / 2 中 / 3 低，缺省 2），**接口对外也一律输出数字**。
 * 入参兼容三档标签（high/medium/low，含 urgent/normal 之类的近义写法）与数字，
 * 标签在入库前换算成 1/2/3。
 */
function normalizePriority(value: unknown, fallback = 2): number {
  if (typeof value === 'string') {
    const raw = value.trim().toLowerCase();
    if (raw === 'high' || raw === 'urgent' || raw === 'p0') return 1;
    if (raw === 'medium' || raw === 'normal' || raw === 'mid' || raw === 'p1') return 2;
    if (raw === 'low' || raw === 'p2' || raw === 'p3') return 3;
  }
  const parsed = integer(value);
  if (parsed === null) return fallback;
  return Math.min(3, Math.max(1, parsed));
}

/** 出参优先级：一律数字 1|2|3（库里 NULL 用库默认档 2，保证前端 select 永远能匹配上）。 */
function priorityNumber(value: unknown): number {
  const parsed = integer(value);
  if (parsed === null) return 2;
  return Math.min(3, Math.max(1, parsed));
}

/** 关键词出参：priority 为数字 1|2|3，priority_value 与之同值，便于旧前端平滑。 */
function decorateKeyword(
  row: KeywordRow,
): Omit<KeywordRow, 'priority'> & { priority: number; priority_value: number } {
  const level = priorityNumber(row.priority);
  return { ...row, priority: level, priority_value: level };
}

/** 数组字段统一落库为 JSON 字符串；也容忍前端直接传 JSON 字符串或换行分隔文本。 */
function jsonArrayOrNull(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) {
    const items = value.map((item) => text(item)).filter(Boolean);
    return items.length ? JSON.stringify(items) : null;
  }
  const raw = text(value);
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      const items = parsed.map((item) => text(item)).filter(Boolean);
      return items.length ? JSON.stringify(items) : null;
    }
  } catch {
    // 非 JSON：按换行切分为多条
  }
  const items = raw
    .split(/\r?\n/)
    .map((item) => item.trim())
    .filter(Boolean);
  return items.length ? JSON.stringify(items) : null;
}

/** languages 支持 string[] 或逗号/空白分隔字符串，统一落库为 JSON 数组。 */
function normalizeLanguages(value: unknown): string {
  const items = Array.isArray(value)
    ? value.map((item) => text(item)).filter(Boolean)
    : text(value)
        .split(/[,，\s]+/)
        .map((item) => item.trim())
        .filter(Boolean);
  const unique = [...new Set(items.map((item) => item.toLowerCase()))];
  return JSON.stringify(unique.length ? unique : ['en']);
}

function truthyFlag(value: unknown): 0 | 1 {
  if (value === true || value === 1) return 1;
  const raw = text(value).toLowerCase();
  return raw === '1' || raw === 'true' || raw === 'yes' ? 1 : 0;
}

/** 生成 slug：小写、非字母数字转 -、去首尾 -。 */
function slugify(value: string): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || `page-${Date.now()}`;
}

/** 查同 owner 同语言下可用的 slug（页面唯一约束是 owner+slug+language）。 */
function uniqueSlug(db: ReturnType<typeof getDb>, ownerId: string, base: string, language: string): string {
  let candidate = base;
  for (let index = 2; index <= 50; index += 1) {
    const hit = db
      .prepare('SELECT id FROM site_pages WHERE owner_user_id = ? AND slug = ? AND language = ?')
      .get(ownerId, candidate, language);
    if (!hit) return candidate;
    candidate = `${base}-${index}`;
  }
  return `${base}-${Date.now()}`;
}

// ── 站点档案 ────────────────────────────────────────────────────────────────

const PLATFORMS = ['wordpress', 'shopify', 'custom', 'unknown'] as const;
const LAUNCH_STATUSES = ['planning', 'building', 'live'] as const;
const CONNECTION_STATUSES = ['not_connected', 'connected', 'imported'] as const;

function pickEnum(value: unknown, allowed: readonly string[], fallback: string): string {
  const raw = text(value).toLowerCase();
  return allowed.includes(raw) ? raw : fallback;
}

function readProfile(userId: string): ProfileRow | null {
  const row = getDb()
    .prepare('SELECT * FROM site_profiles WHERE owner_user_id = ?')
    .get(userId) as ProfileRow | undefined;
  return row ?? null;
}

/**
 * 档案出参：
 *   - languages 以数组返回（库里是 JSON 字符串）；
 *   - 同时给 status / note 两个别名（等价 launch_status / notes），
 *     前端不同页面对这两个字段的称呼不一致，两边都认就都不会踩空。
 */
function decorateProfile(
  row: ProfileRow,
): Omit<ProfileRow, 'languages'> & {
  languages: string[];
  status: string;
  note: string | null;
} {
  return {
    ...row,
    languages: parseJsonArray(row.languages),
    status: row.launch_status,
    note: row.notes,
  };
}

website.get('/profile', (c) => {
  ensureWebsiteSchema();
  const user = c.get('user') as AuthUser;
  const profile = readProfile(user.id);
  return c.json({ profile: profile ? decorateProfile(profile) : null });
});

website.put('/profile', async (c) => {
  ensureWebsiteSchema();
  const user = c.get('user') as AuthUser;
  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== 'object') return c.json({ error: '请求体必须是 JSON 对象' }, 400);

  const existing = readProfile(user.id);
  /** 白名单字段：请求里出现就覆盖，没出现就沿用库里现值（没有则 null）。 */
  const field = (key: string): string | null => {
    if (key in body) return optionalText(body[key]);
    if (!existing) return null;
    const current = (existing as unknown as Record<string, unknown>)[key];
    return current === null || current === undefined ? null : String(current);
  };
  /** 别名读写：前端对「上线状态」「备注」分别用过 launch_status/status 与 notes/note。 */
  const hasAlias = (primary: string, alias: string): boolean => primary in body || alias in body;
  const aliasValue = (primary: string, alias: string): unknown =>
    primary in body ? body[primary] : body[alias];

  const payload = {
    domain: field('domain'),
    brand_name: field('brand_name'),
    platform: 'platform' in body
      ? pickEnum(body.platform, PLATFORMS, 'unknown')
      : existing?.platform ?? 'unknown',
    primary_market: field('primary_market'),
    languages: 'languages' in body
      ? normalizeLanguages(body.languages)
      : existing?.languages ?? '["en"]',
    launch_status: hasAlias('launch_status', 'status')
      ? pickEnum(aliasValue('launch_status', 'status'), LAUNCH_STATUSES, 'planning')
      : existing?.launch_status ?? 'planning',
    sitemap_url: field('sitemap_url'),
    gsc_status: 'gsc_status' in body
      ? pickEnum(body.gsc_status, CONNECTION_STATUSES, 'not_connected')
      : existing?.gsc_status ?? 'not_connected',
    ga4_status: 'ga4_status' in body
      ? pickEnum(body.ga4_status, CONNECTION_STATUSES, 'not_connected')
      : existing?.ga4_status ?? 'not_connected',
    notes: hasAlias('notes', 'note') ? optionalText(aliasValue('notes', 'note')) : field('notes'),
  };

  const timestamp = now();
  getDb()
    .prepare(
      `INSERT INTO site_profiles (
        id, owner_user_id, domain, brand_name, platform, primary_market, languages,
        launch_status, sitemap_url, gsc_status, ga4_status, notes, created_at, updated_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(owner_user_id) DO UPDATE SET
        domain = excluded.domain,
        brand_name = excluded.brand_name,
        platform = excluded.platform,
        primary_market = excluded.primary_market,
        languages = excluded.languages,
        launch_status = excluded.launch_status,
        sitemap_url = excluded.sitemap_url,
        gsc_status = excluded.gsc_status,
        ga4_status = excluded.ga4_status,
        notes = excluded.notes,
        updated_at = excluded.updated_at`,
    )
    .run(
      existing?.id ?? randomUUID(),
      user.id,
      payload.domain,
      payload.brand_name,
      payload.platform,
      payload.primary_market,
      payload.languages,
      payload.launch_status,
      payload.sitemap_url,
      payload.gsc_status,
      payload.ga4_status,
      payload.notes,
      existing?.created_at ?? timestamp,
      timestamp,
    );

  const saved = readProfile(user.id);
  return c.json({ profile: saved ? decorateProfile(saved) : null });
});

// ── 关键词资产 ──────────────────────────────────────────────────────────────

website.get('/keywords', (c) => {
  ensureWebsiteSchema();
  const user = c.get('user') as AuthUser;
  const sc = scope(user);
  const engine = text(c.req.query('engine'));
  const coverage = normalizeCoverage(c.req.query('coverage'));
  const cluster = text(c.req.query('cluster'));
  const q = text(c.req.query('q'));

  const filters: string[] = [];
  const params: unknown[] = [...sc.params];
  if (engine) {
    filters.push(' AND engine = ?');
    params.push(engine);
  }
  if (coverage) {
    filters.push(' AND coverage = ?');
    params.push(coverage);
  }
  if (cluster) {
    filters.push(' AND cluster = ?');
    params.push(cluster);
  }
  if (q) {
    filters.push(' AND keyword LIKE ?');
    params.push(`%${q}%`);
  }

  const db = getDb();
  const keywords = db
    .prepare(
      `SELECT * FROM site_keywords WHERE 1=1${sc.sql}${filters.join('')}
       ORDER BY COALESCE(priority, 2) ASC, COALESCE(monthly_volume, 0) DESC, created_at DESC
       LIMIT 500`,
    )
    .all(...params) as KeywordRow[];

  const clusters = db
    .prepare(
      `SELECT cluster AS name,
              COUNT(*) AS count,
              AVG(current_rank) AS avg_rank,
              SUM(COALESCE(clicks_28d, 0)) AS clicks
       FROM site_keywords
       WHERE cluster IS NOT NULL AND TRIM(cluster) != ''${sc.sql}
       GROUP BY cluster
       ORDER BY count DESC, name ASC`,
    )
    .all(...sc.params) as Array<{
    name: string;
    count: number;
    avg_rank: number | null;
    clicks: number | null;
  }>;

  return c.json({
    keywords: keywords.map(decorateKeyword),
    clusters: clusters.map((item) => ({
      name: item.name,
      count: Number(item.count) || 0,
      avg_rank: item.avg_rank === null || item.avg_rank === undefined ? null : round1(Number(item.avg_rank)),
      clicks: item.clicks === null || item.clicks === undefined ? null : Number(item.clicks),
    })),
  });
});

website.post('/keywords', async (c) => {
  ensureWebsiteSchema();
  const user = c.get('user') as AuthUser;
  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  const keyword = text(body?.keyword);
  if (!keyword) return c.json({ error: '关键词必填' }, 400);

  const id = randomUUID();
  const timestamp = now();
  getDb()
    .prepare(
      `INSERT INTO site_keywords (
        id, owner_user_id, keyword, engine, language, target_market, intent,
        monthly_volume, difficulty, status, cluster, priority, current_rank, ranking_url,
        clicks_28d, impressions_28d, ctr, coverage, source, last_checked_at, created_at, updated_at
      ) VALUES (?,?,?,?,?,?,?,?,?,'active',?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      id,
      user.id,
      keyword,
      body?.engine === 'geo' ? 'geo' : 'seo',
      text(body?.language) || 'en',
      optionalText(body?.target_market),
      optionalText(body?.intent),
      integer(body?.monthly_volume),
      integer(body?.difficulty),
      optionalText(body?.cluster),
      normalizePriority(body?.priority),
      integer(body?.current_rank),
      optionalText(body?.ranking_url),
      integer(body?.clicks_28d),
      integer(body?.impressions_28d),
      numeric(body?.ctr),
      normalizeCoverage(body?.coverage) ?? 'none',
      optionalText(body?.source) ?? 'manual',
      optionalText(body?.last_checked_at) ?? timestamp,
      timestamp,
      timestamp,
    );

  const row = getDb().prepare('SELECT * FROM site_keywords WHERE id = ?').get(id) as KeywordRow;
  return c.json({ keyword: decorateKeyword(row) }, 201);
});

/** PATCH /keywords/:id 允许的部分更新字段（全部指标字段 + 基础字段）。 */
const KEYWORD_PATCH_FIELDS = [
  'keyword',
  'engine',
  'language',
  'target_market',
  'intent',
  'monthly_volume',
  'difficulty',
  'cluster',
  'priority',
  'current_rank',
  'ranking_url',
  'clicks_28d',
  'impressions_28d',
  'ctr',
  'coverage',
  'source',
  'status',
  'last_checked_at',
] as const;

const KEYWORD_TEXT_FIELDS = new Set<string>([
  'keyword',
  'engine',
  'language',
  'target_market',
  'intent',
  'cluster',
  'ranking_url',
  'source',
  'status',
  'last_checked_at',
]);

const KEYWORD_REAL_FIELDS = new Set<string>(['ctr']);

/** 指标字段里需要整体取整的（排名/点击/展示/搜索量/难度/优先级）。 */
const KEYWORD_INT_FIELDS = new Set<string>([
  'monthly_volume',
  'difficulty',
  'priority',
  'current_rank',
  'clicks_28d',
  'impressions_28d',
]);

website.patch('/keywords/:id', async (c) => {
  ensureWebsiteSchema();
  const user = c.get('user') as AuthUser;
  const id = c.req.param('id');
  const row = getDb().prepare('SELECT * FROM site_keywords WHERE id = ?').get(id) as KeywordRow | undefined;
  if (!row) return c.json({ error: '关键词不存在' }, 404);
  if (user.role !== 'admin' && row.owner_user_id !== user.id) return c.json({ error: '无权限' }, 403);

  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== 'object') return c.json({ error: '请求体必须是 JSON 对象' }, 400);

  const assignments: string[] = [];
  const params: unknown[] = [];
  for (const field of KEYWORD_PATCH_FIELDS) {
    if (!(field in body)) continue;
    const raw = body[field];
    let value: unknown;
    if (field === 'coverage') {
      const coverage = normalizeCoverage(raw);
      if (!coverage) return c.json({ error: '覆盖率只能是 none / planned / live' }, 400);
      value = coverage;
    } else if (field === 'priority') {
      value = normalizePriority(raw, row.priority ?? 2);
    } else if (KEYWORD_TEXT_FIELDS.has(field)) {
      value = field === 'keyword' || field === 'engine' || field === 'language'
        ? optionalText(raw) ?? row[field as 'keyword' | 'engine' | 'language']
        : optionalText(raw);
    } else if (KEYWORD_REAL_FIELDS.has(field)) {
      value = numeric(raw);
    } else if (KEYWORD_INT_FIELDS.has(field)) {
      value = integer(raw);
    } else {
      value = optionalText(raw);
    }
    assignments.push(`${field} = ?`);
    params.push(value);
  }

  if (assignments.length === 0) return c.json({ keyword: decorateKeyword(row) });
  assignments.push('updated_at = ?');
  params.push(now());
  getDb().prepare(`UPDATE site_keywords SET ${assignments.join(', ')} WHERE id = ?`).run(...params, id);

  const saved = getDb().prepare('SELECT * FROM site_keywords WHERE id = ?').get(id) as KeywordRow;
  return c.json({ keyword: decorateKeyword(saved) });
});

website.delete('/keywords/:id', (c) => {
  ensureWebsiteSchema();
  const user = c.get('user') as AuthUser;
  const id = c.req.param('id');
  const row = getDb().prepare('SELECT * FROM site_keywords WHERE id = ?').get(id) as
    | { owner_user_id: string }
    | undefined;
  if (!row) return c.json({ error: '关键词不存在' }, 404);
  if (user.role !== 'admin' && row.owner_user_id !== user.id) return c.json({ error: '无权限' }, 403);
  getDb().prepare('DELETE FROM site_keywords WHERE id = ?').run(id);
  return c.json({ ok: true });
});

/**
 * 批量导入关键词表（通常是建站专家从 GSC / Ahrefs / Semrush 导出后清洗的结果）。
 * upsert 键：(owner_user_id, keyword, engine, language)；已存在则只更新本次提供的非空字段。
 */
website.post('/keywords/import', async (c) => {
  ensureWebsiteSchema();
  const user = c.get('user') as AuthUser;
  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  const rawRows = body?.rows;
  if (!Array.isArray(rawRows)) return c.json({ error: 'rows 必须是数组' }, 400);

  const engine = body?.engine === 'geo' ? 'geo' : 'seo';
  const db = getDb();
  const timestamp = now();

  const findStmt = db.prepare(
    'SELECT * FROM site_keywords WHERE owner_user_id = ? AND keyword = ? AND engine = ? AND language = ?',
  );
  const insertStmt = db.prepare(
    `INSERT INTO site_keywords (
      id, owner_user_id, keyword, engine, language, target_market, intent,
      monthly_volume, difficulty, status, cluster, priority, current_rank, ranking_url,
      clicks_28d, impressions_28d, ctr, coverage, source, last_checked_at, created_at, updated_at
    ) VALUES (?,?,?,?,?,?,?,?,?,'active',?,?,?,?,?,?,?,?,?,?,?,?)`,
  );

  let created = 0;
  let updated = 0;
  let skipped = 0;
  const errors: string[] = [];
  const pushError = (message: string): void => {
    if (errors.length < 20) errors.push(message);
  };

  const runImport = db.transaction(() => {
    rawRows.forEach((raw, index) => {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        skipped += 1;
        pushError(`第 ${index + 1} 行不是对象，已跳过`);
        return;
      }
      const row = raw as Record<string, unknown>;
      const keyword = text(row.keyword);
      if (!keyword) {
        skipped += 1;
        pushError(`第 ${index + 1} 行缺少 keyword`);
        return;
      }
      const language = text(row.language) || 'en';
      const values = {
        cluster: optionalText(row.cluster),
        intent: optionalText(row.intent),
        target_market: optionalText(row.target_market ?? row.market),
        monthly_volume: integer(row.monthly_volume ?? row.volume),
        difficulty: integer(row.difficulty),
        current_rank: integer(row.current_rank ?? row.rank),
        ranking_url: optionalText(row.ranking_url ?? row.url),
        clicks_28d: integer(row.clicks_28d ?? row.clicks),
        impressions_28d: integer(row.impressions_28d ?? row.impressions),
        ctr: numeric(row.ctr),
        coverage: normalizeCoverage(row.coverage),
        priority: integer(row.priority),
        source: optionalText(row.source),
      };

      const existing = findStmt.get(user.id, keyword, engine, language) as KeywordRow | undefined;
      if (existing) {
        const assignments: string[] = [];
        const params: unknown[] = [];
        for (const [field, value] of Object.entries(values)) {
          if (value === null) continue;
          assignments.push(`${field} = ?`);
          params.push(value);
        }
        assignments.push('last_checked_at = ?', 'updated_at = ?');
        params.push(timestamp, timestamp);
        db.prepare(`UPDATE site_keywords SET ${assignments.join(', ')} WHERE id = ?`).run(...params, existing.id);
        updated += 1;
        return;
      }

      insertStmt.run(
        randomUUID(),
        user.id,
        keyword,
        engine,
        language,
        values.target_market,
        values.intent,
        values.monthly_volume,
        values.difficulty,
        values.cluster,
        normalizePriority(values.priority),
        values.current_rank,
        values.ranking_url,
        values.clicks_28d,
        values.impressions_28d,
        values.ctr,
        values.coverage ?? 'none',
        values.source ?? 'import',
        timestamp,
        timestamp,
        timestamp,
      );
      created += 1;
    });
  });
  runImport();

  return c.json({ created, updated, skipped, errors });
});

// ── 诊断：内容缺口 / 临界排名 / 关键词自相残杀 / 主题簇覆盖 ──────────────────

website.get('/diagnostics', (c) => {
  ensureWebsiteSchema();
  const user = c.get('user') as AuthUser;
  const sc = scope(user);
  const db = getDb();

  // 缺口语义：有量但**尚未被任何页面承接**。已有 current_rank 说明线上已有页面在排名，
  // 再算成缺口就是假缺口，会让老板派错活，所以必须 current_rank IS NULL。
  const gaps = db
    .prepare(
      `SELECT * FROM site_keywords
       WHERE coverage = 'none' AND COALESCE(monthly_volume, 0) >= 50
         AND current_rank IS NULL${sc.sql}
       ORDER BY COALESCE(monthly_volume, 0) DESC
       LIMIT 20`,
    )
    .all(...sc.params) as KeywordRow[];

  const striking = db
    .prepare(
      `SELECT * FROM site_keywords
       WHERE current_rank IS NOT NULL AND current_rank BETWEEN 11 AND 20${sc.sql}
       ORDER BY current_rank ASC
       LIMIT 20`,
    )
    .all(...sc.params) as KeywordRow[];

  const groups = db
    .prepare(
      `SELECT MIN(target_keyword) AS keyword, COUNT(*) AS n
       FROM site_pages
       WHERE target_keyword IS NOT NULL AND TRIM(target_keyword) != ''${sc.sql}
       GROUP BY LOWER(TRIM(target_keyword))
       HAVING COUNT(*) >= 2
       ORDER BY n DESC
       LIMIT 20`,
    )
    .all(...sc.params) as Array<{ keyword: string; n: number }>;

  const pageStmt = db.prepare(
    `SELECT id, title, slug, status FROM site_pages
     WHERE LOWER(TRIM(target_keyword)) = LOWER(TRIM(?))${sc.sql}
     ORDER BY updated_at DESC
     LIMIT 10`,
  );
  const cannibalization = groups.map((group) => ({
    keyword: group.keyword,
    pages: pageStmt.all(group.keyword, ...sc.params) as Array<{
      id: string;
      title: string;
      slug: string;
      status: string;
    }>,
  }));

  const clusters = db
    .prepare(
      `SELECT cluster AS name,
              COUNT(*) AS keywords,
              SUM(CASE WHEN coverage = 'live' THEN 1 ELSE 0 END) AS covered,
              SUM(CASE WHEN coverage = 'none' AND COALESCE(monthly_volume, 0) >= 50
                        AND current_rank IS NULL THEN 1 ELSE 0 END) AS gap
       FROM site_keywords
       WHERE cluster IS NOT NULL AND TRIM(cluster) != ''${sc.sql}
       GROUP BY cluster
       ORDER BY keywords DESC, name ASC
       LIMIT 50`,
    )
    .all(...sc.params) as Array<{
    name: string;
    keywords: number;
    covered: number | null;
    gap: number | null;
  }>;

  return c.json({
    // gaps / striking 直接给关键词行，并补 keyword_id / volume / rank 三个便捷别名
    gaps: gaps.map((row) => ({
      ...decorateKeyword(row),
      keyword_id: row.id,
      volume: row.monthly_volume,
      rank: row.current_rank,
    })),
    striking: striking.map((row) => ({
      ...decorateKeyword(row),
      keyword_id: row.id,
      volume: row.monthly_volume,
      rank: row.current_rank,
    })),
    cannibalization,
    clusters: clusters.map((item) => ({
      name: item.name,
      keywords: Number(item.keywords) || 0,
      covered: Number(item.covered ?? 0),
      gap: Number(item.gap ?? 0),
    })),
  });
});

// ── 页面台账（保留原有能力）─────────────────────────────────────────────────

const PAGE_TYPES: Record<string, string> = {
  product: '产品页',
  solution: '解决方案页',
  faq: 'FAQ 页',
  factory: '工厂实力页',
  about: '关于我们',
};

/** 按页面类型生成 JSON-LD（结构化数据——GEO 的核心：让 AI 引擎能引用）。 */
function buildJsonLd(pageType: string, title: string, description: string, keyword: string | null): string {
  const base = {
    '@context': 'https://schema.org',
    '@type': 'Product',
    name: title,
    description: description || title,
    keywords: keyword || undefined,
    brand: { '@type': 'Brand', name: 'Sanshi' },
    manufacturer: {
      '@type': 'Organization',
      name: 'Cangzhou Sanshi Pipe Fitting Co., Ltd.',
      address: { '@type': 'PostalAddress', addressCountry: 'CN', addressRegion: 'Hebei' },
    },
  };
  if (pageType === 'faq') {
    return JSON.stringify(
      {
        '@context': 'https://schema.org',
        '@type': 'FAQPage',
        mainEntity: [
          {
            '@type': 'Question',
            name: title,
            acceptedAnswer: { '@type': 'Answer', text: description || title },
          },
        ],
      },
      null,
      2,
    );
  }
  if (pageType === 'factory' || pageType === 'about') {
    return JSON.stringify(
      {
        '@context': 'https://schema.org',
        '@type': 'Organization',
        name: title,
        description,
        address: { '@type': 'PostalAddress', addressCountry: 'CN', addressRegion: 'Hebei, Cangzhou' },
      },
      null,
      2,
    );
  }
  return JSON.stringify(base, null, 2);
}

/** schema_type → 台账 page_type 映射（brief 转页面时使用）。 */
function pageTypeFromSchema(schemaType: string | null): string {
  const normalized = text(schemaType).toLowerCase();
  if (normalized === 'faqpage') return 'faq';
  if (normalized === 'organization') return 'factory';
  if (normalized === 'article') return 'solution';
  return 'product';
}

website.get('/pages', (c) => {
  ensureWebsiteSchema();
  const user = c.get('user') as AuthUser;
  const sc = scope(user);
  const rows = getDb()
    .prepare(`SELECT * FROM site_pages WHERE 1=1${sc.sql} ORDER BY updated_at DESC LIMIT 300`)
    .all(...sc.params);
  return c.json({ pages: rows, page_types: PAGE_TYPES });
});

website.post('/pages', async (c) => {
  ensureWebsiteSchema();
  const user = c.get('user') as AuthUser;
  const body = (await c.req.json().catch(() => null)) as {
    page_type?: string;
    slug?: string;
    language?: string;
    title?: string;
    meta_description?: string;
    h1?: string;
    body_markdown?: string;
    target_keyword?: string;
    geo_question?: string;
  } | null;
  const title = String(body?.title ?? '').trim();
  const slug = String(body?.slug ?? '').trim();
  if (!title || !slug) return c.json({ error: '标题与 slug 必填' }, 400);
  const pageType = PAGE_TYPES[body?.page_type ?? ''] ? String(body?.page_type) : 'product';
  const language = String(body?.language ?? 'en').trim() || 'en';
  const desc = String(body?.meta_description ?? '').trim();

  const id = randomUUID();
  try {
    getDb()
      .prepare(
        `INSERT INTO site_pages (id, owner_user_id, page_type, slug, language, title, meta_description, h1, body_markdown, jsonld, target_keyword, geo_question, status, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,'draft',?,?)`,
      )
      .run(
        id, user.id, pageType, slug, language, title,
        desc || null,
        String(body?.h1 ?? '').trim() || title,
        String(body?.body_markdown ?? '').trim() || null,
        buildJsonLd(pageType, title, desc, body?.target_keyword?.trim() || null),
        String(body?.target_keyword ?? '').trim() || null,
        String(body?.geo_question ?? '').trim() || null,
        now(), now(),
      );
  } catch (err) {
    if (String(err).includes('UNIQUE')) {
      return c.json({ error: '同名 slug 已存在（同语言）' }, 400);
    }
    throw err;
  }
  const row = getDb().prepare('SELECT * FROM site_pages WHERE id = ?').get(id);
  return c.json({ page: row }, 201);
});

const PAGE_TRANSITIONS: Record<string, string[]> = {
  draft: ['pending_review', 'canceled'],
  pending_review: ['approved', 'draft', 'canceled'],
  approved: ['exported', 'canceled'],
  exported: [],
  canceled: ['draft'],
};

website.post('/pages/:id/status', async (c) => {
  ensureWebsiteSchema();
  const user = c.get('user') as AuthUser;
  const body = (await c.req.json().catch(() => null)) as { status?: string } | null;
  const next = String(body?.status ?? '');
  const id = c.req.param('id');
  const row = getDb().prepare('SELECT * FROM site_pages WHERE id = ?').get(id) as
    | { owner_user_id: string; status: string }
    | undefined;
  if (!row) return c.json({ error: '页面不存在' }, 404);
  if (user.role !== 'admin' && row.owner_user_id !== user.id) return c.json({ error: '无权限' }, 403);
  if (!(PAGE_TRANSITIONS[row.status] ?? []).includes(next)) {
    return c.json({ error: `不允许从 ${row.status} 变更为 ${next}` }, 400);
  }
  getDb()
    .prepare('UPDATE site_pages SET status = ?, updated_at = ? WHERE id = ?')
    .run(next, now(), id);
  return c.json({ ok: true });
});

website.delete('/pages/:id', (c) => {
  ensureWebsiteSchema();
  const user = c.get('user') as AuthUser;
  const id = c.req.param('id');
  const row = getDb().prepare('SELECT * FROM site_pages WHERE id = ?').get(id) as
    | { owner_user_id: string }
    | undefined;
  if (!row) return c.json({ error: '页面不存在' }, 404);
  if (user.role !== 'admin' && row.owner_user_id !== user.id) return c.json({ error: '无权限' }, 403);
  getDb().prepare('DELETE FROM site_pages WHERE id = ?').run(id);
  return c.json({ ok: true });
});

// ── 内容 brief 流水线 ───────────────────────────────────────────────────────

const BRIEF_STATUSES = [
  'backlog',
  'assigned',
  'drafting',
  'review',
  'approved',
  'published',
  'recheck',
  'canceled',
] as const;

type BriefStatus = (typeof BRIEF_STATUSES)[number];

/** brief 状态机：只允许这些迁移，其余一律 400。 */
const BRIEF_TRANSITIONS: Record<string, BriefStatus[]> = {
  backlog: ['assigned', 'canceled'],
  assigned: ['drafting', 'canceled'],
  drafting: ['review', 'canceled'],
  review: ['approved', 'drafting', 'canceled'],
  approved: ['published', 'canceled'],
  published: ['recheck'],
  recheck: ['published', 'canceled'],
  canceled: [],
};

/**
 * brief 出参：
 *   - outline / faq_questions / internal_links 保持库里的 JSON 字符串（前端按字符串直出到会话消息）；
 *   - 同时给 *_list 数组，方便按条渲染；
 *   - priority 为数字 1|2|3，priority_value 与之同值。
 */
function decorateBrief(
  row: BriefRow,
): Omit<BriefRow, 'priority'> & {
  priority: number;
  priority_value: number;
  outline_list: string[];
  faq_questions_list: string[];
  internal_links_list: string[];
} {
  const level = priorityNumber(row.priority);
  return {
    ...row,
    priority: level,
    priority_value: level,
    outline_list: parseJsonArray(row.outline),
    faq_questions_list: parseJsonArray(row.faq_questions),
    internal_links_list: parseJsonArray(row.internal_links),
  };
}

function emptyBriefCounts(): Record<BriefStatus, number> {
  return {
    backlog: 0,
    assigned: 0,
    drafting: 0,
    review: 0,
    approved: 0,
    published: 0,
    recheck: 0,
    canceled: 0,
  };
}

website.get('/briefs', (c) => {
  ensureWebsiteSchema();
  const user = c.get('user') as AuthUser;
  const sc = scope(user);
  const status = text(c.req.query('status'));
  const db = getDb();

  const rows = db
    .prepare(
      `SELECT * FROM site_briefs WHERE 1=1${sc.sql}${status ? ' AND status = ?' : ''}
       ORDER BY COALESCE(priority, 2) ASC, COALESCE(due_at, '9999-12-31') ASC, created_at DESC
       LIMIT 500`,
    )
    .all(...(status ? [...sc.params, status] : sc.params)) as BriefRow[];

  const counts = emptyBriefCounts();
  const grouped = db
    .prepare(`SELECT status, COUNT(*) AS n FROM site_briefs WHERE 1=1${sc.sql} GROUP BY status`)
    .all(...sc.params) as Array<{ status: string; n: number }>;
  for (const item of grouped) {
    if ((BRIEF_STATUSES as readonly string[]).includes(item.status)) {
      counts[item.status as BriefStatus] = Number(item.n) || 0;
    }
  }

  return c.json({ briefs: rows.map(decorateBrief), counts });
});

website.post('/briefs', async (c) => {
  ensureWebsiteSchema();
  const user = c.get('user') as AuthUser;
  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  const primaryKeyword = text(body?.primary_keyword);
  if (!primaryKeyword) return c.json({ error: '主关键词（primary_keyword）必填' }, 400);

  const title = text(body?.title) || primaryKeyword;
  const id = randomUUID();
  const timestamp = now();

  getDb()
    .prepare(
      `INSERT INTO site_briefs (
        id, owner_user_id, keyword_id, primary_keyword, title, intent, outline, faq_questions,
        schema_type, internal_links, target_words, priority, status, assignee, due_at, page_id,
        note, created_at, updated_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,'backlog',?,?,?,?,?,?)`,
    )
    .run(
      id,
      user.id,
      optionalText(body?.keyword_id),
      primaryKeyword,
      title,
      optionalText(body?.intent),
      jsonArrayOrNull(body?.outline),
      jsonArrayOrNull(body?.faq_questions),
      text(body?.schema_type) || 'Product',
      jsonArrayOrNull(body?.internal_links),
      integer(body?.target_words),
      normalizePriority(body?.priority),
      optionalText(body?.assignee),
      optionalText(body?.due_at),
      optionalText(body?.page_id),
      optionalText(body?.note),
      timestamp,
      timestamp,
    );

  const row = getDb().prepare('SELECT * FROM site_briefs WHERE id = ?').get(id) as BriefRow;
  return c.json({ brief: decorateBrief(row) }, 201);
});

/** brief 可编辑字段（status 只能走 /briefs/:id/status 状态机）。 */
const BRIEF_TEXT_FIELDS = [
  'keyword_id',
  'primary_keyword',
  'title',
  'intent',
  'schema_type',
  'assignee',
  'due_at',
  'page_id',
  'note',
] as const;

const BRIEF_ARRAY_FIELDS = ['outline', 'faq_questions', 'internal_links'] as const;

website.patch('/briefs/:id', async (c) => {
  ensureWebsiteSchema();
  const user = c.get('user') as AuthUser;
  const id = c.req.param('id');
  const row = getDb().prepare('SELECT * FROM site_briefs WHERE id = ?').get(id) as BriefRow | undefined;
  if (!row) return c.json({ error: '内容 brief 不存在' }, 404);
  if (user.role !== 'admin' && row.owner_user_id !== user.id) return c.json({ error: '无权限' }, 403);

  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== 'object') return c.json({ error: '请求体必须是 JSON 对象' }, 400);

  const assignments: string[] = [];
  const params: unknown[] = [];

  for (const field of BRIEF_TEXT_FIELDS) {
    if (!(field in body)) continue;
    const value = optionalText(body[field]);
    if ((field === 'primary_keyword' || field === 'title') && !value) {
      return c.json({ error: `${field === 'title' ? '标题' : '主关键词'}不能为空` }, 400);
    }
    assignments.push(`${field} = ?`);
    params.push(value);
  }
  for (const field of BRIEF_ARRAY_FIELDS) {
    if (!(field in body)) continue;
    assignments.push(`${field} = ?`);
    params.push(jsonArrayOrNull(body[field]));
  }
  if ('target_words' in body) {
    assignments.push('target_words = ?');
    params.push(integer(body.target_words));
  }
  if ('priority' in body) {
    assignments.push('priority = ?');
    params.push(normalizePriority(body.priority, row.priority ?? 2));
  }

  if (assignments.length === 0) return c.json({ brief: decorateBrief(row) });
  assignments.push('updated_at = ?');
  params.push(now());
  getDb().prepare(`UPDATE site_briefs SET ${assignments.join(', ')} WHERE id = ?`).run(...params, id);

  const saved = getDb().prepare('SELECT * FROM site_briefs WHERE id = ?').get(id) as BriefRow;
  return c.json({ brief: decorateBrief(saved) });
});

/**
 * brief 状态流转；转 published 时落真实上线 URL，并（首次）自动建台账页面。
 * 关键约束：published 必须带真实 URL——不填就是没上线，不允许凭空标记已发布。
 */
website.post('/briefs/:id/status', async (c) => {
  ensureWebsiteSchema();
  const user = c.get('user') as AuthUser;
  const id = c.req.param('id');
  const db = getDb();
  const brief = db.prepare('SELECT * FROM site_briefs WHERE id = ?').get(id) as BriefRow | undefined;
  if (!brief) return c.json({ error: '内容 brief 不存在' }, 404);
  if (user.role !== 'admin' && brief.owner_user_id !== user.id) return c.json({ error: '无权限' }, 403);

  const body = (await c.req.json().catch(() => null)) as {
    status?: string;
    page?: { slug?: string; title?: string; published_url?: string; word_count?: number };
  } | null;
  const next = text(body?.status) as BriefStatus;
  if (!(BRIEF_STATUSES as readonly string[]).includes(next)) {
    return c.json({ error: `状态只能是 ${BRIEF_STATUSES.join(' / ')}` }, 400);
  }
  if (!(BRIEF_TRANSITIONS[brief.status] ?? []).includes(next)) {
    return c.json({ error: `不允许从 ${brief.status} 变更为 ${next}` }, 400);
  }

  const timestamp = now();
  const assignments: string[] = ['status = ?'];
  const params: unknown[] = [next];

  if (next === 'assigned') {
    assignments.push('assignee = ?');
    params.push(optionalText(brief.assignee) ?? 'staff-website');
  }

  if (next === 'published') {
    const publishedUrl = text(body?.page?.published_url);
    if (!publishedUrl) return c.json({ error: '请填写已上线页面的真实 URL' }, 400);

    const pageTitle = text(body?.page?.title) || brief.title;
    const wordCount = integer(body?.page?.word_count);
    const schemaType = text(brief.schema_type) || 'Product';

    if (brief.page_id) {
      // 已有台账页面：补真实上线信息，状态同步为 exported
      db.prepare(
        `UPDATE site_pages
         SET status = 'exported', published_url = ?, published_at = COALESCE(published_at, ?),
             word_count = COALESCE(?, word_count), updated_at = ?
         WHERE id = ?`,
      ).run(publishedUrl, timestamp, wordCount, timestamp, brief.page_id);
    } else {
      const language = 'en';
      const baseSlug = text(body?.page?.slug) || slugify(pageTitle);
      const slug = uniqueSlug(db, brief.owner_user_id, baseSlug, language);
      const pageType = pageTypeFromSchema(schemaType);
      const pageId = randomUUID();
      db.prepare(
        `INSERT INTO site_pages (
          id, owner_user_id, page_type, slug, language, title, meta_description, h1,
          body_markdown, jsonld, target_keyword, geo_question, status, created_at, updated_at,
          published_url, published_at, word_count, schema_type
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,'exported',?,?,?,?,?,?)`,
      ).run(
        pageId,
        brief.owner_user_id,
        pageType,
        slug,
        language,
        pageTitle,
        null,
        null,
        null,
        buildJsonLd(pageType, pageTitle, '', brief.primary_keyword),
        brief.primary_keyword,
        null,
        timestamp,
        timestamp,
        publishedUrl,
        timestamp,
        wordCount ?? brief.target_words ?? null,
        schemaType,
      );
      assignments.push('page_id = ?');
      params.push(pageId);
    }
  }

  assignments.push('updated_at = ?');
  params.push(timestamp);
  db.prepare(`UPDATE site_briefs SET ${assignments.join(', ')} WHERE id = ?`).run(...params, id);

  const saved = db.prepare('SELECT * FROM site_briefs WHERE id = ?').get(id) as BriefRow;
  return c.json({ ok: true, brief: decorateBrief(saved) });
});

website.delete('/briefs/:id', (c) => {
  ensureWebsiteSchema();
  const user = c.get('user') as AuthUser;
  const id = c.req.param('id');
  const row = getDb().prepare('SELECT * FROM site_briefs WHERE id = ?').get(id) as
    | { owner_user_id: string }
    | undefined;
  if (!row) return c.json({ error: '内容 brief 不存在' }, 404);
  if (user.role !== 'admin' && row.owner_user_id !== user.id) return c.json({ error: '无权限' }, 403);
  getDb().prepare('DELETE FROM site_briefs WHERE id = ?').run(id);
  return c.json({ ok: true });
});

// ── GEO 抽查：提问集与引用记录 ──────────────────────────────────────────────

const GEO_STAGES = ['awareness', 'comparison', 'verification', 'transaction'] as const;
const GEO_ENGINES = ['chatgpt', 'perplexity', 'google_ai_overview', 'gemini', 'copilot', 'other'] as const;

/**
 * 引擎名归一：常见写法收敛到统一 key，未知引擎**原样保留**（不硬塞成 chatgpt，
 * 否则分引擎引用率就是假数据）。
 */
function normalizeEngine(value: unknown): string {
  const raw = text(value)
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  if (!raw) return 'chatgpt';
  if ((GEO_ENGINES as readonly string[]).includes(raw)) return raw;
  const aliases: Record<string, string> = {
    google: 'google_ai_overview',
    google_aio: 'google_ai_overview',
    ai_overview: 'google_ai_overview',
    google_ai_overviews: 'google_ai_overview',
    openai: 'chatgpt',
    gpt: 'chatgpt',
    gpt4: 'chatgpt',
    bing: 'copilot',
    bing_copilot: 'copilot',
  };
  return aliases[raw] ?? raw;
}

/** 提问阶段：已知枚举收敛为小写，未知写法原样保留（前端是自由文本输入）。 */
function normalizeStage(value: unknown): string {
  const raw = text(value);
  if (!raw) return 'comparison';
  const lowered = raw.toLowerCase();
  return (GEO_STAGES as readonly string[]).includes(lowered) ? lowered : raw;
}

/**
 * 抽查记录出参：
 *   - `competitors` **主字段就是数组**（与入库 JSON 一致，长期契约）；
 *   - 逗号串只作为展示别名 `competitors_text`，`competitors_list` 保留同值数组；
 *   - 兼容别名：mentioned(布尔)、url、note（主字段仍是 brand_mentioned/cited_url/notes）。
 */
function decorateCitation(
  row: CitationRow & { prompt?: string | null },
): Omit<CitationRow, 'competitors'> & {
  prompt?: string | null;
  mentioned: boolean;
  url: string | null;
  note: string | null;
  competitors: string[];
  competitors_text: string;
  competitors_list: string[];
} {
  const competitorsList = parseJsonArray(row.competitors);
  return {
    ...row,
    mentioned: Number(row.brand_mentioned) === 1,
    url: row.cited_url,
    note: row.notes,
    competitors: competitorsList,
    competitors_text: competitorsList.join(', '),
    competitors_list: competitorsList,
  };
}

/** 竞品列表：数组或「逗号/换行」分隔的字符串都能吃下，落库统一 JSON 数组。 */
function competitorListOrNull(value: unknown): string | null {
  if (Array.isArray(value)) return jsonArrayOrNull(value);
  const raw = text(value);
  if (!raw) return null;
  const items = raw
    .split(/[,，;；\n]/)
    .map((item) => item.trim())
    .filter(Boolean);
  return items.length ? JSON.stringify(items) : null;
}

website.get('/geo/prompts', (c) => {
  ensureWebsiteSchema();
  const user = c.get('user') as AuthUser;
  const sc = scope(user, 'p.owner_user_id');
  const db = getDb();

  const prompts = db
    .prepare(
      `SELECT p.*,
              (SELECT COUNT(*) FROM geo_citations c WHERE c.prompt_id = p.id) AS checks,
              (SELECT COUNT(*) FROM geo_citations c WHERE c.prompt_id = p.id AND c.brand_mentioned = 1) AS citations,
              (SELECT MAX(c.checked_at) FROM geo_citations c WHERE c.prompt_id = p.id) AS last_checked_at
       FROM geo_prompts p
       WHERE 1=1${sc.sql}
       ORDER BY COALESCE(p.priority, 2) ASC, p.created_at DESC
       LIMIT 500`,
    )
    .all(...sc.params) as Array<PromptRow & {
    checks: number;
    citations: number | null;
    last_checked_at: string | null;
  }>;

  const engines = db
    .prepare(
      `SELECT engine,
              COUNT(*) AS checks,
              SUM(CASE WHEN brand_mentioned = 1 THEN 1 ELSE 0 END) AS citations
       FROM geo_citations
       WHERE 1=1${scope(user).sql}
       GROUP BY engine
       ORDER BY checks DESC`,
    )
    .all(...scope(user).params) as Array<{ engine: string; checks: number; citations: number | null }>;

  return c.json({
    prompts: prompts.map((item) => {
      const checks = Number(item.checks) || 0;
      const citations = Number(item.citations ?? 0);
      return { ...item, checks, citations, rate: percent(citations, checks) };
    }),
    engines: engines.map((item) => {
      const checks = Number(item.checks) || 0;
      const citations = Number(item.citations ?? 0);
      return { engine: item.engine, checks, citations, rate: percent(citations, checks) };
    }),
  });
});

website.post('/geo/prompts', async (c) => {
  ensureWebsiteSchema();
  const user = c.get('user') as AuthUser;
  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  const prompt = text(body?.prompt);
  if (!prompt) return c.json({ error: 'GEO 提问内容必填' }, 400);

  const id = randomUUID();
  const timestamp = now();
  getDb()
    .prepare(
      `INSERT INTO geo_prompts (id, owner_user_id, prompt, stage, market, language, priority, status, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,'active',?,?)`,
    )
    .run(
      id,
      user.id,
      prompt,
      normalizeStage(body?.stage),
      optionalText(body?.market),
      text(body?.language).toLowerCase() || 'en',
      normalizePriority(body?.priority),
      timestamp,
      timestamp,
    );

  const row = getDb().prepare('SELECT * FROM geo_prompts WHERE id = ?').get(id) as PromptRow;
  return c.json({ prompt: row }, 201);
});

website.delete('/geo/prompts/:id', (c) => {
  ensureWebsiteSchema();
  const user = c.get('user') as AuthUser;
  const id = c.req.param('id');
  const db = getDb();
  const row = db.prepare('SELECT * FROM geo_prompts WHERE id = ?').get(id) as
    | { owner_user_id: string }
    | undefined;
  if (!row) return c.json({ error: 'GEO 提问不存在' }, 404);
  if (user.role !== 'admin' && row.owner_user_id !== user.id) return c.json({ error: '无权限' }, 403);

  const cascade = db.transaction(() => {
    db.prepare('DELETE FROM geo_citations WHERE prompt_id = ?').run(id);
    db.prepare('DELETE FROM geo_prompts WHERE id = ?').run(id);
  });
  cascade();
  return c.json({ ok: true });
});

website.post('/geo/citations', async (c) => {
  ensureWebsiteSchema();
  const user = c.get('user') as AuthUser;
  const db = getDb();
  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;

  const promptId = text(body?.prompt_id);
  if (!promptId) return c.json({ error: 'prompt_id 必填' }, 400);
  const prompt = db.prepare('SELECT * FROM geo_prompts WHERE id = ?').get(promptId) as PromptRow | undefined;
  if (!prompt) return c.json({ error: 'GEO 提问不存在' }, 404);
  if (user.role !== 'admin' && prompt.owner_user_id !== user.id) {
    return c.json({ error: '无权限：该提问不属于当前账号' }, 403);
  }

  const id = randomUUID();
  const timestamp = now();
  // owner 取提问的归属人：普通用户写自己的抽查，admin 代写时数据仍归原 owner，
  // 这样 owner 自己看板上的引用率不会被 admin 的操作「藏起来」。
  db.prepare(
    `INSERT INTO geo_citations (
      id, owner_user_id, prompt_id, engine, checked_at, brand_mentioned,
      cited_url, competitors, evidence, notes, created_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    id,
    prompt.owner_user_id,
    promptId,
    normalizeEngine(body?.engine),
    optionalText(body?.checked_at) ?? timestamp,
    truthyFlag(body?.brand_mentioned ?? body?.mentioned),
    optionalText(body?.cited_url ?? body?.url),
    competitorListOrNull(body?.competitors),
    optionalText(body?.evidence),
    optionalText(body?.notes ?? body?.note),
    timestamp,
  );

  const row = db.prepare('SELECT * FROM geo_citations WHERE id = ?').get(id) as CitationRow;
  return c.json({ citation: decorateCitation(row) }, 201);
});

website.get('/geo/citations', (c) => {
  ensureWebsiteSchema();
  const user = c.get('user') as AuthUser;
  const db = getDb();
  const promptId = text(c.req.query('prompt_id'));
  const limitRaw = integer(c.req.query('limit'));
  const limit = Math.min(200, Math.max(1, limitRaw ?? 50));
  // 联表查询必须用带表别名的隔离片段，否则 owner_user_id 有歧义
  const scoped = scope(user, 'c.owner_user_id');

  const rows = db
    .prepare(
      `SELECT c.*, p.prompt AS prompt
       FROM geo_citations c
       LEFT JOIN geo_prompts p ON p.id = c.prompt_id
       WHERE 1=1${scoped.sql}${promptId ? ' AND c.prompt_id = ?' : ''}
       ORDER BY c.checked_at DESC
       LIMIT ?`,
    )
    .all(...(promptId ? [...scoped.params, promptId, limit] : [...scoped.params, limit])) as Array<
    CitationRow & { prompt: string | null }
  >;

  return c.json({ citations: rows.map(decorateCitation) });
});

// ── 技术 SEO 规则体检 ───────────────────────────────────────────────────────

type Severity = 'critical' | 'warning' | 'info';

interface AuditIssue {
  page_id: string;
  page_title: string;
  slug: string;
  severity: Severity;
  code: string;
  message: string;
}

interface AuditSummary {
  pages: number;
  avg_score: number | null;
  critical: number;
  warning: number;
  last_run: string | null;
}

/** 单页规则体检：规则全部确定性、可复核，不接受主观评分。 */
function auditPage(page: PageRow): AuditIssue[] {
  const issues: AuditIssue[] = [];
  const push = (severity: Severity, code: string, message: string): void => {
    issues.push({
      page_id: page.id,
      page_title: page.title,
      slug: page.slug,
      severity,
      code,
      message,
    });
  };

  const title = text(page.title);
  const description = text(page.meta_description);
  const h1 = text(page.h1);
  const jsonld = text(page.jsonld);
  const targetKeyword = text(page.target_keyword);
  const slug = text(page.slug);
  const body = text(page.body_markdown);

  // meta description
  if (!description) {
    push('critical', 'meta_description_missing', '缺少 meta description');
  } else if (description.length < 70 || description.length > 160) {
    push('warning', 'meta_description_length', `meta description 长度 ${description.length}，建议 70–160`);
  }

  // title
  if (title.length < 15 || title.length > 60) {
    push('warning', 'title_length', `title 长度 ${title.length}，建议 15–60`);
  }

  // h1
  if (!h1) {
    push('critical', 'h1_missing', '缺少 H1');
  } else if (h1.toLowerCase() === title.toLowerCase()) {
    push('info', 'h1_same_as_title', 'H1 与 title 相同');
  }

  // 结构化数据
  if (!jsonld) {
    push('critical', 'jsonld_missing', '缺少结构化数据（JSON-LD）');
  } else {
    try {
      const parsed: unknown = JSON.parse(jsonld);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        push('critical', 'jsonld_shape', 'JSON-LD 缺少 @context/@type');
      } else {
        const object = parsed as Record<string, unknown>;
        if (!object['@context'] || !object['@type']) {
          push('critical', 'jsonld_shape', 'JSON-LD 缺少 @context/@type');
        }
      }
    } catch {
      push('critical', 'jsonld_invalid', 'JSON-LD 不是合法 JSON');
    }
  }

  // 目标关键词
  if (!targetKeyword) {
    push('warning', 'target_keyword_missing', '未设置目标关键词');
  } else if (!title.toLowerCase().includes(targetKeyword.toLowerCase())) {
    push('warning', 'target_keyword_not_in_title', '目标关键词未出现在 title');
  }

  // slug 规范
  if (slug && !/^[a-z0-9-]+$/.test(slug)) {
    push('warning', 'slug_format', 'slug 建议全小写英文与连字符');
  }

  // 上线页的台账完整性
  if (page.status === 'exported') {
    if (!body) {
      push('critical', 'exported_no_body', '已上线但台账无正文，无法复核内容质量');
    }
    const wordCount = page.word_count;
    if (wordCount !== null && wordCount !== undefined && Number(wordCount) < 600) {
      push('warning', 'exported_word_count', `正文约 ${Number(wordCount)} 词，产品页建议 ≥600`);
    }
  }

  return issues;
}

/** 评分：100 - 15*critical - 5*warning - 1*info，夹在 0..100。 */
function scoreFor(issues: AuditIssue[]): number {
  const critical = issues.filter((item) => item.severity === 'critical').length;
  const warning = issues.filter((item) => item.severity === 'warning').length;
  const info = issues.filter((item) => item.severity === 'info').length;
  return Math.max(0, Math.min(100, 100 - 15 * critical - 5 * warning - info));
}

function parseStoredIssues(value: unknown): AuditIssue[] {
  const raw = text(value);
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map((item) => {
      const record = (item ?? {}) as Record<string, unknown>;
      const severityRaw = text(record.severity);
      const severity: Severity =
        severityRaw === 'critical' ? 'critical' : severityRaw === 'warning' ? 'warning' : 'info';
      return {
        page_id: text(record.page_id),
        page_title: text(record.page_title),
        slug: text(record.slug),
        severity,
        code: text(record.code),
        message: text(record.message),
      };
    });
  } catch {
    return [];
  }
}

function summarize(scores: number[], issues: AuditIssue[], pages: number, lastRun: string | null): AuditSummary {
  const avg = scores.length ? Math.round(scores.reduce((sum, item) => sum + item, 0) / scores.length) : null;
  return {
    pages,
    avg_score: avg,
    critical: issues.filter((item) => item.severity === 'critical').length,
    warning: issues.filter((item) => item.severity === 'warning').length,
    last_run: lastRun,
  };
}

/** 读上次体检结果（GET /audit）：不重算，只呈现台账里已存的分与问题。 */
website.get('/audit', (c) => {
  ensureWebsiteSchema();
  const user = c.get('user') as AuthUser;
  const sc = scope(user);
  const pages = getDb()
    .prepare(`SELECT * FROM site_pages WHERE 1=1${sc.sql} ORDER BY updated_at DESC LIMIT 500`)
    .all(...sc.params) as PageRow[];

  const issues: AuditIssue[] = [];
  const scores: number[] = [];
  let lastRun: string | null = null;
  for (const page of pages) {
    if (page.last_audit_at && (!lastRun || page.last_audit_at > lastRun)) lastRun = page.last_audit_at;
    if (page.health_score !== null && page.health_score !== undefined) {
      scores.push(Number(page.health_score));
    }
    issues.push(...parseStoredIssues(page.health_issues));
  }

  return c.json({ summary: summarize(scores, issues, pages.length, lastRun), issues });
});

/** 跑一次体检并落库（POST /audit/run）：返回结构与 GET /audit 完全一致。 */
website.post('/audit/run', (c) => {
  ensureWebsiteSchema();
  const user = c.get('user') as AuthUser;
  const sc = scope(user);
  const db = getDb();
  const pages = db
    .prepare(`SELECT * FROM site_pages WHERE 1=1${sc.sql} ORDER BY updated_at DESC LIMIT 500`)
    .all(...sc.params) as PageRow[];

  const timestamp = now();
  const issues: AuditIssue[] = [];
  const scores: number[] = [];

  const persist = db.transaction(() => {
    for (const page of pages) {
      const pageIssues = auditPage(page);
      const score = scoreFor(pageIssues);
      scores.push(score);
      issues.push(...pageIssues);
      db.prepare(
        'UPDATE site_pages SET health_score = ?, health_issues = ?, last_audit_at = ?, updated_at = ? WHERE id = ?',
      ).run(score, JSON.stringify(pageIssues), timestamp, timestamp, page.id);
    }
  });
  persist();

  return c.json({ summary: summarize(scores, issues, pages.length, timestamp), issues });
});

// ── 增长看板总览 ────────────────────────────────────────────────────────────

website.get('/overview', (c) => {
  ensureWebsiteSchema();
  const user = c.get('user') as AuthUser;
  const sc = scope(user);
  const db = getDb();

  const profile = readProfile(user.id);

  // ── 关键词汇总：clicks / impressions / ctr 无数据时必须是 null ──
  const keywordAgg = db
    .prepare(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN current_rank IS NOT NULL THEN 1 ELSE 0 END) AS tracked,
              SUM(CASE WHEN current_rank IS NOT NULL AND current_rank BETWEEN 1 AND 10 THEN 1 ELSE 0 END) AS top10,
              SUM(CASE WHEN clicks_28d IS NOT NULL THEN 1 ELSE 0 END) AS click_rows,
              SUM(COALESCE(clicks_28d, 0)) AS click_sum,
              SUM(CASE WHEN impressions_28d IS NOT NULL THEN 1 ELSE 0 END) AS impression_rows,
              SUM(COALESCE(impressions_28d, 0)) AS impression_sum,
              SUM(CASE WHEN ctr IS NOT NULL THEN 1 ELSE 0 END) AS ctr_rows,
              SUM(CASE WHEN coverage = 'none' AND COALESCE(monthly_volume, 0) >= 50
                        AND current_rank IS NULL THEN 1 ELSE 0 END) AS gaps
       FROM site_keywords WHERE 1=1${sc.sql}`,
    )
    .get(...sc.params) as
    | {
        total: number;
        tracked: number | null;
        top10: number | null;
        click_rows: number | null;
        click_sum: number | null;
        impression_rows: number | null;
        impression_sum: number | null;
        ctr_rows: number | null;
        gaps: number | null;
      }
    | undefined;

  const clickRows = Number(keywordAgg?.click_rows ?? 0);
  const impressionRows = Number(keywordAgg?.impression_rows ?? 0);
  const ctrRows = Number(keywordAgg?.ctr_rows ?? 0);
  const clickSum = Number(keywordAgg?.click_sum ?? 0);
  const impressionSum = Number(keywordAgg?.impression_sum ?? 0);

  let avgCtr: number | null = null;
  if (impressionRows > 0 && impressionSum > 0) {
    avgCtr = round1((clickSum / impressionSum) * 100);
  } else if (ctrRows > 0) {
    // 仅有 ctr 字段时退化为简单平均；<=1 视为小数比例并换算成百分比
    const stored = db
      .prepare(`SELECT ctr FROM site_keywords WHERE ctr IS NOT NULL${sc.sql}`)
      .all(...sc.params) as Array<{ ctr: number }>;
    const average = stored.reduce((sum, item) => sum + Number(item.ctr), 0) / stored.length;
    avgCtr = round1(average <= 1 ? average * 100 : average);
  }

  // ── 页面台账汇总：health_score 无数据时为 null ──
  const pages = db
    .prepare(`SELECT status, health_score, health_issues FROM site_pages WHERE 1=1${sc.sql}`)
    .all(...sc.params) as Array<{ status: string; health_score: number | null; health_issues: string | null }>;

  const publishedPages = pages.filter((item) => item.status === 'exported').length;
  const scoredPages = pages.filter(
    (item) => item.health_score !== null && item.health_score !== undefined,
  ) as Array<{ health_score: number }>;
  const healthScore = scoredPages.length
    ? Math.round(scoredPages.reduce((sum, item) => sum + Number(item.health_score), 0) / scoredPages.length)
    : null;
  const criticalIssues = pages.reduce(
    (sum, item) => sum + parseStoredIssues(item.health_issues).filter((issue) => issue.severity === 'critical').length,
    0,
  );

  // ── GEO 抽查汇总 ──
  const geoPrompts = (
    db
      .prepare(`SELECT COUNT(*) AS n FROM geo_prompts WHERE status = 'active'${sc.sql}`)
      .get(...sc.params) as { n: number } | undefined
  )?.n ?? 0;
  const geoAgg = db
    .prepare(
      `SELECT COUNT(*) AS checks,
              SUM(CASE WHEN brand_mentioned = 1 THEN 1 ELSE 0 END) AS cited
       FROM geo_citations WHERE 1=1${sc.sql}`,
    )
    .get(...sc.params) as { checks: number; cited: number | null } | undefined;
  const geoChecks = Number(geoAgg?.checks ?? 0);
  const geoCited = Number(geoAgg?.cited ?? 0);
  const geoCitationRate = percent(geoCited, geoChecks);

  // ── brief 流水线 ──
  const pipeline = {
    backlog: 0,
    assigned: 0,
    drafting: 0,
    review: 0,
    approved: 0,
    published: 0,
  };
  const pipelineRows = db
    .prepare(`SELECT status, COUNT(*) AS n FROM site_briefs WHERE 1=1${sc.sql} GROUP BY status`)
    .all(...sc.params) as Array<{ status: string; n: number }>;
  for (const item of pipelineRows) {
    if (item.status in pipeline) pipeline[item.status as keyof typeof pipeline] = Number(item.n) || 0;
  }
  const pipelineActive = pipeline.assigned + pipeline.drafting + pipeline.review;

  // ── 临界排名（11–20 名）数量：用于 alerts ──
  const strikingCount = Number(
    (
      db
        .prepare(
          `SELECT COUNT(*) AS n FROM site_keywords
           WHERE current_rank IS NOT NULL AND current_rank BETWEEN 11 AND 20${sc.sql}`,
        )
        .get(...sc.params) as { n: number } | undefined
    )?.n ?? 0,
  );

  const gaps = Number(keywordAgg?.gaps ?? 0);

  // ── alerts：最多 4 条，按严重度取舍 ──
  const alerts: Array<{ level: 'info' | 'warn'; text: string }> = [];
  const pushAlert = (level: 'info' | 'warn', text_: string): void => {
    if (alerts.length < 4) alerts.push({ level, text: text_ });
  };

  if (!profile) {
    pushAlert('info', '尚未填写站点档案：先补域名、平台与主推市场，后续指标才有口径');
  }
  if (profile && profile.gsc_status === 'not_connected') {
    pushAlert('warn', 'Google Search Console 未接入：排名/点击/展示暂无真实数据');
  }
  if (gaps > 0) {
    pushAlert('warn', `${gaps} 个关键词有搜索量但尚无内容覆盖（缺口）`);
  }
  if (strikingCount > 0) {
    pushAlert('info', `${strikingCount} 个关键词排在第 11–20 名，补内容可冲首页`);
  }
  if (geoChecks >= 5 && geoCitationRate !== null && geoCitationRate < 20) {
    pushAlert('warn', `GEO 抽查 ${geoChecks} 次，品牌被引用率仅 ${geoCitationRate}%，需补可被 AI 引用的内容`);
  }
  if (criticalIssues > 0) {
    pushAlert('warn', `技术 SEO 体检发现 ${criticalIssues} 项严重问题，优先修复再发新页`);
  }

  // ── 最近 5 条 GEO 抽查（带提问原文）──
  const recentCitations = db
    .prepare(
      `SELECT c.*, p.prompt AS prompt
       FROM geo_citations c
       LEFT JOIN geo_prompts p ON p.id = c.prompt_id
       WHERE 1=1${scope(user, 'c.owner_user_id').sql}
       ORDER BY c.checked_at DESC
       LIMIT 5`,
    )
    .all(...scope(user, 'c.owner_user_id').params) as Array<CitationRow & { prompt: string | null }>;

  return c.json({
    profile: profile ? decorateProfile(profile) : null,
    kpis: {
      keywords_total: Number(keywordAgg?.total ?? 0),
      keywords_tracked: Number(keywordAgg?.tracked ?? 0),
      keywords_top10: Number(keywordAgg?.top10 ?? 0),
      clicks_28d: clickRows > 0 ? clickSum : null,
      impressions_28d: impressionRows > 0 ? impressionSum : null,
      avg_ctr: avgCtr,
      geo_prompts: Number(geoPrompts) || 0,
      geo_checks: geoChecks,
      geo_citation_rate: geoCitationRate,
      gaps,
      pipeline_active: pipelineActive,
      published_pages: publishedPages,
      health_score: healthScore,
    },
    pipeline,
    alerts,
    recent_citations: recentCitations.map(decorateCitation),
  });
});

// ── 旧看板兼容（保留原有结构，前端新页面不再使用）────────────────────────────

website.get('/dashboard', (c) => {
  ensureWebsiteSchema();
  const user = c.get('user') as AuthUser;
  const sc = scope(user);
  const kw = (engine: string): number =>
    (
      getDb()
        .prepare(`SELECT COUNT(*) AS n FROM site_keywords WHERE 1=1${sc.sql} AND engine = ?`)
        .all(...sc.params, engine) as Array<{ n: number }>
    )[0]?.n ?? 0;
  const pg = (status: string): number =>
    (
      getDb()
        .prepare(`SELECT COUNT(*) AS n FROM site_pages WHERE 1=1${sc.sql} AND status = ?`)
        .all(...sc.params, status) as Array<{ n: number }>
    )[0]?.n ?? 0;
  return c.json({
    keywords: { seo: kw('seo'), geo: kw('geo') },
    pages: {
      draft: pg('draft'),
      pending: pg('pending_review'),
      approved: pg('approved'),
      exported: pg('exported'),
    },
  });
});

export default website;
