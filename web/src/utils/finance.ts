// 财务数值工具（驾驶舱 / CRM 共用）

/** "50-80万" → 65（取区间中值，单位：万元）；无法解析返回 0 */
export function parseBudgetWan(budget: string | undefined | null): number {
  if (!budget) return 0;
  const range = budget.match(/(\d+)\s*[-~—]\s*(\d+)\s*万/);
  if (range) return (Number(range[1]) + Number(range[2])) / 2;
  const single = budget.match(/(\d+(?:\.\d+)?)\s*万/);
  if (single) return Number(single[1]);
  return 0;
}

/** 万元数值 → 金额文案：>=1亿 用亿，否则 ¥X,XXX万 */
export function fmtWan(n: number): string {
  if (n >= 10000) return `¥${(n / 10000).toFixed(2).replace(/\.?0+$/, '')}亿`;
  return `¥${Math.round(n).toLocaleString('zh-CN')}万`;
}
