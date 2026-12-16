// 物料估量共用口径：置信度四档 + 灰底规则
//
// 为什么单独一个文件：MaterialsPage（台账）和 MatProjectDetail（估算工作台）
// 都要用这套档位。各写一份 = 两套口径，改一处漏一处，客户会看到同一个项目
// 在两个页面上显示不同的误差档。所以这里放唯一来源。
//
// 档位来源：客户 2026-12-10 认可的推荐档位（需求文档 §2.5.1），不随原型改。

export type ConfKey = 'clean_list' | 'drawing' | 'old_drawing' | 'count_only';

export const CONF: Record<ConfKey, { label: string; short: string; cls: string; rowCls?: string }> = {
  clean_list: { label: '≤10%（清单明确）', short: '≤10%', cls: 'bg-emerald-50 text-emerald-700' },
  drawing: { label: '≤20%（图纸推算）', short: '≤20%', cls: 'bg-amber-50 text-amber-700' },
  old_drawing: { label: '±30% 待现场核（老厂图纸）', short: '±30%', cls: 'bg-orange-100 text-orange-800' },
  count_only: { label: '仅数量（照片拍不到含量）', short: '仅数量', cls: 'bg-navy-900/[0.06] text-navy-900/60' },
};

/** 低置信度行整行浅灰底：防止有人拿"仅数量"的行去报价。 */
export const CONF_ROW_DIM: Partial<Record<ConfKey, string>> = {
  old_drawing: 'bg-navy-900/[0.015]',
  count_only: 'bg-navy-900/[0.03]',
};

/** 能否拿去报价：只有 count_only 明确不能（缺含量，不是缺精度）。 */
export const CAN_QUOTE: Record<ConfKey, boolean> = {
  clean_list: true,
  drawing: true,
  old_drawing: false,
  count_only: false,
};

/**
 * 档位对应的误差率（用于汇总卡的上下限计算）。
 * ★ 数值是客户 12-10 确认的 ±10/±20/±30，不是原型里的 ±5–8/±10–15。
 *   原型那套需要实测过磅校准支撑，我们一条过磅数据都没有，写上去就是承诺不了的事。
 */
export const BAND: Record<ConfKey, number | null> = {
  clean_list: 0.1,
  drawing: 0.2,
  old_drawing: 0.3,
  count_only: null,
};
