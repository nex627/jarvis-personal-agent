/**
 * 业务经营板块 · 顶部悬浮栏（docs/136 / docs/137 第二轮）
 *
 * 形态对齐原型《业务经营工作台》的 `subnavHtml()` 三段式悬浮栏：
 *   ① 左：板块名（`subnav-label`，例「客户与商机」）——标的是"当前在一级板块的哪一块"，
 *      不是标签页标题；
 *   ② 中：板块内页面标签（例 工作台 / 客户列表 / 客户公海 / 商机管道），
 *      每个都是一个**独立 URL**，可单独打开、刷新、收藏；
 *   ③ 右：搜索 + 当前页操作（新建 / 导入 / 导出 / 公海规则）。
 *
 * 视觉规范（docs/weave/70 §三 + docs/ui/UI-SPEC.md，Semi Design 口径）：
 *   - 只用语义 token（bg-card / border-border / text-muted-foreground / accent），不写 #hex；
 *   - 间距取 4px 刻度；字号只用六阶（12 / 13 / 14 / 16 / 20）；
 *   - 全站唯一强调色：本栏内唯一 filled 按钮 = 当前页主操作（§6「一屏最多一个主按钮」）；
 *   - 选中态与一级导航同色同形：`bg-accent` + `text-accent-foreground` + 600 字重，
 *     无左强调条、无投影（§4.3 红线）。
 *
 * 假交互防护：
 *   - 只有真实存在的能力才注册 handler；缺省时按钮点下去给**明确提示**而非静默无反应
 *     （用户 2026-11-22 拍板：没有的功能先补占位，后续再完善）；
 *   - 每个 tab 都指向真实路由，不留死链。
 */
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import { Download, Plus, Search, Upload } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useCrmTopbarStore } from '@/stores/crm-topbar';

interface BoardTab {
  label: string;
  to: string;
  /** 命中即高亮的路径前缀（含详情等子路径） */
  matchPrefix: string[];
}

interface BoardDef {
  /** 左侧板块名（原型的 subnav-label） */
  label: string;
  /** 判定「当前是否在这个板块」 */
  match: (path: string) => boolean;
  tabs: BoardTab[];
  /** 板块级右侧操作区（目前只有客户与商机接真实能力） */
  actions?: 'crm';
}

const BOARDS: BoardDef[] = [
  {
    label: '客户与商机',
    match: (p) => p === '/crm' || p.startsWith('/crm/'),
    tabs: [
      { label: '工作台', to: '/crm', matchPrefix: ['/crm'] },
      { label: '客户列表', to: '/crm/customers', matchPrefix: ['/crm/customers'] },
      { label: '客户公海', to: '/crm/pool', matchPrefix: ['/crm/pool'] },
      { label: '商机管道', to: '/crm/opportunities', matchPrefix: ['/crm/opportunities'] },
    ],
    actions: 'crm',
  },
  {
    label: '订单与交付',
    match: (p) => p.startsWith('/orders') || p.startsWith('/documents') || p.startsWith('/projects'),
    tabs: [
      { label: '订单中心', to: '/orders', matchPrefix: ['/orders'] },
      { label: '单证中心', to: '/documents', matchPrefix: ['/documents'] },
      { label: '项目交付', to: '/projects', matchPrefix: ['/projects'] },
    ],
  },
  {
    label: '营销增长',
    match: (p) => p.startsWith('/growth') || p.startsWith('/email-business') || p.startsWith('/social') || p.startsWith('/website'),
    tabs: [
      { label: '邮件营销', to: '/email-business', matchPrefix: ['/email-business', '/growth'] },
      { label: '社媒运营', to: '/social', matchPrefix: ['/social'] },
      { label: '独立站增长', to: '/website', matchPrefix: ['/website'] },
    ],
  },
];

/** 工作台之外，其它板块只做导航；CRM 板块额外挂右侧操作区 */
function CrmBoardActions() {
  const navigate = useNavigate();
  const { search, setSearch, onSearch, onNewCustomer, onImport, onExport, onPoolRules } =
    useCrmTopbarStore();

  /** 缺省 handler 一律给明确提示，不做"点了没反应"的死按钮 */
  const guard = (handler: (() => void) | undefined, hint: string) => () => {
    if (handler) handler();
    else toast.info(hint);
  };

  return (
    <div className="ml-auto flex items-center gap-2">
      <div className="relative hidden lg:block">
        <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          aria-label="搜索客户"
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            onSearch?.(e.target.value);
          }}
          placeholder="搜索客户、联系人、国家 / 地区"
          className="h-8 w-60 pl-9 text-sm"
        />
      </div>
      <Button
        size="sm"
        className="h-8 gap-1.5"
        onClick={guard(onNewCustomer, '新建客户：当前页面尚未加载，请先在客户列表页操作')}
      >
        <Plus className="size-4" />
        新建客户
      </Button>
      <Button
        variant="outline"
        size="sm"
        className="hidden h-8 gap-1.5 xl:inline-flex"
        onClick={guard(onImport, '客户导入功能正在建设中，后续版本开放')}
      >
        <Upload className="size-4" />
        导入
      </Button>
      <Button
        variant="outline"
        size="sm"
        className="hidden h-8 gap-1.5 xl:inline-flex"
        onClick={guard(onExport, '导出：当前页面尚未加载客户数据')}
      >
        <Download className="size-4" />
        导出
      </Button>
      <Button
        variant="ghost"
        size="sm"
        className="hidden h-8 xl:inline-flex"
        onClick={onPoolRules ?? (() => navigate('/crm/pool'))}
      >
        公海规则
      </Button>
    </div>
  );
}

export function BusinessSubNav() {
  const { pathname } = useLocation();
  const board = BOARDS.find((b) => b.match(pathname));
  if (!board) return null;

  return (
    <nav
      aria-label="业务经营板块导航"
      className="sticky top-0 z-20 flex h-14 shrink-0 items-center gap-4 border-b border-border bg-card px-5"
    >
      {/* ① 板块名：当前处在一级板块的哪一块（原型的 subnav-label） */}
      <span className="shrink-0 text-sm font-semibold text-foreground">{board.label}</span>
      <span aria-hidden className="h-5 w-px shrink-0 bg-border" />

      {/* ② 页面标签：每个都是独立 URL */}
      <div className="flex min-w-0 items-center gap-1 overflow-x-auto">
        {board.tabs.map((tab) => {
          const active = tab.matchPrefix.some((p) =>
            p === '/crm' ? pathname === '/crm' || pathname === '/crm/' : pathname === p || pathname.startsWith(`${p}/`),
          );
          return (
            <NavLink
              key={tab.to}
              to={tab.to}
              aria-current={active ? 'page' : undefined}
              className={[
                'flex h-8 shrink-0 items-center whitespace-nowrap rounded-md px-3 text-[13px] transition-colors',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                active
                  ? 'bg-accent font-semibold text-accent-foreground'
                  : 'text-muted-foreground hover:bg-secondary hover:text-foreground',
              ].join(' ')}
            >
              {tab.label}
            </NavLink>
          );
        })}
      </div>

      {/* ③ 右侧操作区 */}
      {board.actions === 'crm' && <CrmBoardActions />}
    </nav>
  );
}
