/**
 * 积分计费引擎：定价（纯函数）、双闸门（组织状态→池余额→席位月上限）、
 * 请求级扣费（幂等，org 归属内部解析）、手动调账、欢迎积分。
 *
 * 所有积分变更必须走本模块（或 credit-redeem）的事务函数，
 * 禁止直接 UPDATE credit_wallets。
 *
 * 多席位改造（架构设计 §4.2）：
 * - checkCreditAccess 三段判定：①org.status≠active → 拒 ②org 钱包余额<=0 → 拒
 *   ③席位当月用量 >= monthlySeatCap → 拒（只拦本人）。daily_cap 判定已废弃
 *   （Q4：credit_rate_config.daily_cap_credits 字段保留仅注释兼容）。
 * - chargeUsageForEvent 内部 resolveUserOrg → org 钱包扣减（分账在账本事务内）
 *   → 流水双维度 → 月用量 upsert。调用方（usage-service.ts）签名不变零改动。
 */

import {
  getCreditWalletByKey,
  getCreditDailyUsage,
  applyCreditLedgerChange,
  getCreditTransactionByEventId,
  getUserById,
  getCreditMonthlyUsage,
  logBillingAudit,
} from '../db.js';
import {
  getCurrentRateConfig,
  isPeakHour,
  roundCredits,
  shanghaiDateKey,
  shanghaiMonthKey,
  isCreditsEnabled,
} from './credit-config.js';
import { resolveUserOrg, monthlyCapOf, isMultiseatEnabled } from '../orgs/org-context.js';
import { getSystemSettings } from '../runtime-config.js';
import { logger } from '../logger.js';
import { invalidateUserBillingCache } from '../billing.js';
import type { UsagePayload } from '../usage-service.js';
import type {
  CreditAccessResult,
  CreditBreakdown,
  CreditRateConfig,
  CreditTransaction,
  CreditWallet,
} from '../types.js';

/** 定价输入：token→计费项映射后的三分类（见 mapUsagePayload）。 */
export interface TokenUsage {
  /** 未命中缓存的输入 tokens */
  inputTokens: number;
  /** 命中缓存的输入 tokens */
  cachedInputTokens: number;
  /** 输出 tokens */
  outputTokens: number;
}

/**
 * 上游计量口径 → 定价三分类（唯一口径，写死在此）：
 * - 未命中缓存输入 = inputTokens + cacheCreationInputTokens
 * - 命中缓存输入   = cacheReadInputTokens
 * - 输出          = outputTokens + reasoningTokens
 */
export function mapUsagePayload(usage: UsagePayload): TokenUsage {
  const nonNegative = (v: number | undefined): number =>
    Number.isFinite(v) ? Math.max(0, v || 0) : 0;
  return {
    inputTokens:
      nonNegative(usage.inputTokens) +
      nonNegative(usage.cacheCreationInputTokens),
    cachedInputTokens: nonNegative(usage.cacheReadInputTokens),
    outputTokens:
      nonNegative(usage.outputTokens) + nonNegative(usage.reasoningTokens),
  };
}

/** 单笔费率快照 JSON（写入流水 rate_snapshot 列）。 */
function buildRateSnapshot(
  cfg: CreditRateConfig,
  phase: 'peak' | 'valley',
): Record<string, number> {
  return phase === 'peak'
    ? {
        input: cfg.peak_input_per_m,
        cachedInput: cfg.peak_input_cached_per_m,
        output: cfg.peak_output_per_m,
      }
    : {
        input: cfg.valley_input_per_m,
        cachedInput: cfg.valley_input_cached_per_m,
        output: cfg.valley_output_per_m,
      };
}

/**
 * tokens → 积分（纯函数）。
 * 分项计费（未命中/命中/输出）后合计，单笔四舍五入到 0.1 积分。
 */
export function priceUsage(
  tokens: TokenUsage,
  at: Date,
  cfg: CreditRateConfig = getCurrentRateConfig(),
): CreditBreakdown {
  const phase: 'peak' | 'valley' = isPeakHour(at, cfg) ? 'peak' : 'valley';
  const perM = (n: number, rate: number): number =>
    (Math.max(0, n) / 1_000_000) * rate;
  const rates = buildRateSnapshot(cfg, phase);
  const creditsInput = perM(tokens.inputTokens, rates.input);
  const creditsCachedInput = perM(tokens.cachedInputTokens, rates.cachedInput);
  const creditsOutput = perM(tokens.outputTokens, rates.output);
  const totalCredits = roundCredits(
    creditsInput + creditsCachedInput + creditsOutput,
  );
  return {
    phase,
    creditsInput: roundCredits(creditsInput),
    creditsCachedInput: roundCredits(creditsCachedInput),
    creditsOutput: roundCredits(creditsOutput),
    totalCredits,
    rateVersion: cfg.version,
    rateSnapshot: rates,
  };
}

/** 钱包键解析：多席位 = org_id；一期口径 = userId。 */
function walletKeyOf(userId: string): string {
  const ctx = resolveUserOrg(userId);
  return ctx ? ctx.org_id : userId;
}

