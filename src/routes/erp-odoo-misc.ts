// HC-OWN ──────────────────────────────────────────────────────────────────
// ERP 杂项端点（Odoo 版）：经营总览 / 规格解析 / 产品批量导入 / 报价单导出
//
// 🔴 这些端点不写库、但**必须重写**：它们读的是本地表（erp_orders…），
//    数据切到 Odoo 后会静默返回 0 / 空 —— 页面看起来「正常」，数字全是假的。
// ──────────────────────────────────────────────────────────────────────────

import { Hono } from 'hono';
import { authMiddleware } from '../middleware/auth.js';
import type { Variables } from '../web-context.js';
import {
  BusinessError,
  parseOdooId,
  readQuotationEngine,
} from '../services/erp-odoo.js';
import { erpStats, parseSpecAndMatch, importProducts } from '../services/erp-odoo-misc.js';
import { logger } from '../logger.js';

const misc = new Hono<{ Variables: Variables }>();
misc.use('*', authMiddleware);

function fail(c: any, e: unknown, label: string) {
  const msg = (e as Error)?.message || label;
  const isBiz = e instanceof BusinessError;
  if (isBiz) logger.info({ err: msg }, `[erp-odoo] ${label}`);
  else logger.error({ err: e }, `[erp-odoo] ${label}`);
  return c.json({ error: msg }, isBiz ? 400 : 502);
}

/** 经营总览：全部按 Odoo 实时聚合。 */
misc.get('/stats', async (c) => {
  try {
    return c.json(await erpStats());
  } catch (e) {
    return fail(c, e, '读取经营总览失败');
  }
});

/** 粘贴规格 → 结构化字段 + 匹配现有产品。 */
misc.post('/spec/parse', async (c) => {
  try {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const r = await parseSpecAndMatch(String(body.text || ''));
    return c.json(r);
  } catch (e) {
    return fail(c, e, '解析规格失败');
  }
});

/** 产品批量导入（逐条落库，200 行封顶）。 */
misc.post('/products/import', async (c) => {
  try {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const rows = Array.isArray(body.rows) ? (body.rows as unknown[]) : [];
    const r = await importProducts(rows);
    return c.json({ ...r, _source: 'odoo' });
  } catch (e) {
    return fail(c, e, '导入产品失败');
  }
});

/**
 * 产品导入模板（纯静态 CSV，不读库）。
 *
 * 2026-11-05 从旧的 routes/erp.ts 搬过来：ERP 域整体切 Odoo 后，旧的
 * erpRoutes 不再注册，而这是它唯一不被 Odoo 版覆盖的端点（前端「下载模板」
 * 按钮还在用）。表头必须与 importProducts 期望的英文键名一一对应。
 */
const PRODUCT_IMPORT_HEADERS =
  'SKU,名称,分类,计量单位,尺寸标准,压力等级,口径,壁厚系列,材质,密封面,单件净重kg,单件毛重kg,包装体积m3,包装方式,HS编码,规格描述,单价,币种,备注';

misc.get('/products/import-template', (c) => {
  const csv = [
    PRODUCT_IMPORT_HEADERS,
    'FL-WN-0080-A,对焊法兰 WN DN80,对焊法兰,件,ASME B16.5,Class 150,DN80,,A105,RF,3.9,4.4,0.006,免熏蒸木箱,73071100,WN RF DN80 CL150 A105,12.50,USD,示例行，导入前可删除',
    'FL-EL-0080-90,90E长半径弯头 DN80,对焊管件,件,ASME B16.9,Sch80,DN80,,A234 WPB,,2.1,2.6,0.004,免熏蒸纸箱,73079300,90E LR DN80 Sch80 WPB,9.80,USD,示例行，导入前可删除',
    '',
  ].join('\r\n');
  // BOM 让 Excel 直接双击打开不乱码
  return c.body('\uFEFF' + csv, 200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition':
      'attachment; filename="erp-products-import-template.csv"',
  });
});

// ── 报价单 CSV（中英对照，Excel 直接打开） ───────────────────────────────

function csvCell(v: unknown): string {
  const s = String(v ?? '');
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

misc.get('/quotations/:id/export.csv', async (c) => {
  const id = parseOdooId(c.req.param('id'));
  if (id == null) return c.json({ error: '报价单不存在' }, 404);
  let q;
  try {
    q = await readQuotationEngine(id);
  } catch (e) {
    if (e instanceof BusinessError) return c.json({ error: e.message }, 404);
    return fail(c, e, '导出售价单失败');
  }

  const terms = [q.incoterm, q.port_loading ? `${q.port_loading} → ${q.port_destination || ''}` : '']
    .filter(Boolean)
    .join(' ');
  const rows: string[] = [];
  rows.push('报价单 / QUOTATION,,');
  rows.push(`报价单号,Quote No.,${csvCell(q.quote_no)}`);
  rows.push(`客户,Customer,${csvCell(q.partner_name)}`);
  rows.push(`日期,Date,${csvCell(q.quote_date)}`);
  rows.push(`有效期,Valid Until,${csvCell(q.valid_until)}`);
  rows.push(`贸易条款,Terms,${csvCell(terms)}`);
  rows.push(`币种,Currency,${csvCell(q.currency)}`);
  rows.push(',,');
  rows.push('序号 No.,品名 Description,规格 Spec,标准 Std,材质 Material,单位 Unit,数量 Qty,单价 Unit Price,金额 Amount');
  q.lines.forEach((l, i) => {
    // 🔴 Odoo 的行项只有 name 一个自由文本位，规格已并入品名 ⇒ 规格/标准/材质列留空，
    //    不再从品名里硬拆（拆错比留空更误导）。
    rows.push(
      [
        i + 1,
        csvCell(l.product_name),
        '',
        '',
        '',
        csvCell(l.unit),
        Number(l.qty || 0),
        Number(l.unit_price || 0).toFixed(2),
        Number(l.amount || 0).toFixed(2),
      ].join(','),
    );
  });
  if (Number(q.freight_amount || 0) > 0) {
    rows.push(`,, Freight 运费,,,,, ,${Number(q.freight_amount).toFixed(2)}`);
  }
  rows.push(`总计,Total,,,,,, ,${Number(q.total_amount || 0).toFixed(2)}`);
  rows.push(`付款条件,Payment Terms,${csvCell(q.payment_terms)}`);
  rows.push(`备注,Notes,${csvCell(q.notes)}`);

  return c.body('\ufeff' + rows.join('\r\n'), 200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="${encodeURIComponent(`${q.quote_no || 'quotation'}.csv`)}"`,
  });
});

export default misc;
