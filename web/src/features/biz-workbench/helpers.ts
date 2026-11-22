import type {
  Collab,
  Customer,
  Order,
  QuoteLine,
  QuoteOption,
  ShipmentEvent,
  Todo,
  Tone,
  ViewProfile,
} from './types';

export function formatMoney(value: number, compact = false): string {
  if (compact && Math.abs(value) >= 10000) {
    return `¥${(value / 10000).toFixed(value % 10000 === 0 ? 0 : 1)}万`;
  }
  return `¥${Math.round(value).toLocaleString('zh-CN')}`;
}

export function formatNumber(value: number): string {
  return value.toLocaleString('zh-CN');
}

export function quoteTotal(option: QuoteOption, field: 'cost' | 'sell'): number {
  return option.lines.reduce((sum, line) => sum + line[field] * line.qty, 0);
}

export function lineTotal(line: QuoteLine, field: 'cost' | 'sell'): number {
  return line[field] * line.qty;
}

export function margin(option: QuoteOption): number {
  const sell = quoteTotal(option, 'sell');
  if (!sell) return 0;
  return (sell - quoteTotal(option, 'cost')) / sell;
}

export function initials(name: string): string {
  const chars = Array.from(name.trim());
  return chars.slice(-2).join('');
}

export function scopeLabel(scope: ViewProfile['scope']): string {
  if (scope === 'all') return '全公司';
  if (scope === 'team') return '本团队';
  return '仅本人';
}

export function visibleCustomers(
  view: ViewProfile,
  customers: Customer[],
): Customer[] {
  if (view.role === 'admin') return customers;
  if (view.role === 'sales') {
    return customers.filter((item) => item.ownerId === view.userId);
  }
  if (view.role === 'manager') {
    return customers.filter((item) => item.teamId === view.teamId);
  }
  if (view.role === 'procurement') {
    const allowed = new Set(['c1', 'c2', 'c3', 'c6']);
    return customers.filter((item) => allowed.has(item.id));
  }
  const orderCustomers = new Set(['c1', 'c2', 'c4', 'c6', 'c7', 'c8']);
  return customers.filter((item) => orderCustomers.has(item.id));
}

export function visibleOrders(view: ViewProfile, orders: Order[]): Order[] {
  if (view.role === 'admin' || view.role === 'procurement' || view.role === 'docs') {
    return orders;
  }
  if (view.role === 'manager') {
    return orders.filter((item) => item.teamId === view.teamId);
  }
  return orders.filter((item) => item.ownerId === view.userId);
}

export function visibleCollabs(view: ViewProfile, collabs: Collab[]): Collab[] {
  if (view.role === 'admin' || view.role === 'docs') return collabs;
  if (view.role === 'procurement') {
    return collabs.filter(
      (item) => item.assigneeId === view.userId || item.assigneeId === 'u9',
    );
  }
  if (view.role === 'manager') {
    return collabs.filter((item) => item.teamId === view.teamId);
  }
  return collabs.filter((item) => item.requesterId === view.userId);
}

export function visibleShipments(
  view: ViewProfile,
  shipments: ShipmentEvent[],
): ShipmentEvent[] {
  if (
    view.role === 'admin' ||
    view.role === 'procurement' ||
    view.role === 'docs'
  ) {
    return shipments;
  }
  if (view.role === 'manager') {
    return shipments.filter((item) => item.teamId === view.teamId);
  }
  return shipments.filter((item) => item.ownerId === view.userId);
}

export function visibleTodos(view: ViewProfile, todos: Todo[]): Todo[] {
  if (view.role === 'admin') return todos;
  if (view.role === 'manager') {
    return todos.filter(
      (item) => item.teamId === view.teamId || item.ownerId === view.userId,
    );
  }
  if (view.role === 'procurement') {
    return todos.filter((item) => item.ownerId === view.userId);
  }
  if (view.role === 'docs') {
    return todos.filter((item) => item.ownerId === view.userId);
  }
  return todos.filter((item) => item.ownerId === view.userId);
}

export function todoTone(todo: Todo): Tone {
  if (todo.status === 'done') return 'muted';
  if (todo.priority === 'high') return 'red';
  if (todo.kind === 'approval') return 'amber';
  if (todo.kind === 'notice') return 'blue';
  return 'green';
}

export function collabTone(status: Collab['status']): Tone {
  switch (status) {
    case '待采购响应':
      return 'amber';
    case '采购处理中':
      return 'blue';
    case '报价待确认':
      return 'amber';
    case '已采用':
    case '已完成':
      return 'green';
    case '已撤回':
      return 'muted';
    default:
      return 'muted';
  }
}

export function orderTone(status: Order['status']): Tone {
  switch (status) {
    case '待确认':
      return 'muted';
    case '生产中':
      return 'blue';
    case '待出库':
      return 'amber';
    case '已出库':
      return 'green';
    case '已完成':
      return 'green';
    default:
      return 'muted';
  }
}

export function shipTone(status: Order['shipStatus']): Tone {
  if (status === '出库异常') return 'red';
  if (status === '已出库') return 'green';
  if (status === '部分出库' || status === '待出库') return 'amber';
  return 'muted';
}

export function receivableTone(status: string): Tone {
  if (status === '已逾期') return 'red';
  if (status === '已回款') return 'green';
  if (status === '部分回款') return 'blue';
  return 'amber';
}

export function kindLabel(kind: Todo['kind']): string {
  switch (kind) {
    case 'approval':
      return '待审批';
    case 'notice':
      return '通知';
    case 'initiated':
      return '我发起';
    default:
      return '工作';
  }
}

export function roleLabel(role: ViewProfile['role']): string {
  switch (role) {
    case 'admin':
      return '业务管理员';
    case 'sales':
      return '销售';
    case 'manager':
      return '销售主管';
    case 'procurement':
      return '采购';
    case 'docs':
      return '单证';
    default:
      return '';
  }
}
