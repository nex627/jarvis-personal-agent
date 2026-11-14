/**
 * 组织版本生命周期：开通/变更/续费/增购席位/状态机/赠送发放与作废。
 *
 * 红线（架构设计 §8）：
 * - 一切状态流转必须经 transitionOrgStatus() 写 org_plan_events 留痕。
 * - 分账数学只在 db.applyCreditLedgerChange 事务内（本模块只调它）。
 * - grant/expire 流水 reason 含档位名（客户可见文案零技术术语）。
 * - org 变更后必须失效缓存（org-context + billing LRU）。
 */

import {
  applyCreditLedgerChange,
  getClientOrgById,
  getDb,
  insertClientOrg,
  insertOrgPlanEvent,
  listClientOrgs,
  listClientOrgsForStatusTransition,
  updateClientOrgFields,
  getCreditWalletByKey,
  setUserOrg,
} from '../db.js';
import {
  PLAN_LABELS,
  PLAN_MATRIX,
  invalidateOrgContextCache,
  generateOrgId,
} from './org-context.js';
import { roundCredits } from '../credits/credit-config.js';
import { invalidateUserBillingCache } from '../billing.js';
import type { ClientOrg, CreditTransaction, OrgPlan, OrgStatus } from '../types.js';

/** 开通入参。 */
export interface OpenOrgInput {
  /** 客户主账号 user_id（成为 org_owner） */
  ownerUserId: string;
  ownerUsername: string;
  plan: OrgPlan;
  validFrom?: string | null;
  validTo?: string | null;
  note?: string | null;
}

function nowIso(): string {
  return new Date().toISOString();
}

/** org 数据变更后统一失效缓存（红线§8.1）。 */
function invalidateOrgCaches(userIds: string[]): void {
  invalidateOrgContextCache();
  for (const userId of userIds) {
    invalidateUserBillingCache(userId);
  }
}

/**
 * 一次性赠送发放（开通/变更/续费）：type='grant'，reason 含档位名。
 * 免费版 oneTimeGrant=0 → no-op 返回 null。
 */
export function grantPlanCredits(
  orgId: string,
  plan: OrgPlan,
  actorId: string | null,
  reasonOverride?: string,
): CreditTransaction | null {
  const amount = PLAN_GRANTS[plan];
  if (!amount || amount <= 0) return null;
  const org = getClientOrgById(orgId);
  const ownerUserId = org?.owner_user_id ?? actorId ?? orgId;
  return applyCreditLedgerChange({
    org_id: orgId,
    user_id: ownerUserId,
    type: 'grant',
    amount: roundCredits(amount),
    reason: reasonOverride ?? `${PLAN_LABELS[plan]}开通赠送`,
    reference_type: 'plan_grant',
    reference_id: orgId,
    actor_id: actorId,
  });
}

/**
 * 赠送额度（2026-10-21 定稿）：每席位每月 100×30=3000 积分；
 * 标准版送 1 个月，升级/旗舰各送 3 个月；开户一次性到账，
 * 覆盖到「开户日 + N 个月」，到期未用完作废。充值余额不受影响。
 */
export const GIFT_CREDITS_PER_SEAT_PER_MONTH = 100 * 30;

/** 各档赠送月数（免费版 0 = 走每日 20）。 */
export const GIFT_MONTHS: Record<OrgPlan, number> = {
  free: 0,
  standard: 1,
  upgrade: 3,
  flagship: 3,
};

/** 月额度 = 3000 × 席位数。 */
export function monthlyGiftFor(plan: OrgPlan, seats: number): number {
  if (plan === 'free') return 0;
  return GIFT_CREDITS_PER_SEAT_PER_MONTH * Math.max(0, Math.trunc(seats));
}

/** 版本一次性赠送额度（= 月额度 × 赠送月数）。 */
export const PLAN_GRANTS: Record<OrgPlan, number> = {
  free: 0,
  standard: monthlyGiftFor('standard', 1) * GIFT_MONTHS.standard,
  upgrade: monthlyGiftFor('upgrade', 3) * GIFT_MONTHS.upgrade,
  flagship: monthlyGiftFor('flagship', 5) * GIFT_MONTHS.flagship,
};

