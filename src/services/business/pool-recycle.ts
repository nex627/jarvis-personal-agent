// 公海到期回收（docs/171 F7）。
//
// 🔴 背景：`crm_pool_policies` 里一直有 `recycle_days / protection_days /
//   auto_recycle_enabled`，策略页也写着「N 天未跟进自动回收」，但真正执行回收的
//   定时任务读的是本地 `crm_customers`（docs/169 已删表），从切 Odoo 起就一直是
//   0 候选空转；删表时任务被移除，于是「策略写着 30 天、实际永不回收」。
//
// 本文件把回收落到 Odoo：
//   候选 = crm.lead(type=opportunity, user_id != false, active, 阶段非赢单)
//   到期 = max(write_date + recycle_days, create_date + protection_days)
//          —— 与 `cockpit-odoo.ts` 的 `recycleCountdown` **同一公式**，
//             页面倒计时和真正回收不会互相矛盾。
//   动作 = crm.lead.user_id = false（Odoo 的"无负责人"即公海）
//          + 在 lead 上留一条系统备注 + 本地 biz_audit_log 留痕。
//
// 不做的事（写进 docs/171 §5.3）：
//   - 不按「持有上限」强推（那是数量规则，与到期是两条）
//   - 不做「回收前 N 天预警」（新功能，本批不夹带）
//   - 不在读请求里懒执行（会和引擎 WAL 抢锁，docs/167 已踩过）

import { getDb } from '../../db.js';
import { logger } from '../../logger.js';
import { odooCallKw } from '../odoo-client.js';
import { listOdooStages } from '../crm-odoo.js';
import { hcUserIdOf } from '../crm-user-map.js';
import { writeAudit } from './shared.js';

export interface PoolPolicyLite {
  recycle_days: number;
  protection_days: number;
  auto_recycle_enabled: number;
}

export interface RecycleCandidate {
  lead_id: number;
  lead_name: string;
  odoo_uid: number;
  owner_user_id: string;
  /** YYYY-MM-DD（UTC） */
  recycle_at: string;
  overdue_days: number;
}

export interface RecycleResult {
  scanned: number;
  dry_run: boolean;
  candidates: RecycleCandidate[];
  /** 真正被回收到公海的条数（dry_run 时恒 0） */
  reclaimed: number;
  /** 跳过原因计数，便于排障：auto_recycle 关闭 / 还没到期 / 赢单 */
  skipped: Record<string, number>;
  errors: string[];
}

/** 策略缺省值与 `ensurePoolPolicy()` 的建表默认值一致（30 / 7 / 开）。 */
const DEFAULT_POLICY: PoolPolicyLite = {
  recycle_days: 30,
  protection_days: 7,
  auto_recycle_enabled: 1,
};

/** 取某人的策略；没有行就用缺省值，**不写库**（扫描不该产生副作用）。 */
function policyOf(ownerUserId: string): PoolPolicyLite {
  if (!ownerUserId) return DEFAULT_POLICY;
  const row = getDb()
    .prepare(
      `SELECT recycle_days, protection_days, auto_recycle_enabled
         FROM crm_pool_policies WHERE owner_user_id = ?`,
    )
    .get(ownerUserId) as PoolPolicyLite | undefined;
  return row ?? DEFAULT_POLICY;
}

/** Odoo datetime（UTC，`2026-11-05 08:30:00`）→ 毫秒；解析不了返回 NaN */
function parseOdooDate(v: unknown): number {
  if (typeof v !== 'string' || !v) return NaN;
  return Date.parse(`${v.replace(' ', 'T')}Z`);
}

const DAY = 86_400_000;

/**
 * 扫一轮。
 *
 * @param opts.now     注入「现在」（测试用；缺省为真实时间）
 * @param opts.dryRun  只出候选清单，不写 Odoo / 不写审计
 * @param opts.onlyLeadIds 限定只处理这几张 lead（排障/验收用；定时任务不传=全量）
 */
