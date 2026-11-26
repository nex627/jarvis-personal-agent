// 经营看板的 Odoo 口径统计。
//
// 背景（2026-11-05）：
//   CRM 与销售订单的主数据已切到 Odoo，但看板（/api/business/cockpit/*）仍读旧
//   SQLite 的 `crm_customers` / `trade_sales_orders`。CRM 页还有 12 个客户，
//   看板却全显示 0 —— 不是没数据，是**两个页面看的是两个库**。
//
// 本模块只做一件事：把「客户数 / 阶段分布 / 订单统计」按 Odoo 算出来，
// 供 overview / funnel / orders / owner / alerts 五张卡共用，避免五处各写一遍
// 口径又漂移。
//
// 🔴 履约层（里程碑 / 单证 / 邮件 / 自动化 / 待办）**仍然读 SQLite**：
//    这些东西 Odoo 没有对应结构，不在本次切换范围。
// 🔴 2026-11-25（docs/170）：询盘与应收也切到 Odoo —— 但**不写新查询**，
//    直接复用明细页的 `listInquiryRows()` / `listInvoices()`，保证看板与
//    明细页永远同源。见本文件末尾的 `odooInquiryStats` / `odooReceivableAgg`。

import { logger } from '../../logger.js';
import type { AuthUser } from '../../types.js';
import { listOdooStages, listCustomers } from '../crm-odoo.js';
import { ensurePoolPolicy } from './pool-policy.js';
import { listOdooOrderRows, listOrphanTradeOrders, rowVisible } from './order-source.js';

/**
 * 客户可见性 —— **必须与 CRM 页面逐条一致**。
 *
 * 🔴 坑（2026-11-05 踩过）：我最初在这里按 `owner_user_id === user.id` 过滤，
 *    结果看板显示 7 个客户，CRM 页面显示 12 个。
 *    原因是 CRM 路由（`business-crm-odoo` 的 `scoped`）**只做回收站过滤**
 *    （`active === true`），并没有按负责人收敛 —— 它返回的是全体客户。
 *    另外 Odoo 里有 5 条线索挂在 `uid=2` 名下，而 `crm_user_map` 没有这个映射，
 *    `owner_user_id` 是空串，按 owner 比对必然漏掉。
 *
 * 所以这里**不做 owner 过滤**，只排除已丢进回收站（`active=false`）的记录。
 * 看板是"全公司经营视角"，与 CRM 列表同源同量才不会让人怀疑数据。
 *
 * ⚠️ 遗留：CRM 本身对 member 也没有按负责人收敛（小团队共享客户池的设计），
 *    如果以后要收紧权限，CRM 与看板要一起改，不能只改一边。
 */
function isVisible(c: { active?: boolean }): boolean {
  return c.active !== false;
}

export interface CustomerStats {
  total: number;
  private: number;
  public_pool: number;
}

/**
 * 客户总数 / 私海 / 公海。
 *
 * 口径与 CRM 页完全一致：
 *   - 只排除回收站（`active=false`）
 *   - 公海 = Odoo `user_id` 为空
 *   - 私海 = 有负责人（含"有负责人但引擎认不出是谁"的归属不明件）
 */
export async function odooCustomerStats(user: AuthUser): Promise<CustomerStats> {
  void user;
  const { listCustomers } = await import('../crm-odoo.js');
  const rows = await listCustomers({ ownerUserId: '', limit: 2000 });
  let total = 0;
  let priv = 0;
  let pool = 0;
  for (const c of rows) {
    if (!isVisible(c)) continue;
    total += 1;
    if (c.odoo_user_id) priv += 1;
    else pool += 1;
  }
  return { total, private: priv, public_pool: pool };
}

export interface StageCount {
  stage: string;
  count: number;
  is_won: boolean;
}

/**
 * 按 Odoo 真实阶段分组（顺序即 `crm.stage.sequence`）。
 *
 * 原来用引擎的 7 档（线索/已开发/意向/方案/洽谈/落地/续约/搁置流失），
 * 与 Odoo 的 5 档（初步接触/需求确认/方案报价/商务谈判/成交签约）对不上，
 * 且阶段名改过一次就全失效。现在阶段清单从 Odoo 读，天然同步。
 */
