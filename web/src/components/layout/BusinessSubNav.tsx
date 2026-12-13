/**
 * 业务经营板块 · 顶部悬浮栏（docs/136 / docs/137）
 *
 * 形态对齐原型《业务经营工作台》的 `subnavHtml()` + `topbarHtml()` 三段式悬浮栏：
 *   ① 左：板块名（`subnav-label`，例「客户与商机」）；
 *   ② 中：板块内页面标签（原型 `.subnav-link`），每个都是**独立 URL**，可刷新、收藏、直开；
 *   ③ 右：当前页操作（原型 `syncTopbarActions()` 把当前页 `page-actions` 搬进顶栏）。
 *
 * 板块的标签清单**逐字取自原型** `subnavHtml()`（2026-11-22 复核）：
 *   客户与商机 4 项 / 订单与交付 6 项 / 采购与库存 7 项 / 增长工具 4 项
 *   / 财务 4 项（原型 6 项，其余 2 个缺数据模型）/ 经营看板
 * 「待办中心」2026-11-26 移回主导航「智能工作台」（docs/201 §6），不属业务经营，
 * 因此这里不再有它的板块项 —— 打开 /todo-center 不显示本栏。
 * 「增长工具」原为「营销增长」板块，2026-11-26 主导航撤销后仅作四页顶部互跳（docs/193）。
 * 未实现的页面**不进标签栏** —— 宁缺一个标签，不做死链。
 *
 * 右侧按钮分两类：
 *   - 页面已注册真实动作（`stores/page-actions.ts`）→ 直接调用（如新建采购单会开对话框）；
 *   - 未注册 → 点击给**明确提示**，不做"点了没反应"的死按钮。
 */
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import {
  ClipboardList,
  Download,
  Plus,
  ShieldCheck,
  Sparkles,
  Upload,
  Warehouse,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Search } from 'lucide-react';
import { useCrmTopbarStore, type CrmPageKey } from '@/stores/crm-topbar';
import { usePageActionsStore } from '@/stores/page-actions';

interface BoardTab {
  label: string;
  to: string;
  /** 该 tab 对应的页面 key（决定右侧动作集合与搜索占位词） */
  page: string;
}

interface BoardDef {
  /** 左侧板块名（原型的 subnav-label） */
  label: string;
  /** 页面自己已经有 h1 同名标题时置 true，避免顶栏与页内标题重复 */
  hideLabel?: boolean;
  /** 判定「当前是否在这个板块」 */
  match: (path: string) => boolean;
  tabs: BoardTab[];
  /** 右侧操作区实现：crm = 老的手写实现，其它走声明式配置 */
  actions?: 'crm' | 'declarative';
}

/** 悬浮栏按钮的声明（原型 `page-actions` 的等价物） */
interface ActionDef {
  key: string;
  label: string;
  icon?: LucideIcon;
  variant?: 'primary' | 'outline';
  /** `to`：纯跳转；否则调用页面注册的动作，未注册时给 hint */
  to?: string;
  hint?: string;
}

