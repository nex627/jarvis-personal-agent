// HC-OWN ──────────────────────────────────────────────────────────────────
// ERP 域 Odoo 适配路由（2026-11-04）
//
// 挂载策略：先挂影子路径 /api/erp-odoo 验证，确认字段与前端契约一致后，
// 再切到 /api/erp 并置于现有 erpRoutes 之前（Hono 先注册者优先）。
// 现有 erpRoutes 一行不改 —— 回滚只需注释掉 web.ts 里的挂载。
//
// 端点（与 erpRoutes 同名同形）：
//   GET  /partners           往来单位列表
//   GET  /products           产品列表
//   GET  /stock              库存可用量
//   GET  /status             探活
//
// ⚠️ 第一期只做只读。写操作（POST/PUT/DELETE）仍走本地 erpRoutes，
//    避免"前端一半写 Odoo 一半写本地"造成数据双写分裂。
// ──────────────────────────────────────────────────────────────────────────

import { Hono } from 'hono';
import { authMiddleware } from '../middleware/auth.js';
import type { Variables } from '../web-context.js';
import {
  listPartners,
  listProducts,
  erpOdooStatus,
  createPartner,
  updatePartner,
  archivePartner,
  claimPartner,
  releasePartner,
  createProduct,
  updateProduct,
  archiveProduct,
  claimProduct,
  releaseProduct,
  listSupplierPrices,
  createSupplierPrice,
  updateSupplierPrice,
  deleteSupplierPrice,
  parseOdooId,
  BusinessError,
  pricePreview,
  listQuotations,
  readQuotationEngine,
  repriceQuotation,
  createQuotation,
  updateQuotation,
  deleteQuotation,
} from '../services/erp-odoo.js';
import { listStockLevels } from '../services/erp-odoo-stock.js';
import { logger } from '../logger.js';

const erpOdoo = new Hono<{ Variables: Variables }>();
erpOdoo.use('*', authMiddleware);

// ── 往来单位 ────────────────────────────────────────────────────────────
erpOdoo.get('/partners', async (c) => {
  const q = (c.req.query('q') || '').trim();
  const partnerType = c.req.query('partner_type') || '';
  const pool = c.req.query('pool') || '';
  try {
    const partners = await listPartners({
      q: q || undefined,
      partnerType: partnerType || undefined,
      pool: pool || undefined,
    });
    return c.json({ partners, _source: 'odoo' });
  } catch (e) {
    logger.error({ err: e }, '[erp-odoo] partners 读取失败');
    return c.json({ error: (e as Error).message || '往来单位读取失败' }, 502);
  }
});

erpOdoo.get('/partners/:id', async (c) => {
  const raw = c.req.param('id') || '';
  const odooId = Number(raw.replace(/^odoo:/, ''));
  if (!Number.isFinite(odooId)) return c.json({ error: '无效 id' }, 400);
  try {
    const all = await listPartners({ limit: 5000 });
    const one = all.find((p) => p.id === `odoo:${odooId}`);
    if (!one) return c.json({ error: '往来单位不存在' }, 404);
    return c.json({ partner: one, _source: 'odoo' });
  } catch (e) {
    return c.json({ error: (e as Error).message }, 502);
  }
});

// ── 产品 ────────────────────────────────────────────────────────────────
erpOdoo.get('/products', async (c) => {
  const q = (c.req.query('q') || '').trim();
  const category = c.req.query('category') || '';
  try {
    const products = await listProducts({
      q: q || undefined,
      category: category || undefined,
    });
    return c.json({ products, _source: 'odoo' });
  } catch (e) {
    logger.error({ err: e }, '[erp-odoo] products 读取失败');
    return c.json({ error: (e as Error).message || '产品读取失败' }, 502);
  }
});

// ── 库存 ────────────────────────────────────────────────────────────────
erpOdoo.get('/stock', async (c) => {
  const q = (c.req.query('q') || '').trim();
  try {
    const levels = await listStockLevels({ q: q || undefined });
    // 🔴 前端读的是 `stock`（StockLevel[]：product_id/sku/product_name/unit/stock_qty），
    //    之前这里返回 items + qty_on_hand，页面拿到 undefined 直接空表 —— 静默失效。
    //    两个字段名都返回，避免别处依赖旧形状时再次踩坑。
    return c.json({ stock: levels, items: levels, _source: 'odoo' });
  } catch (e) {
    logger.error({ err: e }, '[erp-odoo] stock 读取失败');
    return c.json({ error: (e as Error).message || '库存读取失败' }, 502);
  }
});

