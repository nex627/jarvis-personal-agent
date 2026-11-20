/**
 * 限流（docs/weave/67 号 §六）
 *
 * 一个应用写错死循环就能把共享的 Odoo 打挂，四个应用一起遭殃。
 * 首版进程内存滑动窗口，单实例够用；多实例再上 Redis（契约不变）。
 *
 * 维度：单用户读、单组织写。键里带 org + app，避免 A 应用把 B 应用的额度吃掉。
 */
const buckets = new Map(); // key → number[]（时间戳）

/** 清理保证 bucket 不无限增长 */
let _lastSweep = Date.now();
function sweep(now, windowMs) {
  if (now - _lastSweep < 60_000) return;
  _lastSweep = now;
  for (const [k, arr] of buckets) {
    const keep = arr.filter((t) => now - t < windowMs);
    if (keep.length) buckets.set(k, keep);
    else buckets.delete(k);
  }
}

/**
 * 记一次并判断是否超限。
 * @returns {{ok:boolean, remaining:number, retryAfterSec:number, limit:number}}
 */
export function hit(key, limit, windowMs = 60_000) {
  const now = Date.now();
  sweep(now, windowMs);
  const arr = (buckets.get(key) || []).filter((t) => now - t < windowMs);
  if (arr.length >= limit) {
    const oldest = arr[0] || now;
    const retryAfterSec = Math.max(1, Math.ceil((windowMs - (now - oldest)) / 1000));
    buckets.set(key, arr);
    return { ok: false, remaining: 0, retryAfterSec, limit };
  }
  arr.push(now);
  buckets.set(key, arr);
  return { ok: true, remaining: limit - arr.length, retryAfterSec: 0, limit };
}

/** 当前计数（验收/排查用，不消耗额度） */
export function peek(key, windowMs = 60_000) {
  const now = Date.now();
  return (buckets.get(key) || []).filter((t) => now - t < windowMs).length;
}

export function reset(key) {
  if (key) buckets.delete(key);
  else buckets.clear();
}

/** 默认限额，环境变量可覆盖（灰度/压测用） */
export const LIMITS = {
  userReadPerMin: Number(process.env.RATE_USER_READ || 60),
  orgWritePerMin: Number(process.env.RATE_ORG_WRITE || 30),
  maxListRows: Number(process.env.MAX_LIST_ROWS || 200),
  defaultListRows: Number(process.env.DEFAULT_LIST_ROWS || 80),
  maxExportRows: Number(process.env.MAX_EXPORT_ROWS || 5000),
};
