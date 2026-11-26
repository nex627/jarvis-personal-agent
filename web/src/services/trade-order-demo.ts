// 外贸订单中心数据服务：优先读真实 API；只有显式示例模式才使用本文件的示例常量。
// 示例数据必须集中在这里并明确标注，页面不直接持有业务数据。
// 状态枚举与字段设计对齐《后续开发详细交接方案》§3.1 / §4.2。

import { api } from '../api/client';

// ---------- 通用 ----------

export type Currency = 'USD' | 'EUR' | 'CNY';

/**
 * 固定参考汇率（非实时）：仅用于把多币种金额折算成 USD 汇总展示。
 *
 * 【2026-11-23】补 CNY —— 本地库里有 CNY 订单，之前 `toUsd` 查不到汇率返回 NaN，
 * 工作台「待收款」直接显示 `$NaN`。这是看得见的错数，必须先消掉；
 * 真要实时汇率，得让后端出 `/api/fx`，届时替换这张表即可（调用点只有 toUsd）。
 */
export const DEMO_FX_TO_USD: Record<Currency, number> = {
  USD: 1,
  EUR: 1.08,
  CNY: 0.14,
};

export function formatMoney(
  amount: number,
  currency: Currency = 'USD',
): string {
  const symbol = currency === 'CNY' ? '¥' : currency === 'EUR' ? '€' : '$';
  return `${symbol}${Math.round(amount).toLocaleString('en-US')}`;
}

export function toUsd(amount: number, currency: Currency): number {
  // 未知币种按 1:1 兜底：宁可偏大也不要 NaN——NaN 会让整块汇总变成 `$NaN`
  const rate = DEMO_FX_TO_USD[currency] ?? 1;
  return Math.round(amount * rate);
}

// ---------- 询盘 ----------

export type InquiryStatus =
  | '新建'
  | '已分配'
  | '跟进中'
  | '已报价'
  | '已转订单'
  | '已丢失'
  | '已作废';

export const INQUIRY_STATUSES: InquiryStatus[] = [
  '新建',
  '已分配',
  '跟进中',
  '已报价',
  '已转订单',
  '已丢失',
  '已作废',
];

export type Priority = '高' | '中' | '低' | '未设置';

export interface TradeInquiry {
  id: string;
  code: string;
  customer: string;
  country: string;
  product: string;
  qty: string;
  targetPrice: string;
  incoterm: string;
  deliveryTerm: string;
  source: string;
  priority: Priority;
  owner: string;
  status: InquiryStatus;
  createdAt: string;
  note: string;
  /** 已作废（只作废不删：作废单仍在列表里，可追溯、可撤销作废） */
  voided?: boolean;
  /** Odoo 单号；有值说明单据本体在 Odoo（列表直读 Odoo 后的常态） */
  odooNo?: string;
}

// 仅供 demo 模式使用；禁止在渲染层直接读取，必须经 useDataSource 的 hasData 门控
export const TRADE_INQUIRIES: TradeInquiry[] = [
  {
    id: 'inq-071',
    code: 'INQ-2609-071',
    customer: 'NordPipe GmbH',
    country: '德国',
    product: 'DN100 止回阀',
    qty: '500 台',
    targetPrice: '$48 / 台',
    incoterm: 'FOB 青岛',
    deliveryTerm: '2026-11-15',
    source: '阿里国际站',
    priority: '高',
    owner: '王强',
    status: '新建',
    createdAt: '2026-09-15',
    note: '客户要求提供 PED 认证与汉堡港到货参考价，首次询盘。',
  },
  {
    id: 'inq-058',
    code: 'INQ-2609-058',
    customer: 'Mekong Industrial',
    country: '越南',
    product: '卫生级管件',
    qty: '300 件',
    targetPrice: '待评估',
    incoterm: 'CIF 海防',
    deliveryTerm: '2026-12-10',
    source: '老客户推荐',
    priority: '中',
    owner: '周敏',
    status: '新建',
    createdAt: '2026-09-15',
    note: '复购客户延伸需求，附来图待技术评审。',
  },
  {
    id: 'inq-068',
    code: 'INQ-2609-068',
    customer: 'Volga Industrial LLC',
    country: '俄罗斯',
    product: '波纹管补偿器',
    qty: '2,000 件',
    targetPrice: '€22 / 件',
    incoterm: 'CIF 新罗西斯克',
    deliveryTerm: '2026-12-20',
    source: '莫斯科暖通展',
    priority: '中',
    owner: '李婷',
    status: '已分配',
    createdAt: '2026-09-14',
    note: '展会名片转化，要求俄语报价函。',
  },
  {
    id: 'inq-063',
    code: 'INQ-2609-063',
    customer: 'Atlas Flow Inc.',
    country: '美国',
    product: '精密无缝钢管',
    qty: '8,000 米',
    targetPrice: '$4.6 / 米',
    incoterm: 'FOB 上海',
    deliveryTerm: '2026-12-01',
    source: '老客户复购',
    priority: '高',
    owner: '王强',
    status: '跟进中',
    createdAt: '2026-09-12',
    note: '在谈判数量阶梯价，客户倾向 60 天账期，需审批。',
  },
  {
    id: 'inq-052',
    code: 'INQ-2609-052',
    customer: 'Iberia Agro Equipos S.L.',
    country: '西班牙',
    product: 'DN50 球阀',
    qty: '800 台',
    targetPrice: '$18 / 台',
    incoterm: 'DAP 马德里',
    deliveryTerm: '2026-11-30',
    source: 'Google 开发',
    priority: '低',
    owner: '周敏',
    status: '跟进中',
    createdAt: '2026-09-10',
    note: '样品测试中，报价待样品反馈后跟进。',
  },
  {
    id: 'inq-031',
    code: 'INQ-2609-031',
    customer: 'Sahara Energy Services',
    country: '阿联酋',
    product: '工业闸阀 + 止回阀',
    qty: '1,260 台',
    targetPrice: '$76 / 台',
    incoterm: 'CIF 杰贝阿里',
    deliveryTerm: '2027-01-15',
    source: '邮件开发',
    priority: '中',
    owner: '李婷',
    status: '已报价',
    createdAt: '2026-09-06',
    note: '已发 QT-2603-112 第三版报价，等待业主方技术确认。',
  },
  {
    id: 'inq-011',
    code: 'INQ-2608-011',
    customer: 'NordPipe GmbH',
    country: '德国',
    product: 'DN150 球阀 + DN200 蝶阀',
    qty: '1,600 台',
    targetPrice: '$54 / 台',
    incoterm: 'FOB 青岛',
    deliveryTerm: '2026-10-20',
    source: '展会（慕尼黑流体展）',
    priority: '高',
    owner: '王强',
    status: '已转订单',
    createdAt: '2026-08-08',
    note: '已转 SO-2603-018，进入履约跟踪。',
  },
  {
    id: 'inq-076',
    code: 'INQ-2608-076',
    customer: 'Danube Metals SRL',
    country: '罗马尼亚',
    product: '黄铜配件',
    qty: '5,000 件',
    targetPrice: '$2.1 / 件',
    incoterm: 'EXW 宁波',
    deliveryTerm: '—',
    source: '邮件开发',
    priority: '低',
    owner: '张远',
    status: '已丢失',
    createdAt: '2026-08-20',
    note: '目标价低于成本红线，客户拒绝调整规格，关闭。',
  },
];

// ---------- 报价 ----------

export type QuotationStatus =
  | '草稿'
  | '待审批'
  | '已批准'
  | '已发送'
  | '已接受'
  | '已拒绝'
  | '已过期'
  | '已作废';

export const QUOTATION_STATUSES: QuotationStatus[] = [
  '草稿',
  '待审批',
  '已批准',
  '已发送',
  '已接受',
  '已拒绝',
  '已过期',
  '已作废',
];

export interface TradeQuotation {
  id: string;
  code: string;
  version: number;
  customer: string;
  country: string;
  currency: Currency;
  amount: number;
  /** 列表接口不返回成本时为空；不要用 0 冒充真实值 */
  costAmount: number | null;
  /** 列表接口不返回毛利时为空；不要用 0 触发红线告警 */
  marginPct: number | null;
  paymentTerm: string;
  incoterm: string;
  validUntil: string;
  owner: string;
  status: QuotationStatus;
  updatedAt: string;
  linkedOrderCode?: string;
  /** 已作废（只作废不删） */
  voided?: boolean;
  /** Odoo 单号 */
  odooNo?: string;
}

/** 毛利率红线（对齐源码版 quote_margin_floor 业务语义）：低于该值展示红色预警 */
export const QUOTE_MARGIN_FLOOR = 10;

