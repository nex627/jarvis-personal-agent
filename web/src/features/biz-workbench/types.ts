export type ModuleKey =
  | 'dashboard'
  | 'todo'
  | 'crm'
  | 'orders'
  | 'purchase'
  | 'growth'
  | 'finance';

export type ViewRole = 'admin' | 'sales' | 'manager' | 'procurement' | 'docs';

export type Scope = 'self' | 'team' | 'all';

export type Priority = 'high' | 'normal' | 'low';

export type TodoKind = 'work' | 'approval' | 'notice' | 'initiated';

export type TodoStatus = 'open' | 'pending' | 'done';

export type CollabStatus =
  | '待采购响应'
  | '采购处理中'
  | '报价待确认'
  | '已采用'
  | '已完成'
  | '已撤回';

export type Tone = 'green' | 'blue' | 'amber' | 'red' | 'muted' | 'purple';

export interface ViewProfile {
  role: ViewRole;
  userId: string;
  name: string;
  title: string;
  teamId: string;
  teamName: string;
  scope: Scope;
  canSeeCost: boolean;
  canManagePermissions: boolean;
}

export interface Team {
  id: string;
  name: string;
  managerId: string;
  managerName: string;
  memberIds: string[];
  focus: string;
}

export interface User {
  id: string;
  name: string;
  title: string;
  teamId: string;
  scope: Scope;
  canSeeCost: boolean;
  status: 'active' | 'invited' | 'disabled';
  lastActive: string;
  phone: string;
  email: string;
}

export interface Customer {
  id: string;
  name: string;
  shortName: string;
  country: string;
  region: string;
  industry: string;
  ownerId: string;
  ownerName: string;
  teamId: string;
  stage: string;
  intent: Priority;
  amount: number;
  nextFollow: string;
  lastContact: string;
  tags: string[];
  contactName: string;
  contactPhone: string;
  contactEmail: string;
  note: string;
  activities: Array<{ at: string; text: string }>;
}

export interface Todo {
  id: string;
  kind: TodoKind;
  title: string;
  summary: string;
  source: string;
  refNo: string;
  customer?: string;
  ownerId: string;
  ownerName: string;
  teamId: string;
  priority: Priority;
  due: string;
  status: TodoStatus;
  read: boolean;
  collabId?: string;
  orderId?: string;
  createdAt: string;
  timeline: Array<{ at: string; text: string }>;
}

export interface CollabItem {
  id: string;
  name: string;
  spec: string;
  qty: number;
  unit: string;
  targetPrice?: number;
  note?: string;
}

export interface QuoteLine {
  itemId: string;
  name: string;
  qty: number;
  cost: number;
  sell: number;
}

export interface QuoteOption {
  id: string;
  code: 'A' | 'B' | 'C';
  supplierCode: string;
  supplierName: string;
  leadTime: string;
  moq: string;
  validUntil: string;
  note: string;
  version: string;
  status: '推荐' | '备选' | '需复核';
  lines: QuoteLine[];
}

export interface Collab {
  id: string;
  no: string;
  customerId: string;
  customer: string;
  requesterId: string;
  requesterName: string;
  assigneeId: string;
  assigneeName: string;
  teamId: string;
  status: CollabStatus;
  priority: Priority;
  due: string;
  createdAt: string;
  items: CollabItem[];
  options: QuoteOption[];
  selectedOptionId?: string;
  versions: Array<{ version: string; at: string; by: string; reason: string }>;
  timeline: Array<{ at: string; actor: string; text: string; tone?: Tone }>;
}

export type OrderStatus = '待确认' | '生产中' | '待出库' | '已出库' | '已完成';

export type ShipStatus =
  | '未出库'
  | '部分出库'
  | '待出库'
  | '已出库'
  | '出库异常';

export interface Order {
  id: string;
  no: string;
  customerId: string;
  customer: string;
  ownerId: string;
  ownerName: string;
  teamId: string;
  amount: number;
  paidRatio: number;
  date: string;
  status: OrderStatus;
  shipStatus: ShipStatus;
  progress: number;
  plannedShip: string;
  tracking?: string;
  exception?: string;
  docsStatus: '未开始' | '制作中' | '已归档' | '待补充';
  items: number;
}

export interface ShipmentEvent {
  id: string;
  orderId: string;
  orderNo: string;
  customer: string;
  type: '发货通知' | '部分出库' | '已签收' | '异常提醒';
  at: string;
  text: string;
  read: boolean;
  tone: Tone;
  ownerId: string;
  teamId: string;
}

export interface PurchaseRequest {
  id: string;
  no: string;
  sourceNo: string;
  applicant: string;
  applicantId: string;
  amount: number;
  status: '待审批' | '采购中' | '已到货' | '部分到货';
  eta: string;
  createdAt: string;
}

export interface InventoryAlert {
  id: string;
  sku: string;
  name: string;
  stock: number;
  safety: number;
  unit: string;
  status: '低于安全库存' | '临期' | '待复检';
  warehouse: string;
}

export interface Supplier {
  id: string;
  name: string;
  category: string;
  onTime: number;
  quality: number;
  orders: number;
  status: '合作中' | '观察中' | '暂停';
}

export interface Campaign {
  id: string;
  name: string;
  channel: string;
  status: '进行中' | '已结束' | '待启动';
  budget: number;
  leads: number;
  conversion: number;
  roi: number;
  period: string;
}

export interface ChannelMetric {
  id: string;
  name: string;
  leads: number;
  deals: number;
  rate: number;
  trend: number;
}

export interface Receivable {
  id: string;
  no: string;
  orderNo: string;
  customer: string;
  ownerId: string;
  ownerName: string;
  teamId: string;
  amount: number;
  due: string;
  status: '待回款' | '部分回款' | '已逾期' | '已回款';
  daysLeft: number;
}

export interface Grant {
  id: string;
  userId: string;
  userName: string;
  target: string;
  reason: string;
  expires: string;
  status: '生效中' | '即将到期' | '已失效';
  grantedBy: string;
}

export interface AuditEvent {
  id: string;
  at: string;
  actor: string;
  action: string;
  object: string;
  result: '成功' | '已拒绝';
}
