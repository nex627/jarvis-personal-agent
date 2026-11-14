/**
 * 客户侧组织管理 API（/api/org/*，org_owner 域）。
 *
 * 数据红线（P0-3③）：本域只输出组织级聚合数字（成员用量/余额/流水总额），
 * 不提供任何跨成员内容查询（对话记录/私有 CRM 客户）——前端隐藏 + 后端
 * 不存在双保证。
 *
 * 文案红线：零 Token/模型/美元术语。
 */

import { Hono } from 'hono';
import crypto from 'node:crypto';

import type { Variables } from '../web-context.js';
import { authMiddleware, requireOrgRole } from '../middleware/auth.js';
import type { AuthUser, UserOrgContext } from '../types.js';
import { issueRecoveryTicket, recoveryTicketTtlMinutes } from './edge.js';
import {
  getDb,
  getCreditWalletByKey,
  listOrgMembers,
  listOrgPlanEvents,
  setCrmCustomerShared,
} from '../db.js';
import {
  resolveUserOrg,
  getOrgById,
  checkSeatAvailable,
  monthlyCapOf,
  shanghaiMonthKey,
  PLAN_LABELS,
  invalidateOrgContextCache,
} from '../orgs/org-context.js';
import {
  deactivateMember,
  reactivateMember,
  reassignChannelAccount,
  setCrmSharing,
  createMemberInvite,
  transferMemberTasks,
} from '../orgs/org-members.js';
import {
  orgUsageByMember,
  orgUsageByDay,
  orgWalletTransactions,
} from '../credits/credit-reports.js';
import { OrgSettingsSchema, OrgChannelReassignSchema } from '../schemas.js';
import { roundCredits } from '../credits/credit-config.js';
// 【能力位】成员职能勾选（org_owner 运营入口）
import { invalidateCapsCache } from '../middleware/auth.js';
import { invalidateUserSessions } from '../web-context.js';
import { CAP_KEYS, CAP_LABELS } from '../orgs/capabilities.js';

export const orgRoutes = new Hono<{ Variables: Variables }>();
orgRoutes.use('*', authMiddleware);
orgRoutes.use('*', requireOrgRole('org_owner'));

function currentUser(c: any): AuthUser {
  return c.get('user') as AuthUser;
}

/**
 * 当前请求者的组织上下文（org_owner 中间件保证非空；
 * null 只可能来自配置漂移，视作越权）。
 */
function requireCtx(c: any): UserOrgContext {
  const ctx = resolveUserOrg(currentUser(c).id);
  if (!ctx) {
    throw new Error('ORG_CONTEXT_MISSING');
  }
  return ctx;
}

/** GET /overview → 组织概览（名称/档位/席位/余额/状态；聚合数字）。 */
orgRoutes.get('/overview', (c) => {
  try {
    const ctx = requireCtx(c);
    const org = getOrgById(ctx.org_id)!;
    const wallet = getCreditWalletByKey(ctx.org_id);
    const seat = checkSeatAvailable(ctx.org_id);
    return c.json({
      orgId: org.id,
      name: org.name,
      plan: org.plan,
      planLabel: PLAN_LABELS[org.plan],
      status: org.status,
      validTo: org.valid_to,
      crmSharingEnabled: org.crm_sharing_enabled === 1,
      permissionMode: org.permission_mode === 'caps' ? 'caps' : 'full',
      seatsUsed: seat.used,
      seatsLimit: seat.limit,
      monthlySeatCap: monthlyCapOf(org.plan),
      balance: roundCredits(wallet?.balance ?? 0),
      grantedBalance: roundCredits(wallet?.granted_balance ?? 0),
      month: shanghaiMonthKey(),
      orgRole: ctx.org_role,
    });
  } catch (err) {
    if (err instanceof Error && err.message === 'ORG_CONTEXT_MISSING') {
      return c.json({ error: '组织上下文缺失' }, 403);
    }
    throw err;
  }
});

