/**
 * 积分管理侧 API（/api/credits/admin/*）：客户管理、兑换码批次、
 * 费率配置、报表、告警。全部 requirePermission('manage_billing')。
 *
 * 管理员视图允许内部计量字段（token 明细、费率版本），但同样不暴露
 * 旧 USD 语义；审计一律 logBillingAudit（事件名前缀 credit_）。
 */

import { Hono } from 'hono';
import { getDb } from '../db.js';

import type { Variables } from '../web-context.js';
import { authMiddleware, requirePermission } from '../middleware/auth.js';
import { getUserById, updateUserFields, logBillingAudit } from '../db.js';
import { adjustCreditsManually, getWallet } from '../credits/credit-engine.js';
import {
  createBatch,
  listBatches,
  batchStats,
  listRedeemRecords,
  exportBatchCsv,
  voidCode,
} from '../credits/credit-redeem.js';
import {
  dailyUsageByCustomer,
  customerSummaries,
  customerStatement,
  lowBalanceAlerts,
  markHandled,
  exportReportCsv,
} from '../credits/credit-reports.js';
import {
  getCurrentRateConfig,
  createRateVersion,
  invalidateRateConfigCache,
  roundCredits,
  shanghaiDateKey,
} from '../credits/credit-config.js';
import { invalidateAllBillingCaches } from '../billing.js';
import {
  CreditRateConfigSchema,
  RedeemBatchCreateSchema,
  CreditAdjustSchema,
  CreditCustomerStatusSchema,
  AlertHandleSchema,
} from '../schemas.js';
import type { AuthUser } from '../types.js';

export const creditsAdminRoutes = new Hono<{ Variables: Variables }>();
const billingManage = requirePermission('manage_billing');
creditsAdminRoutes.use('*', authMiddleware, billingManage);

function adminUser(c: any): AuthUser {
  return c.get('user') as AuthUser;
}

function badRequest(c: any, message: string) {
  return c.json({ error: message }, 400);
}

function isShanghaiDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  return !Number.isNaN(Date.parse(`${value}T00:00:00.000Z`));
}

// ─── 客户管理 ───────────────────────────────────────────────

/** GET /admin/customers — 客户列表（账号/状态/余额/今日/累计/开通时间）。 */
creditsAdminRoutes.get('/admin/customers', (c) => {
  const rows = customerSummaries();
  return c.json({
    items: rows.map((r) => ({
      ...r,
      balance: roundCredits(r.balance),
      total_granted: roundCredits(r.total_granted),
      total_consumed: roundCredits(r.total_consumed),
      today_used: roundCredits(r.today_used),
    })),
  });
});

/** POST /admin/customers/:id/status — 开通/停用（停用即无法登录/调用）。 */
creditsAdminRoutes.post('/admin/customers/:id/status', async (c) => {
  const actor = adminUser(c);
  const userId = c.req.param('id');
  const target = getUserById(userId);
  if (!target) return badRequest(c, '客户不存在');
  const body = await c.req.json().catch(() => ({}));
  const validation = CreditCustomerStatusSchema.safeParse(body);
  if (!validation.success) return badRequest(c, 'Invalid request body');
  updateUserFields(userId, {
    status: validation.data.status,
    // 停用留痕：disable_reason
    ...(validation.data.status === 'disabled'
      ? { disable_reason: '管理员停用（积分客户管理）' as const }
      : {}),
  });
  logBillingAudit('credit_customer_status_changed', userId, actor.id, {
    status: validation.data.status,
  });
  return c.json({ ok: true, status: validation.data.status });
});

/** POST /admin/customers/:id/adjust — 手动调积分（操作人/事由必填，留痕）。 */
creditsAdminRoutes.post('/admin/customers/:id/adjust', async (c) => {
  const actor = adminUser(c);
  const userId = c.req.param('id');
  const target = getUserById(userId);
  if (!target) return badRequest(c, '客户不存在');
  const body = await c.req.json().catch(() => ({}));
  const validation = CreditAdjustSchema.safeParse(body);
  if (!validation.success) {
    return badRequest(c, '调整数额不能为 0，且需填写事由');
  }
  try {
    const tx = adjustCreditsManually(
      userId,
      validation.data.amount,
      validation.data.reason,
      actor.id,
    );
    return c.json({
      ok: true,
      balanceAfter: roundCredits(tx.balance_after),
      amount: roundCredits(tx.amount),
    });
  } catch (err) {
    return badRequest(c, err instanceof Error ? err.message : '调整失败');
  }
});

/** GET /admin/customers/:id/statement — 客户账单（余额+流水，管理员视图）。 */
creditsAdminRoutes.get('/admin/customers/:id/statement', (c) => {
  const userId = c.req.param('id');
  const limit = Math.min(
    Math.max(parseInt(c.req.query('limit') || '50', 10) || 50, 1),
    200,
  );
  const offset = Math.max(parseInt(c.req.query('offset') || '0', 10) || 0, 0);
  const statement = customerStatement(userId, limit, offset);
  return c.json({
    ...statement,
    balance: roundCredits(statement.balance),
    totalGranted: roundCredits(statement.totalGranted),
    totalConsumed: roundCredits(statement.totalConsumed),
  });
});

