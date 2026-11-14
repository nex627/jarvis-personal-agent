// HC-OWN ──────────────────────────────────────────────────────────────────
// 库存域：erp_stock_moves → stock.move / stock.picking / stock.quant
//
// 🔴 核心取舍：**不提供「删除流水」**。
//    Odoo 的 done 流水是库存账的原始凭证，删掉会让期末数量对不上，
//    而且没有任何「删除」能表达「这笔货其实没动过」——
//    正确做法是记一笔反向调整（本文件用 `reverseStockMove` 实现）。
//    所以 DELETE 端点返回 400 并给出替代动作，而不是假装删成功。
// ──────────────────────────────────────────────────────────────────────────

import { odooCallKw } from './odoo-client.js';
import { logger } from '../logger.js';
import {
  BusinessError,
  WriteOutcome,
  parseOdooId,
  m2oId,
  m2oName,
  engineId,
  todayStr,
  runWizardIfAny,
} from './erp-odoo.js';

export interface StockLevelEngine {
  product_id: string;
  sku: string;
  product_name: string;
  unit: string;
  stock_qty: number;
  _source?: 'odoo';
}

export interface StockMoveEngine {
  id: string;
  owner_user_id: string;
  product_id: string;
  product_name: string;
  sku: string;
  move_type: string;
  qty: number;
  move_date: string;
  ref_type: string;
  ref_id: string | null;
  ref_no: string;
  note: string;
  updated_at: string;
  _source?: 'odoo';
}

/** 库存余额：产品模板的 qty_available（已含所有内部库位、已扣预留）。 */
export async function listStockLevels(opts: { q?: string; limit?: number } = {}): Promise<StockLevelEngine[]> {
  // 🔴 必须过滤 active：归档产品（如批量导入后又归档的测试件）不该出现在库存页，
  //    否则会多出一堆「库存 0」的空行，而 quant 里根本没有它们（实测 10 条 vs 8 行）。
  const domain: unknown[] = [['is_storable', '=', true], ['active', '=', true]];
  if (opts.q) domain.push('|', ['name', 'ilike', opts.q], ['default_code', 'ilike', opts.q]);
  const rows = (await odooCallKw('product.template', 'search_read', [domain], {
    fields: ['id', 'name', 'default_code', 'uom_id', 'qty_available'],
    limit: opts.limit ?? 500,
    order: 'default_code',
  })) as Array<{
    id: number;
    name: string;
    default_code?: string | false;
    uom_id?: [number, string] | false;
    qty_available?: number;
  }>;
  return rows.map((r) => ({
    product_id: engineId(r.id),
    sku: String(r.default_code || ''),
    product_name: String(r.name || ''),
    unit: m2oName(r.uom_id) || '件',
    stock_qty: Number(r.qty_available || 0),
    _source: 'odoo' as const,
  }));
}

/** 出入库方向：按来源/去向库位的用途判定，与本地 move_type 对齐。 */
function moveTypeOf(srcUsage: string, destUsage: string): string {
  if (destUsage === 'customer') return '出库';
  if (srcUsage === 'supplier') return '入库';
  if (srcUsage === 'production') return '入库';
  if (destUsage === 'production') return '出库';
  if (srcUsage === 'inventory' || destUsage === 'inventory') return '调整';
  return '调整';
}