/** GET /members → 成员列表（状态/本月用量数字；零对话内容）。 */
orgRoutes.get('/members', (c) => {
  const ctx = requireCtx(c);
  const month = shanghaiMonthKey();
  const members = listOrgMembers(ctx.org_id).map((m) => {
    const monthly = getDb()
      .prepare(
        'SELECT credits_used, request_count FROM credit_monthly_usage WHERE org_id = ? AND user_id = ? AND month = ?',
      )
      .get(ctx.org_id, m.user_id, month) as
      | { credits_used: number; request_count: number }
      | undefined;
    // 【能力位】成员当前勾选（出参带标签，前端直接渲染）
    const rawCaps = getDb()
      .prepare('SELECT capabilities, data_scope FROM users WHERE id = ?')
      .get(m.user_id) as
      | { capabilities?: string | null; data_scope?: string | null }
      | undefined;
    let caps: string[] = [];
    try {
      caps = JSON.parse(String(rawCaps?.capabilities ?? '[]'));
    } catch {
      caps = [];
    }
    if (!Array.isArray(caps)) caps = [];
    caps = caps.filter((s) => (CAP_KEYS as readonly string[]).includes(String(s)));
    return {
      userId: m.user_id,
      username: m.username,
      displayName: m.display_name,
      orgRole: m.org_role,
      status: m.status,
      createdAt: m.created_at,
      monthUsed: roundCredits(monthly?.credits_used ?? 0),
      requestCount: monthly?.request_count ?? 0,
      capabilities: caps,
      // 【数据范围】self=仅自己负责的（业务岗）/ all=全公司（采购等职能岗）
      dataScope: rawCaps?.data_scope === 'all' ? 'all' : 'self',
    };
  });
  return c.json({ members, month, capCatalog: CAP_KEYS.map((k) => ({ key: k, label: CAP_LABELS[k] })) });
});

/**
 * 【能力位】PATCH /members/:id/capabilities → 调整成员职能勾选。
 * body: { capabilities: ['trade','purchase',...] }（trade 恒包含，防误关业务）
 * 生效：即时（写库 + 清缓存；该成员下一个请求即按新勾选判定）。
 * 红线：不能改自己；org_owner/org_manager 的 capabilities 忽略（管理角色恒全能力）。
 */
orgRoutes.patch('/members/:id/capabilities', async (c) => {
  const ctx = requireCtx(c);
  const user = currentUser(c);
  const body: any = await c.req.json().catch(() => ({}));
  const requested: string[] | null = Array.isArray(body?.capabilities) ? (body.capabilities as string[]).map(String) : null;
  if (!requested) return c.json({ error: 'capabilities 必须为数组' }, 400);

  const invalid = requested.filter((s) => !(CAP_KEYS as readonly string[]).includes(s));
  if (invalid.length)
    return c.json(
      { error: `未知能力位：${invalid.join(',')}（允许：${CAP_KEYS.join(',')}）` },
      400,
    );

  const target = getDb()
    .prepare('SELECT id, username, org_role, org_id FROM users WHERE id = ?')
    .get(c.req.param('id')) as
    | { id: string; username: string; org_role: string | null; org_id: string | null }
    | undefined;
  if (!target || target.org_id !== ctx.org_id) return c.json({ error: '成员不存在' }, 404);
  if (target.id === user.id) return c.json({ error: '不能修改自己的职能勾选' }, 400);
  if (target.org_role === 'org_owner' || target.org_role === 'org_manager')
    return c.json({ error: '管理账号默认拥有全部职能，无需勾选' }, 400);

  // trade 恒包含：业务是组织基础职能，防误关导致成员什么都看不到
  const caps: string[] = Array.from(
    new Set(['trade', ...requested.filter((s) => (CAP_KEYS as readonly string[]).includes(s))]),
  );
  getDb()
    .prepare('UPDATE users SET capabilities = ?, updated_at = ? WHERE id = ?')
    .run(JSON.stringify(caps), new Date().toISOString(), target.id);
  invalidateCapsCache(target.id);
  return c.json({ ok: true, userId: target.id, username: target.username, capabilities: caps });
});

/**
 * 【数据范围】PATCH /members/:id/data-scope → 调整成员的数据可见范围。
 * body: { dataScope: 'self' | 'all' }
 *   self = 业务岗：只看自己负责的（+ 未分配）单据，默认；
 *   all  = 职能岗（采购/单证/车间/财务）：看全公司单据并做后续动作。
 * 生效：即时（写库 + 清会话缓存，成员下一个请求即按新范围判定）。
 * 红线：不能改自己；org_owner/org_manager 恒全局，无需设置。
 */
