// ============================================================================
// 对话录入订单 → 按「库存 + 供应商价目」拆成多张采购单
//
//   背景：演示脚本 3.1/3.2「分项询价、按供应商拆项」此前被判为不可演，
//   理由是「只有整单 purchase.order」。实际上 Odoo 侧已有
//   product.product.qty_available（库存）、product.supplierinfo（多供应商价目：
//   单价 / 交期 delay / 最小起订量 min_qty）和多张 purchase.order 的写能力，
//   差的只是把「订单 → 净需求 → 选供应商 → 按供应商分组建单」这一步编排起来。
//
//   设计取舍（与 ai-mrp-tools 的 purchase_auto_trigger 同口径）：
//   - 净需求 = 订单量 − 现有库存（qty_available），库存够的行不采购；
//   - 给了 need_by 就先筛「交期 ≤ 窗口」再比价；全都超期则选最快并标 lead_exceeded；
//   - MOQ：采购量 = max(净需求, min_qty)，标 moq_applied；
//   - 按供应商分组，不同供应商绝不混在同一张 PO；
//   - 默认 apply=false 只出方案（幂等、可反复演），apply=true 才真建 RFQ 草稿；
//   - 建单统一走 createPurchaseOrder（与页面同一条写链路 + 校验），
//     再补写 origin=tag，便于按单溯源和一键回滚；
//   - 每次生成/回滚写一条 biz_audit_log（object_type=purchase_split）。
// ============================================================================

import { Hono } from 'hono';

import type { Variables } from '../web-context.js';
import { authMiddleware } from '../middleware/auth.js';
import type { AuthUser } from '../types.js';
import { BusinessError } from '../services/erp-odoo.js';
import { odooCallKw } from '../services/odoo-client.js';
import { createPurchaseOrder } from '../services/erp-odoo-purchase.js';
import { writeAudit } from '../services/business/shared.js';

const split = new Hono<{ Variables: Variables }>();
split.use('*', authMiddleware);

type M2O = [number, string] | false | null | undefined;

interface ProductRow {
  id: number;
  name: string;
  default_code?: string | false;
  product_tmpl_id: M2O;
  qty_available?: number;
}

interface SupplierRow {
  id: number;
  partner_id: M2O;
  price: number;
  delay: number;
  min_qty: number;
  product_tmpl_id: M2O;
}

interface InputItem {
  product: string;
  qty: number;
}

const norm = (s: unknown): string =>
  String(s ?? '').toLowerCase().replace(/[\s【】（）()·,，、/\\_\-]+/g, '').trim();

const ymd = (d: Date): string =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

const idOf = (v: M2O): number | null => (Array.isArray(v) ? Number(v[0]) : null);
const nameOf = (v: M2O): string => (Array.isArray(v) ? String(v[1] || '') : '');

/** 按名称/料号解析产品：精确 > 料号 > 唯一包含；多义时报错，绝不猜。 */
function pickProduct(rows: ProductRow[], key: string): ProductRow {
  const k = norm(key);
  if (!k) throw new BusinessError('订单行的 product 不能为空');
  const exact = rows.find((r) => norm(r.name) === k);
  if (exact) return exact;
  const byCode = rows.find((r) => norm(r.default_code) === k);
  if (byCode) return byCode;
  const cand = rows.filter(
    (r) => norm(r.name).includes(k) || k.includes(norm(r.name)) || (norm(r.default_code) && norm(r.default_code).includes(k)),
  );
  if (!cand.length) throw new BusinessError(`找不到产品「${key}」（可先查 GET /api/erp/products）`);
  if (cand.length > 1) {
    const scored = cand
      .map((r) => ({ r, d: Math.abs(norm(r.name).length - k.length) }))
      .sort((a, b) => a.d - b.d);
    if (scored[0].d === scored[1].d) {
      throw new BusinessError(
        `产品「${key}」匹配到多个：${cand.map((r) => r.name).slice(0, 5).join('、')}；请写全名或料号`,
      );
    }
    return scored[0].r;
  }
  return cand[0];
}

interface PlanLine {
  product: string;
  product_id: number;
  /** 🔴 createPurchaseOrder 的 lines.product_id 要的是「模板 id」：它内部会
   *  resolveVariantOfTemplate() 再转一次变体。传变体 id 会被当成模板 id 二次转换，
   *  实测把无缝钢管挂成了椭圆法兰（两个序列不保证相等）。 */
  template_id: number;
  sku: string;
  requested_qty: number;
  on_hand: number;
  net_qty: number;
  purchase_qty: number;
  moq_applied: boolean;
  vendor_id: number;
  vendor: string;
  price: number;
  delay_days: number;
  amount: number;
  lead_exceeded: boolean;
  candidates: Array<{ vendor: string; price: number; delay_days: number }>;
}

