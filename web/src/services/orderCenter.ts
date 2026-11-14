// 外贸订单中心数据服务 — 第一阶段为本地示例数据。
// 所有页面取数必须经过本文件，后续接入真实订单后端时只替换这里的实现，
// 页面与组件不感知数据来源；示例数据在界面上统一标注「前端预览数据」。

/** 当前数据是否为前端预览数据（接入真实后端后置为 false 并由接口返回） */
export const IS_PREVIEW_DATA = true;

/** 界面上统一展示的预览标注文案 */
export const PREVIEW_NOTE = '前端预览数据 · 暂未接入真实订单后端';

// ---------------------------------------------------------------------------
// 状态机（与后端规划一致，前端只展示、不提供任意改字符串的入口）
// ---------------------------------------------------------------------------

export type InquiryStatus =
  | '新建'
  | '已分配'
  | '跟进中'
  | '已报价'
  | '已转订单'
  | '已丢失';

export type QuotationStatus =
  | '草稿'
  | '待审批'
  | '已批准'
  | '已发送'
  | '已接受'
  | '已拒绝'
  | '已过期';

export type SampleStatus = '申请中' | '已寄出' | '已签收' | '已反馈' | '已转订单';

export type OrderStatus =
  | '草稿'
  | '待确认'
  | '待定金'
  | '履约中'
  | '待尾款'
  | '待出运'
  | '已出运'
  | '已完成'
  | '已取消';

/** 履约里程碑步骤（固定顺序） */
export const MILESTONE_STEPS = [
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
] as const;
export type MilestoneStep = (typeof MILESTONE_STEPS)[number];

export type MilestoneState = 'done' | 'active' | 'pending' | 'blocked';

// ---------------------------------------------------------------------------
// 实体类型（字段与后端规划表结构对齐，均为前端展示所需的最小子集）
// ---------------------------------------------------------------------------

export type Priority = '高' | '中' | '低';

export interface TradeInquiry {
  id: string;
  code: string;
  customer: string;
  country: string;
  /** 询盘来源：官网表单 / 展会 / 邮件开发 / B2B 平台 等 */
  source: string;
  product: string;
  quantity: string;
  targetPrice?: string;
  currency: string;
  /** 贸易条款：FOB / CIF / EXW 等 */
  tradeTerms: string;
  /** 客户要求交期 */
  deliveryDate: string;
  owner: string;
  priority: Priority;
  status: InquiryStatus;
  createdAt: string;
  lastActivity: string;
  note: string;
}

export interface TradeQuotation {
  id: string;
  code: string;
  /** 版本号，历史版本不可覆盖 */
  version: number;
  inquiryCode?: string;
  customer: string;
  country: string;
  currency: string;
  total: number;
  cost: number;
  /** 毛利率（%），示例数据预先算好 */
  marginPct: number;
  validUntil: string;
  paymentTerms: string;
  tradeTerms: string;
  owner: string;
  status: QuotationStatus;
  createdAt: string;
  note: string;
}

export interface TradeSample {
  id: string;
  code: string;
  inquiryCode?: string;
  customer: string;
  country: string;
  product: string;
  quantity: string;
  /** 快递公司与运单号 */
  courier?: string;
  trackingNo?: string;
  sentAt?: string;
  receivedAt?: string;
  /** 客户反馈摘要；已转订单的样品指向订单号 */
  feedback?: string;
  convertedOrder?: string;
  owner: string;
  status: SampleStatus;
  updatedAt: string;
}

export interface TradeOrderItem {
  product: string;
  quantity: string;
  unitPrice: number;
}

export interface TradeMilestone {
  step: MilestoneStep;
  state: MilestoneState;
  date?: string;
  note?: string;
}

export type DocumentType = '箱单' | '发票' | '提单' | '报关资料' | '原产地证';

export type DocumentStatus = '齐全' | '审核中' | '待补';

export interface TradeDocument {
  type: DocumentType;
  name: string;
  status: DocumentStatus;
  updatedAt?: string;
}

export interface OrderEvent {
  time: string;
  text: string;
  /** 事件来源，用于时间线图标区分 */
  kind: 'status' | 'money' | 'doc' | 'mail' | 'automation';
}

export interface TradeReceivable {
  /** 应收计划金额（币种见 currency） */
  planned: number;
  received: number;
  currency: string;
  dueDate: string;
  overdueDays?: number;
}