orgRoutes.patch('/members/:id/data-scope', async (c) => {
  const ctx = requireCtx(c);
  const user = currentUser(c);
  const body: any = await c.req.json().catch(() => ({}));
  const raw = String(body?.dataScope ?? '').trim();
  if (raw !== 'self' && raw !== 'all')
    return c.json({ error: "dataScope 只能是 'self' 或 'all'" }, 400);

  const target = getDb()
    .prepare('SELECT id, username, org_role, org_id FROM users WHERE id = ?')
    .get(c.req.param('id')) as
    | { id: string; username: string; org_role: string | null; org_id: string | null }
    | undefined;
  if (!target || target.org_id !== ctx.org_id)
    return c.json({ error: '成员不存在' }, 404);
  if (target.id === user.id)
    return c.json({ error: '不能修改自己的数据范围' }, 400);
  if (target.org_role === 'org_owner' || target.org_role === 'org_manager')
    return c.json({ error: '管理账号默认可见全部数据，无需设置' }, 400);

  getDb()
    .prepare('UPDATE users SET data_scope = ?, updated_at = ? WHERE id = ?')
    .run(raw, new Date().toISOString(), target.id);
  invalidateUserSessions(target.id);
  return c.json({ ok: true, userId: target.id, username: target.username, dataScope: raw });
});

/**
 * 【权限双模式】GET /permission-mode → 查看当前组织权限模式。
 * full = 满权限原模式（默认，全员全流程仅账号隔离）
 * caps = 能力位细分管控
 */
orgRoutes.get('/permission-mode', (c) => {
  const ctx = requireCtx(c);
  const org = getOrgById(ctx.org_id)!;
  return c.json({
    mode: org.permission_mode === 'caps' ? 'caps' : 'full',
    modeLabel: org.permission_mode === 'caps' ? '能力位细分管控' : '满权限（原模式）',
    catalog: [
      { key: 'full', label: '满权限（原模式）', desc: '所有成员全流程可用，数据按账号隔离，不按职能划分菜单' },
      { key: 'caps', label: '能力位细分管控', desc: '按职能勾选成员能力（业务/采购/生产/财务），菜单与接口按位隔离' },
    ],
  });
});

/**
 * 【权限双模式】POST /permission-mode → 切换组织权限模式。
 * body: { mode: 'full' | 'caps' }
 * 生效：即时（org 上下文 5s 缓存 + 能力位微缓存清空；成员下一个请求按新模式判定）。
 * 说明：full 模式下已有勾选数据保留不删，切回 caps 立即按原勾选生效。
 */
orgRoutes.post('/permission-mode', async (c) => {
  const ctx = requireCtx(c);
  const body: any = await c.req.json().catch(() => ({}));
  const mode = String(body?.mode ?? '');
  if (mode !== 'full' && mode !== 'caps')
    return c.json({ error: "mode 必须为 'full' 或 'caps'" }, 400);

  const now = new Date().toISOString();
  getDb()
    .prepare('UPDATE client_orgs SET permission_mode = ?, updated_at = ? WHERE id = ?')
    .run(mode, now, ctx.org_id);
  invalidateOrgContextCache();
  invalidateCapsCache();
  return c.json({ ok: true, mode, effective: 'immediate' });
});

/** POST /members/invite → 邀请成员（第一道席位校验在此）。 */
orgRoutes.post('/members/invite', (c) => {
  const ctx = requireCtx(c);
  const user = currentUser(c);
  try {
    const code = createMemberInvite(ctx.org_id, user.id, { expiresInDays: 14 });
    return c.json({ code }, 201);
  } catch (err) {
    return c.json(
      { error: err instanceof Error ? err.message : '邀请失败' },
      400,
    );
  }
});

