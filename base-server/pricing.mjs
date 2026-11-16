/**
 * 成本侧计价（M9 / 43 号）：token → USD，按模型 + 按时段。
 *
 * 边界（务必别越）：
 *   - 这里只算**上游真实成本**，不算积分、不算售价、不加倍率、不做四舍五入。
 *     积分与倍率属商业定价，见 42 号（挂起）。
 *   - 单价来自 model_prices 表（官方公开价，带 source / effective_from / version）。
 *     查不到就返回 cost_usd=null 并给 reason，**绝不猜价、绝不按 0 记**。
 *   - 峰谷是上游的采购价时间差，不是给买家的折扣：42 §六 判定一。
 *
 * 官方口径（2026-11-15 核，https://api-docs.deepseek.com/quick_start/pricing）：
 *   单位 USD / 1M tokens；闲时 = 峰时的一半；
 *   峰时 = UTC 周一~周五 01:00-04:00 与 06:00-10:00，排除中国法定节假日；
 *   其余（含周末、节假日全天）为闲时。
 */
import { one, all } from './db.mjs';

/** 中国法定节假日表尚未接入。节假日会被判成峰时（成本高估，不会少计），方向保守。 */
export const HOLIDAYS_HANDLED = false;

/** UTC 峰时判定。返回 true = 按 peak 价，false = 按 offpeak 价。 */
export function isPeakHour(at = new Date()) {
  const day = at.getUTCDay();                       // 0=周日, 6=周六
  if (day === 0 || day === 6) return false;        // 周末全天闲时
  const h = at.getUTCHours();
  return (h >= 1 && h < 4) || (h >= 6 && h < 10);
}

/**
 * 纯函数：按一份单价算成本。不查库、不取整、无副作用。
 *
 * ⚠️ 关键口径：inputTokens 是**总输入**（上游 prompt_tokens），
 *    cachedInputTokens 是其中命中缓存的部分。未命中 = 总输入 − 命中。
 *    直接把总输入按 miss 价再叠加一份 cache_read，会重复计费。
 */
export function computeCost(tokens, price) {
  const totalInput = Math.max(0, Number(tokens.inputTokens) || 0);
  const cached = Math.min(totalInput, Math.max(0, Number(tokens.cachedInputTokens) || 0));
  const missed = totalInput - cached;
  const creation = Math.max(0, Number(tokens.cacheCreationTokens) || 0);
  const output = Math.max(0, Number(tokens.outputTokens) || 0);
  const reasoning = Math.max(0, Number(tokens.reasoningTokens) || 0);
  const perM = (n, rate) => (n / 1_000_000) * (Number(rate) || 0);
  const parts = {
    missed_input_usd: perM(missed, price.input_usd_per_m),
    cached_input_usd: perM(cached, price.cache_read_usd_per_m),
    cache_creation_usd: perM(creation, price.cache_write_usd_per_m),
    output_usd: perM(output, price.output_usd_per_m),
    reasoning_usd: perM(reasoning, price.reasoning_usd_per_m),
  };
  return {
    cost_usd: Object.values(parts).reduce((a, b) => a + b, 0),
    tokens: { totalInput, cached, missed, creation, output, reasoning },
    parts,
    // 不做 roundCredits：43 §三 实测 0.012 被 0.1 精度抹成 0。
    // 金额定格在流水里，展示层才取整。
  };
}

/** 查一份有效单价。精确匹配优先，其次子串匹配；取最大 version。无匹配返回 null。 */
export function resolvePrice(provider, model, phase, version = null) {
  let row = null;
  try {
    const v = version == null
      ? (one('SELECT MAX(version) v FROM model_prices')?.v ?? null)
      : version;
    if (v == null) return null;
    row = one(
      `SELECT * FROM model_prices
        WHERE provider=? AND phase=? AND version=? AND pattern=?
        LIMIT 1`, provider, phase, v, model);
    if (!row) {
      const rows = all(
        'SELECT * FROM model_prices WHERE provider=? AND phase=? AND version=? ORDER BY LENGTH(pattern) DESC',
        provider, phase, v);
      row = rows.find((r) => model && String(model).includes(r.pattern)) || null;
    }
  } catch {
    return null;   // 表不存在（迁移未 apply）→ 视为无价，不抛
  }
  return row || null;
}

/**
 * 组合函数：定位单价 → 算成本 → 产出可入 model_calls / ledger 的快照。
 * 失败时 cost_usd 恒为 null，reason 说明原因，调用方必须写 NULL 而不是 0。
 */
export function priceUsage({ provider, model, tokens, at = new Date() }) {
  const phase = isPeakHour(at) ? 'peak' : 'offpeak';
  const price = resolvePrice(provider, model, phase);
  if (!price) {
    return { cost_usd: null, phase, reason: 'unpriced_model', price_id: null,
             version: null, snapshot: null };
  }
  const c = computeCost(tokens, price);
  const snapshot = {
    price_id: price.id,
    pattern: price.pattern,
    phase,
    version: price.version,
    source: price.source,
    effective_from: price.effective_from,
    rates_usd_per_m: {
      input: price.input_usd_per_m,
      cached_input: price.cache_read_usd_per_m,
      cache_creation: price.cache_write_usd_per_m,
      output: price.output_usd_per_m,
      reasoning: price.reasoning_usd_per_m,
    },
  };
  return {
    cost_usd: c.cost_usd,
    phase,
    reason: null,
    price_id: price.id,
    version: price.version,
    snapshot: JSON.stringify(snapshot),
    breakdown: c.parts,
    tokens: c.tokens,
  };
}