export interface TradeOrder {
  id: string;
  code: string;
  inquiryCode?: string;
  quotationCode?: string;
  customer: string;
  country: string;
  owner: string;
  status: OrderStatus;
  currency: string;
  total: number;
  items: TradeOrderItem[];
  createdAt: string;
  confirmedAt?: string;
  /** 预计出运 / 到货时间 */
  etd?: string;
  eta?: string;
  milestones: TradeMilestone[];
  documents: TradeDocument[];
  receivable: TradeReceivable;
  events: OrderEvent[];
  /** 关联客户（CRM 客户名）、自动化名称（接入后端后替换为对象 id 引用） */
  linkedCustomer: string;
  linkedAutomations: string[];
}

export interface OrderCenterData {
  inquiries: TradeInquiry[];
  quotations: TradeQuotation[];
  samples: TradeSample[];
  orders: TradeOrder[];
}

// ---------------------------------------------------------------------------
// 示例数据（前端预览）
// ---------------------------------------------------------------------------

const INQUIRIES: TradeInquiry[] = [
  {
    id: 'inq-1',
    code: 'IQ-260901',
    customer: 'NordPipe GmbH',
    country: '德国',
    source: '官网表单',
    product: 'DN150 工业球阀（带 CE 认证）',
    quantity: '800 台',
    targetPrice: '€46-50 / 台',
    currency: 'EUR',
    tradeTerms: 'CIF 汉堡',
    deliveryDate: '2026-11-15',
    owner: '李婷',
    priority: '高',
    status: '跟进中',
    createdAt: '2026-09-01',
    lastActivity: '09-15 14:20',
    note: '客户询问 CE 认证与汉堡港交期，已发送产品认证文件。',
  },
  {
    id: 'inq-2',
    code: 'IQ-260903',
    customer: 'Volga Industrial LLC',
    country: '俄罗斯',
    source: '邮件开发',
    product: '气动蝶阀 DN100',
    quantity: '1,200 台',
    currency: 'USD',
    tradeTerms: 'FOB 上海',
    deliveryDate: '2026-12-01',
    owner: '王磊',
    priority: '中',
    status: '已分配',
    createdAt: '2026-09-03',
    lastActivity: '09-14 09:40',
    note: '首轮开发邮件已打开 2 次，待首次报价。',
  },
  {
    id: 'inq-3',
    code: 'IQ-260905',
    customer: 'Atlas Flow Inc.',
    country: '美国',
    source: 'B2B 平台',
    product: '电动调节阀 DN80',
    quantity: '300 台',
    targetPrice: '$82-90 / 台',
    currency: 'USD',
    tradeTerms: 'FOB 宁波',
    deliveryDate: '2026-10-30',
    owner: '李婷',
    priority: '高',
    status: '已报价',
    createdAt: '2026-09-05',
    lastActivity: '09-15 17:05',
    note: '报价 QT-260901 已发送，客户点击了产品目录链接。',
  },
  {
    id: 'inq-4',
    code: 'IQ-260908',
    customer: 'Mekong Industrial',
    country: '越南',
    source: '展会',
    product: '手动闸阀 DN50-DN200',
    quantity: '2,000 台',
    currency: 'USD',
    tradeTerms: 'CIF 胡志明',
    deliveryDate: '2026-12-20',
    owner: '陈静',
    priority: '中',
    status: '跟进中',
    createdAt: '2026-09-08',
    lastActivity: '09-15 10:12',
    note: '展会名片已录入 CRM，等待样品确认后报价。',
  },
  {
    id: 'inq-5',
    code: 'IQ-260910',
    customer: 'Gulf Marine Supplies',
    country: '阿联酋',
    source: '官网表单',
    product: '船用蝶阀（船级社认证）',
    quantity: '450 台',
    targetPrice: '$120-135 / 台',
    currency: 'USD',
    tradeTerms: 'CIF 杰贝阿里',
    deliveryDate: '2027-01-15',
    owner: '王磊',
    priority: '高',
    status: '新建',
    createdAt: '2026-09-10',
    lastActivity: '09-10 16:45',
    note: '要求提供 ABS 船级社证书，待分配业务员。',
  },
  {
    id: 'inq-6',
    code: 'IQ-260812',
    customer: 'Alpina Build SA',
    country: '智利',
    source: 'B2B 平台',
    product: '建筑用铜阀门',
    quantity: '5,000 套',
    targetPrice: '$8.5-9.2 / 套',
    currency: 'USD',
    tradeTerms: 'FOB 上海',
    deliveryDate: '2026-11-30',
    owner: '陈静',
    priority: '低',
    status: '已丢失',
    createdAt: '2026-08-12',
    lastActivity: '09-06 11:30',
    note: '客户最终选择本地供应商（价格差 12%），半年后可再跟进。',
  },
  {
    id: 'inq-7',
    code: 'IQ-260620',
    customer: 'Kansai Trading Co.',
    country: '日本',
    source: '展会',
    product: '精密减压阀',
    quantity: '600 台',
    targetPrice: '¥9,800-10,500 / 台',
    currency: 'JPY',
    tradeTerms: 'CIF 大阪',
    deliveryDate: '2026-10-15',
    owner: '李婷',
    priority: '高',
    status: '已转订单',
    createdAt: '2026-06-20',
    lastActivity: '09-12 09:00',
    note: '经两轮报价与样品确认，已转为销售订单 SO-260104。',
  },
  {
    id: 'inq-8',
    code: 'IQ-260915',
    customer: 'Thames Industrial Ltd',
    country: '英国',
    source: '邮件开发',
    product: '不锈钢截止阀 DN65',
    quantity: '900 台',
    currency: 'GBP',
    tradeTerms: 'FOB 上海',
    deliveryDate: '2027-01-10',
    owner: '王磊',
    priority: '中',
    status: '跟进中',
    createdAt: '2026-09-15',
    lastActivity: '09-16 08:55',
    note: '客户索要 UKCA 认证说明，自动化已发送资料并建立跟进序列。',
  },
];

