// ============================================================================
// 对话收单 → AI 完成入库（文字 / 图片两条输入通道，同一条写链路）
//
//   背景：演示脚本 4.1「送货单交 AI 自动入库」此前被判为「自动录入未接」。
//   实际上平台侧三样东西都在：
//     ① 会话图片附件：POST /api/messages 的 attachments → collectMessageImages
//        → containerInput.images → Claude Agent SDK 的 image content block；
//        当前 provider（DeepSeek anthropic 兼容端点）实测能读中文单据文字；
//     ② Odoo 真实待入库单 stock.picking（incoming / assigned）与 move 行；
//     ③ button_validate + runWizardIfAny（已有「判 action / 回读状态」封装）。
//   缺的只是把「对话里的一张送货单」翻译成结构化字段、匹配到单、真正完成入库。
//
//   设计取舍：
//   - 输入是 AI 从文字或图片里提取的字段：doc_no / po_no / vendor / items；
//     端点不猜单据，匹配不到就明确报错并列出可入库单；
//   - 默认 apply=false 只出方案（幂等、可反复演）；apply=true 才真完成入库；
//     这是「破坏性动作必须显式确认」的落点；
//   - 只按单据数量全量收货（演示口径），数量不一致直接 400，避免产生欠单
//     这种难以自动回滚的副作用；
//   - apply 前把 picking / move / move.line / quant / valuation.layer 的 before
//     快照写入本地表，`/rollback` 按 tag 精确恢复，演示完可一键回到基线；
//   - 每次 preview / apply / rollback 都写 biz_audit_log（object_type=inbound_receipt）。
// ============================================================================

import { Hono } from 'hono';

import type { Variables } from '../web-context.js';
import { authMiddleware } from '../middleware/auth.js';
import type { AuthUser } from '../types.js';
import { BusinessError, runWizardIfAny } from '../services/erp-odoo.js';
import { odooCallKw } from '../services/odoo-client.js';
import { writeAudit } from '../services/business/shared.js';
import { getDb } from '../db.js';

const receipt = new Hono<{ Variables: Variables }>();
receipt.use('*', authMiddleware);

type M2O = [number, string] | false | null | undefined;

interface InputItem {
  product?: string;
  qty?: number;
}

interface MoveRow {
  id: number;
  product_id: M2O;
  product_uom_qty: number;
  quantity: number;
  state: string;
  picked?: boolean;
}

interface PickingRow {
  id: number;
  name: string;
  state: string;
  partner_id: M2O;
  origin?: string | false;
  picking_type_id: M2O;
  location_dest_id: M2O;
  date_done?: string | false;
  move_ids?: number[];
  scheduled_date?: string | false;
}

interface QuantRow {
  id: number;
  product_id: M2O;
  location_id: M2O;
  lot_id?: M2O;
  quantity: number;
  reserved_quantity?: number;
}

interface MoveLineRow {
  id: number;
  product_id: M2O;
  lot_id: M2O;
  quantity: number;
}

interface UndoSnapshot {
  tag: string;
  picking_id: number;
  picking_name: string;
  before_state: string;
  before_date_done: string | null;
  moves: Array<{
    id: number;
    product_id: number;
    quantity: number;
    state: string;
    picked: boolean;
  }>;
  move_line_ids: number[];
  existing_move_lines: Array<{ id: number; lot_id: number | null; quantity: number }>;
  created_lot_ids: number[];
  valuation_ids: number[];
  quants: Array<{ id: number; product_id: number; location_id: number; quantity: number }>;
  created_at: string;
}

const norm = (s: unknown): string =>
  String(s ?? '').toLowerCase().replace(/[\s【】（）()·,，、/\\_\-×x*]+/g, '').trim();

const idOf = (v: M2O): number | null => (Array.isArray(v) ? Number(v[0]) : null);
const nameOf = (v: M2O): string => (Array.isArray(v) ? String(v[1] || '') : '');

const OPEN_STATES = ['assigned', 'confirmed', 'waiting', 'draft', 'partially_available'];

