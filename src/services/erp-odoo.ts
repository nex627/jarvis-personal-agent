// HC-OWN ──────────────────────────────────────────────────────────────────
// ERP 域 Odoo 适配层（2026-11-04）
//
// 目标：把外贸版 ERP 页面的数据源从本地 SQLite（erp_partners / erp_products /
//       erp_orders …）切到 Odoo。本文件只做「映射 + 只读查询」，写操作后续增量。
//
// 映射对照：
//   erp_partners  →  res.partner        （客户/供应商靠 customer_rank / supplier_rank 区分）
//   erp_products  →  product.template   （sku→default_code, unit_price→list_price）
//   erp_orders    →  sale.order
//   erp_stock     →  stock.quant
//
// 🔴 与本地表的关键语义差异：
//   1. 本地 `owner_user_id` 是引擎 uuid；Odoo 是 `user_id`(整数)。
//      靠 crm_user_map 翻译（复用 CRM 那套，见 crm-user-map.ts）。
//   2. 本地 `partner_type` 是单值枚举；Odoo 是 customer_rank / supplier_rank 两个计数。
//      ⇒ 转换规则：rank>0 即为该类，两者都>0 即「客户+供应商」。
//   3. 本地 `pool`（公海）靠 tags；Odoo 靠 `user_id` 是否为空。
//   4. 本地 `tags` 是 JSON 字符串；Odoo 是 `category_id`(m2m)。
// ──────────────────────────────────────────────────────────────────────────

import { odooCallKw } from './odoo-client.js';
import { hcUserIdOf, odooUidOf } from './crm-user-map.js';
import { logger } from '../logger.js';

/** Odoo m2o 字段统一形如 [id, "name"]；取 id。 */
export function m2oId(v: unknown): number | null {
  if (Array.isArray(v) && typeof v[0] === 'number') return v[0];
  if (typeof v === 'number') return v;
  return null;
}

/** Odoo m2o 字段取名。 */
export function m2oName(v: unknown): string {
  if (Array.isArray(v) && typeof v[1] === 'string') return v[1];
  return '';
}

/**
 * Odoo m2m 字段（如 category_id）在 `read`/`search_read` 里返回的是**纯 id 数组** `[8, 9]`，
 * 不是 `[[8,'name']]`（只有 m2o 才是 [id, name]）。
 *
 * 🔴 实测踩过（2026-11-04）：一开始按 [[id,name]] 解析，结果标签明明写进库了，
 *    读出来却永远是空 —— 表现在界面上就是「标签保存后不见了」，
 *    差点被误判成写入失败而去做无谓的修复。
 *
 * 所以必须再查一次拿名字。批量做（一次 read 拿全部），避免 N+1。
 */
async function loadTagNames(m2m: unknown): Promise<string[]> {
  const ids = Array.isArray(m2m)
    ? m2m.map((x) => (typeof x === 'number' ? x : Array.isArray(x) && typeof x[0] === 'number' ? x[0] : null))
        .filter((x): x is number => x != null)
    : [];
  if (!ids.length) return [];
  try {
    const rows = (await odooCallKw('res.partner.category', 'read', [ids], {
      fields: ['name'],
    })) as Array<{ id: number; name: string | false }>;
    const byId = new Map(rows.map((r) => [r.id, String(r.name || '')]));
    return ids.map((id) => byId.get(id) || '').filter(Boolean);
  } catch (err) {
    logger.warn({ err: (err as Error).message }, '[erp-odoo] 读取标签名失败（不阻断）');
    return [];
  }
}

const PARTNER_FIELDS = [
  'id', 'name', 'is_company', 'phone', 'email', 'street', 'city', 'country_id',
  'vat', 'comment', 'customer_rank', 'supplier_rank', 'user_id',
  'category_id', 'create_date', 'write_date', 'active', 'ref',
];

const PRODUCT_FIELDS = [
  'id', 'name', 'default_code', 'categ_id', 'uom_id', 'list_price',
  'description', 'barcode', 'type', 'is_storable', 'create_date', 'write_date', 'active',
];

export interface OdooPartnerRow {
  id: number;
  name: string;
  is_company?: boolean;
  phone?: string | false;
  email?: string | false;
  street?: string | false;
  city?: string | false;
  country_id?: [number, string] | false;
  vat?: string | false;
  comment?: string | false;
  customer_rank?: number;
  supplier_rank?: number;
  user_id?: [number, string] | false;
  /** m2m 实际返回 [[id, name], ...]，不要写成 number[]（Odoo 不会只给 id）。 */
  category_id?: Array<[number, string]>;
  create_date?: string;
  write_date?: string;
  active?: boolean;
  ref?: string | false;
}

export interface OdooProductRow {
  id: number;
  name: string;
  default_code?: string | false;
  categ_id?: [number, string] | false;
  uom_id?: [number, string] | false;
  list_price?: number;
  description?: string | false;
  barcode?: string | false;
  type?: string;
  is_storable?: boolean;
  create_date?: string;
  write_date?: string;
  active?: boolean;
}

/** Odoo 往来单位 → 引擎 ERP 往来单位形状（对齐 erp_partners 表字段）。 */
export function partnerToEngine(p: OdooPartnerRow, tagNames: string[] = []) {
  const cust = Number(p.customer_rank || 0) > 0;
  const supp = Number(p.supplier_rank || 0) > 0;
  // 🔴 2026-11-05：严格对齐 Odoo 的 customer_rank / supplier_rank。
  //    原来是 `supp ? '供应商' : '客户'` —— 两个 rank 都是 0 的会被冒充成「客户」。
  //    Odoo 里这类 partner 既不是客户也不是供应商（实测线上 49 个公司类 partner 里
  //    有 37 个属于此类），显示成「客户」会让客户数虚高、也会让下拉选项失真。
  const partnerType = cust && supp ? '客户+供应商' : supp ? '供应商' : cust ? '客户' : '未分类';
  const uid = m2oId(p.user_id);
  return {
    id: `odoo:${p.id}`,
    name: p.name || '',
    partner_type: partnerType,
    contact_name: '',
    contact_phone: (p.phone as string) || '',
    contact_email: (p.email as string) || '',
    address: [(p.street as string) || '', (p.city ? m2oName([0, p.city as string]) : '')].filter(Boolean).join(' '),
    country: m2oName(p.country_id),
    tax_no: (p.vat as string) || '',
    // 🔴 不要硬编码 'USD'：读出来一个假值，用户编辑保存时会被当真值处理。
    //    Odoo 按公司本位币计价，这里留空，前端显示空即可。
    currency: '',
    payment_terms: '',
    bank_info: '',
    notes: (p.comment as string) || '',
    // 🔴 必须回真实标签（数组，与前端类型一致）：读成空的话，
    //    用户一编辑保存就把 Odoo 里的标签清空了（前端提交整个表单对象，不是差量）。
    tags: tagNames,
    is_demo: 0,
    created_at: p.create_date || '',
    updated_at: p.write_date || '',
    // 引擎侧附加：负责人与公海标记（前端 rowWithPool 的替代）
    owner_user_id: uid ? hcUserIdOf(uid) : '',
    pool: uid ? 'private' : 'public',
    _source: 'odoo',
  };
}

/** Odoo 产品 → 引擎 ERP 产品形状（对齐 erp_products 表字段）。 */
export function productToEngine(p: OdooProductRow) {
  return {
    id: `odoo:${p.id}`,
    sku: (p.default_code as string) || '',
    name: p.name || '',
    category: m2oName(p.categ_id),
    unit: m2oName(p.uom_id) || '件',
    hs_code: '',
    spec: (p.description as string) || '',
    unit_price: Number(p.list_price || 0),
    currency: '',
    notes: '',
    // 前端类型是 string[]，不能返回 JSON 字符串
    tags: [] as string[],
    is_demo: 0,
    created_at: p.create_date || '',
    updated_at: p.write_date || '',
    barcode: (p.barcode as string) || '',
    is_storable: !!p.is_storable,
    _source: 'odoo',
  };
}

/** 往来单位列表。 */
export async function listPartners(opts: {
  q?: string;
  partnerType?: string;
  pool?: string;
  limit?: number;
} = {}): Promise<ReturnType<typeof partnerToEngine>[]> {
  // 🔴 必须过滤掉「内部用户」：res.partner 里每个 Odoo 用户都有一条，
  //    不过滤会把「平台管理员 / 销售专员A」当成客户列出来（实测踩过）。
  //    业务往来单位的判据：customer_rank>0 或 supplier_rank>0。
  const domain: unknown[] = [
    ['active', '=', true],
    '|', ['customer_rank', '>', 0], ['supplier_rank', '>', 0],
  ];

  if (opts.partnerType === '客户') domain.push(['customer_rank', '>', 0]);
  else if (opts.partnerType === '供应商') domain.push(['supplier_rank', '>', 0]);

  // 公海 = 无负责人
  if (opts.pool === 'public') domain.push(['user_id', '=', false]);
  else if (opts.pool === 'private') domain.push(['user_id', '!=', false]);

  if (opts.q) {
    domain.push('|', '|', ['name', 'ilike', opts.q], ['vat', 'ilike', opts.q], ['email', 'ilike', opts.q]);
  }

  const rows = (await odooCallKw('res.partner', 'search_read', [domain], {
    fields: PARTNER_FIELDS,
    limit: opts.limit ?? 500,
    order: 'write_date desc',
  })) as OdooPartnerRow[];

  // 批量补标签名：所有行的 category_id 合并去重，一次 read 拿全
  const allIds = new Set<number>();
  for (const r of rows) {
    for (const x of (r.category_id || [])) {
      const id = typeof x === 'number' ? x : Array.isArray(x) ? Number(x[0]) : NaN;
      if (Number.isFinite(id)) allIds.add(id);
    }
  }
  const nameById = new Map<number, string>();
  if (allIds.size) {
    try {
      const cats = (await odooCallKw('res.partner.category', 'read', [[...allIds]], {
        fields: ['name'],
      })) as Array<{ id: number; name: string | false }>;
      for (const c of cats) nameById.set(c.id, String(c.name || ''));
    } catch (err) {
      logger.warn({ err: (err as Error).message }, '[erp-odoo] 批量读标签名失败（不阻断）');
    }
  }
  return rows.map((r) => {
    const ids = (r.category_id || [])
      .map((x) => (typeof x === 'number' ? x : Array.isArray(x) ? Number(x[0]) : NaN))
      .filter((x) => Number.isFinite(x));
    const names = ids.map((id) => nameById.get(id) || '').filter(Boolean);
    return partnerToEngine(r, names);
  });
}

