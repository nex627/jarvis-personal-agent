// HC-OWN ──────────────────────────────────────────────────────────────────
// ERP 制造域只读端点（2026-11-05，演示脚本 B 方案）
//
// 挂载：`/api/erp` 与 `/api/erp-odoo`（与 ops 路由同前缀，见 web.ts）。
// 只读 —— 排产单的写操作（开工/报工/完工）属产线侧，暂不开，
// 因为演示要的是「看得到真单据」，不是「在平台上改车间执行」。
//
// ⚠️ 路由注册顺序：`/manufacturing/alerts` 必须写在 `/manufacturing/:id` 之前，
//    Hono 按注册顺序匹配，否则 `alerts` 会被当成 id 去查 Odoo（拿到 404 而不是预警）。
// ──────────────────────────────────────────────────────────────────────────

import { Hono } from 'hono';
import { authMiddleware } from '../middleware/auth.js';
import type { Variables } from '../web-context.js';
import { BusinessError, parseOdooId } from '../services/erp-odoo.js';
import { odooCallKw } from '../services/odoo-client.js';
import {
  listManufacturing,
  listPickings,
  manufacturingAlerts,
  mfgOdooStatus,
} from '../services/erp-odoo-mfg.js';
import { logger } from '../logger.js';

const erpMfg = new Hono<{ Variables: Variables }>();
erpMfg.use('*', authMiddleware);

function fail(c: any, e: unknown, label: string) {
  const msg = (e as Error)?.message || label;
  const isBiz = e instanceof BusinessError;
  if (isBiz) logger.info({ err: msg }, `[erp-mfg] ${label}`);
  else logger.error({ err: e }, `[erp-mfg] ${label}`);
  return c.json({ error: msg }, isBiz ? 400 : 502);
}

// ── 探活 ──────────────────────────────────────────────────────────────────
erpMfg.get('/manufacturing/status', async (c) => {
  try {
    return c.json(await mfgOdooStatus());
  } catch (e) {
    return fail(c, e, '制造域探活失败');
  }
});

// ── 预警（必须早于 :id 注册）──────────────────────────────────────────────
erpMfg.get('/manufacturing/alerts', async (c) => {
  try {
    const alerts = await manufacturingAlerts({ limit: Number(c.req.query('limit')) || 500 });
    return c.json({
      alerts,
      counts: {
        chase: alerts.filter((a) => a.level === 'chase').length,
        pack: alerts.filter((a) => a.level === 'pack').length,
        overdue: alerts.filter((a) => a.level === 'overdue').length,
      },
      _source: 'odoo',
    });
  } catch (e) {
    return fail(c, e, '读取排产预警失败');
  }
});

// ── 排产单列表 ────────────────────────────────────────────────────────────
erpMfg.get('/manufacturing', async (c) => {
  try {
    const rows = await listManufacturing({
      q: c.req.query('q') || undefined,
      state: c.req.query('state') || undefined,
      limit: Number(c.req.query('limit')) || 200,
    });
    return c.json({ manufacturing: rows, items: rows, _source: 'odoo' });
  } catch (e) {
    return fail(c, e, '读取排产单失败');
  }
});