/** POST /members/:id/deactivate → 停用成员（释放席位）。 */
orgRoutes.post('/members/:id/deactivate', async (c) => {
  const ctx = requireCtx(c);
  const user = currentUser(c);
  const body = await c.req.json().catch(() => ({}));
  const reason =
    typeof body?.reason === 'string' && body.reason.trim()
      ? body.reason.trim().slice(0, 200)
      : undefined;
  try {
    deactivateMember(ctx.org_id, c.req.param('id'), user.id, reason);
    return c.json({ ok: true });
  } catch (err) {
    return c.json(
      { error: err instanceof Error ? err.message : '停用失败' },
      400,
    );
  }
});

/** POST /members/:id/reactivate → 复活成员（90 天内；前置席位校验）。 */
orgRoutes.post('/members/:id/reactivate', (c) => {
  const ctx = requireCtx(c);
  const user = currentUser(c);
  try {
    reactivateMember(ctx.org_id, c.req.param('id'), user.id);
    return c.json({ ok: true });
  } catch (err) {
    return c.json(
      { error: err instanceof Error ? err.message : '复活失败' },
      400,
    );
  }
});

/** POST /members/:id/channels/:accountId/reassign → 渠道重分配。 */
orgRoutes.post(
  '/members/:id/channels/:accountId/reassign',
  async (c) => {
    const ctx = requireCtx(c);
    const user = currentUser(c);
    const body = await c.req.json().catch(() => ({}));
    const validation = OrgChannelReassignSchema.safeParse(body);
    if (!validation.success) {
      return c.json({ error: 'Invalid request body' }, 400);
    }
    try {
      reassignChannelAccount(
        ctx.org_id,
        c.req.param('accountId'),
        validation.data.targetUserId,
        user.id,
      );
      return c.json({ ok: true });
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : '重分配失败' },
        400,
      );
    }
  },
);

/** P1-3 预留：任务转移（本期返回 501）。 */
orgRoutes.post('/members/:id/transfer-tasks', (c) => {
  const ctx = requireCtx(c);
  const user = currentUser(c);
  try {
    transferMemberTasks(ctx.org_id, c.req.param('id'), '', user.id);
    return c.json({ ok: true });
  } catch (err) {
    return c.json(
      { error: err instanceof Error ? err.message : '暂不支持' },
      501,
    );
  }
});

/** GET /wallet/transactions → 组织总账流水（聚合数字+事由）。 */
orgRoutes.get('/wallet/transactions', (c) => {
  const ctx = requireCtx(c);
  const limit = Math.min(
    Math.max(parseInt(c.req.query('limit') || '50', 10) || 50, 1),
    200,
  );
  const offset = Math.max(parseInt(c.req.query('offset') || '0', 10) || 0, 0);
  return c.json(orgWalletTransactions(ctx.org_id, limit, offset));
});

/** GET /usage/monthly?month → 按成员月用量数字汇总。 */
orgRoutes.get('/usage/monthly', (c) => {
  const ctx = requireCtx(c);
  const month =
    c.req.query('month') && /^\d{4}-\d{2}$/.test(c.req.query('month')!)
      ? c.req.query('month')!
      : shanghaiMonthKey();
  return c.json({ month, items: orgUsageByMember(ctx.org_id, month) });
});

/** GET /usage/daily?from&to → 按日峰谷汇总。 */
orgRoutes.get('/usage/daily', (c) => {
  const ctx = requireCtx(c);
  const to = c.req.query('to') || shanghaiMonthKey() + '-31';
  const from =
    c.req.query('from') ||
    (() => {
      const d = new Date(Date.now() - 30 * 86_400_000);
      const pad = (n: number) => String(n).padStart(2, '0');
      return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
    })();
  return c.json({ from, to, items: orgUsageByDay(ctx.org_id, from, to) });
});

/** PATCH /settings → 组织信息（名称/共享开关）。 */
orgRoutes.patch('/settings', async (c) => {
  const ctx = requireCtx(c);
  const user = currentUser(c);
  const body = await c.req.json().catch(() => ({}));
  const validation = OrgSettingsSchema.safeParse(body);
  if (!validation.success) {
    return c.json({ error: 'Invalid request body' }, 400);
  }
  const { name, crmSharingEnabled } = validation.data;
  if (name !== undefined) {
    getDb()
      .prepare(
        'UPDATE client_orgs SET name = ?, updated_at = ? WHERE id = ?',
      )
      .run(name.trim().slice(0, 64), new Date().toISOString(), ctx.org_id);
  }
  if (crmSharingEnabled !== undefined) {
    setCrmSharing(ctx.org_id, crmSharingEnabled, user.id);
  }
  return c.json({ ok: true });
});