export async function runPoolRecycleScan(
  opts: { now?: Date; dryRun?: boolean; onlyLeadIds?: number[] } = {},
): Promise<RecycleResult> {
  const nowMs = (opts.now ?? new Date()).getTime();
  const dryRun = opts.dryRun !== false; // 缺省 dry-run：写 Odoo 必须显式打开
  const result: RecycleResult = {
    scanned: 0,
    dry_run: dryRun,
    candidates: [],
    reclaimed: 0,
    skipped: {},
    errors: [],
  };
  const bump = (k: string) => {
    result.skipped[k] = (result.skipped[k] || 0) + 1;
  };

  const wonStageIds = new Set(
    (await listOdooStages()).filter((s) => s.isWon).map((s) => s.id),
  );

  const leadDomain: unknown[] = [
    ['type', '=', 'opportunity'],
    ['user_id', '!=', false],
    ['active', '=', true],
  ];
  if (opts.onlyLeadIds?.length) leadDomain.push(['id', 'in', opts.onlyLeadIds]);

  const leads = (await odooCallKw('crm.lead', 'search_read', [
    leadDomain,
    ['id', 'name', 'user_id', 'create_date', 'write_date', 'stage_id'],
  ], { order: 'write_date asc', limit: 500 })) as Array<Record<string, unknown>>;
  result.scanned = leads.length;

  for (const lead of leads) {
    const leadId = Number(lead.id);
    const uid = Array.isArray(lead.user_id) ? Number(lead.user_id[0]) : null;
    if (!uid) {
      bump('no_owner');
      continue;
    }
    const stageId = Array.isArray(lead.stage_id) ? Number(lead.stage_id[0]) : 0;
    if (stageId && wonStageIds.has(stageId)) {
      bump('won');
      continue;
    }

    const ownerUserId = hcUserIdOf(uid);
    const policy = policyOf(ownerUserId);
    if (!policy.auto_recycle_enabled) {
      bump('auto_recycle_off');
      continue;
    }

    const created = parseOdooDate(lead.create_date);
    const written = parseOdooDate(lead.write_date);
    if (!Number.isFinite(created) && !Number.isFinite(written)) {
      bump('bad_dates');
      continue;
    }
    const byWrite = Number.isFinite(written)
      ? written + Number(policy.recycle_days) * DAY
      : -Infinity;
    const byCreate = Number.isFinite(created)
      ? created + Number(policy.protection_days) * DAY
      : -Infinity;
    const recycleAt = Math.max(byWrite, byCreate);
    if (!(recycleAt < nowMs)) {
      bump('not_due');
      continue;
    }

    const candidate: RecycleCandidate = {
      lead_id: leadId,
      lead_name: String(lead.name ?? ''),
      odoo_uid: uid,
      owner_user_id: ownerUserId,
      recycle_at: new Date(recycleAt).toISOString().slice(0, 10),
      overdue_days: Math.floor((nowMs - recycleAt) / DAY),
    };
    result.candidates.push(candidate);

    if (dryRun) continue;

    try {
      await odooCallKw('crm.lead', 'write', [[leadId], { user_id: false }]);
    } catch (err) {
      result.errors.push(`lead ${leadId} 回收失败：${(err as Error).message}`);
      continue;
    }
    // 回读：Odoo 可能因为权限/规则没写进去，不能凭 write 没报错就当成功
    let confirmed = false;
    try {
      const after = (await odooCallKw('crm.lead', 'read', [[leadId]], {
        fields: ['user_id'],
      })) as Array<{ user_id?: unknown }>;
      confirmed = !after[0]?.user_id;
    } catch {
      confirmed = false;
    }
    if (!confirmed) {
      result.errors.push(`lead ${leadId} 回收后回读仍显示有负责人`);
      continue;
    }
    result.reclaimed += 1;
    writeAudit({
      ownerUserId: candidate.owner_user_id,
      actorId: 'system:pool-recycle',
      actorKind: 'system',
      objectType: 'crm_lead',
      objectId: String(leadId),
      action: 'pool:recycle',
      beforeSummary: `负责人 uid=${uid}`,
      afterSummary: `超期 ${candidate.overdue_days} 天未跟进 → 回收到公海（无负责人）`,
    });
    // 留言失败不算回收失败：负责人已经清空，留痕失败只记日志
    try {
      await odooCallKw('crm.lead', 'message_post', [[leadId]], {
        body: `系统自动回收：超期 ${candidate.overdue_days} 天未跟进（回收策略 ${policy.recycle_days} 天 / 保护期 ${policy.protection_days} 天），已移入公海。`,
        message_type: 'comment',
        subtype_xmlid: 'mail.mt_note',
      });
    } catch (err) {
      logger.warn({ err, leadId }, '[pool-recycle] 回收到公海后留言失败（不阻断）');
    }
  }

  return result;
}

/** 单飞：定时器与手动触发撞车时直接跳过，避免同一批 lead 被写两次。 */
let running = false;

export async function runPoolRecycleScanOnce(
  opts: { now?: Date; dryRun?: boolean; onlyLeadIds?: number[] } = {},
): Promise<RecycleResult | { running: true }> {
  if (running) return { running: true };
  running = true;
  try {
    return await runPoolRecycleScan(opts);
  } finally {
    running = false;
  }
}