/** 库存流水：只读 done 的移动（草稿/取消的不算账）。 */
export async function listStockMoves(opts: {
  productId?: string;
  moveType?: string;
  limit?: number;
} = {}): Promise<StockMoveEngine[]> {
  const domain: unknown[] = [['state', '=', 'done']];
  const tmplId = parseOdooId(opts.productId);
  if (tmplId != null) {
    // 前端传的是模板 id，stock.move 用的是变体 id ⇒ 先翻译
    const variants = (await odooCallKw('product.product', 'search_read',
      [[['product_tmpl_id', '=', tmplId]]], { fields: ['id'], limit: 5 },
    )) as Array<{ id: number }>;
    const vids = variants.map((v) => v.id);
    if (!vids.length) return [];
    domain.push(['product_id', 'in', vids]);
  }

  const rows = (await odooCallKw('stock.move', 'search_read', [domain], {
    fields: ['id', 'product_id', 'product_uom_qty', 'quantity', 'date', 'reference',
      'picking_id', 'location_id', 'location_dest_id', 'origin', 'write_date'],
    limit: opts.limit ?? 500,
    order: 'date desc, id desc',
  })) as Array<{
    id: number;
    product_id?: [number, string] | false;
    product_uom_qty?: number;
    quantity?: number;
    date?: string | false;
    reference?: string | false;
    picking_id?: [number, string] | false;
    location_id?: [number, string] | false;
    location_dest_id?: [number, string] | false;
    origin?: string | false;
    write_date?: string;
  }>;

  // 补产品模板 id / SKU / 名称，以及库位用途（决定 入库/出库/调整）
  const variantIds = [...new Set(rows.map((r) => m2oId(r.product_id)).filter((x): x is number => x != null))];
  const locIds = [...new Set([
    ...rows.map((r) => m2oId(r.location_id)),
    ...rows.map((r) => m2oId(r.location_dest_id)),
  ].filter((x): x is number => x != null))];

  const variantInfo = new Map<number, { tmpl: number; sku: string; name: string }>();
  if (variantIds.length) {
    const vs = (await odooCallKw('product.product', 'read', [variantIds], {
      fields: ['id', 'default_code', 'name', 'product_tmpl_id'],
    })) as Array<{
      id: number;
      default_code?: string | false;
      name?: string | false;
      product_tmpl_id?: [number, string] | false;
    }>;
    for (const v of vs) {
      variantInfo.set(v.id, {
        tmpl: m2oId(v.product_tmpl_id) ?? 0,
        sku: String(v.default_code || ''),
        name: String(v.name || ''),
      });
    }
  }
  const locUsage = new Map<number, string>();
  if (locIds.length) {
    const ls = (await odooCallKw('stock.location', 'read', [locIds], {
      fields: ['id', 'usage'],
    })) as Array<{ id: number; usage: string }>;
    for (const l of ls) locUsage.set(l.id, String(l.usage || ''));
  }

  const mapped = rows.map((r) => {
    const pid = m2oId(r.product_id) ?? 0;
    const info = variantInfo.get(pid);
    const src = locUsage.get(m2oId(r.location_id) ?? -1) || '';
    const dest = locUsage.get(m2oId(r.location_dest_id) ?? -1) || '';
    const pickId = m2oId(r.picking_id);
    return {
      id: engineId(r.id),
      owner_user_id: '',
      product_id: info?.tmpl ? engineId(info.tmpl) : '',
      product_name: info?.name || m2oName(r.product_id),
      sku: info?.sku || '',
      move_type: moveTypeOf(src, dest),
      qty: Number(r.quantity ?? r.product_uom_qty ?? 0),
      move_date: String(r.date || '').slice(0, 10),
      ref_type: src === 'supplier' ? 'purchase' : dest === 'customer' ? 'sales' : 'manual',
      ref_id: pickId ? engineId(pickId) : null,
      ref_no: String(r.reference || r.origin || ''),
      note: String(r.origin || ''),
      updated_at: String(r.write_date || ''),
      _source: 'odoo' as const,
    };
  });
  return opts.moveType ? mapped.filter((m) => m.move_type === opts.moveType) : mapped;
}

/** 模板 id → 变体 id + 单位。Odoo 的库存动作全部作用在变体上。 */
async function resolveVariant(tmplId: number): Promise<{ id: number; uomId: number | null }> {
  const variants = (await odooCallKw('product.product', 'search_read',
    [[['product_tmpl_id', '=', tmplId]]], { fields: ['id', 'uom_id'], limit: 1 },
  )) as Array<{ id: number; uom_id?: [number, string] | false }>;
  if (!variants.length) throw new BusinessError('产品不存在或已归档');
  return { id: variants[0].id, uomId: m2oId(variants[0].uom_id) };
}

async function pickingTypeId(code: 'incoming' | 'outgoing'): Promise<number> {
  const rows = (await odooCallKw('stock.picking.type', 'search_read',
    [[['code', '=', code]]], { fields: ['id'], limit: 1 },
  )) as Array<{ id: number }>;
  if (!rows.length) throw new BusinessError('系统里没有对应的作业类型，无法建出入库单');
  return rows[0].id;
}

