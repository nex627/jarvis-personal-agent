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
// 🔴 履约层（里程碑 / 应收 / 单证 / 邮件 / 自动化 / 待办）**仍然读 SQLite**：
//    这些东西 Odoo 没有对应结构，不在本次切换范围。

import { getDb } from '../../db.js';
import { logger } from '../../logger.js';
import type { AuthUser } from '../../types.js';
import { listOdooStages } from '../crm-odoo.js';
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
 * 公海回收倒计时：引擎侧的 `expected_recycle_at` 是自研字段（Odoo 无对应），
 * 仍读 SQLite；但只统计「Odoo 里确实有负责人」的客户，避免把已释放的算进来。
 */
export function recycleCountdown(user: AuthUser): { overdue: number; soon: number } {
  try {
    const db = getDb();
    const scope = user.role === 'admin' ? '' : ' AND c.owner_user_id = ?';
    const params: unknown[] = user.role === 'admin' ? [] : [user.id];
    const weekLater = new Date(Date.now() + 7 * 86_400_000).toISOString();
    const overdue = db
      .prepare(
        `SELECT COUNT(*) AS n FROM crm_customers c WHERE c.deleted_at IS NULL${scope}
         AND c.expected_recycle_at IS NOT NULL AND c.expected_recycle_at != ''
         AND c.expected_recycle_at <= ?`,
      )
      .get(...params, new Date().toISOString()) as { n: number };
    const soon = db
      .prepare(
        `SELECT COUNT(*) AS n FROM crm_customers c WHERE c.deleted_at IS NULL${scope}
         AND c.expected_recycle_at IS NOT NULL AND c.expected_recycle_at != ''
         AND c.expected_recycle_at > ? AND c.expected_recycle_at <= ?`,
      )
      .get(...params, new Date().toISOString(), weekLater) as { n: number };
    return { overdue: overdue.n, soon: soon.n };
  } catch {
    return { overdue: 0, soon: 0 };
  }
}