/** 组织当前总席位（基础 + 增购）。 */
export function totalSeatsOf(org: ClientOrg): number {
  return PLAN_MATRIX[org.plan].baseSeats + Math.max(0, org.extra_seats || 0);
}

/** ISO 时间 + N 个自然月（保持日/时分秒；月末溢出回退到当月最后一天）。 */
export function addMonthsIso(iso: string, months: number): string {
  const d = new Date(iso);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const lastDay = new Date(
    Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0),
  ).getUTCDate();
  d.setUTCDate(Math.min(day, lastDay));
  return d.toISOString();
}

/** 两个 ISO 之间的整月数（floor，按日对齐；不足一月记 0）。 */
export function wholeMonthsBetween(fromIso: string, toIso: string): number {
  const a = new Date(fromIso);
  const b = new Date(toIso);
  if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime())) return 0;
  if (b.getTime() <= a.getTime()) return 0;
  let months =
    (b.getUTCFullYear() - a.getUTCFullYear()) * 12 +
    (b.getUTCMonth() - a.getUTCMonth());
  // 日未到（如 2/15 → 3/1）不算满月
  if (b.getUTCDate() < a.getUTCDate()) months -= 1;
  return Math.max(0, months);
}

/** 覆盖期剩余整月数（向上取整：不足一月按一月算，对客户更宽松）。 */
export function remainingGiftMonths(
  coveredUntil: string | null | undefined,
  at: Date = new Date(),
): number {
  if (!coveredUntil) return 0;
  const ms = Date.parse(coveredUntil) - at.getTime();
  if (!Number.isFinite(ms) || ms <= 0) return 0;
  const floor = wholeMonthsBetween(at.toISOString(), coveredUntil);
  const hasRemainder =
    Date.parse(addMonthsIso(at.toISOString(), floor)) < Date.parse(coveredUntil);
  return hasRemainder ? floor + 1 : Math.max(1, floor);
}

/**
 * 作废赠送余额（换档/续费/免费日切前清零）：type='expire'，留痕。
 * granted_balance=0 时返回 null（无需作废）。
 */
export function expireGrantedBalance(
  orgId: string,
  reason: string,
  actorId: string | null,
): CreditTransaction | null {
  const wallet = getCreditWalletByKey(orgId);
  const granted = wallet?.granted_balance ?? 0;
  if (!wallet || granted <= 0) return null;
  const org = getClientOrgById(orgId);
  const ownerUserId = org?.owner_user_id ?? orgId;
  return applyCreditLedgerChange({
    org_id: orgId,
    user_id: ownerUserId,
    type: 'expire',
    amount: -roundCredits(granted),
    reason: reason || '版本到期赠送作废',
    reference_type: 'plan_expire',
    reference_id: orgId,
    actor_id: actorId,
  });
}

/** 任意额度赠送（加席补发/升级补差用）。 */
export function grantCreditsAmount(
  orgId: string,
  amount: number,
  reason: string,
  actorId: string | null,
): CreditTransaction | null {
  const value = roundCredits(amount);
  if (!Number.isFinite(value) || value <= 0) return null;
  const org = getClientOrgById(orgId);
  const ownerUserId = org?.owner_user_id ?? actorId ?? orgId;
  return applyCreditLedgerChange({
    org_id: orgId,
    user_id: ownerUserId,
    type: 'grant',
    amount: value,
    reason,
    reference_type: 'plan_grant',
    reference_id: orgId,
    actor_id: actorId,
  });
}

