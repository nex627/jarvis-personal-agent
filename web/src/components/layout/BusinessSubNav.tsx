/**
 * 业务经营板块 · 顶部悬浮栏（docs/136 / docs/137 第二轮 / 本轮按页面变化）
 *
 * 形态对齐原型《业务经营工作台》的 `subnavHtml()` + `topbarHtml()` 三段式悬浮栏：
 *   ① 左：板块名（`subnav-label`，例「客户与商机」）——标的是"当前在一级板块的哪一块"，
 *      不是标签页标题；
 *   ② 中：板块内页面标签（工作台 / 客户列表 / 客户公海 / 商机管道），
 *      每个都是一个**独立 URL**，可单独打开、刷新、收藏；
 *   ③ 右：搜索 + 当前页操作。**操作随页面变化**（原型的 `syncTopbarActions()`
 *      就是把当前页的 `page-actions` 搬进顶栏）：
 *        工作台      新建客户（主）· 导入
 *        客户列表    导入 · 导出 · 新建客户（主）
 *        客户公海    公海规则
 *        商机管道    新建商机（主）
 *      工作台没有列表可搜，因此不出现搜索框。
 *
 * 视觉规范（docs/weave/70 §三 + docs/ui/UI-SPEC.md，Semi Design 口径）：
 *   - 只用语义 token（bg-card / border-border / text-muted-foreground / accent），不写 #hex；
 *   - 间距取 4px 刻度；字号只用六阶（12 / 13 / 14 / 16 / 20）；
 *   - 全站唯一强调色：本栏内唯一 filled 按钮 = 当前页主操作（§6「一屏最多一个主按钮」）；
 *   - 选中态与一级导航同色同形：`bg-accent` + `text-accent-foreground` + 600 字重，
 *     无左强调条、无投影（§4.3 红线）。
 *
 * 假交互防护：
 *   - 只有真实存在的能力才注册 handler；缺省时按钮点下去给**明确提示**而非静默无反应；
 *   - 每个 tab 都指向真实路由，不留死链。
 */
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import { Download, Plus, Search, Upload } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useCrmTopbarStore, type CrmPageKey } from '@/stores/crm-topbar';

interface BoardTab {
  label: string;
  to: string;
  /** 命中即高亮的路径前缀（含详情等子路径） */
  matchPrefix: string[];
  /** 该 tab 对应的页面 key（决定右侧动作集合与搜索占位词） */
  page: string;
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
      { label: '工作台', to: '/crm', matchPrefix: ['/crm'], page: 'workbench' },
      { label: '客户列表', to: '/crm/customers', matchPrefix: ['/crm/customers'], page: 'customers' },
      { label: '客户公海', to: '/crm/pool', matchPrefix: ['/crm/pool'], page: 'pool' },
      { label: '商机管道', to: '/crm/opportunities', matchPrefix: ['/crm/opportunities'], page: 'opportunities' },
    ],
    actions: 'crm',
  },
  {
    label: '订单与交付',
    match: (p) => p.startsWith('/orders') || p.startsWith('/documents') || p.startsWith('/projects'),
    tabs: [
      { label: '订单中心', to: '/orders', matchPrefix: ['/orders'], page: 'orders' },
      { label: '单证中心', to: '/documents', matchPrefix: ['/documents'], page: 'documents' },
      { label: '项目交付', to: '/projects', matchPrefix: ['/projects'], page: 'projects' },
    ],
  },
  {
    label: '营销增长',
    match: (p) => p.startsWith('/growth') || p.startsWith('/email-business') || p.startsWith('/social') || p.startsWith('/website'),
    tabs: [
      { label: '邮件营销', to: '/email-business', matchPrefix: ['/email-business', '/growth'], page: 'email' },
      { label: '社媒运营', to: '/social', matchPrefix: ['/social'], page: 'social' },
      { label: '独立站增长', to: '/website', matchPrefix: ['/website'], page: 'website' },
    ],
  },
];