export async function odooStageCounts(user: AuthUser): Promise<StageCount[]> {
  void user;
  const { listCustomers } = await import('../crm-odoo.js');
  const [stages, rows] = await Promise.all([
    listOdooStages(),
    listCustomers({ ownerUserId: '', limit: 2000 }),
  ]);
  const byName = new Map<string, number>();
  for (const c of rows) {
    if (!isVisible(c)) continue;
    const name = c.odoo_stage_name || c.stage || '(未设置)';
    byName.set(name, (byName.get(name) ?? 0) + 1);
  }
  return stages.map((s) => ({
    stage: s.name,
    count: byName.get(s.name) ?? 0,
    is_won: s.isWon,
  }));
}

export interface OrderAgg {
  open: number;
  by_status: Array<{ status: string; currency: string; n: number; amount: number }>;
  /** 交期已过、且未完成/未取消的订单 */
  delayed: Array<{ id: string; order_no: string; status: string; ship_date: string }>;
  /** 本月成交（Odoo 已确认且本月创建）按币种 */
  won_this_month: Array<{ currency: string; n: number; amount: number }>;
}

/** 订单统计（Odoo 口径 + 孤儿 trade 单）。 */
export async function odooOrderAgg(user: AuthUser): Promise<OrderAgg> {
  const rows = [
    ...(await listOdooOrderRows()),
    ...listOrphanTradeOrders(),
  ].filter((r) => rowVisible(r, user));

  const today = new Date().toISOString().slice(0, 10);
  const monthStart = `${today.slice(0, 7)}-01`;

  const agg = new Map<string, { status: string; currency: string; n: number; amount: number }>();
  const wonAgg = new Map<string, { currency: string; n: number; amount: number }>();
  const delayed: OrderAgg['delayed'] = [];
  let open = 0;

  for (const r of rows) {
    const k = `${r.status}|${r.currency}`;
    const cur = agg.get(k) ?? { status: r.status, currency: r.currency, n: 0, amount: 0 };
    cur.n += 1;
    cur.amount += Number(r.total_amount || 0);
    agg.set(k, cur);

    const closed = r.status === '已完成' || r.status === '已取消';
    if (!closed) open += 1;

    // 延误：交期已过，且不是草稿/已完成/已取消
    if (
      !closed &&
      r.status !== '草稿' &&
      r.ship_date &&
      r.ship_date < today
    ) {
      delayed.push({
        id: r.id,
        order_no: r.order_no,
        status: r.status,
        ship_date: r.ship_date,
      });
    }

    if (r.status === '已完成' && r.created_at >= monthStart) {
      const w = wonAgg.get(r.currency) ?? { currency: r.currency, n: 0, amount: 0 };
      w.n += 1;
      w.amount += Number(r.total_amount || 0);
      wonAgg.set(r.currency, w);
    }
  }

  return {
    open,
    by_status: [...agg.values()].sort((a, b) => b.n - a.n),
    delayed: delayed.sort((a, b) => a.ship_date.localeCompare(b.ship_date)).slice(0, 20),
    won_this_month: [...wonAgg.values()].sort((a, b) => b.amount - a.amount),
  };
}

// ── 询盘 / 应收（docs/170 · A1 同源）─────────────────────────────────────────
//
// 🔴 2026-11-25：看板的「进行中询盘 / 待回款 / 逾期应收」四项原先读本地
//   `trade_inquiries` / `trade_receivables`。纯 Odoo 单不建本地影子行
//   （docs/167 的懒桥接只在写入时建行），这两张表是常态空表 ⇒ 看板恒 0，
//   而明细页有数据。现在四项一律走与明细页**同一个函数**：
//     询盘 → `listInquiryRows()`（/api/business/inquiries 用的就是它）
//     应收 → `listInvoices()`（/api/erp/invoices、应收台账用的就是它）
//   口径定义见 docs/170 §2；不再另写 SQL，避免第三套口径。

/** 「进行中」= 这三个状态（Odoo 侧没有该枚举，是聚合视图，docs/170 §2） */
export const IN_PROGRESS_INQUIRY_STATUSES = ['新建', '已分配', '跟进中'];