// 仅供 demo 模式使用；禁止在渲染层直接读取，必须经 useDataSource 的 hasData 门控
export const TRADE_QUOTATIONS: TradeQuotation[] = [
  {
    id: 'qt-112',
    code: 'QT-2603-112',
    version: 2,
    customer: 'Sahara Energy Services',
    country: '阿联酋',
    currency: 'USD',
    amount: 96000,
    costAmount: 71040,
    marginPct: 26.0,
    paymentTerm: 'T/T 30% 定金 + 70% 见提单副本',
    incoterm: 'CIF 杰贝阿里',
    validUntil: '2026-09-28',
    owner: '李婷',
    status: '已接受',
    updatedAt: '2026-09-14',
    linkedOrderCode: 'SO-2603-026',
  },
  {
    id: 'qt-118',
    code: 'QT-2609-118',
    version: 2,
    customer: 'Volga Industrial LLC',
    country: '俄罗斯',
    currency: 'EUR',
    amount: 31500,
    costAmount: 26400,
    marginPct: 16.2,
    paymentTerm: 'T/T 30% 定金 + 70% 见提单副本',
    incoterm: 'CIF 新罗西斯克',
    validUntil: '2026-09-25',
    owner: '李婷',
    status: '已发送',
    updatedAt: '2026-09-13',
  },
  {
    id: 'qt-117',
    code: 'QT-2609-117',
    version: 1,
    customer: 'NordPipe GmbH',
    country: '德国',
    currency: 'USD',
    amount: 24800,
    costAmount: 21896,
    marginPct: 11.7,
    paymentTerm: 'T/T 30% 定金 + 70% 发货前',
    incoterm: 'FOB 青岛',
    validUntil: '2026-09-30',
    owner: '王强',
    status: '待审批',
    updatedAt: '2026-09-15',
  },
  {
    id: 'qt-115',
    code: 'QT-2609-115',
    version: 1,
    customer: 'Mekong Industrial',
    country: '越南',
    currency: 'USD',
    amount: 8900,
    costAmount: 7600,
    marginPct: 14.6,
    paymentTerm: 'T/T 全款预付',
    incoterm: 'CIF 海防',
    validUntil: '2026-10-08',
    owner: '周敏',
    status: '草稿',
    updatedAt: '2026-09-15',
  },
  {
    id: 'qt-110',
    code: 'QT-2609-110',
    version: 3,
    customer: 'Atlas Flow Inc.',
    country: '美国',
    currency: 'USD',
    amount: 12600,
    costAmount: 11440,
    marginPct: 9.2,
    paymentTerm: 'T/T 30% 定金 + 60 天账期',
    incoterm: 'FOB 上海',
    validUntil: '2026-09-26',
    owner: '王强',
    status: '已批准',
    updatedAt: '2026-09-14',
  },
  {
    id: 'qt-096',
    code: 'QT-2608-096',
    version: 2,
    customer: 'Iberia Agro Equipos S.L.',
    country: '西班牙',
    currency: 'USD',
    amount: 15200,
    costAmount: 13900,
    marginPct: 8.4,
    paymentTerm: 'T/T 30% 定金 + 70% 发货前',
    incoterm: 'DAP 马德里',
    validUntil: '2026-09-12',
    owner: '周敏',
    status: '已拒绝',
    updatedAt: '2026-09-02',
  },
  {
    id: 'qt-088',
    code: 'QT-2608-088',
    version: 1,
    customer: 'Danube Metals SRL',
    country: '罗马尼亚',
    currency: 'USD',
    amount: 22400,
    costAmount: 19690,
    marginPct: 12.1,
    paymentTerm: 'T/T 全款预付',
    incoterm: 'EXW 宁波',
    validUntil: '2026-09-05',
    owner: '张远',
    status: '已过期',
    updatedAt: '2026-08-22',
  },
];

// ---------- 样品 ----------

export type SampleStatus =
  | '申请中'
  | '已寄出'
  | '已签收'
  | '已反馈'
  | '已转订单';

export const SAMPLE_STATUSES: SampleStatus[] = [
  '申请中',
  '已寄出',
  '已签收',
  '已反馈',
  '已转订单',
];

export interface TradeSample {
  id: string;
  code: string;
  customer: string;
  country: string;
  product: string;
  qty: string;
  courier: string;
  trackingNo: string;
  appliedAt: string;
  sentAt?: string;
  receivedAt?: string;
  feedbackAt?: string;
  feedbackNote?: string;
  convertedOrderCode?: string;
  owner: string;
  status: SampleStatus;
}

// 仅供 demo 模式使用；禁止在渲染层直接读取，必须经 useDataSource 的 hasData 门控
export const TRADE_SAMPLES: TradeSample[] = [
  {
    id: 'smp-040',
    code: 'SAMP-2609-040',
    customer: 'Sahara Energy Services',
    country: '阿联酋',
    product: '对焊法兰样品',
    qty: '5 片',
    courier: '待安排',
    trackingNo: '—',
    appliedAt: '2026-09-16',
    owner: '李婷',
    status: '申请中',
  },
  {
    id: 'smp-036',
    code: 'SAMP-2609-036',
    customer: 'Iberia Agro Equipos S.L.',
    country: '西班牙',
    product: 'DN50 球阀样品',
    qty: '3 台',
    courier: 'DHL',
    trackingNo: '8827 33 1901',
    appliedAt: '2026-09-08',
    sentAt: '2026-09-12',
    owner: '周敏',
    status: '已寄出',
  },
  {
    id: 'smp-031',
    code: 'SAMP-2609-031',
    customer: 'NordPipe GmbH',
    country: '德国',
    product: 'DN100 止回阀样品',
    qty: '2 台',
    courier: 'FedEx',
    trackingNo: '7712 883 0042',
    appliedAt: '2026-09-10',
    sentAt: '2026-09-14',
    owner: '王强',
    status: '已寄出',
  },
  {
    id: 'smp-018',
    code: 'SAMP-2609-018',
    customer: 'Volga Industrial LLC',
    country: '俄罗斯',
    product: '波纹管补偿器样品',
    qty: '2 件',
    courier: 'DHL',
    trackingNo: '9930 221 8807',
    appliedAt: '2026-08-30',
    sentAt: '2026-09-02',
    receivedAt: '2026-09-10',
    owner: '李婷',
    status: '已签收',
  },
  {
    id: 'smp-029',
    code: 'SAMP-2608-029',
    customer: 'Atlas Flow Inc.',
    country: '美国',
    product: '精密无缝钢管试样',
    qty: '6 段',
    courier: 'UPS',
    trackingNo: '1Z 88F3 2204',
    appliedAt: '2026-08-18',
    sentAt: '2026-08-21',
    receivedAt: '2026-08-28',
    feedbackAt: '2026-09-05',
    feedbackNote: '材质复检通过，客户要求按阶梯价出 PI。',
    owner: '王强',
    status: '已反馈',
  },
  {
    id: 'smp-014',
    code: 'SAMP-2608-014',
    customer: 'Mekong Industrial',
    country: '越南',
    product: '卫生级管件样品',
    qty: '4 件',
    courier: 'FedEx',
    trackingNo: '7710 556 2213',
    appliedAt: '2026-08-05',
    sentAt: '2026-08-08',
    receivedAt: '2026-08-15',
    feedbackAt: '2026-08-24',
    feedbackNote: '测试通过并确认订单。',
    convertedOrderCode: 'SO-2602-009',
    owner: '周敏',
    status: '已转订单',
  },
];

// ---------- 销售订单 ----------

/**
 * 订单状态。
 *
 * 🔴 2026-11-05：订单主数据改读 Odoo，状态由后端按 `sale.order.state` 派生，
 *    因此多出「已确认 / 生产中 / 已发货」三档（Odoo 的真实口径）。
 *    原来的「待定金/待尾款/履约中」等外贸履约档位仍然保留：它们的真源是
 *    里程碑与应收计划（trade_* 履约层），不是 Odoo。
 *    → 前端筛选用 ORDER_STATUSES，两边都能选到；未命中的状态按纯文本渲染。
 */
export type OrderStatus =
  | '草稿'
  | '待确认'
  | '待定金'
  | '履约中'
  | '待尾款'
  | '待出运'
  | '已出运'
  | '已完成'
  | '已取消'
  // ↓ Odoo 派生档（订单中心已切 Odoo 主数据）
  | '已确认'
  | '生产中'
  | '已发货';

export const ORDER_STATUSES: OrderStatus[] = [
  '草稿',
  '已确认',
  '生产中',
  '已发货',
  '待确认',
  '待定金',
  '履约中',
  '待尾款',
  '待出运',
  '已出运',
  '已完成',
  '已取消',
];

export type MilestoneName =
  | '合同确认'
  | '定金'
  | '备料'
  | '生产'
  | '质检'
  | '尾款'
  | '订舱'
  | '报关'
  | '出运'
  | '签收';

export const MILESTONES: MilestoneName[] = [
  '合同确认',
  '定金',
  '备料',
  '生产',
  '质检',
  '尾款',
  '订舱',
  '报关',
  '出运',
  '签收',
];

export type MilestoneState =
  | 'done'
  | 'active'
  | 'blocked'
  | 'skipped'
  | 'pending';

export type MilestoneSpec = Partial<Record<MilestoneName, MilestoneState>>;

export interface OrderItem {
  name: string;
  qty: string;
  unitPrice: string;
  amount: number;
}

