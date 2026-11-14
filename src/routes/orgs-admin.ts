/**
 * 管理后台组织 API（/api/orgs/admin/*，requirePermission('manage_billing')）。
 *
 * 职责（P0-12）：组织列表/开通/变更/续费/增购席位/免费体验邀请/
 * 到期告警（30/7 天）/组织报表（按组织/成员/日，CSV 导出）。
 *
 * 红线：全部留痕（org_plan_events）；差价线下算系统只记结果；
 * admin 恒全权限（平台层 RBAC，不与 org 角色混淆）。
 */

import { Hono } from 'hono';
import { bandwidthReport } from '../services/edge/bandwidth.js';

import type { Variables } from '../web-context.js';
import { authMiddleware, requirePermission } from '../middleware/auth.js';
import type { AuthUser } from '../types.js';
import { getUserById } from '../db.js';
import {
  openOrgPlan,
  changeOrgPlan,
  renewOrgPlan,
  setExtraSeats,
  transitionOrgStatus,
  listExpiringOrgs,
  deleteOrg,
} from '../orgs/org-plan.js';
import { planSeatPurchase } from '../orgs/seat-planner.js';
import { onboardCustomer, getOnboardResult } from '../orgs/onboard.js';
import { createFreeTrialInvite } from '../orgs/org-members.js';
import { platformPermissionViolations } from '../permissions.js';
import {
  orgSummaries,
  orgUsageByMember,
  orgUsageByDay,
  exportOrgReportCsv,
} from '../credits/credit-reports.js';
import { shanghaiMonthKey } from '../orgs/org-context.js';
import { roundCredits } from '../credits/credit-config.js';
import {
  OrgOnboardSchema,
  SeatPlanPreviewSchema,
  OrgPlanOpenSchema,
  OrgPlanChangeSchema,
  OrgRenewSchema,
  OrgExtraSeatsSchema,
  OrgFreeTrialInviteSchema,
} from '../schemas.js';
import type { OrgStatus } from '../types.js';

export const orgsAdminRoutes = new Hono<{ Variables: Variables }>();
const billingManage = requirePermission('manage_billing');
orgsAdminRoutes.use('*', authMiddleware, billingManage);

function adminUser(c: any): AuthUser {
  return c.get('user') as AuthUser;
}

function badRequest(c: any, message: string) {
  return c.json({ error: message }, 400);
}

/** GET /admin/orgs → 组织列表（档位/席位/有效期/余额/月消耗/海关配额）。 */
orgsAdminRoutes.get('/admin/orgs', (c) => {
  const month = c.req.query('month') || shanghaiMonthKey();
  return c.json({ month, items: orgSummaries(month) });
});

/** DELETE /admin/orgs/:id?force=1 → 删除组织（仅限无积分流水的测试/错开户）。 */
orgsAdminRoutes.delete('/admin/orgs/:id', (c) => {
  const actor = adminUser(c);
  const note = typeof c.req.query('note') === 'string' ? (c.req.query('note') as string) : null;
  try {
    const result = deleteOrg(c.req.param('id'), note, actor.id);
    return c.json(result);
  } catch (err) {
    return badRequest(c, err instanceof Error ? err.message : '删除失败');
  }
});

/** POST /admin/orgs/seat-plan → 席位规划预览（升级 vs 加席，供开户向导/增购弹窗共用）。 */
orgsAdminRoutes.post('/admin/orgs/seat-plan', async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const v = SeatPlanPreviewSchema.safeParse(body);
  if (!v.success) return badRequest(c, '席位规划参数不合法');
  const prices = {
    planPrices: {
      standard: 4980,
      upgrade: 9980,
      flagship: 19800,
    },
    extraSeatPrice: 4980,
  };
  const result = planSeatPurchase({
    plan: v.data.plan,
    extraSeats: v.data.extraSeats ?? 0,
    targetSeats: v.data.targetSeats,
    prices,
  });
  return c.json({ ...result, prices });
});

/** POST /admin/orgs/onboard → 客户开户（建账号+开组织+加席+赠送一次完成，幂等）。 */
orgsAdminRoutes.post('/admin/orgs/onboard', async (c) => {
  const actor = adminUser(c);
  const body = await c.req.json().catch(() => ({}));
  const v = OrgOnboardSchema.safeParse(body);
  if (!v.success) {
    return badRequest(c, `开户参数不合法：${v.error.issues[0]?.message ?? ''}`);
  }
  try {
    const result = await onboardCustomer(
      {
        ...v.data,
        industry: v.data.industry ?? null,
        displayName: v.data.displayName ?? null,
        phone: v.data.phone ?? null,
        email: v.data.email ?? null,
        notes: v.data.notes ?? null,
        idempotencyKey: v.data.idempotencyKey ?? null,
        extraSeats: v.data.extraSeats ?? 0,
      },
      actor.id,
    );
    return c.json({ result }, 201);
  } catch (err) {
    const code = (err as { code?: string }).code;
    const message = err instanceof Error ? err.message : '开户失败';
    if (code === 'USER_EXISTS') return c.json({ error: message, code }, 409);
    if (code === 'INVALID') return c.json({ error: message, code }, 400);
    return c.json({ error: message, code: code ?? 'FAILED' }, 500);
  }
});