interface Plan {
  order_no: string;
  need_by: string | null;
  window_days: number | null;
  today: string;
  lines: PlanLine[];
  skipped: Array<{ product: string; requested_qty: number; on_hand: number; reason: string }>;
  groups: Array<{
    vendor_id: number;
    vendor: string;
    lines: PlanLine[];
    amount: number;
    max_delay_days: number;
  }>;
  total_amount: number;
  warnings: string[];
}

async function buildPlan(body: Record<string, unknown>): Promise<Plan> {
  const rawItems = Array.isArray(body.items) ? body.items : [];
  if (!rawItems.length) {
    throw new BusinessError('请给 items:[{product:"产品名或料号", qty:数量}]（对话里录入的订单行）');
  }
  const items: InputItem[] = rawItems
    .map((x) => {
      const o = (x || {}) as Record<string, unknown>;
      return {
        product: String(o.product ?? o.material ?? o.name ?? '').trim(),
        qty: Number(o.qty ?? o.quantity ?? 0),
      };
    })
    .filter((it) => it.product && Number.isFinite(it.qty) && it.qty > 0);
  if (!items.length) throw new BusinessError('没有有效的订单行（qty 必须 > 0）');

  const today = new Date();
  const todayStr = ymd(today);
  const needBy = body.need_by ? String(body.need_by).slice(0, 10) : null;
  let windowDays: number | null = null;
  if (needBy) {
    const t0 = new Date(`${todayStr}T00:00:00`);
    const t1 = new Date(`${needBy}T00:00:00`);
    if (Number.isNaN(t1.getTime())) throw new BusinessError('need_by 需为 YYYY-MM-DD');
    windowDays = Math.round((t1.getTime() - t0.getTime()) / 86400000);
  }

  const [products, suppliers] = await Promise.all([
    odooCallKw<ProductRow[]>('product.product', 'search_read', [[['active', '=', true]]], {
      fields: ['name', 'default_code', 'product_tmpl_id', 'qty_available'],
      limit: 800,
    }),
    odooCallKw<SupplierRow[]>('product.supplierinfo', 'search_read', [[]], {
      fields: ['partner_id', 'price', 'delay', 'min_qty', 'product_tmpl_id'],
      limit: 600,
    }),
  ]);

  const lines: PlanLine[] = [];
  const skipped: Plan['skipped'] = [];
  const warnings: string[] = [];

  for (const it of items) {
    const p = pickProduct(products, it.product);
    const tmplId = idOf(p.product_tmpl_id);
    const onHand = Number(p.qty_available || 0);
    const net = Math.max(0, it.qty - onHand);
    if (net <= 0) {
      skipped.push({
        product: p.name,
        requested_qty: it.qty,
        on_hand: onHand,
        reason: '现有库存满足，无需采购',
      });
      continue;
    }
    const pool = suppliers
      .filter((s) => tmplId != null && idOf(s.product_tmpl_id) === tmplId && idOf(s.partner_id) != null)
      .map((s) => ({
        vendor_id: idOf(s.partner_id) as number,
        vendor: nameOf(s.partner_id),
        price: Number(s.price || 0),
        delay_days: Number(s.delay || 0),
        moq: Number(s.min_qty || 0),
      }))
      .sort((a, b) => a.price - b.price || a.delay_days - b.delay_days);
    if (!pool.length) {
      // fail-closed：没有供应商价目就不下单（与另外平台同口径）
      throw new BusinessError(
        `产品「${p.name}」没有供应商价目（product.supplierinfo 为空）——请先维护供应商价目，再走自动拆单`,
      );
    }
    let chosen = pool[0];
    if (windowDays != null) {
      const inWindow = pool.filter((s) => s.delay_days <= windowDays);
      if (inWindow.length) chosen = inWindow[0];
      else chosen = pool.slice().sort((a, b) => a.delay_days - b.delay_days || a.price - b.price)[0];
    }
    const purchaseQty = Math.max(net, chosen.moq);
    const leadExceeded = windowDays != null && chosen.delay_days > windowDays;
    if (leadExceeded) {
      warnings.push(
        `「${p.name}」唯一/最快供应商 ${chosen.vendor} 交期 ${chosen.delay_days} 天 > 窗口 ${windowDays} 天，按最快下单但需人工催交`,
      );
    }
    lines.push({
      product: p.name,
      product_id: p.id,
      template_id: tmplId ?? p.id,
      sku: String(p.default_code || ''),
      requested_qty: it.qty,
      on_hand: onHand,
      net_qty: net,
      purchase_qty: purchaseQty,
      moq_applied: purchaseQty > net,
      vendor_id: chosen.vendor_id,
      vendor: chosen.vendor,
      price: chosen.price,
      delay_days: chosen.delay_days,
      amount: Math.round(purchaseQty * chosen.price * 100) / 100,
      lead_exceeded: leadExceeded,
      candidates: pool.map((s) => ({ vendor: s.vendor, price: s.price, delay_days: s.delay_days })),
    });
  }

  if (!lines.length) {
    warnings.push('订单全部由现有库存满足，未生成任何采购单');
  }

  const byVendor = new Map<number, PlanLine[]>();
  for (const l of lines) {
    if (!byVendor.has(l.vendor_id)) byVendor.set(l.vendor_id, []);
    byVendor.get(l.vendor_id)!.push(l);
  }
  const groups = [...byVendor.entries()].map(([vendorId, ls]) => ({
    vendor_id: vendorId,
    vendor: ls[0].vendor,
    lines: ls,
    amount: Math.round(ls.reduce((s, l) => s + l.amount, 0) * 100) / 100,
    max_delay_days: Math.max(...ls.map((l) => l.delay_days)),
  }));

  return {
    order_no: String(body.order_no || '').trim(),
    need_by: needBy,
    window_days: windowDays,
    today: todayStr,
    lines,
    skipped,
    groups,
    total_amount: Math.round(lines.reduce((s, l) => s + l.amount, 0) * 100) / 100,
    warnings,
  };
}