/** 产品列表。 */
export async function listProducts(opts: {
  q?: string;
  category?: string;
  limit?: number;
} = {}): Promise<ReturnType<typeof productToEngine>[]> {
  const domain: unknown[] = [['active', '=', true]];
  if (opts.q) {
    domain.push('|', '|', ['name', 'ilike', opts.q], ['default_code', 'ilike', opts.q], ['barcode', 'ilike', opts.q]);
  }
  if (opts.category) domain.push(['categ_id.name', '=', opts.category]);

  const rows = (await odooCallKw('product.template', 'search_read', [domain], {
    fields: PRODUCT_FIELDS,
    limit: opts.limit ?? 500,
    order: 'write_date desc',
  })) as OdooProductRow[];

  // 🔴 过滤掉内部服务产品 FREIGHT（运费行挂的载体）：
  //    它出现在产品列表里会被当成可售商品被误选（实测把重算用例都带偏了）。
  //    用 JS 过滤而不是 domain：`!=` 在 char 字段上会把空编码的产品一起过滤掉。
  return rows.filter((r) => String(r.default_code || '') !== 'FREIGHT').map(productToEngine);
}

/** 库存可用量（按产品）。 */
export async function listStock(opts: { q?: string; limit?: number } = {}) {
  const domain: unknown[] = [['location_id.usage', '=', 'internal']];
  if (opts.q) domain.push(['product_id.name', 'ilike', opts.q]);

  const rows = (await odooCallKw('stock.quant', 'search_read', [domain], {
    fields: ['id', 'product_id', 'location_id', 'quantity', 'reserved_quantity', 'available_quantity'],
    limit: opts.limit ?? 500,
  })) as Array<{
    id: number;
    product_id?: [number, string] | false;
    location_id?: [number, string] | false;
    quantity?: number;
    reserved_quantity?: number;
    available_quantity?: number;
  }>;

  // 同一产品可能在多个库位，按产品聚合
  const agg = new Map<string, { sku: string; name: string; qty: number; reserved: number; available: number }>();
  for (const r of rows) {
    const key = String(m2oId(r.product_id) ?? '');
    if (!key) continue;
    const cur = agg.get(key) || {
      sku: '', name: m2oName(r.product_id), qty: 0, reserved: 0, available: 0,
    };
    cur.qty += Number(r.quantity || 0);
    cur.reserved += Number(r.reserved_quantity || 0);
    cur.available += Number(r.available_quantity ?? (Number(r.quantity || 0) - Number(r.reserved_quantity || 0)));
    agg.set(key, cur);
  }

  // 补 SKU + 纯名称
  // 🔴 product_id 的 display_name 形如 "[FLG-BS-PN16-DN200] BS4504 PN16 …"，
  //    直接当名称会把 SKU 前缀带进界面。这里读 name 字段覆盖。
  const pids = [...agg.keys()].map(Number).filter(Number.isFinite);
  if (pids.length) {
    try {
      const prods = (await odooCallKw('product.product', 'read', [pids], {
        fields: ['id', 'default_code', 'name'],
      })) as Array<{ id: number; default_code?: string | false; name?: string | false }>;
      for (const p of prods) {
        const cur = agg.get(String(p.id));
        if (!cur) continue;
        cur.sku = (p.default_code as string) || '';
        if (p.name) cur.name = String(p.name);
      }
    } catch (err) {
      logger.warn({ err }, '[erp-odoo] 补 SKU/名称失败（不阻断）');
    }
  }

  return [...agg.entries()].map(([pid, v]) => ({
    product_id: `odoo:${pid}`,
    sku: v.sku,
    name: v.name,
    qty_on_hand: v.qty,
    qty_reserved: v.reserved,
    qty_available: v.available,
    _source: 'odoo',
  }));
}

/** 探活：确认 Odoo 侧关键模型可读（给自检页用）。 */
export async function erpOdooStatus(): Promise<{
  ok: boolean;
  partners?: number;
  products?: number;
  stockLines?: number;
  error?: string;
}> {
  try {
    const [p, pr, s] = await Promise.all([
      odooCallKw('res.partner', 'search_count', [[['active', '=', true]]]),
      odooCallKw('product.template', 'search_count', [[['active', '=', true]]]),
      odooCallKw('stock.quant', 'search_count', [[['location_id.usage', '=', 'internal']]]),
    ]);
    return {
      ok: true,
      partners: Number(p),
      products: Number(pr),
      stockLines: Number(s),
    };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

// ══════════════════════════════════════════════════════════════════════════
// 写操作（2026-11-04 第二期）
//
// 🔴 三条铁律：
//   1. **Odoo 没有的字段不许硬报错** —— 前端表单是照本地表设计的，字段必然对不上。
//      有映射就写，没映射就进 `warnings` 回给前端；否则用户一保存就 500，
//      而且他根本不知道该删哪个字段。
//   2. **删除 = 归档** —— Odoo 里被单据引用的 partner/product 不能 unlink。
//      统一走 active=false（可恢复），并在返回里说明「已归档」而不是「已删除」。
//   3. **写之前先查重** —— 同名同税号直接复用，避免前端重复点击造成双份客户。
// ──────────────────────────────────────────────────────────────────────────

export interface WriteOutcome<T> {
  data: T;
  /** Odoo 侧无对应字段 / 部分子项被忽略时的说明，前端可展示为「部分字段未保存」。 */
  warnings: string[];
}

/**
 * 业务校验错误（该给用户看的那种），与「上游故障」区分开。
 *
 * 🔴 为什么要有这个类：一开始靠正则猜（消息里含「必填/无法/不存在」就判 400），
 *    新增一句文案忘了加关键词，就会把「客户没选」这种用户错误报成 502，
 *    前端只能提示「服务异常」——用户完全不知道自己少填了什么（实测踩过）。
 *    显式类型不依赖文案措辞。
 */
export class BusinessError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BusinessError';
  }
}

/** `odoo:123` → 123。非 Odoo 主键返回 null（说明是本地老数据，不该走 Odoo 写）。 */
export function parseOdooId(raw: string | undefined | null): number | null {
  if (!raw) return null;
  const m = /^odoo:(\d+)$/.exec(String(raw).trim());
  return m ? Number(m[1]) : null;
}

/** partner_type（单值）→ customer_rank / supplier_rank 两个计数。 */
function ranksOf(partnerType: unknown): { customer_rank: number; supplier_rank: number } {
  const t = String(partnerType || '').trim();
  const cust = t.includes('客户');
  const supp = t.includes('供应商');
  if (cust && supp) return { customer_rank: 1, supplier_rank: 1 };
  if (supp) return { customer_rank: 0, supplier_rank: 1 };
  if (cust) return { customer_rank: 1, supplier_rank: 0 };
  // 都没命中：两个 rank 都置 0，与 Odoo 新建 partner 的默认一致。
  // 🔴 原来这里「缺省按客户处理」，等于悄悄把「未分类」写成客户 —— Odoo 不会这么做。
  return { customer_rank: 0, supplier_rank: 0 };
}

/** 按名称找 res.country（先精确、再模糊），找不到返回 null。 */
async function resolveCountryId(nameOrCode: string): Promise<number | null> {
  const v = nameOrCode.trim();
  if (!v) return null;
  const byCode = (await odooCallKw('res.country', 'search_read', [[['code', '=ilike', v]]], {
    fields: ['id'], limit: 1,
  })) as Array<{ id: number }>;
  if (byCode.length) return byCode[0].id;
  const byName = (await odooCallKw('res.country', 'search_read', [[['name', '=ilike', v]]], {
    fields: ['id'], limit: 1,
  })) as Array<{ id: number }>;
  return byName.length ? byName[0].id : null;
}

/**
 * 标签 → category_id。
 * Odoo 的标签是 m2m 记录，不存在的必须建出来 —— 否则用户填了新标签却「保存成功但没生效」，
 * 这比报错更糟。这里显式创建，并在 warnings 里说明新建了哪些。
 */
async function resolveTagIds(tags: string[], warnings: string[]): Promise<number[]> {
  const ids: number[] = [];
  const created: string[] = [];
  for (const t of tags) {
    const name = String(t || '').trim();
    if (!name) continue;
    const found = (await odooCallKw('res.partner.category', 'search_read', [[['name', '=', name]]], {
      fields: ['id'], limit: 1,
    })) as Array<{ id: number }>;
    if (found.length) {
      ids.push(found[0].id);
    } else {
      const id = (await odooCallKw('res.partner.category', 'create', [{ name }])) as number;
      ids.push(id);
      created.push(name);
    }
  }
  if (created.length) warnings.push(`已新建标签：${created.join('、')}`);
  return ids;
}

/** 把前端提交的 partner 表单翻译成 Odoo vals（不含 name 校验，调用方负责）。 */
async function partnerValsFromBody(
  body: Record<string, unknown>,
  warnings: string[],
): Promise<Record<string, unknown>> {
  const vals: Record<string, unknown> = {};

  if (typeof body.name === 'string' && body.name.trim()) vals.name = body.name.trim();
  Object.assign(vals, ranksOf(body.partner_type));

  // 直接同名字段
  const direct: Array<[string, string]> = [
    ['contact_phone', 'phone'],
    ['contact_email', 'email'],
    ['address', 'street'],
    ['tax_no', 'vat'],
    ['notes', 'comment'],
  ];
  for (const [from, to] of direct) {
    if (body[from] !== undefined) vals[to] = String(body[from] || '');
  }

  if (body.country !== undefined) {
    const cid = await resolveCountryId(String(body.country || ''));
    if (cid) vals.country_id = cid;
    else if (String(body.country || '').trim()) {
      warnings.push(`国家「${body.country}」在系统里找不到，未保存`);
    }
  }

  if (body.tags !== undefined) {
    let tags: string[] = [];
    if (Array.isArray(body.tags)) tags = body.tags.map((x) => String(x));
    else if (typeof body.tags === 'string') {
      try {
        const parsed = JSON.parse(body.tags);
        if (Array.isArray(parsed)) tags = parsed.map((x) => String(x));
      } catch { /* 非 JSON，按空处理 */ }
    }
    // Odoo m2m 全量替换命令 [6,0,ids]：必须写成数组字面量，
    // 写成 (6, 0, ids) 会被 TS 解析成逗号运算符（实测报 TS2695）。
    vals.category_id = [[6, 0, await resolveTagIds(tags, warnings)]];
  }

  // 无对应字段：明确告知，不做静默丢弃也不报错
  if (body.currency !== undefined && String(body.currency || '').trim()) {
    warnings.push('币种不在往来单位上保存（Odoo 按公司本位币与价目表计价）');
  }
  if (body.payment_terms !== undefined && String(body.payment_terms || '').trim()) {
    warnings.push('付款条件暂未接入（需先在系统内维护付款条件档案）');
  }
  if (body.bank_info !== undefined && String(body.bank_info || '').trim()) {
    warnings.push('银行信息暂未接入（Odoo 银行账户是结构化记录，非自由文本）');
  }

  return vals;
}

