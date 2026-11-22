/**
 * 业务经营板块 · 二级导航（docs/136）。
 *
 * 背景：原型把散落的业务模块整理成 7 个一级板块。有些板块本身就跨多个独立页面
 * （订单与交付 = 订单中心 + 单证中心 + 项目交付；营销增长 = 邮件 + 社媒 + 独立站），
 * 这些页面此前都藏在侧栏外、彼此没有横向入口。本组件为这类板块补一条二级导航，
 * 把它们串起来——这正是「合并成板块」的关键价值。
 *
 * 设计约束（避免假交互 / 死链）：
 *   - 只列【跨页面的真实路由】，每个 tab 点击后确实切换到不同页面；
 *   - 单页面板块（CRM / ERP / 财务 / 待办 / 看板）本身有页面内部 tab，不再叠加一条
 *     点了没反应的导航；本组件对这些板块返回 null；
 *   - 原型里有、本次未实现的新页面（现金流/客户盈利/生产工单等，docs/136 §3 标 🔴）
 *     不在这里放灰态占位——灰态点了没用，徒增噪音，等实现时再加。
 *
 * 只做导航展示，不改任何页面本体；theme-cream 启用时自动跟随语义变量变色。
 */
import { NavLink, useLocation } from 'react-router-dom';

interface SubTab {
  label: string;
  to: string;
  /** 需要按 query 精确高亮的 tab（如 /crm?view=kanban），用 location.search 比对 */
  matchSearch?: string;
}

/** 跨多个独立页面/视图的板块：板块内 tab = 这些页面之间的横向入口 */
const CROSS_PAGE_BOARDS: Array<{
  match: (path: string) => boolean;
  tabs: SubTab[];
}> = [
  {
    // 客户与商机（docs/137 第一轮）：客户列表 + 商机管道看板（同一页两种视图）
    match: (p) => p.startsWith('/crm'),
    tabs: [
      { label: '客户列表', to: '/crm' },
      { label: '商机管道', to: '/crm?view=kanban', matchSearch: 'view=kanban' },
    ],
  },
  {
    match: (p) => p.startsWith('/orders') || p.startsWith('/documents') || p.startsWith('/projects'),
    tabs: [
      { label: '订单中心', to: '/orders' },
      { label: '单证中心', to: '/documents' },
      { label: '项目交付', to: '/projects' },
    ],
  },
  {
    match: (p) => p.startsWith('/growth') || p.startsWith('/email-business') || p.startsWith('/social') || p.startsWith('/website'),
    tabs: [
      { label: '邮件营销', to: '/email-business' },
      { label: '社媒运营', to: '/social' },
      { label: '独立站增长', to: '/website' },
    ],
  },
];

export function BusinessSubNav() {
  const { pathname, search } = useLocation();
  const board = CROSS_PAGE_BOARDS.find((b) => b.match(pathname));
  if (!board) return null;
  const hasQueryTabs = board.tabs.some((t) => t.matchSearch);
  const curSearch = search.replace(/^\?/, '');

  return (
    <nav
      aria-label="业务经营板块导航"
      className="sticky top-0 z-10 flex items-center gap-1 overflow-x-auto border-b border-border bg-background/95 px-5 py-2 backdrop-blur-sm"
    >
      {board.tabs.map((tab) => {
        const [tabPath] = tab.to.split('?');
        const pathHit = pathname === tabPath || (tabPath !== '/' && pathname.startsWith(tabPath + '/'));
        // 仅当板块内存在带 query 的 tab 时才按 search 精确匹配（客户与商机板块），
        // 避免 /crm?view=kanban 时两个 tab 同时高亮；其它板块维持纯 path 判断。
        const active = pathHit && (
          !hasQueryTabs
            ? true
            : tab.matchSearch
              ? curSearch === tab.matchSearch
              : curSearch === ''
        );
        return (
          <NavLink
            key={tab.to}
            to={tab.to}
            className={[
              'shrink-0 whitespace-nowrap rounded-md px-3 py-1.5 text-[13px] transition-colors',
              active
                ? 'bg-accent font-medium text-accent-foreground'
                : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground',
            ].join(' ')}
          >
            {tab.label}
          </NavLink>
        );
      })}
    </nav>
  );
}