export interface InquiryStats {
  /** 进行中（新建 + 已分配 + 跟进中），不含作废 */
  in_progress: number;
  /** 全部未作废询盘 */
  total: number;
  by_status: Array<{ status: string; n: number }>;
}

export async function odooInquiryStats(user: AuthUser): Promise<InquiryStats> {
  const { listInquiryRows } = await import('./doc-source.js');
  const { hasGlobalDataAccess } = await import('../../orgs/data-scope.js');
  let rows = await listInquiryRows(user);
  // 与列表页默认口径（`?owner=mine`）对齐：业务岗只看自己的 + 未分配。
  // `listInquiryRows` 的 visible() 还会放行「公海」标记的行（那是别处释放出来的），
  // 页面的 ownerHit('mine') 不放行 —— 差这一层会让卡片比列表多一两条。
  if (!hasGlobalDataAccess(user)) {
    rows = rows.filter((r) => !r.owner_user_id || r.owner_user_id === user.id);
  }
  const live = rows.filter(
    (r) => r.status !== '已作废' && r.status !== '已取消' && !r.voided_at,
  );
  const by = new Map<string, number>();
  for (const r of live) by.set(r.status, (by.get(r.status) ?? 0) + 1);
  return {
    in_progress: live.filter((r) => IN_PROGRESS_INQUIRY_STATUSES.includes(r.status)).length,
    total: live.length,
    by_status: [...by.entries()]
      .map(([status, n]) => ({ status, n }))
      .sort((a, b) => b.n - a.n || a.status.localeCompare(b.status)),
  };
}

export interface ReceivableItem {
  id: string;
  invoice_no: string;
  /** 关联销售订单（`so:<id>`），发票未关联订单时为 null */
  so_id: string | null;
  partner_name: string;
  currency: string;
  /** 未收金额 = total - paid（与台账 `outstanding()` 同一算式） */
  amount: number;
  due_date: string;
  overdue_days: number;
}

export interface ReceivableAgg {
  /** 未结清发票笔数（未收 > 0.005 且非已作废） */
  count: number;
  by_currency: Array<{ currency: string; n: number; amount: number }>;
  overdue: ReceivableItem[];
  overdue_by_currency: Array<{ currency: string; n: number; amount: number }>;
}