// ══════════════════════════════════════════════════════════════════════════
// 写端点（第二期，2026-11-04）
//
// 统一错误约定：
//   · 业务校验不过（名称为空 / id 不是本系统的）→ 400，message 可直接展示
//   · Odoo 不可达 / 返回错误 → 502，附带原始原因便于排查
//   · 成功 → 200/201，body 为 { <实体>, warnings, _source:'odoo' }
//     warnings 非空表示「存了，但这几项没存进去」，前端应提示而不是报错。
// ──────────────────────────────────────────────────────────────────────────

/** 统一把 service 层异常翻成 HTTP 响应。 */
function writeError(c: any, e: unknown, fallback: string) {
  const msg = (e as Error)?.message || fallback;
  // 🔴 用显式错误类型判断，不靠正则猜文案：
  //    正则判据下新增一句校验文案、忘了加关键词，就会把「客户没选」报成 502（实测踩过）。
  const isBiz = e instanceof BusinessError;
  logger.warn({ err: msg, biz: isBiz }, `[erp-odoo] ${fallback}`);
  return c.json({ error: msg }, isBiz ? 400 : 502);
}

// ── 往来单位写 ──────────────────────────────────────────────────────────
erpOdoo.post('/partners', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  try {
    const r = await createPartner(body);
    return c.json({ partner: r.data, warnings: r.warnings, _source: 'odoo' }, 201);
  } catch (e) {
    return writeError(c, e, '保存失败');
  }
});

erpOdoo.put('/partners/:id', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  try {
    const r = await updatePartner(c.req.param('id'), body);
    return c.json({ partner: r.data, warnings: r.warnings, _source: 'odoo' });
  } catch (e) {
    return writeError(c, e, '保存失败');
  }
});

erpOdoo.delete('/partners/:id', async (c) => {
  try {
    const r = await archivePartner(c.req.param('id'));
    return c.json({ ok: true, warnings: r.warnings, _source: 'odoo' });
  } catch (e) {
    return writeError(c, e, '删除失败');
  }
});

erpOdoo.post('/partners/:id/claim', async (c) => {
  const user = c.get('user') as { id: string };
  try {
    const r = await claimPartner(c.req.param('id'), user.id);
    return c.json({ ok: true, ...r.data, _source: 'odoo' });
  } catch (e) {
    return writeError(c, e, '认领失败');
  }
});

erpOdoo.post('/partners/:id/release', async (c) => {
  try {
    const r = await releasePartner(c.req.param('id'));
    return c.json({ ok: true, ...r.data, _source: 'odoo' });
  } catch (e) {
    return writeError(c, e, '退回失败');
  }
});

// ── 产品写 ──────────────────────────────────────────────────────────────
erpOdoo.post('/products', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  try {
    const r = await createProduct(body);
    return c.json({ product: r.data, warnings: r.warnings, _source: 'odoo' }, 201);
  } catch (e) {
    return writeError(c, e, '保存产品失败');
  }
});

erpOdoo.put('/products/:id', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  try {
    const r = await updateProduct(c.req.param('id'), body);
    return c.json({ product: r.data, warnings: r.warnings, _source: 'odoo' });
  } catch (e) {
    return writeError(c, e, '保存产品失败');
  }
});

erpOdoo.delete('/products/:id', async (c) => {
  try {
    const r = await archiveProduct(c.req.param('id'));
    return c.json({ ok: true, warnings: r.warnings, _source: 'odoo' });
  } catch (e) {
    return writeError(c, e, '删除产品失败');
  }
});

erpOdoo.post('/products/:id/claim', async (c) => {
  const user = c.get('user') as { id: string };
  try {
    const r = await claimProduct(c.req.param('id'), user.id);
    return c.json({ ok: true, ...r.data, _source: 'odoo' });
  } catch (e) {
    return writeError(c, e, '认领失败');
  }
});

erpOdoo.post('/products/:id/release', async (c) => {
  try {
    const r = await releaseProduct(c.req.param('id'));
    return c.json({ ok: true, ...r.data, _source: 'odoo' });
  } catch (e) {
    return writeError(c, e, '退回失败');
  }
});

// ── 供应商价格 ──────────────────────────────────────────────────────────
erpOdoo.get('/supplier-prices', async (c) => {
  try {
    const items = await listSupplierPrices({
      productId: c.req.query('product_id') || undefined,
      partnerId: c.req.query('partner_id') || undefined,
    });
    // 前端两种读法都兼容：`prices` 与 `items`
    return c.json({ prices: items, items, _source: 'odoo' });
  } catch (e) {
    return writeError(c, e, '读取供应商价格失败');
  }
});

erpOdoo.post('/supplier-prices', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  try {
    const r = await createSupplierPrice(body);
    return c.json({ price: r.data, warnings: r.warnings, _source: 'odoo' }, 201);
  } catch (e) {
    return writeError(c, e, '保存价格失败');
  }
});

