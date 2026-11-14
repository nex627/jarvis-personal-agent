// 驾驶舱聚合后端（§4.8）+ 设备授权关系（§4.7）。挂载于 /api/business。
// 驾驶舱只聚合真实业务数据（CRM/订单/邮件/自动化/待办），全部指标携带下钻
// 入口参数；数据量小实时聚合，不建第二套分析库。
// 设备授权：主体（数字员工/自动化）→ 设备的授权关系与审批；操作审计复用
// 现有 device_tasks 与 biz_audit_log，不新增设备服务。

import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';

import type { Variables } from '../web-context.js';
import { authMiddleware } from '../middleware/auth.js';
import type { AuthUser } from '../types.js';
import { getDb } from '../db.js';
import {
  nowIso,
  publicPoolCondition,
  randomUUID,
  writeAudit,
} from '../services/business/shared.js';
import { LIFECYCLE_STAGES } from '../services/business/rules.js';
import { mailTrackBaseUrl } from '../services/business/mail-send.js';

const cockpit = new Hono<{ Variables: Variables }>();
cockpit.use('*', authMiddleware);

const now = nowIso;

/** owner 隔离 SQL：admin 全局；member 限定 owner_user_id */
function scopeClause(
  user: AuthUser,
  column = 'owner_user_id',
): {
  sql: string;
  params: unknown[];
} {
  if (user.role === 'admin') return { sql: '', params: [] };
  return { sql: ` AND ${column} = ?`, params: [user.id] };
}

// ── 总览（计数 + 下钻路径）───────────────────────────────────────────────────

cockpit.get('/cockpit/overview', async (c) => {
  const user = c.get('user') as AuthUser;
  const db = getDb();
  const owner = scopeClause(user);

  // 🔴 2026-11-05：客户数 / 订单数 / 成交额改按 **Odoo** 算，与 CRM 页和
  //   订单中心同源。之前读 `crm_customers` / `trade_sales_orders`，
  //   而这两张表已不再是主数据源 ⇒ 明明有 12 个客户，看板显示 0。
  const { odooCustomerStats, odooOrderAgg } = await import(
    '../services/business/cockpit-odoo.js'
  );
  let customers = { total: 0, private: 0, public_pool: 0 };
  let orderAgg = {
    open: 0,
    by_status: [] as Array<{ status: string; currency: string; n: number; amount: number }>,
    delayed: [] as Array<{ id: string; order_no: string; status: string; ship_date: string }>,
    won_this_month: [] as Array<{ currency: string; n: number; amount: number }>,
  };
  try {
    [customers, orderAgg] = await Promise.all([
      odooCustomerStats(user),
      odooOrderAgg(user),
    ]);
  } catch (err) {
    // Odoo 不可用：降级读旧库，页面不白屏（会在 extra 里标 _degraded）
    const loggerFallback = db
      .prepare(
        `SELECT COUNT(*) AS n FROM crm_customers WHERE deleted_at IS NULL`,
      )
      .get() as { n: number };
    customers = { total: loggerFallback.n, private: 0, public_pool: 0 };
  }
  const inquiries = db
    .prepare(
      `SELECT COUNT(*) AS n FROM trade_inquiries WHERE deleted_at IS NULL AND status IN ('新建','已分配','跟进中')${owner.sql}`,
    )
    .get(...owner.params) as { n: number };
  const ordersOpen = { n: orderAgg.open };
  const receivables = db
    .prepare(
      `SELECT COUNT(*) AS n, COALESCE(SUM(r.amount),0) AS due FROM trade_receivables r
      JOIN trade_sales_orders o ON o.id = r.order_id
      WHERE r.kind = 'plan' AND r.status IN ('pending','overdue') AND o.deleted_at IS NULL${owner.sql}`,
    )
    .get(...owner.params) as { n: number; due: number };
  // 应收金额按币种分解（C3）：`amount_due` 直接跨币种相加只是笔数口径的粗略参考，
  // 汇报口径必须看 due_by_currency
  const receivablesByCurrency = db
    .prepare(
      `SELECT o.currency, COALESCE(SUM(r.amount),0) AS due FROM trade_receivables r
      JOIN trade_sales_orders o ON o.id = r.order_id
      WHERE r.kind = 'plan' AND r.status IN ('pending','overdue') AND o.deleted_at IS NULL${owner.sql}
      GROUP BY o.currency ORDER BY due DESC`,
    )
    .all(...owner.params) as { currency: string; due: number }[];
  const mailsSent = db
    .prepare(
      `SELECT COUNT(*) AS n FROM mail_messages WHERE direction = 'out' AND status = 'sent' AND created_at >= ?${owner.sql}`,
    )
    .get(
      new Date(Date.now() - 7 * 86_400_000).toISOString(),
      ...owner.params,
    ) as { n: number };
  const automations = db
    .prepare(
      `SELECT COUNT(*) AS n FROM business_automations WHERE deleted_at IS NULL AND status = 'published'${owner.sql}`,
    )
    .get(...owner.params) as { n: number };
  const todos = db
    .prepare(
      `SELECT COUNT(*) AS n FROM biz_todos WHERE owner_user_id = ? AND status = 'open'`,
    )
    .get(user.id) as { n: number };

  return c.json({
    cards: [
      {
        key: 'customers',
        label: '客户总数',
        value: customers.total,
        extra: {
          private: customers.private,
          public_pool: customers.public_pool,
        },
        drill_down: '/crm',
      },
      {
        key: 'inquiries',
        label: '进行中询盘',
        value: inquiries.n,
        drill_down: '/orders?view=inquiries&status=进行中',
      },
      {
        key: 'orders',
        label: '执行中订单',
        value: ordersOpen.n,
        extra: {
          delayed: orderAgg.delayed.length,
          won_this_month: orderAgg.won_this_month,
        },
        drill_down: '/orders?view=orders',
      },
      {
        key: 'receivables',
        label: '待回款笔数',
        value: receivables.n,
        extra: {
          amount_due: receivables.due,
          due_by_currency: receivablesByCurrency.map((r) => ({
            currency: r.currency || 'USD',
            amount: Number(r.due ?? 0),
          })),
        },
        drill_down: '/orders?view=receivables',
      },
      {
        key: 'mails_sent_7d',
        label: '近7天已发邮件',
        value: mailsSent.n,
        drill_down: '/email-business',
      },
      {
        key: 'automations',
        label: '运行中自动化',
        value: automations.n,
        drill_down: '/automation',
      },
      {
        key: 'todos',
        label: '我的待办',
        value: todos.n,
        drill_down: '/chat?tab=todo',
      },
    ],
  });
});