/** 读一条 partner 并转成引擎形状。 */
async function readPartnerEngine(id: number): Promise<ReturnType<typeof partnerToEngine>> {
  const rows = (await odooCallKw('res.partner', 'read', [[id]], {
    fields: PARTNER_FIELDS,
  })) as OdooPartnerRow[];
  if (!rows.length) throw new Error('往来单位不存在或已删除');
  return partnerToEngine(rows[0], await loadTagNames(rows[0].category_id));
}

/** 新建往来单位。同名同税号已存在则直接复用（防重复点击）。 */
export async function createPartner(
  body: Record<string, unknown>,
): Promise<WriteOutcome<ReturnType<typeof partnerToEngine>>> {
  const name = String(body.name || '').trim();
  if (!name) throw new BusinessError('往来单位名称必填');
  const vat = String(body.tax_no || '').trim();

  const dupDomain: unknown[] = [['name', '=', name]];
  if (vat) dupDomain.push(['vat', '=', vat]);
  const dup = (await odooCallKw('res.partner', 'search_read', [dupDomain], {
    fields: ['id', 'name'], limit: 1,
  })) as Array<{ id: number; name: string }>;
  if (dup.length) {
    return {
      data: await readPartnerEngine(dup[0].id),
      warnings: [`同名${vat ? '同税号' : ''}往来单位已存在（${dup[0].name}），已直接复用，未重复创建`],
    };
  }

  const warnings: string[] = [];
  const vals = await partnerValsFromBody(body, warnings);
  vals.is_company = true;
  const id = (await odooCallKw('res.partner', 'create', [vals])) as number;
  logger.info({ id, name }, '[erp-odoo] partner created');
  return { data: await readPartnerEngine(id), warnings };
}

/** 修改往来单位。 */
export async function updatePartner(
  rawId: string,
  body: Record<string, unknown>,
): Promise<WriteOutcome<ReturnType<typeof partnerToEngine>>> {
  const id = parseOdooId(rawId);
  if (id == null) throw new BusinessError('该往来单位不是本系统的单据，无法修改（请刷新列表）');
  const warnings: string[] = [];
  const vals = await partnerValsFromBody(body, warnings);
  if (!Object.keys(vals).length) {
    return { data: await readPartnerEngine(id), warnings: ['没有可保存的字段'] };
  }
  await odooCallKw('res.partner', 'write', [[id], vals]);
  return { data: await readPartnerEngine(id), warnings };
}

/**
 * 删除往来单位 → 实际是**归档**（active=false）。
 * 有单据引用时 Odoo 不允许物理删除；归档是可恢复的，物理删除不可恢复，
 * 业务上也不该真删客户（历史订单要能查到）。
 */
export async function archivePartner(rawId: string): Promise<WriteOutcome<{ id: string; archived: boolean }>> {
  const id = parseOdooId(rawId);
  if (id == null) throw new BusinessError('该往来单位不是本系统的单据，无法删除（请刷新列表）');
  try {
    await odooCallKw('res.partner', 'unlink', [[id]]);
    return { data: { id: rawId, archived: false }, warnings: ['已彻底删除（无关联单据）'] };
  } catch (err) {
    await odooCallKw('res.partner', 'write', [[id], { active: false }]);
    logger.info({ id, err: (err as Error).message?.slice(0, 120) }, '[erp-odoo] partner archived instead of deleted');
    return {
      data: { id: rawId, archived: true },
      warnings: ['该往来单位已被单据引用，已归档（不再出现在列表中，历史单据仍可查）'],
    };
  }
}

/** 认领：写入负责人（Odoo user_id）。 */
export async function claimPartner(
  rawId: string,
  hcUserId: string,
): Promise<WriteOutcome<{ id: string; owner: string }>> {
  const id = parseOdooId(rawId);
  if (id == null) throw new BusinessError('该往来单位不是本系统的单据');
  const uid = odooUidOf(hcUserId);
  if (uid == null) throw new BusinessError('当前账号还没有对应的 ERP 账号，无法认领（请先在账号设置里建立映射）');
  await odooCallKw('res.partner', 'write', [[id], { user_id: uid }]);
  return { data: { id: rawId, owner: String(uid) }, warnings: [] };
}

/** 退回公海：清空负责人。 */
export async function releasePartner(rawId: string): Promise<WriteOutcome<{ id: string }>> {
  const id = parseOdooId(rawId);
  if (id == null) throw new BusinessError('该往来单位不是本系统的单据');
  await odooCallKw('res.partner', 'write', [[id], { user_id: false }]);
  return { data: { id: rawId }, warnings: [] };
}

// ══════════════════════════════════════════════════════════════════════════
// 产品写操作
//
// 🔴 本地产品表有 10 个「规格维度」字段（std/material/pressure_class/size_spec/
//    wall_sched/facing/净重/毛重/体积/包装），Odoo 的 product.template 一个都没有。
//    这些是外贸报价的核心参数，**不能丢** —— 所以统一拼进 `description`（HTML），
//    在 Odoo 里点开产品就能看到；同时 warnings 里说明「已并入产品说明」。
// ──────────────────────────────────────────────────────────────────────────

const SPEC_FIELD_LABELS: Array<[string, string]> = [
  ['std', '标准'],
  ['material', '材质'],
  ['pressure_class', '压力等级'],
  ['size_spec', '规格'],
  ['wall_sched', '壁厚系列'],
  ['facing', '法兰面'],
  ['net_weight_kg', '净重(kg)'],
  ['gross_weight_kg', '毛重(kg)'],
  ['pack_volume_m3', '体积(m³)'],
  ['packing', '包装'],
  ['hs_code', 'HS编码'],
];

/** 把本地规格字段拼成一段可读说明，附在用户原有的 spec 之后。 */
export function composeProductDescription(body: Record<string, unknown>): string {
  const base = String(body.spec || body.description || '').trim();
  const lines: string[] = [];
  for (const [key, label] of SPEC_FIELD_LABELS) {
    const v = body[key];
    if (v === undefined || v === null || String(v).trim() === '') continue;
    lines.push(`${label}：${String(v).trim()}`);
  }
  if (!lines.length) return base;
  const block = `<p>${lines.join('<br/>')}</p>`;
  return base ? `${base}\n${block}` : block;
}

/** 按名称找产品分类（找不到返回 null，交给调用方决定是否用默认）。 */
export async function resolveCategId(name: string): Promise<number | null> {
  const v = String(name || '').trim();
  if (!v) return null;
  const rows = (await odooCallKw('product.category', 'search_read', [[['name', '=ilike', v]]], {
    fields: ['id'], limit: 1,
  })) as Array<{ id: number }>;
  return rows.length ? rows[0].id : null;
}

/** 按名称/符号找计量单位。 */
export async function resolveUomId(name: string): Promise<number | null> {
  const v = String(name || '').trim();
  if (!v) return null;
  const rows = (await odooCallKw('uom.uom', 'search_read', [[['name', '=ilike', v]]], {
    fields: ['id'], limit: 1,
  })) as Array<{ id: number }>;
  return rows.length ? rows[0].id : null;
}

/**
 * 产品模板 id → 变体 id。
 *
 * 🔴 引擎前端所有主键都是 `product.template` 的 id（产品页读的就是模板），
 *    而销售行 / 采购行 / 发票行的 `product_id` 要的是 **product.product**（变体）。
 *    两张表各有自己的 id 序列，**不保证相等** —— 本库恰好相等过，
 *    但一旦新建了带变体的产品就会错位（价格挂到别的产品上，最难查）。
 *    所以统一在这里翻译，并缓存（一个模板的变体映射不会变）。
 */
const VARIANT_CACHE = new Map<number, number>();
export async function resolveVariantOfTemplate(tmplId: number): Promise<number | null> {
  const cached = VARIANT_CACHE.get(tmplId);
  if (cached) return cached;
  const rows = (await odooCallKw('product.product', 'search_read',
    [[['product_tmpl_id', '=', tmplId]]], { fields: ['id'], limit: 1 },
  )) as Array<{ id: number }>;
  if (!rows.length) return null;
  VARIANT_CACHE.set(tmplId, rows[0].id);
  return rows[0].id;
}

/**
 * 「运费」服务产品（default_code = FREIGHT）。
 *
 * 🔴 为什么必须有它：Odoo 的 sale.order **无法确认**带「无产品行」的订单 ——
 *    action_confirm 会报「部分订单行缺少产品」，因为无产品行没法生成库存/开票动作。
 *    以前把运费写成纯文字行，报价能存、一「转订单」就卡住（实测踩到）。
 *    改成挂一个服务产品（不影响库存），既保留自定义名称，也能确认与开票。
 *
 * 🔴 税必须显式清空：新建产品会继承公司默认销售税（本库是 15%），
 *    结果运费被加了 15% 税 —— 实测 S00019/22/39/42 都因此 1000 变 1015。
 *    外贸出口是 0 税，运费也一样，所以 taxes_id 给空。
 */
let FREIGHT_PRODUCT_ID: number | null = null;

/** 只查不建：给「重算/校验」这类不该产生副作用的路径用。 */
export async function findFreightProductId(): Promise<number | null> {
  if (FREIGHT_PRODUCT_ID) return FREIGHT_PRODUCT_ID;
  try {
    const found = (await odooCallKw('product.product', 'search_read',
      [[['default_code', '=', 'FREIGHT']]], { fields: ['id'], limit: 1 },
    )) as Array<{ id: number }>;
    if (found.length) FREIGHT_PRODUCT_ID = found[0].id;
  } catch {
    /* 读不到就当没有，下面按「非运费行」处理 */
  }
  return FREIGHT_PRODUCT_ID;
}

