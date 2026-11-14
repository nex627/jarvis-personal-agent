/**
 * 积分客户侧 API（/api/credits/my/*）。
 *
 * 响应白名单：只含积分字段。任何 token/模型/美元字段都不得出现在响应里
 * （token 明细只存在于 credit_transactions 内部列与管理员接口）。
 * 客户可见文案统一"积分余额/积分消耗/充值"，零技术术语。
 */

import { Hono } from 'hono';

import type { Variables } from '../web-context.js';
import { authMiddleware } from '../middleware/auth.js';
import { getCreditTransactions, getUserById } from '../db.js';
import { getWallet, checkCreditAccess } from '../credits/credit-engine.js';
import { redeem, checkRedeemEligibility } from '../credits/credit-redeem.js';
import { resolveUserOrg } from '../orgs/org-context.js';
import {
  getCurrentRateConfig,
  roundCredits,
  isCreditsEnabled,
} from '../credits/credit-config.js';
import { CreditRedeemSchema } from '../schemas.js';
import type { AuthUser } from '../types.js';

export const creditsRoutes = new Hono<{ Variables: Variables }>();
creditsRoutes.use('*', authMiddleware);

function currentUser(c: any): AuthUser {
  return c.get('user') as AuthUser;
}

/** GET /my/summary → 组织剩余额度 / 本月个人用量 / 闸门文案（仅积分字段）。 */
/**
 * 【T19④】GLM 席位配额状态（org_owner/admin）：双窗口百分比/剩余/刷新时间/
 * 是否非高峰（工作日 14-18 外积分 5 折）/凭据是否已配置。
 * 非 org_owner 且非 admin → 403。查询失败（凭据未配/上游异常）返回 configured=false。
 */
creditsRoutes.get('/quota-status', async (c) => {
  const user = currentUser(c);
  const orgCtx = resolveUserOrg(user.id);
  const isOwner = orgCtx?.org_role === 'org_owner' || orgCtx?.org_role === 'org_manager';
  if (!isOwner && user.role !== 'admin') {
    return c.json({ error: '仅组织管理员可查看配额' }, 403);
  }
  // 【T19 修正】凭据是平台级单份（团队套餐），保存键固定 'platform'——
  // 查询统一走 'platform'，避免 org_owner 用自己 org_id 查不到已配置凭据。
  const { loadQuotaConfig, fetchZhipuQuota, isOffPeak } = await import('../services/business/zhipu-quota.js');
  const configured = loadQuotaConfig('platform') !== null;
  const snapshot = await fetchZhipuQuota('platform');
  return c.json({
    configured,
    offPeak: isOffPeak(new Date()),
    quota: snapshot, // null = 未配置或查询失败
  });
});

creditsRoutes.get('/my/summary', (c) => {
  const user = currentUser(c);
  const cfg = getCurrentRateConfig();
  const wallet = getWallet(user.id);
  const access = checkCreditAccess(user.id);
  const lowBalance = wallet.balance < cfg.low_balance_threshold;
  const orgCtx = resolveUserOrg(user.id);
  return c.json({
    balance: roundCredits(wallet.balance),
    todayUsed: roundCredits(access.todayUsed),
    // 【已废弃字段，Q4】dailyCap 仅兼容旧前端展示；多席位后月上限见 monthlyCap
    dailyCap: roundCredits(cfg.daily_cap_credits),
    lowBalance,
    lowBalanceThreshold: roundCredits(cfg.low_balance_threshold),
    // 闸门拒绝原因（客户可见文案：充值提示/次月恢复）
    blocked: access.allowed ? null : { reason: access.reason ?? null },
    // 多席位扩展：成员视角"组织剩余额度"+本月个人用量进度
    orgBalance: orgCtx ? roundCredits(wallet.balance) : undefined,
    monthUsed: roundCredits(access.monthUsed ?? 0),
    monthlyCap: access.monthlyCap ?? (orgCtx ? 300 : undefined),
    plan: orgCtx?.plan ?? null,
    orgRole: orgCtx?.org_role ?? null,
  });
});

/** GET /my/transactions?limit&offset → 流水（余额/变动/时间/事由，仅积分术语）。 */
creditsRoutes.get('/my/transactions', (c) => {
  const user = currentUser(c);
  const limit = Math.min(Math.max(parseInt(c.req.query('limit') || '20', 10) || 20, 1), 100);
  const offset = Math.max(parseInt(c.req.query('offset') || '0', 10) || 0, 0);
  const result = getCreditTransactions(user.id, limit, offset);
  return c.json({
    items: result.items.map((t) => ({
      // 白名单字段：无任何 token/模型/美元
      id: t.id,
      amount: roundCredits(t.amount),
      balanceAfter: roundCredits(t.balance_after),
      reason: t.reason,
      createdAt: t.created_at,
      kind: t.amount >= 0 ? '充值' : '消耗',
    })),
    total: result.total,
    limit,
    offset,
  });
});

/**
 * POST /my/redeem {code} → 兑换码充值（成功即到账并返回当前余额）。
 * 多席位收敛（P0-2④）：非 org_owner 403、免费版 400 引导升级、read_only 可充
 * （Q5 资金不拒收，入池但 AI 锁定）。服务层 checkRedeemEligibility 兜底。
 */
creditsRoutes.post('/my/redeem', async (c) => {
  const user = currentUser(c);
  const body = await c.req.json().catch(() => ({}));
  const validation = CreditRedeemSchema.safeParse(body);
  if (!validation.success) {
    return c.json({ error: '请输入兑换码' }, 400);
  }
  // 前置收敛（服务层 redeem 内还有复核兜底）
  const eligibility = checkRedeemEligibility(user.id);
  if (!eligibility.ok) {
    return c.json({ error: eligibility.message }, eligibility.status as 400 | 403);
  }
  const result = redeem(user.id, validation.data.code);
  if (!result.success) {
    return c.json({ error: result.message }, 400);
  }
  return c.json({
    message: result.message,
    balance: result.balance !== undefined ? roundCredits(result.balance) : undefined,
  });
});

/** GET /status → {creditsEnabled}（前端导航联动）。 */
creditsRoutes.get('/status', (c) => {
  const user = currentUser(c);
  // 顺带返回用户名（前端问候语）；无任何技术计量字段
  const record = getUserById(user.id);
  return c.json({
    creditsEnabled: isCreditsEnabled(),
    displayName: record?.display_name || record?.username || '',
  });
});
