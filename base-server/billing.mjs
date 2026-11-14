/**
 * 计费适配层（M3）：把旧引擎 src/credits/ 的峰谷定价口径移植进底座，
 * 作为「从计量事实 model_calls 读时派生」的计费视图。
 *
 * 设计边界（架构决策「先做计量、不做计费」）：
 *   - 底座只认 ledger 的固定单价（agent.price）作为已扣积分的事实源；
 *   - 本模块不写任何第二套钱账本，余额仍只由 ledger 求和得出；
 *   - token 计价只用于「派生成本」——将来要正式按 token 计费，直接把
 *     这份派生结果落地为 ledger 的 charge 即可，model_calls 结构不动。
 *
 * 旧引擎是 TypeScript + Postgres（依赖 db.js / orgs / billing 等一整条链），
 * 底座是 Node24 + SQLite + 零依赖 .mjs，运行时不同，无法直接 import；
 * 故只移植「定价纯函数」（峰谷判定 + 四舍五入 + 三分类计价），其余不搬。
 * 旧引擎的兑换码 / 月上限 / 钱包余额等计费闭环，留待第一个付费客户时再接。
 */

import { one, all } from './db.mjs';

// ---------------------------------------------------------------- 时区与精度（移植自 credit-config.ts）
const SHANGHAI_OFFSET_MINUTES = 8 * 60;

function shanghaiParts(at) {
  const shifted = new Date(at.getTime() + SHANGHAI_OFFSET_MINUTES * 60_000);
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    hour: shifted.getUTCHours(),
  };
}

/** 上海时区自然日键 'YYYY-MM-DD'（全项目唯一口径）。 */
export function shanghaiDateKey(at = new Date()) {
  const { year, month, day } = shanghaiParts(at);
  const pad = (n) => String(n).padStart(2, '0');
  return `${year}-${pad(month)}-${pad(day)}`;
}

/** 上海时区自然月键 'YYYY-MM'。 */
export function shanghaiMonthKey(at = new Date()) {
  const { year, month } = shanghaiParts(at);
  return `${year}-${String(month).padStart(2, '0')}`;
}

/** 单笔四舍五入到 0.1 积分（与旧引擎 roundCredits 一致）。 */
export function roundCredits(value) {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 10) / 10;
}

/** 客户可见展示格式：一位小数。 */
export function formatCredits(value) {
  return roundCredits(value).toFixed(1);
}

/** 峰谷判定：上海时区 [peak_start_hour, peak_end_hour) 为高峰。 */
export function isPeakHour(at = new Date(), cfg) {
  const start = cfg?.peak_start_hour ?? 9;
  const end = cfg?.peak_end_hour ?? 21;
  const hour = shanghaiParts(at).hour;
  if (start <= end) return hour >= start && hour < end;
  return hour >= start || hour < end; // 跨午夜配置（如 22→6）
}

// ---------------------------------------------------------------- 默认费率（与旧引擎 DEFAULT_RATE_VALUES 对齐）
export const DEFAULT_RATE = {
  version: 1,
  peak_input_per_m: 20,
  peak_input_cached_per_m: 4,
  peak_output_per_m: 60,
  valley_input_per_m: 10,
  valley_input_cached_per_m: 2,
  valley_output_per_m: 30,
  peak_start_hour: 9,
  peak_end_hour: 21,
};

function buildRateSnapshot(cfg, phase) {
  return phase === 'peak'
    ? { input: cfg.peak_input_per_m, cachedInput: cfg.peak_input_cached_per_m, output: cfg.peak_output_per_m }
    : { input: cfg.valley_input_per_m, cachedInput: cfg.valley_input_cached_per_m, output: cfg.valley_output_per_m };
}

// ---------------------------------------------------------------- 定价纯函数（移植自 credit-engine.ts 的 priceUsage + mapUsagePayload）
/**
 * tokens → 积分（纯函数，幂等、无副作用）。
 * 上游计量原始口径（model_calls 的 prompt/completion）已合并，这里直接收三分类。
 * 注：DEV 的 model_calls 不区分命中缓存输入，cachedInputTokens 恒为 0；
 *     生产若接入缓存命中计数，直接填这一项即可，函数已支持。
 */
export function priceTokens(tokens, at = new Date(), cfg = DEFAULT_RATE) {
  const t = {
    inputTokens: Math.max(0, tokens.inputTokens || 0),
    cachedInputTokens: Math.max(0, tokens.cachedInputTokens || 0),
    outputTokens: Math.max(0, tokens.outputTokens || 0),
  };
  const phase = isPeakHour(at, cfg) ? 'peak' : 'valley';
  const perM = (n, rate) => (n / 1_000_000) * rate;
  const rates = buildRateSnapshot(cfg, phase);
  const creditsInput = perM(t.inputTokens, rates.input);
  const creditsCachedInput = perM(t.cachedInputTokens, rates.cachedInput);
  const creditsOutput = perM(t.outputTokens, rates.output);
  const total = roundCredits(creditsInput + creditsCachedInput + creditsOutput);
  return {
    phase,
    creditsInput: roundCredits(creditsInput),
    creditsCachedInput: roundCredits(creditsCachedInput),
    creditsOutput: roundCredits(creditsOutput),
    totalCredits: total,
    rateSnapshot: rates,
  };
}