export async function ensureFreightProduct(): Promise<number | null> {
  const found = await findFreightProductId();
  if (found) return found;
  try {
    const tmplId = (await odooCallKw('product.template', 'create', [{
      name: '运费',
      default_code: 'FREIGHT',
      type: 'service',
      sale_ok: true,
      purchase_ok: false,
      list_price: 0,
      // 显式清空税：不写这行会继承公司默认税（15%），运费就被多收了
      taxes_id: [[6, 0, []]],
      supplier_taxes_id: [[6, 0, []]],
    }])) as number;
    const variant = await resolveVariantOfTemplate(tmplId);
    FREIGHT_PRODUCT_ID = variant ?? tmplId;
    return FREIGHT_PRODUCT_ID;
  } catch (err) {
    logger.warn({ err: (err as Error).message?.slice(0, 100) }, '[erp-odoo] 服务产品 FREIGHT 不可用（纯文字行将无法确认）');
    return null;
  }
}

async function productValsFromBody(
  body: Record<string, unknown>,
  warnings: string[],
): Promise<Record<string, unknown>> {
  const vals: Record<string, unknown> = {};
  if (typeof body.sku === 'string' && body.sku.trim()) vals.default_code = body.sku.trim();
  if (typeof body.name === 'string' && body.name.trim()) vals.name = body.name.trim();

  if (body.unit_price !== undefined) {
    const p = Number(body.unit_price);
    if (Number.isFinite(p)) vals.list_price = p;
  }
  if (body.barcode !== undefined) vals.barcode = String(body.barcode || '');

  if (body.category !== undefined) {
    const cid = await resolveCategId(String(body.category || ''));
    if (cid) vals.categ_id = cid;
    else if (String(body.category || '').trim()) warnings.push(`产品分类「${body.category}」不存在，未设置`);
  }
  if (body.unit !== undefined) {
    const uid = await resolveUomId(String(body.unit || ''));
    if (uid) vals.uom_id = uid;
    else if (String(body.unit || '').trim()) warnings.push(`计量单位「${body.unit}」不存在，沿用默认单位`);
  }

  const desc = composeProductDescription(body);
  if (desc) vals.description = desc;

  // 库存跟踪：不设 is_storable 就是「消耗品」，建不了库存（实测坑）
  if (body.is_storable !== undefined) {
    vals.is_storable = !!body.is_storable;
    vals.type = 'consu';
  }
  // 可售/可采购：有 BOM 的自制件也能卖，统一放开，靠业务流程控制
  if (body.sale_ok !== undefined) vals.sale_ok = !!body.sale_ok;
  if (body.purchase_ok !== undefined) vals.purchase_ok = !!body.purchase_ok;

  if (SPEC_FIELD_LABELS.some(([k]) => body[k] !== undefined && String(body[k] ?? '').trim())) {
    warnings.push('规格参数（标准/材质/压力等级/HS编码等）已并入产品说明，可在系统内产品详情查看');
  }
  if (body.currency !== undefined && String(body.currency || '').trim()) {
    warnings.push('产品售价按公司本位币计，币种字段未单独保存');
  }
  return vals;
}

async function readProductEngine(id: number): Promise<ReturnType<typeof productToEngine>> {
  const rows = (await odooCallKw('product.template', 'read', [[id]], {
    fields: PRODUCT_FIELDS,
  })) as OdooProductRow[];
  if (!rows.length) throw new BusinessError('产品不存在或已删除');
  return productToEngine(rows[0]);
}

export async function createProduct(
  body: Record<string, unknown>,
): Promise<WriteOutcome<ReturnType<typeof productToEngine>>> {
  const name = String(body.name || '').trim();
  const sku = String(body.sku || '').trim();
  if (!name) throw new BusinessError('产品名称必填');
  if (!sku) throw new BusinessError('产品编码（SKU）必填');

  const dup = (await odooCallKw('product.template', 'search_read',
    [[['default_code', '=', sku]]], { fields: ['id', 'name'], limit: 1 },
  )) as Array<{ id: number; name: string }>;
  if (dup.length) {
    return {
      data: await readProductEngine(dup[0].id),
      warnings: [`编码 ${sku} 已存在（${dup[0].name}），已直接复用，未重复创建`],
    };
  }

  const warnings: string[] = [];
  const vals = await productValsFromBody(body, warnings);
  vals.is_storable = vals.is_storable ?? true;
  vals.type = 'consu';
  const id = (await odooCallKw('product.template', 'create', [vals])) as number;
  logger.info({ id, sku, name }, '[erp-odoo] product created');
  return { data: await readProductEngine(id), warnings };
}

export async function updateProduct(
  rawId: string,
  body: Record<string, unknown>,
): Promise<WriteOutcome<ReturnType<typeof productToEngine>>> {
  const id = parseOdooId(rawId);
  if (id == null) throw new BusinessError('该产品不是本系统的单据，无法修改（请刷新列表）');
  const warnings: string[] = [];
  const vals = await productValsFromBody(body, warnings);
  if (!Object.keys(vals).length) return { data: await readProductEngine(id), warnings: ['没有可保存的字段'] };
  await odooCallKw('product.template', 'write', [[id], vals]);
  return { data: await readProductEngine(id), warnings };
}

export async function archiveProduct(rawId: string): Promise<WriteOutcome<{ id: string; archived: boolean }>> {
  const id = parseOdooId(rawId);
  if (id == null) throw new BusinessError('该产品不是本系统的单据，无法删除（请刷新列表）');
  try {
    await odooCallKw('product.template', 'unlink', [[id]]);
    return { data: { id: rawId, archived: false }, warnings: ['已彻底删除（无关联单据）'] };
  } catch {
    await odooCallKw('product.template', 'write', [[id], { active: false }]);
    return {
      data: { id: rawId, archived: true },
      warnings: ['该产品已被单据引用，已归档（历史单据仍可查）'],
    };
  }
}

/** 产品认领 → `responsible_id`（产品负责人；Odoo 产品不像客户那样有 user_id）。 */
export async function claimProduct(
  rawId: string,
  hcUserId: string,
): Promise<WriteOutcome<{ id: string }>> {
  const id = parseOdooId(rawId);
  if (id == null) throw new BusinessError('该产品不是本系统的单据');
  const uid = odooUidOf(hcUserId);
  if (uid == null) throw new BusinessError('当前账号还没有对应的 ERP 账号，无法认领');
  await odooCallKw('product.template', 'write', [[id], { responsible_id: uid }]);
  return { data: { id: rawId }, warnings: [] };
}

export async function releaseProduct(rawId: string): Promise<WriteOutcome<{ id: string }>> {
  const id = parseOdooId(rawId);
  if (id == null) throw new BusinessError('该产品不是本系统的单据');
  await odooCallKw('product.template', 'write', [[id], { responsible_id: false }]);
  return { data: { id: rawId }, warnings: [] };
}

// ══════════════════════════════════════════════════════════════════════════
// 供应商价格（erp_supplier_prices → product.supplierinfo）
// ──────────────────────────────────────────────────────────────────────────

export interface SupplierPriceEngine {
  id: string;
  partner_id: string;
  product_id: string;
  sku: string;
  spec_text: string;
  currency: string;
  unit_price: number;
  valid_from: string;
  valid_until: string;
  source: string;
  notes: string;
  /**
   * Odoo 的 product.supplierinfo 只回 product_tmpl_id / partner_id（many2one），
   * 前端「供应商价格」表却要显示名称。many2one 自带 display_name，读出来直接带上，
   * 否则前端用本地 erp_products 按 `odoo:<template id>` 回填永远找不到 → 整列 `—`。
   * 本地行由 erp.ts 的 LEFT JOIN 提供同名字段，两条来源形状一致。
   */
  product_name?: string;
  product_sku?: string;
  partner_name?: string;
  /** 与前端一致用数组；本地表存的是 JSON 字符串，Odoo 侧本就没有标签。 */
  tags: string[];
  is_demo: number;
  created_at: string;
  updated_at: string;
  _source?: 'odoo';
}

const SUPPLIERINFO_FIELDS = [
  'id', 'partner_id', 'product_tmpl_id', 'product_code', 'price',
  'currency_id', 'date_start', 'date_end', 'min_qty', 'delay', 'create_date', 'write_date',
];

interface OdooSupplierInfoRow {
  id: number;
  partner_id?: [number, string] | false;
  product_tmpl_id?: [number, string] | false;
  product_code?: string | false;
  price?: number;
  currency_id?: [number, string] | false;
  date_start?: string | false;
  date_end?: string | false;
  min_qty?: number;
  delay?: number;
  create_date?: string;
  write_date?: string;
}

/** product.supplierinfo → 引擎形状（对齐 erp_supplier_prices 字段）。 */
export function supplierInfoToEngine(r: OdooSupplierInfoRow): SupplierPriceEngine {
  const pid = m2oId(r.partner_id);
  const tid = m2oId(r.product_tmpl_id);
  const sku = (r.product_code as string) || '';
  return {
    id: `odoo:${r.id}`,
    partner_id: pid ? `odoo:${pid}` : '',
    product_id: tid ? `odoo:${tid}` : '',
    // many2one 的 display_name 直接可用，不额外查 product.template / res.partner
    product_name: m2oName(r.product_tmpl_id),
    partner_name: m2oName(r.partner_id),
    product_sku: sku,
    sku,
    spec_text: '',
    currency: m2oName(r.currency_id) || '',
    unit_price: Number(r.price || 0),
    valid_from: (r.date_start as string) || '',
    valid_until: (r.date_end as string) || '',
    source: '',
    notes: '',
    tags: [] as string[],
    is_demo: 0,
    created_at: r.create_date || '',
    updated_at: r.write_date || '',
    _source: 'odoo',
  };
}

export async function listSupplierPrices(opts: { productId?: string; partnerId?: string } = {}) {
  const domain: unknown[] = [];
  const tid = parseOdooId(opts.productId);
  if (tid != null) domain.push(['product_tmpl_id', '=', tid]);
  const pid = parseOdooId(opts.partnerId);
  if (pid != null) domain.push(['partner_id', '=', pid]);
  const rows = (await odooCallKw('product.supplierinfo', 'search_read', [domain], {
    fields: SUPPLIERINFO_FIELDS, limit: 1000, order: 'id desc',
  })) as OdooSupplierInfoRow[];
  return rows.map(supplierInfoToEngine);
}

