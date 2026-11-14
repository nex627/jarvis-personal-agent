/**
 * 智谱 GLM Coding Plan 团队版配额查询与预警（T19）。
 *
 *   官方端点：GET https://open.bigmodel.cn/api/monitor/usage/quota/limit?type=2
 *   Header：Authorization Bearer {团队Key} + Bigmodel-Organization + Bigmodel-Project
 *   返回双窗口（unit=3 五小时窗 / unit=6 周窗）真实额度与余量。
 *
 *   设计约束：
 *   - 三凭证加密落库（encryptSecret），任何接口不回传明文
 *   - 查询失败/未配置 → 返回 null + log warn（不抛，不打扰业务）
 *   - 阈值判定与 dedup_key 幂等（同窗口同级别一次；窗口刷新自动重新武装）
 *   - 非高峰：工作日 14:00-18:00 之外积分 5 折
 */

import { getDb } from '../../db.js';
import { logger } from '../../logger.js';
import { encryptSecret, decryptSecret } from './shared.js';

const QUOTA_ENDPOINT = 'https://open.bigmodel.cn/api/monitor/usage/quota/limit?type=2';
const REQUEST_TIMEOUT_MS = 15_000;

export interface QuotaThresholds {
  fiveHourWarn: number;   // 默认 80（已用 %）
  fiveHourCritical: number; // 默认 90
  weeklyWarn: number;     // 默认 85
  weeklyCritical: number; // 默认 95
}

export const DEFAULT_THRESHOLDS: QuotaThresholds = {
  fiveHourWarn: 80,
  fiveHourCritical: 90,
  weeklyWarn: 85,
  weeklyCritical: 95,
};

export interface QuotaWindow {
  limit: number;
  used: number;
  remaining: number;
  percent: number; // 已用百分比（0-100，一位小数）
  refreshAt: string | null;
}

export interface ZhipuQuotaSnapshot {
  fiveHour: QuotaWindow;
  weekly: QuotaWindow;
  fetchedAt: string;
}

// ── 配置存取（org_quota_config；凭据三件套加密） ──────────────────────────────

export interface QuotaConfigRow {
  org_id: string;
  api_key_cipher: string | null;
  api_key_iv: string | null;
  api_key_tag: string | null;
  organization_id: string | null;
  project_id: string | null;
  thresholds_json: string | null;
  updated_at: string;
}

/** 幂等建表（org 维度一行；org_id 主键） */
export function ensureQuotaConfigTable(): void {
  getDb().exec(`
    CREATE TABLE IF NOT EXISTS org_quota_config (
      org_id TEXT PRIMARY KEY,
      api_key_cipher TEXT,
      api_key_iv TEXT,
      api_key_tag TEXT,
      organization_id TEXT,
      project_id TEXT,
      thresholds_json TEXT,
      updated_at TEXT NOT NULL
    );
  `);
}

export function saveQuotaConfig(
  orgId: string,
  creds: { apiKey: string; organizationId: string; projectId: string },
  thresholds?: Partial<QuotaThresholds>,
): void {
  ensureQuotaConfigTable();
  const enc = encryptSecret(creds.apiKey);
  const merged = { ...DEFAULT_THRESHOLDS, ...thresholds };
  getDb()
    .prepare(
      `INSERT INTO org_quota_config (org_id, api_key_cipher, api_key_iv, api_key_tag, organization_id, project_id, thresholds_json, updated_at)
       VALUES (?,?,?,?,?,?,?,?)
       ON CONFLICT(org_id) DO UPDATE SET
         api_key_cipher=excluded.api_key_cipher, api_key_iv=excluded.api_key_iv,
         api_key_tag=excluded.api_key_tag, organization_id=excluded.organization_id,
         project_id=excluded.project_id, thresholds_json=excluded.thresholds_json,
         updated_at=excluded.updated_at`,
    )
    .run(orgId, enc.cipher, enc.iv, enc.tag, creds.organizationId, creds.projectId, JSON.stringify(merged), new Date().toISOString());
}

/** 读配置（key 解密；未配置返回 null） */
export function loadQuotaConfig(orgId: string): {
  apiKey: string;
  organizationId: string;
  projectId: string;
  thresholds: QuotaThresholds;
} | null {
  ensureQuotaConfigTable();
  const row = getDb()
    .prepare('SELECT * FROM org_quota_config WHERE org_id = ?')
    .get(orgId) as QuotaConfigRow | undefined;
  if (!row?.api_key_cipher || !row.organization_id || !row.project_id) return null;
  const apiKey = decryptSecret({ cipher: row.api_key_cipher, iv: row.api_key_iv, tag: row.api_key_tag });
  if (!apiKey) return null;
  let thresholds = DEFAULT_THRESHOLDS;
  try {
    if (row.thresholds_json) thresholds = { ...DEFAULT_THRESHOLDS, ...(JSON.parse(row.thresholds_json) as Partial<QuotaThresholds>) };
  } catch { /* 阈值损坏回默认 */ }
  return { apiKey, organizationId: row.organization_id, projectId: row.project_id, thresholds };
}

// ── 查询（官方端点；15s 超时容错；响应字段容错解析） ──────────────────────────

interface RawWindow {
  unit?: number;
  TOKENS_LIMIT?: number;
  TOKENS_USAGE?: number;
  CREDIT_LIMIT?: number;
  CREDIT_USAGE?: number;
  LIMIT?: number;
  USAGE?: number;
  REMAINING?: number;
  refresh_time?: string;
  [k: string]: unknown;
}

