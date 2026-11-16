/**
 * 43 · 成本侧计价验收（纯函数层，不碰运行库）
 *
 *   node scripts/verify-pricing.mjs
 *
 * 依据：docs/weave/43 §三、44 R5；
 * 单价来源：https://api-docs.deepseek.com/quick_start/pricing （2026-11-15 核）
 */
import { isPeakHour, computeCost, priceUsage, HOLIDAYS_HANDLED } from '../base-server/pricing.mjs';

let pass = 0, failCount = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('  ✅ ' + name); }
  else { failCount++; console.log('  ❌ ' + name + (extra ? ' — ' + extra : '')); }
};
const near = (a, b, eps = 1e-12) => Math.abs(a - b) < eps;
const utc = (day, hour) => new Date(Date.UTC(2026, 10, day, hour, 0, 0)); // 2026-11 的 day 日

const FLASH_PEAK = {
  input_usd_per_m: 0.3, cache_read_usd_per_m: 0.006,
  cache_write_usd_per_m: 0, output_usd_per_m: 1.2, reasoning_usd_per_m: 0,
};
const FLASH_OFF = {
  input_usd_per_m: 0.15, cache_read_usd_per_m: 0.003,
  cache_write_usd_per_m: 0, output_usd_per_m: 0.6, reasoning_usd_per_m: 0,
};
const PRO_PEAK = {
  input_usd_per_m: 1.32, cache_read_usd_per_m: 0.044,
  cache_write_usd_per_m: 0, output_usd_per_m: 3.96, reasoning_usd_per_m: 0,
};

console.log('\n════════ 43 · 成本侧计价验收 ════════');

console.log('\n【1】UTC 峰时判定（官方：周一~周五 01:00-04:00 / 06:00-10:00）');
// 2026-11-16 是周一，11-15 是周日
check('周一 02:00 = 峰时', isPeakHour(utc(16, 2)) === true);
check('周一 07:00 = 峰时', isPeakHour(utc(16, 7)) === true);
check('周一 01:00 含在峰时', isPeakHour(utc(16, 1)) === true);
check('周一 04:00 起转闲时', isPeakHour(utc(16, 4)) === false);
check('周一 10:00 起转闲时', isPeakHour(utc(16, 10)) === false);
check('周一 05:00 = 闲时', isPeakHour(utc(16, 5)) === false);
check('周日 02:00 全天闲时', isPeakHour(utc(15, 2)) === false);
check('法定节假日未接入（需显式声明）', HOLIDAYS_HANDLED === false);

console.log('\n【2】token 拆分：总输入 − 命中 = 未命中（不能重复计费）');
const mixed = computeCost({ inputTokens: 286, cachedInputTokens: 200, outputTokens: 104 }, FLASH_PEAK);
check('未命中 = 86', mixed.tokens.missed === 86, String(mixed.tokens.missed));
check('命中 = 200', mixed.tokens.cached === 200);
check('总输入不被拆成两遍', near(mixed.tokens.totalInput, 286));
check('命中数超过总输入时被夹住',
  computeCost({ inputTokens: 10, cachedInputTokens: 99 }, FLASH_PEAK).tokens.missed === 0);

console.log('\n【3】官方价手算对照');
const plain = computeCost({ inputTokens: 286, outputTokens: 104 }, FLASH_PEAK);
// 286 × 0.3/1e6 + 104 × 1.2/1e6
check('286 输入 + 104 输出 = 0.0002106 USD',
  near(plain.cost_usd, 0.0002106, 1e-15), String(plain.cost_usd));
check('该值非 0（43 §三 实测被 roundCredits 抹零）', plain.cost_usd > 0);
check('不做 0.1 取整', String(plain.cost_usd).includes('0002106'));

const hit = computeCost({ inputTokens: 1_000_000, cachedInputTokens: 1_000_000 }, FLASH_PEAK);
const miss = computeCost({ inputTokens: 1_000_000, cachedInputTokens: 0 }, FLASH_PEAK);
check('1M 全命中 = $0.006', near(hit.cost_usd, 0.006), String(hit.cost_usd));
check('1M 全未命中 = $0.3', near(miss.cost_usd, 0.3), String(miss.cost_usd));
check('缓存差价 = 50 倍', near(miss.cost_usd / hit.cost_usd, 50));

const flashOut = computeCost({ outputTokens: 1_000_000 }, FLASH_PEAK).cost_usd;
const proOut = computeCost({ outputTokens: 1_000_000 }, PRO_PEAK).cost_usd;
check('flash 输出 1M = $1.2', near(flashOut, 1.2));
check('v4-pro 输出 1M = $3.96', near(proOut, 3.96));
check('模型差价真的进来了（3.3 倍）', near(proOut / flashOut, 3.3));

const off = computeCost({ inputTokens: 1_000_000, outputTokens: 1_000_000 }, FLASH_OFF).cost_usd;
const peak = computeCost({ inputTokens: 1_000_000, outputTokens: 1_000_000 }, FLASH_PEAK).cost_usd;
check('闲时 = 峰时一半（官方口径）', near(off / peak, 0.5), String(off / peak));

console.log('\n【4】无单价时绝不猜价');
const unp = priceUsage({ provider: 'deepseek', model: 'deepseek-flash',
                         tokens: { inputTokens: 286, outputTokens: 104 }, at: utc(16, 2) });
// 运行库尚未 apply m9，model_prices 不存在 → 必须返回 null，不是 0
check('迁移未 apply 时 cost_usd = null', unp.cost_usd === null, String(unp.cost_usd));
check('给出原因而不是静默', typeof unp.reason === 'string' && unp.reason.length > 0, unp.reason);
const unknown = priceUsage({ provider: 'nowhere', model: 'unknown-model', tokens: {}, at: utc(16, 2) });
check('未知模型也返回 null', unknown.cost_usd === null);

console.log(`\n════════ 结果：${pass} 通过 / ${failCount} 失败 ════════`);
process.exit(failCount ? 1 : 0);
