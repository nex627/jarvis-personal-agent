import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import {
  Bell,
  CheckSquare,
  ChevronDown,
  CornerDownLeft,
  LayoutDashboard,
  LogOut,
  Megaphone,
  Menu,
  PackageCheck,
  Search,
  Settings,
  ShieldCheck,
  ShoppingCart,
  UserRound,
  UsersRound,
  Wallet,
} from 'lucide-react';
import type {
  Collab,
  ModuleKey,
  Order,
  Todo,
  ViewRole,
} from '../features/biz-workbench/types';
import type { WorkbenchCtx } from '../features/biz-workbench/ctx';
import {
  formatMoney,
  visibleCollabs,
  visibleCustomers,
  visibleOrders,
  visibleShipments,
  visibleTodos,
} from '../features/biz-workbench/helpers';
import {
  COLLABS,
  CUSTOMERS,
  ORDERS,
  SHIPMENTS,
  TODOS,
  VIEW_PROFILES,
  todayLabel,
} from '../features/biz-workbench/data';
import {
  Avatar,
  Drawer,
  EmptyState,
  IconButton,
  Modal,
  Pill,
} from '../features/biz-workbench/ui';
import { DashboardModule } from '../features/biz-workbench/modules/DashboardModule';
import { TodoModule, type TodoTab } from '../features/biz-workbench/modules/TodoModule';
import { TodoDrawer } from '../features/biz-workbench/modules/TodoDrawer';
import { CustomersModule } from '../features/biz-workbench/modules/CustomersModule';
import { OrdersModule, OrderDrawer } from '../features/biz-workbench/modules/OrdersModule';
import { PurchaseModule } from '../features/biz-workbench/modules/PurchaseModule';
import { GrowthModule } from '../features/biz-workbench/modules/GrowthModule';
import { FinanceModule } from '../features/biz-workbench/modules/FinanceModule';
import {
  SettingsModule,
  type SettingsTab,
} from '../features/biz-workbench/modules/SettingsModule';
import { NewInquiryModal } from '../features/biz-workbench/modules/NewInquiryModal';
import { CollabDetail } from '../features/biz-workbench/modules/CollabDetail';
import '../features/biz-workbench/biz-workbench.css';

const MODULES: Array<{
  key: ModuleKey;
  label: string;
  icon: typeof LayoutDashboard;
}> = [
  { key: 'dashboard', label: '经营看板', icon: LayoutDashboard },
  { key: 'todo', label: '待办中心', icon: CheckSquare },
  { key: 'crm', label: '客户与商机', icon: UsersRound },
  { key: 'orders', label: '订单与交付', icon: PackageCheck },
  { key: 'purchase', label: '采购与库存', icon: ShoppingCart },
  { key: 'growth', label: '营销增长', icon: Megaphone },
  { key: 'finance', label: '财务', icon: Wallet },
];

const ROLE_OPTIONS: Array<{ role: ViewRole; label: string }> = [
  { role: 'admin', label: '管理员 · 张萌' },
  { role: 'sales', label: '销售 · 李哲' },
  { role: 'manager', label: '销售主管 · 王敏' },
  { role: 'procurement', label: '采购 · 陈涛' },
  { role: 'docs', label: '单证 · 周颖' },
];

const DEFAULT_SUB: Record<ModuleKey, string> = {
  dashboard: '',
  todo: '',
  crm: 'list',
  orders: 'list',
  purchase: 'requests',
  growth: 'campaigns',
  finance: 'receivables',
};

const SUB_LABELS: Record<ModuleKey, Record<string, string>> = {
  dashboard: { '': '经营概览' },
  todo: { '': '统一待办' },
  crm: { list: '客户列表', pipeline: '商机管道', scope: '数据范围' },
  orders: {
    list: '订单列表',
    collab: '询价协作',
    shipment: '出库与物流',
    docs: '单证资料',
  },
  purchase: { requests: '采购申请', suppliers: '供应商', inventory: '库存预警' },
  growth: { campaigns: '营销活动', channels: '渠道分析' },
  finance: { receivables: '应收台账', cashflow: '回款分析', margin: '毛利分析' },
};