const BOARDS: BoardDef[] = [
  {
    label: '客户与商机',
    match: (p) => p === '/crm' || p.startsWith('/crm/'),
    tabs: [
      { label: '工作台', to: '/crm', page: 'workbench' },
      { label: '客户列表', to: '/crm/customers', page: 'customers' },
      { label: '客户公海', to: '/crm/pool', page: 'pool' },
      { label: '商机管道', to: '/crm/opportunities', page: 'opportunities' },
      // 2026-11-26 docs/201 §9：方案库从知识库移到这里 —— 方案是给某个客户的，
      // 跟着客户走，不是「人写的知识条目」。数据仍是 /api/business/proposals。
      { label: '方案库', to: '/crm/proposals', page: 'proposals' },
    ],
    actions: 'crm',
  },
  {
    label: '订单与交付',
    match: (p) =>
      p === '/orders' ||
      p.startsWith('/orders/') ||
      p === '/documents' ||
      p.startsWith('/documents/') ||
      p === '/projects' ||
      p.startsWith('/projects/'),
    tabs: [
      { label: '工作台', to: '/orders', page: 'orders-workbench' },
      { label: '询盘', to: '/orders/inquiries', page: 'orders-inquiries' },
      { label: '报价', to: '/orders/quotes', page: 'orders-quotations' },
      { label: '销售订单', to: '/orders/sales', page: 'orders-sales' },
      { label: '单证', to: '/documents', page: 'documents' },
      { label: '项目交付', to: '/projects', page: 'projects' },
    ],
    actions: 'declarative',
  },
  {
    label: '采购与库存',
    match: (p) => p === '/erp' || p.startsWith('/erp/'),
    // 原型 7 项：总览 / 询价协作 / 供应商 / 产品与价格 / 采购管理 / 库存 / 生产工单。
    // 「询价协作」此前漏做（2026-11-24 补，见 docs/145 §2.0），位置照原型排在第 2。
    tabs: [
      { label: '总览', to: '/erp', page: 'erp-dashboard' },
      { label: '询价协作', to: '/erp/collabs', page: 'erp-collabs' },
      { label: '供应商', to: '/erp/suppliers', page: 'erp-partners' },
      { label: '产品与价格', to: '/erp/products', page: 'erp-products' },
      { label: '采购管理', to: '/erp/purchases', page: 'erp-purchases' },
      { label: '库存', to: '/erp/stock', page: 'erp-stock' },
      { label: '生产工单', to: '/erp/manufacturing', page: 'erp-manufacturing' },
    ],
    actions: 'declarative',
  },
  {
    // 2026-11-26 docs/193：主导航的「营销增长」板块已撤销，四页归入「智能应用」组。
    // 这里保留这组，只作为这四页之间的顶部互跳；板块名改成「增长工具」，
    // 不让一个已撤销的板块名继续出现在页面顶部。
    label: '增长工具',
    match: (p) =>
      p.startsWith('/growth') ||
      p.startsWith('/email-business') ||
      p.startsWith('/social') ||
      p.startsWith('/website'),
    // docs/140：增长总览落地后补齐原型第 1 个标签，板块由 3 项变 4 项
    tabs: [
      { label: '增长总览', to: '/growth', page: 'growth' },
      { label: '邮件营销', to: '/email-business', page: 'email' },
      { label: '社媒运营', to: '/social', page: 'social' },
      { label: '独立站增长', to: '/website', page: 'website' },
    ],
    actions: 'declarative',
  },
  {
    label: '财务',
    match: (p) => p === '/finance' || p.startsWith('/finance/'),
    // 原型 6 个标签，docs/142 §7.5 补齐后全齐（现金流与盈利的口径限制写在页面里）
    tabs: [
      { label: '资金总览', to: '/finance', page: 'finance' },
      { label: '现金流与授信', to: '/finance/cashflow', page: 'finance-cashflow' },
      { label: '客户与订单盈利', to: '/finance/profitability', page: 'finance-profitability' },
      { label: '发票台账', to: '/finance/invoices', page: 'finance-invoices' },
      { label: '收付款流水', to: '/finance/payments', page: 'finance-payments' },
      { label: '应收台账', to: '/finance/receivables', page: 'finance-receivables' },
    ],
    actions: 'declarative',
  },
  { label: '经营看板', match: (p) => p === '/dashboard', tabs: [] },
  // 2026-11-26 docs/201 §15：自动化的两个页签搬到顶栏。
  // 顶栏 tab 按 pathname 判定（不认 query），所以 run 记录用 /automation/runs 独立路径。
  // 页内已有 h1「自动化」，这里 hideLabel 只保留标签条。
  {
    label: '自动化',
    hideLabel: true,
    match: (p) => p === '/automation' || p.startsWith('/automation/'),
    tabs: [
      { label: '自动化', to: '/automation', page: 'automation' },
      { label: '运行记录', to: '/automation/runs', page: 'automation-runs' },
    ],
    actions: 'declarative',
  },
];