function ensureUndoTable(): void {
  getDb().exec(`
    CREATE TABLE IF NOT EXISTS inbound_receipt_undo (
      tag TEXT PRIMARY KEY,
      picking_id INTEGER NOT NULL,
      picking_name TEXT NOT NULL,
      snapshot TEXT NOT NULL,
      created_at TEXT NOT NULL
    )
  `);
}

function newTag(seed: string): string {
  const clean = String(seed || 'DEMO').replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 40);
  return `agent:RECEIPT-${Date.now()}-${clean}`;
}

async function incomingTypeIds(): Promise<number[]> {
  const rows = (await odooCallKw('stock.picking.type', 'search_read', [[['code', '=', 'incoming']]], {
    fields: ['id'], limit: 50,
  })) as Array<{ id: number }>;
  return rows.map((r) => r.id);
}

/** 读当前库存（按产品 + 目标库位），用于方案展示与回滚快照。 */
async function readQuants(productIds: number[], locationId: number): Promise<QuantRow[]> {
  if (!productIds.length || !locationId) return [];
  return (await odooCallKw('stock.quant', 'search_read', [
    [['product_id', 'in', productIds], ['location_id', '=', locationId]],
  ], { fields: ['id', 'product_id', 'location_id', 'lot_id', 'quantity', 'reserved_quantity'], limit: 200 })) as QuantRow[];
}

async function readIds(model: string, domain: unknown[], limit = 500): Promise<number[]> {
  return (await odooCallKw(model, 'search', [domain], { limit })) as number[];
}

/** 可选模型（如 stock.valuation.layer 依赖 stock_account 模块）缺失时返回空，不阻断入库。 */
async function safeIds(model: string, domain: unknown[], limit = 500): Promise<number[]> {
  try {
    return await readIds(model, domain, limit);
  } catch {
    return [];
  }
}

/** 用「单号 / 采购单号 / 供应商 / 明细」给待入库单打分，绝不模糊猜单。 */
async function resolvePicking(input: {
  doc_no?: string;
  po_no?: string;
  vendor?: string;
  items?: InputItem[];
}): Promise<{ picking: PickingRow; moves: MoveRow[]; candidates: string[] }> {
  const typeIds = await incomingTypeIds();
  if (!typeIds.length) throw new BusinessError('系统里没有收货作业类型，无法入库');

  const rows = (await odooCallKw('stock.picking', 'search_read', [
    [['picking_type_id', 'in', typeIds], ['state', '!=', 'cancel']],
  ], {
    fields: ['id', 'name', 'state', 'partner_id', 'origin', 'picking_type_id',
      'location_dest_id', 'date_done', 'move_ids', 'scheduled_date'],
    order: 'name asc', limit: 300,
  })) as PickingRow[];

  const docNo = norm(input.doc_no);
  const poNo = norm(input.po_no);
  const vendor = norm(input.vendor);

  // 单号精确命中优先；命中已完成的单要明确报错，不静默跳过
  if (docNo) {
    const exact = rows.filter((r) => norm(r.name) === docNo);
    if (!exact.length) throw new BusinessError(`找不到入库单「${input.doc_no}」（可先查 GET /api/erp/pickings?direction=incoming）`);
    const p = exact[0];
    if (p.state === 'done') throw new BusinessError(`入库单 ${p.name} 已经是完成状态，不能重复入库`);
    if (!OPEN_STATES.includes(p.state)) throw new BusinessError(`入库单 ${p.name} 状态 ${p.state}，不能入库`);
    return { picking: p, moves: await readMoves(p.id), candidates: exact.map((r) => r.name) };
  }

  const open = rows.filter((r) => OPEN_STATES.includes(r.state));
  const scored = open.map((p) => {
    let score = 0;
    if (poNo && norm(p.origin).includes(poNo)) score += 10;
    if (vendor && norm(nameOf(p.partner_id)).includes(vendor)) score += 4;
    return { p, score };
  }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score);

  if (!scored.length) {
    throw new BusinessError(
      `没有匹配到待入库单（可用：${open.map((p) => `${p.name}/${p.origin || '-'}/${nameOf(p.partner_id)}`).slice(0, 8).join('、') || '无'}）。请提供 doc_no 或 po_no`,
    );
  }
  if (!poNo && scored.length > 1 && scored[0].score === scored[1].score) {
    throw new BusinessError(`匹配到多张待入库单（${scored.map((x) => x.p.name).join('、')}），请明确 doc_no 或 po_no`);
  }
  const picked = scored[0].p;
  return {
    picking: picked,
    moves: await readMoves(picked.id),
    // 明细匹配在 matchLines() 里按送货单 items 逐行核对
    candidates: scored.map((x) => x.p.name),
  };
}