/**
 * 钱包查询（不存在时返回零余额只读视图，不落库）。
 * 多席位：读组织钱包；无 org 用户：读本人钱包（一期口径）。
 */
export function getWallet(userId: string): CreditWallet {
  const key = walletKeyOf(userId);
  return (
    getCreditWalletByKey(key) ?? {
      user_id: key,
      org_id: key,
      balance: 0,
      granted_balance: 0,
      total_granted: 0,
      total_consumed: 0,
      updated_at: new Date().toISOString(),
    }
  );
}

// --- 月上限触发/恢复审计（进程内状态，避免每次闸门重复记审计） ---
const _monthlyCapBlockedUsers = new Set<string>();

function noteMonthlyCapTransition(
  userId: string,
  blocked: boolean,
): void {
  const wasBlocked = _monthlyCapBlockedUsers.has(userId);
  if (blocked && !wasBlocked) {
    _monthlyCapBlockedUsers.add(userId);
    try {
      logBillingAudit('credit_daily_cap_triggered', userId, null, {
        scope: 'monthly_cap',
      });
    } catch {
      /* 审计失败不阻塞闸门 */
    }
  } else if (!blocked && wasBlocked) {
    _monthlyCapBlockedUsers.delete(userId);
    try {
      logBillingAudit('credit_daily_cap_recovered', userId, null, {
        scope: 'monthly_cap',
      });
    } catch {
      /* ignore */
    }
  }
}

/**
 * 双闸门（预付费口径，多席位三段判定）：
 * ① org.status ≠ 'active' → 'org_read_only'（"版本已到期，续费后可继续使用"）
 * ② org 钱包 balance <= 0 → 'insufficient_credits'（"积分余额不足，请联系管理员充值"）
 * ③ 席位当月用量 >= monthlySeatCap(plan) → 'monthly_cap_exceeded'
 *    （"本月积分用量已达上限，下月自动恢复"——仅拦该成员，不影响其他成员）
 * ④ 放行。daily_cap 判定已删除（Q4 定版：
 *    credit_rate_config.daily_cap_credits 字段保留但不再作为闸门条件，仅兼容）。
 */
export function checkCreditAccess(userId: string): CreditAccessResult {
  const cfg = getCurrentRateConfig();
  const walletKey = walletKeyOf(userId);
  const wallet = getCreditWalletByKey(walletKey);
  const balance = wallet?.balance ?? 0;
  const today = shanghaiDateKey();
  const daily = getCreditDailyUsage(userId, today);
  const todayUsed = daily?.total_credits ?? 0;

  const orgCtx = resolveUserOrg(userId);
  if (orgCtx && isMultiseatEnabled()) {
    // ① 组织状态
    if (orgCtx.status !== 'active') {
      return {
        allowed: false,
        blockType: 'org_read_only',
        reason: '版本已到期，续费后可继续使用',
        balance,
        todayUsed,
        dailyCap: cfg.daily_cap_credits,
      };
    }
    // ② 组织池余额
    if (balance <= 0) {
      return {
        allowed: false,
        blockType: 'insufficient_credits',
        reason: '积分余额不足，请联系管理员充值',
        balance,
        todayUsed,
        dailyCap: cfg.daily_cap_credits,
      };
    }
    // ③ 席位月上限（上海月键；只拦本人）
    const month = shanghaiMonthKey();
    const monthly = getCreditMonthlyUsage(orgCtx.org_id, userId, month);
    const monthUsed = monthly?.credits_used ?? 0;
    const monthlyCap = monthlyCapOf(orgCtx.plan);
    if (monthUsed >= monthlyCap) {
      noteMonthlyCapTransition(userId, true);
      return {
        allowed: false,
        blockType: 'monthly_cap_exceeded',
        reason: '本月积分用量已达上限，下月自动恢复',
        balance,
        todayUsed,
        dailyCap: cfg.daily_cap_credits,
        monthUsed,
        monthlyCap,
      };
    }
    noteMonthlyCapTransition(userId, false);
    return {
      allowed: true,
      balance,
      todayUsed,
      dailyCap: cfg.daily_cap_credits,
      monthUsed,
      monthlyCap,
    };
  }

  // 一期口径回落（multiseatEnabled=false 或无 org 用户）：仅余额闸门
  if (balance <= 0) {
    return {
      allowed: false,
      blockType: 'insufficient_credits',
      reason: '积分余额不足，请联系服务商充值',
      balance,
      todayUsed,
      dailyCap: cfg.daily_cap_credits,
    };
  }
  return {
    allowed: true,
    balance,
    todayUsed,
    dailyCap: cfg.daily_cap_credits,
  };
}

/** chargeUsageForEvent 入参。usage 为上游计量原始口径。 */
export interface UsageChargeInput {
  userId: string;
  eventId: string;
  usage: UsagePayload;
  /** 事件时刻（决定峰谷与自然日）；缺省为当前时间。 */
  createdAt?: string;
}