// ─── 费率配置 ───────────────────────────────────────────────

/** GET /admin/rate-config — 当前生效费率（管理员可见内部计量口径）。 */
creditsAdminRoutes.get('/admin/rate-config', (c) => c.json(getCurrentRateConfig()));

/** POST /admin/rate-config — 变更费率（插入新版本，仅影响新请求）。 */
creditsAdminRoutes.post('/admin/rate-config', async (c) => {
  const actor = adminUser(c);
  const body = await c.req.json().catch(() => ({}));
  const validation = CreditRateConfigSchema.safeParse(body);
  if (!validation.success) {
    return badRequest(c, 'Invalid request body');
  }
  try {
    const cfg = createRateVersion(validation.data, actor.id);
    invalidateRateConfigCache();
    invalidateAllBillingCaches();
    logBillingAudit('credit_rate_config_updated', actor.id, actor.id, {
      version: cfg.version,
      patch: validation.data,
    });
    return c.json(cfg);
  } catch (err) {
    return badRequest(c, err instanceof Error ? err.message : '配置无效');
  }
});

// ─── 兑换码批次 ─────────────────────────────────────────────

/** GET /admin/redeem-batches — 批次列表（含状态计数）。 */
creditsAdminRoutes.get('/admin/redeem-batches', (c) => {
  const limit = Math.min(
    Math.max(parseInt(c.req.query('limit') || '100', 10) || 100, 1),
    500,
  );
  return c.json({ items: listBatches(limit) });
});

/** POST /admin/redeem-batches — 生成批次 {faceValue, quantity, note}。 */
creditsAdminRoutes.post('/admin/redeem-batches', async (c) => {
  const actor = adminUser(c);
  const body = await c.req.json().catch(() => ({}));
  const validation = RedeemBatchCreateSchema.safeParse(body);
  if (!validation.success) {
    return badRequest(c, 'Invalid request body');
  }
  try {
    const result = createBatch(validation.data, actor.id);
    return c.json({ batchId: result.batchId, codes: result.codes }, 201);
  } catch (err) {
    return badRequest(c, err instanceof Error ? err.message : '生成失败');
  }
});

/** GET /admin/redeem-batches/:id — 批次对账统计。 */
creditsAdminRoutes.get('/admin/redeem-batches/:id', (c) => {
  const stats = batchStats(c.req.param('id'));
  if (!stats) return badRequest(c, '批次不存在');
  return c.json(stats);
});

/** GET /admin/redeem-batches/:id/export.csv — 批次码表导出。 */
creditsAdminRoutes.get('/admin/redeem-batches/:id/export.csv', (c) => {
  const batchId = c.req.param('id');
  try {
    const csv = exportBatchCsv(batchId);
    c.header('Content-Type', 'text/csv; charset=utf-8');
    c.header(
      'Content-Disposition',
      `attachment; filename="credits-${batchId}.csv"`,
    );
    return c.body(csv);
  } catch {
    return badRequest(c, '批次不存在');
  }
});

/** POST /admin/redeem-codes/:code/void — 作废未使用码。 */
creditsAdminRoutes.post('/admin/redeem-codes/:code/void', (c) => {
  const actor = adminUser(c);
  const ok = voidCode(c.req.param('code'), actor.id);
  if (!ok) return badRequest(c, '仅未使用的兑换码可作废');
  return c.json({ ok: true });
});

/** GET /admin/redeem-records?batchId&userId — 兑换记录（谁何时兑换哪个批次）。 */
creditsAdminRoutes.get('/admin/redeem-records', (c) => {
  const batchId = c.req.query('batchId') || undefined;
  const userId = c.req.query('userId') || undefined;
  const limit = Math.min(
    Math.max(parseInt(c.req.query('limit') || '100', 10) || 100, 1),
    500,
  );
  const offset = Math.max(parseInt(c.req.query('offset') || '0', 10) || 0, 0);
  return c.json(listRedeemRecords({ batchId, userId, limit, offset }));
});

// ─── 报表 ───────────────────────────────────────────────────

/** GET /admin/report/daily?from&to&userId — 按日（峰/谷）汇总。 */
creditsAdminRoutes.get('/admin/report/daily', (c) => {
  const from = c.req.query('from') || '';
  const to = c.req.query('to') || shanghaiDateKey();
  if (!isShanghaiDate(from) || !isShanghaiDate(to)) {
    return badRequest(c, 'Invalid date range; expected YYYY-MM-DD');
  }
  if (from > to) return badRequest(c, 'from must be on or before to');
  const userId = c.req.query('userId') || undefined;
  const items = dailyUsageByCustomer(from, to, userId).map((r) => ({
    ...r,
    peak_credits: roundCredits(r.peak_credits),
    valley_credits: roundCredits(r.valley_credits),
    total_credits: roundCredits(r.total_credits),
  }));
  return c.json({ from, to, items });
});