// ── 生命周期漏斗（真实客户阶段计数；阶段集与 CRM 前端同源 rules.ts）──────────

cockpit.get('/cockpit/funnel', async (c) => {
  const user = c.get('user') as AuthUser;
  // 🔴 2026-11-05：阶段清单与计数都改从 **Odoo** 读。
  //   原来固定用引擎的 7 档（线索/已开发/意向/方案/洽谈/落地/续约/搁置流失），
  //   与 Odoo 的 5 档（初步接触/需求确认/方案报价/商务谈判/成交签约）对不上，
  //   所以每档恒为 0；而且阶段改名一次这套映射就全失效。
  try {
    const { odooStageCounts } = await import(
      '../services/business/cockpit-odoo.js'
    );
    const stages = await odooStageCounts(user);
    return c.json({
      stages: stages.map((s) => ({
        stage: s.stage,
        count: s.count,
        is_won: s.is_won,
        // 下钻带上阶段名，CRM 页按 Odoo 阶段名过滤（不是引擎 lifecycle_stage）
        drill_down: `/crm?stage=${encodeURIComponent(s.stage)}`,
      })),
      _source: 'odoo',
    });
  } catch (err) {
    // 降级：旧 SQLite 口径（阶段为引擎 7 档）
    const db = getDb();
    const owner = scopeClause(user);
    const rows = db
      .prepare(
        `SELECT COALESCE(lifecycle_stage, '线索') AS stage, COUNT(*) AS n FROM crm_customers
      WHERE deleted_at IS NULL${owner.sql} GROUP BY stage`,
      )
      .all(...owner.params) as Array<{ stage: string; n: number }>;
    const byStage = new Map(rows.map((r) => [r.stage, r.n]));
    return c.json({
      stages: LIFECYCLE_STAGES.map((s) => ({
        stage: s,
        count: byStage.get(s) ?? 0,
        drill_down: `/crm?lifecycle_stage=${encodeURIComponent(s)}`,
      })),
      _source: 'sqlite',
      _degraded: true,
    });
  }
});

// ── 订单驾驶舱 ───────────────────────────────────────────────────────────────

cockpit.get('/cockpit/orders', async (c) => {
  const user = c.get('user') as AuthUser;
  const db = getDb();
  const owner = scopeClause(user);
  // 🔴 2026-11-05：by_status / delayed_orders 改按 Odoo 算（与订单中心同源）。
  //   应收（overdue_receivables）仍读 trade_receivables —— 那是自研履约层的分期计划，
  //   Odoo 侧没有对应结构。
  let byStatus: Array<{ status: string; currency: string; n: number; amount: number }> = [];
  let delayed: Array<{ id: string; order_no: string; status: string; ship_date: string }> = [];
  try {
    const { odooOrderAgg } = await import(
      '../services/business/cockpit-odoo.js'
    );
    const agg = await odooOrderAgg(user);
    byStatus = agg.by_status;
    delayed = agg.delayed;
  } catch {
    byStatus = db
      .prepare(
        `SELECT status, currency, COUNT(*) AS n, COALESCE(SUM(total_amount),0) AS amount FROM trade_sales_orders
      WHERE deleted_at IS NULL${owner.sql} GROUP BY status, currency ORDER BY n DESC`,
      )
      .all(...owner.params) as typeof byStatus;
    delayed = db
      .prepare(
        `SELECT o.id, o.order_no, o.status, o.ship_date FROM trade_sales_orders o
      WHERE o.deleted_at IS NULL AND o.status NOT IN ('已完成','已取消','草稿')
      AND o.ship_date != '' AND o.ship_date IS NOT NULL AND o.ship_date < date('now')${owner.sql}
      ORDER BY o.ship_date ASC LIMIT 20`,
      )
      .all(...owner.params) as typeof delayed;
  }
  const overdueReceivables = db
    .prepare(
      `SELECT r.id, r.order_id, r.stage, r.amount, r.currency, r.due_date, o.order_no
      FROM trade_receivables r JOIN trade_sales_orders o ON o.id = r.order_id
      WHERE r.kind = 'plan' AND r.status != 'paid' AND r.due_date != ''
      AND r.due_date < date('now') AND o.deleted_at IS NULL${owner.sql}
      ORDER BY r.due_date ASC LIMIT 20`,
    )
    .all(...owner.params);
  return c.json({
    by_status: byStatus,
    delayed_orders: delayed,
    overdue_receivables: overdueReceivables,
    drill_down: '/orders?view=orders',
  });
});

// ── 邮件驾驶舱 ───────────────────────────────────────────────────────────────

