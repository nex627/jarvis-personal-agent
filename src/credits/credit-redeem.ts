/**
 * 积分兑换码服务：批次生成、兑换（一码一用/过期/作废校验 + 原子占位 +
 * 事务入账）、作废、批次统计、兑换记录、CSV 导出。
 *
 * 兑换码格式：16 位大写 base62（剔除易混淆字符 0/O/1/I），生成起有效期 1 年。
 */

import crypto from 'node:crypto';

import {
  getCreditRedeemCode,
  occupyCreditRedeemCode,
  voidCreditRedeemCode,
  insertCreditRedeemBatch,
  listCreditRedeemBatches,
  getCreditRedeemBatch,
  listCreditRedeemCodesByBatch,
  listCreditRedeemRecords,
  logBillingAudit,
} from '../db.js';
import { roundCredits } from './credit-config.js';
import { creditLedgerChange } from './credit-engine.js';
import { invalidateUserBillingCache } from '../billing.js';
import { resolveUserOrg } from '../orgs/org-context.js';
import { escapeCsvField } from '../utils.js';
import type { CreditRedeemCode } from '../types.js';

/** 钱包键：多席位 = org_id；一期口径 = userId（与 credit-engine 同语义）。 */
function walletKeyOf(userId: string): string {
  const ctx = resolveUserOrg(userId);
  return ctx ? ctx.org_id : userId;
}

/** 剔除易混淆字符（0/O/1/I）的 base62 字母表。 */
const CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

export const CODE_LENGTH = 16;
/** 有效期：生成起 1 年（毫秒）。 */
const VALIDITY_MS = 365 * 24 * 60 * 60 * 1000;

/** 生成 16 位大写兑换码（crypto 随机，无易混淆字符）。 */
export function generateRedeemCodeValue(): string {
  const bytes = crypto.randomBytes(CODE_LENGTH);
  let code = '';
  for (let i = 0; i < CODE_LENGTH; i++) {
    code += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  }
  return code;
}

export interface RedeemBatchSpec {
  /** 单码面值（积分，>0） */
  faceValue: number;
  /** 数量 1..1000 */
  quantity: number;
  /** 批次备注（客户名，对账必填） */
  note: string;
}

export interface RedeemBatchResult {
  batchId: string;
  codes: string[];
}

/** 校验批次参数，返回错误消息（null=合法）。 */
export function validateBatchSpec(spec: RedeemBatchSpec): string | null {
  const face = roundCredits(spec.faceValue);
  if (!Number.isFinite(face) || face <= 0) {
    return '面值必须大于 0';
  }
  if (
    !Number.isInteger(spec.quantity) ||
    spec.quantity < 1 ||
    spec.quantity > 1000
  ) {
    return '数量必须在 1..1000 之间';
  }
  if (!spec.note?.trim()) {
    return '批次备注（客户名）必填';
  }
  if (spec.note.trim().length > 200) {
    return '批次备注过长（≤200 字）';
  }
  return null;
}

/** 生成批次 + N 条兑换码（单事务）。 */
export function createBatch(
  spec: RedeemBatchSpec,
  actorId: string,
): RedeemBatchResult {
  const invalid = validateBatchSpec(spec);
  if (invalid) throw new Error(invalid);
  const faceValue = roundCredits(spec.faceValue);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + VALIDITY_MS).toISOString();
  const batchId = `batch_${now.getTime()}_${crypto.randomBytes(4).toString('hex')}`;
  const codes: string[] = [];
  const seen = new Set<string>();
  while (codes.length < spec.quantity) {
    const code = generateRedeemCodeValue();
    if (seen.has(code)) continue;
    seen.add(code);
    codes.push(code);
  }
  insertCreditRedeemBatch(
    {
      id: batchId,
      face_value: faceValue,
      quantity: spec.quantity,
      note: spec.note.trim(),
      created_by: actorId,
      created_at: now.toISOString(),
    },
    codes.map((code) => ({ code, expires_at: expiresAt })),
  );
  logBillingAudit('credit_batch_created', actorId, actorId, {
    batchId,
    faceValue,
    quantity: spec.quantity,
    note: spec.note.trim(),
    expiresAt,
  });
  return { batchId, codes };
}

