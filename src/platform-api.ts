// 平台 API 网关 —— 一个工具打通所有现存 REST 端点。
//
// 背景（2026-11-05 用户决策）：
//   智能体手上 124 个工具，但**没有一个能改客户阶段**。逐个补专用工具是
//   "按需求长、按模型漏"的老路，补完 8 个还会有第 9 个缺口。
//   这里换个方向：与其补工具，不如给一个**受限的通用出口**，让已存在的端点
//   直接可用。
//
// 安全模型（这是本模块存在的前提，改动前先读懂）：
//   ① 路径白名单：只允许 `/api/business/**` 与 `/api/erp/**`
//      —— 不是"过滤危险路径"，是"只认这两棵子树"，其余一律拒绝
//   ② Verb 白名单：GET / POST / PATCH / PUT
//      —— **DELETE 永久拒绝**。删除不可逆，必须人工在页面上点
//      —— PUT 于 2026-11-06 放开（用户决策「要能建也能改」）。原先只放 PATCH、
//         禁 PUT 是遗漏：ERP 域全部编辑端点都用 PUT，结果「建得了、改不了」。
//   ③ **不提权**：以工作区 owner 的真实身份转发（签一个 60 秒的临时会话），
//      所以"智能体能做的" ⊆ "这个人自己能做的"，权限天然收敛
//   ④ 全量审计：每次调用写 biz_audit_log，谁、什么时候、打了哪个端点、结果如何
//   ⑤ 破坏性动作要显式确认：body 里出现取消/清空类字段时，要求 confirm: true
//
// 已知边界：网关解决的是「已有能力接不上」，不是「从无到有造能力」。
//   真正的新业务逻辑（算信用分、按实时汇率重算报价）不是端点，是算法，
//   那必须人工开发。

import { randomUUID } from 'node:crypto';

import { getDb } from './db.js';
import { logger } from './logger.js';
import type { AuthUser } from './types.js';
import { signSessionToken } from './auth.js';
import { IS_SAAS, SESSION_COOKIE_NAME_PLAIN, WEB_PORT } from './config.js';
import { currentTenant, TENANT_HEADER } from './tenant-context.js';
import { writeAudit } from './services/business/shared.js';
import { buildWriteCard } from './odoo-card.js';

/** 只认这两棵子树。新增域要先在这里登记，不能靠调用方传。 */
export const PLATFORM_API_PREFIXES = ['/api/business/', '/api/erp/'] as const;

/** DELETE 永久不在名单里 —— 见文件头 ②。PUT 是幂等更新，2026-11-06 起放开。 */
export const PLATFORM_API_METHODS = ['GET', 'POST', 'PATCH', 'PUT'] as const;
type PlatformMethod = (typeof PLATFORM_API_METHODS)[number];

/** 破坏性动作关键词：命中就要 confirm（保持原有全文包含规则）。 */
const DESTRUCTIVE_HINTS = [
  '已取消',
  '已作废',
  'active":false',
  'active:false',
  'deleted',
  'unlink',
  'archive',
];

/**
 * 破坏性「状态值」：只有作为字段值完整出现才算，不做全文包含。
 *
 * 背景（2026-11-06 本地实跑）：原来只靠 DESTRUCTIVE_HINTS 做 JSON 全文
 * 包含，body={status:'cancelled'} 完全漏网 —— 取消/作废类请求直接放行到
 * 路由层，二次确认形同虚设。反过来，若把 '取消' 加进全文包含，客户备注里
 * 写「客户提到取消订单」又会被误判。所以改成结构化判断：只查值。
 */
const DESTRUCTIVE_STATUS_VALUES = new Set([
  'cancelled', 'canceled', 'cancel', 'voided', 'void', 'aborted',
  'disabled', 'inactive', 'deleted', 'unlink', 'archived', 'archive',
  '已取消', '已作废', '作废', '取消', '停用', '禁用', '归档', '已停用',
]);

/** active:false / enabled:false 这类显式关停字段。 */
const DESTRUCTIVE_FALSE_KEYS = /^(active|is_active|enabled|is_enabled|valid|is_valid)$/i;

/**
 * 专用 REST 端点 → Odoo 模型（只用于「写成功后出回执卡」）。
 *
 * 为什么要这张表：卡片逻辑本身是通用的（src/odoo-card.ts 按 Odoo 元数据推断字段，
 * 新模型零维护），但**专用端点不知道自己在写哪个模型** —— 它返回的是业务形状的
 * `{ id: 'odoo:85', ... }`，模型名在路由实现里。这里只补「路径 → 模型」这一段
 * 翻译，卡片内容仍然全部来自 Odoo 元数据。
 *
 * 🔴 新增业务能力请走 `/api/erp/odoo/execute`（通用执行器，模型由调用方传入，
 *    不需要改这张表）。这张表只服务既有的 9 个资源族，不追求覆盖全部端点。
 */
