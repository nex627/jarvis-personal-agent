/**
 * 组织上下文（多席位核心）：org 解析唯一入口 + 版本矩阵常量 + 海关配额。
 *
 * 红线（架构设计 §8）：
 * 1. 任何需要组织上下文的代码（闸门/扣费/兑换/海关/CRM/路由鉴权）必须
 *    resolveUserOrg(userId)，禁止直接查 client_orgs 拼上下文。
 * 2. org 状态/plan/席位变更后必须 invalidateOrgContextCache()（连带
 *    invalidateUserBillingCache，30s LRU 才能即时生效）。
 * 3. multiseatEnabled=false 时 resolveUserOrg 返回 null（灰度保险，
 *    一期口径回落）。
 * 4. 月份键一律 shanghaiMonthKey()（Asia/Shanghai，禁止 UTC 切片）。
 *
 * 依赖方向约定：本模块只依赖 db.ts 与 credit-config 时区工具，
 * 无 credits 依赖（防 ESM 循环引用）。
 */

import crypto from 'node:crypto';

import { getDb } from '../db.js';
import { getSystemSettings } from '../runtime-config.js';
import type {
  ClientOrg,
  OrgPlan,
  OrgPlanLimits,
  OrgStatus,
  OrgRole,
  UserOrgContext,
} from '../types.js';

// ---------------------------------------------------------------------------
// 版本矩阵（定版拍板，数值写死不进配置）
// ---------------------------------------------------------------------------

/** 8 渠道全集（免费版仅微信）。 */
const ALL_8_CHANNELS = [
  'feishu',
  'telegram',
  'qq',
  'wechat',
  'wecom',
  'dingtalk',
  'discord',
  'whatsapp',
] as const;

/**
 * 版本矩阵：席位/月上限/一次性赠送/每日赠送/海关配额/CRM 上限/渠道。
 * 对齐 PRD §1.4 定版矩阵（不得缺省或变通）。
 */
export const PLAN_MATRIX: Record<OrgPlan, OrgPlanLimits> = {
  free: {
    baseSeats: 1,
    monthlySeatCap: 600, // = 20/日 × 30 口径
    oneTimeGrant: 0,
    dailyGrant: 20,
    customsMonthlyQuota: 0,
    crmCustomerLimit: 50,
    allowedChannels: ['wechat'],
  },
  standard: {
    baseSeats: 1,
    monthlySeatCap: 3000,
    oneTimeGrant: 3000,
    dailyGrant: 0,
    customsMonthlyQuota: 30,
    crmCustomerLimit: -1,
    allowedChannels: [...ALL_8_CHANNELS],
  },
  upgrade: {
    baseSeats: 3,
    monthlySeatCap: 3000,
    oneTimeGrant: 27000,
    dailyGrant: 0,
    customsMonthlyQuota: -1,
    crmCustomerLimit: -1,
    allowedChannels: [...ALL_8_CHANNELS],
  },
  flagship: {
    baseSeats: 5,
    monthlySeatCap: 3000,
    oneTimeGrant: 45000,
    dailyGrant: 0,
    customsMonthlyQuota: -1,
    crmCustomerLimit: -1,
    allowedChannels: [...ALL_8_CHANNELS],
  },
};

/** 档位中文名（客户可见文案，术语红线：零技术词）。 */
export const PLAN_LABELS: Record<OrgPlan, string> = {
  free: '免费体验版',
  standard: '标准版',
  upgrade: '升级版',
  flagship: '旗舰版',
};

// ---------------------------------------------------------------------------
// 时区工具（月份键唯一口径）
// ---------------------------------------------------------------------------

/** Asia/Shanghai 固定偏移（分钟）。无夏令时，直接常量（与 credit-config 同口径）。 */
const SHANGHAI_OFFSET_MINUTES = 8 * 60;

/** 上海时区自然月键 'YYYY-MM'。禁止 toISOString().slice(0,7)。 */
export function shanghaiMonthKey(at: Date = new Date()): string {
  const shifted = new Date(at.getTime() + SHANGHAI_OFFSET_MINUTES * 60_000);
  const month = shifted.getUTCMonth() + 1;
  return `${shifted.getUTCFullYear()}-${String(month).padStart(2, '0')}`;
}

// ---------------------------------------------------------------------------
// org 解析唯一入口（5s 进程内缓存）
// ---------------------------------------------------------------------------

const ORG_CONTEXT_CACHE_TTL_MS = 5_000;
const ORG_CONTEXT_CACHE_MAX = 500;
const _orgContextCache = new Map<string, { ctx: UserOrgContext | null; at: number }>();