export interface OrderMilestone {
  name: MilestoneName;
  state: MilestoneState;
  /** 后端里程碑行 id；真实模式下用于状态回写（PATCH /orders/:id/milestones/:mid） */
  mid?: string;
}

export interface TimelineEvent {
  date: string;
  title: string;
  detail?: string;
  kind: 'status' | 'payment' | 'doc' | 'automation' | 'note';
}

export interface ReceivableEntry {
  id: string;
  installment: '定金' | '尾款' | '全款';
  amount: number;
  received: number;
  dueDate: string;
  voucher: boolean;
  /** 【T39】单证未齐时强制提交的留痕原因（有值即在列表打标） */
  docOverrideReason?: string;
}

export interface ShipmentInfo {
  vessel: string;
  pol: string;
  pod: string;
  etd: string;
  eta: string;
  tracking?: string;
}

/**
 * 仓库出库单（Odoo `stock.picking`）—— docs/171 B2。
 *
 * 与 `ShipmentInfo` 是**两件事**：本结构是仓库实际发出去的货（单号/状态/数量），
 * `ShipmentInfo` 是船务信息（船名航次/提单/ETD·ETA）。以前「出库」页签显示的是
 * 后者，导致真实的出库单一直看不到。
 */
export interface DeliveryInfo {
  id: string;
  /** 交货单号，如 WH/OUT/00094 */
  name: string;
  state: string;
  stateLabel: string;
  scheduledDate: string;
  dateDone: string;
  origin: string;
  pickingType: string;
  qtyDemand: number;
  qtyDone: number;
  moves: { product: string; demand: number; done: number; unit: string }[];
}

export interface TradeOrder {
  id: string;
  code: string;
  customer: string;
  country: string;
  owner: string;
  status: OrderStatus;
  currency: Currency;
  totalAmount: number;
  incoterm: string;
  paymentTerm: string;
  createdAt: string;
  deliveryDate: string;
  items: OrderItem[];
  milestones: OrderMilestone[];
  timeline: TimelineEvent[];
  receivables: ReceivableEntry[];
  shipment?: ShipmentInfo;
  /** 仓库出库单（Odoo 交货单）；空数组=确实没有，`deliveriesError` 有值=读不到 */
  deliveries?: DeliveryInfo[];
  deliveriesError?: string;
  automations: string[];
  /** true = 这张单只在 Odoo 里（本地无履约挂载行），5 个页签为空是"还没录"，不是坏了 */
  odooOnly?: boolean;
}

/** 按规范顺序补全十节点履约进度，未指定的节点视为 pending */
export function buildMilestones(spec: MilestoneSpec): OrderMilestone[] {
  return MILESTONES.map((name) => ({ name, state: spec[name] ?? 'pending' }));
}