/** 本地时区的今天（due_date 是日期串，用 UTC 会差 8 小时跨天） */
function todayLocal(): string {
  const d = new Date();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${mm}-${dd}`;
}

function daysBetween(from: string, to: string): number {
  const a = Date.parse(`${from}T00:00:00`);
  const b = Date.parse(`${to}T00:00:00`);
  if (Number.isNaN(a) || Number.isNaN(b)) return 0;
  return Math.round((b - a) / 86_400_000);
}

/**
 * 应收（已开票未收）。
 *
 * ⚠️ 不做归属隔离 —— 与 `/api/erp/invoices` 和应收台账页保持一致（它们对
 *    member 也是全量）。要收紧必须「台账 + 看板」一起改，见 docs/170 §7 F8。
 */
export async function odooReceivableAgg(): Promise<ReceivableAgg> {
  const { listInvoices } = await import('../erp-odoo-invoices.js');
  const invoices = await listInvoices({ limit: 500 });
  const today = todayLocal();

  const open: ReceivableItem[] = [];
  for (const inv of invoices) {
    if (inv.status === '已作废') continue;
    const amount = Number((Number(inv.total_amount || 0) - Number(inv.paid_amount || 0)).toFixed(2));
    if (amount <= 0.005) continue;
    const due = String(inv.due_date || '').slice(0, 10);
    const overdue = due !== '' && due < today;
    open.push({
      id: inv.id,
      invoice_no: inv.invoice_no,
      so_id: inv.order_id ?? null,
      partner_name: inv.partner_name,
      currency: inv.currency || 'CNY',
      amount,
      due_date: due,
      overdue_days: overdue ? daysBetween(due, today) : 0,
    });
  }

  const group = (rows: ReceivableItem[]): ReceivableAgg['by_currency'] => {
    const m = new Map<string, { currency: string; n: number; amount: number }>();
    for (const r of rows) {
      const cur = m.get(r.currency) ?? { currency: r.currency, n: 0, amount: 0 };
      cur.n += 1;
      cur.amount = Number((cur.amount + r.amount).toFixed(2));
      m.set(r.currency, cur);
    }
    return [...m.values()].sort((a, b) => b.amount - a.amount);
  };

  const overdue = open
    .filter((r) => r.overdue_days > 0)
    .sort((a, b) => a.due_date.localeCompare(b.due_date));

  return {
    count: open.length,
    by_currency: group(open),
    overdue,
    overdue_by_currency: group(overdue),
  };
}

/**
 * 停滞商机数（私海内超过 N 天没有动作）。
 *
 * Odoo 侧没有引擎的 `crm_timeline_events`，用 `write_date` 近似 ——
 * 会比精确口径略宽（后台随便改一个字也会刷新），但比"永远 0"诚实。
 */
export async function odooStagnantCount(user: AuthUser, days = 14): Promise<number> {
  const cutoff = new Date(Date.now() - days * 86_400_000).toISOString();
  try {
    const { odooCallKw } = await import('../odoo-client.js');
    const domain: unknown[] = [
      ['type', 'in', ['lead', 'opportunity']],
      ['active', '=', true],
      ['user_id', '!=', false],
      ['write_date', '<=', cutoff.slice(0, 19).replace('T', ' ')],
    ];
    if (user.role !== 'admin') {
      const { odooUidOf } = await import('../crm-user-map.js');
      const uid = odooUidOf(user.id);
      if (!uid) return 0;
      domain.push(['user_id', '=', uid]);
    }
    const rows = (await odooCallKw('crm.lead', 'search_count', [domain])) as number;
    return Number(rows) || 0;
  } catch (err) {
    logger.debug(
      { err: (err as Error).message?.slice(0, 80) },
      '[cockpit-odoo] 停滞商机统计失败（Odoo 不可用）',
    );
    return 0;
  }
}

/**
 * 公海回收倒计时（overdue / 未来 7 天）。
 *
 * 🔴 2026-11-25（docs/169）：原来读本地 `crm_customers.expected_recycle_at`
 *   （自研字段，Odoo 无对应）。本地客户表已删除，改为与 `/api/business/crm/pool/strategy`
 *   **同一口径**从 Odoo 推算：
 *     expected = max(最后活动 + recycle_days, 创建 + protection_days)
 *   最后活动用 Odoo `write_date`；只统计私海（有负责人）且未赢单的客户。
 *   策略参数仍读本地 `crm_pool_policies`（配置，Odoo 无对应表）。
 */
export async function recycleCountdown(
  user: AuthUser,
): Promise<{ overdue: number; soon: number }> {
  try {
    const policy = ensurePoolPolicy(user.id);
    const list = await listCustomers({ ownerUserId: user.id, limit: 1000 });
    // Odoo 的 write_date / create_date 不带时区标记，直接 Date.parse 会偏 8 小时
    const iso = (v: string): string =>
      v && !/[zZ]|[+-]\d{2}:?\d{2}$/.test(v) ? `${v}Z` : v;
    const mine = list.filter(
      (x) =>
        x.active &&
        x.odoo_user_id !== null &&
        (user.role === 'admin' || x.owner_user_id === user.id),
    );
    const nowMs = Date.now();
    const soonMs = nowMs + 7 * 86_400_000;
    let overdue = 0;
    let soon = 0;
    for (const x of mine) {
      const last = Date.parse(iso(x.updated_at) || iso(x.created_at));
      const created = Date.parse(iso(x.created_at));
      const base = Number.isNaN(last) ? nowMs : last;
      const floor = Number.isNaN(created) ? base : created;
      const expectedMs = Math.max(
        base + policy.recycle_days * 86_400_000,
        floor + policy.protection_days * 86_400_000,
      );
      if (expectedMs <= nowMs) overdue += 1;
      else if (expectedMs <= soonMs) soon += 1;
    }
    return { overdue, soon };
  } catch (err) {
    logger.warn({ err }, '[cockpit-odoo] 公海倒计时推算失败（返回 0）');
    return { overdue: 0, soon: 0 };
  }
}