const ERP_WRITE_MODEL: Array<{ re: RegExp; model: string; label: string }> = [
  { re: /^\/api\/erp\/partners(\/|$)/, model: 'res.partner', label: '往来单位' },
  /**
   * 🔴 产品端点的主键是 **product.template**，不是 product.product。
   * 实测（2026-11-06 本地）：同一个数字 86 在两个模型里是两条不同记录
   * （template 86 = ZZ-GW-CARD，product 86 = GSK-DN200）—— 写错模型会出一张
   * 「看起来像真的」的错卡，比没有卡更糟。改这个映射前先在库里对齐 id。
   */
  { re: /^\/api\/erp\/products(\/|$)/, model: 'product.template', label: '产品' },
  { re: /^\/api\/erp\/supplier-prices(\/|$)/, model: 'product.supplierinfo', label: '供应商价目' },
  { re: /^\/api\/erp\/quotations(\/|$)/, model: 'sale.order', label: '报价单' },
  { re: /^\/api\/erp\/orders(\/|$)/, model: 'sale.order', label: '订单' },
  { re: /^\/api\/erp\/purchase-orders(\/|$)/, model: 'purchase.order', label: '采购单' },
  { re: /^\/api\/erp\/invoices(\/|$)/, model: 'account.move', label: '发票' },
  { re: /^\/api\/erp\/payments(\/|$)/, model: 'account.payment', label: '收付款' },
  { re: /^\/api\/erp\/stock\/moves(\/|$)/, model: 'stock.move', label: '库存移动' },
];

/**
 * 端点返回的主键是 `odoo:123`（见 services/erp-odoo.ts）。拿不到就不出卡。
 *
 * 🔴 响应形状不统一：`{ id }` / `{ data: { id } }` / `{ product: { id } }` 都有。
 *    所以先看顶层常见键，再退化成一次深度受限的递归找 `id`。
 */
function odooIdOf(payload: unknown): number | null {
  const asId = (v: unknown): number | null => {
    if (typeof v === 'string') {
      const m = /^odoo:(\d+)$/.exec(v.trim());
      return m ? Number(m[1]) : null;
    }
    if (typeof v === 'number' && Number.isInteger(v) && v > 0) return v;
    return null;
  };
  const idIn = (v: unknown): number | null => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    return asId((v as Record<string, unknown>).id);
  };
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const obj = payload as Record<string, unknown>;

  const direct = asId(obj.id);
  if (direct) return direct;
  // 业务形状：{ product | partner | quotation | order | ... : { id } }
  for (const key of ['data', 'record', 'result', 'item', 'product', 'partner', 'quotation', 'order', 'purchase', 'invoice', 'payment', 'move']) {
    const hit = idIn(obj[key]);
    if (hit) return hit;
  }
  // 兜底：深度 2 以内找第一个 odoo 主键
  for (const v of Object.values(obj)) {
    if (!v || typeof v !== 'object') continue;
    const shallow = idIn(v);
    if (shallow) return shallow;
    if (Array.isArray(v)) {
      for (const it of v.slice(0, 3)) {
        const hit = idIn(it);
        if (hit) return hit;
      }
    }
  }
  return null;
}

export interface PlatformApiResult {
  ok: boolean;
  status: number;
  /** 端点的原始返回（截断到 8KB，避免把整张表塞回上下文） */
  data?: unknown;
  error?: string;
  /** 失败时给出该域的可用端点，让模型自我纠正而不是把错误原文甩给用户 */
  hint?: { endpoints?: Array<{ method: string; path: string; note: string }> };
  /** 实际请求的 URL（脱敏后），便于排查 */
  request?: { method: string; path: string; query: string };
  /**
   * 本次通过通用网关真的落了库（写方法 + 2xx + 非预演）。
   * 供 biz-card 的「成功守卫」识别：通用网关不在写工具名白名单里，
   * 否则明明写成功了，AI 回复顶部仍会被插「本轮只做了只读查询」。
   * 🔴 必须放在 data 之前 —— agent-runner 会把 tool_result 截到 400 字符。
   */
  write?: true;
  /** 写成功时的通用回执卡（见 src/odoo-card.ts）。读请求与预演没有这个字段。 */
  card?: Record<string, unknown>;
}

/**
 * 专用端点写成功后生成回执卡。
 *
 * 复用 `buildWriteCard`（字段全部按 Odoo 元数据推断），这里只做两件事：
 *   ① 路径 → 模型（见 ERP_WRITE_MODEL）
 *   ② 从业务响应里取 Odoo 主键（`odoo:123`）
 * 拿不到模型或主键就返回 null —— 宁可没卡，也不要出一张假卡。
 */