/** 清除 org 上下文缓存（org 状态/plan/席位变更后必须调用）。 */
export function invalidateOrgContextCache(userId?: string): void {
  if (userId) {
    _orgContextCache.delete(userId);
    return;
  }
  _orgContextCache.clear();
}

function rowToClientOrg(row: Record<string, unknown>): ClientOrg {
  return {
    id: String(row.id),
    name: String(row.name),
    owner_user_id: String(row.owner_user_id),
    plan: String(row.plan) as OrgPlan,
    extra_seats: Number(row.extra_seats || 0),
    valid_from: typeof row.valid_from === 'string' ? row.valid_from : null,
    valid_to: typeof row.valid_to === 'string' ? row.valid_to : null,
    status: String(row.status) as OrgStatus,
    status_changed_at:
      typeof row.status_changed_at === 'string' ? row.status_changed_at : null,
    crm_sharing_enabled: Number(row.crm_sharing_enabled ?? 1),
    permission_mode: row.permission_mode === 'caps' ? 'caps' : 'full',
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

/** 按 id 读组织（不走缓存；用于管理端/服务端精确读取）。 */
export function getOrgById(orgId: string): ClientOrg | null {
  const row = getDb()
    .prepare('SELECT * FROM client_orgs WHERE id = ?')
    .get(orgId) as Record<string, unknown> | undefined;
  return row ? rowToClientOrg(row) : null;
}

/**
 * org 解析唯一入口。
 * - admin → null（平台侧不受 org 约束）
 * - multiseatEnabled=false → null（灰度回落一期口径）
 * - 无 org 用户 → null（兼容窗口期按旧单人语义兜底）
 * - 5s 进程内缓存；变更后 invalidateOrgContextCache()
 */
export function resolveUserOrg(userId: string): UserOrgContext | null {
  if (!isMultiseatEnabled()) return null;
  const cached = _orgContextCache.get(userId);
  if (cached && Date.now() - cached.at < ORG_CONTEXT_CACHE_TTL_MS) {
    return cached.ctx;
  }
  let ctx: UserOrgContext | null = null;
  try {
    const row = getDb()
      .prepare(
        `SELECT u.id AS user_id, u.role, u.status, u.org_id, u.org_role,
                o.id AS o_id, o.plan AS o_plan, o.status AS o_status,
                o.valid_to AS o_valid_to, o.permission_mode AS o_permission_mode
         FROM users u
         JOIN client_orgs o ON o.id = u.org_id
         WHERE u.id = ?`,
      )
      .get(userId) as Record<string, unknown> | undefined;
    if (row && row.role !== 'admin' && typeof row.org_id === 'string') {
      const seats = countActiveSeats(String(row.org_id));
      ctx = {
        org_id: String(row.org_id),
        org_role:
          typeof row.org_role === 'string'
            ? (row.org_role as OrgRole)
            : null,
        plan: String(row.o_plan) as OrgPlan,
        status: String(row.o_status) as OrgStatus,
        seats,
        valid_to:
          typeof row.o_valid_to === 'string' ? row.o_valid_to : null,
        // 【权限双模式】随 org 上下文带出（5s 缓存同生命周期）
        permission_mode:
          row.o_permission_mode === 'caps' ? 'caps' : 'full',
      };
    }
  } catch {
    // 表未建/库异常：回落 null（一期口径），不阻塞主流程
    ctx = null;
  }
  _orgContextCache.set(userId, { ctx, at: Date.now() });
  if (_orgContextCache.size > ORG_CONTEXT_CACHE_MAX) {
    const first = _orgContextCache.keys().next().value;
    if (first !== undefined) _orgContextCache.delete(first);
  }
  return ctx;
}

// ---------------------------------------------------------------------------
// 席位/上限口径
// ---------------------------------------------------------------------------

/** 席位 = org 内 status='active' 用户数（含主账号，Q1）。 */
export function countActiveSeats(orgId: string): number {
  const row = getDb()
    .prepare(
      "SELECT COUNT(*) AS n FROM users WHERE org_id = ? AND status = 'active'",
    )
    .get(orgId) as { n: number };
  return Number(row.n || 0);
}

/** 席位上限 = 档位基础席位 + extra_seats（旗舰 5+3=8 封顶由 CHECK 保证）。 */
export function seatLimitOf(org: Pick<ClientOrg, 'plan' | 'extra_seats'>): number {
  return PLAN_MATRIX[org.plan].baseSeats + Number(org.extra_seats || 0);
}

/** 席位月上限（积分）。 */
export function monthlyCapOf(plan: OrgPlan): number {
  return PLAN_MATRIX[plan].monthlySeatCap;
}

/** 海关月度解锁配额（-1 = 不限量）。 */
export function customsQuotaOf(plan: OrgPlan): number {
  return PLAN_MATRIX[plan].customsMonthlyQuota;
}

/** CRM 客户上限（-1 = 不限）。 */
export function crmCustomerLimitOf(plan: OrgPlan): number {
  return PLAN_MATRIX[plan].crmCustomerLimit;
}

/** 渠道白名单。 */
export function allowedChannelsOf(plan: OrgPlan): string[] {
  return PLAN_MATRIX[plan].allowedChannels;
}

/** 席位可用性检查（建码与注册事务内两道校验共用）。 */
export function checkSeatAvailable(
  orgId: string,
): { available: boolean; used: number; limit: number } {
  const org = getOrgById(orgId);
  if (!org) return { available: false, used: 0, limit: 0 };
  const used = countActiveSeats(orgId);
  const limit = seatLimitOf(org);
  return { available: used < limit, used, limit };
}

// ---------------------------------------------------------------------------
// 海关解锁去重账本（org + buyer 主键；月度计数 = 当月新解锁数）
// 与积分正交：解锁只耗组织配额，不扣积分（红线§8.9）。
// ---------------------------------------------------------------------------

export interface CustomsUnlockResult {
  ok: boolean;
  reason?: 'plan_forbidden' | 'quota_exceeded';
  used: number;
  limit: number;
}

/** 当月已解锁计数（当月新解锁行数）。 */
export function customsUsageOf(orgId: string, month = shanghaiMonthKey()): number {
  const row = getDb()
    .prepare(
      'SELECT COUNT(*) AS n FROM customs_unlocks WHERE org_id = ? AND month = ?',
    )
    .get(orgId, month) as { n: number };
  return Number(row.n || 0);
}

/**
 * 解锁买家（查看详情）：
 * - plan='free' → plan_forbidden（路由层 403）
 * - 配额 -1 → 恒 ok 且不写计数（不限量）
 * - 已解锁（PK 冲突）→ ok 不重复计数（期内可反复查看）
 * - 当月新解锁数 >= 配额 → quota_exceeded（429）
 */
export function tryUnlockCustomsBuyer(
  orgId: string,
  buyerId: string,
  userId: string,
): CustomsUnlockResult {
  const org = getOrgById(orgId);
  if (!org) return { ok: false, reason: 'plan_forbidden', used: 0, limit: 0 };
  const limit = customsQuotaOf(org.plan);
  if (org.plan === 'free' || limit === 0) {
    return { ok: false, reason: 'plan_forbidden', used: 0, limit };
  }
  if (limit === -1) {
    // 不限量：仍写去重账本（期内反复查看的判定依据），但不做配额拦截
    insertUnlockIgnoreDuplicate(orgId, buyerId, userId);
    return { ok: true, used: customsUsageOf(orgId), limit };
  }
  // 已解锁 → ok 不计数
  const existing = getDb()
    .prepare(
      'SELECT 1 FROM customs_unlocks WHERE org_id = ? AND buyer_id = ?',
    )
    .get(orgId, buyerId);
  if (existing) {
    return { ok: true, used: customsUsageOf(orgId), limit };
  }
  const used = customsUsageOf(orgId);
  if (used >= limit) {
    return { ok: false, reason: 'quota_exceeded', used, limit };
  }
  insertUnlockIgnoreDuplicate(orgId, buyerId, userId);
  return { ok: true, used: used + 1, limit };
}

function insertUnlockIgnoreDuplicate(
  orgId: string,
  buyerId: string,
  userId: string,
): void {
  try {
    getDb()
      .prepare(
        `INSERT OR IGNORE INTO customs_unlocks (org_id, buyer_id, month, unlocked_by, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(orgId, buyerId, shanghaiMonthKey(), userId, new Date().toISOString());
  } catch {
    // 并发下 PK 冲突 = 已解锁，忽略
  }
}

// ---------------------------------------------------------------------------
// 开关
// ---------------------------------------------------------------------------

/** 多席位灰度开关（默认 false）。 */
export function isMultiseatEnabled(): boolean {
  return getSystemSettings().multiseatEnabled === true;
}

/** 生成组织 id：'org_<ts>_<rand>'。 */
export function generateOrgId(): string {
  return `org_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
}