const ROLE_DESCRIPTION: Record<ViewRole, string> = {
  admin: '全公司数据 · 成本层可见 · 权限可维护',
  sales: '仅本人客户与订单 · 成本与供应商硬隐藏',
  manager: '本团队数据 · 成本与供应商硬隐藏',
  procurement: '询价、供应商与成本层 · 客户联系方式脱敏',
  docs: '订单、出库与单证 · 客户联系方式与成本隐藏',
};

export function BizWorkbenchPage() {
  const navigate = useNavigate();
  const [viewRole, setViewRole] = useState<ViewRole>('admin');
  const view = VIEW_PROFILES[viewRole];

  const [module, setModule] = useState<ModuleKey>('dashboard');
  const [subs, setSubs] = useState<Record<ModuleKey, string>>(DEFAULT_SUB);
  const [todoTab, setTodoTab] = useState<TodoTab>('all');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('account');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  const [todos, setTodos] = useState<Todo[]>(TODOS);
  const [collabs, setCollabs] = useState<Collab[]>(COLLABS);
  const [orders, setOrders] = useState(ORDERS);
  const [shipments, setShipments] = useState(SHIPMENTS);

  const [openTodoId, setOpenTodoId] = useState<string | null>(null);
  const [openCollabId, setOpenCollabId] = useState<string | null>(null);
  const [openOrderId, setOpenOrderId] = useState<string | null>(null);
  const [newInquiry, setNewInquiry] = useState<{ customer?: string } | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [notificationsOpen, setNotificationsOpen] = useState(false);

  const contentRef = useRef<HTMLDivElement>(null);

  const scopedTodos = useMemo(() => visibleTodos(view, todos), [todos, view]);
  const scopedCollabs = useMemo(() => visibleCollabs(view, collabs), [collabs, view]);
  const scopedOrders = useMemo(() => visibleOrders(view, orders), [orders, view]);
  const scopedShipments = useMemo(
    () => visibleShipments(view, shipments),
    [shipments, view],
  );
  const scopedCustomers = useMemo(
    () => visibleCustomers(view, CUSTOMERS),
    [view],
  );

  const sub = subs[module];
  const currentPageTitle = settingsOpen
    ? '设置'
    : openCollabId
      ? '询价详情'
      : SUB_LABELS[module][sub] ?? MODULES.find((item) => item.key === module)?.label;

  const closeOverlays = () => {
    setOpenTodoId(null);
    setOpenCollabId(null);
    setOpenOrderId(null);
    setNewInquiry(null);
    setSearchOpen(false);
    setNotificationsOpen(false);
  };

  const navigateTo = (nextModule: ModuleKey, nextSub?: string) => {
    closeOverlays();
    setSettingsOpen(false);
    setModule(nextModule);
    if (nextSub !== undefined) {
      setSubs((prev) => ({ ...prev, [nextModule]: nextSub }));
    }
    setMobileNavOpen(false);
  };

  const openSettings = (tab?: string) => {
    closeOverlays();
    setSettingsOpen(true);
    setSettingsTab(
      tab === 'notifications' || tab === 'permissions' ? tab : 'account',
    );
    setMobileNavOpen(false);
  };

  const openTodo = (id: string) => {
    setNotificationsOpen(false);
    setOpenTodoId(id);
  };

  const openCollab = (id: string) => {
    closeOverlays();
    setOpenCollabId(id);
  };

  const openOrder = (id: string) => {
    setOpenOrderId(id);
  };

  const updateTodo = (id: string, patch: Partial<Todo>) => {
    setTodos((list) =>
      list.map((item) => (item.id === id ? { ...item, ...patch } : item)),
    );
  };

  const addTodo = (todo: Todo) => {
    setTodos((list) => [todo, ...list]);
  };

  const updateCollab = (id: string, updater: (collab: Collab) => Collab) => {
    setCollabs((list) =>
      list.map((item) => (item.id === id ? updater(item) : item)),
    );
  };

  const updateOrder = (id: string, patch: Partial<Order>) => {
    setOrders((list) =>
      list.map((item) => (item.id === id ? { ...item, ...patch } : item)),
    );
  };

  const markShipmentRead = (id: string) => {
    setShipments((list) =>
      list.map((item) => (item.id === id ? { ...item, read: true } : item)),
    );
  };

  const createInquiry = (collab: Collab) => {
    setCollabs((list) => [collab, ...list]);
    const assigneeTodo: Todo = {
      id: `td-collab-${collab.id}`,
      kind: 'work',
      title: `响应 ${collab.customer} 的询价`,
      summary: `${collab.requesterName} 提交 ${collab.items.length} 项明细，请在 ${collab.due} 前完成比价与报价。`,
      source: '询价协作',
      refNo: collab.no,
      customer: collab.customer,
      ownerId: collab.assigneeId,
      ownerName: collab.assigneeName,
      teamId: 't3',
      priority: 'high',
      due: collab.due,
      status: 'open',
      read: false,
      collabId: collab.id,
      createdAt: '刚刚',
      timeline: [
        { at: '刚刚', text: `${collab.requesterName} 提交询价，系统派发采购任务。` },
      ],
    };
    const initiatedTodo: Todo = {
      id: `td-init-${collab.id}`,
      kind: 'initiated',
      title: `询价 ${collab.no} 等待采购响应`,
      summary: `已提交 ${collab.items.length} 项明细给 ${collab.assigneeName}，报价返回后会收到确认通知。`,
      source: '询价协作',
      refNo: collab.no,
      customer: collab.customer,
      ownerId: collab.requesterId,
      ownerName: collab.requesterName,
      teamId: collab.teamId,
      priority: collab.priority,
      due: collab.due,
      status: 'open',
      read: true,
      collabId: collab.id,
      createdAt: '刚刚',
      timeline: [{ at: '刚刚', text: '询价已提交，等待采购响应。' }],
    };
    setTodos((list) => [assigneeTodo, initiatedTodo, ...list]);
    setNewInquiry(null);
    navigateTo('orders', 'collab');
    toast.success('询价已提交', {
      description: `${collab.no} · 已通知 ${collab.assigneeName}，报价返回后提醒发起人。`,
    });
  };

  const changeView = (role: ViewRole) => {
    setViewRole(role);
    setTodoTab(role === 'admin' ? 'all' : role === 'manager' ? 'team' : 'work');
    closeOverlays();
    setSettingsOpen(false);
    setSettingsTab('account');
    toast(`已切换为「${ROLE_OPTIONS.find((item) => item.role === role)?.label}」`, {
      description: ROLE_DESCRIPTION[role],
    });
  };

  const ctx: WorkbenchCtx = {
    view,
    todos: scopedTodos,
    collabs: scopedCollabs,
    orders: scopedOrders,
    shipments: scopedShipments,
    customers: scopedCustomers,
    navigate: navigateTo,
    openTodo,
    openCollab,
    openOrder,
    openSettings,
    openNewInquiry: (customer?: string) => setNewInquiry({ customer }),
    updateTodo,
    addTodo,
    updateCollab,
    updateOrder,
    markShipmentRead,
  };

  const openTodoItem = scopedTodos.find((item) => item.id === openTodoId) ?? null;
  const openCollabItem =
    scopedCollabs.find((item) => item.id === openCollabId) ?? null;
  const openOrderItem = scopedOrders.find((item) => item.id === openOrderId) ?? null;

  const myOpenTodos = scopedTodos.filter(
    (item) => item.status !== 'done' && item.ownerId === view.userId,
  ).length;
  const activeCollabs = scopedCollabs.filter(
    (item) =>
      item.status !== '已完成' && item.status !== '已撤回' && item.status !== '已采用',
  ).length;
  const exceptions = scopedOrders.filter(
    (item) => item.shipStatus === '出库异常',
  ).length;
  const pendingDocs = scopedOrders.filter(
    (item) => item.docsStatus === '待补充' || item.docsStatus === '制作中',
  ).length;
  const overdueAr = scopedOrders.filter(
    (item) => item.paidRatio < 1 && item.status === '已完成',
  ).length;

  const unread = scopedTodos.filter(
    (item) => !item.read && item.status !== 'done' && item.ownerId === view.userId,
  );

  const subnav = useMemo(() => {
    if (settingsOpen) {
      const items = [
        { key: 'account', label: '账户与数据范围', count: 0, locked: false },
        { key: 'notifications', label: '通知偏好', count: 0, locked: false },
      ];
      if (view.canManagePermissions) {
        items.push({ key: 'permissions', label: '权限与成员', count: 0, locked: false });
      }
      return items.map((item) => ({
        ...item,
        active: settingsTab === item.key,
      }));
    }
    const defs: Record<ModuleKey, Array<{ key: string; label: string; count?: number; locked?: boolean }>> = {
      dashboard: [],
      todo: [],
      crm: [
        { key: 'list', label: '客户列表' },
        { key: 'pipeline', label: '商机管道' },
        { key: 'scope', label: '数据范围' },
      ],
      orders: [
        { key: 'list', label: '订单列表' },
        { key: 'collab', label: '询价协作', count: activeCollabs },
        { key: 'shipment', label: '出库与物流', count: exceptions },
        { key: 'docs', label: '单证资料', count: pendingDocs },
      ],
      purchase: [
        { key: 'requests', label: '采购申请' },
        { key: 'suppliers', label: '供应商', locked: !view.canSeeCost },
        { key: 'inventory', label: '库存预警' },
      ],
      growth: [
        { key: 'campaigns', label: '营销活动' },
        { key: 'channels', label: '渠道分析' },
      ],
      finance: [
        { key: 'receivables', label: '应收台账', count: overdueAr },
        { key: 'cashflow', label: '回款分析' },
        { key: 'margin', label: '毛利分析', locked: view.role !== 'admin' },
      ],
    };
    return defs[module].map((item) => ({
      ...item,
      active: sub === item.key,
    }));
  }, [
    activeCollabs,
    exceptions,
    module,
    overdueAr,
    pendingDocs,
    settingsOpen,
    settingsTab,
    sub,
    view.canManagePermissions,
    view.canSeeCost,
    view.role,
  ]);

  useEffect(() => {
    contentRef.current?.scrollTo({ top: 0 });
  }, [module, sub, settingsOpen, settingsTab, openCollabId]);

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setSearchOpen(true);
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);

  const goToSub = (key: string) => {
    if (settingsOpen) {
      setSettingsTab(key as SettingsTab);
      return;
    }
    setSubs((prev) => ({ ...prev, [module]: key }));
    setOpenCollabId(null);
  };

  return (
    <div className="bw-app">
      <aside className={`bw-sidebar ${mobileNavOpen ? 'bw-open' : ''}`}>
        <div className="bw-brand">
          <span className="bw-brand-mark">三</span>
          <div className="bw-brand-text">
            <strong>三施智造</strong>
            <span>业务经营工作台</span>
          </div>
        </div>

        <nav className="bw-nav" aria-label="业务模块">
          <div className="bw-nav-label">经营工作区</div>
          {MODULES.map((item) => {
            const Icon = item.icon;
            const badge =
              item.key === 'todo'
                ? myOpenTodos
                : item.key === 'orders'
                  ? activeCollabs
                  : item.key === 'finance'
                    ? overdueAr
                    : 0;
            return (
              <button
                type="button"
                key={item.key}
                className={`bw-nav-item ${
                  !settingsOpen && module === item.key ? 'bw-active' : ''
                }`}
                onClick={() => navigateTo(item.key)}
              >
                <Icon size={16} />
                <span>{item.label}</span>
                {badge ? <em>{badge}</em> : null}
              </button>
            );
          })}
        </nav>

        <div className="bw-sidebar-foot">
          <button
            type="button"
            className={`bw-side-settings ${settingsOpen ? 'bw-active' : ''}`}
            onClick={() =>
              openSettings(view.canManagePermissions ? 'permissions' : 'account')
            }
          >
            <Settings size={14} />
            <span>设置与权限</span>
            <em>
              {view.canManagePermissions ? '集中配置' : '我的范围'}
            </em>
          </button>
          <div className="bw-side-account">
            <Avatar name={view.name} size={30} />
            <div className="bw-side-account-text">
              <strong>{view.name}</strong>
              <span>
                {view.title} · {view.teamName}
              </span>
            </div>
            <button
              type="button"
              className="bw-side-account-btn"
              aria-label="返回主应用"
              title="返回主应用"
              onClick={() => navigate('/chat')}
            >
              <LogOut size={14} />
            </button>
          </div>
          <div className="bw-side-help">
            <ShieldCheck size={11} />
            业务数据按角色与团队范围展示
          </div>
        </div>
      </aside>

      {mobileNavOpen ? (
        <button
          type="button"
          className="bw-sidebar-scrim"
          aria-label="关闭导航"
          onClick={() => setMobileNavOpen(false)}
        />
      ) : null}

      <div className="bw-workspace">
        <header className="bw-topbar">
          <IconButton
            label="打开导航"
            className="bw-menu-btn"
            onClick={() => setMobileNavOpen(true)}
          >
            <Menu size={18} />
          </IconButton>
          <div className="bw-topbar-title">
            <strong>{currentPageTitle}</strong>
            <span>{todayLabel}</span>
          </div>
          <div className="bw-topnav">
            {subnav.map((item) => (
              <button
                type="button"
                key={item.key}
                className={item.active ? 'bw-active' : ''}
                onClick={() => goToSub(item.key)}
              >
                {item.label}
                {item.count ? (
                  <span className="bw-topnav-badge">{item.count}</span>
                ) : null}
                {item.locked ? (
                  <ShieldCheck size={10} style={{ marginLeft: 4, opacity: 0.55 }} />
                ) : null}
              </button>
            ))}
          </div>
          <div className="bw-topbar-actions">
            <IconButton
              label="搜索（⌘K）"
              onClick={() => setSearchOpen(true)}
            >
              <Search size={16} />
            </IconButton>
            <IconButton
              label="通知"
              onClick={() => setNotificationsOpen(true)}
            >
              <Bell size={16} />
              {unread.length ? <span className="bw-bell-dot" /> : null}
            </IconButton>
            <label className="bw-view-select" title="切换查看视角">
              <UserRound size={13} />
              <select
                value={viewRole}
                onChange={(event) => changeView(event.target.value as ViewRole)}
                aria-label="切换查看视角"
              >
                {ROLE_OPTIONS.map((option) => (
                  <option value={option.role} key={option.role}>
                    {option.label}
                  </option>
                ))}
              </select>
              <ChevronDown size={12} />
            </label>
            <button
              type="button"
              className="bw-top-avatar"
              aria-label="打开设置"
              title={view.name}
              onClick={() => openSettings('account')}
            >
              <Avatar name={view.name} size={30} />
            </button>
          </div>
        </header>

        <div className="bw-content" ref={contentRef}>
          <div className="bw-content-inner">
            {settingsOpen ? (
              <SettingsModule
                ctx={ctx}
                tab={settingsTab}
                onTabChange={setSettingsTab}
              />
            ) : openCollabItem ? (
              <CollabDetail
                collab={openCollabItem}
                ctx={ctx}
                onBack={() => setOpenCollabId(null)}
              />
            ) : module === 'dashboard' ? (
              <DashboardModule ctx={ctx} />
            ) : module === 'todo' ? (
              <TodoModule ctx={ctx} tab={todoTab} onTabChange={setTodoTab} />
            ) : module === 'crm' ? (
              <CustomersModule ctx={ctx} sub={sub} />
            ) : module === 'orders' ? (
              <OrdersModule ctx={ctx} sub={sub} />
            ) : module === 'purchase' ? (
              <PurchaseModule ctx={ctx} sub={sub} />
            ) : module === 'growth' ? (
              <GrowthModule ctx={ctx} sub={sub} />
            ) : (
              <FinanceModule ctx={ctx} sub={sub} />
            )}
          </div>
        </div>
      </div>

      {openTodoItem ? (
        <TodoDrawer
          todo={openTodoItem}
          ctx={ctx}
          onClose={() => setOpenTodoId(null)}
        />
      ) : null}

      {openOrderItem ? (
        <OrderDrawer
          order={openOrderItem}
          ctx={ctx}
          onClose={() => setOpenOrderId(null)}
        />
      ) : null}

      {newInquiry ? (
        <NewInquiryModal
          customers={scopedCustomers}
          view={view}
          nextNo={nextInquiryNo(collabs)}
          initialCustomer={newInquiry.customer}
          onClose={() => setNewInquiry(null)}
          onCreate={createInquiry}
        />
      ) : null}

      {searchOpen ? (
        <SearchModal
          ctx={ctx}
          onClose={() => setSearchOpen(false)}
          onOpenCollab={openCollab}
          onOpenOrder={openOrder}
          onOpenTodo={openTodo}
        />
      ) : null}

      {notificationsOpen ? (
        <NotificationsDrawer
          ctx={ctx}
          unread={unread}
          onClose={() => setNotificationsOpen(false)}
          onOpenTodo={openTodo}
          onMarkAllRead={() => {
            unread.forEach((item) => updateTodo(item.id, { read: true }));
            toast.success(
              unread.length ? `已标记 ${unread.length} 条通知为已读` : '没有未读通知',
              { description: '阅读不等于完成，通知仍需归档。' },
            );
          }}
        />
      ) : null}
    </div>
  );
}