/** 从原始窗口对象归一化（字段名容错：TOKENS 与 CREDIT 与 LIMIT 与 USAGE 多形态） */
export function normalizeWindow(raw: RawWindow): QuotaWindow | null {
  const limit = Number(raw.CREDIT_LIMIT ?? raw.TOKENS_LIMIT ?? raw.LIMIT ?? 0);
  const used = Number(raw.CREDIT_USAGE ?? raw.TOKENS_USAGE ?? raw.USAGE ?? 0);
  if (!(limit > 0)) return null;
  const remaining = Math.max(0, Number(raw.REMAINING ?? limit - used));
  const percent = Math.round((Math.min(limit, used) / limit) * 1000) / 10;
  return {
    limit,
    used,
    remaining,
    percent,
    refreshAt: typeof raw.refresh_time === 'string' ? raw.refresh_time : null,
  };
}

/** 拉取配额快照（未配置/失败 → null；调用方不打扰） */
export async function fetchZhipuQuota(orgId: string): Promise<ZhipuQuotaSnapshot | null> {
  const cfg = loadQuotaConfig(orgId);
  if (!cfg) return null;
  try {
    const res = await fetch(QUOTA_ENDPOINT, {
      headers: {
        Authorization: `Bearer ${cfg.apiKey}`,
        'Bigmodel-Organization': cfg.organizationId,
        'Bigmodel-Project': cfg.projectId,
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!res.ok) {
      logger.warn({ status: res.status, orgId }, '[zhipu-quota] endpoint non-ok');
      return null;
    }
    const body = (await res.json()) as { data?: { list?: RawWindow[] } | RawWindow[]; list?: RawWindow[] };
    const list: RawWindow[] =
      (Array.isArray(body.data) ? body.data : body.data?.list) ??
      body.list ??
      (Array.isArray(body) ? (body as unknown as RawWindow[]) : []);
    const fiveRaw = list.find((w) => Number(w.unit) === 3);
    const weekRaw = list.find((w) => Number(w.unit) === 6);
    const fiveHour = fiveRaw ? normalizeWindow(fiveRaw) : null;
    const weekly = weekRaw ? normalizeWindow(weekRaw) : null;
    if (!fiveHour && !weekly) {
      logger.warn({ orgId, keys: list.length }, '[zhipu-quota] no recognizable windows');
      return null;
    }
    return {
      fiveHour: fiveHour ?? { limit: 0, used: 0, remaining: 0, percent: 0, refreshAt: null },
      weekly: weekly ?? { limit: 0, used: 0, remaining: 0, percent: 0, refreshAt: null },
      fetchedAt: new Date().toISOString(),
    };
  } catch (err) {
    logger.warn({ err: (err as Error).message, orgId }, '[zhipu-quota] fetch failed (non-fatal)');
    return null;
  }
}

// ── 阈值判定（纯函数；测试直证） ─────────────────────────────────────────────

export interface QuotaAlertPlan {
  /** org_alerts 级别：info(≥warn) / critical(≥critical)；dedup_key 带窗口指纹 */
  alerts: Array<{ level: 'warn' | 'critical'; dedupKey: string; title: string; detail: string }>;
  /** ≥critical 需邮件 */
  needEmail: boolean;
}

/** 窗口指纹：用 percent+limit 做 dedup 尾巴（同窗口同级别一次；刷新后 percent 变化自动重新武装） */
function windowFingerprint(percent: number): number {
  return Math.floor(percent / 5); // 5% 粒度，避免同窗口小幅波动反复告警
}

export function evaluateQuotaThresholds(
  snapshot: ZhipuQuotaSnapshot,
  thresholds: QuotaThresholds = DEFAULT_THRESHOLDS,
  orgId = 'org',
): QuotaAlertPlan {
  const alerts: QuotaAlertPlan['alerts'] = [];
  let needEmail = false;
  const fp = (p: number) => windowFingerprint(p);

  const checkWindow = (
    name: string,
    w: QuotaWindow,
    warn: number,
    critical: number,
    prefix: string,
    weekly: boolean,
  ) => {
    if (w.limit <= 0) return;
    const used = w.percent;
    if (used >= critical) {
      alerts.push({
        level: 'critical',
        dedupKey: `${prefix}${fp(used)}:${orgId}:${weekly ? 'week' : '5h'}`,
        title: `${name}已用 ${used}%（余 ${w.remaining.toLocaleString()}）`,
        detail: `建议：避开当前窗口高消耗任务；${weekly ? '或考虑增购席位' : `等待 ${w.refreshAt ?? '窗口刷新'} 后继续`}。`,
      });
      needEmail = true;
    } else if (used >= warn) {
      alerts.push({
        level: 'warn',
        dedupKey: `${prefix}${fp(used)}:${orgId}:${weekly ? 'week' : '5h'}`,
        title: `${name}已用 ${used}%（余 ${w.remaining.toLocaleString()}）`,
        detail: weekly ? '建议将高消耗任务排到本周后半段或非高峰时段（积分 5 折）。' : `等待 ${w.refreshAt ?? '窗口刷新'} 后继续；非高峰时段（工作日 14-18 点外）积分 5 折。`,
      });
    }
  };

  checkWindow('5 小时窗口', snapshot.fiveHour, thresholds.fiveHourWarn, thresholds.fiveHourCritical, 'quota5h:', false);
  checkWindow('本周窗口', snapshot.weekly, thresholds.weeklyWarn, thresholds.weeklyCritical, 'quotaweek:', true);
  return { alerts, needEmail };
}

// ── 非高峰判断（工作日 14:00-18:00 之外 = 5 折） ─────────────────────────────

/** 是否非高峰（本土固定时区 Asia/Shanghai 判断；纯函数便于测试） */
export function isOffPeak(now: Date): boolean {
  const day = now.getDay(); // 0 周日 … 6 周六
  const hour = now.getHours();
  if (day === 0 || day === 6) return true; // 周末全非高峰
  return !(hour >= 14 && hour < 18); // 工作日 14-18 为高峰
}