async function readMoves(pickingId: number): Promise<MoveRow[]> {
  return (await odooCallKw('stock.move', 'search_read', [[['picking_id', '=', pickingId]]], {
    fields: ['id', 'product_id', 'product_uom_qty', 'quantity', 'state', 'picked'],
    limit: 100,
  })) as MoveRow[];
}

/** 明细核对：产品名匹配 + 数量一致（演示只做全量收货，避免欠单）。 */
function matchLines(moves: MoveRow[], items: InputItem[] | undefined): Array<{
  move_id: number;
  product: string;
  product_id: number;
  expected: number;
  receiving: number;
  matched: boolean;
}> {
  const lines = moves.map((m) => {
    const pid = idOf(m.product_id) ?? 0;
    const nm = nameOf(m.product_id);
    return {
      move_id: m.id, product: nm, product_id: pid,
      expected: Number(m.product_uom_qty || 0), receiving: Number(m.product_uom_qty || 0), matched: false,
    };
  });
  if (!items?.length) return lines;

  for (const it of items) {
    const k = norm(it.product);
    if (!k) continue;
    const hit = lines.find((l) => norm(l.product).includes(k) || k.includes(norm(l.product)));
    if (!hit) throw new BusinessError(`送货单里的「${it.product}」不在这张入库单的明细中`);
    const qty = Number(it.qty || 0);
    if (qty && Math.abs(qty - hit.expected) > 0.0001) {
      throw new BusinessError(
        `「${it.product}」到货数量 ${qty} 与入库单应入数量 ${hit.expected} 不一致；演示口径只按单据数量全量入库，如需部分收货请到 Odoo 手工处理`,
      );
    }
    hit.matched = true;
  }
  return lines;
}

async function readMoveLines(pickingId: number): Promise<MoveLineRow[]> {
  return (await odooCallKw('stock.move.line', 'search_read', [[['picking_id', '=', pickingId]]], {
    fields: ['id', 'product_id', 'lot_id', 'quantity'], limit: 100,
  })) as MoveLineRow[];
}

/**
 * Odoo 里开了批次追踪的产品，button_validate 会要求 Lot/Serial number。
 * 优先复用该产品的现有批次；没有才建一个演示批次（并记录进快照供回滚删除）。
 */
async function ensureLotsForLines(pickingId: number, tag: string): Promise<{
  created_lot_ids: number[];
  assigned: Array<{ line_id: number; product_id: number; lot_id: number; lot_name: string }>;
}> {
  const lines = await readMoveLines(pickingId);
  const created: number[] = [];
  const assigned: Array<{ line_id: number; product_id: number; lot_id: number; lot_name: string }> = [];
  for (const l of lines) {
    if (idOf(l.lot_id)) continue;
    const pid = idOf(l.product_id) ?? 0;
    if (!pid) continue;
    const pp = (await odooCallKw('product.product', 'read', [[pid]], {
      fields: ['product_tmpl_id'],
    })) as Array<{ product_tmpl_id: M2O }>;
    const tmplId = idOf(pp[0]?.product_tmpl_id);
    if (!tmplId) continue;
    const pt = (await odooCallKw('product.template', 'read', [[tmplId]], {
      fields: ['tracking'],
    })) as Array<{ tracking?: string | false }>;
    const tracking = String(pt[0]?.tracking || 'none');
    if (tracking !== 'lot' && tracking !== 'serial') continue;

    const lots = (await odooCallKw('stock.lot', 'search_read', [[['product_id', '=', pid]]], {
      fields: ['id', 'name'], limit: 1,
    })) as Array<{ id: number; name: string }>;
    let lotId = lots[0]?.id ?? 0;
    let lotName = lots[0]?.name || '';
    if (!lotId) {
      lotName = `DEMO-${tag.slice(-14)}-${pid}`;
      lotId = (await odooCallKw('stock.lot', 'create', [{
        name: lotName, product_id: pid,
      }])) as number;
      created.push(lotId);
    }
    await odooCallKw('stock.move.line', 'write', [[l.id], {
      lot_id: lotId, quantity: Number(l.quantity || 0),
    }]);
    assigned.push({ line_id: l.id, product_id: pid, lot_id: lotId, lot_name: lotName });
  }
  return { created_lot_ids: created, assigned };
}