export interface RedeemResult {
  success: boolean;
  /** 客户可见文案（无技术术语） */
  message: string;
  balance?: number;
}

/**
 * 兑换前置校验（多席位收敛语义，路由层前置 + 服务层复核兜底）：
 * - 仅 org_owner 可兑换（成员 403"仅组织管理员可充值"，P0-2④）
 * - 免费版拒绝（引导升级，P0-9④）
 * - read_only 允许（Q5 资金不拒收，入池但 AI 锁定）
 * - multiseatEnabled=false / 无 org 用户 → 一期口径放行
 */
export function checkRedeemEligibility(
  userId: string,
): { ok: true } | { ok: false; status: number; message: string } {
  const ctx = resolveUserOrg(userId);
  if (!ctx) return { ok: true };
  if (ctx.org_role !== 'org_owner') {
    return {
      ok: false,
      status: 403,
      message: '仅组织管理员可充值，请联系您的组织管理员',
    };
  }
  if (ctx.plan === 'free') {
    return {
      ok: false,
      status: 400,
      message: '免费体验版暂不支持充值积分，升级标准版后即可购买超额积分',
    };
  }
  return { ok: true };
}

/**
 * 兑换：校验（存在/状态/过期）→ 原子占位（UPDATE...WHERE status='unused'，
 * 检查 changes）→ 同进程事务语义下入账流水（org 钱包，user_id=操作人双维度）。
 */
export function redeem(userId: string, rawCode: string): RedeemResult {
  const code = rawCode.trim().toUpperCase();
  if (!code) {
    return { success: false, message: '无效兑换码' };
  }
  // 服务层复核兜底（路由层已前置，这里防绕行）
  const eligibility = checkRedeemEligibility(userId);
  if (!eligibility.ok) {
    return { success: false, message: eligibility.message };
  }
  const record = getCreditRedeemCode(code);
  if (!record) {
    return { success: false, message: '无效兑换码' };
  }
  if (record.status === 'used') {
    return { success: false, message: '兑换码已被使用' };
  }
  if (record.status === 'voided') {
    return { success: false, message: '兑换码已作废' };
  }
  if (new Date(record.expires_at) <= new Date()) {
    return { success: false, message: '兑换码已过期' };
  }
  // 原子占位：并发下只有一个请求 changes===1
  const redeemedAt = new Date().toISOString();
  if (!occupyCreditRedeemCode(code, userId, redeemedAt)) {
    return { success: false, message: '兑换码已被使用' };
  }
  // 入 org 钱包（单人组织 = 本人钱包，一期行为等价）
  const orgId = walletKeyOf(userId);
  const tx = creditLedgerChange({
    org_id: orgId,
    user_id: userId,
    type: 'redeem',
    amount: roundCredits(record.face_value),
    reason: '兑换码充值',
    reference_type: 'redeem_code',
    reference_id: code,
    created_at: redeemedAt,
  });
  logBillingAudit('credit_code_redeemed', userId, null, {
    code,
    batchId: record.batch_id,
    amount: tx.amount,
    balanceAfter: tx.balance_after,
    orgId,
  });
  invalidateUserBillingCache(userId);
  return {
    success: true,
    message: `兑换成功，充值 ${roundCredits(record.face_value).toFixed(1)} 积分`,
    balance: tx.balance_after,
  };
}

/** 作废未使用码（管理员）。 */
export function voidCode(code: string, actorId: string): boolean {
  const ok = voidCreditRedeemCode(code.trim().toUpperCase());
  if (ok) {
    logBillingAudit('credit_code_voided', actorId, actorId, {
      code: code.trim().toUpperCase(),
    });
  }
  return ok;
}