/** 预计/最晚到货日：给了 need_by 就用它（倒排口径），否则按最慢供应商正排。 */
function plannedDateOf(plan: Plan): string | null {
  if (plan.need_by) return plan.need_by;
  if (!plan.groups.length) return null;
  const maxDelay = Math.max(...plan.groups.map((g) => g.max_delay_days));
  const d = new Date(`${plan.today}T00:00:00`);
  d.setDate(d.getDate() + maxDelay);
  return ymd(d);
}

function summaryOf(plan: Plan, mode: 'preview' | 'applied', orders: string[]): string {
  const head = `订单${plan.order_no ? ` ${plan.order_no}` : ''}共 ${plan.lines.length + plan.skipped.length} 行：`
    + `${plan.skipped.length} 行库存满足不采购，${plan.lines.length} 行需采购，按供应商拆成 ${plan.groups.length} 张采购单`
    + `，合计 ${plan.total_amount} 元`;
  const detail = plan.groups.map((g, i) => {
    const no = orders[i] ? ` → ${orders[i]}` : '';
    return `${g.vendor}：${g.lines.map((l) => `${l.product}×${l.purchase_qty}@${l.price}`).join('、')}（${g.amount} 元${no}）`;
  });
  const warn = plan.warnings.length ? `；预警：${plan.warnings.join('；')}` : '';
  return `${mode === 'applied' ? '已生成' : '方案（未落单）'}｜${head}。${detail.join('。')}${warn}`;
}

/**
 * POST /api/erp/purchase-split
 * body: { order_no?, need_by?, items:[{product,qty}], apply?:false, ref? }
 */