/** 当前页右侧动作（原型各页 `pageHead(...)` 里的 `.page-actions` 原样搬过来） */
const PAGE_ACTIONS: Record<string, ActionDef[]> = {
  'orders-workbench': [
    { key: 'ai-brief', label: 'AI 订单简报', icon: Sparkles, variant: 'outline', hint: 'AI 订单简报：后续版本开放' },
    { key: 'new-inquiry', label: '新建询盘', icon: Plus, variant: 'outline', hint: '新建询盘：订单中心是只读汇总，录入在询盘表格里，后续版本开放独立表单' },
    { key: 'new-order', label: '新建订单', icon: Plus, variant: 'primary', hint: '新建订单：订单来自 Odoo，暂不支持在本页新建' },
  ],
  'orders-inquiries': [
    { key: 'new-inquiry', label: '新建询盘', icon: Plus, variant: 'primary', hint: '新建询盘：后续版本开放独立表单' },
  ],
  'orders-quotations': [
    { key: 'new-quotation', label: '新建报价', icon: Plus, variant: 'primary', hint: '新建报价：报价由引擎按成本与售价生成，暂不支持手工新建' },
  ],
  'orders-sales': [
    { key: 'new-order', label: '新建订单', icon: Plus, variant: 'primary', hint: '新建订单：订单来自 Odoo，暂不支持在本页新建' },
  ],
  documents: [
    { key: 'export-docs', label: '导出清单', icon: Download, variant: 'outline', hint: '导出单证清单：后续版本开放' },
    // docs/142 P0 第二批：新建页已落地，不再是死按钮
    { key: 'new-doc-package', label: '新建单证包', icon: Plus, variant: 'primary', to: '/documents/packages/new' },
  ],
  projects: [
    { key: 'export-projects', label: '导出周报', icon: Download, variant: 'outline', hint: '导出项目周报：后续版本开放' },
    { key: 'new-project', label: '新建项目', icon: Plus, variant: 'primary', hint: '新建项目：后续版本开放' },
  ],
  'erp-dashboard': [
    { key: 'goto-stock', label: '看库存', icon: Warehouse, variant: 'outline', to: '/erp/stock' },
    { key: 'new-purchase', label: '新建采购单', icon: Plus, variant: 'primary', hint: '新建采购单：请到「采购管理」页新建' },
  ],
  // 原型 collabListPage 的按钮是「对话发起询价」（走 AI 会话）。
  // 我们没有那条对话入口，换成真实存在的「新建询盘」表单，不做死按钮。
  'erp-collabs': [
    { key: 'new-inquiry', label: '新建询盘', icon: Plus, variant: 'primary', to: '/orders/inquiries/new' },
  ],
  'erp-partners': [
    { key: 'export-partners', label: '导出', icon: Download, variant: 'outline', hint: '导出供应商：后续版本开放' },
    { key: 'new-partner', label: '新建供应商', icon: Plus, variant: 'primary', hint: '新建供应商：页面加载中，请稍候' },
  ],
  'erp-products': [
    { key: 'export-products', label: '导出价格表', icon: Download, variant: 'outline', hint: '导出价格表：后续版本开放' },
    { key: 'new-product', label: '新增产品', icon: Plus, variant: 'primary', hint: '新增产品：页面加载中，请稍候' },
  ],
  'erp-purchases': [
    { key: 'new-purchase', label: '新建采购单', icon: Plus, variant: 'primary', hint: '新建采购单：页面加载中，请稍候' },
  ],
  'erp-stock': [
    { key: 'export-stock', label: '导出', icon: Download, variant: 'outline', hint: '导出库存：后续版本开放' },
    { key: 'stocktake', label: '发起盘点', icon: ClipboardList, variant: 'outline', hint: '发起盘点：后续版本开放' },
  ],
  // 原型 growthHomePage 的 pageHead 两个动作：网站体检 / 新建邮件活动
  growth: [
    { key: 'site-audit', label: '网站体检', icon: ShieldCheck, variant: 'outline', to: '/website' },
    { key: 'new-campaign', label: '新建邮件活动', icon: Plus, variant: 'primary', to: '/email-business' },
  ],
  finance: [
    // docs/227 D1/D2：报销办理留在平台内，不再跳 Odoo 原生报销页。
    { key: 'open-expenses', label: '报销单', icon: ClipboardList, variant: 'outline', to: '/expense' },
    { key: 'export-ar-aging', label: '导出应收账龄', icon: Download, variant: 'outline', hint: '应收账龄：数据加载中，请稍候' },
    { key: 'export-ap-payables', label: '导出应付未结清', icon: Download, variant: 'outline', hint: '应付：数据加载中，请稍候' },
    { key: 'new-payment', label: '登记收款', icon: Plus, variant: 'primary', hint: '登记收款：请到发票台账选择发票' },
  ],
  'finance-cashflow': [
    { key: 'export-cashflow', label: '导出预测', icon: Download, variant: 'outline', hint: '导出预测：数据加载中，请稍候' },
  ],
  'finance-profitability': [
    { key: 'export-profitability', label: '导出分析', icon: Download, variant: 'outline', hint: '导出分析：数据加载中，请稍候' },
  ],
  'finance-invoices': [
    { key: 'export-invoices', label: '导出发票', icon: Download, variant: 'outline', hint: '导出发票：数据加载中，请稍候' },
    { key: 'new-payment', label: '登记收款', icon: Plus, variant: 'primary', hint: '登记收款：请在发票行点「收款」' },
  ],
  'finance-payments': [
    { key: 'export-payments', label: '导出流水', icon: Download, variant: 'outline', hint: '导出流水：数据加载中，请稍候' },
  ],
  'finance-receivables': [
    { key: 'export-receivables', label: '导出', icon: Download, variant: 'outline', hint: '导出应收：数据加载中，请稍候' },
  ],
  'erp-manufacturing': [
    { key: 'export-mfg', label: '导出计划', icon: Download, variant: 'outline', hint: '导出生产计划：后续版本开放' },
    { key: 'new-mfg', label: '新建工单', icon: Plus, variant: 'primary', hint: '新建工单：排产单来自 Odoo MRP，暂不支持在本页新建' },
  ],
};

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