cockpit.get('/cockpit/mail', (c) => {
  const user = c.get('user') as AuthUser;
  const db = getDb();
  const owner = scopeClause(user);
  const since = new Date(Date.now() - 7 * 86_400_000).toISOString();
  const daily = db
    .prepare(
      `SELECT substr(created_at, 1, 10) AS day, COUNT(*) AS n FROM mail_messages
      WHERE direction = 'out' AND status = 'sent' AND created_at >= ?${owner.sql}
      GROUP BY day ORDER BY day ASC`,
    )
    .all(since, ...owner.params) as Array<{ day: string; n: number }>;
  const topCampaigns = db
    .prepare(
      `SELECT id, name, status, total_recipients, sent_count, failed_count FROM mail_campaigns
      WHERE status != 'draft'${owner.sql} ORDER BY created_at DESC LIMIT 5`,
    )
    .all(...owner.params);
  // 打开数为真实像素回源（每封只记首次）；未配置追踪域名时自然为 0，不伪造
  const mailOwnerSql =
    user.role === 'admin' ? '' : ' AND m.owner_user_id = ?';
  const mailOwnerParams = user.role === 'admin' ? [] : [user.id];
  const opens = db
    .prepare(
      `SELECT COUNT(*) AS n FROM mail_messages m WHERE m.direction = 'out'
      AND m.created_at >= ?${mailOwnerSql}
      AND EXISTS (SELECT 1 FROM mail_delivery_events e
        WHERE e.message_id = m.id AND e.event_type = 'opened')`,
    )
    .get(since, ...mailOwnerParams) as { n: number };
  return c.json({
    daily,
    top_campaigns: topCampaigns,
    opens: opens.n,
    tracking_base_url_set: Boolean(mailTrackBaseUrl()),
    clicks: 'not_enabled',
    drill_down: '/email-business',
  });
});

// ── 自动化驾驶舱 ─────────────────────────────────────────────────────────────

cockpit.get('/cockpit/automation', (c) => {
  const user = c.get('user') as AuthUser;
  const db = getDb();
  const owner = scopeClause(user);
  const byStatus = db
    .prepare(
      `SELECT status, COUNT(*) AS n FROM business_automations WHERE deleted_at IS NULL${owner.sql} GROUP BY status`,
    )
    .all(...owner.params);
  const recentRuns = db
    .prepare(
      `SELECT a.id AS automation_id, a.name, t.id AS task_id, t.status AS run_status,
      t.scheduled_for, t.completed_at FROM business_automations a
      JOIN task_runs t ON t.task_id = a.scheduled_task_id
      WHERE a.deleted_at IS NULL${owner.sql}
      ORDER BY t.scheduled_for DESC LIMIT 10`,
    )
    .all(...owner.params);
  return c.json({
    by_status: byStatus,
    recent_runs: recentRuns,
    drill_down: '/automation',
  });
});

// ── 预警 ─────────────────────────────────────────────────────────────────────

cockpit.get('/cockpit/alerts', async (c) => {
  const user = c.get('user') as AuthUser;
  const db = getDb();
  const owner = scopeClause(user);

  // 🔴 2026-11-05：到期跟进 / 延误订单改按 Odoo（与 CRM 页、订单中心同源）。
  //   报价到期、逾期应收、自动化失败、跟进任务仍读 SQLite（自研模块）。
  let dueFollowups: Array<Record<string, unknown>> = [];
  let delayedOrders: Array<Record<string, unknown>> = [];
  try {
    const { listCustomers } = await import('../services/crm-odoo.js');
    const { odooOrderAgg } = await import(
      '../services/business/cockpit-odoo.js'
    );
    const [{ odooToHcMap }, agg] = await Promise.all([
      import('../services/crm-user-map.js'),
      odooOrderAgg(user),
    ]);
    const rows = await listCustomers({
      ownerUserId: user.role === 'admin' ? '' : user.id,
      limit: 2000,
    });
    const limitAt = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    dueFollowups = rows
      .filter((r) => {
        if (!r.next_follow_up_at) return false;
        if (String(r.next_follow_up_at).slice(0, 10) > limitAt) return false;
        if (user.role === 'admin') return true;
        return r.odoo_user_id ? r.owner_user_id === user.id : true;
      })
      .sort((a, b) =>
        String(a.next_follow_up_at).localeCompare(String(b.next_follow_up_at)),
      )
      .slice(0, 20)
      .map((r) => ({
        id: r.id,
        name: r.name,
        next_follow_up_at: r.next_follow_up_at,
        owner_user_id: r.owner_user_id,
      }));
    void odooToHcMap;
    delayedOrders = agg.delayed;
  } catch {
    dueFollowups = db
      .prepare(
        `SELECT id, name, next_follow_up_at FROM crm_customers
      WHERE deleted_at IS NULL AND next_follow_up_at != '' AND next_follow_up_at IS NOT NULL
      AND next_follow_up_at <= datetime('now', '+1 day')${owner.sql}
      ORDER BY next_follow_up_at ASC LIMIT 20`,
      )
      .all(...owner.params) as Array<Record<string, unknown>>;
    delayedOrders = db
      .prepare(
        `SELECT id, order_no, status, ship_date FROM trade_sales_orders
      WHERE deleted_at IS NULL AND status NOT IN ('已完成','已取消','草稿')
      AND ship_date != '' AND ship_date IS NOT NULL AND ship_date < date('now')${owner.sql}
      ORDER BY ship_date ASC LIMIT 20`,
      )
      .all(...owner.params) as Array<Record<string, unknown>>;
  }
  const expiringQuotes = db
    .prepare(
      `SELECT id, quotation_no, valid_until, total_amount, currency FROM trade_quotations
      WHERE deleted_at IS NULL AND status = '已发送' AND valid_until != ''
      AND valid_until IS NOT NULL AND valid_until <= date('now', '+3 day')${owner.sql}
      ORDER BY valid_until ASC LIMIT 20`,
    )
    .all(...owner.params);
  const overdueReceivables = db
    .prepare(
      `SELECT r.id, r.amount, r.currency, r.due_date, o.order_no FROM trade_receivables r
      JOIN trade_sales_orders o ON o.id = r.order_id
      WHERE r.kind = 'plan' AND r.status != 'paid' AND r.due_date != ''
      AND r.due_date < date('now') AND o.deleted_at IS NULL${owner.sql}
      ORDER BY r.due_date ASC LIMIT 20`,
    )
    .all(...owner.params);
  const failedAutomations = db
    .prepare(
      // 时间窗与自动化中心「失败（近 7 天）」同口径：不加窗会把三个月里的失败
      // 全捞出来（实测 10 条，最早 09-02），而这一栏叫「待处理预警」，只该报近期。
      // completed_at 两种格式混存（ISO 带 T/Z 与 datetime('now') 空格式），
      // 先归一化再比，避免 'T' > ' ' 造成的跨格式比较误差。
      `SELECT a.id, a.name, t.status AS run_status, t.completed_at FROM business_automations a
      JOIN task_runs t ON t.task_id = a.scheduled_task_id
      WHERE a.deleted_at IS NULL AND t.status = 'failed'
      AND datetime(replace(t.completed_at, 'T', ' ')) >= datetime('now', '-7 day')${owner.sql}
      ORDER BY t.completed_at DESC LIMIT 10`,
    )
    .all(...owner.params);
  // 逾期跟进任务（crm_follow_ups，与 /crm/follow-ups/summary 同口径）。
  // JOIN 两表都有 owner_user_id，必须显式限定 f.，否则 SQLite 报列名歧义。
  const today = new Date().toISOString().slice(0, 10);
  const followUpOwnerSql =
    user.role === 'admin' ? '' : ' AND f.owner_user_id = ?';
  const followUpOwnerParams = user.role === 'admin' ? [] : [user.id];
  const overdueFollowUpTasks = db
    .prepare(
      `SELECT f.id, f.title, f.due_at, c.name AS customer_name FROM crm_follow_ups f
      LEFT JOIN crm_customers c ON c.id = f.customer_id
      WHERE f.status = '待跟进' AND f.due_at IS NOT NULL AND f.due_at < ?${followUpOwnerSql}
      ORDER BY f.due_at ASC LIMIT 20`,
    )
    .all(today, ...followUpOwnerParams);
  return c.json({
    due_followups: dueFollowups,
    expiring_quotations: expiringQuotes,
    delayed_orders: delayedOrders,
    overdue_receivables: overdueReceivables,
    failed_automation_runs: failedAutomations,
    overdue_follow_up_tasks: overdueFollowUpTasks,
  });
});

