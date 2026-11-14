/**
 * 积分系统配置服务（全项目时区/费率/精度口径的唯一来源）。
 *
 * - 费率配置存 DB 版本化表 credit_rate_config（当前生效 = 最大 version），
 *   变更仅插入新版本，历史流水冗余记录 rate_version + 快照 JSON。
 * - 峰谷判定/自然日一律使用 Asia/Shanghai（UTC+8 固定偏移，无夏令时），
 *   禁止依赖服务器本地时区或 UTC。
 */

import { getDb } from '../db.js';
import { getSystemSettings } from '../runtime-config.js';
import { logger } from '../logger.js';
import type { CreditRateConfig } from '../types.js';

/** Asia/Shanghai 固定偏移（分钟）。无夏令时，直接常量。 */
const SHANGHAI_OFFSET_MINUTES = 8 * 60;

/**
 * 计算时刻对应的上海时区分量。
 * 用 UTC 分钟数 + 8h 偏移后按 1440 取模，与 Date 的本地时区无关。
 */
function shanghaiParts(at: Date): {
  year: number;
  month: number;
  day: number;
  hour: number;
} {
  const shiftedMs = at.getTime() + SHANGHAI_OFFSET_MINUTES * 60_000;
  const shifted = new Date(shiftedMs);
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    hour: shifted.getUTCHours(),
  };
}