async function takeSnapshot(tag: string, p: PickingRow, moves: MoveRow[]): Promise<UndoSnapshot> {
  const destId = idOf(p.location_dest_id) ?? 0;
  const productIds = [...new Set(moves.map((m) => idOf(m.product_id) ?? 0).filter(Boolean))];
  const [quants, moveLines, valuationIds] = await Promise.all([
    readQuants(productIds, destId),
    readMoveLines(p.id),
    safeIds('stock.valuation.layer', [['stock_move_id', 'in', moves.map((m) => m.id)]]),
  ]);
  return {
    tag,
    picking_id: p.id,
    picking_name: p.name,
    before_state: p.state,
    before_date_done: p.date_done ? String(p.date_done) : null,
    moves: moves.map((m) => ({
      id: m.id,
      product_id: idOf(m.product_id) ?? 0,
      quantity: Number(m.quantity || 0),
      state: String(m.state || ''),
      picked: Boolean(m.picked),
    })),
    move_line_ids: moveLines.map((l) => l.id),
    existing_move_lines: moveLines.map((l) => ({
      id: l.id, lot_id: idOf(l.lot_id), quantity: Number(l.quantity || 0),
    })),
    created_lot_ids: [],
    valuation_ids: valuationIds,
    quants: quants.map((q) => ({
      id: q.id,
      product_id: idOf(q.product_id) ?? 0,
      location_id: idOf(q.location_id) ?? destId,
      quantity: Number(q.quantity || 0),
    })),
    created_at: new Date().toISOString(),
  };
}

function audit(user: AuthUser, action: string, tag: string, summary: string): void {
  try {
    writeAudit({
      ownerUserId: user.id,
      actorId: user.id,
      actorKind: 'user',
      objectType: 'inbound_receipt',
      objectId: tag,
      action,
      afterSummary: summary.slice(0, 900),
    });
  } catch { /* 审计失败不阻断主流程 */ }
}

/** 入口页：演示时可直接打开看用法与可入库单。 */
receipt.get('/inbound-receipt', async (c) => {
  try {
    const typeIds = await incomingTypeIds();
    const rows = (await odooCallKw('stock.picking', 'search_read', [
      [['picking_type_id', 'in', typeIds], ['state', 'in', OPEN_STATES]],
    ], { fields: ['name', 'origin', 'partner_id', 'state'], order: 'name asc', limit: 50 })) as PickingRow[];
    const list = rows.map((r) => `<li><b>${r.name}</b> · ${nameOf(r.partner_id) || '—'} · ${r.origin || '—'} · ${r.state}</li>`).join('');
    return c.html(`<!doctype html><html lang="zh"><head><meta charset="utf-8"><title>对话入库</title>
<style>body{font:16px/1.7 "Microsoft YaHei",sans-serif;max-width:900px;margin:36px auto;color:#222}
code{background:#f2f2f2;padding:2px 6px}h1{font-size:26px}table{border-collapse:collapse}td{border:1px solid #ccc;padding:6px 12px}</style></head><body>
<h1>对话收单 → AI 完成入库</h1>
<p>把送货单用<strong>文字</strong>或<strong>图片</strong>发到对话里，AI 提取字段后调用
<code>POST /api/erp/inbound-receipt</code>：默认 <code>apply=false</code> 只出方案，
确认后 <code>apply=true</code> 才真正把 Odoo 入库单校验为 done。</p>
<p>可填字段：<code>doc_no</code>（入库单号）/ <code>po_no</code>（采购单号）/ <code>vendor</code> /
<code>items:[{product,qty}]</code> / <code>source:"text"|"image"</code> / <code>image_ref</code>。</p>
<p>演示完调用 <code>POST /api/erp/inbound-receipt/rollback</code> + <code>{tag}</code> 精确恢复基线。</p>
<h2>当前待入库单（${rows.length}）</h2><ul>${list || '<li>无</li>'}</ul></body></html>`);
  } catch (e) {
    return c.json({ error: String((e as Error).message) }, 502);
  }
});