// ── 排产单详情（含投料明细）───────────────────────────────────────────────
erpMfg.get('/manufacturing/:id', async (c) => {
  try {
    const id = parseOdooId(c.req.param('id'));
    if (id == null) throw new BusinessError('该单据不是 Odoo 单据（请刷新列表）');
    // 🔴 只读真实存在的字段：`mrp.production` 在 Odoo 19 里**没有** note / active，
    //    写进去会抛 "Invalid field 'note'" → 整个详情 502（2026-11-05 实测踩过）。
    const [head] = (await odooCallKw('mrp.production', 'read', [[id]], {
      fields: [
        'id', 'name', 'product_id', 'product_qty', 'product_uom_id',
        'state', 'date_start', 'date_finished', 'date_deadline',
        'qty_produced', 'origin',
      ],
    })) as Array<Record<string, unknown>>;
    if (!head) throw new BusinessError('排产单不存在或已删除');

    // 主产品名同样要去掉 "[SKU] " 前缀 —— 列表已清洗，详情不能是脏的。
    let mainProduct = Array.isArray(head.product_id) ? String(head.product_id[1]) : '';
    let mainSku = '';
    const mainPid = Array.isArray(head.product_id) ? Number(head.product_id[0]) : null;
    if (mainPid != null) {
      try {
        const [p] = (await odooCallKw('product.product', 'read', [[mainPid]], {
          fields: ['name', 'default_code'],
        })) as Array<{ name?: string | false; default_code?: string | false }>;
        if (p) {
          if (p.name) mainProduct = String(p.name);
          mainSku = String(p.default_code || '');
        }
      } catch (err) {
        logger.warn({ err }, '[erp-mfg] 补主产品名失败（不阻断）');
      }
    }

    // 投料明细：一次 read 同时拿 move_raw_ids（组件）与 move_finished_ids（成品），
    // 避免对同一 model 发两次 read。
    const [ids] = (await odooCallKw('mrp.production', 'read', [[id]], {
      fields: ['move_raw_ids', 'move_finished_ids'],
    }).catch(() => [{}])) as Array<{ move_raw_ids?: number[] }>;
    const rawIds = (ids?.move_raw_ids || []) as number[];

    let components: Array<{ product: string; product_sku: string; qty: number; uom: string }> = [];
    if (rawIds.length) {
      const mv = (await odooCallKw('stock.move', 'read', [rawIds], {
        fields: ['product_id', 'product_uom_qty', 'product_uom'],
      })) as Array<{ product_id?: [number, string] | false; product_uom_qty?: number; product_uom?: [number, string] | false }>;

      // stock.move 的 product_id 是**变体**，display_name 带 "[SKU] 名称" 前缀。
      // 与列表同一做法：批量 read 一次拿干净名称 + SKU，别让前缀进界面。
      const vids = [
        ...new Set(mv.map((m) => (Array.isArray(m.product_id) ? m.product_id[0] : null)).filter((x): x is number => x != null)),
      ];
      const clean = new Map<number, { name: string; sku: string }>();
      if (vids.length) {
        try {
          const prods = (await odooCallKw('product.product', 'read', [vids], {
            fields: ['id', 'name', 'default_code'],
          })) as Array<{ id: number; name?: string | false; default_code?: string | false }>;
          for (const p of prods) clean.set(p.id, { name: String(p.name || ''), sku: String(p.default_code || '') });
        } catch (err) {
          logger.warn({ err }, '[erp-mfg] 补投料名称失败（不阻断）');
        }
      }

      components = mv.map((m) => {
        const pid = Array.isArray(m.product_id) ? m.product_id[0] : null;
        const c = pid != null ? clean.get(pid) : undefined;
        return {
          product: c?.name || (Array.isArray(m.product_id) ? String(m.product_id[1]) : ''),
          product_sku: c?.sku || '',
          qty: Number(m.product_uom_qty || 0),
          uom: Array.isArray(m.product_uom) ? String(m.product_uom[1]) : '',
        };
      });
    }

    return c.json({
      manufacturing: {
        id: `odoo:${head.id}`,
        // 与列表同一套清洗：去掉重复的 [归档] 前缀
        order_no: String(head.name || '').replace(/^(\[归档\])+/, '').trim(),
        product: mainProduct,
        product_sku: mainSku,
        qty: Number(head.product_qty || 0),
        uom: Array.isArray(head.product_uom_id) ? String(head.product_uom_id[1]) : '',
        state: String(head.state || ''),
        qty_produced: Number(head.qty_produced || 0),
        date_start: String(head.date_start || '').slice(0, 10),
        date_finished: String(head.date_finished || '').slice(0, 10),
        date_deadline: String(head.date_deadline || '').slice(0, 10),
        origin: String(head.origin || ''),
        components,
      },
      _source: 'odoo',
    });
  } catch (e) {
    return fail(c, e, '读取排产单详情失败');
  }
});

// ── 入库 / 出库单据 ───────────────────────────────────────────────────────
erpMfg.get('/pickings', async (c) => {
  try {
    const dirRaw = (c.req.query('direction') || 'all').toLowerCase();
    const direction =
      dirRaw === 'incoming' || dirRaw === 'outgoing' ? (dirRaw as 'incoming' | 'outgoing') : 'all';
    const rows = await listPickings({
      q: c.req.query('q') || undefined,
      direction,
      limit: Number(c.req.query('limit')) || 300,
    });
    return c.json({ pickings: rows, items: rows, direction, _source: 'odoo' });
  } catch (e) {
    return fail(c, e, '读取入库单失败');
  }
});

export default erpMfg;