/**
 * 请求级扣费：定价 → 单事务内（流水 org_id+user_id 双维度 + 组织钱包扣减
 * 【先扣充值后扣赠送分账在账本事务内】+ 月用量 upsert + 日汇总 upsert）。
 * - event_id UNIQUE 幂等：同 eventId 重放为 no-op（inserted=false）。
 * - admin / creditsEnabled=false → no-op。
 * - 允许把余额扣成负数（最后一次请求按实际用量扣费，下一次被闸门拒绝）。
 */
export function chargeUsageForEvent(
  input: UsageChargeInput,
): { inserted: boolean; breakdown?: CreditBreakdown } {
  if (!isCreditsEnabled()) return { inserted: false };
  const user = getUserById(input.userId);
  if (!user || user.role === 'admin') return { inserted: false };

  if (getCreditTransactionByEventId(input.eventId)) {
    return { inserted: false };
  }

  const at = input.createdAt ? new Date(input.createdAt) : new Date();
  const tokens = mapUsagePayload(input.usage);
  const breakdown = priceUsage(tokens, at);
  const amount = -breakdown.totalCredits;
  const dateKey = shanghaiDateKey(at);
  const monthKey = shanghaiMonthKey(at);
  const now = new Date().toISOString();
  // org 归属在 engine 内部解析（usage-service.ts 零改动）
  const orgId = walletKeyOf(input.userId);

  applyCreditLedgerChange({
    event_id: input.eventId,
    org_id: orgId,
    user_id: input.userId,
    type: 'usage',
    amount,
    phase: breakdown.phase,
    input_tokens: tokens.inputTokens,
    cached_input_tokens: tokens.cachedInputTokens,
    output_tokens: tokens.outputTokens,
    rate_version: breakdown.rateVersion,
    rate_snapshot: JSON.stringify(breakdown.rateSnapshot),
    credits_input: breakdown.creditsInput,
    credits_cached_input: breakdown.creditsCachedInput,
    credits_output: breakdown.creditsOutput,
    reason: 'AI服务消耗',
    reference_type: 'usage_event',
    reference_id: input.eventId,
    actor_id: null,
    created_at: input.createdAt || now,
    daily_date: dateKey,
    daily_peak: breakdown.phase === 'peak' ? breakdown.totalCredits : 0,
    daily_valley: breakdown.phase === 'valley' ? breakdown.totalCredits : 0,
    monthly_month: monthKey,
  });
  invalidateUserBillingCache(input.userId);
  return { inserted: true, breakdown };
}

/**
 * 手动调账（管理员调增/调减，留痕）。amount 正=调增，负=调减。
 * 调减不允许把余额扣成负数。多席位：按组织钱包调账（org 解析内部完成）。
 */
export function adjustCreditsManually(
  userId: string,
  amount: number,
  reason: string,
  actorId: string,
): CreditTransaction {
  const normalized = roundCredits(amount);
  if (!Number.isFinite(normalized) || normalized === 0) {
    throw new Error('调整数额不能为 0');
  }
  const walletKey = walletKeyOf(userId);
  const wallet = getCreditWalletByKey(walletKey);
  if (wallet && wallet.balance + normalized < 0) {
    throw new Error('调减后余额不能为负数');
  }
  const tx = applyCreditLedgerChange({
    org_id: walletKey,
    user_id: userId,
    type: 'admin_adjust',
    amount: normalized,
    reason: reason || '管理员调整',
    reference_type: 'admin_adjust',
    reference_id: null,
    actor_id: actorId,
  });
  logBillingAudit(
    normalized > 0 ? 'credit_admin_adjust_up' : 'credit_admin_adjust_down',
    userId,
    actorId,
    { amount: normalized, reason, balanceAfter: tx.balance_after },
  );
  invalidateUserBillingCache(userId);
  return tx;
}

/**
 * 新客户欢迎积分（按 runtime-config welcomeCredits 配置，默认 0 = 不赠送）。
 * 注册钩子调用；失败仅记日志，不阻塞注册。
 */
export function grantWelcomeCredits(userId: string): void {
  const amount = getSystemSettings().welcomeCredits;
  if (!Number.isFinite(amount) || amount <= 0) return;
  try {
    const tx = applyCreditLedgerChange({
      org_id: walletKeyOf(userId),
      user_id: userId,
      type: 'grant',
      amount: roundCredits(amount),
      reason: '新客户开通赠送',
      reference_type: 'welcome',
      reference_id: null,
      actor_id: null,
    });
    logBillingAudit('credit_welcome_granted', userId, null, {
      amount: tx.amount,
      balanceAfter: tx.balance_after,
    });
  } catch (err) {
    // grantWelcomeCredits 不抛错：注册主流程不能被积分失败阻塞
    logger.warn({ err, userId }, '[credits] grantWelcomeCredits failed');
  }
}

/** 供 credit-redeem 使用的入账底层（统一事务路径）。 */
export function creditLedgerChange(
  params: Parameters<typeof applyCreditLedgerChange>[0],
): CreditTransaction {
  return applyCreditLedgerChange(params);
}