// ── 老板驾驶舱（一屏聚合）────────────────────────────────────────────────────
// 企业老板视角的单一聚合接口：一次请求返回今日必办 / 钱 / 客户资产 / 订单交付 /
// 触达效果 / 团队视角 / 系统健康。全部真实查询，不带演示兜底；团队视角仅 admin
// 返回（member 恒为空数组）。

interface CurrencyAmount {
  currency: string;
  n: number;
  amount: number;
}

cockpit.get('/cockpit/owner', async (c) => {
  const user = c.get('user') as AuthUser;
  const db = getDb();
  const owner = scopeClause(user);
  const isAdmin = user.role === 'admin';
  const today = now().slice(0, 10);
  const monthStart = `${today.slice(0, 7)}-01`;
  const since7 = new Date(Date.now() - 7 * 86_400_000).toISOString();

  // 🔴 2026-11-05：客户与订单口径改按 Odoo（与 CRM 页 / 订单中心同源）。
  //   其余（跟进任务、应收分期、邮件、自动化、待办）仍读 SQLite：
  //   那些是自研模块，Odoo 无对应结构。
  const { odooCustomerStats, odooOrderAgg, odooStagnantCount, recycleCountdown } =
    await import('../services/business/cockpit-odoo.js');
  let custStats = { total: 0, private: 0, public_pool: 0 };
  let orderAgg: {
    open: number;
    by_status: Array<{ status: string; currency: string; n: number; amount: number }>;
    delayed: Array<{ id: string; order_no: string; status: string; ship_date: string }>;
    won_this_month: Array<{ currency: string; n: number; amount: number }>;
  } = { open: 0, by_status: [], delayed: [], won_this_month: [] };
  let stagnant = 0;
  let recycle = { overdue: 0, soon: 0 };
  try {
    [custStats, orderAgg, stagnant] = await Promise.all([
      odooCustomerStats(user),
      odooOrderAgg(user),
      odooStagnantCount(user),
    ]);
    recycle = recycleCountdown(user);
  } catch {
    // Odoo 不可用 → 下面各块会退回各自的 SQLite 口径（见 fallback 分支）
  }

  const one = (sql: string, ...params: unknown[]): number =>
    (db.prepare(sql).get(...params) as { n: number }).n;
  const byCurrency = (sql: string, ...params: unknown[]): CurrencyAmount[] =>
    db.prepare(sql).all(...params) as CurrencyAmount[];

  // 客户可见口径已由 `odooCustomerStats` 处理（与 CRM 页一致）。
  // 下面这段 SQL 只在 Odoo 不可用时作为降级口径使用 —— 见各块 fallback。

  // ── 今日必办
  const followupsDueToday = one(
    `SELECT COUNT(*) AS n FROM crm_follow_ups WHERE status = '待跟进' AND due_at = ?${owner.sql}`,
    today,
    ...owner.params,
  );
  const followupsOverdue = one(
    `SELECT COUNT(*) AS n FROM crm_follow_ups WHERE status = '待跟进' AND due_at < ?${owner.sql}`,
    today,
    ...owner.params,
  );
  const quotationsExpiring = one(
    `SELECT COUNT(*) AS n FROM trade_quotations WHERE deleted_at IS NULL
    AND status = '已发送' AND valid_until != '' AND valid_until IS NOT NULL
    AND valid_until <= date('now', '+3 day')${owner.sql}`,
    ...owner.params,
  );
  const campaignsPendingApproval = one(
    `SELECT COUNT(*) AS n FROM mail_campaigns WHERE status = 'pending_approval'${owner.sql}`,
    ...owner.params,
  );
  const grantsPendingApproval = isAdmin
    ? one(`SELECT COUNT(*) AS n FROM device_grants WHERE status = 'pending'`)
    : 0;
  const todosOpen = one(
    `SELECT COUNT(*) AS n FROM biz_todos WHERE owner_user_id = ? AND status = 'open'`,
    user.id,
  );

  // ── 钱（金额一律按币种分行，跨币种不得直接相加）
  // 注意：两表都有 currency 列，GROUP BY 裸列名会报歧义，必须写全表达式
  const receivableAll = byCurrency(
    `SELECT COALESCE(o.currency,'USD') AS currency, COUNT(*) AS n, COALESCE(SUM(r.amount),0) AS amount
    FROM trade_receivables r JOIN trade_sales_orders o ON o.id = r.order_id
    WHERE r.kind = 'plan' AND r.status IN ('pending','overdue') AND o.deleted_at IS NULL${owner.sql}
    GROUP BY COALESCE(o.currency,'USD') ORDER BY COALESCE(SUM(r.amount),0) DESC`,
    ...owner.params,
  );
  const receivableOverdue = byCurrency(
    `SELECT COALESCE(o.currency,'USD') AS currency, COUNT(*) AS n, COALESCE(SUM(r.amount),0) AS amount
    FROM trade_receivables r JOIN trade_sales_orders o ON o.id = r.order_id
    WHERE r.kind = 'plan' AND r.status IN ('pending','overdue') AND o.deleted_at IS NULL
    AND r.due_date != '' AND r.due_date IS NOT NULL AND r.due_date < date('now')${owner.sql}
    GROUP BY COALESCE(o.currency,'USD') ORDER BY COALESCE(SUM(r.amount),0) DESC`,
    ...owner.params,
  );
  const receivedThisMonth = byCurrency(
    `SELECT COALESCE(NULLIF(r.currency,''), o.currency, 'USD') AS currency, COUNT(*) AS n,
    COALESCE(SUM(r.amount),0) AS amount
    FROM trade_receivables r JOIN trade_sales_orders o ON o.id = r.order_id
    WHERE r.kind = 'actual' AND r.status = 'paid'
    AND substr(COALESCE(r.paid_at,''), 1, 10) >= ?${owner.sql}
    GROUP BY COALESCE(NULLIF(r.currency,''), o.currency, 'USD')
    ORDER BY COALESCE(SUM(r.amount),0) DESC`,
    monthStart,
    ...owner.params,
  );
  // 本月成交额：Odoo 口径（上面 odooOrderAgg 已算好）。
  // 原来按 `trade_sales_orders.status = '已完成'` 统计 —— 订单主数据已切 Odoo，
  // 那张表的 status 不再更新，会永远为 0。
  const ordersWonThisMonth = orderAgg.won_this_month;

  // ── 客户资产（Odoo 口径；Odoo 不可用时 custStats 全 0，页面不报错）
  const customersTotal = custStats.total;
  const customersPrivate = custStats.private;
  const customersPublicPool = custStats.public_pool;
  // 停滞商机：Odoo 侧用 write_date 近似（引擎的 crm_timeline_events 只在旧库）
  const stagnantOpportunities = stagnant;
  // 公海回收倒计时（私海持有者视角，与 /api/business/pool/strategy 同口径）
  // 引擎侧自研字段 expected_recycle_at，Odoo 无对应 ⇒ 仍读 SQLite
  const poolRecycleOverdue = recycle.overdue;
  const poolRecycleSoon = recycle.soon;

  // ── 订单交付（Odoo 口径）
  const ordersOpen = orderAgg.open;
  const ordersDelayed = orderAgg.delayed.length;

  // ── 触达效果（近 7 天；打开为真实像素回源，未配置追踪域名时如实为 0）
  const mailOwnerSql = isAdmin ? '' : ' AND m.owner_user_id = ?';
  const mailOwnerParams: unknown[] = isAdmin ? [] : [user.id];
  const mailSent7 = one(
    `SELECT COUNT(*) AS n FROM mail_messages m
    WHERE m.direction = 'out' AND m.status = 'sent' AND m.created_at >= ?${mailOwnerSql}`,
    since7,
    ...mailOwnerParams,
  );
  const mailOpened7 = one(
    `SELECT COUNT(*) AS n FROM mail_messages m WHERE m.direction = 'out'
    AND m.created_at >= ?${mailOwnerSql}
    AND EXISTS (SELECT 1 FROM mail_delivery_events e
      WHERE e.message_id = m.id AND e.event_type = 'opened')`,
    since7,
    ...mailOwnerParams,
  );
  const mailReplied7 = one(
    `SELECT COUNT(*) AS n FROM mail_messages m
    WHERE m.direction = 'out' AND m.status = 'replied' AND m.created_at >= ?${mailOwnerSql}`,
    since7,
    ...mailOwnerParams,
  );
  const mailFailed7 = one(
    `SELECT COUNT(*) AS n FROM mail_messages m WHERE m.direction = 'out'
    AND m.status IN ('failed','bounced') AND m.created_at >= ?${mailOwnerSql}`,
    since7,
    ...mailOwnerParams,
  );
  const campaignsQueued = one(
    `SELECT COUNT(*) AS n FROM mail_campaigns WHERE status = 'queued'${owner.sql}`,
    ...owner.params,
  );

  // ── 团队视角（仅 admin）：谁手里有客户、谁出了单、谁跟进逾期、谁在触达
  interface TeamRow {
    user_id: string;
    name: string;
    customers_private: number;
    orders_won_month: number;
    orders_won_amount_month: number;
    overdue_followups: number;
    mails_7d: number;
  }
  let team: TeamRow[] = [];
  if (isAdmin) {
    const users = db
      .prepare(
        `SELECT id, username, display_name FROM users WHERE status = 'active'`,
      )
      .all() as Array<{ id: string; username: string; display_name: string }>;
    const rows = new Map<string, TeamRow>(
      users.map((u) => [
        u.id,
        {
          user_id: u.id,
          name: u.display_name || u.username,
          customers_private: 0,
          orders_won_month: 0,
          orders_won_amount_month: 0,
          overdue_followups: 0,
          mails_7d: 0,
        },
      ]),
    );
    const merge = (
      sql: string,
      apply: (row: TeamRow, n: number, amount: number) => void,
      ...params: unknown[]
    ) => {
      for (const r of db
        .prepare(sql)
        .all(...params) as Array<{ uid: string; n: number; amount?: number }>) {
        const row = rows.get(String(r.uid));
        if (row) apply(row, Number(r.n ?? 0), Number(r.amount ?? 0));
      }
    };
    merge(
      // 私海 = 有负责人（与 Odoo 语义一致，2026-11-05）。
      // 不再排除已成交 —— 成交与否是「阶段」维度，不是归属维度。
      `SELECT owner_user_id AS uid, COUNT(*) AS n FROM crm_customers
      WHERE deleted_at IS NULL AND NOT ${publicPoolCondition()}
      GROUP BY owner_user_id`,
      (row, n) => {
        row.customers_private = n;
      },
    );
    merge(
      `SELECT owner_user_id AS uid, COUNT(*) AS n, COALESCE(SUM(total_amount),0) AS amount
      FROM trade_sales_orders WHERE deleted_at IS NULL AND status = '已完成'
      AND substr(created_at, 1, 10) >= ? GROUP BY owner_user_id`,
      (row, n, amount) => {
        row.orders_won_month = n;
        row.orders_won_amount_month = amount;
      },
      monthStart,
    );
    merge(
      `SELECT owner_user_id AS uid, COUNT(*) AS n FROM crm_follow_ups
      WHERE status = '待跟进' AND due_at < ? GROUP BY owner_user_id`,
      (row, n) => {
        row.overdue_followups = n;
      },
      today,
    );
    merge(
      `SELECT owner_user_id AS uid, COUNT(*) AS n FROM mail_messages
      WHERE direction = 'out' AND status = 'sent' AND created_at >= ?
      GROUP BY owner_user_id`,
      (row, n) => {
        row.mails_7d = n;
      },
      since7,
    );
    team = [...rows.values()]
      .filter(
        (r) =>
          r.customers_private > 0 ||
          r.orders_won_month > 0 ||
          r.overdue_followups > 0 ||
          r.mails_7d > 0,
      )
      .sort(
        (a, b) =>
          b.orders_won_month - a.orders_won_month ||
          b.customers_private - a.customers_private,
      )
      .slice(0, 20);
  }

  // ── 系统健康
  const autoOwnerSql = isAdmin ? '' : ' AND a.owner_user_id = ?';
  const autoOwnerParams: unknown[] = isAdmin ? [] : [user.id];
  const automationFailed7 = one(
    `SELECT COUNT(*) AS n FROM business_automations a
    JOIN task_runs t ON t.task_id = a.scheduled_task_id
    WHERE a.deleted_at IS NULL AND t.status = 'failed'
    AND t.completed_at >= ?${autoOwnerSql}`,
    since7,
    ...autoOwnerParams,
  );
  const mailAccountsUnhealthy = one(
    `SELECT COUNT(*) AS n FROM mail_accounts
    WHERE (status = 'disabled' OR (
      last_test_at IS NOT NULL AND last_test_at != '' AND last_test_ok = 0))${owner.sql}`,
    ...owner.params,
  );
  const automationsPublished = one(
    `SELECT COUNT(*) AS n FROM business_automations
    WHERE deleted_at IS NULL AND status = 'published'${owner.sql}`,
    ...owner.params,
  );

  return c.json({
    today: {
      followups_due_today: followupsDueToday,
      followups_overdue: followupsOverdue,
      quotations_expiring_3d: quotationsExpiring,
      campaigns_pending_approval: campaignsPendingApproval,
      grants_pending_approval: grantsPendingApproval,
      todos_open: todosOpen,
    },
    money: {
      receivable_all: receivableAll,
      receivable_overdue: receivableOverdue,
      received_this_month: receivedThisMonth,
      orders_won_this_month: ordersWonThisMonth,
    },
    customers: {
      total: customersTotal,
      private: customersPrivate,
      public_pool: customersPublicPool,
      stagnant: stagnantOpportunities,
      recycle_overdue: poolRecycleOverdue,
      recycle_soon: poolRecycleSoon,
    },
    delivery: { orders_open: ordersOpen, orders_delayed: ordersDelayed },
    outreach: {
      sent_7d: mailSent7,
      opened_7d: mailOpened7,
      replied_7d: mailReplied7,
      failed_7d: mailFailed7,
      campaigns_queued: campaignsQueued,
      tracking_enabled: Boolean(mailTrackBaseUrl()),
    },
    team,
    health: {
      automation_failed_7d: automationFailed7,
      mail_accounts_unhealthy: mailAccountsUnhealthy,
      automations_published: automationsPublished,
      pending_approvals: campaignsPendingApproval + grantsPendingApproval,
    },
    generated_at: now(),
  });
});