function nextInquiryNo(collabs: Collab[]): string {
  const today = '20261122';
  const count = collabs.filter((item) => item.no.includes(today)).length + 1;
  return `QR-${today}-${String(count).padStart(3, '0')}`;
}

function SearchModal({
  ctx,
  onClose,
  onOpenCollab,
  onOpenOrder,
  onOpenTodo,
}: {
  ctx: WorkbenchCtx;
  onClose: () => void;
  onOpenCollab: (id: string) => void;
  onOpenOrder: (id: string) => void;
  onOpenTodo: (id: string) => void;
}) {
  const [keyword, setKeyword] = useState('');
  const q = keyword.trim().toLowerCase();

  const customers = ctx.customers.filter((item) =>
    [item.name, item.shortName, item.ownerName, item.region]
      .join(' ')
      .toLowerCase()
      .includes(q),
  );
  const collabs = ctx.collabs.filter((item) =>
    [item.no, item.customer, item.requesterName, item.assigneeName]
      .join(' ')
      .toLowerCase()
      .includes(q),
  );
  const orders = ctx.orders.filter((item) =>
    [item.no, item.customer, item.ownerName, item.tracking ?? '']
      .join(' ')
      .toLowerCase()
      .includes(q),
  );
  const todos = ctx.todos.filter((item) =>
    [item.title, item.summary, item.customer ?? '', item.refNo]
      .join(' ')
      .toLowerCase()
      .includes(q),
  );

  const total =
    customers.length + collabs.length + orders.length + todos.length;

  return (
    <Modal
      title="搜索业务数据"
      subtitle="按当前数据范围搜索客户、询价、订单与待办"
      onClose={onClose}
      width={640}
    >
      <div className="bw-search-input">
        <Search size={16} />
        <input
          autoFocus
          value={keyword}
          onChange={(event) => setKeyword(event.target.value)}
          placeholder="输入客户、单号、事项或负责人"
          aria-label="搜索业务数据"
        />
        <span>⌘K</span>
      </div>

      {!q ? (
        <div className="bw-permission-note" style={{ marginTop: 14 }}>
          <Search size={14} />
          搜索会自动附带当前角色的数据范围，越权数据不会出现在结果里。
        </div>
      ) : total === 0 ? (
        <EmptyState
          icon={<Search size={20} />}
          title="没有找到匹配结果"
          text="换个关键词，或确认当前视角的数据范围。"
        />
      ) : (
        <div className="bw-search-results">
          {customers.length ? (
            <div>
              <div className="bw-search-group-title">客户 · {customers.length}</div>
              {customers.slice(0, 4).map((item) => (
                <button
                  type="button"
                  className="bw-search-result"
                  key={item.id}
                  onClick={() => {
                    onClose();
                    ctx.navigate('crm');
                  }}
                >
                  <span className="bw-search-result-icon">
                    <UsersRound size={13} />
                  </span>
                  <div>
                    <strong>{item.name}</strong>
                    <span>
                      {item.shortName} · {item.ownerName} · {item.stage}
                    </span>
                  </div>
                </button>
              ))}
            </div>
          ) : null}

          {collabs.length ? (
            <div>
              <div className="bw-search-group-title">询价 · {collabs.length}</div>
              {collabs.slice(0, 4).map((item) => (
                <button
                  type="button"
                  className="bw-search-result"
                  key={item.id}
                  onClick={() => {
                    onClose();
                    onOpenCollab(item.id);
                  }}
                >
                  <span className="bw-search-result-icon">
                    <CheckSquare size={13} />
                  </span>
                  <div>
                    <strong>{item.no}</strong>
                    <span>
                      {item.customer} · 采购 {item.assigneeName} · {item.status}
                    </span>
                  </div>
                </button>
              ))}
            </div>
          ) : null}

          {orders.length ? (
            <div>
              <div className="bw-search-group-title">订单 · {orders.length}</div>
              {orders.slice(0, 4).map((item) => (
                <button
                  type="button"
                  className="bw-search-result"
                  key={item.id}
                  onClick={() => {
                    onClose();
                    onOpenOrder(item.id);
                  }}
                >
                  <span className="bw-search-result-icon">
                    <PackageCheck size={13} />
                  </span>
                  <div>
                    <strong>{item.no}</strong>
                    <span>
                      {item.customer} · {item.status} · {formatMoney(item.amount)}
                    </span>
                  </div>
                </button>
              ))}
            </div>
          ) : null}

          {todos.length ? (
            <div>
              <div className="bw-search-group-title">待办 · {todos.length}</div>
              {todos.slice(0, 4).map((item) => (
                <button
                  type="button"
                  className="bw-search-result"
                  key={item.id}
                  onClick={() => {
                    onClose();
                    onOpenTodo(item.id);
                  }}
                >
                  <span className="bw-search-result-icon">
                    <CheckSquare size={13} />
                  </span>
                  <div>
                    <strong>{item.title}</strong>
                    <span>
                      {item.source} · {item.refNo} · {item.ownerName}
                    </span>
                  </div>
                </button>
              ))}
            </div>
          ) : null}
        </div>
      )}

      <div className="bw-form-note" style={{ marginTop: 12 }}>
        <CornerDownLeft size={11} /> 选择结果直接打开；按 Esc 关闭搜索。
      </div>
    </Modal>
  );
}