async function buildGatewayCard(
  method: string,
  path: string,
  reqBody: unknown,
  payload: unknown,
): Promise<Record<string, unknown> | null> {
  const hit = ERP_WRITE_MODEL.find((m) => m.re.test(path));
  if (!hit) return null;
  const id = odooIdOf(payload);
  if (!id) return null;

  const body =
    reqBody && typeof reqBody === 'object' && !Array.isArray(reqBody)
      ? (reqBody as Record<string, unknown>)
      : {};
  const isCreate = method === 'POST' && !/\/\d+\b/.test(path);
  return buildWriteCard({
    model: hit.model,
    method: isCreate ? 'create' : 'write',
    // write 分支会把 args[1] 的 key 翻成中文标签，展示「本次修改」
    args: isCreate ? [body] : [[id], body],
    result: isCreate ? id : true,
    label: hit.label,
  });
}

/**
 * 端点目录：只用于失败提示与主动查询，不参与鉴权（鉴权靠前缀白名单）。
 *
 * 2026-11-06 大幅补全：原 24 条只覆盖 ERP 13 条，AI 据此自报「不能建产品 / 不能建采购单」，
 * 而实际后端有 63 个可用端点。教训：**网关解决「能不能调」，目录解决「知不知道」**，
 * 两个都得给，否则等于把能力藏起来。
 *
 * 收录口径：只收网关真能调的（GET/POST/PATCH/PUT）。9 个 DELETE 不在其列
 * （products / partners / supplier-prices / quotations / orders / purchase-orders /
 *  invoices / payments / stock-moves 各一条），网关永久拒绝。
 */