/** 开通组织：建 client_orgs + users.org 归属 + 一次性赠送 + 留痕。 */
export function openOrgPlan(input: OpenOrgInput, actorId: string): ClientOrg {
  const now = nowIso();
  const orgId = generateOrgId();
  const org: ClientOrg = {
    id: orgId,
    name: input.ownerUsername || input.ownerUserId,
    owner_user_id: input.ownerUserId,
    plan: input.plan,
    extra_seats: 0,
    valid_from: input.validFrom ?? now,
    valid_to: input.validTo ?? null,
    status: 'active',
    status_changed_at: null,
    crm_sharing_enabled: 1,
    created_at: now,
    updated_at: now,
  };
  insertClientOrg(org);
  // 主账号归属（org_owner）
  setUserOrg(input.ownerUserId, orgId, 'org_owner');
  // 一次性赠送（免费版 no-op）：覆盖到 开户日 + N 个月
  const giftMonths = GIFT_MONTHS[input.plan];
  const openAt = org.valid_from ?? now;
  const coveredUntil =
    giftMonths > 0 ? addMonthsIso(openAt, giftMonths) : null;
  if (coveredUntil) {
    updateClientOrgFields(orgId, {
      gift_covered_until: coveredUntil,
      gift_seats_basis: PLAN_MATRIX[input.plan].baseSeats,
    });
  }
  grantPlanCredits(orgId, input.plan, actorId);
  insertOrgPlanEvent({
    org_id: orgId,
    action: 'open',
    before_plan: null,
    after_plan: input.plan,
    before_valid_to: null,
    after_valid_to: org.valid_to,
    note: input.note ?? null,
    created_by: actorId,
    created_at: now,
  });
  invalidateOrgCaches([input.ownerUserId]);
  return getClientOrgById(orgId) ?? org;
}

/**
 * 变更档位（2026-10-21 新口径）：
 * 有效期/覆盖期一律从开户日算，不重算整期；旧赠送**不作废**（同月额度已被合法使用），
 * 只补「新档覆盖期 − 已覆盖期」这段的额度（按新档席位数折算），已用部分不追回。
 * 例：1/1 标准开户（3000，覆盖到 2/1）→ 2/1 升升级版（覆盖到 4/1）→ 补 2×9000=18000。
 */
export function changeOrgPlan(
  orgId: string,
  newPlan: OrgPlan,
  validTo: string | null | undefined,
  note: string | null,
  actorId: string,
): ClientOrg {
  const org = getClientOrgById(orgId);
  if (!org) throw new Error('组织不存在');
  const now = nowIso();
  const openAt = org.valid_from ?? now;
  // 席位按“升级后”的档位算：升级自带更多基础席位，补发要按新席位数计
  const seats = PLAN_MATRIX[newPlan].baseSeats + Math.max(0, org.extra_seats || 0);
  const newMonths = GIFT_MONTHS[newPlan];
  const newCover = newMonths > 0 ? addMonthsIso(openAt, newMonths) : null;
  const prevCover = org.gift_covered_until;

  // ① 更新档位（席位上限立即生效）
  const nextValidTo = validTo === undefined ? org.valid_to : validTo;
  updateClientOrgFields(orgId, {
    plan: newPlan,
    valid_to: nextValidTo,
    valid_from: org.valid_from ?? now,
  });

  // ② 补发赠送：只补"新覆盖期比已覆盖期多出来的整月"，按新档席位数计
  let granted = 0;
  if (newCover) {
    const base = prevCover && Date.parse(prevCover) > Date.parse(openAt)
      ? prevCover
      : openAt;
    const deltaMonths = wholeMonthsBetween(base, newCover);
    const monthly = monthlyGiftFor(newPlan, seats);
    const amount = deltaMonths * monthly;
    if (amount > 0) {
      const tx = grantCreditsAmount(
        orgId,
        amount,
        `${PLAN_LABELS[newPlan]}升级赠送（补 ${deltaMonths} 个月）`,
        actorId,
      );
      if (tx) granted = amount;
    }
    const coveredUntil =
      prevCover && Date.parse(prevCover) > Date.parse(newCover)
        ? prevCover
        : newCover;
    updateClientOrgFields(orgId, {
      gift_covered_until: coveredUntil,
      gift_seats_basis: seats,
    });
  }

  // ③ 留痕
  insertOrgPlanEvent({
    org_id: orgId,
    action: 'change_plan',
    before_plan: org.plan,
    after_plan: newPlan,
    before_valid_to: org.valid_to,
    after_valid_to: nextValidTo,
    note: granted > 0 ? `${note ?? ''}（赠送补发 ${granted} 积分）`.trim() : note,
    created_by: actorId,
    created_at: now,
  });
  invalidateOrgCaches([org.owner_user_id]);
  return getClientOrgById(orgId)!;
}

