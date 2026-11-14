/**
 * 积分报表服务：按客户/按日（峰/谷）汇总、客户账单、低余额告警列表
 * 与跟进标记、CSV 导出。仅管理员接口消费。
 */

import {
  creditDailyUsageRows,
  creditCustomerSummaries,
  upsertCreditAlertHandled,
  listCreditAlertHandled,
  getCreditWallet,
  getCreditTransactions,
  logBillingAudit,
  getDb,
} from '../db.js';
import { getCurrentRateConfig, roundCredits, shanghaiDateKey } from './credit-config.js';
import { escapeCsvField } from '../utils.js';
import { resolveUserOrg } from '../orgs/org-context.js';

export interface DailyRow {
  user_id: string;
  username: string | null;
  date: string;
  peak_credits: number;
  valley_credits: number;
  total_credits: number;
  request_count: number;
}

/** 按日用量（峰/谷分开），可按客户过滤。date 为上海自然日。 */
export function dailyUsageByCustomer(
  from: string,
  to: string,
  userId?: string,
): DailyRow[] {
  return creditDailyUsageRows(from, to, userId);
}

export interface CustomerRow {
  user_id: string;
  username: string;
  display_name: string;
  role: string;
  status: string;
  created_at: string;
  balance: number;
  total_granted: number;
  total_consumed: number;
  today_used: number;
  last_usage_at: string | null;
}

/** 客户列表（账号/状态/余额/今日消耗/累计消耗/开通时间）。 */
export function customerSummaries(): CustomerRow[] {
  return creditCustomerSummaries(shanghaiDateKey());
}

export interface Statement {
  userId: string;
  balance: number;
  totalGranted: number;
  totalConsumed: number;
  transactions: Array<{
    id: number;
    type: string;
    amount: number;
    balance_after: number;
    reason: string;
    created_at: string;
  }>;
  total: number;
}

/** 客户账单（余额 + 流水）。管理员视图（含内部明细字段由路由层裁剪）。 */
export function customerStatement(
  userId: string,
  limit = 100,
  offset = 0,
): Statement {
  // 多席位：用户钱包实际挂 org 键（单人组织迁移后），优先 org 键回落 user 键
  const orgCtx = resolveUserOrg(userId);
  const wallet = orgCtx
    ? getCreditWalletByKey(orgCtx.org_id)
    : getCreditWallet(userId);
  const txs = getCreditTransactions(userId, limit, offset);
  return {
    userId,
    balance: wallet?.balance ?? 0,
    totalGranted: wallet?.total_granted ?? 0,
    totalConsumed: wallet?.total_consumed ?? 0,
    transactions: txs.items.map((t) => ({
      id: t.id,
      type: t.type,
      amount: t.amount,
      balance_after: t.balance_after,
      reason: t.reason,
      created_at: t.created_at,
    })),
    total: txs.total,
  };
}

export interface AlertRow {
  user_id: string;
  username: string;
  display_name: string;
  balance: number;
  /** 最近一次消耗流水时间 */
  last_usage_at: string | null;
  handled: boolean;
  handled_by: string | null;
  handled_note: string | null;
  handled_at: string | null;
}

/**
 * 低余额告警列表：余额 < low_balance_threshold 的客户（余额回升自动移出
 * ——按阈值实时查询），叠加"已跟进"标记。
 */
export function lowBalanceAlerts(): AlertRow[] {
  const threshold = getCurrentRateConfig().low_balance_threshold;
  const handledMap = listCreditAlertHandled();
  return customerSummaries()
    .filter((row) => row.balance < threshold)
    .map((row) => {
      const handled = handledMap.get(row.user_id);
      return {
        user_id: row.user_id,
        username: row.username,
        display_name: row.display_name,
        balance: row.balance,
        last_usage_at: row.last_usage_at,
        handled: Boolean(handled),
        handled_by: handled?.handled_by ?? null,
        handled_note: handled?.note ?? null,
        handled_at: handled?.handled_at ?? null,
      };
    })
    .sort((a, b) => a.balance - b.balance);
}