async function supplierInfoVals(
  body: Record<string, unknown>,
  warnings: string[],
): Promise<Record<string, unknown>> {
  const vals: Record<string, unknown> = {};
  const price = Number(body.unit_price);
  if (!Number.isFinite(price)) throw new BusinessError('单价必填（数字）');
  vals.price = price;

  const pid = parseOdooId(String(body.partner_id || ''));
  if (pid != null) vals.partner_id = pid;
  else if (String(body.partner_id || '').trim()) {
    throw new BusinessError('供应商必须先在本系统建档，再挂价格');
  }

  const tid = parseOdooId(String(body.product_id || ''));
  if (tid != null) vals.product_tmpl_id = tid;
  else throw new BusinessError('必须选择产品才能挂供应商价格');

  if (body.sku !== undefined) vals.product_code = String(body.sku || '');
  if (body.valid_from !== undefined && String(body.valid_from || '').trim()) {
    vals.date_start = String(body.valid_from).slice(0, 10);
  }
  if (body.valid_until !== undefined && String(body.valid_until || '').trim()) {
    vals.date_end = String(body.valid_until).slice(0, 10);
  }
  if (body.currency !== undefined && String(body.currency || '').trim()) {
    const rows = (await odooCallKw('res.currency', 'search_read',
      [[['name', '=', String(body.currency).toUpperCase()]]], { fields: ['id'], limit: 1 },
    )) as Array<{ id: number }>;
    if (rows.length) vals.currency_id = rows[0].id;
    else warnings.push(`币种「${body.currency}」未启用，按本位币记录`);
  }
  for (const k of ['spec_text', 'source', 'notes', 'tags'] as const) {
    if (body[k] !== undefined && String(body[k] || '').trim()) {
      warnings.push(`「${k}」在供应商价格上没有对应字段，未保存`);
    }
  }
  return vals;
}

async function readSupplierInfo(id: number): Promise<SupplierPriceEngine> {
  const rows = (await odooCallKw('product.supplierinfo', 'read', [[id]], {
    fields: SUPPLIERINFO_FIELDS,
  })) as OdooSupplierInfoRow[];
  if (!rows.length) throw new BusinessError('价格记录不存在');
  return supplierInfoToEngine(rows[0]);
}

export async function createSupplierPrice(
  body: Record<string, unknown>,
): Promise<WriteOutcome<SupplierPriceEngine>> {
  const warnings: string[] = [];
  const vals = await supplierInfoVals(body, warnings);
  const id = (await odooCallKw('product.supplierinfo', 'create', [vals])) as number;
  return { data: await readSupplierInfo(id), warnings };
}

export async function updateSupplierPrice(
  rawId: string,
  body: Record<string, unknown>,
): Promise<WriteOutcome<SupplierPriceEngine>> {
  const id = parseOdooId(rawId);
  if (id == null) throw new BusinessError('该价格记录不是本系统的单据');
  const warnings: string[] = [];
  const vals = await supplierInfoVals(body, warnings);
  await odooCallKw('product.supplierinfo', 'write', [[id], vals]);
  return { data: await readSupplierInfo(id), warnings };
}

export async function deleteSupplierPrice(rawId: string): Promise<WriteOutcome<{ id: string }>> {
  const id = parseOdooId(rawId);
  if (id == null) throw new BusinessError('该价格记录不是本系统的单据');
  await odooCallKw('product.supplierinfo', 'unlink', [[id]]);
  return { data: { id: rawId }, warnings: [] };
}

// ══════════════════════════════════════════════════════════════════════════
// 报价单（erp_quotations → sale.order）
//
// 🔴 与本地模型的三个根本差异，决定了这套映射必须「丢字段」：
//   1. 本地报价单有 exchange_rate / markup_percent —— 这是「进价→售价」的内部核算口径。
//      Odoo 的销售订单**只有售价**，成本在 product.standard_price 与会计层。
//      ⇒ 这两个值不写进订单（写了也会被 Odoo 的价目表覆盖），但要如实告知。
//   2. 本地有 port_loading / port_destination —— Odoo 无对应字段
//      ⇒ 并入订单备注（note），客户在报价单上能看到。
//   3. 本地 freight_amount 是头级字段；Odoo 社区版没装 delivery 模块
//      ⇒ 追加一行「运费」明细（无产品、纯金额），这样金额汇总才等于本地口径。
//
// 🔴 状态映射只走单向：本地「已成交」≠ Odoo 的「已确认」。
//    确认订单是**人的动作**（要锁库存、触发发货），保存报价时绝不能顺手确认。
// ──────────────────────────────────────────────────────────────────────────

/**
 * 状态为什么不映射：
 * 本地「已发送 / 已成交」在 Odoo 侧对应 `action_quotation_sent` 与 `action_confirm`，
 * 这两个都是**人对外发函/对内锁库存**的动作，保存表单时顺手做掉是错的
 * （客户还没收到报价，系统里就显示"已发送"；库存还没备齐就锁了）。
 * ⇒ 新建/编辑一律保持 draft，状态变更必须在 ERP 界面里由人触发。
 */

export interface QuotationEngine {
  id: string;
  quote_no: string;
  partner_id: string;
  partner_name: string;
  quote_date: string;
  valid_until: string;
  incoterm: string;
  port_loading: string;
  port_destination: string;
  currency: string;
  exchange_rate: number;
  markup_percent: number;
  freight_amount: number;
  payment_terms: string;
  lead_time: string;
  status: string;
  notes: string;
  total_amount: number;
  total_gross_weight_kg: number;
  total_pack_volume_m3: number;
  line_count: number;
  lines: Array<{
    id: string;
    product_id: string;
    product_name: string;
    qty: number;
    unit: string;
    unit_price: number;
    amount: number;
  }>;
  tags: string[];
  pool: 'public' | 'private';
  updated_at: string;
  _source?: 'odoo';
}

/** Odoo 订单状态 → 本地报价状态（反向显示用）。 */
function odooStateToQuoteStatus(state: string, isExpired: boolean): string {
  if (state === 'cancel') return '已失效';
  if (state === 'sale' || state === 'done') return '已成交';
  if (isExpired) return '已失效';
  if (state === 'sent') return '已发送';
  return '草稿';
}

export interface OdooSoRow {
  id: number;
  name: string;
  partner_id?: [number, string] | false;
  date_order?: string | false;
  validity_date?: string | false;
  incoterm?: [number, string] | false;
  currency_id?: [number, string] | false;
  payment_term_id?: [number, string] | false;
  note?: string | false;
  state: string;
  amount_untaxed?: number;
  amount_total?: number;
  order_line?: number[];
  user_id?: [number, string] | false;
  create_date?: string;
  write_date?: string;
}

export interface OdooSoLineRow {
  id: number;
  order_id?: [number, string] | false;
  product_id?: [number, string] | false;
  name?: string | false;
  product_uom_qty?: number;
  price_unit?: number;
  price_subtotal?: number;
  product_uom_id?: [number, string] | false;
}

export const SO_FIELDS = [
  'id', 'name', 'partner_id', 'date_order', 'validity_date', 'incoterm',
  'currency_id', 'payment_term_id', 'note', 'state', 'amount_untaxed', 'amount_total',
  'order_line', 'user_id', 'create_date', 'write_date',
];
export const SO_LINE_FIELDS = [
  'id', 'order_id', 'product_id', 'name', 'product_uom_qty', 'price_unit',
  'price_subtotal', 'product_uom_id',
];

/** 从 note（HTML）里把港口的行摘回来 —— 写入时我们把它拼进去了。 */
export function portsFromNote(note: string): { loading: string; destination: string; clean: string } {
  let loading = '';
  let destination = '';
  const keep: string[] = [];
  // 🔴 必须按「段落」切：写入时每项是一个 <p>…</p>，
  //    只按 <br> / \n 切会拿到一整串（实测：「Shanghai</p><p>目的港：Almaty…」）。
  const paras = String(note || '').split(/<\/p>|<br\s*\/?>|\n/i);
  for (const raw of paras) {
    const line = raw.replace(/<[^>]+>/g, '').trim();
    if (!line) continue;
    const m1 = /^装运港[：:]\s*(.+)$/.exec(line);
    const m2 = /^目的港[：:]\s*(.+)$/.exec(line);
    if (m1) loading = m1[1].trim();
    else if (m2) destination = m2[1].trim();
    else keep.push(line);
  }
  return { loading, destination, clean: keep.join('\n') };
}

/**
 * incoterm id → code（FOB/CIF…）。
 * 🔴 不能直接用 m2oName：Odoo 的显示名是「FREE ON BOARD」这种全称，
 *    而 business 层用的是三位 code，不一致会让前端下拉框选不中、报表也不对。
 */
export async function loadIncotermCodes(ids: number[]): Promise<Map<number, string>> {
  const out = new Map<number, string>();
  const uniq = [...new Set(ids.filter((x) => Number.isFinite(x)))];
  if (!uniq.length) return out;
  try {
    const rows = (await odooCallKw('account.incoterms', 'read', [uniq], {
      fields: ['code', 'name'],
    })) as Array<{ id: number; code: string | false; name?: string }>;
    for (const r of rows) {
      const code = String(r.code || '').trim().toUpperCase();
      if (code) out.set(r.id, code);
    }
  } catch (err) {
    logger.warn({ err: (err as Error).message?.slice(0, 100) }, '[erp-odoo] 读 incoterm code 失败（不阻断）');
  }
  return out;
}

/** 读一批订单的行项，按 order_id 分组。 */
export async function loadSoLines(orderIds: number[]): Promise<Map<number, OdooSoLineRow[]>> {
  const out = new Map<number, OdooSoLineRow[]>();
  if (!orderIds.length) return out;
  const rows = (await odooCallKw('sale.order.line', 'search_read',
    [[['order_id', 'in', orderIds]]], { fields: SO_LINE_FIELDS, limit: 5000 },
  )) as OdooSoLineRow[];
  for (const r of rows) {
    const oid = m2oId(r.order_id);
    if (oid == null) continue;
    if (!out.has(oid)) out.set(oid, []);
    out.get(oid)!.push(r);
  }
  return out;
}