// 仅供 demo 模式使用；禁止在渲染层直接读取，必须经 useDataSource 的 hasData 门控
export const TRADE_ORDERS: TradeOrder[] = [
  {
    id: 'so-018',
    code: 'SO-2603-018',
    customer: 'NordPipe GmbH',
    country: '德国',
    owner: '王强',
    status: '履约中',
    currency: 'USD',
    totalAmount: 86400,
    incoterm: 'FOB 青岛',
    paymentTerm: 'T/T 30% 定金 + 70% 发货前',
    createdAt: '2026-08-30',
    deliveryDate: '2026-10-20',
    items: [
      { name: 'DN150 球阀', qty: '1,200 台', unitPrice: '$52', amount: 62400 },
      { name: 'DN200 蝶阀', qty: '400 台', unitPrice: '$60', amount: 24000 },
    ],
    milestones: buildMilestones({
      合同确认: 'done',
      定金: 'done',
      备料: 'done',
      生产: 'active',
    }),
    timeline: [
      {
        date: '2026-09-15',
        title: '数字员工播报生产进度',
        detail: '生产完成 62%，按当前排产 10-08 可完工。',
        kind: 'automation',
      },
      {
        date: '2026-09-12',
        title: '进入生产',
        detail: '排产确认，交期风险评级：低。',
        kind: 'status',
      },
      {
        date: '2026-09-08',
        title: '备料完成',
        kind: 'status',
      },
      {
        date: '2026-09-02',
        title: '定金到账 $25,920',
        detail: '水单已登记核销。',
        kind: 'payment',
      },
      {
        date: '2026-08-30',
        title: '合同确认',
        detail: '由 QT-2603-112（INQ-2608-011）转订单。',
        kind: 'status',
      },
    ],
    receivables: [
      {
        id: 'rcv-018-d',
        installment: '定金',
        amount: 25920,
        received: 25920,
        dueDate: '2026-09-02',
        voucher: true,
      },
      {
        id: 'rcv-018-b',
        installment: '尾款',
        amount: 60480,
        received: 0,
        dueDate: '2026-10-05',
        voucher: false,
      },
    ],
    automations: ['订单节点播报', '单证缺口提醒'],
  },
  {
    id: 'so-011',
    code: 'SO-2603-011',
    customer: 'Atlas Flow Inc.',
    country: '美国',
    owner: '王强',
    status: '待尾款',
    currency: 'USD',
    totalAmount: 42750,
    incoterm: 'FOB 上海',
    paymentTerm: 'T/T 30% 定金 + 70% 发货前',
    createdAt: '2026-08-18',
    deliveryDate: '2026-09-25',
    items: [
      {
        name: '精密无缝钢管',
        qty: '6,000 米',
        unitPrice: '$4.75',
        amount: 28500,
      },
      { name: '对焊法兰', qty: '3,000 片', unitPrice: '$4.75', amount: 14250 },
    ],
    milestones: buildMilestones({
      合同确认: 'done',
      定金: 'done',
      备料: 'done',
      生产: 'done',
      质检: 'done',
      尾款: 'blocked',
    }),
    timeline: [
      {
        date: '2026-09-15',
        title: '数字员工标记逾期风险',
        detail: '尾款已逾期 5 天，建议今日电话催收并附质检报告。',
        kind: 'automation',
      },
      {
        date: '2026-09-10',
        title: '质检完成',
        detail: 'SGS 报告已发客户。',
        kind: 'status',
      },
      {
        date: '2026-08-24',
        title: '定金到账 $12,825',
        kind: 'payment',
      },
      {
        date: '2026-08-18',
        title: '合同确认',
        detail: '样品 SAMP-2608-029 测试通过后转化。',
        kind: 'status',
      },
    ],
    receivables: [
      {
        id: 'rcv-011-d',
        installment: '定金',
        amount: 12825,
        received: 12825,
        dueDate: '2026-08-24',
        voucher: true,
      },
      {
        id: 'rcv-011-b',
        installment: '尾款',
        amount: 29925,
        received: 0,
        dueDate: '2026-09-10',
        voucher: false,
      },
    ],
    automations: ['回款提醒', '订单节点播报'],
  },
  {
    id: 'so-015',
    code: 'SO-2602-015',
    customer: 'Volga Industrial LLC',
    country: '俄罗斯',
    owner: '李婷',
    status: '待出运',
    currency: 'USD',
    totalAmount: 63000,
    incoterm: 'CIF 新罗西斯克',
    paymentTerm: 'T/T 30% 定金 + 70% 见提单副本',
    createdAt: '2026-08-02',
    deliveryDate: '2026-09-28',
    items: [
      { name: '工业闸阀', qty: '900 台', unitPrice: '$50', amount: 45000 },
      { name: '止回阀', qty: '360 台', unitPrice: '$50', amount: 18000 },
    ],
    milestones: buildMilestones({
      合同确认: 'done',
      定金: 'done',
      备料: 'done',
      生产: 'done',
      质检: 'done',
      尾款: 'pending',
      订舱: 'done',
      报关: 'blocked',
    }),
    timeline: [
      {
        date: '2026-09-15',
        title: '报关资料审核中',
        detail: '一般原产地证（CO）待贸促会出具，预计 09-17。',
        kind: 'doc',
      },
      {
        date: '2026-09-12',
        title: '订舱确认',
        detail: 'MSC／ETD 09-18，目的港新罗西斯克。',
        kind: 'status',
      },
      {
        date: '2026-09-05',
        title: '质检完成',
        kind: 'status',
      },
      {
        date: '2026-08-06',
        title: '定金到账 $18,900',
        kind: 'payment',
      },
    ],
    receivables: [
      {
        id: 'rcv-015-d',
        installment: '定金',
        amount: 18900,
        received: 18900,
        dueDate: '2026-08-06',
        voucher: true,
      },
      {
        id: 'rcv-015-b',
        installment: '尾款',
        amount: 44100,
        received: 0,
        dueDate: '2026-09-18',
        voucher: false,
      },
    ],
    shipment: {
      vessel: 'MSC ANNA V.329W',
      pol: '上海',
      pod: '新罗西斯克',
      etd: '2026-09-18',
      eta: '2026-10-12',
    },
    automations: ['单证缺口提醒'],
  },
  {
    id: 'so-009',
    code: 'SO-2602-009',
    customer: 'Mekong Industrial',
    country: '越南',
    owner: '周敏',
    status: '已出运',
    currency: 'USD',
    totalAmount: 21600,
    incoterm: 'CIF 海防',
    paymentTerm: 'T/T 全款预付',
    createdAt: '2026-08-24',
    deliveryDate: '2026-09-24',
    items: [
      { name: '卫生级管件', qty: '1,200 件', unitPrice: '$18', amount: 21600 },
    ],
    milestones: buildMilestones({
      合同确认: 'done',
      定金: 'done',
      备料: 'done',
      生产: 'done',
      质检: 'done',
      尾款: 'done',
      订舱: 'done',
      报关: 'done',
      出运: 'done',
      签收: 'active',
    }),
    timeline: [
      {
        date: '2026-09-15',
        title: '数字员工跟踪在途',
        detail: 'ETA 09-24，到港前 3 天提醒客户安排清关。',
        kind: 'automation',
      },
      {
        date: '2026-09-08',
        title: '已出运',
        detail: '提单号已同步客户。',
        kind: 'status',
      },
      {
        date: '2026-08-25',
        title: '全款到账 $21,600',
        kind: 'payment',
      },
    ],
    receivables: [
      {
        id: 'rcv-009-f',
        installment: '全款',
        amount: 21600,
        received: 21600,
        dueDate: '2026-08-25',
        voucher: true,
      },
    ],
    shipment: {
      vessel: 'EVER LUCKY 0912E',
      pol: '宁波',
      pod: '海防',
      etd: '2026-09-08',
      eta: '2026-09-24',
      tracking: 'EGLV09120088231',
    },
    automations: ['在途跟踪播报'],
  },
  {
    id: 'so-022',
    code: 'SO-2603-022',
    customer: 'Caspian Engineering',
    country: '哈萨克斯坦',
    owner: '李婷',
    status: '待定金',
    currency: 'USD',
    totalAmount: 57800,
    incoterm: 'DAP 阿拉木图',
    paymentTerm: 'T/T 30% 定金 + 70% 发货前',
    createdAt: '2026-09-04',
    deliveryDate: '2026-11-30',
    items: [
      { name: '衬氟蝶阀', qty: '340 台', unitPrice: '$145', amount: 49300 },
      { name: '配套法兰', qty: '850 片', unitPrice: '$10', amount: 8500 },
    ],
    milestones: buildMilestones({ 合同确认: 'done', 定金: 'blocked' }),
    timeline: [
      {
        date: '2026-09-15',
        title: '数字员工标记逾期风险',
        detail: '定金约定 09-11 到账，已逾期 4 天，建议发送催款函。',
        kind: 'automation',
      },
      {
        date: '2026-09-04',
        title: '合同确认',
        detail: '客户 PI 已回签。',
        kind: 'status',
      },
    ],
    receivables: [
      {
        id: 'rcv-022-d',
        installment: '定金',
        amount: 17340,
        received: 0,
        dueDate: '2026-09-11',
        voucher: false,
      },
    ],
    automations: ['回款提醒'],
  },
  {
    id: 'so-024',
    code: 'SO-2603-024',
    customer: 'Mekong Industrial',
    country: '越南',
    owner: '周敏',
    status: '待确认',
    currency: 'USD',
    totalAmount: 18900,
    incoterm: 'CIF 海防',
    paymentTerm: 'T/T 全款预付',
    createdAt: '2026-09-15',
    deliveryDate: '2026-11-10',
    items: [
      {
        name: '卫生级管件（复购）',
        qty: '1,050 件',
        unitPrice: '$18',
        amount: 18900,
      },
    ],
    milestones: buildMilestones({ 合同确认: 'active' }),
    timeline: [
      {
        date: '2026-09-15',
        title: '收到客户 PO',
        detail: '待核对价格与交期后回签确认。',
        kind: 'status',
      },
    ],
    receivables: [],
    automations: [],
  },
  {
    id: 'so-026',
    code: 'SO-2603-026',
    customer: 'Sahara Energy Services',
    country: '阿联酋',
    owner: '李婷',
    status: '草稿',
    currency: 'USD',
    totalAmount: 96000,
    incoterm: 'CIF 杰贝阿里',
    paymentTerm: 'T/T 30% 定金 + 70% 见提单副本',
    createdAt: '2026-09-14',
    deliveryDate: '2027-01-15',
    items: [
      { name: '工业闸阀', qty: '700 台', unitPrice: '$76', amount: 53200 },
      { name: '止回阀', qty: '560 台', unitPrice: '$76.4', amount: 42800 },
    ],
    milestones: buildMilestones({}),
    timeline: [
      {
        date: '2026-09-14',
        title: '报价转订单草稿',
        detail: '由 QT-2603-112（已接受）生成，待补齐交期后发送确认。',
        kind: 'status',
      },
    ],
    receivables: [],
    automations: [],
  },
  {
    id: 'so-021',
    code: 'SO-2601-021',
    customer: 'Baltic Process OÜ',
    country: '爱沙尼亚',
    owner: '王强',
    status: '已完成',
    currency: 'EUR',
    totalAmount: 38000,
    incoterm: 'CIF 波罗的海港口',
    paymentTerm: 'T/T 30% 定金 + 70% 见提单副本',
    createdAt: '2026-01-12',
    deliveryDate: '2026-03-30',
    items: [
      { name: '板式换热器', qty: '6 台', unitPrice: '€5,800', amount: 34800 },
      { name: '配套密封垫', qty: '60 套', unitPrice: '€53', amount: 3200 },
    ],
    milestones: buildMilestones({
      合同确认: 'done',
      定金: 'done',
      备料: 'done',
      生产: 'done',
      质检: 'done',
      尾款: 'done',
      订舱: 'done',
      报关: 'done',
      出运: 'done',
      签收: 'done',
    }),
    timeline: [
      {
        date: '2026-04-10',
        title: '订单完成',
        detail: '客户签收并确认质保期起算。',
        kind: 'status',
      },
      {
        date: '2026-03-08',
        title: '已出运',
        kind: 'status',
      },
      {
        date: '2026-01-15',
        title: '定金到账 €11,400',
        kind: 'payment',
      },
    ],
    receivables: [
      {
        id: 'rcv-021-f',
        installment: '全款',
        amount: 38000,
        received: 38000,
        dueDate: '2026-03-05',
        voucher: true,
      },
    ],
    automations: ['售后回访提醒'],
  },
  {
    id: 'so-017',
    code: 'SO-2601-017',
    customer: 'Iberia Agro Equipos S.L.',
    country: '西班牙',
    owner: '周敏',
    status: '已完成',
    currency: 'USD',
    totalAmount: 26400,
    incoterm: 'DAP 马德里',
    paymentTerm: 'T/T 全款预付',
    createdAt: '2026-02-20',
    deliveryDate: '2026-04-15',
    items: [
      { name: '灌溉用球阀', qty: '1,200 台', unitPrice: '$22', amount: 26400 },
    ],
    milestones: buildMilestones({
      合同确认: 'done',
      定金: 'done',
      备料: 'done',
      生产: 'done',
      质检: 'done',
      尾款: 'done',
      订舱: 'done',
      报关: 'done',
      出运: 'done',
      签收: 'done',
    }),
    timeline: [
      {
        date: '2026-04-28',
        title: '订单完成',
        kind: 'status',
      },
      {
        date: '2026-02-22',
        title: '全款到账 $26,400',
        kind: 'payment',
      },
    ],
    receivables: [
      {
        id: 'rcv-017-f',
        installment: '全款',
        amount: 26400,
        received: 26400,
        dueDate: '2026-02-22',
        voucher: true,
      },
    ],
    automations: ['售后回访提醒'],
  },
  {
    id: 'so-013',
    code: 'SO-2602-013',
    customer: 'Sahara Energy Services',
    country: '阿联酋',
    owner: '李婷',
    status: '已取消',
    currency: 'USD',
    totalAmount: 44000,
    incoterm: 'CIF 杰贝阿里',
    paymentTerm: 'T/T 30% 定金 + 70% 发货前',
    createdAt: '2026-07-28',
    deliveryDate: '2026-10-10',
    items: [
      { name: '井口装置配件', qty: '1 批', unitPrice: '—', amount: 44000 },
    ],
    milestones: buildMilestones({ 合同确认: 'done' }),
    timeline: [
      {
        date: '2026-08-22',
        title: '订单取消',
        detail: '客户终端项目搁置，双方确认关闭，未产生收付款。',
        kind: 'status',
      },
    ],
    receivables: [],
    automations: [],
  },
];

// ---------- 单证 ----------

export type DocumentType =
  | '商业发票'
  | '装箱单'
  | '提单'
  | '报关资料'
  | '原产地证'
  | '其他单证';

export type DocumentStatus = '齐全' | '待补充' | '审核中';

export const DOCUMENT_STATUSES: DocumentStatus[] = ['齐全', '待补充', '审核中'];

export interface TradeDocumentRow {
  id: string;
  type: DocumentType;
  orderCode: string;
  customer: string;
  status: DocumentStatus;
  updatedAt: string;
  note: string;
}