/** 标记告警已跟进（操作人/备注留痕）。 */
export function markHandled(
  userId: string,
  actorId: string,
  note: string | null,
): void {
  upsertCreditAlertHandled(userId, actorId, note);
  logBillingAudit('credit_alert_handled', userId, actorId, { note });
}

/** 报表 CSV 导出（\uFEFF BOM）。 */
export function exportReportCsv(from: string, to: string): string {
  const rows = creditDailyUsageRows(from, to);
  const header = [
    '日期',
    '客户账号',
    '客户ID',
    '高峰消耗(积分)',
    '低谷消耗(积分)',
    '合计(积分)',
    '请求数',
  ];
  const lines = [header.join(',')];
  for (const r of rows) {
    lines.push(
      [
        escapeCsvField(r.date),
        escapeCsvField(r.username ?? r.user_id),
        escapeCsvField(r.user_id),
        escapeCsvField(roundCredits(r.peak_credits).toFixed(1)),
        escapeCsvField(roundCredits(r.valley_credits).toFixed(1)),
        escapeCsvField(roundCredits(r.total_credits).toFixed(1)),
        escapeCsvField(String(r.request_count)),
      ].join(','),
    );
  }
  return `\uFEFF${lines.join('\r\n')}`;
}

// =====================================================================
// 多席位 org 维度报表（组织聚合数字，管理后台与 org_owner 用量报表消费）
// =====================================================================

import {
  listClientOrgs,
  getCreditWalletByKey,
  getCreditTransactionsByOrg,
  listCreditMonthlyUsageByOrg,
} from '../db.js';
import {
  shanghaiMonthKey,
  countActiveSeats,
  seatLimitOf,
} from '../orgs/org-context.js';

/** 组织汇总行（管理后台组织列表）。 */
export interface OrgSummaryRow {
  org_id: string;
  name: string;
  owner_user_id: string;
  plan: string;
  status: string;
  valid_to: string | null;
  seats_used: number;
  seats_limit: number;
  balance: number;
  granted_balance: number;
  month_consumed: number;
  customs_used: number;
  customs_limit: number;
  created_at: string;
}

/** 组织列表（档位/席位/有效期/余额/月消耗/海关配额）。 */
export function orgSummaries(month = shanghaiMonthKey()): OrgSummaryRow[] {
  const db = getDb();
  const orgs = listClientOrgs();
  return orgs.map((org) => {
    const wallet = getCreditWalletByKey(org.id);
    const monthly = listCreditMonthlyUsageByOrg(org.id, month);
    const monthConsumed = monthly.reduce((sum, m) => sum + m.credits_used, 0);
    const customsUsed = (
      db
        .prepare(
          'SELECT COUNT(*) AS n FROM customs_unlocks WHERE org_id = ? AND month = ?',
        )
        .get(org.id, month) as { n: number }
    ).n;
    const customsLimit =
      org.plan === 'free'
        ? 0
        : org.plan === 'standard'
          ? 30
          : -1;
    return {
      org_id: org.id,
      name: org.name,
      owner_user_id: org.owner_user_id,
      plan: org.plan,
      status: org.status,
      valid_to: org.valid_to,
      seats_used: countActiveSeats(org.id),
      seats_limit: seatLimitOf(org),
      balance: roundCredits(wallet?.balance ?? 0),
      granted_balance: roundCredits(wallet?.granted_balance ?? 0),
      month_consumed: roundCredits(monthConsumed),
      customs_used: customsUsed,
      customs_limit: customsLimit,
      created_at: org.created_at,
    };
  });
}

/** 按成员月用量（org_owner 用量报表：成员×本月数字汇总）。 */
export function orgUsageByMember(
  orgId: string,
  month = shanghaiMonthKey(),
): Array<{
  user_id: string;
  username: string | null;
  display_name: string | null;
  credits_used: number;
  request_count: number;
}> {
  const rows = listCreditMonthlyUsageByOrg(orgId, month);
  const db = getDb();
  return rows.map((r) => {
    const user = db
      .prepare('SELECT username, display_name FROM users WHERE id = ?')
      .get(r.user_id) as
      | { username: string; display_name: string }
      | undefined;
    return {
      user_id: r.user_id,
      username: user?.username ?? null,
      display_name: user?.display_name ?? null,
      credits_used: roundCredits(r.credits_used),
      request_count: r.request_count,
    };
  });
}

