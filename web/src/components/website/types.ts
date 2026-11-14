// 独立站增长驾驶舱：与后端 /api/business/website 的契约类型。
//
// 原则：
//   1. 字段名与后端契约一字不差，前端不做重命名；
//   2. 后端可能没给值的地方一律用 `| null` 表达，页面据此显示「未接入」，
//      绝不用 0 冒充缺失数据；
//   3. 只在确有歧义的字段（如语言列表可能是字符串或数组）做读取时归一化，
//      不在类型层臆造后端行为。

/** 关键词引擎：Google 搜索（seo）或 AI 引擎问题（geo）。 */
export type KeywordEngine = 'seo' | 'geo';

/** 关键词覆盖状态：未覆盖 / 已排期 / 已上线。 */
export type KeywordCoverage = 'none' | 'planned' | 'live';

/** 站点档案（GET/PUT /profile）。字段均允许为空，未填即为未知。 */
export interface SiteProfile {
  id?: string;
  domain?: string | null;
  brand_name?: string | null;
  platform?: string | null;
  primary_market?: string | null;
  /**
   * 后端存 JSON 数组文本，GET 返回形如 `["en","ru"]`；
   * 兼容历史上可能的数组或逗号字符串，读取时统一归一化。
   */
  languages?: string | string[] | null;
  /** planning | building | live（后端字段名为 launch_status） */
  launch_status?: string | null;
  sitemap_url?: string | null;
  /** not_connected | connected | imported */
  gsc_status?: string | null;
  /** not_connected | connected | imported */
  ga4_status?: string | null;
  notes?: string | null;
  updated_at?: string | null;
}

/** 关键词台账一行。 */
export interface SiteKeyword {
  id: string;
  keyword: string;
  engine: KeywordEngine;
  language: string;
  target_market: string | null;
  intent: string | null;
  cluster: string | null;
  monthly_volume: number | null;
  difficulty: number | null;
  /** 1 高 / 2 中 / 3 低（数字，后端按此排序） */
  priority: number | null;
  /** 后端序列化 priority 为字符串时附带的原始整数，读取时优先用它。 */
  priority_value?: number | null;
  current_rank: number | null;
  ranking_url: string | null;
  clicks_28d: number | null;
  impressions_28d: number | null;
  ctr: number | null;
  coverage: KeywordCoverage;
  source: string | null;
  last_checked_at: string | null;
}

/** 关键词簇聚合（GET /keywords 的 clusters 字段）。 */
export interface KeywordCluster {
  name: string;
  count: number;
  avg_rank: number | null;
  clicks: number | null;
}

/** 概览 KPI。除计数外均可能为 null（= 数据源未接入）。 */
export interface WebsiteKpis {
  keywords_total: number;
  keywords_tracked: number;
  keywords_top10: number;
  clicks_28d: number | null;
  impressions_28d: number | null;
  avg_ctr: number | null;
  geo_prompts: number;
  geo_checks: number;
  geo_citation_rate: number | null;
  gaps: number;
  pipeline_active: number;
  published_pages: number;
  health_score: number | null;
}

/** 内容流水线计数。 */
export interface PipelineCounts {
  backlog: number;
  assigned: number;
  drafting: number;
  review: number;
  approved: number;
  published: number;
}

/** 概览告警：warn 黄、info 蓝。 */
export interface WebsiteAlert {
  level: 'info' | 'warn';
  text: string;
}

/** 概览接口返回（GET /overview）。 */
export interface WebsiteOverview {
  profile: SiteProfile | null;
  kpis: WebsiteKpis;
  pipeline: PipelineCounts;
  alerts: WebsiteAlert[];
  recent_citations: GeoCitation[];
}

/** 诊断：有量无页。 */
export interface DiagGap {
  keyword_id?: string | null;
  keyword: string;
  volume?: number | null;
  cluster?: string | null;
  engine?: string | null;
}

/** 诊断：临门一脚（排名 11–20）。 */
export interface DiagStriking {
  keyword_id?: string | null;
  keyword: string;
  rank?: number | null;
  clicks?: number | null;
  volume?: number | null;
}

/** 关键词内耗中相互冲突的页面（后端按契约返回对象数组）。 */
export interface DiagCannibalPage {
  id: string;
  title: string;
  slug: string;
  status: string;
}

/** 诊断：关键词内耗（一个词被多页抢）。 */
export interface DiagCannibalization {
  keyword: string;
  pages: DiagCannibalPage[];
}

/** 诊断里的簇聚合（与 /keywords 的 KeywordCluster 字段不同，别混用）。 */
export interface DiagnosticCluster {
  name: string;
  /** 该簇关键词总数 */
  keywords: number;
  /** 已有页面覆盖的数量 */
  covered: number;
  /** 有量无页的数量（月搜索量 ≥ 50） */
  gap: number;
}