/** POST /crm-sharing/:customerId → 共享我的客户到组织池（受组织开关约束）。 */
orgRoutes.post('/crm-sharing/:customerId', async (c) => {
  const ctx = requireCtx(c);
  const user = currentUser(c);
  const org = getOrgById(ctx.org_id)!;
  if (org.crm_sharing_enabled !== 1) {
    return c.json({ error: '组织已关闭客户共享功能' }, 403);
  }
  const customer = getDb()
    .prepare('SELECT * FROM crm_customers WHERE id = ? AND deleted_at IS NULL')
    .get(c.req.param('customerId')) as Record<string, unknown> | undefined;
  if (!customer || String(customer.owner_user_id) !== user.id) {
    return c.json({ error: '客户不存在' }, 404);
  }
  setCrmCustomerShared(String(customer.id), true);
  return c.json({ ok: true, shared: true });
});

/** DELETE /crm-sharing/:customerId → 取消共享（仅客户 owner 本人）。 */
orgRoutes.delete('/crm-sharing/:customerId', (c) => {
  requireCtx(c); // org_owner 域守卫（上下文缺失即 403 语义）
  const user = currentUser(c);
  const customer = getDb()
    .prepare('SELECT * FROM crm_customers WHERE id = ? AND deleted_at IS NULL')
    .get(c.req.param('customerId')) as Record<string, unknown> | undefined;
  if (!customer || String(customer.owner_user_id) !== user.id) {
    return c.json({ error: '客户不存在' }, 404);
  }
  setCrmCustomerShared(String(customer.id), false);
  return c.json({ ok: true, shared: false });
});

/** GET /events → 版本操作留痕（开通/变更/续费/状态流转）。 */
orgRoutes.get('/events', (c) => {
  const ctx = requireCtx(c);
  return c.json({ items: listOrgPlanEvents(ctx.org_id, 50) });
});

// ============================================================================
// 端云分工（edge）T01：恢复码与恢复申请（org_owner 域）
//   D3/D4 定稿（增量 PRD 第 8 章）：
//   - 恢复码：20 位分组、去混淆字母表、仅签发时返回一次明文、云端只存 rv；
//   - 恢复申请：成员提交 → org_owner 申请卡 → [签发恢复凭证]（30 分钟一次性）
//     → 同一申请内可 [重新签发]（旧凭证立即失效，成员无需重新提交申请）；
//   - 全程留痕（org_switch_events / recovery_tickets / recovery_audit）。
// ============================================================================

/** 恢复码字母表（与客户端 keystore.ts 完全一致：去 0/O/1/I/l）。 */
const RECOVERY_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

function generateRecoveryCodePlain(): string {
  const limit = 256 - (256 % RECOVERY_ALPHABET.length);
  const pick = (): string => {
    for (;;) {
      const byte = crypto.randomBytes(1)[0];
      if (byte < limit) return RECOVERY_ALPHABET[byte % RECOVERY_ALPHABET.length];
    }
  };
  const groups: string[] = [];
  for (let g = 0; g < 5; g += 1) {
    let part = '';
    for (let i = 0; i < 4; i += 1) part += pick();
    groups.push(part);
  }
  return groups.join('-');
}