function NotificationsDrawer({
  ctx,
  unread,
  onClose,
  onOpenTodo,
  onMarkAllRead,
}: {
  ctx: WorkbenchCtx;
  unread: Todo[];
  onClose: () => void;
  onOpenTodo: (id: string) => void;
  onMarkAllRead: () => void;
}) {
  return (
    <Drawer
      title="通知与提醒"
      subtitle={`${unread.length} 条未读 · 阅读后仍需归档`}
      onClose={onClose}
      width={420}
      footer={
        <>
          <button
            type="button"
            className="bw-btn bw-btn-ghost bw-btn-md"
            onClick={onClose}
          >
            关闭
          </button>
          <button
            type="button"
            className="bw-btn bw-btn-secondary bw-btn-md"
            onClick={onMarkAllRead}
          >
            全部标为已读
          </button>
          <button
            type="button"
            className="bw-btn bw-btn-primary bw-btn-md"
            onClick={() => {
              onClose();
              ctx.navigate('todo');
            }}
          >
            前往待办中心
          </button>
        </>
      }
    >
      {unread.length === 0 ? (
        <EmptyState
          icon={<Bell size={20} />}
          title="没有未读通知"
          text="新的询价、报价变更与出库通知会出现在这里。"
        />
      ) : (
        <div className="bw-doc-list">
          {unread.map((todo) => (
            <button
              type="button"
              className="bw-doc-item"
              key={todo.id}
              style={{ textAlign: 'left', cursor: 'pointer' }}
              onClick={() => {
                ctx.updateTodo(todo.id, { read: true });
                onClose();
                onOpenTodo(todo.id);
              }}
            >
              <span className="bw-doc-icon">
                <Bell size={13} />
              </span>
              <div style={{ flex: 1, minWidth: 0 }}>
                <strong>{todo.title}</strong>
                <span>
                  {todo.source} · {todo.createdAt}
                </span>
                <span>{todo.summary}</span>
              </div>
              <Pill
                tone={
                  todo.kind === 'approval'
                    ? 'amber'
                    : todo.kind === 'notice'
                      ? 'blue'
                      : 'green'
                }
              >
                {todo.kind === 'approval'
                  ? '审批'
                  : todo.kind === 'notice'
                    ? '通知'
                    : '工作'}
              </Pill>
            </button>
          ))}
        </div>
      )}
    </Drawer>
  );
}