// 仅供 demo 模式使用；禁止在渲染层直接读取，必须经 useDataSource 的 hasData 门控
export const TRADE_DOCUMENTS: TradeDocumentRow[] = [
  {
    id: 'doc-1',
    type: '原产地证',
    orderCode: 'SO-2602-015',
    customer: 'Volga Industrial LLC',
    status: '待补充',
    updatedAt: '2026-09-15',
    note: '一般原产地证（CO）待贸促会出具，预计 09-17，报关前必须齐套。',
  },
  {
    id: 'doc-2',
    type: '报关资料',
    orderCode: 'SO-2602-015',
    customer: 'Volga Industrial LLC',
    status: '审核中',
    updatedAt: '2026-09-15',
    note: '报关草单与合同、发票核对中，数字员工已生成差异清单。',
  },
  {
    id: 'doc-3',
    type: '装箱单',
    orderCode: 'SO-2603-022',
    customer: 'Caspian Engineering',
    status: '待补充',
    updatedAt: '2026-09-13',
    note: '等待定金到账后备货，装箱数据暂缺。',
  },
  {
    id: 'doc-4',
    type: '商业发票',
    orderCode: 'SO-2603-018',
    customer: 'NordPipe GmbH',
    status: '齐全',
    updatedAt: '2026-09-10',
    note: 'CI 与 PI 一致，已归档。',
  },
  {
    id: 'doc-5',
    type: '装箱单',
    orderCode: 'SO-2603-018',
    customer: 'NordPipe GmbH',
    status: '齐全',
    updatedAt: '2026-09-10',
    note: '按 48 托盘明细核对无误。',
  },
  {
    id: 'doc-6',
    type: '提单',
    orderCode: 'SO-2602-009',
    customer: 'Mekong Industrial',
    status: '齐全',
    updatedAt: '2026-09-09',
    note: '正本提单已电放，跟踪号 EGLV09120088231。',
  },
  {
    id: 'doc-7',
    type: '原产地证',
    orderCode: 'SO-2602-009',
    customer: 'Mekong Industrial',
    status: '齐全',
    updatedAt: '2026-09-08',
    note: 'FORM E 已出具并随单寄送。',
  },
  {
    id: 'doc-8',
    type: '商业发票',
    orderCode: 'SO-2603-011',
    customer: 'Atlas Flow Inc.',
    status: '齐全',
    updatedAt: '2026-09-09',
    note: '尾款催收包（CI + 质检报告）已发送客户。',
  },
  {
    id: 'doc-9',
    type: '提单',
    orderCode: 'SO-2601-021',
    customer: 'Baltic Process OÜ',
    status: '齐全',
    updatedAt: '2026-03-08',
    note: '已完成订单，单证存档。',
  },
];

// ---------- 聚合与派生 ----------

export interface TradeKpis {
  openInquiries: number;
  pendingQuoteInquiries: number;
  samplesInTransit: number;
  receivableOrders: number;
  inProduction: number;
  awaitingShipment: number;
  abnormalOrders: number;
  expectedReceivableUsd: number;
}

export interface AbnormalItem {
  orderCode: string;
  customer: string;
  reason: string;
  severity: 'high' | 'medium';
}

const DAY_MS = 24 * 60 * 60 * 1000;

function daysOverdue(dueDate: string, now: Date): number {
  return Math.floor(
    (now.getTime() - new Date(`${dueDate}T00:00:00`).getTime()) / DAY_MS,
  );
}

export function orderReceived(order: TradeOrder): number {
  return order.receivables.reduce((sum, entry) => sum + entry.received, 0);
}

export function orderOutstanding(order: TradeOrder): number {
  return Math.max(0, order.totalAmount - orderReceived(order));
}

export function getAbnormalOrders(now = new Date()): AbnormalItem[] {
  const result: AbnormalItem[] = [];
  for (const order of TRADE_ORDERS) {
    if (
      order.status === '已取消' ||
      order.status === '已完成' ||
      order.status === '草稿'
    ) {
      continue;
    }
    const blocked = order.milestones.find((m) => m.state === 'blocked');
    if (blocked) {
      result.push({
        orderCode: order.code,
        customer: order.customer,
        reason: `「${blocked.name}」节点受阻，需要人工处理`,
        severity:
          blocked.name === '定金' || blocked.name === '尾款'
            ? 'high'
            : 'medium',
      });
      continue;
    }
    const overdue = order.receivables.find(
      (entry) =>
        entry.received < entry.amount && daysOverdue(entry.dueDate, now) > 0,
    );
    if (overdue) {
      const days = daysOverdue(overdue.dueDate, now);
      result.push({
        orderCode: order.code,
        customer: order.customer,
        reason: `${overdue.installment} ${formatMoney(overdue.amount, order.currency)} 已逾期 ${days} 天`,
        severity: 'high',
      });
    }
  }
  return result;
}

export function getKpis(now = new Date()): TradeKpis {
  const abnormal = getAbnormalOrders(now);
  return {
    openInquiries: TRADE_INQUIRIES.filter(
      (item) =>
        !['已转订单', '已丢失', '已作废'].includes(item.status),
    ).length,
    pendingQuoteInquiries: TRADE_INQUIRIES.filter((item) =>
      ['新建', '已分配', '跟进中'].includes(item.status),
    ).length,
    samplesInTransit: TRADE_SAMPLES.filter((item) => item.status !== '已转订单')
      .length,
    receivableOrders: TRADE_ORDERS.filter(
      (order) =>
        orderOutstanding(order) > 0 &&
        !['草稿', '已取消'].includes(order.status),
    ).length,
    inProduction: TRADE_ORDERS.filter((order) => order.status === '履约中')
      .length,
    awaitingShipment: TRADE_ORDERS.filter((order) => order.status === '待出运')
      .length,
    abnormalOrders: abnormal.length,
    expectedReceivableUsd: TRADE_ORDERS.filter(
      (order) => !['草稿', '已取消'].includes(order.status),
    ).reduce(
      (sum, order) => sum + toUsd(orderOutstanding(order), order.currency),
      0,
    ),
  };
}

export interface ReceivableRow extends ReceivableEntry {
  orderCode: string;
  customer: string;
  owner: string;
  currency: Currency;
  orderStatus: OrderStatus;
  /** normal = 未到期 / upcoming = 7 天内到期 / overdue = 已逾期 / settled = 已收齐 */
  state: 'normal' | 'upcoming' | 'overdue' | 'settled';
  overdueDays: number;
}

export function getReceivableRows(now = new Date()): ReceivableRow[] {
  const rows: ReceivableRow[] = [];
  for (const order of TRADE_ORDERS) {
    // 作废/取消的订单不再产生应收：留在列表里会让「待收金额」虚高，
    // 财务照着催款会催到一张已经不成立的合同上（2026-11-07）。
    if (order.status === '已取消') continue;
    for (const entry of order.receivables) {
      const overdueDays =
        entry.received < entry.amount
          ? Math.max(0, daysOverdue(entry.dueDate, now))
          : 0;
      let state: ReceivableRow['state'];
      if (entry.received >= entry.amount) {
        state = 'settled';
      } else if (overdueDays > 0) {
        state = 'overdue';
      } else {
        const daysLeft = Math.ceil(
          (new Date(`${entry.dueDate}T00:00:00`).getTime() - now.getTime()) /
            DAY_MS,
        );
        state = daysLeft <= 7 ? 'upcoming' : 'normal';
      }
      rows.push({
        ...entry,
        orderCode: order.code,
        customer: order.customer,
        owner: order.owner,
        currency: order.currency,
        orderStatus: order.status,
        state,
        overdueDays,
      });
    }
  }
  return rows.sort((a, b) => a.dueDate.localeCompare(b.dueDate));
}

export interface RecentEvent extends TimelineEvent {
  orderCode: string;
  customer: string;
}

export function getRecentEvents(limit = 6, now = new Date()): RecentEvent[] {
  void now;
  return TRADE_ORDERS.flatMap((order) =>
    order.timeline.map((event) => ({
      ...event,
      orderCode: order.code,
      customer: order.customer,
    })),
  )
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, limit);
}

// ---------------------------------------------------------------------------
// 真实后端接入（/api/business/*）：真实数据优先，失败回退上方示例数据。
// 成功时原地替换示例数组（所有 get* 助手与页面引用共用同一数组），并返回
// source 供页面展示数据来源徽标；任何失败都如实回退并带回原因，不伪造数字。
// ---------------------------------------------------------------------------

export type TradeBoardSource = 'real' | 'demo';

export interface TradeBoardLoadResult {
  source: TradeBoardSource;
  /** source=demo 时的失败原因（接口不可用/未登录等），用于页面如实提示 */
  reason?: string;
}

type Row = Record<string, unknown>;

const str = (v: unknown): string => (v == null ? '' : String(v));
const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

interface CustomerLite {
  id: string;
  name: string;
  country: string;
}

const MILESTONE_STATES: MilestoneName[] = [
  '合同确认',
  '定金',
  '备料',
  '生产',
  '质检',
  '尾款',
  '订舱',
  '报关',
  '出运',
  '签收',
];