/** GET /admin/orgs/onboard/:key → 查询开户单结果（幂等键）。 */
orgsAdminRoutes.get('/admin/orgs/onboard/:key', (c) => {
  const result = getOnboardResult(c.req.param('key'));
  if (!result) return c.json({ error: '开户单不存在' }, 404);
  return c.json({ result });
});

/** POST /admin/orgs → 开通组织（建组织 + 主账号归属 + 一次性赠送 + 留痕）。 */
orgsAdminRoutes.post('/admin/orgs', async (c) => {
  const actor = adminUser(c);
  const body = await c.req.json().catch(() => ({}));
  const validation = OrgPlanOpenSchema.safeParse(body);
  if (!validation.success) {
    return badRequest(c, 'Invalid request body');
  }
  const target = getUserById(validation.data.ownerUserId);
  if (!target) return badRequest(c, '客户主账号不存在');
  if (target.role === 'admin') {
    return badRequest(c, '平台管理员不能作为组织主账号');
  }
  if (target.org_id) {
    return badRequest(c, '该账号已归属组织，请直接变更其组织档位');
  }
  // 越权防线：客户主账号不得持有任何平台级权限（否则开户后可进管理后台改系统配置）
  const violations = platformPermissionViolations(target.permissions);
  if (violations.length > 0) {
    return badRequest(
      c,
      `该账号持有平台管理权限（${violations.join('、')}），不能作为客户主账号；请先清空其权限或另建账号`,
    );
  }
  try {
    const org = openOrgPlan(
      {
        ownerUserId: validation.data.ownerUserId,
        ownerUsername: target.display_name || target.username,
        plan: validation.data.plan,
        validTo: validation.data.validTo ?? null,
        note: validation.data.note ?? null,
      },
      actor.id,
    );
    return c.json({ org }, 201);
  } catch (err) {
    return badRequest(c, err instanceof Error ? err.message : '开通失败');
  }
});

/** POST /admin/orgs/:id/plan → 变更档位（作废旧赠送+发新档全额；差价记 note）。 */
orgsAdminRoutes.post('/admin/orgs/:id/plan', async (c) => {
  const actor = adminUser(c);
  const body = await c.req.json().catch(() => ({}));
  const validation = OrgPlanChangeSchema.safeParse(body);
  if (!validation.success) {
    return badRequest(c, 'Invalid request body');
  }
  try {
    const org = changeOrgPlan(
      c.req.param('id'),
      validation.data.plan,
      validation.data.validTo === undefined
        ? undefined
        : validation.data.validTo,
      validation.data.note ?? null,
      actor.id,
    );
    return c.json({ org });
  } catch (err) {
    return badRequest(c, err instanceof Error ? err.message : '变更失败');
  }
});

/** POST /admin/orgs/:id/renew → 续费（作废旧赠送+重新发放；恢复 active）。 */
orgsAdminRoutes.post('/admin/orgs/:id/renew', async (c) => {
  const actor = adminUser(c);
  const body = await c.req.json().catch(() => ({}));
  const validation = OrgRenewSchema.safeParse(body);
  if (!validation.success) {
    return badRequest(c, 'Invalid request body');
  }
  try {
    const org = renewOrgPlan(
      c.req.param('id'),
      validation.data.validTo,
      validation.data.note ?? null,
      actor.id,
    );
    return c.json({ org });
  } catch (err) {
    return badRequest(c, err instanceof Error ? err.message : '续费失败');
  }
});

/** POST /admin/orgs/:id/extra-seats → 增购席位（0~3；增购席位赠送 3000 积分/席（+1 个月月上限配额），按覆盖期剩余整月补发）。 */
orgsAdminRoutes.post('/admin/orgs/:id/extra-seats', async (c) => {
  const actor = adminUser(c);
  const body = await c.req.json().catch(() => ({}));
  const validation = OrgExtraSeatsSchema.safeParse(body);
  if (!validation.success) {
    return badRequest(c, 'Invalid request body');
  }
  try {
    const org = setExtraSeats(
      c.req.param('id'),
      validation.data.extraSeats,
      actor.id,
      validation.data.note ?? null,
    );
    return c.json({ org });
  } catch (err) {
    return badRequest(c, err instanceof Error ? err.message : '设置失败');
  }
});

