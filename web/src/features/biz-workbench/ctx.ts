import type {
  Collab,
  Customer,
  ModuleKey,
  Order,
  ShipmentEvent,
  Todo,
  ViewProfile,
} from './types';

export interface WorkbenchCtx {
  view: ViewProfile;
  todos: Todo[];
  collabs: Collab[];
  orders: Order[];
  shipments: ShipmentEvent[];
  customers: Customer[];
  navigate: (module: ModuleKey, sub?: string) => void;
  openTodo: (id: string) => void;
  openCollab: (id: string) => void;
  openOrder: (id: string) => void;
  openSettings: (tab?: string) => void;
  openNewInquiry: (customerName?: string) => void;
  updateTodo: (id: string, patch: Partial<Todo>) => void;
  addTodo: (todo: Todo) => void;
  updateCollab: (id: string, updater: (collab: Collab) => Collab) => void;
  updateOrder: (id: string, patch: Partial<Order>) => void;
  markShipmentRead: (id: string) => void;
}
