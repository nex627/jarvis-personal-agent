// HC-OWN ──────────────────────────────────────────────────────────────────
// 本平台新增文件（非上游文件，请勿被上游覆盖）。需求: HC-ARCH-01（WorkHub 融合 M1·D 方案）
// 用途: 对话卡片 → 右侧详情面板的单据详情数据层
// 设计: docs/workhub-integration/01-INTERACTION-SPEC.md §5（D 方案：卡片+点击详情）
// 复用: dashboard.ts 的 odooDashUrl/dashFetch（网关路径 + 403 友好态）
//
// 🔴 2026-10-17：从 3 类扩到 8 类。卡片上的「查看详情」此前对后 5 类只能
//    发一句话让模型现查 —— 白烧 token，且答案来自上下文不是系统。
//    现在 8 类全部走真实只读接口（ai-odoo-tools /api/odoo/detail/:kind）。
// ──────────────────────────────────────────────────────────────────
import { dashFetch } from './dashboard';

/** 与 BizCard 的 CardKind 一一对应；改动三处一起改（引擎/卡片/面板）。 */
export type DetailKind =
  | 'sale'
  | 'mo'
  | 'picking'
  | 'product'
  | 'partner'
  | 'bom'
  | 'routing'
  | 'rfq'
  | 'po'
  | 'invoice'
  | 'lead'
  | 'buyer'
  | 'quote'
  | 'expense'
  | 'ticket'
  | 'employee'
  | 'leave'
  | 'qcorder'
  | 'qcline';

export interface SaleOrderDetail {
  kind: 'sale';
  name: string;
  state: string;
  customer: string | null;
  owner: string | null;
  currency: string | null;
  amountTotal: number;
  amountUntaxed: number;
  dateOrder: string | null;
  deliveryDate: string | null;
  origin: string | null;
  note: string | null;
  lines: { product: string; qty: number; delivered: number; invoiced: number; price: number; subtotal: number }[];
  pickings: { name: string; state: string; scheduled: string | null }[];
}

export interface MoDetail {
  kind: 'mo';
  name: string;
  state: string;
  product: string | null;
  qtyPlanned: number;
  qtyProducing: number;
  dateStart: string | null;
  dateFinished: string | null;
  deadline: string | null;
  origin: string | null;
  components: { product: string; qty: number }[];
}

export interface PickingDetail {
  kind: 'picking';
  name: string;
  state: string;
  type: string | null;
  partner: string | null;
  scheduled: string | null;
  deadline: string | null;
  origin: string | null;
  /** 同源单据（一个订单可能拆多张）；空数组表示只有这一张 */
  related: { name: string; state: string; type: string | null }[];
  lines: { product: string; qty: number; done: number }[];
}

export interface ProductDetail {
  kind: 'product';
  name: string;
  archived: boolean;
  code: string | null;
  uom: string | null;
  category: string | null;
  listPrice: number;
  standardPrice: number;
  onHand: number;
  boms: { id: number; code: string | null; qty: number; active: boolean; operations: number }[];
}

export interface PartnerDetail {
  kind: 'partner';
  name: string;
  archived: boolean;
  isCompany: boolean;
  customer: boolean;
  supplier: boolean;
  phone: string | null;
  email: string | null;
  vat: string | null;
  address: string | null;
  /** 未结应收（应收方向，正数=还欠我们） */
  receivable: number;
  orderCount: number;
}

export interface InvoiceDetail {
  kind: 'invoice';
  name: string;
  state: string;
  moveType: string | null;
  partner: string | null;
  currency: string | null;
  amountTotal: number;
  amountResidual: number;
  invoiceDate: string | null;
  dueDate: string | null;
  paymentState: string | null;
  origin: string | null;
  lines: { product: string; qty: number; price: number; subtotal: number }[];
}

export interface BomDetail {
  /** routing 与 bom 返回同一份数据，只因入口不同而 kind 不同 */
  kind: 'bom' | 'routing';
  id: number;
  name: string;
  code: string | null;
  product: string | null;
  qty: number;
  active: boolean;
  lines: { product: string; qty: number; uom: string | null }[];
  operations: {
    name: string;
    seq: number;
    workcenter: string | null;
    minutesPerUnit: number | null;
    unitsPerHour: number | null;
  }[];
  capacityReady: boolean;
}

export interface PurchaseDetail {
  kind: 'rfq' | 'po';
  name: string;
  state: string;
  vendor: string | null;
  currency: string | null;
  amountUntaxed: number;
  amountTotal: number;
  dateOrder: string | null;
  datePlanned: string | null;
  receiptStatus: string | null;
  invoiceStatus: string | null;
  lines: {
    product: string;
    qty: number;
    uom: string | null;
    price: number;
    subtotal: number;
    received: number;
    datePlanned: string | null;
  }[];
  pickings: { name: string; state: string; scheduled: string | null }[];
}

export type BizDetail =
  | SaleOrderDetail
  | MoDetail
  | PickingDetail
  | ProductDetail
  | PartnerDetail
  | BomDetail
  | PurchaseDetail
  | InvoiceDetail;

/**
 * 按单号拉详情（点击卡片时现场查询——永远新鲜）。name 可带斜杠（WH/OUT/00043）。
 *
 * `ref` = 机器读主键（buyer=海关画像 id / lead=CRM id）。有它就用它查：
 * 海关买家的唯一键是 (名称, 国家)，同一个集团在不同国家有法人，用名字查会串。
 */
export function getBizDetail(kind: DetailKind, name: string, ref?: string): Promise<BizDetail> {
  const qs = new URLSearchParams({ name });
  if (ref) qs.set('ref', ref);
  return dashFetch<BizDetail>(`detail/${kind}?${qs.toString()}`);
}