/** GET /admin/report/export.csv?from&to — 报表导出。 */
creditsAdminRoutes.get('/admin/report/export.csv', (c) => {
  const from = c.req.query('from') || '';
  const to = c.req.query('to') || shanghaiDateKey();
  if (!isShanghaiDate(from) || !isShanghaiDate(to) || from > to) {
    return badRequest(c, 'Invalid date range');
  }
  const csv = exportReportCsv(from, to);
  c.header('Content-Type', 'text/csv; charset=utf-8');
  c.header(
    'Content-Disposition',
    `attachment; filename="credits-report-${from}-${to}.csv"`,
  );
  return c.body(csv);
});

// ─── 余额告警 ───────────────────────────────────────────────

/** GET /admin/alerts — 低余额告警列表（余额回升自动移出；叠加跟进标记）。 */
creditsAdminRoutes.get('/admin/alerts', (c) => {
  return c.json({
    items: lowBalanceAlerts().map((r) => ({
      ...r,
      balance: roundCredits(r.balance),
    })),
  });
});

/** POST /admin/alerts/:userId/handle — 标记已跟进。 */
creditsAdminRoutes.post('/admin/alerts/:userId/handle', async (c) => {
  const actor = adminUser(c);
  const userId = c.req.param('userId');
  const target = getUserById(userId);
  if (!target) return badRequest(c, '客户不存在');
  const body = await c.req.json().catch(() => ({}));
  const validation = AlertHandleSchema.safeParse(body);
  if (!validation.success) return badRequest(c, 'Invalid request body');
  markHandled(userId, actor.id, validation.data.note ?? null);
  return c.json({ ok: true });
});

// ─── 钱包直查（管理员运维用） ────────────────────────────────

/** GET /admin/wallet/:userId — 单客户钱包快照。 */
creditsAdminRoutes.get('/admin/wallet/:userId', (c) => {
  const userId = c.req.param('userId');
  const wallet = getWallet(userId);
  return c.json({
    ...wallet,
    balance: roundCredits(wallet.balance),
    total_granted: roundCredits(wallet.total_granted),
    total_consumed: roundCredits(wallet.total_consumed),
  });
});

// ============================================================================
// 【T19①】GLM 团队套餐凭据配置（admin only；三件套加密落库，接口零明文回传）
// ============================================================================

/** GET /admin/quota-config → 配置态（不回传任何明文）。 */
creditsAdminRoutes.get('/admin/quota-config', async (c) => {
  const actor = adminUser(c);
  void actor;
  const { ensureQuotaConfigTable } = (await import('../services/business/zhipu-quota.js')) as { ensureQuotaConfigTable: () => void };
  ensureQuotaConfigTable();
  const configured = getDb()
    .prepare('SELECT org_id, organization_id, project_id, thresholds_json, updated_at FROM org_quota_config WHERE org_id = ?')
    .get('platform') as Record<string, unknown> | undefined;
  return c.json({
    configured: Boolean(configured),
    organization_id: configured?.organization_id ?? null,
    project_id: configured?.project_id ?? null,
    thresholds: configured?.thresholds_json ? JSON.parse(String(configured.thresholds_json)) : null,
    updated_at: configured?.updated_at ?? null,
  });
});

/** POST /admin/quota-config → 保存三件套（apiKey 加密；不回传明文）。 */
creditsAdminRoutes.post('/admin/quota-config', async (c) => {
  const actor = adminUser(c);
  void actor;
  const body = (await c.req.json().catch(() => ({}))) as {
    apiKey?: string; organizationId?: string; projectId?: string;
    thresholds?: Record<string, number>;
  };
  const apiKey = String(body?.apiKey ?? '').trim();
  const organizationId = String(body?.organizationId ?? '').trim();
  const projectId = String(body?.projectId ?? '').trim();
  if (!apiKey || !organizationId || !projectId) {
    return c.json({ error: 'apiKey / organizationId / projectId 均必填' }, 400);
  }
  const { saveQuotaConfig } = await import('../services/business/zhipu-quota.js');
  saveQuotaConfig('platform', { apiKey, organizationId, projectId }, body?.thresholds);
  return c.json({ ok: true });
});

/** POST /admin/quota-config/test → 测试连接（真实调 quota 端点；零明文）。 */
creditsAdminRoutes.post('/admin/quota-config/test', async (c) => {
  const actor = adminUser(c);
  void actor;
  const { fetchZhipuQuota } = await import('../services/business/zhipu-quota.js');
  const snapshot = await fetchZhipuQuota('platform');
  if (!snapshot) {
    return c.json({ ok: false, error: '查询失败：请核对三件套（Key/组织 ID/项目 ID）是否正确' });
  }
  return c.json({
    ok: true,
    fiveHour: snapshot.fiveHour,
    weekly: snapshot.weekly,
    fetchedAt: snapshot.fetchedAt,
  });
});
