// HC-OWN ──────────────────────────────────────────────────────────────────
// ERP 制造 / 入库单据适配层（2026-11-05，演示脚本 B 方案）
//
// 只补「确实还不存在」的两块，其余复用已有实现：
//   排产单    mrp.production   ← 本文件（之前平台一次都没调过）
//   入库单据  stock.picking    ← 本文件（已有 listStockMoves 是**流水**视角，
//                                不是**单据**视角，单证中心催单要按单据看）
//
// ❌ 不要再在本文件实现采购单：`erp-odoo-purchase.ts` 已有完整 CRUD
//    （listPurchaseOrders / createPurchaseOrder / receivePurchaseOrder），
//    重复实现会导致两个同名函数、路由分不清用哪个。
// ❌ 库存余额也已有 `erp-odoo-stock.ts: listStockLevels`。
//
// 🔴 三个实测坑（用 ir_model_fields 核对过，不是猜的）：
//   1. `mrp.production` **没有 sale_id 字段**（Odoo 19）。销售单关联只能读 `origin`，
//      形如 "SO26011"。按旧文档写 `['sale_id','!=',false]` 会直接报字段不存在。
//   2. 日期是 **datetime 且存 UTC**，直接给前端差 8 小时。这里统一裁成 YYYY-MM-DD。
//   3. `stock.picking` 的出入库方向必须看 `picking_type_id.code`（incoming/outgoing），
//      **不能看 name** —— name 是用户可改的显示名（实测 "Receipts"/"Delivery Orders"）。
// ──────────────────────────────────────────────────────────────────────────

import { odooCallKw } from './odoo-client.js';
import { m2oId, m2oName } from './erp-odoo.js';
import { logger } from '../logger.js';

/** Odoo datetime（UTC，形如 `2026-11-05 08:30:00`）→ 日粒度 YYYY-MM-DD */
function dayOf(v: unknown): string {
  if (!v || typeof v !== 'string') return '';
  return v.slice(0, 10);
}

/** selection → 中文。未登记的回落到原值，绝不假装认识。 */
const MRP_STATE_LABEL: Record<string, string> = {
  draft: '草稿',
  confirmed: '待生产',
  progress: '生产中',
  to_close: '待关闭',
  done: '已完成',
  cancel: '已取消',
};const PICK_STATE_LABEL: Record<string, string> = {
  draft: '草稿',
  waiting: '等待',
  confirmed: '待处理',
  assigned: '已就绪',
  done: '已完成',
  cancel: '已取消',
};

/**
 * 清洗单号里重复的 `[归档]` 前缀。
 *
 * 🔴 实测（2026-11-05，odoo_demo）：有三条已完成排产单的 `name` 字段字面就是
 *    `[归档][归档]WH/MO/00004` —— 演示库被反复归档过，前缀叠了两层。
 *    这不是本系统写入的，但不洗掉会直接出现在列表里，演示时很难看。
 *
 * 处理原则：**只洗显示，不删记录**（信息不许裁）。
 * 归档事实保留在 `archived` 标记上，供前端筛选，而不是靠名字暗示。
 */
function cleanOrderNo(raw: string): { no: string; archived: boolean } {
  const archived = /^(\[归档\])+/.test(raw);
  return { no: raw.replace(/^(\[归档\])+/, '').trim(), archived };
}

export interface ManufacturingRow {
  id: string;
  order_no: string;
  product: string;
  product_sku: string;
  qty: number;
  uom: string;
  state: string;
  state_label: string;
  /** 计划开工 / 计划完工 / 承诺交期（YYYY-MM-DD） */
  date_start: string;
  date_finished: string;
  date_deadline: string;
  qty_produced: number;
  /** 来源单据（销售单号；Odoo 里就是 origin 字符串，没有 sale_id 外键） */
  origin: string;
  /** 名字里带 [归档] 前缀的历史单（清洗后单号已去除前缀，事实保留在此） */
  archived: boolean;
  _source: 'odoo';
}

/**
 * 排产单列表。
 *
 * 🔴 不按 create_uid / user_id 过滤：车间单是全厂共享的，
 *    按人过滤会让采购、单证、车间互相看不到自己要催的单。
 */