// ---------------------------------------------------------------- 费率读取（M3 billing_rates；无行用默认）
export function getRateConfig() {
  try {
    const row = one('SELECT * FROM billing_rates ORDER BY version DESC LIMIT 1');
    if (!row) return DEFAULT_RATE;
    return {
      version: Number(row.version),
      peak_input_per_m: Number(row.peak_input_per_m),
      peak_input_cached_per_m: Number(row.peak_input_cached_per_m),
      peak_output_per_m: Number(row.peak_output_per_m),
      valley_input_per_m: Number(row.valley_input_per_m),
      valley_input_cached_per_m: Number(row.valley_input_cached_per_m),
      valley_output_per_m: Number(row.valley_output_per_m),
      peak_start_hour: Number(row.peak_start_hour),
      peak_end_hour: Number(row.peak_end_hour),
    };
  } catch {
    return DEFAULT_RATE;
  }
}

// ---------------------------------------------------------------- 派生报告：从计量事实推导计费，不改账本
/**
 * 计费派生报告：从已计量的 model_calls 推导 token 成本。
 * 不写账本；返回「固定单价已扣（ledger）」与「token 应计（派生）」两份数，
 * 让两者的差一眼可见——这就是适配层要解决的「计量 vs 计费」对账。
 */
export function billingReport(orgId, { from, to } = {}) {
  const cfg = getRateConfig();
  const where = ['mc.org_id = ?', "mc.status IN ('ok','mock')"];
  const args = [orgId];
  if (from) { where.push('mc.created_at >= ?'); args.push(from); }
  if (to) { where.push('mc.created_at <= ?'); args.push(to); }
  const rows = all(
    `SELECT mc.id, mc.ref_id, mc.agent_id, mc.model, mc.provider,
            mc.prompt_tokens, mc.completion_tokens, mc.total_tokens, mc.created_at,
            COALESCE(r.product_id, 'prod_platform') AS product_key
       FROM model_calls mc
       LEFT JOIN resources r ON r.id = mc.agent_id
      WHERE ${where.join(' AND ')}
      ORDER BY mc.created_at DESC, mc.id DESC`,
    ...args
  );

  let tokenEstimated = 0;
  const byDay = {};       // 上海自然日 → { peak, valley, count }
  const byAgent = {};     // agent_id → { tokens, credits, count }
  const byProduct = {};   // product_id → { tokens, credits, count }

  for (const mc of rows) {
    const at = new Date(mc.created_at);
    const b = priceTokens({
      inputTokens: mc.prompt_tokens || 0,
      cachedInputTokens: 0,
      outputTokens: mc.completion_tokens || 0,
    }, at, cfg);
    tokenEstimated += b.totalCredits;
    const dayKey = shanghaiDateKey(at);
    byDay[dayKey] = byDay[dayKey] || { peak: 0, valley: 0, count: 0 };
    byDay[dayKey][b.phase] += b.totalCredits;
    byDay[dayKey].count += 1;
    byAgent[mc.agent_id] = byAgent[mc.agent_id] || { tokens: 0, credits: 0, count: 0 };
    byAgent[mc.agent_id].tokens += mc.total_tokens || 0;
    byAgent[mc.agent_id].credits += b.totalCredits;
    byAgent[mc.agent_id].count += 1;
    const pk = mc.product_key;
    byProduct[pk] = byProduct[pk] || { tokens: 0, credits: 0, count: 0 };
    byProduct[pk].tokens += mc.total_tokens || 0;
    byProduct[pk].credits += b.totalCredits;
    byProduct[pk].count += 1;
  }

  // 固定单价已扣（ledger 里 usage/refund 的净影响 = 当前按固定单价扣的积分）
  const ledgerRow = one(
    `SELECT COALESCE(SUM(CASE WHEN kind IN ('usage','refund') THEN -amount ELSE 0 END), 0) AS charged
       FROM ledger WHERE org_id = ?`, orgId
  );
  const meteringCharge = Number(ledgerRow?.charged || 0);

  return {
    org_id: orgId,
    rate: {
      version: cfg.version,
      peak: { input: cfg.peak_input_per_m, cachedInput: cfg.peak_input_cached_per_m, output: cfg.peak_output_per_m },
      valley: { input: cfg.valley_input_per_m, cachedInput: cfg.valley_input_cached_per_m, output: cfg.valley_output_per_m },
      peak_hours: `${cfg.peak_start_hour}:00–${cfg.peak_end_hour}:00 (UTC+8)`,
    },
    summary: {
      call_count: rows.length,
      metering_charge_points: roundCredits(meteringCharge),   // 当前按固定单价已扣的积分
      token_estimated_credits: roundCredits(tokenEstimated),  // 若改按 token 计价的派生成本
      delta_points: roundCredits(tokenEstimated - meteringCharge), // 两者口径差
    },
    by_day: Object.entries(byDay).sort().map(([d, v]) => ({
      date: d, peak: roundCredits(v.peak), valley: roundCredits(v.valley), count: v.count,
    })),
    by_agent: Object.entries(byAgent).map(([id, v]) => ({
      agent_id: id, tokens: v.tokens, credits: roundCredits(v.credits), count: v.count,
    })),
    by_product: Object.entries(byProduct).map(([id, v]) => ({
      product_id: id, tokens: v.tokens, credits: roundCredits(v.credits), count: v.count,
    })),
  };
}
