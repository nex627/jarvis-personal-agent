/**
 * 熔断器（docs/weave/67 号 §五）
 *
 * 没有它的时候，Odoo 挂了每个页面请求都要干等 8 秒超时——一个用户刷三下就把事件循环排满。
 * 策略：窗口内失败达阈值 → 打开熔断 → 冷却期内直接返回 CONNECTOR_DOWN，不真的去打底座；
 * 冷却结束放探针，成功则恢复。
 */

const FAIL_WINDOW_MS = Number(process.env.CIRCUIT_WINDOW_MS || 60_000);
const FAIL_THRESHOLD = Number(process.env.CIRCUIT_THRESHOLD || 3);
const COOLDOWN_MS = Number(process.env.CIRCUIT_COOLDOWN_MS || 5 * 60_000);

/** key → { failures: number[], openUntil: number, lastError: string } */
const state = new Map();

function slot(key) {
  let s = state.get(key);
  if (!s) { s = { failures: [], openUntil: 0, lastError: null, openedTimes: 0 }; state.set(key, s); }
  return s;
}

/** 打底座前先问：现在能不能打 */
export function guard(key = 'odoo') {
  const s = slot(key);
  const now = Date.now();
  if (s.openUntil && now < s.openUntil) {
    return { open: true, retryAfterMs: s.openUntil - now, reason: s.lastError };
  }
  return { open: false, retryAfterMs: 0 };
}

/** 失败一次（超时 / 拒绝 / 连不上都算） */
export function recordFailure(key = 'odoo', error = '') {
  const s = slot(key);
  const now = Date.now();
  s.failures = s.failures.filter((t) => now - t < FAIL_WINDOW_MS);
  s.failures.push(now);
  s.lastError = String(error || '').slice(0, 200);
  if (s.failures.length >= FAIL_THRESHOLD && now >= s.openUntil) {
    s.openUntil = now + COOLDOWN_MS;
    s.openedTimes += 1;
    console.error(`[circuit] ${key} 熔断 ${COOLDOWN_MS}ms（${s.failures.length} 次失败，最近: ${s.lastError}）`);
  }
  return { open: Date.now() < s.openUntil };
}

/** 成功一次：清失败计数并关闭熔断 */
export function recordSuccess(key = 'odoo') {
  const s = slot(key);
  s.failures = [];
  s.openUntil = 0;
  s.lastError = null;
}

/** 快照（/health 与验收脚本用） */
export function snapshot(key = 'odoo') {
  const s = slot(key);
  const now = Date.now();
  return {
    key,
    open: !!(s.openUntil && now < s.openUntil),
    retryAfterMs: s.openUntil > now ? s.openUntil - now : 0,
    recentFailures: s.failures.filter((t) => now - t < FAIL_WINDOW_MS).length,
    openedTimes: s.openedTimes,
    lastError: s.lastError,
  };
}

/** 运维手动复位 */
export function reset(key = 'odoo') {
  state.delete(key);
}