export async function listManufacturing(
  opts: { q?: string; limit?: number; state?: string } = {},
): Promise<ManufacturingRow[]> {
  const domain: unknown[] = [['state', '!=', 'cancel']];
  if (opts.q) domain.push(['name', 'ilike', opts.q]);
  if (opts.state) domain.push(['state', '=', opts.state]);

  const rows = (await odooCallKw('mrp.production', 'search_read', [domain], {
    fields: [
      'id', 'name', 'product_id', 'product_qty', 'product_uom_id',
      'state', 'date_start', 'date_finished', 'date_deadline',
      'qty_produced', 'origin',
    ],
    order: 'date_deadline asc, id desc',
    limit: opts.limit ?? 200,
  })) as Array<Record<string, unknown>>;

  const out: ManufacturingRow[] = rows.map((r) => {
    const state = String(r.state || '');
    const { no, archived } = cleanOrderNo(String(r.name || ''));
    return {
      id: `odoo:${r.id}`,
      order_no: no,
      product: m2oName(r.product_id),
      product_sku: '',
      qty: Number(r.product_qty || 0),
      uom: m2oName(r.product_uom_id),
      state,
      state_label: MRP_STATE_LABEL[state] || state,
      date_start: dayOf(r.date_start),
      date_finished: dayOf(r.date_finished),
      date_deadline: dayOf(r.date_deadline),
      qty_produced: Number(r.qty_produced || 0),
      origin: String(r.origin || ''),
      archived,
      _source: 'odoo',
    };
  });

  // 补 SKU 与干净名称：product_id 的 display_name 带 "[SKU] 名称" 前缀，
  // 直接当名称会又脏又长。批量 read 一次，避免 N+1。
  const pids = [
    ...new Set(rows.map((r) => m2oId(r.product_id)).filter((x): x is number => x != null)),
  ];
  if (pids.length) {
    try {
      const prods = (await odooCallKw('product.product', 'read', [pids], {
        fields: ['id', 'default_code', 'name'],
      })) as Array<{ id: number; default_code?: string | false; name?: string | false }>;
      const byId = new Map(prods.map((p) => [p.id, p]));
      const rowById = new Map(out.map((o) => [o.id, o]));
      for (const r of rows) {
        const pid = m2oId(r.product_id);
        if (pid == null) continue;
        const p = byId.get(pid);
        const target = rowById.get(`odoo:${r.id}`);
        if (!p || !target) continue;
        target.product_sku = (p.default_code as string) || '';
        if (p.name) target.product = String(p.name);
      }
    } catch (err) {
      logger.warn({ err }, '[erp-mfg] 补排产单 SKU 失败（不阻断）');
    }
  }

  return out;
}

export interface PickingRow {
  id: string;
  order_no: string;
  partner: string;
  /** 单据类型显示名（如 Receipts / 收货单） */
  picking_type: string;
  /** incoming = 入库 | outgoing = 出库 | internal = 内部调拨 */
  direction: 'incoming' | 'outgoing' | 'internal';
  state: string;
  state_label: string;
  scheduled_date: string;
  date_done: string;
  origin: string;
  _source: 'odoo';
}

/**
 * 入库 / 出库**单据**列表（不是流水）。
 * 单证中心催「供应商送货单未到」时看的是这个，而不是逐笔 stock.move。
 */
export async function listPickings(
  opts: { q?: string; limit?: number; direction?: 'incoming' | 'outgoing' | 'all' } = {},
): Promise<PickingRow[]> {
  const domain: unknown[] = [['state', '!=', 'cancel']];
  if (opts.q) {
    domain.push('|', ['name', 'ilike', opts.q], ['origin', 'ilike', opts.q]);
  }

  const rows = (await odooCallKw('stock.picking', 'search_read', [domain], {
    fields: [
      'id', 'name', 'partner_id', 'picking_type_id', 'state',
      'scheduled_date', 'date_done', 'origin',
    ],
    order: 'scheduled_date desc, id desc',
    limit: opts.limit ?? 300,
  })) as Array<Record<string, unknown>>;

  // picking_type 的 display_name 形如 "货号: 收货单"，需要单独读 code 判方向
  const typeIds = [
    ...new Set(rows.map((r) => m2oId(r.picking_type_id)).filter((x): x is number => x != null)),
  ];
  const typeInfo = new Map<number, { name: string; code: string }>();
  if (typeIds.length) {
    try {
      const types = (await odooCallKw('stock.picking.type', 'read', [typeIds], {
        fields: ['id', 'name', 'code'],
      })) as Array<{ id: number; name?: string | false; code?: string | false }>;
      for (const t of types) {
        typeInfo.set(t.id, { name: String(t.name || ''), code: String(t.code || '') });
      }
    } catch (err) {
      logger.warn({ err }, '[erp-mfg] 读 picking_type 失败，方向回落 internal');
    }
  }

  const out: PickingRow[] = rows.map((r) => {
    const tid = m2oId(r.picking_type_id);
    const t = tid != null ? typeInfo.get(tid) : undefined;
    const code = t?.code || '';
    const direction: PickingRow['direction'] =
      code === 'incoming' ? 'incoming' : code === 'outgoing' ? 'outgoing' : 'internal';
    const state = String(r.state || '');
    return {
      id: `odoo:${r.id}`,
      order_no: String(r.name || ''),
      partner: m2oName(r.partner_id),
      picking_type: t?.name || m2oName(r.picking_type_id),
      direction,
      state,
      state_label: PICK_STATE_LABEL[state] || state,
      scheduled_date: dayOf(r.scheduled_date),
      date_done: dayOf(r.date_done),
      origin: String(r.origin || ''),
      _source: 'odoo',
    };
  });

  if (opts.direction && opts.direction !== 'all') {
    return out.filter((r) => r.direction === opts.direction);
  }
  return out;
}