/**
 * POST /api/erp/inbound-receipt
 * 文字 / 图片识别结果 → 匹配入库单 → 出方案或直接完成入库。
 */
receipt.post('/inbound-receipt', async (c) => {
  const user = c.get('user') as AuthUser;
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const apply = body.apply === true;
  const source = String(body.source || 'text') === 'image' ? 'image' : 'text';
  const imageRef = String(body.image_ref || '').slice(0, 200);
  const tag = String(body.tag || newTag(String(body.doc_no || body.po_no || 'DEMO')));

  try {
    const { picking, moves, candidates } = await resolvePicking({
      doc_no: String(body.doc_no || ''),
      po_no: String(body.po_no || ''),
      vendor: String(body.vendor || ''),
      items: (Array.isArray(body.items) ? body.items : []) as InputItem[],
    });
    const lines = matchLines(moves, (Array.isArray(body.items) ? body.items : []) as InputItem[]);
    const destId = idOf(picking.location_dest_id) ?? 0;
    const productIds = [...new Set(lines.map((l) => l.product_id).filter(Boolean))];
    const beforeQuants = await readQuants(productIds, destId);
    const stockBefore = beforeQuants.reduce((s, q) => s + Number(q.quantity || 0), 0);

    const plan = {
      ok: true,
      mode: apply ? 'applied' : 'preview',
      tag,
      source,
      image_ref: imageRef || null,
      matched_by: candidates,
      picking: {
        id: picking.id,
        doc_no: picking.name,
        po_no: String(picking.origin || ''),
        vendor: nameOf(picking.partner_id),
        state_before: picking.state,
        location_dest_id: destId,
      },
      lines,
      stock_before: Number(stockBefore.toFixed(2)),
      warnings: [] as string[],
    };

    if (!apply) {
      audit(user, 'inbound_receipt.preview', tag,
        `source=${source} ${picking.name} ${nameOf(picking.partner_id)} 明细=${lines.length} 库存before=${stockBefore}`);
      return c.json(plan);
    }

    // ── 真正完成入库 ────────────────────────────────────────────────────
    ensureUndoTable();
    const snap = await takeSnapshot(tag, picking, moves);
    const existed = getDb().prepare('SELECT tag FROM inbound_receipt_undo WHERE tag=?').get(tag);
    if (existed) return c.json({ error: `tag ${tag} 已存在，请换一个 tag` }, 409);
    getDb().prepare('INSERT INTO inbound_receipt_undo (tag,picking_id,picking_name,snapshot,created_at) VALUES (?,?,?,?,?)')
      .run(tag, snap.picking_id, snap.picking_name, JSON.stringify(snap), snap.created_at);

    // 按单据数量全量收货：把每条 move 的 quantity 写成应入数量
    for (const m of moves) {
      await odooCallKw('stock.move', 'write', [[m.id], {
        quantity: Number(m.product_uom_qty || 0),
        picked: true,
      }]);
    }
    // 批次追踪产品（tracking=lot/serial）必须先补 Lot，否则 button_validate 会抛
    // "You need to supply a Lot/Serial number"。新建的批次立刻写进快照，失败也能回滚。
    const lotInfo = await ensureLotsForLines(picking.id, tag);
    const snapWithLots: UndoSnapshot = { ...snap, created_lot_ids: lotInfo.created_lot_ids };
    getDb().prepare('UPDATE inbound_receipt_undo SET snapshot=? WHERE tag=?')
      .run(JSON.stringify(snapWithLots), tag);

    const res = await odooCallKw('stock.picking', 'button_validate', [[picking.id]]);
    const wizardRan = await runWizardIfAny(res, { activeModel: 'stock.picking', activeIds: [picking.id] });

    // 🔴 必须回读：button_* 可能只返回向导，状态没变、库存没动
    const after = (await odooCallKw('stock.picking', 'read', [[picking.id]], {
      fields: ['name', 'state', 'date_done'],
    })) as Array<{ name: string; state: string; date_done?: string | false }>;
    if (after[0]?.state !== 'done') {
      return c.json({
        ok: false, error: '入库未完成（状态回读不是 done）',
        state_after: after[0]?.state, wizard_ran: wizardRan, tag,
      }, 502);
    }
    const afterQuants = await readQuants(productIds, destId);
    const stockAfter = afterQuants.reduce((s, q) => s + Number(q.quantity || 0), 0);
    const newMoveLines = (await readIds('stock.move.line', [['picking_id', '=', picking.id]]))
      .filter((id) => !snap.move_line_ids.includes(id));
    const newValuations = (await safeIds('stock.valuation.layer', [['stock_move_id', 'in', moves.map((m) => m.id)]]))
      .filter((id) => !snap.valuation_ids.includes(id));
    const snap2: UndoSnapshot = {
      ...snapWithLots,
      move_line_ids: newMoveLines,
      valuation_ids: newValuations,
    };
    getDb().prepare('UPDATE inbound_receipt_undo SET snapshot=? WHERE tag=?')
      .run(JSON.stringify(snap2), tag);

    audit(user, 'inbound_receipt.apply', tag,
      `source=${source} image_ref=${imageRef || '-'} ${picking.name} ${nameOf(picking.partner_id)} ` +
      `明细=${lines.length} 库存 ${stockBefore}→${stockAfter} wizard=${wizardRan}`);

    // 🔴 回执卡必须是返回对象的**第一个键**：会话容器 mcp-tools.js 会把
    // result.data 格式化成文本给模型，agent-runner 再把 tool_result 截到 400 字符。
    // 平台成功守卫（biz-card.ts）按「回执里有 card」认定本轮真的写入，
    // 否则通用网关不在写工具白名单里，AI 回复顶部会被误插「本轮只做了只读查询」。
    return c.json({
      card: {
        kind: 'picking',
        name: `${picking.name} 已入库`,
        badge: 'done',
        tone: 'green',
        rows: [
          ['供应商', nameOf(picking.partner_id)],
          ['数量', String(lines.reduce((s, l) => s + l.receiving, 0))],
          ['库存', `${stockBefore}→${stockAfter}`],
        ],
        noDetail: true,
      },
      ...plan,
      picking: { ...plan.picking, state_after: after[0].state, date_done: after[0].date_done || null },
      wizard_ran: wizardRan,
      stock_after: Number(stockAfter.toFixed(2)),
      stock_delta: Number((stockAfter - stockBefore).toFixed(2)),
      new_move_lines: newMoveLines.length,
      new_valuation_layers: newValuations.length,
      lots_assigned: lotInfo.assigned,
      lots_created: lotInfo.created_lot_ids.length,
      lines: lines.map((l) => ({ ...l, received: l.receiving })),
    }, 201);
  } catch (e) {
    if (e instanceof BusinessError) return c.json({ error: e.message }, 400);
    return c.json({ error: '对话入库失败', detail: String((e as Error).message).slice(0, 300) }, 502);
  }
});