/** POST /admin/orgs/:id/status → 手动状态流转（read_only/disabled/active）。 */
orgsAdminRoutes.post('/admin/orgs/:id/status', async (c) => {
  const actor = adminUser(c);
  const body = await c.req.json().catch(() => ({}));
  const status = String(body?.status ?? '');
  if (!['active', 'read_only', 'disabled'].includes(status)) {
    return badRequest(c, 'status 必须为 active/read_only/disabled');
  }
  try {
    const org = transitionOrgStatus(
      c.req.param('id'),
      status as OrgStatus,
      typeof body?.note === 'string' ? body.note.slice(0, 200) : null,
      actor.id,
    );
    return c.json({ org });
  } catch (err) {
    return badRequest(c, err instanceof Error ? err.message : '流转失败');
  }
});

/** POST /admin/invites/free-trial → 免费体验邀请码（仅超管，Q6）。 */
orgsAdminRoutes.post('/admin/invites/free-trial', async (c) => {
  const actor = adminUser(c);
  const body = await c.req.json().catch(() => ({}));
  const validation = OrgFreeTrialInviteSchema.safeParse(body);
  if (!validation.success) {
    return badRequest(c, 'Invalid request body');
  }
  const code = createFreeTrialInvite(actor.id, {
    expiresInDays: validation.data.expiresInDays,
  });
  return c.json({ code }, 201);
});

/** GET /admin/orgs/expiring → 到期告警列表（30/7 天窗口，P0-7④）。 */
orgsAdminRoutes.get('/admin/orgs/expiring', (c) => {
  const withinDays = Math.min(
    Math.max(parseInt(c.req.query('days') || '30', 10) || 30, 1),
    90,
  );
  const rows = listExpiringOrgs(withinDays);
  return c.json({
    withinDays,
    items: rows.map((r) => ({
      ...r,
      balance: roundCredits(r.balance),
      urgent: r.days_left <= 7,
    })),
  });
});

/** GET /admin/orgs/report/monthly?month → 组织报表（按组织+按成员）。 */
orgsAdminRoutes.get('/admin/orgs/report/monthly', (c) => {
  const month =
    c.req.query('month') && /^\d{4}-\d{2}$/.test(c.req.query('month')!)
      ? c.req.query('month')!
      : shanghaiMonthKey();
  const summaries = orgSummaries(month);
  return c.json({
    month,
    orgs: summaries,
    members: summaries.flatMap((o) =>
      orgUsageByMember(o.org_id, month).map((m) => ({
        org_id: o.org_id,
        org_name: o.name,
        ...m,
      })),
    ),
  });
});

/** GET /admin/orgs/report/daily?orgId&from&to → 组织按日峰谷报表。 */
orgsAdminRoutes.get('/admin/orgs/report/daily', (c) => {
  const orgId = c.req.query('orgId') || '';
  if (!orgId) return badRequest(c, 'orgId required');
  const to = c.req.query('to') || shanghaiMonthKey() + '-31';
  const from =
    c.req.query('from') ||
    (() => {
      const d = new Date(Date.now() - 30 * 86_400_000);
      const pad = (n: number) => String(n).padStart(2, '0');
      return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
    })();
  return c.json({ orgId, from, to, items: orgUsageByDay(orgId, from, to) });
});

/** GET /admin/orgs/report/export.csv → 组织报表 CSV 导出。 */
orgsAdminRoutes.get('/admin/orgs/report/export.csv', (c) => {
  const month =
    c.req.query('month') && /^\d{4}-\d{2}$/.test(c.req.query('month')!)
      ? c.req.query('month')!
      : shanghaiMonthKey();
  const csv = exportOrgReportCsv(month);
  c.header('Content-Type', 'text/csv; charset=utf-8');
  c.header(
    'Content-Disposition',
    `attachment; filename="orgs-report-${month}.csv"`,
  );
  return c.body(csv);
});

// ============================================================================
// 端云分工（edge）T05：带宽对比报表（Q6 观测口径；零明文内容，仅字节数与计数）
// ============================================================================

/** GET /admin/edge/bandwidth-report?months=2 —— 组织月均带宽 + 活跃席位（基线期标注） */
orgsAdminRoutes.get('/admin/edge/bandwidth-report', (c) => {
  const months = Math.max(1, Math.min(12, Number(c.req.query('months') ?? 2) || 2));
  return c.json(bandwidthReport({ months }));
});