const QUOTATIONS: TradeQuotation[] = [
  {
    id: 'qt-1',
    code: 'QT-260901',
    version: 2,
    inquiryCode: 'IQ-260905',
    customer: 'Atlas Flow Inc.',
    country: '美国',
    currency: 'USD',
    total: 25800,
    cost: 19500,
    marginPct: 24.4,
    validUntil: '2026-09-30',
    paymentTerms: '30% 定金，发货前付清',
    tradeTerms: 'FOB 宁波',
    owner: '李婷',
    status: '已发送',
    createdAt: '2026-09-12',
    note: 'v2 按客户要求调整了包装方案，历史版本已归档。',
  },
  {
    id: 'qt-2',
    code: 'QT-260902',
    version: 1,
    inquiryCode: 'IQ-260901',
    customer: 'NordPipe GmbH',
    country: '德国',
    currency: 'EUR',
    total: 38400,
    cost: 29800,
    marginPct: 22.4,
    validUntil: '2026-10-05',
    paymentTerms: '即期信用证 L/C at sight',
    tradeTerms: 'CIF 汉堡',
    owner: '李婷',
    status: '待审批',
    createdAt: '2026-09-14',
    note: '毛利率 22.4% 低于团队 25% 基准，需主管审批。',
  },
  {
    id: 'qt-3',
    code: 'QT-260603',
    version: 3,
    inquiryCode: 'IQ-260620',
    customer: 'Kansai Trading Co.',
    country: '日本',
    currency: 'JPY',
    total: 6120000,
    cost: 4830000,
    marginPct: 21.1,
    validUntil: '2026-09-20',
    paymentTerms: 'T/T 50/50',
    tradeTerms: 'CIF 大阪',
    owner: '李婷',
    status: '已接受',
    createdAt: '2026-08-30',
    note: 'v3 为最终成交版本，已关联订单 SO-260104。',
  },
  {
    id: 'qt-4',
    code: 'QT-260715',
    version: 1,
    inquiryCode: 'IQ-260908',
    customer: 'Mekong Industrial',
    country: '越南',
    currency: 'USD',
    total: 14600,
    cost: 12100,
    marginPct: 17.1,
    validUntil: '2026-08-31',
    paymentTerms: '全额预付',
    tradeTerms: 'CIF 胡志明',
    owner: '陈静',
    status: '已过期',
    createdAt: '2026-08-15',
    note: '客户要求样品确认后再谈，报价已过期需重新出具。',
  },
  {
    id: 'qt-5',
    code: 'QT-260904',
    version: 1,
    customer: 'Gulf Marine Supplies',
    country: '阿联酋',
    currency: 'USD',
    total: 56700,
    cost: 44200,
    marginPct: 22.0,
    validUntil: '2026-10-10',
    paymentTerms: '30% 定金，见提单副本付尾款',
    tradeTerms: 'CIF 杰贝阿里',
    owner: '王磊',
    status: '草稿',
    createdAt: '2026-09-15',
    note: '待船级社证书确认后提交审批。',
  },
  {
    id: 'qt-6',
    code: 'QT-260702',
    version: 1,
    customer: 'Alpina Build SA',
    country: '智利',
    currency: 'USD',
    total: 43500,
    cost: 38900,
    marginPct: 10.6,
    validUntil: '2026-08-20',
    paymentTerms: '即期信用证',
    tradeTerms: 'FOB 上海',
    owner: '陈静',
    status: '已拒绝',
    createdAt: '2026-08-01',
    note: '客户反馈价格高于本地供应商 12%，关闭并转入低优先级。',
  },
];

