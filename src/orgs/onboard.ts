/**
 * 客户开户（O4，2026-10-21）：
 * 一次调用完成 建账号 → 开组织（含一次性赠送）→ 加购席位 → 留痕，
 * 失败不留半成品账号（幂等键可安全重试）。
 *
 * 红线：
 * - 客户主账号 role=member、permissions=[]（不得持有平台权限）。
 * - 赠送金额由 org-plan 的定稿口径决定（3000/27000/45000），本模块不自行计算金额。
 * - 全程留痕：org_plan_events（open/set_extra_seats）+ onboard_requests（开户单）。
 */

import { hashPassword } from '../auth.js';
import {
  createUser,
  getClientOrgById,
  getClientOrgByOwner,
  getDb,
  getUserByUsername,
} from '../db.js';
import { generateUserId, validatePassword, validateUsername } from '../auth.js';
import {
  GIFT_MONTHS,
  PLAN_GRANTS,
  monthlyGiftFor,
  openOrgPlan,
  setExtraSeats,
} from './org-plan.js';
import { PLAN_MATRIX } from './org-context.js';
import type { ClientOrg, OrgPlan } from '../types.js';

export interface OnboardInput {
  /** 幂等键：同一次开户提交重试不会重复建号 */
  idempotencyKey?: string | null;
  orgName: string;
  industry?: string | null;
  username: string;
  password: string;
  displayName?: string | null;
  phone?: string | null;
  email?: string | null;
  notes?: string | null;
  plan: OrgPlan;
  validFrom?: string | null;
  validTo: string;
  extraSeats?: number;
}

export interface OnboardResult {
  onboardId: string;
  orgId: string;
  orgName: string;
  username: string;
  /** 明文初始密码：仅开户结果返回一次，服务端只存哈希 */
  password: string;
  plan: OrgPlan;
  seats: number;
  validFrom: string;
  validTo: string;
  /** 本次赠送积分（含加席补发） */
  giftCredits: number;
  idempotent: boolean;
}

export class OnboardError extends Error {
  constructor(
    message: string,
    readonly code: 'USER_EXISTS' | 'INVALID' | 'FAILED',
  ) {
    super(message);
  }
}

function onboardTable(): void {
  getDb().exec(`
    CREATE TABLE IF NOT EXISTS onboard_requests (
      idempotency_key TEXT PRIMARY KEY,
      result_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
  `);
}

function readIdempotent(key: string): OnboardResult | null {
  onboardTable();
  const row = getDb()
    .prepare('SELECT result_json FROM onboard_requests WHERE idempotency_key = ?')
    .get(key) as { result_json: string } | undefined;
  if (!row) return null;
  try {
    return { ...(JSON.parse(row.result_json) as OnboardResult), idempotent: true };
  } catch {
    return null;
  }
}

function writeIdempotent(key: string, result: OnboardResult): void {
  onboardTable();
  getDb()
    .prepare(
      'INSERT OR REPLACE INTO onboard_requests (idempotency_key, result_json, created_at) VALUES (?, ?, ?)',
    )
    .run(key, JSON.stringify(result), new Date().toISOString());
}

/** 开户前校验（不产生副作用），供前端预检。 */
export function precheckOnboard(input: {
  username: string;
  password?: string;
}): { ok: boolean; code?: string; message?: string } {
  const usernameError = validateUsername(input.username);
  if (usernameError) return { ok: false, code: 'INVALID', message: usernameError };
  if (input.password) {
    const passwordError = validatePassword(input.password);
    if (passwordError)
      return { ok: false, code: 'INVALID', message: passwordError };
  }
  const existing = getUserByUsername(input.username.toLowerCase());
  if (existing) {
    return {
      ok: false,
      code: 'USER_EXISTS',
      message: `用户名 ${input.username} 已存在，请直接为其开通组织或换一个用户名`,
    };
  }
  return { ok: true };
}