erpOdoo.put('/supplier-prices/:id', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  try {
    const r = await updateSupplierPrice(c.req.param('id'), body);
    return c.json({ price: r.data, warnings: r.warnings, _source: 'odoo' });
  } catch (e) {
    return writeError(c, e, '保存价格失败');
  }
});

erpOdoo.delete('/supplier-prices/:id', async (c) => {
  try {
    const r = await deleteSupplierPrice(c.req.param('id'));
    return c.json({ ok: true, warnings: r.warnings, _source: 'odoo' });
  } catch (e) {
    return writeError(c, e, '删除价格失败');
  }
});

// ── 报价单 ──────────────────────────────────────────────────────────────
// 🔴 price-preview 必须注册在 /quotations/:id 之前：Hono 按注册顺序匹配，
//    后注册的 `:id` 会把 "price-preview" 当成单据号吞掉（请求直接 404 或去 Odoo 查一通）。
erpOdoo.post('/quotations/price-preview', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  try {
    // 兼容两种入参：product_ids（批量）与 lines[].product_id（逐行）
    let ids: string[] = Array.isArray(body.product_ids)
      ? (body.product_ids as unknown[]).map(String)
      : [];
    if (!ids.length && Array.isArray(body.lines)) {
      ids = (body.lines as Array<Record<string, unknown>>)
        .map((l) => String(l?.product_id || ''))
        .filter(Boolean);
    }
    const items = await pricePreview({
      productIds: [...new Set(ids)].slice(0, 500),
      currency: String(body.currency || 'CNY'),
      exchangeRate: Number(body.exchange_rate ?? 7.2),
      markupPercent: Number(body.markup_percent ?? 18),
      onDate: body.on_date ? String(body.on_date) : undefined,
    });
    return c.json({ items, _source: 'odoo' });
  } catch (e) {
    return writeError(c, e, '试算报价失败');
  }
});

erpOdoo.get('/quotations', async (c) => {
  try {
    const quotations = await listQuotations({
      q: c.req.query('q') || undefined,
      status: c.req.query('status') || undefined,
    });
    return c.json({ quotations, items: quotations, _source: 'odoo' });
  } catch (e) {
    return writeError(c, e, '读取报价单失败');
  }
});

erpOdoo.get('/quotations/:id', async (c) => {
  // 🔴 必须直接 read 单条，不要「拉全表再过滤」——
  //    前者是一次按主键的查询，后者是 O(N) 且受 limit 截断（超出就 404，很难查）。
  const oid = parseOdooId(c.req.param('id'));
  if (oid == null) return c.json({ error: '报价单不存在' }, 404);
  try {
    return c.json({ quotation: await readQuotationEngine(oid), _source: 'odoo' });
  } catch (e) {
    const msg = (e as Error).message || '';
    if (/不存在|已删除/.test(msg)) return c.json({ error: msg }, 404);
    return writeError(c, e, '读取报价单失败');
  }
});

erpOdoo.post('/quotations', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  try {
    const r = await createQuotation(body);
    return c.json({ quotation: r.data, warnings: r.warnings, missing: [], _source: 'odoo' }, 201);
  } catch (e) {
    return writeError(c, e, '保存报价单失败');
  }
});

erpOdoo.put('/quotations/:id', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  try {
    const r = await updateQuotation(c.req.param('id'), body);
    return c.json({ quotation: r.data, warnings: r.warnings, missing: [], _source: 'odoo' });
  } catch (e) {
    return writeError(c, e, '保存报价单失败');
  }
});

erpOdoo.post('/quotations/:id/reprice', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  try {
    const r = await repriceQuotation(c.req.param('id'), {
      exchangeRate: body.exchange_rate !== undefined ? Number(body.exchange_rate) : undefined,
      markupPercent: body.markup_percent !== undefined ? Number(body.markup_percent) : undefined,
    });
    return c.json({ quotation: r.data, warnings: r.warnings, missing: [], _source: 'odoo' });
  } catch (e) {
    return writeError(c, e, '重算失败');
  }
});

erpOdoo.delete('/quotations/:id', async (c) => {
  try {
    const r = await deleteQuotation(c.req.param('id'));
    return c.json({ ok: true, warnings: r.warnings, _source: 'odoo' });
  } catch (e) {
    return writeError(c, e, '删除报价单失败');
  }
});

// ── 探活 ────────────────────────────────────────────────────────────────
erpOdoo.get('/status', async (c) => {
  const st = await erpOdooStatus();
  return c.json(st, st.ok ? 200 : 502);
});

export default erpOdoo;