/**
 * 续费（新一年度）：赠送窗口从续费日重新起算（开户日口径仅用于首年），
 * 旧赠送余额先作废再按档位发满，留痕。
 */
export function renewOrgPlan(
  orgId: string,
  validTo: string,
  note: string | null,
  actorId: string,
): ClientOrg {
  const org = getClientOrgById(orgId);
  if (!org) throw new Error('组织不存在');
  const now = nowIso();
  // ① 旧赠送作废（新年度重新发放）
  expireGrantedBalance(orgId, '版本续费，上年度赠送作废', actorId);
  // ② 新有效期 + 状态恢复（续费即恢复，即使原状态 disabled）
  const restoreActive = org.status !== 'active';
  updateClientOrgFields(orgId, {
    valid_to: validTo,
    ...(restoreActive
      ? { status: 'active' as OrgStatus, status_changed_at: now }
      : {}),
  });
  // ③ 新年度赠送窗口 + 发放
  const seats = totalSeatsOf(org);
  const months = GIFT_MONTHS[org.plan];
  if (months > 0) {
    updateClientOrgFields(orgId, {
      gift_covered_until: addMonthsIso(now, months),
      gift_seats_basis: seats,
    });
    grantCreditsAmount(
      orgId,
      months * monthlyGiftFor(org.plan, seats),
      `${PLAN_LABELS[org.plan]}续费赠送`,
      actorId,
    );
  }
  // ④ 留痕（renew + 恢复状态双留痕）
  insertOrgPlanEvent({
    org_id: orgId,
    action: 'renew',
    before_plan: org.plan,
    after_plan: org.plan,
    before_valid_to: org.valid_to,
    after_valid_to: validTo,
    note,
    created_by: actorId,
    created_at: now,
  });
  if (restoreActive) {
    insertOrgPlanEvent({
      org_id: orgId,
      action: 'status_change',
      before_plan: org.plan,
      after_plan: org.plan,
      before_valid_to: org.valid_to,
      after_valid_to: validTo,
      note: `续费恢复 active（原状态 ${org.status}）`,
      created_by: actorId,
      created_at: now,
    });
  }
  invalidateOrgCaches([org.owner_user_id]);
  return getClientOrgById(orgId)!;
}

/**
 * 增购席位（0~3）：席位管人数、积分管用量。
 * 2026-10-21 定稿：任何付费档位都可增购（4980 元/席/年，线下收款）；
 * 赠送期内加席，按「覆盖期剩余整月 × 新增席位 × 3000」补发，覆盖期不变。
 */
export function setExtraSeats(
  orgId: string,
  extraSeats: number,
  actorId: string,
  note?: string | null,
): ClientOrg {
  const org = getClientOrgById(orgId);
  if (!org) throw new Error('组织不存在');
  if (!Number.isInteger(extraSeats) || extraSeats < 0 || extraSeats > 3) {
    throw new Error('增购席位必须在 0~3 之间');
  }
  if (org.plan === 'free' && extraSeats > 0) {
    throw new Error('免费体验版不可增购席位，请先升级版本');
  }

  // 赠送期内加席补发（只有增加才补，减少不追回）
  const prevSeats = totalSeatsOf(org);
  const nextSeats = PLAN_MATRIX[org.plan].baseSeats + extraSeats;
  const addedSeats = Math.max(0, nextSeats - prevSeats);
  const coveredUntil = org.gift_covered_until;
  let grantedAmount = 0;
  if (addedSeats > 0 && coveredUntil) {
    const remaining = remainingGiftMonths(coveredUntil);
    const basis = org.gift_seats_basis || prevSeats;
    const unbilled = Math.max(0, nextSeats - basis);
    const basisSeats = Math.min(addedSeats, unbilled > 0 ? unbilled : addedSeats);
    const amount = remaining * GIFT_CREDITS_PER_SEAT_PER_MONTH * basisSeats;
    if (amount > 0) {
      const tx = grantCreditsAmount(
        orgId,
        amount,
        `${PLAN_LABELS[org.plan]}加席赠送（+${basisSeats} 席 × ${remaining} 个月）`,
        actorId,
      );
      if (tx) grantedAmount = amount;
    }
    updateClientOrgFields(orgId, { gift_seats_basis: nextSeats });
  }

  updateClientOrgFields(orgId, { extra_seats: extraSeats });
  insertOrgPlanEvent({
    org_id: orgId,
    action: 'set_extra_seats',
    before_plan: org.plan,
    after_plan: org.plan,
    before_valid_to: org.valid_to,
    after_valid_to: org.valid_to,
    note:
      (note ?? `extra_seats ${org.extra_seats} → ${extraSeats}`) +
      (grantedAmount > 0 ? `（赠送补发 ${grantedAmount} 积分）` : ''),
    created_by: actorId,
    created_at: nowIso(),
  });
  invalidateOrgCaches([org.owner_user_id]);
  return getClientOrgById(orgId)!;
}