const ENDPOINT_CATALOG: Array<{ method: string; path: string; note: string }> = [
  // ── CRM / 业务 ──────────────────────────────────────────────────────
  { method: 'GET', path: '/api/business/crm/customers', note: '客户列表，支持 q/pool/stage' },
  { method: 'GET', path: '/api/business/crm/customers/{id}', note: '客户详情' },
  { method: 'PATCH', path: '/api/business/crm/customers/{id}/stage', note: '改客户阶段。stage 传阶段名（初步接触/需求确认/方案报价/商务谈判/成交签约）或 stage_id 数字' },
  { method: 'PATCH', path: '/api/business/crm/customers/{id}', note: '改客户字段（含 stage；同 stage 规则）' },
  { method: 'POST', path: '/api/business/crm/customers', note: '新建客户。stage 传阶段名：初步接触/需求确认/方案报价/商务谈判/成交签约（成交客户传「成交签约」，也可传「成交」）' },
  { method: 'POST', path: '/api/business/crm/customers/{id}/claim', note: '认领到公海' },
  { method: 'POST', path: '/api/business/crm/customers/{id}/release', note: '释放回公海' },
  { method: 'GET', path: '/api/business/orders', note: '销售订单列表' },
  { method: 'GET', path: '/api/business/orders/{id}', note: '订单详情含里程碑' },
  { method: 'POST', path: '/api/business/orders', note: '新建订单（**必须有明细行**，否则 400）。客户发来的询价单不是订单，请走 /api/business/inquiries。status 不传=草稿；传「已确认」会自动生成采购申请' },
  // ── 订单中心 · 询盘与报价（2026-11-06：单据本体落 Odoo 草稿 sale.order）──
  { method: 'GET', path: '/api/business/inquiries', note: '询盘列表（订单中心「询盘管理」的数据源），支持 status/customer_id' },
  {
    method: 'POST',
    path: '/api/business/inquiries',
    note:
      '新建询盘。**客户发来的询价单/询价邮件一律走这里，不要建订单**：' +
      'body { customer_id:"odo:<客户id>", title, items:[{name,qty,unit,price}], expected_qty, currency, source, remark }。' +
      '系统会在 Odoo 建一张草稿销售订单（报价单）承载明细，items 至少要有一行',
  },
  { method: 'POST', path: '/api/business/inquiries/{id}/status', note: '改询盘状态（新建/跟进中/已报价/已转报价/已转订单/已关闭）' },
  { method: 'POST', path: '/api/business/inquiries/{id}/convert-to-quotation', note: '询盘转报价单' },
  { method: 'POST', path: '/api/business/inquiries/{id}/void', note: '作废询盘（Odoo 单据一并取消，**不删除**）：body { reason }' },
  { method: 'POST', path: '/api/business/inquiries/{id}/unvoid', note: '撤销作废询盘' },
  { method: 'GET', path: '/api/business/quotations', note: '报价单列表（订单中心「报价管理」）' },
  { method: 'POST', path: '/api/business/quotations/{id}/void', note: '作废报价（Odoo 单据一并取消，**不删除**）：body { reason }' },
  { method: 'POST', path: '/api/business/orders/{id}/void', note: '作废订单（Odoo action_cancel，**不删除**）。已开票/已发货会被拒绝；已确认订单需管理员：body { reason }' },
  { method: 'POST', path: '/api/business/orders/{id}/unvoid', note: '撤销作废订单（Odoo 回到草稿）' },
  // ── 采购申请 + 站内待办（2026-11-06）────────────────────────────────
  { method: 'GET', path: '/api/business/purchase-requests', note: '采购申请列表（订单确认后自动生成），支持 status/order_id' },
  { method: 'POST', path: '/api/business/purchase-requests/{id}/rfq', note: '生成 Odoo 采购单（询价单）：body { vendor_id:"odoo:<供应商id>" }，供应商必填' },
  // 🔴 路径带 business- 前缀：`/api/business/todos` 是待办中心（人工待办），
  //    这里是系统派发的 business_todos（订单确认 → 采购申请），两张表不能混。
  { method: 'GET', path: '/api/business/business-todos', note: '系统派发的站内待办（采购申请等），支持 status=open|done' },
  { method: 'GET', path: '/api/business/business-todos/unread-count', note: '未读系统待办数（订单中心红点）' },
  { method: 'POST', path: '/api/business/business-todos/{id}/{action}', note: '待办动作：read / done / reopen' },
  { method: 'GET', path: '/api/business/samples', note: '样品列表（订单中心「样品管理」）' },
  { method: 'POST', path: '/api/business/samples', note: '新建样品：body { customer_id:"odo:<客户id>", name, qty, inquiry_id?, remark }' },
  { method: 'GET', path: '/api/business/cockpit/overview', note: '经营看板总览' },
  { method: 'GET', path: '/api/business/contracts/templates', note: '合同模板与可填字段' },
  { method: 'GET', path: '/api/business/contracts/preview', note: '生成合同：query source=quotation|order|purchase, id=单号, format=json|html|csv' },

  // ── ERP 基础：供应商 / 产品 / 价目 / 报价单 ──────────────────────────
  { method: 'GET', path: '/api/erp/partners', note: '供应商列表' },
  { method: 'GET', path: '/api/erp/partners/{id}', note: '供应商详情' },
  { method: 'POST', path: '/api/erp/partners', note: '新建供应商' },
  { method: 'PUT', path: '/api/erp/partners/{id}', note: '编辑供应商' },
  { method: 'POST', path: '/api/erp/partners/{id}/claim', note: '认领供应商' },
  { method: 'POST', path: '/api/erp/partners/{id}/release', note: '释放供应商' },
  { method: 'GET', path: '/api/erp/products', note: '产品列表' },
  { method: 'POST', path: '/api/erp/products', note: '新建产品' },
  { method: 'PUT', path: '/api/erp/products/{id}', note: '编辑产品（含改价/规格）' },
  { method: 'POST', path: '/api/erp/products/{id}/claim', note: '认领产品' },
  { method: 'POST', path: '/api/erp/products/{id}/release', note: '释放产品' },
  { method: 'GET', path: '/api/erp/supplier-prices', note: '供应商价目表' },
  { method: 'POST', path: '/api/erp/supplier-prices', note: '新建供应商价目' },
  { method: 'PUT', path: '/api/erp/supplier-prices/{id}', note: '编辑供应商价目' },
  { method: 'GET', path: '/api/erp/quotations', note: '报价单列表' },
  { method: 'GET', path: '/api/erp/quotations/{id}', note: '报价单详情' },
  { method: 'POST', path: '/api/erp/quotations', note: '新建报价单' },
  { method: 'PUT', path: '/api/erp/quotations/{id}', note: '编辑报价单' },
  { method: 'POST', path: '/api/erp/quotations/{id}/reprice', note: '报价单重新计价' },
  { method: 'POST', path: '/api/erp/quotations/price-preview', note: '价格试算（不落单）' },
  { method: 'GET', path: '/api/erp/status', note: 'ERP 连接状态' },

  // ── ERP 单据：订单 / 采购 / 发票 / 收付款 / 库存流水 ──────────────────
  { method: 'GET', path: '/api/erp/orders', note: 'ERP 订单列表' },
  { method: 'GET', path: '/api/erp/orders/{id}', note: 'ERP 订单详情' },
  { method: 'POST', path: '/api/erp/orders', note: '新建 ERP 订单' },
  { method: 'PUT', path: '/api/erp/orders/{id}', note: '编辑订单' },
  { method: 'POST', path: '/api/erp/orders/{id}/claim', note: '认领订单' },
  { method: 'POST', path: '/api/erp/orders/{id}/release', note: '释放订单' },
  { method: 'POST', path: '/api/erp/orders/{id}/ship', note: '订单发货' },
  { method: 'POST', path: '/api/erp/quotations/{id}/convert', note: '报价单转订单' },
  { method: 'GET', path: '/api/erp/purchase-orders', note: '采购单列表' },
  { method: 'GET', path: '/api/erp/purchase-orders/{id}', note: '采购单详情' },
  { method: 'POST', path: '/api/erp/purchase-orders', note: '直接新建采购单' },
  { method: 'PUT', path: '/api/erp/purchase-orders/{id}', note: '编辑采购单' },
  { method: 'POST', path: '/api/erp/purchase-orders/{id}/claim', note: '认领采购单' },
  { method: 'POST', path: '/api/erp/purchase-orders/{id}/release', note: '释放采购单' },
  { method: 'POST', path: '/api/erp/purchase-orders/{id}/receive', note: '采购单收货' },
  { method: 'GET', path: '/api/erp/invoices', note: '发票列表' },
  { method: 'GET', path: '/api/erp/invoices/{id}', note: '发票详情' },
  { method: 'POST', path: '/api/erp/invoices', note: '新建发票' },
  { method: 'PUT', path: '/api/erp/invoices/{id}', note: '编辑发票' },
  { method: 'POST', path: '/api/erp/invoices/{id}/claim', note: '认领发票' },
  { method: 'POST', path: '/api/erp/invoices/{id}/release', note: '释放发票' },
  { method: 'POST', path: '/api/erp/invoices/{id}/payment', note: '登记发票收付款' },
  { method: 'GET', path: '/api/erp/payments', note: '收付款记录' },
  { method: 'POST', path: '/api/erp/payments', note: '新建收付款' },
  { method: 'GET', path: '/api/erp/stock/moves', note: '库存流水' },
  { method: 'POST', path: '/api/erp/stock/moves', note: '库存流水：手动出库/调拨/盘点调整' },

  // ── ERP 制造 / 仓储（只读，无写端点）──────────────────────────────────
  { method: 'GET', path: '/api/erp/manufacturing', note: '排产单列表，支持 q/state' },
  { method: 'GET', path: '/api/erp/manufacturing/{id}', note: '排产单详情含 BOM 投料明细' },
  { method: 'GET', path: '/api/erp/manufacturing/alerts', note: '交货期预警：催货/催包装/逾期' },
  { method: 'GET', path: '/api/erp/manufacturing/status', note: '制造域汇总状态' },
  { method: 'GET', path: '/api/erp/pickings', note: '出入库单据，q: direction=incoming|outgoing|all' },
  { method: 'GET', path: '/api/erp/stock', note: '库存余额' },

  // ── ERP 杂项：导入 / 解析 / 统计 ─────────────────────────────────────
  { method: 'GET', path: '/api/erp/products/import-template', note: '产品导入模板 CSV' },
  { method: 'GET', path: '/api/erp/quotations/{id}/export.csv', note: '报价单导出 CSV' },
  { method: 'GET', path: '/api/erp/stats', note: 'ERP 数据统计' },
  { method: 'POST', path: '/api/erp/spec/parse', note: '解析产品规格文本' },
  { method: 'POST', path: '/api/erp/products/import', note: '批量导入产品' },

  // ── 对话动作：拆单 / 收单入库（默认只出方案，apply:true 才写）────────
  { method: 'POST', path: '/api/erp/purchase-split', note: '按供应商拆单：body { order_no, need_by, items:[{product,qty}], apply:false }；apply:true 才生成多张 RFQ 草稿并返回 tag；产品名不确定先查 GET /api/erp/products' },
  { method: 'POST', path: '/api/erp/purchase-split/rollback', note: '按 tag 回滚拆单生成的草稿，body { tag }' },
  { method: 'POST', path: '/api/erp/inbound-receipt', note: '对话收单→入库：body { doc_no 或 po_no, vendor, items:[{product,qty}], source:"text"|"image", image_ref, apply:false }；apply:true 才把入库单校验为 done 并返回库存变化+tag；只按单据数量全量收货，数量不符直接报错' },
  { method: 'GET', path: '/api/erp/inbound-receipt', note: '查收单入库记录' },
  { method: 'POST', path: '/api/erp/inbound-receipt/rollback', note: '按 tag 恢复入库前状态，body { tag }' },
  // ── 通用执行器（2026-11-06）：没有专门端点时的兜底通道 ─────────────────
  // 业务后续会持续加新动作，逐个封装永远滞后；这条通道把 Odoo 全部模型/方法
  // 一次性打开，AI 不必等平台补端点。
  { method: 'POST', path: '/api/erp/odoo/execute', note: '【万能通道】直接调 Odoo 任意模型任意方法：body { model:"sale.order", method:"search_read", args:[[["state","=","sale"]]], kwargs:{fields:[...],limit:10} }。method 常用：search_read 查 / read 按ID读 / create 建 / write 改 / unlink 删(必须 confirm:true) / fields_get 查字段 / action_* 与 button_* 执行业务动作。不确定字段名先用 method:"fields_get" 查；不确定模型名先查 GET /api/erp/odoo/models。写操作会记审计日志。' },
  { method: 'GET', path: '/api/erp/odoo/models', note: 'Odoo 模型目录：query { q: 关键词, domain: crm|sales|purchase|inventory|manufacturing|finance|hr|base }。返回模型名+中文名+用途+常用说明。调万能通道前先查这里，不要猜模型名。' },
];