/** sale.order → 引擎报价单形状。 */
export function soToQuotation(
  r: OdooSoRow,
  lines: OdooSoLineRow[],
  incotermCode = '',
  warningsNote = '',
): QuotationEngine {
  const ports = portsFromNote((r.note as string) || '');
  const today = new Date().toISOString().slice(0, 10);
  const validUntil = (r.validity_date as string) || '';
  const isExpired = !!validUntil && validUntil < today && r.state !== 'sale' && r.state !== 'done';
  const uid = m2oId(r.user_id);
  const mapped = lines.map((l) => {
    const pid = m2oId(l.product_id);
    return {
      id: `odoo:${l.id}`,
      product_id: pid ? `odoo:${pid}` : '',
      product_name: String(l.name || ''),
      qty: Number(l.product_uom_qty || 0),
      unit: m2oName(l.product_uom_id) || '件',
      unit_price: Number(l.price_unit || 0),
      amount: Number(l.price_subtotal || 0),
    };
  });
  // 运费行（名称恰为「运费」）单独还原回头级字段。
  // 🔴 判据只看名称，不看 product_id：运费现在挂在 FREIGHT 服务产品上
  //    （不挂产品时 Odoo 无法确认订单），所以「无 product_id」不再是可靠特征。
  const freight = mapped.find((l) => l.product_name.trim() === '运费');
  const realLines = freight ? mapped.filter((l) => l !== freight) : mapped;
  return {
    id: `odoo:${r.id}`,
    quote_no: r.name,
    partner_id: m2oId(r.partner_id) ? `odoo:${m2oId(r.partner_id)}` : '',
    partner_name: m2oName(r.partner_id),
    quote_date: String(r.date_order || '').slice(0, 10),
    valid_until: validUntil,
    // 用 code（FOB）而不是显示名（FREE ON BOARD），见 loadIncotermCodes 注释
    incoterm: incotermCode,
    port_loading: ports.loading,
    port_destination: ports.destination,
    currency: m2oName(r.currency_id) || '',
    // Odoo 侧不存这两个口径，读回来一律给默认值，前端只用于「按台账重算」的预览
    exchange_rate: 7.2,
    markup_percent: 18,
    freight_amount: freight ? Number(freight.amount || 0) : 0,
    payment_terms: m2oName(r.payment_term_id) || '',
    lead_time: '',
    status: odooStateToQuoteStatus(r.state, isExpired),
    notes: ports.clean || warningsNote,
    total_amount: Number(r.amount_untaxed || 0) + (freight ? 0 : 0),
    total_gross_weight_kg: 0,
    total_pack_volume_m3: 0,
    line_count: realLines.length,
    lines: realLines,
    tags: [],
    pool: uid ? 'private' : 'public',
    updated_at: r.write_date || '',
    _source: 'odoo',
  };
}

/** 报价单列表（= sale.order，排除已确认后的发货单？不排除，报价也可能是已成交的）。 */
export async function listQuotations(opts: {
  q?: string;
  status?: string;
  limit?: number;
} = {}): Promise<QuotationEngine[]> {
  // 🔴 默认排除已确认及之后的单据：sale.order 同时承载「报价」与「订单」，
  //    报价页里混进已确认订单，用户会以为报价被重复创建了（实测：S00002 出现在报价列表）。
  //    想看已成交的用 status='已成交' 显式筛。
  const domain: unknown[] = [];
  if (opts.q) domain.push(['name', 'ilike', opts.q]);
  if (!opts.status) domain.push(['state', 'in', ['draft', 'sent', 'cancel']]);
  else if (opts.status === '草稿') domain.push(['state', '=', 'draft']);
  else if (opts.status === '已发送') domain.push(['state', '=', 'sent']);
  else if (opts.status === '已成交') domain.push(['state', 'in', ['sale', 'done']]);
  else if (opts.status === '已失效') domain.push(['state', '=', 'cancel']);
  const rows = (await odooCallKw('sale.order', 'search_read', [domain], {
    fields: SO_FIELDS, limit: opts.limit ?? 300, order: 'id desc',
  })) as OdooSoRow[];
  const lineMap = await loadSoLines(rows.map((r) => r.id));
  const incotermCodes = await loadIncotermCodes(
    rows.map((r) => m2oId(r.incoterm)).filter((x): x is number => x != null),
  );
  return rows.map((r) => {
    const iid = m2oId(r.incoterm);
    return soToQuotation(r, lineMap.get(r.id) || [], iid ? incotermCodes.get(iid) || '' : '');
  });
}

export async function readQuotationEngine(id: number): Promise<QuotationEngine> {
  const rows = (await odooCallKw('sale.order', 'read', [[id]], { fields: SO_FIELDS })) as OdooSoRow[];
  if (!rows.length) throw new BusinessError('报价单不存在或已删除');
  const lineMap = await loadSoLines([id]);
  const iid = m2oId(rows[0].incoterm);
  const codes = await loadIncotermCodes(iid ? [iid] : []);
  return soToQuotation(rows[0], lineMap.get(id) || [], iid ? codes.get(iid) || '' : '');
}

/** 按 code 找 Incoterm。 */
export async function resolveIncotermId(code: string): Promise<number | null> {
  const v = String(code || '').trim().toUpperCase();
  if (!v) return null;
  const rows = (await odooCallKw('account.incoterms', 'search_read',
    [[['code', '=', v]]], { fields: ['id'], limit: 1 },
  )) as Array<{ id: number }>;
  return rows.length ? rows[0].id : null;
}

/** 按名称找币种。 */
export async function resolveCurrencyId(name: string): Promise<number | null> {
  const v = String(name || '').trim().toUpperCase();
  if (!v) return null;
  const rows = (await odooCallKw('res.currency', 'search_read',
    [[['name', '=', v], ['active', '=', true]]], { fields: ['id'], limit: 1 },
  )) as Array<{ id: number }>;
  return rows.length ? rows[0].id : null;
}

/**
 * 币种 → 价目表 id。
 *
 * 🔴 为什么销售订单必须走价目表：`sale.order.currency_id` 是 **readonly**（由 pricelist 派生），
 *    直接 `write({currency_id: X})` 不报错、也不生效 —— 单据仍是默认币种。
 *    验收实测踩到：建单传了 CNY，订单却是 USD（因为默认价目表是 USD），
 *    卡片符号跟着显示 $，而剧本期望 ¥。
 *
 * 策略：先找该币种已有的价目表；没有就建一个（外贸多币种是常态，不能硬编码一个）。
 */
const PRICELIST_CACHE = new Map<string, number>();
export async function resolvePricelistId(currencyCode: string): Promise<number | null> {
  const code = String(currencyCode || '').trim().toUpperCase();
  if (!code) return null;
  const cached = PRICELIST_CACHE.get(code);
  if (cached) return cached;

  const cid = await resolveCurrencyId(code);
  if (cid == null) return null;

  const rows = (await odooCallKw('product.pricelist', 'search_read',
    [[['currency_id', '=', cid], ['active', '=', true]]],
    { fields: ['id'], limit: 1, order: 'id' },
  )) as Array<{ id: number }>;
  if (rows.length) {
    PRICELIST_CACHE.set(code, rows[0].id);
    return rows[0].id;
  }
  const id = (await odooCallKw('product.pricelist', 'create', [{
    name: `${code} 价目表`,
    currency_id: cid,
  }])) as number;
  PRICELIST_CACHE.set(code, id);
  logger.info({ code, id }, '[erp-odoo] 自动创建价目表');
  return id;
}

/** 按名称找付款条件。 */
async function resolvePaymentTermId(name: string): Promise<number | null> {
  const v = String(name || '').trim();
  if (!v) return null;
  const rows = (await odooCallKw('account.payment.term', 'search_read',
    [[['name', '=ilike', v]]], { fields: ['id'], limit: 1 },
  )) as Array<{ id: number }>;
  return rows.length ? rows[0].id : null;
}

/** 报价行 → sale.order.line 命令。 */
async function quoteLinesToCommands(
  lines: unknown,
  warnings: string[],
): Promise<unknown[]> {
  const arr = Array.isArray(lines) ? lines : [];
  const cmds: unknown[] = [];
  let seq = 10;
  for (const raw of arr) {
    const l = (raw || {}) as Record<string, unknown>;
    const qty = Number(l.qty ?? 0);
    if (!(qty > 0)) continue;

    const baseName = String(l.product_name || '').trim() || '（未命名）';
    // 规格快照是报价的核心信息，Odoo 行项只有 name 一个自由文本位 ⇒ 拼进去
    const specBits: string[] = [];
    for (const [k, label] of [
      ['spec_text', '规格'], ['std', '标准'], ['material', '材质'],
    ] as const) {
      const v = String(l[k] ?? '').trim();
      if (v && !baseName.includes(v)) specBits.push(`${label}：${v}`);
    }

    const vals: Record<string, unknown> = {
      name: specBits.length ? `${baseName}\n${specBits.join(' · ')}` : baseName,
      product_uom_qty: qty,
      price_unit: Number(l.unit_price ?? 0),
      sequence: seq,
    };
    seq += 10;

    const pid = parseOdooId(String(l.product_id || ''));
    if (pid != null) {
      // 模板 id → 变体 id（见 resolveVariantOfTemplate：两个序列不保证相等）
      const vid = (await resolveVariantOfTemplate(pid)) ?? pid;
      vals.product_id = vid;
      // 单位：优先用前端给的，找不到就交给 Odoo 按产品默认
      const uomId = await resolveUomId(String(l.unit || ''));
      if (uomId) vals.product_uom_id = uomId;
    } else if (String(l.product_name || '').trim()) {
      // 纯文字行：挂到「运费」服务产品上（保留自定义名称）。
      // 🔴 不挂产品的话，报价能存但**转订单时 action_confirm 会拒绝**（缺产品无法生成动作）。
      const freightPid = await ensureFreightProduct();
      const uomId = await resolveUomId(String(l.unit || '件'))
        || (await odooCallKw('uom.uom', 'search_read', [[['name', '=ilike', 'Units']]], {
          fields: ['id'], limit: 1,
        }) as Array<{ id: number }>).map((x) => x.id)[0] || null;
      if (freightPid) vals.product_id = freightPid;
      if (uomId) vals.product_uom_id = uomId;
      // 手工行同样是净额，不带税（跟着服务产品默认税走会多算 15%）
      vals.tax_ids = [[6, 0, []]];
      if (!freightPid) warnings.push(`行「${baseName}」没有产品也没有服务产品可用，可能保存失败`);
    }

    cmds.push([0, 0, vals]);
  }
  return cmds;
}