/** CRM 板块右侧操作区（第三轮手写实现，保持不动） */
function CrmBoardActions({ page }: { page: CrmPageKey }) {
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

      {page === 'pool' && (
        <Button variant="outline" size="sm" className="h-8" onClick={onPoolRules}>
          公海规则
        </Button>
      )}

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

/** 声明式操作区：先看页面有没有注册真实动作，没有就走 hint */
function DeclarativeActions({ defs }: { defs: ActionDef[] }) {
  const registered = usePageActionsStore((s) => s.actions);
  const navigate = useNavigate();

  return (
    <div className="ml-auto flex items-center gap-2">
      {defs.map((def) => {
        const Icon = def.icon;
        const run = registered[def.key];
        return (
          <Button
            key={def.key}
            variant={def.variant === 'primary' ? 'default' : 'outline'}
            size="sm"
            className={
              def.variant === 'primary'
                ? 'h-8 gap-1.5'
                : 'hidden h-8 gap-1.5 xl:inline-flex'
            }
            onClick={() => {
              if (run) run();
              else if (def.to) navigate(def.to);
              else toast.info(def.hint ?? `${def.label}：后续版本开放`);
            }}
          >
            {Icon && <Icon className="size-4" />}
            {def.label}
          </Button>
        );
      })}
    </div>
  );
}

export function BusinessSubNav() {
  const { pathname } = useLocation();
  const board = BOARDS.find((b) => b.match(pathname));
  if (!board) return null;

  // 标签命中：取最长匹配，/orders/sales 不会被 /orders 抢走
  const activeTab = [...board.tabs]
    .sort((a, b) => b.to.length - a.to.length)
    .find((tab) => pathname === tab.to || pathname.startsWith(`${tab.to}/`));

  const page = activeTab?.page ?? board.tabs[0]?.page ?? '';
  const actionDefs = board.actions === 'declarative' ? PAGE_ACTIONS[page] ?? [] : [];

  return (
    <nav
      aria-label={`${board.label}板块导航`}
      className="sticky top-0 z-20 flex h-14 shrink-0 items-center gap-4 border-b border-border bg-card px-5"
    >
      {/* ① 板块名：当前处在一级板块的哪一块（原型的 subnav-label） */}
      {board.hideLabel ? null : (
        <span className="shrink-0 text-sm font-semibold text-foreground">{board.label}</span>
      )}

      {board.tabs.length > 0 && (
        <>
          {board.hideLabel ? null : (
            <span aria-hidden className="h-5 w-px shrink-0 bg-border" />
          )}
          {/* ② 页面标签：每个都是独立 URL */}
          <div className="flex min-w-0 items-center gap-1 overflow-x-auto">
            {board.tabs.map((tab) => {
              const active = tab === activeTab;
              // 有子页的标签（/finance 与 /finance/invoices）必须 `end`，
              // 否则 NavLink 会按前缀把父标签也标成 aria-current=page，
              // 屏幕阅读器会听到两个"当前页"（财务四页实测过）。
              const hasChildTab = board.tabs.some(
                (t) => t.to !== tab.to && t.to.startsWith(`${tab.to}/`),
              );
              return (
                <NavLink
                  key={tab.to}
                  to={tab.to}
                  end={hasChildTab}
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
        </>
      )}

      {/* ③ 右侧操作区：按页面变化 */}
      {board.actions === 'crm' && <CrmBoardActions page={page as CrmPageKey} />}
      {board.actions === 'declarative' && actionDefs.length > 0 && (
        <DeclarativeActions defs={actionDefs} />
      )}
    </nav>
  );
}