split.post('/purchase-split', async (c) => {
  const user = c.get('user') as AuthUser;
  let body: Record<string, unknown>;
  try {
    body = (await c.req.json()) as Record<string, unknown>;
  } catch {
    return c.json({ error: 'body 需为 JSON' }, 400);
  }
  const apply = body.apply === true || body.apply === 'true';

  let plan: Plan;
  try {
    plan = await buildPlan(body);
  } catch (e) {
    if (e instanceof BusinessError) return c.json({ error: e.message }, 400);
    return c.json({ error: '拆单计算失败', detail: String((e as Error).message).slice(0, 200) }, 502);
  }

  const plannedDate = plannedDateOf(plan);
  const tag = `agent:SPLIT-${Date.now()}-${String(body.ref || plan.order_no || 'DIALOG').replace(/[^A-Za-z0-9_-]/g, '')}`;
  const created: Array<{
    id: string;
    order_no: string;
    vendor: string;
    lines: number;
    amount: number;
    state: string;
    warnings: string[];
  }> = [];

  if (apply) {
    try {
      for (const g of plan.groups) {
        const r = await createPurchaseOrder({
          partner_id: `odoo:${g.vendor_id}`,
          order_date: plan.today,
          expected_date: plannedDate || plan.today,
          notes: `按供应商自动拆单 | tag=${tag} | 来源订单=${plan.order_no || '对话录入'} | 最晚到货=${plannedDate || '—'}`,
          lines: g.lines.map((l) => ({
            product_name: l.product,
            product_id: `odoo:${l.template_id}`,
            qty: l.purchase_qty,
            unit_price: l.price,
          })),
        });
        const po = r.data;
        const poNo = String(po.order_no || '');
        const poId = Number(String(po.id || '').replace(/^odoo:/, ''));
        if (poId > 0) {
          // origin 带 tag：ERP 里能看出这张采购单接哪张订单来的，也方便按 tag 精确回滚
          await odooCallKw('purchase.order', 'write', [[poId], { origin: tag }]);
        }
        created.push({
          id: po.id,
          order_no: poNo,
          vendor: g.vendor,
          lines: g.lines.length,
          amount: g.amount,
          state: po.status || '草稿',
          warnings: r.warnings,
        });
      }
    } catch (e) {
      // 建单中途失败：把已建单号带回， caller 可用 rollback 清理，不留半套脏数据
      if (created.length) {
        return c.json(
          {
            ok: false,
            error: '拆单建单中途失败',
            detail: String((e as Error).message).slice(0, 200),
            tag,
            partial_orders: created,
          },
          502,
        );
      }
      if (e instanceof BusinessError) return c.json({ error: e.message }, 400);
      return c.json({ error: '拆单建单失败', detail: String((e as Error).message).slice(0, 200) }, 502);
    }
  }

  const orders = created.map((o) => o.order_no);
  const summary = summaryOf(plan, apply ? 'applied' : 'preview', orders);
  try {
    writeAudit({
      ownerUserId: user.id,
      actorId: user.id,
      actorKind: 'user',
      objectType: 'purchase_split',
      objectId: tag,
      action: apply ? 'purchase_split.apply' : 'purchase_split.preview',
      afterSummary: `${summary} | orders=${orders.join(',')}`,
    });
  } catch {
    // 审计失败不阻断主流程
  }

  return c.json({
    ok: true,
    mode: apply ? 'applied' : 'preview',
    tag,
    order_no: plan.order_no,
    need_by: plan.need_by,
    window_days: plan.window_days,
    planned_date: plannedDate,
    stock_check: plan.skipped,
    sourcing: plan.lines.map((l) => ({
      product: l.product,
      requested_qty: l.requested_qty,
      on_hand: l.on_hand,
      net_qty: l.net_qty,
      purchase_qty: l.purchase_qty,
      moq_applied: l.moq_applied,
      vendor: l.vendor,
      price: l.price,
      delay_days: l.delay_days,
      amount: l.amount,
      lead_exceeded: l.lead_exceeded,
      candidates: l.candidates,
    })),
    groups: plan.groups.map((g) => ({
      vendor: g.vendor,
      vendor_id: g.vendor_id,
      amount: g.amount,
      lines: g.lines.map((l) => ({ product: l.product, qty: l.purchase_qty, price: l.price, amount: l.amount })),
    })),
    purchase_order_count: created.length,
    purchase_orders: created,
    total_amount: plan.total_amount,
    warnings: plan.warnings,
    card: summary,
  }, apply ? 201 : 200);
});

/** POST /api/erp/purchase-split/rollback  body: { tag } —— 只删本次拆单生成的草稿单。 */
split.post('/purchase-split/rollback', async (c) => {
  const user = c.get('user') as AuthUser;
  let body: Record<string, unknown>;
  try {
    body = (await c.req.json()) as Record<string, unknown>;
  } catch {
    return c.json({ error: 'body 需为 JSON' }, 400);
  }
  const tag = String(body.tag || '').trim();
  if (!/^agent:SPLIT-[A-Za-z0-9_-]+$/.test(tag)) {
    return c.json({ error: 'tag 必须是本次拆单返回的 agent:SPLIT-… 标记' }, 400);
  }
  try {
    const ids = (await odooCallKw<number[]>('purchase.order', 'search', [[['origin', '=', tag]]])) || [];
    const rows = ids.length
      ? ((await odooCallKw<Array<{ id: number; name: string; state: string }>>(
          'purchase.order', 'read', [ids], { fields: ['name', 'state'] },
        )) || [])
      : [];
    const blocked = rows.filter((r) => !['draft', 'cancel'].includes(r.state));
    if (blocked.length) {
      return c.json(
        { ok: false, error: '以下采购单已非草稿状态，拒绝自动删除（请人工处理）', orders: blocked },
        409,
      );
    }
    if (ids.length) {
      for (const id of ids) {
        try { await odooCallKw('purchase.order', 'button_cancel', [[id]]); } catch { /* draft 可直删 */ }
      }
      await odooCallKw('purchase.order', 'unlink', [ids]);
    }
    try {
      writeAudit({
        ownerUserId: user.id,
        actorId: user.id,
        actorKind: 'user',
        objectType: 'purchase_split',
        objectId: tag,
        action: 'purchase_split.rollback',
        afterSummary: `removed=${ids.length} names=${rows.map((r) => r.name).join(',')}`,
      });
    } catch { /* ignore */ }
    return c.json({ ok: true, tag, removed: ids.length, names: rows.map((r) => r.name) });
  } catch (e) {
    return c.json({ error: '回滚失败', detail: String((e as Error).message).slice(0, 200) }, 502);
  }
});

export default split;