function recordSwitchEvent(
  orgId: string,
  switchKey: string,
  before: number,
  after: number,
  actorUserId: string,
): void {
  getDb()
    .prepare(
      `INSERT INTO org_switch_events (org_id, switch_key, before_val, after_val, actor_user_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(orgId, switchKey, before, after, actorUserId, new Date().toISOString());
}

/** GET /edge/state → 数据安全区状态（绑定状态/当前 rv/票据 TTL 配置）。 */
orgRoutes.get('/edge/state', (c) => {
  const ctx = requireCtx(c);
  const org = getDb()
    .prepare('SELECT recovery_code_rv, masking_enabled, pure_local_chat FROM client_orgs WHERE id = ?')
    .get(ctx.org_id) as { recovery_code_rv: number; masking_enabled: number; pure_local_chat: number };
  const bindings = getDb()
    .prepare(
      `SELECT user_id, MAX(created_at) AS last_audit FROM recovery_audit WHERE org_id = ? GROUP BY user_id`,
    )
    .all(ctx.org_id) as Array<{ user_id: string; last_audit: string }>;
  return c.json({
    recoveryCodeRv: org.recovery_code_rv,
    recoveryCodeBound: org.recovery_code_rv > 0,
    maskingEnabled: org.masking_enabled === 1,
    pureLocalChat: org.pure_local_chat === 1,
    ticketTtlMinutes: recoveryTicketTtlMinutes(),
    auditByUser: bindings,
  });
});

/** POST /recovery-code → 生成或轮换组织恢复码（明文仅本次返回）。 */
orgRoutes.post('/recovery-code', async (c) => {
  const ctx = requireCtx(c);
  const user = currentUser(c);
  const body = (await c.req.json().catch(() => ({}))) as { rotate?: boolean };
  const current = getDb()
    .prepare('SELECT recovery_code_rv FROM client_orgs WHERE id = ?')
    .get(ctx.org_id) as { recovery_code_rv: number };
  if (!body.rotate && current.recovery_code_rv > 0) {
    return c.json({ error: '恢复码已存在；轮换请显式传 rotate=true（旧码将在全部设备确认后失效）' }, 409);
  }
  const nextRv = current.recovery_code_rv + 1;
  const code = generateRecoveryCodePlain();
  const now = new Date().toISOString();
  getDb()
    .prepare('UPDATE client_orgs SET recovery_code_rv = ?, updated_at = ? WHERE id = ?')
    .run(nextRv, now, ctx.org_id);
  recordSwitchEvent(ctx.org_id, 'recovery_code_rv', current.recovery_code_rv, nextRv, user.id);
  return c.json({
    ok: true,
    rv: nextRv,
    // ★ 明文恢复码仅此一次返回；云端不存（客户端存校验哈希于本地库头）
    recoveryCode: code,
    notice: '请把恢复码与凭证号一起线下告知成员；此码不会再次显示。',
  });
});

/** GET /recovery-requests → 恢复申请列表（org_owner 审批卡）。 */
orgRoutes.get('/recovery-requests', (c) => {
  const ctx = requireCtx(c);
  const rows = getDb()
    .prepare(
      `SELECT r.*, u.display_name AS user_display_name,
              (SELECT t.id FROM recovery_tickets t WHERE t.request_id = r.id AND t.revoked_at IS NULL ORDER BY t.created_at DESC LIMIT 1) AS active_ticket_id
       FROM recovery_requests r LEFT JOIN users u ON u.id = r.user_id
       WHERE r.org_id = ? ORDER BY r.created_at DESC LIMIT 100`,
    )
    .all(ctx.org_id);
  return c.json({ items: rows });
});

/** POST /recovery-requests → 成员提交恢复申请（member 本人；org_owner 域外的例外端点）。 */
orgRoutes.post('/recovery-requests', async (c) => {
  // 注：本路由挂在 orgRoutes（org_owner 中间件）下不适用于成员本人提交——
  // 成员侧提交走 /api/edge/recovery/request（edge.ts，authMiddleware）。
  // 此端点保留给 org_owner 代成员登记（线下场景）。
  const ctx = requireCtx(c);
  const body = (await c.req.json().catch(() => ({}))) as {
    userId?: string;
    deviceId?: string;
    deviceName?: string;
    note?: string;
  };
  if (!body.userId || !body.deviceId) return c.json({ error: '参数不完整' }, 400);
  const id = `rr_${crypto.randomBytes(12).toString('hex')}`;
  const now = new Date().toISOString();
  getDb()
    .prepare(
      `INSERT INTO recovery_requests (id, org_id, user_id, device_id, device_name, status, note, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
    )
    .run(id, ctx.org_id, body.userId, body.deviceId, body.deviceName ?? null, body.note ?? null, now, now);
  return c.json({ ok: true, requestId: id });
});