/**
 * 赠送覆盖期到期的组织：作废未用完的赠送余额（充值余额不动），清空覆盖期。
 * org-jobs 每小时调用；幂等（覆盖期已清空则不再处理）。
 */
export function expireDueGifts(now: Date = new Date()): { expired: number } {
  const rows = (
    getDb()
      .prepare(
        `SELECT id, name, gift_covered_until FROM client_orgs
         WHERE gift_covered_until IS NOT NULL AND status != 'disabled'`,
      )
      .all() as Array<{ id: string; name: string; gift_covered_until: string }>
  ).filter((r) => {
    const at = Date.parse(r.gift_covered_until);
    return Number.isFinite(at) && at <= now.getTime();
  });

  let expired = 0;
  for (const row of rows) {
    try {
      const tx = expireGrantedBalance(
        row.id,
        '赠送额度已到期，未用完部分作废',
        'org_jobs',
      );
      updateClientOrgFields(row.id, { gift_covered_until: null });
      if (tx) expired += 1;
    } catch {
      // 单个组织失败不阻塞其余组织
    }
  }
  return { expired };
}

/**
 * 删除组织（测试户/错开清理用，2026-10-21 补口子）：
 * 硬删除 client_orgs 行 + 解绑成员（users.org_id 清空）+ 清空钱包，
 * 流水保留（credit_transactions 不删——积分账本永远可查）。
 * 仅允许删除「无积分流水」的组织：有流水的走 disabled 停用，防误删真实客户。
 */
export function deleteOrg(
  orgId: string,
  note: string | null,
  actorId: string,
): { deleted: true; orgName: string; membersUnbound: number } {
  const org = getClientOrgById(orgId);
  if (!org) throw new Error('组织不存在');
  if (org.status === 'disabled' && !note?.includes('force')) {
    // disabled 组织可以直接删（二次确认由前端承担）
  }
  const hasTx = getDb()
    .prepare('SELECT COUNT(*) AS c FROM credit_transactions WHERE org_id = ?')
    .get(orgId) as { c: number };
  if (hasTx.c > 0) {
    throw new Error(
      `该组织存在 ${hasTx.c} 条积分流水（充值/赠送/消耗），不能物理删除；请改用「停用」保留账本`,
    );
  }

  const db = getDb();
  const members = db
    .prepare('SELECT id FROM users WHERE org_id = ?')
    .all(orgId) as Array<{ id: string }>;
  const tx = db.transaction(() => {
    db.prepare('DELETE FROM credit_wallets WHERE org_id = ?').run(orgId);
    db.prepare('DELETE FROM org_plan_events WHERE org_id = ?').run(orgId);
    db.prepare('DELETE FROM client_orgs WHERE id = ?').run(orgId);
    for (const m of members) {
      db.prepare('UPDATE users SET org_id = NULL WHERE id = ?').run(m.id);
    }
    // 留痕到计费审计（组织行已删，org_plan_events 挂不上了）
    try {
      db.prepare(
        `INSERT INTO billing_audit_log (event_type, user_id, actor_id, details, created_at)
         VALUES ('org_deleted', ?, ?, ?, ?)`,
      ).run(
        org.owner_user_id,
        actorId,
        JSON.stringify({
          org_id: orgId,
          org_name: org.name,
          plan: org.plan,
          members_unbound: members.length,
          note: note ?? null,
        }),
        nowIso(),
      );
    } catch {
      // 审计表异常不阻塞删除
    }
  });
  tx();
  invalidateOrgCaches(members.map((m) => m.id));
  return {
    deleted: true,
    orgName: org.name,
    membersUnbound: members.length,
  };
}

