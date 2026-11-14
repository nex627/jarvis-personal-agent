/**
 * 多席位定时任务（仿 business-jobs 模式）：每小时 tick。
 *
 * ① 上海日切判定：免费版每日 20 发放（当日有效）+ 前日赠送清零
 * ② 到期状态机推进（active→read_only→disabled，留痕经 transitionOrgStatus）
 * ③ 月度/日汇总无需重置任务（按月键/日键自然滚动）
 *
 * 与积分正交：本任务只做 grant/expire 与状态机，不做任何 usage 扣减。
 */

import { getDb } from '../db.js';
import { logger } from '../logger.js';
import { shanghaiDateKey } from '../credits/credit-config.js';
import { getSystemSettings } from '../runtime-config.js';
import { roundCredits } from '../credits/credit-config.js';
import { applyCreditLedgerChange, logBillingAudit } from '../db.js';
import { advanceOrgExpiryStateMachine, expireDueGifts } from './org-plan.js';
import { runForEachTenant } from '../tenant-jobs.js';

let timer: ReturnType<typeof setInterval> | null = null;
/** 记录最近一次已发放的上海自然日（进程内幂等，防同日重复发放）。 */
let lastGrantedDate: string | null = null;

const TICK_MS = 60 * 60 * 1000; // 每小时

/**
 * 免费版每日发放（日切后第一次 tick 触发）：
 * - 前日赠送清零（expire：免费版余额全部来自每日发放，恒为 granted）
 * - 发放当日 20 积分（type='grant'，reference_type='free_daily'）
 */
export function tickFreeDailyGrant(): { orgs: number; amount: number } {
  const today = shanghaiDateKey();
  if (lastGrantedDate === today) {
    return { orgs: 0, amount: 0 };
  }
  const amount = getSystemSettings().freeDailyCredits ?? 20;
  if (!Number.isFinite(amount) || amount <= 0) {
    return { orgs: 0, amount: 0 };
  }
  const db = getDb();
  const freeOrgs = db
    .prepare(
      "SELECT id, owner_user_id FROM client_orgs WHERE plan = 'free' AND status = 'active'",
    )
    .all() as Array<{ id: string; owner_user_id: string }>;
  let granted = 0;
  for (const org of freeOrgs) {
    try {
      // 前日赠送清零（当日有效语义：旧 granted 全部作废再发新的）
      expireFreeGranted(org.id, org.owner_user_id, today);
      applyCreditLedgerChange({
        org_id: org.id,
        user_id: org.owner_user_id,
        type: 'grant',
        amount: roundCredits(amount),
        reason: '免费体验版每日发放',
        reference_type: 'free_daily',
        reference_id: today,
      });
      granted += 1;
    } catch (err) {
      logger.warn(
        { err, orgId: org.id },
        '[org-jobs] free daily grant failed for org',
      );
    }
  }
  lastGrantedDate = today;
  if (granted > 0) {
    logBillingAudit('org_free_daily_granted', 'system', null, {
      orgs: granted,
      amount,
      date: today,
    });
    logger.info(
      { orgs: granted, amount, date: today },
      '[org-jobs] free daily credits granted',
    );
  }
  return { orgs: granted, amount };
}

/** 免费版前日赠送清零（expire 留痕）。 */
function expireFreeGranted(
  orgId: string,
  ownerUserId: string,
  today: string,
): void {
  const wallet = (
    getDb()
      .prepare('SELECT granted_balance FROM credit_wallets WHERE org_id = ?')
      .get(orgId) as { granted_balance: number } | undefined
  );
  const granted = wallet?.granted_balance ?? 0;
  if (granted <= 0) return;
  applyCreditLedgerChange({
    org_id: orgId,
    user_id: ownerUserId,
    type: 'expire',
    amount: -roundCredits(granted),
    reason: '免费版每日发放次日清零',
    reference_type: 'plan_expire',
    reference_id: `free_daily_${today}`,
  });
}

/** 到期状态机推进（幂等，留痕经 transitionOrgStatus）。 */
export function tickOrgExpiryStateMachine(): void {
  const result = advanceOrgExpiryStateMachine('org_jobs');
  if (result.toReadOnly > 0 || result.toDisabled > 0) {
    logger.info(
      { toReadOnly: result.toReadOnly, toDisabled: result.toDisabled },
      '[org-jobs] org expiry state machine advanced',
    );
  }
}

/** 赠送覆盖期到期：作废未用完的赠送余额（充值余额不动）。 */
export function tickGiftExpiry(): void {
  const result = expireDueGifts();
  if (result.expired > 0) {
    logger.info(
      { expired: result.expired },
      '[org-jobs] gift allowance expired (granted balance cleared)',
    );
  }
}

/** 单次完整 tick（测试与手动触发用）。 */
export function runOrgJobsTickOnce(): void {
  tickFreeDailyGrant();
  tickGiftExpiry();
  tickOrgExpiryStateMachine();
}

/** 启动组织定时任务（幂等）。 */
export function startOrgJobs(): void {
  if (timer) return;
  // 启动后 5s 先跑一次（日切/状态机即时对齐），此后每小时
  setTimeout(() => {
    runForEachTenant('org-jobs', () => {
      try {
        runOrgJobsTickOnce();
      } catch (err) {
        logger.warn({ err }, '[org-jobs] initial tick failed');
      }
    });
  }, 5_000).unref?.();
  timer = setInterval(() => {
    runForEachTenant('org-jobs', () => {
      try {
        runOrgJobsTickOnce();
      } catch (err) {
        logger.warn({ err }, '[org-jobs] tick failed');
      }
    });
  }, TICK_MS);
  logger.info('Org jobs started (free daily grant + expiry state machine)');
}

/** 停止组织定时任务。 */
export function stopOrgJobs(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}