export interface BatchRow {
  id: string;
  face_value: number;
  quantity: number;
  note: string;
  created_by: string;
  created_at: string;
  used_count: number;
  voided_count: number;
  expired_count: number;
  unused_count: number;
  used_credits: number;
  unused_credits: number;
  voided_credits: number;
  expired_credits: number;
}

export interface BatchStats {
  batchId: string;
  total: number;
  totalFaceValue: number;
  used: { count: number; credits: number };
  unused: { count: number; credits: number };
  voided: { count: number; credits: number };
  expired: { count: number; credits: number };
}

/** 批次列表（含状态计数）。 */
export function listBatches(limit = 100): BatchRow[] {
  return listCreditRedeemBatches(limit).map((row) => {
    const usedC =
      Math.round(row.used_count * row.face_value * 10) / 10;
    const unusedC =
      Math.round(row.unused_count * row.face_value * 10) / 10;
    const voidedC =
      Math.round(row.voided_count * row.face_value * 10) / 10;
    const expiredC =
      Math.round(row.expired_count * row.face_value * 10) / 10;
    return {
      id: row.id,
      face_value: row.face_value,
      quantity: row.quantity,
      note: row.note,
      created_by: row.created_by,
      created_at: row.created_at,
      used_count: row.used_count,
      voided_count: row.voided_count,
      expired_count: row.expired_count,
      unused_count: row.unused_count,
      used_credits: usedC,
      unused_credits: unusedC,
      voided_credits: voidedC,
      expired_credits: expiredC,
    };
  });
}

/** 批次对账统计（已兑换/未兑换/作废/过期 数量与积分合计）。 */
export function batchStats(batchId: string): BatchStats | null {
  const batch = getCreditRedeemBatch(batchId);
  if (!batch) return null;
  const codes = listCreditRedeemCodesByBatch(batchId);
  const now = new Date();
  const used = codes.filter((c) => c.status === 'used');
  const voided = codes.filter((c) => c.status === 'voided');
  const unusedActive = codes.filter(
    (c) => c.status === 'unused' && new Date(c.expires_at) > now,
  );
  const unusedExpired = codes.filter(
    (c) => c.status === 'unused' && new Date(c.expires_at) <= now,
  );
  const sum = (list: CreditRedeemCode[]): number =>
    Math.round(list.length * batch.face_value * 10) / 10;
  return {
    batchId,
    total: codes.length,
    totalFaceValue: sum(codes),
    used: { count: used.length, credits: sum(used) },
    unused: { count: unusedActive.length, credits: sum(unusedActive) },
    voided: { count: voided.length, credits: sum(voided) },
    expired: { count: unusedExpired.length, credits: sum(unusedExpired) },
  };
}

/** 兑换记录（谁何时兑换哪个批次）。 */
export function listRedeemRecords(
  query: { batchId?: string; userId?: string; limit?: number; offset?: number } = {},
) {
  return listCreditRedeemRecords(query);
}

/** 批次 CSV 导出（\uFEFF BOM + escapeCsvField，复用现有导出范式）。 */
export function exportBatchCsv(batchId: string): string {
  const batch = getCreditRedeemBatch(batchId);
  if (!batch) throw new Error('批次不存在');
  const codes = listCreditRedeemCodesByBatch(batchId);
  const header = [
    '兑换码',
    '面值(积分)',
    '状态',
    '有效期至',
    '兑换账号',
    '兑换时间',
  ];
  const statusLabel = (c: CreditRedeemCode): string => {
    if (c.status === 'used') return '已兑换';
    if (c.status === 'voided') return '已作废';
    return new Date(c.expires_at) <= new Date() ? '已过期' : '未使用';
  };
  const lines = [header.join(',')];
  for (const c of codes) {
    lines.push(
      [
        escapeCsvField(c.code),
        escapeCsvField(c.face_value.toFixed(1)),
        escapeCsvField(statusLabel(c)),
        escapeCsvField(c.expires_at),
        escapeCsvField(c.redeemed_by ?? ''),
        escapeCsvField(c.redeemed_at ?? ''),
      ].join(','),
    );
  }
  return `\uFEFF${lines.join('\r\n')}`;
}