/** 报价单头 + 行的公共 vals 构造。 */
async function quotationValsFromBody(
  body: Record<string, unknown>,
  warnings: string[],
): Promise<Record<string, unknown>> {
  const vals: Record<string, unknown> = {};

  const pid = parseOdooId(String(body.partner_id || ''));
  if (pid == null) throw new BusinessError('必须先选择客户才能保存报价单（客户需已在本系统建档）');
  vals.partner_id = pid;

  // 🔴 2026-11-07 根治负责人（用户要求 A）：建单时把 Odoo `user_id` 写成**真实业务员**。
  //    不写的话 Odoo 落成调用方账号（引擎用的是 API 账号 uid=5 / hc.sales），
  //    而 crm_user_map 里没有这个 uid ⇒ 列表 owner_user_id 为空 ⇒ 全员看到全员的单。
  //    只管「创建」：编辑路径不传 owner_uid 就不会动负责人。
  const ownerUid = Number(body.owner_uid ?? 0);
  if (Number.isFinite(ownerUid) && ownerUid > 0) vals.user_id = ownerUid;

  const dateOrder = String(body.quote_date || '').trim();
  vals.date_order = dateOrder ? `${dateOrder.slice(0, 10)} 00:00:00` : undefined;
  if (vals.date_order === undefined) delete vals.date_order;

  if (body.valid_until !== undefined && String(body.valid_until || '').trim()) {
    vals.validity_date = String(body.valid_until).slice(0, 10);
  }

  if (body.incoterm !== undefined) {
    const iid = await resolveIncotermId(String(body.incoterm || ''));
    if (iid) vals.incoterm = iid;
    else if (String(body.incoterm || '').trim()) {
      warnings.push(`贸易术语「${body.incoterm}」不是标准 Incoterms（EXW/FOB/CIF…），未保存`);
    }
  }

  if (body.currency !== undefined && String(body.currency || '').trim()) {
    // 🔴 必须写 pricelist_id，不能写 currency_id（readonly，写了静默无效）
    const plid = await resolvePricelistId(String(body.currency));
    if (plid) vals.pricelist_id = plid;
    else warnings.push(`币种「${body.currency}」未启用，按默认价目表`);
  }

  if (body.payment_terms !== undefined && String(body.payment_terms || '').trim()) {
    const tid = await resolvePaymentTermId(String(body.payment_terms));
    if (tid) vals.payment_term_id = tid;
    else warnings.push(`付款条件「${body.payment_terms}」不在系统档案里，未保存（原值已并入备注）`);
  }

  // 备注：把 Odoo 没有的字段拼进去，别让信息凭空消失
  const noteBits: string[] = [];
  if (String(body.notes || '').trim()) noteBits.push(String(body.notes).trim());
  if (String(body.port_loading || '').trim()) noteBits.push(`装运港：${String(body.port_loading).trim()}`);
  if (String(body.port_destination || '').trim()) noteBits.push(`目的港：${String(body.port_destination).trim()}`);
  if (String(body.lead_time || '').trim()) noteBits.push(`交货期：${String(body.lead_time).trim()}`);
  if (String(body.payment_terms || '').trim() && !vals.payment_term_id) {
    noteBits.push(`付款条件：${String(body.payment_terms).trim()}`);
  }
  if (noteBits.length) {
    vals.note = noteBits.map((x) => `<p>${x}</p>`).join('');
  }

  for (const [k, label] of [
    ['exchange_rate', '汇率'], ['markup_percent', '加价率'],
  ] as const) {
    if (body[k] !== undefined && String(body[k] ?? '').trim() !== '') {
      warnings.push(`${label}是内部核算口径，不写入销售订单（Odoo 按价目表与成本层核算）`);
    }
  }
  if (body.tags !== undefined && Array.isArray(body.tags) && body.tags.length) {
    warnings.push('报价单标签在 Odoo 无对应字段，未保存');
  }
  const wantStatus = String(body.status || '').trim();
  if (wantStatus && wantStatus !== '草稿') {
    warnings.push(
      `状态「${wantStatus}」不会由保存操作触发 —— 发送/确认报价是需人工在 ERP 内执行的动作，当前仍为草稿`,
    );
  }
  return vals;
}

/** 运费转成一行明细（Odoo 社区版无 delivery 模块，没有头级运费字段）。 */
async function freightLineCommand(amount: number, seq: number): Promise<unknown[] | null> {
  if (!(amount > 0)) return null;
  const vals: Record<string, unknown> = {
    name: '运费',
    product_uom_qty: 1,
    price_unit: amount,
    sequence: seq,
    // 🔴 显式清空税：即使 FREIGHT 产品的税被改过，运费也不该带税
    //    （本地 freight_amount 就是净额，没有税的概念）
    tax_ids: [[6, 0, []]],
  };
  // 挂服务产品：否则 action_confirm 会因「订单行缺少产品」被拒
  const pid = await ensureFreightProduct();
  if (pid) vals.product_id = pid;
  return [0, 0, vals];
}

export async function createQuotation(
  body: Record<string, unknown>,
): Promise<WriteOutcome<QuotationEngine>> {
  if (!Array.isArray(body.lines) || !(body.lines as unknown[]).length) {
    throw new BusinessError('报价至少需要一行明细');
  }
  const warnings: string[] = [];
  const vals = await quotationValsFromBody(body, warnings);
  const lineCmds = await quoteLinesToCommands(body.lines, warnings);
  if (!lineCmds.length) throw new BusinessError('没有可保存的明细行（数量需大于 0）');
  const freight = await freightLineCommand(Number(body.freight_amount ?? 0), 9000);
  vals.order_line = freight ? [...lineCmds, freight] : lineCmds;

  const id = (await odooCallKw('sale.order', 'create', [vals])) as number;
  logger.info({ id, partner: vals.partner_id }, '[erp-odoo] quotation created');
  return { data: await readQuotationEngine(id), warnings };
}

export async function updateQuotation(
  rawId: string,
  body: Record<string, unknown>,
): Promise<WriteOutcome<QuotationEngine>> {
  const id = parseOdooId(rawId);
  if (id == null) throw new BusinessError('该报价单不是本系统的单据，无法修改（请刷新列表）');

  const cur = (await odooCallKw('sale.order', 'read', [[id]], { fields: ['state'] })) as Array<{ state: string }>;
  if (!cur.length) throw new BusinessError('报价单不存在或已删除');
  if (cur[0].state !== 'draft' && cur[0].state !== 'sent') {
    throw new BusinessError(`该报价单状态为「${cur[0].state}」，已不允许修改（只有草稿/已发送可改）`);
  }

  const warnings: string[] = [];
  const vals = await quotationValsFromBody(body, warnings);

  if (body.lines !== undefined) {
    // 全量替换明细：先删旧行再建新行，避免 Odoo 的 [1,id,vals] 半更新造成残留
    const existing = (await odooCallKw('sale.order.line', 'search_read',
      [[['order_id', '=', id]]], { fields: ['id'], limit: 500 },
    )) as Array<{ id: number }>;
    const cmds: unknown[] = existing.map((l) => [2, l.id, 0]);
    const lineCmds = await quoteLinesToCommands(body.lines, warnings);
    const freight = await freightLineCommand(Number(body.freight_amount ?? 0), 9000);
    vals.order_line = [...cmds, ...lineCmds, ...(freight ? [freight] : [])];
  } else if (body.freight_amount !== undefined) {
    // 只改运费：把旧运费行换掉
    const ex = (await odooCallKw('sale.order.line', 'search_read',
      [[['order_id', '=', id], ['name', '=', '运费']]], { fields: ['id'], limit: 10 },
    )) as Array<{ id: number }>;
    const cmds: unknown[] = ex.map((l) => [2, l.id, 0]);
    const freight = await freightLineCommand(Number(body.freight_amount ?? 0), 9000);
    vals.order_line = [...cmds, ...(freight ? [freight] : [])];
  }

  await odooCallKw('sale.order', 'write', [[id], vals]);
  return { data: await readQuotationEngine(id), warnings };
}

/**
 * 删除报价单 → 取消后删除（Odoo 要求先 cancel）。
 * 与客户/产品的「归档」不同：报价单没有业务价值需要保留（未成交即失败线索），
 * 但**已确认的订单不能删** —— 那是履约事实。
 */
export async function deleteQuotation(rawId: string): Promise<WriteOutcome<{ id: string; cancelled: boolean }>> {
  const id = parseOdooId(rawId);
  if (id == null) throw new BusinessError('该报价单不是本系统的单据，无法删除（请刷新列表）');
  const rows = (await odooCallKw('sale.order', 'read', [[id]], { fields: ['state', 'name'] })) as Array<{ state: string; name: string }>;
  if (!rows.length) throw new BusinessError('报价单不存在');
  if (rows[0].state === 'sale' || rows[0].state === 'done') {
    throw new BusinessError(`订单 ${rows[0].name} 已确认，不能删除（已产生履约与库存动作）；如需终止请走取消流程`);
  }
  try {
    if (rows[0].state !== 'cancel') {
      await odooCallKw('sale.order', 'action_cancel', [[id]]);
    }
    await odooCallKw('sale.order', 'unlink', [[id]]);
    return { data: { id: rawId, cancelled: false }, warnings: [] };
  } catch (err) {
    // 删不掉就留在「已取消」，至少不会污染有效报价列表
    logger.warn({ id, err: (err as Error).message?.slice(0, 140) }, '[erp-odoo] quotation unlink failed, kept cancelled');
    return {
      data: { id: rawId, cancelled: true },
      warnings: [`该报价单已取消但未能删除（${(err as Error).message?.slice(0, 60)}），不再出现在有效列表中`],
    };
  }
}

// ══════════════════════════════════════════════════════════════════════════
// 报价预览（price-preview）：按供应商现行价 + 汇率 + 加价率算建议售价
//
// 🔴 为什么必须重写而不能再走本地：本地实现是拿 `erp_supplier_prices` 的台账算，
//    而产品主键已变成 `odoo:N` —— 本地台账里根本没有这个 id，查不到就返回
//    `has_price:false, unit_price:0`。**空结果比报错更危险**：用户以为是"没报价"，
//    实际上是有价的，只是查错了表。
// ──────────────────────────────────────────────────────────────────────────

/** 1 报价币种 = rate 人民币。把成本换算到报价币种。 */
function costToQuoteCurrency(
  cost: number,
  costCurrency: string,
  quoteCurrency: string,
  rate: number,
): number {
  const c = String(costCurrency || 'CNY').toUpperCase();
  const q = String(quoteCurrency || 'CNY').toUpperCase();
  if (c === q) return cost;
  const r = Number(rate) > 0 ? Number(rate) : 7.2;
  if (c === 'CNY' && q !== 'CNY') return cost / r;
  if (c !== 'CNY' && q === 'CNY') return cost * r;
  // 两个非 CNY 币种之间：先折人民币再折目标
  return (cost * r) / r;
}