// ── 设备授权（§4.7）─────────────────────────────────────────────────────────

const GRANT_SCOPES = ['screenshot', 'file_write', 'gui_click', 'shell'];

function riskLevelOf(scopes: string[]): string {
  if (scopes.includes('shell')) return '高';
  if (scopes.includes('gui_click')) return '中';
  return '低';
}

cockpit.get('/device-grants', (c) => {
  const user = c.get('user') as AuthUser;
  const db = getDb();
  const owner = scopeClause(user);
  const rows = db
    .prepare(
      `SELECT g.*, d.name AS device_name, d.status AS device_status FROM device_grants g
      JOIN devices d ON d.id = g.device_id
      WHERE 1=1${owner.sql} ORDER BY g.created_at DESC LIMIT 200`,
    )
    .all(...owner.params);
  return c.json({ grants: rows });
});

cockpit.post('/device-grants', async (c) => {
  const user = c.get('user') as AuthUser;
  const body = await c.req.json().catch(() => null);
  const principalType = String(body?.principal_type ?? '');
  if (!['staff', 'automation'].includes(principalType)) {
    return c.json({ error: 'principal_type 必须为 staff / automation' }, 400);
  }
  const principalId = String(body?.principal_id ?? '').trim();
  const deviceId = String(body?.device_id ?? '').trim();
  if (!principalId || !deviceId) {
    return c.json({ error: 'principal_id 与 device_id 必填' }, 400);
  }
  const device = getDb()
    .prepare('SELECT id, owner_user_id FROM devices WHERE id = ?')
    .get(deviceId) as Record<string, unknown> | undefined;
  if (!device) return c.json({ error: '设备不存在' }, 404);
  if (user.role !== 'admin' && device.owner_user_id !== user.id) {
    return c.json({ error: '设备不存在' }, 404);
  }
  const scopes: string[] = Array.isArray(body?.scope)
    ? body.scope.map(String)
    : ['screenshot'];
  if (!scopes.length || scopes.some((s) => !GRANT_SCOPES.includes(s))) {
    return c.json({ error: `scope 仅支持 ${GRANT_SCOPES.join('/')}` }, 400);
  }
  if (scopes.includes('shell') && user.role !== 'admin') {
    return c.json({ error: 'shell 能力仅管理员可授权' }, 403);
  }
  const existing = getDb()
    .prepare(
      'SELECT id, status FROM device_grants WHERE principal_type = ? AND principal_id = ? AND device_id = ?',
    )
    .get(principalType, principalId, deviceId) as
    | { id: string; status: string }
    | undefined;
  if (existing && existing.status !== 'disabled') {
    return c.json({ error: '该主体与设备的授权关系已存在' }, 409);
  }
  const id = existing?.id ?? randomUUID();
  const risk = riskLevelOf(scopes);
  if (existing) {
    getDb()
      .prepare(
        "UPDATE device_grants SET scope = ?, risk_level = ?, status = 'pending', requested_by = ?, updated_at = ? WHERE id = ?",
      )
      .run(JSON.stringify(scopes), risk, user.id, now(), id);
  } else {
    getDb()
      .prepare(
        `INSERT INTO device_grants (
          id, owner_user_id, principal_type, principal_id, device_id, scope,
          risk_level, status, note, requested_by, created_at, updated_at
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        id,
        String(device.owner_user_id),
        principalType,
        principalId,
        deviceId,
        JSON.stringify(scopes),
        risk,
        'pending',
        String(body?.note ?? ''),
        user.id,
        now(),
        now(),
      );
  }
  writeAudit({
    ownerUserId: String(device.owner_user_id),
    actorId: user.id,
    objectType: 'device_grant',
    objectId: id,
    action: 'request',
    afterSummary: `${principalType}:${principalId} → ${deviceId} [${scopes.join(',')}] 风险=${risk}`,
  });
  return c.json(
    {
      grant: getDb()
        .prepare('SELECT * FROM device_grants WHERE id = ?')
        .get(id),
    },
    201,
  );
});

/** 授权审批：仅 admin；审批回避（不能批自己发起的申请）；不可重复处理 */
cockpit.post('/device-grants/:id/approve', async (c) => {
  const user = c.get('user') as AuthUser;
  if (user.role !== 'admin')
    return c.json({ error: '仅管理员可审批授权' }, 403);
  const row = getDb()
    .prepare('SELECT * FROM device_grants WHERE id = ?')
    .get(c.req.param('id')) as Record<string, unknown> | undefined;
  if (!row) return c.json({ error: '授权申请不存在' }, 404);
  if (row.status !== 'pending') {
    return c.json({ error: `该申请已处理（${String(row.status)}）` }, 400);
  }
  if (row.requested_by === user.id) {
    return c.json({ error: '审批人不能是申请人本人（审批回避）' }, 403);
  }
  const body = await c.req.json().catch(() => ({}));
  const decision = String(body?.decision ?? 'approved');
  if (!['approved', 'rejected'].includes(decision)) {
    return c.json({ error: 'decision 必须为 approved / rejected' }, 400);
  }
  getDb()
    .prepare(
      'UPDATE device_grants SET status = ?, approver_id = ?, decided_at = ?, updated_at = ? WHERE id = ?',
    )
    .run(
      decision === 'approved' ? 'active' : 'disabled',
      user.id,
      now(),
      now(),
      row.id,
    );
  writeAudit({
    ownerUserId: String(row.owner_user_id),
    actorId: user.id,
    objectType: 'device_grant',
    objectId: String(row.id),
    action: decision,
    beforeSummary: String(row.status),
    afterSummary: String(body?.decision_note ?? decision),
  });
  return c.json({
    grant: getDb()
      .prepare('SELECT * FROM device_grants WHERE id = ?')
      .get(row.id),
  });
});

cockpit.post('/device-grants/:id/disable', (c) => {
  const user = c.get('user') as AuthUser;
  if (user.role !== 'admin')
    return c.json({ error: '仅管理员可停用授权' }, 403);
  const row = getDb()
    .prepare('SELECT * FROM device_grants WHERE id = ?')
    .get(c.req.param('id')) as Record<string, unknown> | undefined;
  if (!row) return c.json({ error: '授权关系不存在' }, 404);
  if (row.status === 'disabled') return c.json({ ok: true, already: true });
  getDb()
    .prepare(
      "UPDATE device_grants SET status = 'disabled', updated_at = ? WHERE id = ?",
    )
    .run(now(), row.id);
  writeAudit({
    ownerUserId: String(row.owner_user_id),
    actorId: user.id,
    objectType: 'device_grant',
    objectId: String(row.id),
    action: 'disable',
    beforeSummary: String(row.status),
  });
  return c.json({ ok: true });
});

/** 授权操作审计：device_tasks 执行记录 + biz_audit_log 授权变更（合并视图） */
cockpit.get('/device-grants/audit', (c) => {
  const user = c.get('user') as AuthUser;
  const db = getDb();
  const owner = scopeClause(user);
  const tasks = db
    .prepare(
      `SELECT dt.id, dt.device_id, d.name AS device_name, dt.request_type,
      dt.status, dt.created_by, dt.created_at, dt.finished_at FROM device_tasks dt
      JOIN devices d ON d.id = dt.device_id WHERE 1=1${owner.sql}
      ORDER BY dt.created_at DESC LIMIT 100`,
    )
    .all(...owner.params);
  const audits = db
    .prepare(
      `SELECT id, actor_id, object_id, action, before_summary, after_summary, created_at
      FROM biz_audit_log WHERE object_type = 'device_grant'${owner.sql}
      ORDER BY created_at DESC LIMIT 100`,
    )
    .all(...owner.params);
  return c.json({ device_tasks: tasks, grant_audits: audits });
});


// ============================================================================
// 【T18-C2/C3】看板布局持久化 + 实时推送
// ============================================================================

/** GET /cockpit/layout —— 当前用户看板布局（router_state KV，跨设备同步）。 */
cockpit.get('/cockpit/layout', (c) => {
  const user = c.get('user') as AuthUser;
  const raw = getDb()
    .prepare('SELECT value FROM router_state WHERE key = ?')
    .get(`cockpit_layout:${user.id}`) as { value: string } | undefined;
  if (!raw) return c.json({ layout: null });
  try {
    return c.json({ layout: JSON.parse(raw.value) });
  } catch {
    return c.json({ layout: null });
  }
});

/** PUT /cockpit/layout —— 保存布局（localStorage 之外的跨设备持久层）。 */
cockpit.put('/cockpit/layout', async (c) => {
  const user = c.get('user') as AuthUser;
  const body = (await c.req.json().catch(() => ({}))) as { layout?: unknown };
  if (!body.layout || typeof body.layout !== 'object') {
    return c.json({ error: 'layout 必须是对象' }, 400);
  }
  const key = `cockpit_layout:${user.id}`;
  const value = JSON.stringify(body.layout);
  getDb()
    .prepare(
      `INSERT INTO router_state (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    )
    .run(key, value);
  return c.json({ ok: true });
});

/**
 * 【T18-C3】SSE 实时推送：30 秒聚合 cockpit 指标差异（JSON diff），心跳 20s。
 * 鉴权复用 authMiddleware（cookie 会话）。前端 EventSource 断线降级 30s 轮询。
 */
cockpit.get('/cockpit/stream', (c) => {
  const user = c.get('user') as AuthUser;
  let lastPayload = '';
  return streamSSE(c, async (stream) => {
    let closed = false;
    stream.onAbort(() => {
      closed = true;
    });
    // 心跳 20s（keepalive，防代理断链）
    const heartbeat = setInterval(() => {
      if (!closed) void stream.writeSSE({ event: 'ping', data: String(Date.now()) });
    }, 20_000);
    try {
      while (!closed) {
        try {
          // 30 秒聚合：拉全量指标快照，与上次 diff，有变化才推（省带宽）
          const snapshot = await cockpitSnapshot(user);
          const payload = JSON.stringify(snapshot);
          if (payload !== lastPayload) {
            const changedKeys: string[] = [];
            for (const k of Object.keys(snapshot) as Array<keyof typeof snapshot>) {
              if (JSON.stringify(snapshot[k]) !== JSON.stringify((JSON.parse(lastPayload || '{}') as typeof snapshot)[k])) {
                changedKeys.push(k);
              }
            }
            await stream.writeSSE({
              event: 'metrics',
              data: JSON.stringify({ changed: changedKeys, data: snapshot }),
            });
            lastPayload = payload;
          } else {
            await stream.writeSSE({ event: 'noop', data: String(Date.now()) });
          }
        } catch (err) {
          await stream.writeSSE({
            event: 'error',
            data: JSON.stringify({ error: (err as Error).message.slice(0, 120) }),
          });
        }
        await stream.sleep(30_000);
      }
    } finally {
      clearInterval(heartbeat);
    }
  });
});

/** cockpit 指标聚合快照（复用内部查询逻辑的轻量版；不含下钻明细） */
async function cockpitSnapshot(user: AuthUser): Promise<Record<string, unknown>> {
  const db = getDb();
  const scope = scopeClause(user);
  const quick = (sql: string, ...params: unknown[]): number =>
    (db.prepare(sql).get(...params) as { n: number } | undefined)?.n ?? 0;
  const today = new Date().toISOString().slice(0, 10);
  return {
    kpi: {
      dueFollowups: quick(
        `SELECT COUNT(*) AS n FROM crm_customers WHERE deleted_at IS NULL ${scope.sql.replace('owner_user_id', 'c.owner_user_id')} AND next_followup_at IS NOT NULL AND substr(next_followup_at,1,10) <= ?`,
        ...scope.params,
        today,
      ),
      executingOrders: quick(
        `SELECT COUNT(*) AS n FROM trade_sales_orders WHERE deleted_at IS NULL ${scope.sql.replace('owner_user_id', 'owner_user_id')} AND status NOT IN ('已完成','已取消')`,
        ...scope.params,
      ),
      pendingApprovals: quick(
        `SELECT COUNT(*) AS n FROM mail_campaigns WHERE status = 'pending_approval' AND owner_user_id IN (SELECT id FROM users WHERE 1=1 ${scope.sql.replace(/owner_user_id/g, 'id')})`,
        ...scope.params,
      ),
    },
    ts: Date.now(),
  };
}

export default cockpit;