/** URL → CRM 页面 key（与 App.tsx 的四条路由一一对应） */
export function crmPageOf(pathname: string): CrmPageKey {
  if (pathname === '/crm/pool') return 'pool';
  if (pathname === '/crm/opportunities') return 'opportunities';
  if (pathname === '/crm/customers' || pathname.startsWith('/crm/customers/')) return 'customers';
  return 'workbench';
}

const SEARCH_PLACEHOLDER: Record<CrmPageKey, string | null> = {
  // 工作台没有列表可搜：原型的 /crm 顶栏右侧只有「新建客户 / 导入客户」
  workbench: null,
  customers: '搜索客户、联系人、邮箱、微信',
  pool: '搜索公海客户、城市、行业',
  opportunities: '搜索商机、客户、负责人',
};

/** 工作台之外，其它板块只做导航；CRM 板块额外挂右侧操作区 */
function CrmBoardActions({ page }: { page: CrmPageKey }) {
  const navigate = useNavigate();
  const {
    search,
    setSearch,
    onSearch,
    onNewCustomer,
    onImport,
    onExport,
    onPoolRules,
    onNewOpportunity,
  } = useCrmTopbarStore();

  /** 缺省 handler 一律给明确提示，不做"点了没反应"的死按钮 */
  const guard = (handler: (() => void) | undefined, hint: string) => () => {
    if (handler) handler();
    else toast.info(hint);
  };

  const placeholder = SEARCH_PLACEHOLDER[page];

  return (
    <div className="ml-auto flex items-center gap-2">
      {placeholder && (
        <div className="relative hidden lg:block">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            aria-label={placeholder}
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              onSearch?.(e.target.value);
            }}
            placeholder={placeholder}
            className="h-8 w-56 pl-9 text-sm xl:w-64"
          />
        </div>
      )}

      {/* 工作台：新建客户（主）+ 导入 */}
      {page === 'workbench' && (
        <>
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
            size="sm"
            className="h-8 gap-1.5"
            onClick={guard(onNewCustomer, '新建客户：页面尚未加载完，请稍候重试')}
          >
            <Plus className="size-4" />
            新建客户
          </Button>
        </>
      )}

      {/* 客户列表：导入 · 导出 · 新建客户（主） */}
      {page === 'customers' && (
        <>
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
            onClick={guard(onExport, '导出：客户数据还在加载，请稍候重试')}
          >
            <Download className="size-4" />
            导出
          </Button>
          <Button
            size="sm"
            className="h-8 gap-1.5"
            onClick={guard(onNewCustomer, '新建客户：页面尚未加载完，请稍候重试')}
          >
            <Plus className="size-4" />
            新建客户
          </Button>
        </>
      )}

      {/* 客户公海：只有公海规则（规则卡就在本页，跳/滚都可） */}
      {page === 'pool' && (
        <Button
          variant="outline"
          size="sm"
          className="h-8"
          onClick={onPoolRules ?? (() => navigate('/crm/pool'))}
        >
          公海规则
        </Button>
      )}

      {/* 商机管道：新建商机（主） */}
      {page === 'opportunities' && (
        <Button
          size="sm"
          className="h-8 gap-1.5"
          onClick={guard(onNewOpportunity, '新建商机：现有系统暂无商机主档，后续版本开放')}
        >
          <Plus className="size-4" />
          新建商机
        </Button>
      )}
    </div>
  );
}

export function BusinessSubNav() {
  const { pathname } = useLocation();
  const board = BOARDS.find((b) => b.match(pathname));
  if (!board) return null;

  const activeTab = board.tabs.find((tab) =>
    tab.matchPrefix.some((p) =>
      p === '/crm'
        ? pathname === '/crm' || pathname === '/crm/'
        : pathname === p || pathname.startsWith(`${p}/`),
    ),
  );
  const page = (activeTab?.page ?? 'workbench') as CrmPageKey;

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
          const active = tab === activeTab;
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

      {/* ③ 右侧操作区：按页面变化 */}
      {board.actions === 'crm' && <CrmBoardActions page={page} />}
    </nav>
  );
}