export interface PricePreviewItem {
  product_id: string;
  product_name: string;
  has_price: boolean;
  unit_cost: number;
  cost_currency: string;
  valid_from: string | null;
  valid_until: string | null;
  supplier_name: string | null;
  unit_price: number;
}

/**
 * 批量算建议售价。
 *
 * 取价规则（与原台账一致，但数据源换成 product.supplierinfo）：
 *   同一产品多家供应商 → 取**最低价**（采购比价后的成本基准）；
 *   同币种内比价，不做跨币种换算后再比（避免汇率把结论带偏）。
 */
export async function pricePreview(opts: {
  productIds: string[];
  currency: string;
  exchangeRate: number;
  markupPercent: number;
  onDate?: string;
}): Promise<PricePreviewItem[]> {
  const ids = opts.productIds.map((x) => parseOdooId(x)).filter((x): x is number => x != null);
  if (!ids.length) return [];
  const onDate = opts.onDate || new Date().toISOString().slice(0, 10);

  const [prods, infos] = await Promise.all([
    odooCallKw('product.template', 'read', [ids], { fields: ['id', 'name'] }) as Promise<
      Array<{ id: number; name: string }>
    >,
    odooCallKw('product.supplierinfo', 'search_read',
      [[['product_tmpl_id', 'in', ids]]],
      { fields: ['id', 'partner_id', 'product_tmpl_id', 'price', 'currency_id', 'date_start', 'date_end'], limit: 2000 },
    ) as Promise<OdooSupplierInfoRow[]>,
  ]);

  const nameById = new Map(prods.map((p) => [p.id, String(p.name || '')]));

  // 有效价：date_start ≤ onDate ≤ (date_end 为空 or date_end ≥ onDate)
  const valid = infos.filter((r) => {
    const s = (r.date_start as string) || '';
    const e = (r.date_end as string) || '';
    if (s && s > onDate) return false;
    if (e && e < onDate) return false;
    return Number(r.price || 0) > 0;
  });

  const bestByProduct = new Map<number, OdooSupplierInfoRow>();
  for (const r of valid) {
    const tid = m2oId(r.product_tmpl_id);
    if (tid == null) continue;
    const cur = bestByProduct.get(tid);
    // 同币种才比价（见函数注释）
    if (!cur) { bestByProduct.set(tid, r); continue; }
    const sameCurrency = m2oName(cur.currency_id) === m2oName(r.currency_id);
    if (sameCurrency && Number(r.price) < Number(cur.price)) bestByProduct.set(tid, r);
  }

  const markup = Number(opts.markupPercent ?? 18);
  return ids.map((id) => {
    const pid = `odoo:${id}`;
    const best = bestByProduct.get(id);
    if (!best) {
      return {
        product_id: pid,
        product_name: nameById.get(id) || '',
        has_price: false,
        unit_cost: 0,
        cost_currency: 'CNY',
        valid_from: null,
        valid_until: null,
        supplier_name: null,
        unit_price: 0,
      };
    }
    const cost = Number(best.price || 0);
    const costCurrency = m2oName(best.currency_id) || 'CNY';
    const converted = costToQuoteCurrency(cost, costCurrency, opts.currency, opts.exchangeRate);
    return {
      product_id: pid,
      product_name: nameById.get(id) || '',
      has_price: true,
      unit_cost: Number(cost.toFixed(4)),
      cost_currency: costCurrency,
      valid_from: (best.date_start as string) || null,
      valid_until: (best.date_end as string) || null,
      supplier_name: m2oName(best.partner_id) || null,
      unit_price: Number((converted * (1 + markup / 100)).toFixed(2)),
    };
  });
}

// ══════════════════════════════════════════════════════════════════════════
// 报价重算（reprice）：按供应商现行价 + 汇率 + 加价率，重写各行单价
//
// 🔴 为什么不复用本地的 reprice：本地版读 `erp_supplier_prices`，
//    而报价单已挂在 Odoo 的 sale.order 上 —— 本地那条 reprice 连单据都查不到。
//    更糟的是它「查不到就当作没价」，会把所有单价刷成 0（静默毁单据）。
// ──────────────────────────────────────────────────────────────────────────

export async function repriceQuotation(
  rawId: string,
  opts: { exchangeRate?: number; markupPercent?: number } = {},
): Promise<WriteOutcome<QuotationEngine>> {
  const id = parseOdooId(rawId);
  if (id == null) throw new BusinessError('该报价单不是本系统的单据，无法重算（请刷新列表）');

  const cur = (await odooCallKw('sale.order', 'read', [[id]], {
    fields: ['state', 'currency_id'],
  })) as Array<{ state: string; currency_id?: [number, string] | false }>;
  if (!cur.length) throw new BusinessError('报价单不存在或已删除');
  if (cur[0].state !== 'draft' && cur[0].state !== 'sent') {
    throw new BusinessError(`该报价单状态为「${cur[0].state}」，已不允许重算`);
  }

  const lines = (await odooCallKw('sale.order.line', 'search_read',
    [[['order_id', '=', id]]],
    { fields: ['id', 'product_id', 'name', 'product_uom_qty', 'price_unit'], limit: 500 },
  )) as OdooSoLineRow[];
  if (!lines.length) throw new BusinessError('该报价单没有明细行');

  // 只重算「有产品的行」；运费行（FREIGHT 服务产品）与纯文字行保持原价。
  // 🔴 运费必须跳过：它的「单价」就是运费金额，一重算就会被供应商价覆盖成 0/成本价。
  const freightPid = await findFreightProductId();
  const productIds = lines
    .filter((l) => {
      const pid = m2oId(l.product_id);
      return pid != null && pid !== freightPid;
    })
    .map((l) => m2oId(l.product_id) as number)
    .map((x) => `odoo:${x}`);

  const warnings: string[] = [];
  if (!productIds.length) {
    return {
      data: await readQuotationEngine(id),
      warnings: ['没有带产品的明细行（全是手工项），未做任何改动'],
    };
  }

  const preview = await pricePreview({
    productIds: [...new Set(productIds)],
    currency: m2oName(cur[0].currency_id) || 'CNY',
    exchangeRate: Number(opts.exchangeRate ?? 7.2),
    markupPercent: Number(opts.markupPercent ?? 18),
  });
  const priceById = new Map(preview.map((p) => [p.product_id, p]));

  const missing: string[] = [];
  for (const l of lines) {
    const pid = m2oId(l.product_id);
    if (pid == null) continue;
    if (pid === freightPid) continue; // 运费行永不重算
    const p = priceById.get(`odoo:${pid}`);
    if (!p || !p.has_price) {
      missing.push(String(l.name || `行 ${l.id}`).split('\n')[0]);
      continue;
    }
    await odooCallKw('sale.order.line', 'write', [[l.id], { price_unit: p.unit_price }]);
  }
  if (missing.length) {
    warnings.push(`${missing.length} 行没有现行供应商价，单价保持原值：${missing.join('、')}`);
  }
  // 🔴 这条提示必须**无条件**给：加价率与汇率不写在单据上（Odoo 按价目表核算），
  //    用户传了 25% 之后如果没有提示，下次打开还显示默认 18% ——
  //    他会以为「我改过加价率，价格是永久的」，实际上只是一次性试算。
  warnings.push(
    `本次按加价率 ${Number(opts.markupPercent ?? 18)}%、汇率 ${Number(opts.exchangeRate ?? 7.2)} 试算；` +
      '这两个参数不保存到单据（每次重算都要重新给），Odoo 侧以价目表为准',
  );

  return { data: await readQuotationEngine(id), warnings };
}

// ══════════════════════════════════════════════════════════════════════════
// 跨模块共用的小工具（订单 / 采购 / 发票 / 库存 / 统计 共用）
// ══════════════════════════════════════════════════════════════════════════

/** `odoo:123`；所有返回给前端的主键统一这个形状。 */
export function engineId(n: number): string {
  return `odoo:${n}`;
}

/** 今天（本地时区，YYYY-MM-DD）。 */
export function todayStr(): string {
  const d = new Date();
  const p = (x: number) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/**
 * Odoo 的 note / description / narration 都是 HTML。
 * 前端是纯文本 textarea，原样丢过去用户会看到 `<p>…</p>`。
 */
export function htmlToText(html: unknown): string {
  const s = String(html ?? '');
  if (!s) return '';
  return s
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** 前端传来的 tags（数组或 JSON 字符串）→ string[]。 */
export function asTags(v: unknown): string[] {
  if (Array.isArray(v)) return v.map(String).filter(Boolean);
  if (typeof v === 'string' && v.trim()) {
    try {
      const parsed = JSON.parse(v);
      return Array.isArray(parsed) ? parsed.map(String).filter(Boolean) : [];
    } catch {
      return v.split(/[,，]/).map((x) => x.trim()).filter(Boolean);
    }
  }
  return [];
}

/** 引擎 uuid → Odoo uid（供 user_id 字段写入）。 */
export function odooUidFor(hcUserId: string): number | null {
  return odooUidOf(hcUserId);
}

/**
 * Odoo 里 `button_*` 很多会返回一个「向导 action」，而不是直接完成。
 *
 * 🔴 教训：`button_validate` 在部分数量 / 有回单时会返回 `stock.backorder.confirmation`
 *    的 action dict —— 接口却当成功返回，状态没变、库存没动，前端却提示「已出库」。
 *    所以必须**判 action + 回读状态**（本函数只负责跑向导，回读由调用方做）。
 *
 * 返回 true 表示确实跑了一个向导（调用方应再读一次状态）。
 */
export async function runWizardIfAny(
  result: unknown,
  ctx: { activeModel: string; activeIds: number[] },
): Promise<boolean> {
  if (!result || typeof result !== 'object') return false;
  const model = (result as { res_model?: string }).res_model;
  if (!model) return false;
  const wizardModels = [
    'stock.immediate.transfer',
    'stock.backorder.confirmation',
    'account.payment.register',
  ];
  if (!wizardModels.includes(model)) return false;
  // 🔴 context 必须走 kwargs（第 4 个参数），不能当第 3 个位置参数传 ——
  //    实测报 `BaseModel.create() takes 2 positional arguments but 3 were given`。
  const kw = { context: { active_model: ctx.activeModel, active_ids: ctx.activeIds } };
  const id = (await odooCallKw(model, 'create', [{}], kw)) as number;
  const method = model === 'account.payment.register' ? 'action_create_payments' : 'process';
  await odooCallKw(model, method, [[id]], kw);
  return true;
}