/** 按日峰谷（org 维度，经 credit_daily_usage 聚合双维度键）。 */
export function orgUsageByDay(
  orgId: string,
  from: string,
  to: string,
): Array<{
  date: string;
  peak_credits: number;
  valley_credits: number;
  total_credits: number;
  request_count: number;
}> {
  const rows = getDb()
    .prepare(
      `SELECT d.date, SUM(d.peak_credits) AS peak_credits, SUM(d.valley_credits) AS valley_credits,
              SUM(d.total_credits) AS total_credits, SUM(d.request_count) AS request_count
       FROM credit_daily_usage d
       JOIN users u ON u.id = d.user_id AND u.org_id = ?
       WHERE d.date >= ? AND d.date <= ?
       GROUP BY d.date
       ORDER BY d.date DESC
       LIMIT 400`,
    )
    .all(orgId, from, to) as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    date: String(r.date),
    peak_credits: roundCredits(Number(r.peak_credits || 0)),
    valley_credits: roundCredits(Number(r.valley_credits || 0)),
    total_credits: roundCredits(Number(r.total_credits || 0)),
    request_count: Number(r.request_count || 0),
  }));
}

/** 组织钱包流水（org_owner 总账视图）。 */
export function orgWalletTransactions(
  orgId: string,
  limit = 50,
  offset = 0,
) {
  const result = getCreditTransactionsByOrg(orgId, limit, offset);
  return {
    items: result.items.map((t) => ({
      id: t.id,
      type: t.type,
      amount: roundCredits(t.amount),
      balance_after: roundCredits(t.balance_after),
      reason: t.reason,
      reference_type: t.reference_type,
      created_at: t.created_at,
    })),
    total: result.total,
    limit,
    offset,
  };
}

/** 组织维度报表 CSV（按组织汇总 + 按成员月用量两段）。 */
export function exportOrgReportCsv(month = shanghaiMonthKey()): string {
  const header1 = [
    '组织ID',
    '组织名称',
    '档位',
    '状态',
    '席位(已用/上限)',
    '有效期至',
    '组织余额(积分)',
    '赠送余额(积分)',
    '本月消耗(积分)',
    '海关解锁(已用/上限)',
  ];
  const lines = [header1.join(',')];
  for (const o of orgSummaries(month)) {
    lines.push(
      [
        escapeCsvField(o.org_id),
        escapeCsvField(o.name),
        escapeCsvField(o.plan),
        escapeCsvField(o.status),
        escapeCsvField(`${o.seats_used}/${o.seats_limit}`),
        escapeCsvField(o.valid_to ?? '不过期'),
        escapeCsvField(o.balance.toFixed(1)),
        escapeCsvField(o.granted_balance.toFixed(1)),
        escapeCsvField(o.month_consumed.toFixed(1)),
        escapeCsvField(
          o.customs_limit === -1
            ? `${o.customs_used}/不限`
            : `${o.customs_used}/${o.customs_limit}`,
        ),
      ].join(','),
    );
  }
  lines.push('');
  const header2 = ['组织ID', '成员ID', '成员账号', '本月用量(积分)', '请求数'];
  lines.push(header2.join(','));
  for (const o of orgSummaries(month)) {
    for (const m of orgUsageByMember(o.org_id, month)) {
      lines.push(
        [
          escapeCsvField(o.org_id),
          escapeCsvField(m.user_id),
          escapeCsvField(m.username ?? m.user_id),
          escapeCsvField(m.credits_used.toFixed(1)),
          escapeCsvField(String(m.request_count)),
        ].join(','),
      );
    }
  }
  return `\uFEFF${lines.join('\r\n')}`;
}