/**
 * 负责人显示：优先用后端返回的真实姓名。
 * 🔴 2026-11-07：原先非本人一律显示「同事」，按负责人筛选后根本看不出是谁，
 *    只能逐单点开确认。现在后端在行里带 `owner_name`，这里直接展示。
 */
function ownerLabel(
  ownerUserId: string,
  currentUserId: string | null,
  ownerName = '',
): string {
  if (ownerName) return ownerName;
  if (!ownerUserId) return '—';
  return currentUserId && ownerUserId === currentUserId ? '我' : '同事';
}

function mapInquiry(
  r: Row,
  cust: Map<string, CustomerLite>,
  me: string | null,
): TradeInquiry {
  const c = cust.get(str(r.customer_id));
  const priority = str(r.priority);
  return {
    id: str(r.id),
    code: str(r.inquiry_no),
    // 客户名优先取客户中心（`odo:<lead>`）；旧引擎 uuid 的孤儿单用后端补的
    // customer_name 兜底，绝不把 uuid 当客户名显示。
    customer: c?.name ?? (str(r.customer_name) || str(r.customer_id) || '—'),
    country: c?.country ?? '—',
    product: str(r.title),
    qty: str(r.expected_qty) || '—',
    // 后端当前不存这三个字段；为空时如实显示「—」，不要伪装成已录入。
    targetPrice: str(r.target_price) || '—',
    incoterm: str(r.incoterm) || '—',
    deliveryTerm: str(r.delivery_term) || str(r.delivery_date) || '—',
    source: str(r.source) || str(r.channel) || '—',
    priority: (['高', '中', '低'].includes(priority) ? priority : '未设置') as Priority,
    owner: ownerLabel(str(r.owner_user_id), me, str(r.owner_name)),
    status: (str(r.status) || '新建') as InquiryStatus,
    createdAt: str(r.created_at).slice(0, 10),
    note: str(r.remark),
    voided: str(r.status) === '已作废' || Boolean(str(r.voided_at)),
    odooNo: str(r.erp_id) ? str(r.inquiry_no) : undefined,
  };
}

function mapQuotation(
  r: Row,
  cust: Map<string, CustomerLite>,
  me: string | null,
): TradeQuotation {
  const c = cust.get(str(r.customer_id));
  return {
    id: str(r.id),
    code: str(r.quotation_no),
    version: num(r.current_version) || 1,
    customer: c?.name ?? (str(r.customer_name) || str(r.customer_id) || '—'),
    country: c?.country ?? '—',
    currency: (str(r.currency) || 'USD') as Currency,
    amount: num(r.total_amount),
    // 成本在不可变版本快照里，列表行没有该字段；保持 null，由界面显示「—」，
    // 不能写 0：0 会被报价表当成 0% 毛利并误触红线。
    costAmount: null,
    marginPct: null,
    paymentTerm: str(r.payment_term) || '—',
    incoterm: str(r.incoterm) || '—',
    validUntil: str(r.valid_until).slice(0, 10),
    owner: ownerLabel(str(r.owner_user_id), me, str(r.owner_name)),
    status: (str(r.status) || '草稿') as QuotationStatus,
    updatedAt: str(r.updated_at).slice(0, 10),
    linkedOrderCode: undefined,
    voided: str(r.status) === '已作废' || Boolean(str(r.voided_at)),
    odooNo: str(r.erp_id) ? str(r.quotation_no) : undefined,
  };
}

function mapSample(
  r: Row,
  cust: Map<string, CustomerLite>,
  me: string | null,
): TradeSample {
  const c = cust.get(str(r.customer_id));
  return {
    id: str(r.id),
    code: str(r.name) ? `SAMP-${str(r.id).slice(0, 8)}` : str(r.id),
    customer: c?.name ?? (str(r.customer_id) || '—'),
    country: c?.country ?? '',
    product: str(r.name),
    qty: str(r.qty) || '1',
    courier: str(r.courier) || '待安排',
    trackingNo: str(r.tracking_no) || '—',
    appliedAt: str(r.created_at).slice(0, 10),
    sentAt: str(r.sent_at).slice(0, 10) || undefined,
    receivedAt: str(r.received_at).slice(0, 10) || undefined,
    feedbackAt: str(r.updated_at).slice(0, 10) || undefined,
    feedbackNote: str(r.feedback) || undefined,
    convertedOrderCode: undefined,
    owner: ownerLabel(str(r.owner_user_id), me, str(r.owner_name)),
    status: (str(r.status) || '申请') as SampleStatus,
  };
}

interface OrderDetailBundle {
  /** 后端 docs/167 标记：纯 Odoo 单（`_mount: 'none'`） */
  _odoo_only?: boolean;
  _mount?: string;
  milestones: Row[];
  shipments: Row[];
  /** Odoo 交货单（docs/171 B2） */
  pickings?: Row[];
  /** Odoo 交货单读取失败的原因；有值 ≠ 没有出库单 */
  _pickings_error?: string;
  receivables: Row[];
  events: Row[];
  documents?: Row[];
}

/** 单证状态归一：后端默认值为 draft，前端只认 齐全 / 待补充 / 审核中 */
function normalizeDocStatus(raw: unknown): DocumentStatus {
  const s = str(raw);
  return s === '齐全' || s === '审核中' ? s : '待补充';
}

/** 单证备注按「类型 + 状态」生成（后端单证表不存备注字段） */
function docNote(type: string, status: DocumentStatus): string {
  if (status === '齐全') {
    return type === '提单'
      ? '正本提单已电放，与报关单核对一致，已归档。'
      : `${type}已出具并与合同、发票核对一致，随货归档。`;
  }
  if (status === '审核中') {
    return type === '原产地证'
      ? '一般原产地证（CO）待贸促会出具，报关前必须齐套。'
      : `${type}正在与合同、发票核对，数字员工已生成差异清单。`;
  }
  return type === '提单'
    ? '等待订舱出运后由船公司签发，暂缺。'
    : `${type}待制备，出运前需齐套，否则影响报关或收汇。`;
}