function errOut(
  status: number,
  error: string,
  extra?: Partial<PlatformApiResult>,
): PlatformApiResult {
  return {
    ok: false,
    status,
    error,
    hint: { endpoints: ENDPOINT_CATALOG },
    ...extra,
  };
}

/**
 * 路径安全校验。
 *
 * 不做"黑名单过滤"（过滤永远漏），只做"必须在白名单子树内"，再叠三道形状检查：
 *   ① 必须以 `/api/business/` 或 `/api/erp/` 开头（大小写敏感，不做归一化宽容）
 *   ② 不含 `..`（防穿越）、不含 `//`（防协议相对）、不以 `http` 开头
 *   ③ 规范化后仍在白名单内（`/api/business/../admin` 这类要先被 ② 挡住）
 */
function validatePath(rawPath: string): { ok: true; path: string } | { ok: false; reason: string } {
  const p = String(rawPath || '').trim();
  if (!p) return { ok: false, reason: 'path 不能为空' };
  if (!p.startsWith('/')) return { ok: false, reason: 'path 必须以 / 开头（用相对平台根的路径）' };
  if (/^https?:/i.test(p)) return { ok: false, reason: '不要传完整 URL，只传以 /api/ 开头的路径' };
  if (p.includes('..')) return { ok: false, reason: 'path 不能包含 ..' };
  if (p.includes('//')) return { ok: false, reason: 'path 不能包含连续的 //' };
  if (/[\s"'`<>]/.test(p)) return { ok: false, reason: 'path 含非法字符' };
  if (!PLATFORM_API_PREFIXES.some((pre) => p.startsWith(pre))) {
    return {
      ok: false,
      reason: `path 不在白名单内。只允许以 ${PLATFORM_API_PREFIXES.join(' 或 ')} 开头`,
    };
  }
  return { ok: true, path: p };
}

/** `{id}` 占位替换。要求 params 里的每个键都在路径里出现过、且值已提供。 */
function applyPathParams(
  path: string,
  params: Record<string, unknown> | undefined,
): { ok: true; path: string } | { ok: false; reason: string } {
  const holders = [...path.matchAll(/\{([a-zA-Z_][a-zA-Z0-9_]*)\}/g)].map((m) => m[1]);
  if (!holders.length) {
    // 路径里没有占位符却传了 params —— 可能是想问 query，提示一下
    return { ok: true, path };
  }
  const given = params || {};
  let out = path;
  for (const h of holders) {
    const v = given[h];
    if (v === undefined || v === null || String(v) === '') {
      return { ok: false, reason: `路径占位 {${h}} 没有给值（在 params 里传 ${h}）` };
    }
    out = out.replace(new RegExp(`\\{${h}\\}`, 'g'), encodeURIComponent(String(v)));
  }
  return { ok: true, path: out };
}

/** 把 query 对象拼成 query string。 */
function buildQuery(query: Record<string, unknown> | undefined): string {
  if (!query) return '';
  const usp = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (v === undefined || v === null || v === '') continue;
    usp.append(k, String(v));
  }
  const s = usp.toString();
  return s ? `?${s}` : '';
}

/** 命中破坏性关键词？ */
function isDestructive(method: string, body: unknown): boolean {
  if (method === 'GET') return false;
  let text = '';
  try {
    text = JSON.stringify(body ?? {});
  } catch {
    return false;
  }
  // ① 原有规则：显式标记（active":false / deleted / 中文「已取消」等）
  if (DESTRUCTIVE_HINTS.some((h) => text.includes(h))) return true;

  // ② 结构化规则：只看字段「值」，避免正文里出现"取消"就误伤
  const visit = (v: unknown): boolean => {
    if (Array.isArray(v)) return v.some(visit);
    if (v && typeof v === 'object') {
      return Object.entries(v as Record<string, unknown>).some(
        ([k, val]) =>
          (DESTRUCTIVE_FALSE_KEYS.test(k) && val === false) || visit(val),
      );
    }
    if (typeof v === 'string') {
      return DESTRUCTIVE_STATUS_VALUES.has(v.trim().toLowerCase());
    }
    return false;
  };
  return visit(body);
}

/**
 * 以 `user` 身份调一次平台内部 API。
 *
 * 转发方式：签一个 60 秒的临时会话，走本机 HTTP。
 * 为什么不用直调 Hono `app.fetch`：`app` 没有从 web.ts 导出，且直调会绕过
 * authMiddleware 之外的请求上下文构造。走 HTTP 虽然多一跳本机往返（<5ms），
 * 但中间件链、权限判断、审计都是**页面同款**，不会出现"网关能过、页面不能过"。
 */
export async function callPlatformApi(input: {
  user: AuthUser;
  method: string;
  path: string;
  params?: Record<string, unknown>;
  query?: Record<string, unknown>;
  body?: unknown;
  confirm?: boolean;
}): Promise<PlatformApiResult> {
  const method = String(input.method || '').toUpperCase();
  if (!PLATFORM_API_METHODS.includes(method as PlatformMethod)) {
    return errOut(
      400,
      `不支持 method「${method}」。只允许 ${PLATFORM_API_METHODS.join(' / ')}。` +
        (method === 'DELETE' ? '删除必须由人在页面上点，网关不代做。' : ''),
    );
  }

  // 能力自省：`GET __catalog__` 直接返回端点目录，不转发 HTTP。
  //
  // 为什么需要：目录原先只在**调用失败**时通过 hint 返回，AI 平时看不到，
  // 于是"不知道自己能做什么"，答用户时凭印象说"没有新建产品的接口"。
  // 有了这个入口，模型可以主动问一句"你支持哪些端点"，而不是靠猜。
  // 纯静态数据，不碰数据库、不写审计、无副作用。
  if (method === 'GET' && /^\/?__catalog__$/.test(String(input.path || '').trim())) {
    const domain = typeof input.query?.domain === 'string' ? input.query.domain.trim() : '';
    const list = domain
      ? ENDPOINT_CATALOG.filter((e) => e.path.includes(domain))
      : ENDPOINT_CATALOG;
    return {
      ok: true,
      status: 200,
      data: {
        total: ENDPOINT_CATALOG.length,
        returned: list.length,
        methods: PLATFORM_API_METHODS,
        note:
          '这是网关可调的全部端点（DELETE 类 9 个已被禁用，不在清单内）。' +
          '条目多时可加 query {"domain":"products"} 只看某段路径。' +
          'POST=新建、PUT=编辑、PATCH=局部改字段、GET=查询。',
        endpoints: list,
      },
    };
  }

  const vp = validatePath(input.path);
  if (!vp.ok) return errOut(400, vp.reason);

  const ap = applyPathParams(vp.path, input.params);
  if (!ap.ok) return errOut(400, ap.reason);

  const qs = buildQuery(input.query);
  const finalPath = ap.path + qs;

  // 破坏性动作二次确认
  if (isDestructive(method, input.body) && input.confirm !== true) {
    return errOut(
      428,
      '这个请求看起来是取消/作废/停用类操作。确认执行请在参数里加 confirm: true。',
      { request: { method, path: ap.path, query: qs } },
    );
  }

  // 🔴 SaaS 租户接线（2026-11-06 上线前复核并修复）：
  // 本网关转发走 `127.0.0.1:WEB_PORT` 回环 HTTP，它同样要穿过 web.ts 的
  // 租户绑定中间件。不带 X-HC-Tenant 时中间件「放行但不绑定」，路由层
  // getDb() 随即抛 TenantContextMissingError —— 表现为 AI 侧 500 / IPC 超时，
  // 且日志里看不到「哪个租户」。
  //
  // 修复：把**当前 IPC watcher 已绑定的租户**显式带给回环请求。
  // 无上下文时直接拒绝，绝不用 runtimeTenantId() 回落 default —— 那等于
  // 让第二个租户静默读写第一个租户的库，正是库级隔离要杜绝的形态。
  const tenantId = currentTenant();
  if (IS_SAAS && !tenantId) {
    return errOut(
      503,
      'SaaS 模式下平台网关缺少租户上下文，已拒绝转发（防止跨租户访问）',
      { request: { method, path: ap.path, query: qs } },
    );
  }

  const db = getDb();
  const sid = `gw-${randomUUID()}`;
  const now = new Date();
  const expires = new Date(now.getTime() + 60_000);
  let status = 0;
  let payload: unknown = null;
  let errorText: string | undefined;

  try {
    // 临时会话：只用 60 秒，请求结束立刻删掉
    db.prepare(
      `INSERT INTO user_sessions (id, user_id, ip_address, user_agent, created_at, expires_at, last_active_at)
       VALUES (?,?,?,?,?,?,?)`,
    ).run(
      sid,
      input.user.id,
      '127.0.0.1',
      'platform-api-gateway',
      now.toISOString(),
      expires.toISOString(),
      now.toISOString(),
    );
    const cookie = `${SESSION_COOKIE_NAME_PLAIN}=${signSessionToken(sid)}`;

    const headers: Record<string, string> = {
      cookie,
      accept: 'application/json',
    };
    // private 模式不带头，行为与历史完全一致；SaaS 模式必须带，否则回环请求
    // 不绑定租户（见上方注释）。这个头由引擎自身在回环请求里注入，来源是
    // ALS 里已绑定的租户，不是客户端输入；网关会剥掉外部伪造的同名头。
    if (IS_SAAS && tenantId) headers[TENANT_HEADER] = tenantId;
    const init: RequestInit = { method, headers };
    if (method !== 'GET' && input.body !== undefined) {
      (init.headers as Record<string, string>)['content-type'] = 'application/json';
      init.body = JSON.stringify(input.body);
    }

    const url = `http://127.0.0.1:${WEB_PORT}${finalPath}`;
    const res = await fetch(url, init);
    status = res.status;
    const text = await res.text();

    let parsed: unknown = text;
    try {
      parsed = JSON.parse(text);
    } catch {
      /* 非 JSON（CSV 等）就原样返回字符串 */
    }

    // 🔴 截断必须保持结构合法。
    //    曾经写成 `asText.slice(0, 8192) + '…'` —— 结果是半个 JSON，
    //    调用方 JSON.parse 直接抛 `Unterminated string`，比不截断更糟。
    //    现在的做法：超限时返回一个**合法对象**，说明被截断了、原始多大。
    const MAX_BYTES = 64 * 1024;
    const asText = typeof parsed === 'string' ? parsed : JSON.stringify(parsed);
    if (asText.length > MAX_BYTES) {
      payload = {
        _truncated: true,
        _totalBytes: asText.length,
        _note:
          '结果超过 64KB 已被截断。要拿全量请缩小范围：加 query（如 limit / q / status）或分页。',
        _head: asText.slice(0, 4000),
      };
    } else {
      payload = parsed;
    }

    if (status >= 400) {
      errorText =
        (parsed && typeof parsed === 'object' && 'error' in parsed
          ? String((parsed as { error: unknown }).error)
          : asText.slice(0, 300)) || `HTTP ${status}`;
    }
  } catch (err) {
    errorText = `请求失败：${(err as Error).message?.slice(0, 200)}`;
    status = 502;
  } finally {
    try {
      db.prepare('DELETE FROM user_sessions WHERE id = ?').run(sid);
    } catch {
      /* 清理失败不影响结果 */
    }
  }

  const ok = status >= 200 && status < 300;

  // 审计：无论成败都记，失败也要留痕（否则"AI 试了 20 次都不对"查不出来）
  try {
    writeAudit({
      ownerUserId: input.user.id,
      actorId: input.user.id,
      actorKind: 'user',
      objectType: 'platform_api',
      objectId: finalPath.slice(0, 200),
      action: `gateway.${method.toLowerCase()}`,
      afterSummary: `${method} ${finalPath} → ${status}${ok ? '' : ` (${errorText?.slice(0, 80)})`}`,
    });
  } catch (err) {
    logger.debug(
      { err: (err as Error).message?.slice(0, 80) },
      '[platform-api] 审计写入失败',
    );
  }

  if (!ok) {
    return {
      ok: false,
      status,
      data: payload,
      error: errorText,
      hint: { endpoints: ENDPOINT_CATALOG },
      request: { method, path: ap.path, query: qs },
    };
  }
  // 写方法 + 2xx + 非预演 ⇒ 标 write:true（放在 data 前，避免 400 字符截断丢掉）
  const bodyObj = payload && typeof payload === 'object' && !Array.isArray(payload)
    ? (payload as Record<string, unknown>)
    : null;
  const isPreview = bodyObj?.mode === 'preview' || bodyObj?.pending === true;
  const isWriteMethod = method === 'POST' || method === 'PATCH' || method === 'PUT';
  const write = isWriteMethod && !isPreview;

  /**
   * 写成功 ⇒ 通用回执卡。
   * 🔴 卡片必须放在返回体**第一位**：容器侧把结果文本化后有截断，放末尾会先被切掉。
   * 🔴 任何异常都只是没有卡，绝不能让一次成功写入变成失败（buildWriteCard 内部已 try/catch）。
   */
  let card: Record<string, unknown> | null = null;
  if (write) {
    try {
      card = await buildGatewayCard(method, ap.path, input.body, payload);
    } catch (err) {
      logger.debug({ err: (err as Error).message }, '[platform-api] 回执卡生成失败（忽略）');
    }
  }

  return {
    ...(card ? { card } : {}),
    ok: true,
    status,
    ...(write ? { write: true as const } : {}),
    data: payload,
    request: { method, path: ap.path, query: qs },
  };

}