/** 诊断接口返回（GET /diagnostics）。 */
export interface Diagnostics {
  gaps: DiagGap[];
  striking: DiagStriking[];
  cannibalization: DiagCannibalization[];
  clusters: DiagnosticCluster[];
}

/** Brief 状态。recheck / canceled 不占看板列，只出现在计数里。 */
export type BriefStatus =
  | 'backlog'
  | 'assigned'
  | 'drafting'
  | 'review'
  | 'approved'
  | 'published'
  | 'recheck'
  | 'canceled';

/** 内容 Brief（GET /briefs）。outline / faq_questions / internal_links 是 JSON 字符串。 */
export interface ContentBrief {
  id: string;
  keyword_id: string | null;
  primary_keyword: string;
  title: string;
  intent: string | null;
  outline: string | null;
  faq_questions: string | null;
  schema_type: string | null;
  internal_links: string | null;
  /** 后端附带的数组别名，派活时按条渲染更省事。 */
  outline_list?: string[] | null;
  faq_questions_list?: string[] | null;
  internal_links_list?: string[] | null;
  target_words: number | null;
  /** 1 高 / 2 中 / 3 低（数字，后端按此排序） */
  priority: number | null;
  /** 后端序列化 priority 为字符串时附带的原始整数，读取时优先用它。 */
  priority_value?: number | null;
  status: BriefStatus;
  assignee: string | null;
  due_at: string | null;
  page_id: string | null;
  note: string | null;
  updated_at: string | null;
}

/** Brief 计数（GET /briefs 的 counts 字段）。 */
export interface BriefCounts {
  backlog: number;
  assigned: number;
  drafting: number;
  review: number;
  approved: number;
  published: number;
  recheck: number;
  canceled: number;
}

/** 页面台账（GET /pages，只读）：上线后从这里取真实地址。 */
export interface SitePageRecord {
  id: string;
  slug: string;
  title: string;
  status?: string | null;
  published_url?: string | null;
  word_count?: number | null;
  updated_at?: string | null;
}

/** GEO 问题库一行。 */
export interface GeoPrompt {
  id: string;
  prompt: string;
  stage?: string | null;
  market?: string | null;
  checks: number;
  citations: number;
  rate: number | null;
  last_checked_at?: string | null;
}

/** 分引擎 GEO 统计。 */
export interface GeoEngineStat {
  engine: string;
  checks: number;
  citations: number;
  rate: number | null;
}

/**
 * GEO 抽查记录。
 *
 * 契约为以下主字段：brand_mentioned(0/1) / cited_url / competitors(数组) / notes，
 * 提交与展示都以主字段为准；后端为兼容保留了 mentioned / url / note 等别名，
 * 这里只作为「兜底读」保留，新代码不要再依赖。
 */
export interface GeoCitation {
  id?: string;
  prompt_id?: string | null;
  /** 问题原文；后端未回时前端用 prompt_id 到问题库里补。 */
  prompt?: string | null;
  engine?: string | null;
  /** 是否提及品牌（契约主字段，0/1） */
  brand_mentioned?: 0 | 1 | null;
  cited_url?: string | null;
  /** 竞品（契约主字段为数组） */
  competitors?: string[] | null;
  /** 展示用逗号串（后端补充别名，reading 统一走 citationCompetitors） */
  competitors_text?: string | null;
  notes?: string | null;
  checked_at?: string | null;
  created_at?: string | null;
  /** @deprecated 后端兼容别名，读取请走 citationMentioned() */
  mentioned?: boolean | number | null;
  /** @deprecated 后端兼容别名，读取请走 citationUrl() */
  url?: string | null;
  /** @deprecated 后端兼容别名，读取请走 citationNote() */
  note?: string | null;
  /** @deprecated 后端兼容别名，读取请走 citationCompetitors() */
  competitors_list?: string[] | null;
}

/** 技术体检问题。 */
export interface AuditIssue {
  page_id: string;
  page_title: string;
  slug: string;
  severity: 'critical' | 'warning' | 'info' | string;
  code: string;
  message: string;
}

/** 技术体检汇总。 */
export interface AuditSummary {
  pages: number;
  avg_score: number | null;
  critical: number;
  warning: number;
  last_run: string | null;
}

/** 技术体检返回（GET /audit、POST /audit/run）。 */
export interface AuditResult {
  summary: AuditSummary;
  issues: AuditIssue[];
}

/** 页签标识。 */
export type WebsiteTabKey =
  | 'overview'
  | 'keywords'
  | 'pipeline'
  | 'geo'
  | 'audit'
  | 'settings';