function mapOrder(
  r: Row,
  cust: Map<string, CustomerLite>,
  me: string | null,
  detail?: OrderDetailBundle,
): TradeOrder {
  const c = cust.get(str(r.customer_id));
  const items = (() => {
    try {
      const parsed = JSON.parse(str(r.items) || '[]') as Row[];
      return parsed.map((it) => ({
        name: str(it.name),
        qty: str(it.qty),
        unitPrice: it.price != null ? `$${num(it.price)}` : '—',
        amount: num(it.price) * (parseFloat(str(it.qty)) || 0),
      }));
    } catch {
      return [];
    }
  })();

  // 十节点进度：后端里程碑 done/skipped 原样映射；其余按顺序第一个未完成节点为
  // active，计划时间已过为 blocked（延误），仅作展示口径，不改后端状态。
  // mid 保留后端里程碑行 id，真实模式下支持勾选回写。
  const doneNames = new Set(
    (detail?.milestones ?? [])
      .filter((m) => str(m.status) === 'done')
      .map((m) => str(m.name)),
  );
  const skippedNames = new Set(
    (detail?.milestones ?? [])
      .filter((m) => str(m.status) === 'skipped')
      .map((m) => str(m.name)),
  );
  const today = new Date().toISOString().slice(0, 10);
  const firstPending = MILESTONE_STATES.find(
    (n) => !doneNames.has(n) && !skippedNames.has(n),
  );
  const plannedAtOf = (name: string) => {
    const m = (detail?.milestones ?? []).find((x) => str(x.name) === name);
    return m ? str(m.planned_at).slice(0, 10) : '';
  };
  const milestones: OrderMilestone[] = MILESTONE_STATES.map((name) => {
    const mid =
      str((detail?.milestones ?? []).find((x) => str(x.name) === name)?.id) ||
      undefined;
    if (doneNames.has(name)) return { name, state: 'done', mid };
    if (skippedNames.has(name)) return { name, state: 'skipped', mid };
    if (name === firstPending) return { name, state: 'active', mid };
    const planned = plannedAtOf(name);
    if (planned && planned < today) return { name, state: 'blocked', mid };
    return { name, state: 'pending', mid };
  });

  // 实收在后端是独立的 kind='actual' 行（stage 与计划行一致），计划行本身不存实收金额，
  // 所以「已收金额」要按 stage 汇总 actual 行；没有对应实收行但已置 paid 的（历史数据）
  // 按全额计，避免出现「凭证已收 / 已收 0」的自相矛盾。
  const actualRows = (detail?.receivables ?? []).filter(
    (e) => str(e.kind) === 'actual',
  );
  const receivedOf = (stage: string, fallback: number) => {
    const sum = actualRows
      .filter((a) => str(a.stage) === stage)
      .reduce((acc, a) => acc + num(a.amount), 0);
    return sum > 0 ? sum : fallback;
  };
  const receivables: ReceivableEntry[] = (detail?.receivables ?? [])
    .filter((e) => str(e.kind) === 'plan')
    .map((e, i) => {
      const amount = num(e.amount);
      const paid = str(e.status) === 'paid';
      return {
        id: str(e.id) || `r-${i}`,
        installment: (str(e.stage) === '尾款'
          ? '尾款'
          : str(e.stage) === '全款'
            ? '全款'
            : '定金') as '定金' | '尾款' | '全款',
        amount,
        received: receivedOf(str(e.stage), paid ? amount : 0),
        dueDate: str(e.due_date).slice(0, 10),
        voucher: paid,
        docOverrideReason: str(e.doc_override_reason) || undefined,
      };
    });

  const events = (detail?.events ?? [])
    .slice(0, 12)
    .reverse()
    .map((e) => ({
      date: str(e.created_at).slice(0, 10),
      title: str(e.summary) || str(e.event_type),
      kind: (['payment', 'doc', 'automation'].includes(str(e.event_type))
        ? str(e.event_type)
        : 'status') as TimelineEvent['kind'],
    }));

  // trade_shipments 表只有 carrier / bl_no / etd / eta / remark，没有 vessel / pol /
  // pod / tracking_no 四个字段，直接取会全部渲染成「—」。这里改为用实际存在的字段：
  // 承运人当船公司、提单号当跟踪号，港口从 remark 里的「起运港 X → 目的港 Y」取。
  const ship = (detail?.shipments ?? [])[0];
  const ports = /起运港\s*([^→]+?)\s*→\s*目的港\s*([^（(；;]+)/.exec(
    str(ship?.remark),
  );
  const shipment: ShipmentInfo | undefined = ship
    ? {
        vessel: str(ship.carrier) || '—',
        pol: ports?.[1] ?? '—',
        pod: ports?.[2] ?? '—',
        etd: str(ship.etd).slice(0, 10),
        eta: str(ship.eta).slice(0, 10),
        tracking: str(ship.bl_no) || undefined,
      }
    : undefined;

  // 仓库出库单（docs/171 B2）：与船务信息分开，别再把船期当出库。
  const deliveries: DeliveryInfo[] = (detail?.pickings ?? []).map((p) => ({
    id: str(p.id),
    name: str(p.name),
    state: str(p.state),
    stateLabel: str(p.state_label) || str(p.state),
    scheduledDate: str(p.scheduled_date).slice(0, 10),
    dateDone: str(p.date_done).slice(0, 10),
    origin: str(p.origin),
    pickingType: str(p.picking_type),
    qtyDemand: num(p.qty_demand),
    qtyDone: num(p.qty_done),
    moves: (Array.isArray(p.moves) ? (p.moves as Row[]) : []).map((m) => ({
      product: str(m.product),
      demand: num(m.demand),
      done: num(m.done),
      unit: str(m.unit),
    })),
  }));

  return {
    id: str(r.id),
    code: str(r.order_no),
    // 订单主数据已切 Odoo：`customer_id` 是 `odo:<lead_id>`，能命中 CRM 客户表就取
    // 那里的名字；命不中就退回后端给的 `customer_name`（partner 名）。
    // 不能退回 `customer_id` 本身 —— 那会把 `odo:42` 当客户名显示出来。
    customer:
      c?.name || str(r.customer_name) || str(r.customer_id) || '—',
    country: c?.country || str(r.country) || '',
    owner: ownerLabel(str(r.owner_user_id), me, str(r.owner_name)),
    status: (str(r.status) || '草稿') as OrderStatus,
    currency: (str(r.currency) || 'USD') as Currency,
    totalAmount: num(r.total_amount),
    incoterm: cleanIncoterm(str(r.delivery_term)),
    paymentTerm: str(r.payment_term),
    createdAt: str(r.created_at).slice(0, 10),
    deliveryDate: str(r.ship_date).slice(0, 10),
    items,
    milestones,
    timeline: events,
    receivables,
    shipment,
    deliveries,
    deliveriesError: str(detail?._pickings_error) || undefined,
    automations: [],
    odooOnly: detail?._odoo_only === true,
  };
}

/**
 * Odoo 的贸易条款是 m2o 落库形态，例如 `4,[FOB] FREE ON BOARD`。
 * 直接显示会把内部 id 和全大写英文一起吐到界面上，这里只保留条款代码。
 * 认不出形态时原样返回（宁可不美化，也不猜错）。
 */
function cleanIncoterm(raw: string): string {
  const value = raw.trim();
  if (!value) return '';
  const bracketed = /\[([A-Za-z]{3})\]/.exec(value);
  if (bracketed) return bracketed[1].toUpperCase();
  return value.replace(/^\d+\s*,\s*/, '').trim();
}

/** 原地替换数组内容，保持引用稳定（页面与 get* 助手共用） */
function spliceInPlace<T>(target: T[], next: T[]): void {
  target.length = 0;
  for (const item of next) target.push(item);
}

/**
 * 详情预取上限：里程碑/应收/出运/事件需逐单 GET /orders/:id，首屏只预取最近
 * DETAIL_PREFETCH_LIMIT 单以控制并发请求量（每单一次请求，30 单即 30 并发）。
 * 超出范围的订单在用户打开详情时按需加载（loadOrderDetailLazy），
 * 详情区块必须显示 loading/失败重试，禁止把「未加载」渲染成「无回款/无单证」。
 */
export const DETAIL_PREFETCH_LIMIT = 30;

/** 测试/调试用：覆盖预取上限（T24 单测把上限设为 1 验证按需加载路径） */
let detailPrefetchLimit = DETAIL_PREFETCH_LIMIT;
export function setDetailPrefetchLimitForTest(limit: number): void {
  detailPrefetchLimit = Math.max(0, Math.floor(limit));
}

/** 订单详情缓存（按订单 id；预取与按需加载共用，重复打开不重复请求） */
const ORDER_DETAIL_CACHE = new Map<string, OrderDetailBundle>();
/** 订单原始行索引（按需加载后用 mapOrder 重建详情视图，依赖原始行） */
const ORDER_RAW_BY_ID = new Map<string, Row>();
/** 最近一次 board 加载的客户索引与当前用户（mapOrder 依赖） */
let lastCustomerIndex: Map<string, CustomerLite> = new Map();
let lastCurrentUserId: string | null = null;

/** 是否已缓存该订单详情（预取命中 → 保持原有行为不重新请求） */
export function getCachedOrderDetail(
  orderId: string,
): OrderDetailBundle | undefined {
  return ORDER_DETAIL_CACHE.get(orderId);
}

/** 该订单详情是否已就绪（预取或已按需加载）：列表「已收」等派生字段依赖 */
export function hasOrderDetail(orderId: string): boolean {
  return ORDER_DETAIL_CACHE.has(orderId);
}

/** 清空详情缓存（测试/强制刷新用） */
export function clearOrderDetailCache(): void {
  ORDER_DETAIL_CACHE.clear();
}

/** 单笔订单的单证行（loader 预取与按需加载共用同一映射口径） */
function docRowsOfOrder(
  orderRaw: Row,
  cust: Map<string, CustomerLite>,
  bundle?: OrderDetailBundle,
): TradeDocumentRow[] {
  const code = str(orderRaw.order_no);
  const customer = cust.get(str(orderRaw.customer_id))?.name ?? '—';
  const rows: TradeDocumentRow[] = [];
  for (const d of bundle?.documents ?? []) {
    const status = normalizeDocStatus(d.status);
    const type = str(d.doc_type) || '其他单证';
    rows.push({
      id: str(d.id) || `${code}-${type}`,
      type: type as DocumentType,
      orderCode: code,
      customer,
      status,
      updatedAt: str(d.created_at).slice(0, 10),
      note: docNote(type, status),
    });
  }
  return rows;
}

/** 把单笔订单的单证并入全局单证集合（替换同 id 行，插入新行） */
function syncOrderDocumentsInto(
  orderRaw: Row,
  cust: Map<string, CustomerLite>,
  bundle?: OrderDetailBundle,
): void {
  const next = docRowsOfOrder(orderRaw, cust, bundle);
  if (next.length === 0) return;
  const incoming = new Set(next.map((r) => r.id));
  const kept = TRADE_DOCUMENTS.filter((r) => !incoming.has(r.id));
  spliceInPlace(TRADE_DOCUMENTS, [...kept, ...next]);
}

/**
 * 按需加载单笔订单详情（GET /orders/:id；documents 缺失时兜底 GET /orders/:id/documents）。
 * 命中缓存直接返回（不重复请求）；请求失败返回 null（调用方展示错误 + 重试）。
 */
export async function loadOrderDetailLazy(
  orderId: string,
): Promise<OrderDetailBundle | null> {
  const cached = ORDER_DETAIL_CACHE.get(orderId);
  if (cached) return cached;
  try {
    const bundle = await api.get<OrderDetailBundle>(
      `/api/business/orders/${orderId}`,
    );
    // 主详情未携带文档时，单独取文档接口（后端 GET /orders/:id/documents）
    if (!bundle.documents || bundle.documents.length === 0) {
      try {
        const docRes = await api.get<{ documents?: Row[] }>(
          `/api/business/orders/${orderId}/documents`,
        );
        if (docRes.documents?.length) bundle.documents = docRes.documents;
      } catch {
        // 文档接口失败不阻塞详情主体
      }
    }
    ORDER_DETAIL_CACHE.set(orderId, bundle);
    const raw = ORDER_RAW_BY_ID.get(orderId);
    if (raw) syncOrderDocumentsInto(raw, lastCustomerIndex, bundle);
    return bundle;
  } catch {
    return null;
  }
}

/** 用缓存详情重建单笔订单视图对象（列表已有字段 + 详情字段合并） */
export function buildOrderWithDetail(orderId: string): TradeOrder | null {
  const raw = ORDER_RAW_BY_ID.get(orderId);
  if (!raw) return null;
  return mapOrder(
    raw,
    lastCustomerIndex,
    lastCurrentUserId,
    ORDER_DETAIL_CACHE.get(orderId),
  );
}

export async function loadTradeBoardFromApi(
  currentUserId: string | null,
  ownerScope: 'mine' | 'all' = 'mine',
): Promise<TradeBoardLoadResult> {
  // 负责人口径：业务岗默认只看自己的；职能岗（采购/单证/车间/财务）与 admin 看全部。
  // 后端按 users.data_scope 判定：业务岗传 all 会被降级回 mine。
  // 🔴 `voided=all`：后端默认隐藏作废单，页面要自己按「隐藏/含/只看」筛选，
  //    所以这里把作废行一并取回（否则选了「只看作废」也永远是空）。
  const q = `?owner=${ownerScope === 'all' ? 'all' : 'mine'}&voided=all`;
  try {
    const [custRes, inqRes, qtRes, smpRes, ordRes] = await Promise.all([
      api.get<{ customers?: Row[] }>('/api/business/crm/customers'),
      api.get<{ inquiries: Row[] }>(`/api/business/inquiries${q}`),
      api.get<{ quotations: Row[] }>(`/api/business/quotations${q}`),
      api.get<{ samples: Row[] }>('/api/business/samples'),
      api.get<{ orders: Row[] }>(`/api/business/orders${q}`),
    ]);
    const cust = new Map<string, CustomerLite>();
    for (const c of custRes.customers ?? []) {
      cust.set(str(c.id), {
        id: str(c.id),
        name: str(c.name),
        country: str(c.country) || str(c.region),
      });
    }

    const inquiries = (inqRes.inquiries ?? []).map((r) =>
      mapInquiry(r, cust, currentUserId),
    );
    const quotations = (qtRes.quotations ?? []).map((r) =>
      mapQuotation(r, cust, currentUserId),
    );
    const samples = (smpRes.samples ?? []).map((r) =>
      mapSample(r, cust, currentUserId),
    );
    const orderRows = ordRes.orders ?? [];

    // 索引原始行 + 客户 + 当前用户：按需加载（loadOrderDetailLazy → buildOrderWithDetail）
    // 依赖这三份数据重建详情视图
    lastCustomerIndex = cust;
    lastCurrentUserId = currentUserId;
    ORDER_RAW_BY_ID.clear();
    for (const r of orderRows) ORDER_RAW_BY_ID.set(str(r.id), r);
    // 每次刷新重建详情缓存，避免里程碑勾选/收款登记后读到旧详情
    ORDER_DETAIL_CACHE.clear();

    // 明细（里程碑/收款/出运/事件）按订单逐个取；首屏只预取最近
    // DETAIL_PREFETCH_LIMIT 单以控制请求量，其余订单在打开详情时按需加载
    const detailIds = orderRows
      .slice(0, detailPrefetchLimit)
      .map((r) => str(r.id));
    const details = new Map<string, OrderDetailBundle>();
    await Promise.all(
      detailIds.map(async (id) => {
        try {
          const d = await api.get<OrderDetailBundle>(
            `/api/business/orders/${id}`,
          );
          details.set(id, d);
          ORDER_DETAIL_CACHE.set(id, d);
        } catch {
          // 明细缺失时按列表字段展示，不阻塞整体
        }
      }),
    );
    const orders = orderRows.map((r) =>
      mapOrder(r, cust, currentUserId, details.get(str(r.id))),
    );

    // 单证来自订单明细（GET /orders/:id 的 documents）。原先这一块没有从接口取数，
    // 页面一直显示内置的虚构客户单证，与订单页其他 Tab 的客户对不上。
    const docRows: TradeDocumentRow[] = orderRows.flatMap((r) =>
      docRowsOfOrder(r, cust, details.get(str(r.id))),
    );

    spliceInPlace(TRADE_INQUIRIES, inquiries);
    spliceInPlace(TRADE_QUOTATIONS, quotations);
    spliceInPlace(TRADE_SAMPLES, samples);
    spliceInPlace(TRADE_ORDERS, orders);
    // 无条件替换：真实账号没有单证时必须清空示例单证，而不是继续展示虚构客户。
    spliceInPlace(TRADE_DOCUMENTS, docRows);
    return { source: 'real' };
  } catch (err) {
    const reason =
      err && typeof err === 'object' && 'message' in err
        ? String((err as { message: unknown }).message)
        : '真实接口不可用';
    return { source: 'demo', reason };
  }
}

// ---------------------------------------------------------------------------
// 真实模式写操作（前端预览模式不可调用成功）：里程碑勾选与收款登记。
// 后端：PATCH /api/business/orders/:id/milestones/:mid、
//       POST /api/business/receivables/:id/pay（默认登记全额）
// 调用方负责失败 toast 与成功后 reload（loadTradeBoardFromApi）。
// ---------------------------------------------------------------------------

export type MilestoneWriteStatus = 'pending' | 'done' | 'skipped';

export async function updateMilestoneStatus(
  orderId: string,
  milestoneId: string,
  status: MilestoneWriteStatus,
  note?: string,
): Promise<void> {
  await api.patch(`/api/business/orders/${orderId}/milestones/${milestoneId}`, {
    status,
    ...(note ? { note } : {}),
  });
}

export async function registerReceivablePayment(
  receivableId: string,
  amount?: number,
): Promise<void> {
  await api.post(
    `/api/business/receivables/${receivableId}/pay`,
    amount && amount > 0 ? { amount } : {},
  );
}

// ---------------------------------------------------------------------------
// 作废 / 撤销作废（2026-11-06 业务决定：只作废不删）
// 后端：POST /api/business/{inquiries|quotations|orders}/:id/void|unvoid
// 作废 = Odoo action_cancel + 保留单号；必须填原因（谁、何时、为什么都要能查）。
// ---------------------------------------------------------------------------

export type VoidDocKind = 'inquiries' | 'quotations' | 'orders';

export async function voidTradeDoc(
  kind: VoidDocKind,
  id: string,
  reason: string,
): Promise<{ status: string; warnings?: string[] }> {
  return api.post<{ status: string; warnings?: string[] }>(
    `/api/business/${kind}/${encodeURIComponent(id)}/void`,
    { reason },
    // Odoo action_cancel 可能触发重算，8s 默认超时偏紧
    30_000,
  );
}

export async function unvoidTradeDoc(
  kind: VoidDocKind,
  id: string,
): Promise<{ status: string; warnings?: string[] }> {
  return api.post<{ status: string; warnings?: string[] }>(
    `/api/business/${kind}/${encodeURIComponent(id)}/unvoid`,
    {},
    30_000,
  );
}

// ---------------------------------------------------------------------------
// 采购申请（订单确认自动生成 → 采购选供应商 → 推 Odoo RFQ）
// ---------------------------------------------------------------------------

export interface PurchaseRequestItem {
  name?: string;
  product_name?: string;
  qty?: number | string;
  price?: number;
  unit_price?: number;
}

export interface PurchaseRequestRow {
  id: string;
  order_id: string;
  order_no: string;
  seq: number;
  vendor_partner_id: string | null;
  currency: string;
  items: PurchaseRequestItem[];
  total_amount: number;
  status: string;
  po_id: string | null;
  po_name: string | null;
  requested_by: string | null;
  assigned_to: string | null;
  remark: string | null;
  created_at: string;
  updated_at: string;
}

export async function loadPurchaseRequests(): Promise<PurchaseRequestRow[]> {
  const res = await api.get<{ purchase_requests: PurchaseRequestRow[] }>(
    '/api/business/purchase-requests',
  );
  return res.purchase_requests ?? [];
}

export interface VendorRow {
  id: string;
  odoo_id: number;
  name: string;
  country: string;
  currency: string;
}

export async function loadVendors(q?: string): Promise<VendorRow[]> {
  const res = await api.get<{ vendors: VendorRow[] }>(
    `/api/business/vendors${q ? `?q=${encodeURIComponent(q)}` : ''}`,
  );
  return res.vendors ?? [];
}

export async function createRfqForPurchaseRequest(
  prId: string,
  vendorId: string,
): Promise<{ po: { id: string; name: string }; warnings?: string[] }> {
  return api.post<{ po: { id: string; name: string }; warnings?: string[] }>(
    `/api/business/purchase-requests/${encodeURIComponent(prId)}/rfq`,
    { vendor_id: vendorId },
    60_000,
  );
}

// 站内待办已并入待办中心（docs/201 §5）：采购申请待办读 /api/business/todos
// 并带 source_module=purchase 过滤，函数在 services/business-api.ts。