/**
 * 状态机流转（唯一入口，一切流转必须经此留痕）：
 * active →(到期)→ read_only →(+90天)→ disabled；续费即恢复（走 renewOrgPlan）。
 */
export function transitionOrgStatus(
  orgId: string,
  to: OrgStatus,
  note: string | null,
  actorId: string,
): ClientOrg {
  const org = getClientOrgById(orgId);
  if (!org) throw new Error('组织不存在');
  if (org.status === to) return org;
  const now = nowIso();
  updateClientOrgFields(orgId, {
    status: to,
    status_changed_at: now,
  });
  insertOrgPlanEvent({
    org_id: orgId,
    action: 'status_change',
    before_plan: org.plan,
    after_plan: org.plan,
    before_valid_to: org.valid_to,
    after_valid_to: org.valid_to,
    note: note ?? `${org.status} → ${to}`,
    created_by: actorId,
    created_at: now,
  });
  invalidateOrgCaches([org.owner_user_id]);
  return getClientOrgById(orgId)!;
}

/** 到期告警行（30/7 天窗口，P0-7④）。 */
export interface ExpiringOrgRow {
  org_id: string;
  name: string;
  plan: OrgPlan;
  valid_to: string;
  /** 距到期天数（向上取整） */
  days_left: number;
  balance: number;
  status: OrgStatus;
}

/** 到期前 30 天内（含 7 天紧急档）的组织列表（按需查询，无需定时任务）。 */
export function listExpiringOrgs(withinDays = 30): ExpiringOrgRow[] {
  const orgs = listClientOrgs().filter(
    (o) => o.status === 'active' && o.valid_to,
  );
  const now = Date.now();
  const rows: ExpiringOrgRow[] = [];
  for (const org of orgs) {
    const msLeft = Date.parse(org.valid_to!) - now;
    if (msLeft < 0 || msLeft > withinDays * 86_400_000) continue;
    const wallet = getCreditWalletByKey(org.id);
    rows.push({
      org_id: org.id,
      name: org.name,
      plan: org.plan,
      valid_to: org.valid_to!,
      days_left: Math.ceil(msLeft / 86_400_000),
      balance: wallet?.balance ?? 0,
      status: org.status,
    });
  }
  return rows.sort((a, b) => a.days_left - b.days_left);
}

/** 到期状态机扫描推进（org-jobs 每小时调用；幂等）。 */
export function advanceOrgExpiryStateMachine(actorId = 'org_jobs'): {
  toReadOnly: number;
  toDisabled: number;
} {
  const now = nowIso();
  const READ_ONLY_GRACE_MS = 90 * 86_400_000;
  // active 且 valid_to < now → read_only
  const expired = listClientOrgsForStatusTransition('active', now);
  let toReadOnly = 0;
  for (const org of expired) {
    transitionOrgStatus(
      org.id,
      'read_only',
      '到期未续费进入只读期（90 天）',
      actorId,
    );
    toReadOnly += 1;
  }
  // read_only 且 valid_to + 90d < now → disabled
  const disabledCutoff = new Date(
    Date.now() - READ_ONLY_GRACE_MS,
  ).toISOString();
  const stale = listClientOrgsForStatusTransition('read_only', disabledCutoff);
  let toDisabled = 0;
  for (const org of stale) {
    transitionOrgStatus(
      org.id,
      'disabled',
      '只读期 90 天满未续费，组织停用',
      actorId,
    );
    toDisabled += 1;
  }
  return { toReadOnly, toDisabled };
}