/** POST /api/erp/inbound-receipt/rollback —— 按 tag 精确恢复演示基线。 */
receipt.post('/inbound-receipt/rollback', async (c) => {
  const user = c.get('user') as AuthUser;
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const tag = String(body.tag || '');
  if (!tag) return c.json({ error: 'tag 必填' }, 400);
  try {
    ensureUndoTable();
    const row = getDb().prepare('SELECT snapshot FROM inbound_receipt_undo WHERE tag=?').get(tag) as { snapshot: string } | undefined;
    if (!row) return c.json({ error: `找不到 tag=${tag} 的入库快照（可能已回滚）` }, 404);
    const snap = JSON.parse(row.snapshot) as UndoSnapshot;

    // 1) 删掉校验入库时新增的明细行与估值层
    if (snap.move_line_ids.length) {
      try { await odooCallKw('stock.move.line', 'unlink', [snap.move_line_ids]); } catch { /* 已被 Odoo 级联删 */ }
    }
    if (snap.valuation_ids.length) {
      try { await odooCallKw('stock.valuation.layer', 'unlink', [snap.valuation_ids]); } catch { /* ignore */ }
    }

    // 1b) 恢复原有明细行：把 apply 前补上的 lot_id 清掉、数量写回
    for (const l of snap.existing_move_lines ?? []) {
      try {
        await odooCallKw('stock.move.line', 'write', [[l.id], {
          lot_id: l.lot_id ?? false,
          quantity: l.quantity,
        }]);
      } catch { /* 行已被 Odoo 删掉则跳过 */ }
    }

    // 2) 恢复库存：before 有的 quant 写回原值；apply 时新建的 quant 冲回 0
    const current = await readQuants(
      [...new Set(snap.quants.map((q) => q.product_id).filter(Boolean))],
      snap.quants[0]?.location_id ?? 0,
    );
    for (const q of current) {
      const b = snap.quants.find((x) => x.id === q.id);
      const nowQty = Number(q.quantity || 0);
      const target = b ? b.quantity : 0;
      const delta = target - nowQty;
      if (Math.abs(delta) < 0.0001) continue;
      // stock.quant.quantity 实测可写；若版本差异导致不可写，明确报错而不是静默留脏库存
      // （_update_available_quantity 是私有方法，RPC 不能远程调用）。
      try {
        await odooCallKw('stock.quant', 'write', [[q.id], { quantity: target }]);
      } catch (err) {
        throw new BusinessError(`库存回滚失败：quant ${q.id} 需从 ${nowQty} 恢复为 ${target}（delta=${delta}）：${String((err as Error).message).slice(0, 120)}`);
      }
    }

    // 3) 恢复 move 行与 picking 头状态
    for (const m of snap.moves) {
      await odooCallKw('stock.move', 'write', [[m.id], {
        quantity: m.quantity, state: m.state, picked: m.picked,
      }]);
    }
    await odooCallKw('stock.picking', 'write', [[snap.picking_id], {
      state: snap.before_state,
      date_done: snap.before_date_done || false,
    }]);

    // 3b) 删掉本次为补批次而新建的 lot（原有批次一律保留）
    if ((snap.created_lot_ids ?? []).length) {
      try { await odooCallKw('stock.lot', 'unlink', [snap.created_lot_ids]); } catch { /* 被引用则保留 */ }
    }

    // 4) 回读校验
    const check = (await odooCallKw('stock.picking', 'read', [[snap.picking_id]], {
      fields: ['name', 'state'],
    })) as Array<{ name: string; state: string }>;
    if (check[0]?.state !== snap.before_state) {
      return c.json({ ok: false, error: '回滚后状态未恢复', state: check[0]?.state, expected: snap.before_state, tag }, 502);
    }
    getDb().prepare('DELETE FROM inbound_receipt_undo WHERE tag=?').run(tag);
    audit(user, 'inbound_receipt.rollback', tag, `${snap.picking_name} 恢复为 ${snap.before_state}`);
    return c.json({ ok: true, tag, picking: snap.picking_name, state: check[0].state, restored_moves: snap.moves.length });
  } catch (e) {
    return c.json({ error: '回滚失败', detail: String((e as Error).message).slice(0, 300) }, 502);
  }
});

export default receipt;