/** 上海时区自然日键 'YYYY-MM-DD'。全项目唯一口径，禁止 toISOString().slice(0,10)。 */
export function shanghaiDateKey(at: Date = new Date()): string {
  const { year, month, day } = shanghaiParts(at);
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${year}-${pad(month)}-${pad(day)}`;
}

/**
 * 上海时区自然月键 'YYYY-MM'（多席位席位月上限判定键）。
 * 全项目月份唯一口径，禁止 toISOString().slice(0,7)。
 */
export function shanghaiMonthKey(at: Date = new Date()): string {
  const { year, month } = shanghaiParts(at);
  return `${year}-${String(month).padStart(2, '0')}`;
}

/** 上海时区小时数 [0,24)。 */
export function shanghaiHour(at: Date = new Date()): number {
  return shanghaiParts(at).hour;
}

/**
 * 峰谷判定：上海时区 [peak_start_hour, peak_end_hour) 为高峰。
 * 默认 [9, 21)：09:00:00（含）～ 20:59:59.999 为峰；21:00:00 起为谷。
 */
export function isPeakHour(
  at: Date = new Date(),
  cfg?: Pick<CreditRateConfig, 'peak_start_hour' | 'peak_end_hour'>,
): boolean {
  const start = cfg?.peak_start_hour ?? DEFAULT_RATE_VALUES.peak_start_hour;
  const end = cfg?.peak_end_hour ?? DEFAULT_RATE_VALUES.peak_end_hour;
  const hour = shanghaiHour(at);
  if (start <= end) {
    return hour >= start && hour < end;
  }
  // 跨午夜配置（如 22→6）：小时 >= start 或 < end 为峰。
  return hour >= start || hour < end;
}

/** 金额精度：单笔入账/扣减统一四舍五入到 0.1 积分。 */
export function roundCredits(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 10) / 10;
}

/** 客户可见展示格式：一位小数。 */
export function formatCredits(value: number): string {
  return roundCredits(value).toFixed(1);
}

/** 建库种子默认值（仅建表/插入首版本时使用，运行期禁止硬编码）。 */
export const DEFAULT_RATE_VALUES = {
  peak_input_per_m: 20,
  peak_input_cached_per_m: 4,
  peak_output_per_m: 60,
  valley_input_per_m: 10,
  valley_input_cached_per_m: 2,
  valley_output_per_m: 30,
  peak_start_hour: 9,
  peak_end_hour: 21,
  // 【已废弃，Q4 定版】daily_cap_credits 不再作为 AI 闸门条件——多席位后
  // 日上限层被"席位月上限"（300/月/席位，免费 600/月）取代。字段保留仅为
  // 兼容既有配置行与管理界面历史数据；写入与读取不再影响任何闸门判定。
  daily_cap_credits: 300,
  low_balance_threshold: 50,
  output_token_cap: 50_000,
} as const;

function rowToRateConfig(row: Record<string, unknown>): CreditRateConfig {
  return {
    id: Number(row.id),
    version: Number(row.version),
    peak_input_per_m: Number(row.peak_input_per_m),
    peak_input_cached_per_m: Number(row.peak_input_cached_per_m),
    peak_output_per_m: Number(row.peak_output_per_m),
    valley_input_per_m: Number(row.valley_input_per_m),
    valley_input_cached_per_m: Number(row.valley_input_cached_per_m),
    valley_output_per_m: Number(row.valley_output_per_m),
    peak_start_hour: Number(row.peak_start_hour),
    peak_end_hour: Number(row.peak_end_hour),
    daily_cap_credits: Number(row.daily_cap_credits),
    low_balance_threshold: Number(row.low_balance_threshold),
    output_token_cap: Number(row.output_token_cap),
    effective_from: String(row.effective_from),
    created_by: typeof row.created_by === 'string' ? row.created_by : null,
    created_at: String(row.created_at),
  };
}

/** 内置兜底配置（表为空且建种子失败时使用，与 DDL 默认值一致）。 */
function fallbackRateConfig(): CreditRateConfig {
  return {
    id: 0,
    version: 1,
    ...DEFAULT_RATE_VALUES,
    effective_from: new Date(0).toISOString(),
    created_by: null,
    created_at: new Date(0).toISOString(),
  };
}

let _rateConfigCache: { cfg: CreditRateConfig; at: number } | null = null;
const RATE_CONFIG_CACHE_TTL_MS = 5_000;

/** 清除费率缓存（费率变更后调用；测试也用它隔离状态）。 */
export function invalidateRateConfigCache(): void {
  _rateConfigCache = null;
}

/** 读取当前生效费率（最大 version）。首次建库时自动播种 v1 默认费率。 */
export function getCurrentRateConfig(): CreditRateConfig {
  if (
    _rateConfigCache &&
    Date.now() - _rateConfigCache.at < RATE_CONFIG_CACHE_TTL_MS
  ) {
    return _rateConfigCache.cfg;
  }
  try {
    const row = getDb()
      .prepare(
        'SELECT * FROM credit_rate_config ORDER BY version DESC LIMIT 1',
      )
      .get() as Record<string, unknown> | undefined;
    if (!row) {
      // 首次启动播种默认版本
      return createRateVersion({}, 'system_seed');
    }
    const cfg = rowToRateConfig(row);
    _rateConfigCache = { cfg, at: Date.now() };
    return cfg;
  } catch (err) {
    logger.warn({ err }, 'credit_rate_config unavailable, using defaults');
    return fallbackRateConfig();
  }
}

/** 费率字段范围校验（防非法配置破坏计费）。 */
export function validateRatePatch(
  patch: Partial<CreditRateConfig>,
): string | null {
  const positive = (v: number): boolean => Number.isFinite(v) && v >= 0;
  const rateFields = [
    'peak_input_per_m',
    'peak_input_cached_per_m',
    'peak_output_per_m',
    'valley_input_per_m',
    'valley_input_cached_per_m',
    'valley_output_per_m',
  ] as const;
  for (const field of rateFields) {
    const value = patch[field];
    if (value !== undefined && (!positive(value) || value > 100_000)) {
      return `${field} must be within [0, 100000]`;
    }
  }
  const hour = (v: number): boolean =>
    Number.isInteger(v) && v >= 0 && v <= 24;
  if (
    patch.peak_start_hour !== undefined &&
    !hour(patch.peak_start_hour)
  ) {
    return 'peak_start_hour must be an integer in [0, 24]';
  }
  if (patch.peak_end_hour !== undefined && !hour(patch.peak_end_hour)) {
    return 'peak_end_hour must be an integer in [0, 24]';
  }
  if (
    patch.daily_cap_credits !== undefined &&
    (!Number.isFinite(patch.daily_cap_credits) ||
      patch.daily_cap_credits <= 0 ||
      patch.daily_cap_credits > 1_000_000)
  ) {
    return 'daily_cap_credits must be within (0, 1000000]';
  }
  if (
    patch.low_balance_threshold !== undefined &&
    (!positive(patch.low_balance_threshold) ||
      patch.low_balance_threshold > 1_000_000)
  ) {
    return 'low_balance_threshold must be within (0, 1000000]';
  }
  if (
    patch.output_token_cap !== undefined &&
    (!Number.isInteger(patch.output_token_cap) ||
      patch.output_token_cap < 0 ||
      patch.output_token_cap > 10_000_000)
  ) {
    return 'output_token_cap must be an integer in [0, 10000000]';
  }
  return null;
}

/**
 * 创建新费率版本：以当前生效配置为基底，套用 patch 后插入新行。
 * 变更仅影响新请求；已有流水保持原 rate_version + 快照。
 */
export function createRateVersion(
  patch: Partial<CreditRateConfig>,
  actorId: string,
): CreditRateConfig {
  const invalid = validateRatePatch(patch);
  if (invalid) throw new Error(invalid);
  const db = getDb();
  const current = (() => {
    const row = db
      .prepare('SELECT * FROM credit_rate_config ORDER BY version DESC LIMIT 1')
      .get() as Record<string, unknown> | undefined;
    return row ? rowToRateConfig(row) : fallbackRateConfig();
  })();
  const next: CreditRateConfig = { ...current, ...patch };
  const invalidMerged = validateRatePatch(next);
  if (invalidMerged) throw new Error(invalidMerged);
  const now = new Date().toISOString();
  const result = db
    .prepare(
      `INSERT INTO credit_rate_config (
        version, peak_input_per_m, peak_input_cached_per_m, peak_output_per_m,
        valley_input_per_m, valley_input_cached_per_m, valley_output_per_m,
        peak_start_hour, peak_end_hour, daily_cap_credits,
        low_balance_threshold, output_token_cap, effective_from, created_by, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      current.version + 1,
      next.peak_input_per_m,
      next.peak_input_cached_per_m,
      next.peak_output_per_m,
      next.valley_input_per_m,
      next.valley_input_cached_per_m,
      next.valley_output_per_m,
      next.peak_start_hour,
      next.peak_end_hour,
      next.daily_cap_credits,
      next.low_balance_threshold,
      next.output_token_cap,
      now,
      actorId,
      now,
    );
  const cfg: CreditRateConfig = {
    ...next,
    id: Number(result.lastInsertRowid),
    version: current.version + 1,
    effective_from: now,
    created_by: actorId,
    created_at: now,
  };
  _rateConfigCache = { cfg, at: Date.now() };
  return cfg;
}

/** 积分体系总开关。 */
export function isCreditsEnabled(): boolean {
  return getSystemSettings().creditsEnabled === true;
}