const SAMPLES: TradeSample[] = [
  {
    id: 'sp-1',
    code: 'SP-260902',
    inquiryCode: 'IQ-260908',
    customer: 'Mekong Industrial',
    country: '越南',
    product: '手动闸阀 DN80 样品 ×2',
    quantity: '2 台',
    courier: 'DHL',
    trackingNo: 'JD014600003128',
    sentAt: '2026-09-09',
    status: '已寄出',
    owner: '陈静',
    updatedAt: '2026-09-09',
    feedback: undefined,
  },
  {
    id: 'sp-2',
    code: 'SP-260605',
    inquiryCode: 'IQ-260620',
    customer: 'Kansai Trading Co.',
    country: '日本',
    product: '精密减压阀样品 ×3',
    quantity: '3 台',
    courier: 'FedEx',
    trackingNo: '794658901234',
    sentAt: '2026-07-02',
    receivedAt: '2026-07-05',
    feedback: '客户测试通过，确认按 v3 报价下单。',
    convertedOrder: 'SO-260104',
    owner: '李婷',
    status: '已转订单',
    updatedAt: '2026-08-28',
  },
  {
    id: 'sp-3',
    code: 'SP-260901',
    inquiryCode: 'IQ-260901',
    customer: 'NordPipe GmbH',
    country: '德国',
    product: 'DN150 球阀样品 ×1',
    quantity: '1 台',
    courier: 'DHL',
    trackingNo: 'JD014600003092',
    sentAt: '2026-09-06',
    receivedAt: '2026-09-11',
    feedback: '客户已签收，正在安排压力测试，预计 9/20 前反馈。',
    owner: '李婷',
    status: '已签收',
    updatedAt: '2026-09-11',
  },
  {
    id: 'sp-4',
    code: 'SP-260712',
    customer: 'Thames Industrial Ltd',
    country: '英国',
    product: '不锈钢截止阀样品 ×2',
    quantity: '2 台',
    courier: 'UPS',
    trackingNo: '1Z999AA10123456784',
    sentAt: '2026-07-15',
    receivedAt: '2026-07-22',
    feedback: '首轮流道精度不满足要求，已安排改进版样品。',
    owner: '王磊',
    status: '已反馈',
    updatedAt: '2026-08-05',
  },
  {
    id: 'sp-5',
    code: 'SP-260916',
    inquiryCode: 'IQ-260905',
    customer: 'Gulf Marine Supplies',
    country: '阿联酋',
    product: '船用蝶阀样品 ×1',
    quantity: '1 台',
    owner: '王磊',
    status: '申请中',
    updatedAt: '2026-09-16',
    feedback: undefined,
  },
];

const fullMilestones = (
  doneCount: number,
  activeStep?: number,
  blockedStep?: number,
): TradeMilestone[] =>
  MILESTONE_STEPS.map((step, i) => {
    if (blockedStep === i) {
      return { step, state: 'blocked', note: '待人工确认' };
    }
    if (i < doneCount) return { step, state: 'done' };
    if (activeStep === i) return { step, state: 'active' };
    return { step, state: 'pending' };
  });

