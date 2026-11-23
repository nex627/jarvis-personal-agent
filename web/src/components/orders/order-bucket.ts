/**
 * 销售订单状态桶 —— 原型 `orderListPage` 的 6 个标签。
 *
 * 原型销售订单列表只有 6 个状态：待生产 / 生产中 / 待出运 / 待尾款 / 已完成 / 异常。
 * 我们以 Odoo 为主数据，后端档位不足（只有 草稿 / 已确认 / 生产中 / 已发货 / 已取消），
 * 原型的「待出运 / 待尾款 / 已完成」在那边并不存在。所以这里**不新增枚举**，而是做投影：
 *
 *   1) 有履约节点进度时，按节点推导（与原型「状态由进度决定」的模型一致）：
 *        签收 done             → 已完成
 *        出运 done 且尾款 done  → 已完成
 *        出运 done 且尾款未收   → 待尾款（货已走，等尾款）
 *        质检 done             → 待出运
 *        备料 / 生产 done      → 生产中
 *        其余（含无节点）       → 待生产
 *   2) 一个节点都没勾时，回落到后端状态：
 *        草稿 / 待确认 / 待定金 / 已确认 / 待生产 → 待生产
 *        履约中 / 生产中                        → 生产中
 *        待出运                                → 待出运
 *        已出运 / 已发货 / 待尾款                → 待尾款
 *        已完成                                → 已完成
 *   3) 「异常」是叠加条件：交期已过且未完成（优先级最高）
 *   4) 「已取消」不进任何桶，只在「全部」里出现
 *
 * 因此 6 个桶相加 = 全部 − 作废单，页面上能自证。
 * 列表页与工作台共用这一份，避免两处算法不一致。
 */
import type { TradeOrder } from '@/services/trade-order-demo';

export const ORDER_BUCKETS = [
  '待生产',
  '生产中',
  '待出运',
  '待尾款',
  '已完成',
  '异常',
] as const;

export type OrderBucket = (typeof ORDER_BUCKETS)[number];

/** 后端状态兜底映射（一个履约节点都没勾时使用） */
const ORDER_STATUS_BUCKET: Record<string, OrderBucket> = {
  草稿: '待生产',
  待确认: '待生产',
  待定金: '待生产',
  已确认: '待生产',
  待生产: '待生产',
  履约中: '生产中',
  生产中: '生产中',
  待出运: '待出运',
  已出运: '待尾款',
  已发货: '待尾款',
  待尾款: '待尾款',
  已完成: '已完成',
};

/** 今天（本地时区的 YYYY-MM-DD），交期比较用 */
export function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

export function orderBucketOf(order: TradeOrder, today = todayIso()): OrderBucket | null {
  if (order.status === '已取消') return null;

  const done = new Set(
    order.milestones.filter((m) => m.state === 'done').map((m) => m.name),
  );

  let base: OrderBucket;
  if (done.size === 0) {
    base = ORDER_STATUS_BUCKET[order.status] ?? '待生产';
  } else if (done.has('签收')) {
    base = '已完成';
  } else if (done.has('出运')) {
    base = done.has('尾款') ? '已完成' : '待尾款';
  } else if (done.has('质检')) {
    base = '待出运';
  } else if (done.has('生产') || done.has('备料')) {
    base = '生产中';
  } else {
    base = '待生产';
  }

  // 交期已过仍未完成 → 异常（已完成的不算异常）
  if (base !== '已完成' && order.deliveryDate && order.deliveryDate < today) {
    return '异常';
  }
  return base;
}

/** 6 个桶 + 「全部」的计数；传入的订单应已按作废单范围过滤 */
export function countOrderBuckets(
  orders: TradeOrder[],
  today = todayIso(),
): Record<string, number> {
  const counts: Record<string, number> = { 全部: orders.length };
  for (const bucket of ORDER_BUCKETS) counts[bucket] = 0;
  for (const order of orders) {
    const bucket = orderBucketOf(order, today);
    if (bucket) counts[bucket] += 1;
  }
  return counts;
}