/** 手动入库/出库：建一张单动作业单并立即确认（等价本地的「记一条流水」）。 */
async function createMoveViaPicking(
  tmplId: number,
  moveType: '入库' | '出库',
  qty: number,
  moveDate: string,
  note: string,
): Promise<{ pickingId: number; pickingNo: string }> {
  const variant = await resolveVariant(tmplId);
  const typeId = await pickingTypeId(moveType === '入库' ? 'incoming' : 'outgoing');
  const type = (await odooCallKw('stock.picking.type', 'read', [[typeId]], {
    fields: ['default_location_src_id', 'default_location_dest_id'],
  })) as Array<{
    default_location_src_id?: [number, string] | false;
    default_location_dest_id?: [number, string] | false;
  }>;
  const src = m2oId(type[0]?.default_location_src_id);
  const dest = m2oId(type[0]?.default_location_dest_id);
  if (!src || !dest) throw new BusinessError('作业类型的默认库位缺失，无法建单');

  const origin = (note || `ERP 手工${moveType}`).slice(0, 120);
  const pickingId = (await odooCallKw('stock.picking', 'create', [{
    picking_type_id: typeId,
    location_id: src,
    location_dest_id: dest,
    origin,
    scheduled_date: `${moveDate} 00:00:00`,
    move_ids: [[0, 0, {
      product_id: variant.id,
      product_uom_qty: qty,
      product_uom: variant.uomId,
      location_id: src,
      location_dest_id: dest,
    }]],
  }])) as number;

  // 立即确认（不确认就只是「待办单」，库存不会动）
  await odooCallKw('stock.picking', 'action_confirm', [[pickingId]]);
  const moves = (await odooCallKw('stock.move', 'search_read',
    [[['picking_id', '=', pickingId]]], { fields: ['id', 'product_uom_qty'], limit: 10 },
  )) as Array<{ id: number; product_uom_qty: number }>;
  for (const m of moves) {
    await odooCallKw('stock.move', 'write', [[m.id], {
      quantity: Number(m.product_uom_qty || qty),
      picked: true,
    }]);
  }
  const res = await odooCallKw('stock.picking', 'button_validate', [[pickingId]]);
  await runWizardIfAny(res, { activeModel: 'stock.picking', activeIds: [pickingId] });

  const after = (await odooCallKw('stock.picking', 'read', [[pickingId]], {
    fields: ['name', 'state'],
  })) as Array<{ name: string; state: string }>;
  if (after[0]?.state !== 'done') {
    throw new BusinessError(`出入库单 ${after[0]?.name} 未能确认（状态 ${after[0]?.state}），库存未变动`);
  }
  return { pickingId, pickingNo: after[0].name };
}

/** 盘点调整：直接改库存数量（Odoo 会生成 inventory 类型的流水）。 */
async function createAdjustment(
  tmplId: number,
  qty: number,
  note: string,
): Promise<number> {
  const variant = await resolveVariant(tmplId);
  const wh = (await odooCallKw('stock.warehouse', 'search_read', [[]], {
    fields: ['id', 'lot_stock_id'], limit: 1,
  })) as Array<{ id: number; lot_stock_id?: [number, string] | false }>;
  const stockLoc = m2oId(wh[0]?.lot_stock_id);
  if (!stockLoc) throw new BusinessError('找不到主库存库位，无法调整');

  const quants = (await odooCallKw('stock.quant', 'search_read',
    [[['product_id', '=', variant.id], ['location_id', '=', stockLoc]]],
    { fields: ['id', 'quantity'], limit: 1 },
  )) as Array<{ id: number; quantity: number }>;

  let quantId: number;
  if (quants.length) {
    quantId = quants[0].id;
    await odooCallKw('stock.quant', 'write', [[quantId], {
      inventory_quantity: Number(quants[0].quantity || 0) + qty,
    }]);
  } else {
    quantId = (await odooCallKw('stock.quant', 'create', [{
      product_id: variant.id,
      location_id: stockLoc,
      inventory_quantity: qty,
    }])) as number;
  }
  await odooCallKw('stock.quant', 'action_apply_inventory', [[quantId]]);
  logger.info({ tmplId, qty, note }, '[erp-odoo] stock adjusted');
  return quantId;
}