const ORDERS: TradeOrder[] = [
  {
    id: 'so-1',
    code: 'SO-260101',
    inquiryCode: 'IQ-260905',
    quotationCode: 'QT-260901',
    customer: 'Atlas Flow Inc.',
    country: '美国',
    owner: '李婷',
    status: '待定金',
    currency: 'USD',
    total: 25800,
    items: [
      { product: '电动调节阀 DN80', quantity: '300 台', unitPrice: 86 },
    ],
    createdAt: '2026-09-15',
    etd: '2026-11-10',
    eta: '2026-12-08',
    milestones: fullMilestones(0, 1),
    documents: [
      { type: '发票', name: 'INV-SO-260101.pdf', status: '审核中', updatedAt: '09-15' },
      { type: '箱单', name: '待合同确认后制作', status: '待补' },
      { type: '报关资料', name: '待补', status: '待补' },
    ],
    receivable: { planned: 25800, received: 0, currency: 'USD', dueDate: '2026-09-25' },
    events: [
      { time: '09-15 16:40', text: '订单创建，关联报价 QT-260901 v2', kind: 'status' },
      { time: '09-15 16:41', text: '生成收款计划：定金 30%（$7,740）', kind: 'money' },
      { time: '09-15 16:42', text: '发票初稿已提交审核', kind: 'doc' },
      { time: '09-16 08:30', text: '自动化「询盘转订单提醒」已通知李婷跟进定金', kind: 'automation' },
    ],
    linkedCustomer: 'Atlas Flow Inc.',
    linkedAutomations: ['询盘转订单提醒', '报价跟进业务'],
  },
  {
    id: 'so-2',
    code: 'SO-260102',
    customer: 'Volga Industrial LLC',
    country: '俄罗斯',
    owner: '王磊',
    status: '待确认',
    currency: 'USD',
    total: 43800,
    items: [{ product: '气动蝶阀 DN100', quantity: '1,200 台', unitPrice: 36.5 }],
    createdAt: '2026-09-13',
    etd: '2026-12-05',
    milestones: fullMilestones(0, 0),
    documents: [
      { type: '发票', name: '待确认后制作', status: '待补' },
      { type: '箱单', name: '待补', status: '待补' },
    ],
    receivable: { planned: 43800, received: 0, currency: 'USD', dueDate: '2026-10-13' },
    events: [
      { time: '09-13 11:20', text: '订单创建（客户 PI 回签中）', kind: 'status' },
      { time: '09-14 09:00', text: '自动化「订单节点提醒」开始跟踪确认节点', kind: 'automation' },
    ],
    linkedCustomer: 'Volga Industrial LLC',
    linkedAutomations: ['俄罗斯公海客户开发', '订单节点提醒'],
  },
  {
    id: 'so-3',
    code: 'SO-260103',
    customer: 'NordPipe GmbH',
    country: '德国',
    owner: '李婷',
    status: '履约中',
    currency: 'EUR',
    total: 38400,
    items: [{ product: 'DN150 工业球阀（带 CE 认证）', quantity: '800 台', unitPrice: 48 }],
    createdAt: '2026-09-10',
    confirmedAt: '2026-09-12',
    etd: '2026-11-20',
    eta: '2026-12-18',
    milestones: fullMilestones(3, 3),
    documents: [
      { type: '发票', name: 'INV-SO-260103.pdf', status: '齐全', updatedAt: '09-12' },
      { type: '箱单', name: '待生产完成后制作', status: '待补' },
      { type: '原产地证', name: 'FORM A 申请中', status: '审核中' },
    ],
    receivable: { planned: 38400, received: 11520, currency: 'EUR', dueDate: '2026-12-18' },
    events: [
      { time: '09-10 15:00', text: '订单创建', kind: 'status' },
      { time: '09-12 10:05', text: '客户回签合同，订单确认', kind: 'status' },
      { time: '09-12 10:06', text: '收到定金 €11,520（30%）', kind: 'money' },
      { time: '09-13 09:30', text: '原材料备料完成，进入生产排期', kind: 'status' },
    ],
    linkedCustomer: 'NordPipe GmbH',
    linkedAutomations: ['订单节点提醒', '欧洲A级客户首轮开发'],
  },
  {
    id: 'so-4',
    code: 'SO-260104',
    inquiryCode: 'IQ-260620',
    quotationCode: 'QT-260603',
    customer: 'Kansai Trading Co.',
    country: '日本',
    owner: '李婷',
    status: '待出运',
    currency: 'JPY',
    total: 6120000,
    items: [{ product: '精密减压阀', quantity: '600 台', unitPrice: 10200 }],
    createdAt: '2026-08-28',
    confirmedAt: '2026-08-30',
    etd: '2026-09-18',
    eta: '2026-09-28',
    milestones: fullMilestones(6, 6),
    documents: [
      { type: '发票', name: 'INV-SO-260104.pdf', status: '齐全', updatedAt: '09-14' },
      { type: '箱单', name: 'PL-SO-260104.pdf', status: '齐全', updatedAt: '09-14' },
      { type: '报关资料', name: '海关申报草稿待复核', status: '审核中', updatedAt: '09-15' },
      { type: '提单', name: '待订舱确认后出具', status: '待补' },
    ],
    receivable: { planned: 6120000, received: 3060000, currency: 'JPY', dueDate: '2026-09-28' },
    events: [
      { time: '08-28 14:10', text: '订单创建，关联报价 QT-260603 v3 与样品 SP-260605', kind: 'status' },
      { time: '08-30 09:15', text: '收到定金 ¥3,060,000（50%）', kind: 'money' },
      { time: '09-12 17:00', text: '质检完成，合格率 100%', kind: 'status' },
      { time: '09-15 10:30', text: '订舱申请已提交（CIF 大阪）', kind: 'status' },
      { time: '09-16 07:45', text: '自动化「订单节点提醒」：报关资料待复核', kind: 'automation' },
    ],
    linkedCustomer: 'Kansai Trading Co.',
    linkedAutomations: ['订单节点提醒'],
  },
  {
    id: 'so-5',
    code: 'SO-260088',
    customer: 'Mekong Industrial',
    country: '越南',
    owner: '陈静',
    status: '待尾款',
    currency: 'USD',
    total: 9600,
    items: [{ product: '手动闸阀 DN65', quantity: '400 台', unitPrice: 24 }],
    createdAt: '2026-08-05',
    confirmedAt: '2026-08-07',
    etd: '2026-09-08',
    eta: '2026-09-20',
    milestones: [
      ...fullMilestones(8),
      { step: '出运', state: 'done', date: '09-08' },
      { step: '签收', state: 'active', note: '货已到港，待客户付尾款后放单' },
    ],
    documents: [
      { type: '发票', name: 'INV-SO-260088.pdf', status: '齐全', updatedAt: '09-08' },
      { type: '箱单', name: 'PL-SO-260088.pdf', status: '齐全', updatedAt: '09-08' },
      { type: '提单', name: 'BL-SO-260088.pdf（电放）', status: '齐全', updatedAt: '09-09' },
    ],
    receivable: {
      planned: 9600,
      received: 4800,
      currency: 'USD',
      dueDate: '2026-09-12',
      overdueDays: 4,
    },
    events: [
      { time: '09-08 13:00', text: '货物出运（CIF 胡志明）', kind: 'status' },
      { time: '09-12 00:00', text: '尾款 $4,800 逾期 4 天，自动化已发送提醒', kind: 'money' },
      { time: '09-16 08:00', text: '自动化「回款提醒」升级通知主管', kind: 'automation' },
    ],
    linkedCustomer: 'Mekong Industrial',
    linkedAutomations: ['回款提醒', '订单节点提醒'],
  },
  {
    id: 'so-6',
    code: 'SO-260076',
    customer: 'Gulf Marine Supplies',
    country: '阿联酋',
    owner: '王磊',
    status: '已出运',
    currency: 'USD',
    total: 32400,
    items: [{ product: '船用蝶阀 DN200', quantity: '180 台', unitPrice: 180 }],
    createdAt: '2026-07-22',
    confirmedAt: '2026-07-25',
    etd: '2026-09-02',
    eta: '2026-09-14',
    milestones: [
      ...fullMilestones(8),
      { step: '出运', state: 'done', date: '09-02' },
      { step: '签收', state: 'blocked', note: '目的港清关文件待客户补充' },
    ],
    documents: [
      { type: '发票', name: 'INV-SO-260076.pdf', status: '齐全', updatedAt: '09-02' },
      { type: '箱单', name: 'PL-SO-260076.pdf', status: '齐全', updatedAt: '09-02' },
      { type: '提单', name: 'BL-SO-260076.pdf', status: '齐全', updatedAt: '09-03' },
      { type: '原产地证', name: 'CCPIT 认证办理中', status: '审核中' },
    ],
    receivable: { planned: 32400, received: 9720, currency: 'USD', dueDate: '2026-09-20' },
    events: [
      { time: '09-02 16:20', text: '货物出运（CIF 杰贝阿里）', kind: 'status' },
      { time: '09-14 09:50', text: '货已到港，清关受阻：缺原产地证', kind: 'doc' },
      { time: '09-14 09:51', text: '自动化「异常订单预警」已创建待办并通知王磊', kind: 'automation' },
    ],
    linkedCustomer: 'Gulf Marine Supplies',
    linkedAutomations: ['异常订单预警', '回款提醒'],
  },
  {
    id: 'so-7',
    code: 'SO-260051',
    customer: 'Thames Industrial Ltd',
    country: '英国',
    owner: '王磊',
    status: '已完成',
    currency: 'GBP',
    total: 12750,
    items: [{ product: '不锈钢截止阀 DN65（改进版）', quantity: '850 台', unitPrice: 15 }],
    createdAt: '2026-06-30',
    confirmedAt: '2026-07-02',
    etd: '2026-08-10',
    eta: '2026-08-25',
    milestones: [
      ...fullMilestones(8),
      { step: '出运', state: 'done', date: '08-10' },
      { step: '签收', state: 'done', date: '08-25' },
    ],
    documents: [
      { type: '发票', name: 'INV-SO-260051.pdf', status: '齐全', updatedAt: '08-10' },
      { type: '箱单', name: 'PL-SO-260051.pdf', status: '齐全', updatedAt: '08-10' },
      { type: '提单', name: 'BL-SO-260051.pdf', status: '齐全', updatedAt: '08-11' },
      { type: '报关资料', name: 'DECL-SO-260051.pdf', status: '齐全', updatedAt: '08-09' },
    ],
    receivable: { planned: 12750, received: 12750, currency: 'GBP', dueDate: '2026-08-30' },
    events: [
      { time: '08-25 11:00', text: '客户签收确认', kind: 'status' },
      { time: '08-29 10:00', text: '尾款 £7,650 到账，订单结清', kind: 'money' },
      { time: '08-29 10:01', text: '订单完成，自动化「客户满意度回访」已排期', kind: 'automation' },
    ],
    linkedCustomer: 'Thames Industrial Ltd',
    linkedAutomations: ['客户满意度回访'],
  },
  {
    id: 'so-8',
    code: 'SO-260099',
    customer: 'Alpina Build SA',
    country: '智利',
    owner: '陈静',
    status: '已取消',
    currency: 'USD',
    total: 21000,
    items: [{ product: '建筑用铜阀门 DN25', quantity: '2,500 套', unitPrice: 8.4 }],
    createdAt: '2026-08-20',
    milestones: fullMilestones(1, undefined, 1),
    documents: [{ type: '发票', name: '已作废', status: '待补' }],
    receivable: { planned: 0, received: 0, currency: 'USD', dueDate: '-' },
    events: [
      { time: '08-24 15:30', text: '客户取消订单（定金未付，无资金损失）', kind: 'status' },
      { time: '08-24 15:31', text: '自动化「异常订单预警」已归档该订单', kind: 'automation' },
    ],
    linkedCustomer: 'Alpina Build SA',
    linkedAutomations: ['异常订单预警'],
  },
];

// ---------------------------------------------------------------------------
// 取数接口（当前返回示例数据；接入后端时替换为 api client 调用）
// ---------------------------------------------------------------------------

/** 一次性取齐订单中心全部视图数据，保证跨视图数字一致 */
export async function fetchOrderCenterData(): Promise<OrderCenterData> {
  return {
    inquiries: INQUIRIES,
    quotations: QUOTATIONS,
    samples: SAMPLES,
    orders: ORDERS,
  };
}

// ---------------------------------------------------------------------------
// 展示工具（金额与状态口径全站统一）
// ---------------------------------------------------------------------------

const currencyLocales: Record<string, string> = {
  USD: 'en-US',
  EUR: 'de-DE',
  GBP: 'en-GB',
  JPY: 'ja-JP',
};

/** 金额格式化：按币种使用本地化千分位，金额统一展示口径 */
export function fmtMoney(amount: number, currency: string): string {
  try {
    return new Intl.NumberFormat(currencyLocales[currency] ?? 'en-US', {
      style: 'currency',
      currency,
      maximumFractionDigits: currency === 'JPY' ? 0 : 0,
    }).format(amount);
  } catch {
    return `${amount.toLocaleString('en-US')} ${currency}`;
  }
}