export interface MfgAlert {
  id: string;
  order_no: string;
  product: string;
  origin: string;
  date_deadline: string;
  /** 距交货天数；负数表示已逾期 */
  days_left: number;
  /** 逾期天数（days_left < 0 时为正数，否则 0） */
  overdue_days: number;
  qty: number;
  qty_produced: number;
  /** pack = 距交货 ≤3 天未完工（催包装）；chase = ≤10 天未完工（催货）；overdue = 已过交期 */
  level: 'pack' | 'chase' | 'overdue';
  message: string;
}

/**
 * 演示脚本的两条预警规则：
 *   「距交货 10 天仍未入库 → 催货」「距交货 3 天仍未包装 → 催包装」
 *
 * 🔴 「已包装」在 Odoo 里**没有对应概念**，这里用「已完工（qty_produced >= qty）」近似。
 *    演示时必须说明这是近似，不能假装系统里有包装单。
 *    要严格，得加 stock.package 或自定义字段 —— 属后续工作，不在此处假装。
 */
export async function manufacturingAlerts(opts: { limit?: number } = {}): Promise<MfgAlert[]> {
  const rows = await listManufacturing({ limit: opts.limit ?? 500 });
  const now = Date.now();
  const dayMs = 86400_000;

  const out: MfgAlert[] = [];
  for (const r of rows) {
    if (r.state === 'done') continue;
    const deadline = r.date_deadline || r.date_finished;
    if (!deadline) continue;
    const ts = Date.parse(`${deadline}T00:00:00`);
    if (!Number.isFinite(ts)) continue;
    const daysLeft = Math.ceil((ts - now) / dayMs);
    const fullyProduced = r.qty > 0 && r.qty_produced >= r.qty;
    if (fullyProduced) continue;

    // 已过交期单独成一档 —— 「距交货 -26 天」这种文案在现场很刺眼，
    // 业务上它该说「已逾期 26 天」。这是 2026-11-05 实测发现的问题。
    const overdueDays = daysLeft < 0 ? -daysLeft : 0;
    const level: MfgAlert['level'] =
      overdueDays > 0 ? 'overdue' : daysLeft <= 3 ? 'pack' : 'chase';
    if (overdueDays === 0 && daysLeft > 10) continue;

    const message =
      overdueDays > 0
        ? `已逾期 ${overdueDays} 天未完工（原交期 ${deadline}）`
        : level === 'pack'
          ? `距交货 ${daysLeft} 天仍未完工，需催包装`
          : `距交货 ${daysLeft} 天仍未入库，需催货`;

    out.push({
      id: r.id,
      order_no: r.order_no,
      product: r.product,
      origin: r.origin,
      date_deadline: deadline,
      days_left: daysLeft,
      overdue_days: overdueDays,
      qty: r.qty,
      qty_produced: r.qty_produced,
      level,
      message,
    });
  }
  return out.sort((a, b) => a.days_left - b.days_left);
}

/** 探活：制造与入库两个模型是否可读（给自检页 / 验收脚本用） */
export async function mfgOdooStatus() {
  const count = async (model: string) => {
    try {
      return (await odooCallKw(model, 'search_count', [[]])) as number;
    } catch (err) {
      logger.warn({ err, model }, '[erp-mfg] 探活失败');
      return -1;
    }
  };
  const [mrp, picking] = await Promise.all([count('mrp.production'), count('stock.picking')]);
  return { ok: mrp >= 0 && picking >= 0, manufacturing: mrp, pickings: picking };
}