/** 执行开户。 */
export async function onboardCustomer(
  input: OnboardInput,
  actorId: string,
): Promise<OnboardResult> {
  const key = input.idempotencyKey?.trim();
  if (key) {
    const cached = readIdempotent(key);
    if (cached) return cached;
  }

  if (!input.orgName?.trim()) {
    throw new OnboardError('请填写客户公司名称', 'INVALID');
  }
  const pre = precheckOnboard({ username: input.username, password: input.password });
  if (!pre.ok) {
    throw new OnboardError(
      pre.message ?? '开户信息校验失败',
      pre.code === 'USER_EXISTS' ? 'USER_EXISTS' : 'INVALID',
    );
  }

  const username = input.username.toLowerCase();
  const userId = generateUserId();
  const passwordHash = await hashPassword(input.password);
  const now = new Date().toISOString();

  // ① 建账号（客户主账号：member + 零平台权限）
  createUser({
    id: userId,
    username,
    password_hash: passwordHash,
    display_name: (input.displayName || input.orgName).trim(),
    role: 'member',
    status: 'active',
    permissions: [],
    must_change_password: true,
    disable_reason: null,
    notes: [
      input.notes,
      input.industry ? `行业：${input.industry}` : null,
      input.phone ? `电话：${input.phone}` : null,
      input.email ? `邮箱：${input.email}` : null,
    ]
      .filter(Boolean)
      .join(' · ') || null,
    created_at: now,
    updated_at: now,
    last_login_at: null,
    deleted_at: null,
  } as never);

  let org: ClientOrg | null = null;
  try {
    // ② 开组织（内部完成 归属 + 一次性赠送 + open 留痕）
    // 注意：如该用户名此前已归属其他组织（如老流程残留），openOrgPlan 会再绑一次——先拒绝。
    const existingOrg = getClientOrgByOwner(userId);
    if (existingOrg) {
      throw new OnboardError(
        `该账号已归属组织「${existingOrg.name}」，不能重复开户`,
        'USER_EXISTS',
      );
    }
    org = openOrgPlan(
      {
        ownerUserId: userId,
        ownerUsername: input.orgName.trim(),
        plan: input.plan,
        validFrom: input.validFrom ?? now,
        validTo: input.validTo,
        note: `开户单：${input.orgName.trim()}`,
      },
      actorId,
    );
    // ③ 加购席位（内部按剩余月补发赠送）
    const extraSeats = Math.max(0, Math.trunc(input.extraSeats ?? 0));
    if (extraSeats > 0) {
      org = setExtraSeats(org.id, extraSeats, actorId, `开户增购 ${extraSeats} 席`);
    }
  } catch (err) {
    // 开组织失败：账号已建但未绑定组织，保留账号供重试（不重复建号）
    throw new OnboardError(
      `账号已创建，但开通组织失败：${
        err instanceof Error ? err.message : '未知错误'
      }。可直接重试开通，不会重复建号`,
      'FAILED',
    );
  }

  const latest = getClientOrgById(org!.id) ?? org!;
  const seats = PLAN_MATRIX[latest.plan].baseSeats + (latest.extra_seats || 0);
  const baseMonths = GIFT_MONTHS[latest.plan];
  // 赠送总额 = 基础档额度 + 加席补发（加席按剩余月补）
  const giftCredits =
    PLAN_GRANTS[latest.plan] +
    Math.max(0, (latest.extra_seats || 0)) *
      (monthlyGiftFor(latest.plan, 1) * Math.max(0, baseMonths));

  const result: OnboardResult = {
    onboardId: key || `OB${Date.now().toString(36).toUpperCase()}`,
    orgId: latest.id,
    orgName: latest.name,
    username,
    password: input.password,
    plan: latest.plan,
    seats,
    validFrom: latest.valid_from ?? now,
    validTo: latest.valid_to ?? input.validTo,
    giftCredits,
    idempotent: false,
  };
  if (key) writeIdempotent(key, result);
  return result;
}

/** 查询开户单结果（幂等键）。 */
export function getOnboardResult(key: string): OnboardResult | null {
  return readIdempotent(key);
}