export async function createStockMove(
  body: Record<string, unknown>,
): Promise<WriteOutcome<{ id: string; ref_no: string; move_type: string }>> {
  const moveType = String(body.move_type || '').trim();
  if (!['入库', '出库', '调整'].includes(moveType)) {
    throw new BusinessError('move_type 必须为 入库/出库/调整');
  }
  const qty = Number(body.qty ?? 0);
  if (!(qty > 0)) throw new BusinessError('数量必须大于 0');

  const tmplId = parseOdooId(String(body.product_id || ''));
  if (tmplId == null) throw new BusinessError('请选择产品（需为本系统产品）');

  // 本地「调整」是带方向的数量（正=盘盈），Odoo 的盘点也是数量；保持一致
  const direction = String(body.direction || '').trim();
  const signedQty = moveType === '出库'
    ? -Math.abs(qty)
    : moveType === '入库'
      ? Math.abs(qty)
      : direction === '减' ? -Math.abs(qty) : Math.abs(qty);

  const moveDate = String(body.move_date || '').trim().slice(0, 10) || todayStr();
  const note = String(body.note || '').trim();

  const warnings: string[] = [];
  if (moveType === '调整') {
    await createAdjustment(tmplId, signedQty, note);
    warnings.push('盘点调整已按库存数量直接修正（系统内记为盘点调整流水）');
    return {
      data: { id: engineId(tmplId), ref_no: '盘点调整', move_type: moveType },
      warnings,
    };
  }
  const r = await createMoveViaPicking(tmplId, moveType as '入库' | '出库', qty, moveDate, note);
  return {
    data: { id: engineId(r.pickingId), ref_no: r.pickingNo, move_type: moveType },
    warnings,
  };
}

/**
 * 撤销一条流水 → 生成一笔反向调整（**不删除**原流水）。
 * 见文件头：删除会让库存账失去凭据，反向调整才是正确表达。
 */
export async function reverseStockMove(
  rawId: string,
): Promise<WriteOutcome<{ id: string; reversed: boolean }>> {
  const id = parseOdooId(rawId);
  if (id == null) throw new BusinessError('该流水不是本系统的单据');

  const rows = (await odooCallKw('stock.move', 'read', [[id]], {
    fields: ['id', 'state', 'product_id', 'quantity', 'product_uom_qty', 'location_id', 'location_dest_id', 'origin'],
  })) as Array<{
    id: number;
    state: string;
    product_id?: [number, string] | false;
    quantity?: number;
    product_uom_qty?: number;
    location_id?: [number, string] | false;
    location_dest_id?: [number, string] | false;
    origin?: string | false;
  }>;
  if (!rows.length) throw new BusinessError('流水不存在');
  const mv = rows[0];
  if (mv.state !== 'done') throw new BusinessError('该流水未完成，没有库存影响，无需撤销');

  const variantId = m2oId(mv.product_id);
  if (!variantId) throw new BusinessError('流水缺少产品信息，无法撤销');
  const variant = (await odooCallKw('product.product', 'read', [[variantId]], {
    fields: ['product_tmpl_id'],
  })) as Array<{ product_tmpl_id?: [number, string] | false }>;
  const tmplId = m2oId(variant[0]?.product_tmpl_id);
  if (!tmplId) throw new BusinessError('找不到产品模板，无法撤销');

  const qty = Math.abs(Number(mv.quantity ?? mv.product_uom_qty ?? 0));
  const src = m2oId(mv.location_id) ?? 0;
  const dest = m2oId(mv.location_dest_id) ?? 0;
  const usages = (await odooCallKw('stock.location', 'read', [[src, dest]], {
    fields: ['id', 'usage'],
  })) as Array<{ id: number; usage: string }>;
  const usageOf = new Map(usages.map((u) => [u.id, u.usage]));
  const type = moveTypeOf(usageOf.get(src) || '', usageOf.get(dest) || '');
  // 反向：原来的入库要出库，原来的出库要入库；调整则反向调整
  const reverseType: '入库' | '出库' | '调整' =
    type === '入库' ? '出库' : type === '出库' ? '入库' : '调整';

  const note = `撤销流水 #${id}（原单 ${String(mv.origin || '')}）`;
  if (reverseType === '调整') {
    await createAdjustment(tmplId, type === '调整' ? -qty : qty, note);
  } else {
    await createMoveViaPicking(tmplId, reverseType, qty, todayStr(), note);
  }
  return {
    data: { id: rawId, reversed: true },
    warnings: [`已生成反向${reverseType} ${qty}（原流水保留，系统内不允许删除已过账流水）`],
  };
}
