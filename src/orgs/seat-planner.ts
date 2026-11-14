/**
 * 席位规划器（2026-10-21 定稿，见 docs/客户开户与积分赠送方案.md §1）
 *
 * 目的：客户想增加席位时，系统替他算清楚"加席"与"升级档位"哪条更划算，
 * 销售照推荐走，不再手工算账。
 *
 * 口径（定稿）：
 *   - 三档价格：标准 4980 / 升级 9980 / 旗舰 19800（年度，自开户日算）
 *   - 档内增购席位：4980 元/席
 *   - 判定：目标席位 ≥ 下一档基础席位 → 升级；否则加席
 *   - 特例：标准版要 2 席时加席 4980、升级补差 5000，差 20 元但升级多 1 席
 *     → 仍推荐升级（用 1% 容差表达"几乎同价时优先升级"）
 *   - 旗舰已是最高档，只能加席
 */

import { PLAN_MATRIX } from './org-context.js';
import type { OrgPlan } from '../types.js';

export interface SeatPrices {
  /** 三档年费 */
  planPrices: Record<'standard' | 'upgrade' | 'flagship', number>;
  /** 档内增购单价 */
  extraSeatPrice: number;
}

export const DEFAULT_SEAT_PRICES: SeatPrices = {
  planPrices: { standard: 4980, upgrade: 9980, flagship: 19800 },
  extraSeatPrice: 4980,
};

/** 几乎同价时的判定容差（1%）：同价优先升级（客户多得席位与权益）。 */
const NEAR_PRICE_TOLERANCE = 0.01;

const UPGRADE_ORDER: Array<'standard' | 'upgrade' | 'flagship'> = [
  'standard',
  'upgrade',
  'flagship',
];

export type SeatAction = 'keep' | 'add_seats' | 'upgrade' | 'upgrade_then_add';

export interface SeatPath {
  action: SeatAction;
  /** 变更后档位 */
  plan: OrgPlan;
  /** 变更后总席位（基础 + 增购） */
  seats: number;
  /** 需支付金额（元） */
  cost: number;
  /** 增购席位数（action 含 add 时） */
  extraSeats: number;
  /** 是否为推荐路径 */
  recommended: boolean;
  /** 客户可见文案（零术语） */
  label: string;
}

export interface SeatPlanInput {
  plan: OrgPlan;
  /** 当前已增购席位数 */
  extraSeats?: number;
  /** 客户目标总席位 */
  targetSeats: number;
  prices?: SeatPrices;
}

/** 当前总席位。 */
export function currentSeatsOf(plan: OrgPlan, extraSeats = 0): number {
  return PLAN_MATRIX[plan].baseSeats + Math.max(0, Math.trunc(extraSeats));
}

function baseSeatsOf(plan: OrgPlan): number {
  return PLAN_MATRIX[plan].baseSeats;
}

/**
 * 计算"加席"与"升级"两条路径，并标出推荐项。
 * 免费版不在本规划器范围（升级档位由销售单独处理），按标准版处理。
 */
export function planSeatPurchase(input: SeatPlanInput): {
  currentSeats: number;
  targetSeats: number;
  paths: SeatPath[];
  recommended: SeatPath;
} {
  const prices = input.prices ?? DEFAULT_SEAT_PRICES;
  const plan: OrgPlan = input.plan === 'free' ? 'standard' : input.plan;
  const extraSeats = Math.max(0, Math.trunc(input.extraSeats ?? 0));
  const currentSeats = currentSeatsOf(plan, extraSeats);
  const targetSeats = Math.max(currentSeats, Math.trunc(input.targetSeats));

  const paths: SeatPath[] = [];

  // ① 不增加席位
  if (targetSeats === currentSeats) {
    const keep: SeatPath = {
      action: 'keep',
      plan,
      seats: currentSeats,
      cost: 0,
      extraSeats,
      recommended: true,
      label: '席位够用，无需变更',
    };
    return { currentSeats, targetSeats, paths: [keep], recommended: keep };
  }

  const need = targetSeats - currentSeats;

  // ② 只加席（任何档位都可行）
  paths.push({
    action: 'add_seats',
    plan,
    seats: targetSeats,
    cost: prices.extraSeatPrice * need,
    extraSeats: extraSeats + need,
    recommended: false,
    label: `在当前版本上增加 ${need} 个席位`,
  });

  // ③ 升级（逐个更高档位比较，取最便宜的一条——可能一步升两档）
  const currentIdx = UPGRADE_ORDER.indexOf(
    plan as 'standard' | 'upgrade' | 'flagship',
  );
  let cheapest: SeatPath | null = null;
  for (let i = currentIdx + 1; i < UPGRADE_ORDER.length; i += 1) {
    const higher = UPGRADE_ORDER[i];
    const higherBase = baseSeatsOf(higher);
    const upgradePrice =
      prices.planPrices[higher] -
      prices.planPrices[plan as 'standard' | 'upgrade' | 'flagship'];
    const extraNeed = Math.max(0, targetSeats - higherBase);
    const cost = upgradePrice + prices.extraSeatPrice * extraNeed;
    const candidate: SeatPath = {
      action: extraNeed > 0 ? 'upgrade_then_add' : 'upgrade',
      plan: higher,
      seats: Math.max(higherBase, targetSeats),
      cost,
      extraSeats: extraNeed,
      recommended: false,
      label:
        extraNeed > 0
          ? `升级到更高版本并增加 ${extraNeed} 个席位`
          : `升级到更高版本，共 ${higherBase} 个席位`,
    };
    if (!cheapest || candidate.cost < cheapest.cost) cheapest = candidate;
  }
  if (cheapest) paths.push(cheapest);

  // ④ 推荐：优先比价；几乎同价时优先升级（客户多得席位与权益）
  const addPath = paths.find((p) => p.action === 'add_seats')!;
  const upgradePath = paths.find(
    (p) => p.action === 'upgrade' || p.action === 'upgrade_then_add',
  );
  let recommended = addPath;
  if (upgradePath) {
    const nearlySame =
      upgradePath.cost <= addPath.cost * (1 + NEAR_PRICE_TOLERANCE);
    if (upgradePath.cost < addPath.cost || nearlySame) {
      recommended = upgradePath;
    }
  }
  recommended.recommended = true;

  return { currentSeats, targetSeats, paths, recommended };
}