/** POST /recovery-requests/:id/issue → 签发凭证（30 分钟一次性；重签旧凭证立即失效）。 */
orgRoutes.post('/recovery-requests/:id/issue', (c) => {
  const ctx = requireCtx(c);
  const user = currentUser(c);
  const request = getDb()
    .prepare('SELECT * FROM recovery_requests WHERE id = ? AND org_id = ?')
    .get(c.req.param('id'), ctx.org_id) as
    | { id: string; user_id: string; device_id: string; status: string }
    | undefined;
  if (!request) return c.json({ error: '恢复申请不存在' }, 404);
  if (request.status === 'used') return c.json({ error: '该申请已完成恢复，无需再签发' }, 409);

  const { ticketId, expiresAt } = issueRecoveryTicket({
    orgId: ctx.org_id,
    targetUserId: request.user_id,
    deviceId: request.device_id,
    requestId: request.id,
    issuedBy: user.id,
  });
  const now = new Date().toISOString();
  getDb()
    .prepare("UPDATE recovery_requests SET status = 'issued', updated_at = ? WHERE id = ?")
    .run(now, request.id);
  return c.json({
    ok: true,
    ticketId,
    expiresAt,
    ttlMinutes: recoveryTicketTtlMinutes(),
    notice: `已签发恢复凭证：${ticketId.slice(0, 11)}…（${recoveryTicketTtlMinutes()} 分钟内有效、只能用一次）。请把凭证号和您的组织恢复码一起告诉这位成员，由他本人在自己电脑上输入。这次操作会被记录，该成员可以看到记录。`,
  });
});

/** GET /recovery-audit → 恢复留痕（org_owner 全见；管理审计）。 */
orgRoutes.get('/recovery-audit', (c) => {
  const ctx = requireCtx(c);
  const rows = getDb()
    .prepare(
      `SELECT a.*, u.display_name AS user_display_name FROM recovery_audit a
       LEFT JOIN users u ON u.id = a.user_id
       WHERE a.org_id = ? ORDER BY a.created_at DESC LIMIT 200`,
    )
    .all(ctx.org_id);
  return c.json({ items: rows });
});

/** GET /edge/switches + PUT /edge/switches → 组织开关（masking/pure_local_chat；T03 前端接管 UI）。 */
orgRoutes.get('/edge/switches', (c) => {
  const ctx = requireCtx(c);
  const row = getDb()
    .prepare('SELECT masking_enabled, pure_local_chat, recovery_code_rv FROM client_orgs WHERE id = ?')
    .get(ctx.org_id) as { masking_enabled: number; pure_local_chat: number; recovery_code_rv: number };
  return c.json({
    maskingEnabled: row.masking_enabled === 1,
    pureLocalChat: row.pure_local_chat === 1,
    recoveryCodeRv: row.recovery_code_rv,
  });
});

orgRoutes.put('/edge/switches', async (c) => {
  const ctx = requireCtx(c);
  const user = currentUser(c);
  const body = (await c.req.json().catch(() => ({}))) as {
    maskingEnabled?: boolean;
    pureLocalChat?: boolean;
  };
  const current = getDb()
    .prepare('SELECT masking_enabled, pure_local_chat FROM client_orgs WHERE id = ?')
    .get(ctx.org_id) as { masking_enabled: number; pure_local_chat: number };
  const now = new Date().toISOString();
  if (body.maskingEnabled !== undefined) {
    const after = body.maskingEnabled ? 1 : 0;
    if (after !== current.masking_enabled) {
      getDb().prepare('UPDATE client_orgs SET masking_enabled = ?, updated_at = ? WHERE id = ?').run(after, now, ctx.org_id);
      recordSwitchEvent(ctx.org_id, 'masking_enabled', current.masking_enabled, after, user.id);
    }
  }
  if (body.pureLocalChat !== undefined) {
    const after = body.pureLocalChat ? 1 : 0;
    if (after !== current.pure_local_chat) {
      getDb().prepare('UPDATE client_orgs SET pure_local_chat = ?, updated_at = ? WHERE id = ?').run(after, now, ctx.org_id);
      recordSwitchEvent(ctx.org_id, 'pure_local_chat', current.pure_local_chat, after, user.id);
    }
  }
  return c.json({ ok: true });
});
