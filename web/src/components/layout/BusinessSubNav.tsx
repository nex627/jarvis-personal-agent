/**
 * 业务经营板块 · 二级导航（docs/136）。
 *
 * 原型《业务经营工作台》把业务模块整理成 7 个一级板块，每个板块下有二级 tab。
 * 本组件按当前路由判断所属板块，渲染对应二级入口条：
 *   - 已有真实页面 → <NavLink> 可点，避免只换配色却藏掉板块内导航；
 *   - 原型有、但本次未实现的新页面（docs/136 §3 标 🔴）→ 灰态「规划中」，不可点，
 *     避免链到不存在的路由造成 404 / 白屏（上次发布事故的根因之一）。
 *
 * 只做导航展示，不改任何页面本体；theme-cream 启用时自动跟随语义变量变色。
 */
import { NavLink, useLocation } from 'react-router-dom';

interface SubTab {
  label: string;
  to?: string; // 有值=可点；undefined=规划中灰态
}

interface Board {
  match: (path: string) => boolean;
  tabs: SubTab[];
}

const BOARDS: Board[] = [
  {
    match: (p) => p === '/dashboard',
    tabs: [{ label: '经营看板', to: '/dashboard' }],
  },
  {
    match: (p) => p.startsWith('/todo'),
    tabs: [
      { label: '我的工作', to: '/todo-center' },
      { label: '待我审批' },
      { label: '通知' },
      { label: '我发起' },
      { label: '团队' },
      { label: '已完成' },
    ],
  },
  {
    match: (p) => p.startsWith('/crm'),
    tabs: [
      { label: '工作台', to: '/crm' },
      { label: '客户列表', to: '/crm' },
      { label: '客户公海', to: '/crm' },
      { label: '商机管道' },
    ],
  },
  {
    match: (p) => p.startsWith('/orders') || p.startsWith('/documents') || p.startsWith('/projects'),
    tabs: [
      { label: '工作台', to: '/orders' },
      { label: '询盘', to: '/orders' },
      { label: '报价', to: '/orders' },
      { label: '销售订单', to: '/orders' },
      { label: '单证', to: '/documents' },
      { label: '项目交付', to: '/projects' },
    ],
  },
  {
    match: (p) => p.startsWith('/erp'),
    tabs: [
      { label: '总览', to: '/erp' },
      { label: '供应商', to: '/erp' },
      { label: '产品与价格', to: '/erp' },
      { label: '采购管理', to: '/erp' },
      { label: '库存', to: '/erp' },
      { label: '生产工单' },
    ],
  },
  {
    match: (p) => p.startsWith('/growth') || p.startsWith('/email-business') || p.startsWith('/social') || p.startsWith('/website'),
    tabs: [
      { label: '增长总览' },
      { label: '邮件营销', to: '/email-business' },
      { label: '社媒运营', to: '/social' },
      { label: '独立站增长', to: '/website' },
    ],
  },
  {
    match: (p) => p.startsWith('/finance'),
    tabs: [
      { label: '财务看板', to: '/finance' },
      { label: '发票台账' },
      { label: '收付款流水' },
      { label: '应收台账' },
      { label: '现金流与授信' },
      { label: '客户盈利' },
    ],
  },
];

export function BusinessSubNav() {
  const { pathname } = useLocation();
  const board = BOARDS.find((b) => b.match(pathname));
  if (!board) return null;

  return (
    <nav
      aria-label="业务经营板块导航"
      className="sticky top-0 z-10 flex items-center gap-1 overflow-x-auto border-b border-border bg-background/95 px-5 py-2 backdrop-blur-sm"
    >
      {board.tabs.map((tab) =>
        tab.to ? (
          <NavLink
            key={tab.label}
            to={tab.to}
            className={({ isActive }) =>
              [
                'shrink-0 whitespace-nowrap rounded-md px-3 py-1.5 text-[13px] transition-colors',
                isActive
                  ? 'bg-accent font-medium text-accent-foreground'
                  : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground',
              ].join(' ')
            }
          >
            {tab.label}
          </NavLink>
        ) : (
          <span
            key={tab.label}
            title="规划中：原型列出、本次未实现"
            className="shrink-0 cursor-not-allowed whitespace-nowrap rounded-md px-3 py-1.5 text-[13px] text-muted-foreground/45"
          >
            {tab.label}
          </span>
        ),
      )}
    </nav>
  );
}
