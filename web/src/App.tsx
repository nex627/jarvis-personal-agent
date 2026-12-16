import {
  Route,
  Navigate,
  RouterProvider,
  createBrowserRouter,
  createHashRouter,
  createRoutesFromElements,
  useLocation,
  useParams,
} from 'react-router-dom';
import { lazy, Suspense, type ReactNode } from 'react';
import { AuthGuard } from './components/auth/AuthGuard';
import { MobileHomePage } from './pages/MobileHomePage';
import { MobileMePage } from './pages/MobileMePage';
import { useMediaQuery } from './hooks/useMediaQuery';
import { useChatLayout } from './hooks/useChatLayout';
import { useFeatureFlag } from './hooks/useFeatureFlag';
import { APP_BASE, shouldUseHashRouter } from './utils/url';
import { shouldPreloadChatRoute } from './utils/chat-route-preload';
import { Toaster } from '@/components/ui/sonner';
import { useAuthStore } from './stores/auth';

/**
 * 手机专属路由守卫：/ 与 /me 在移动端展示新首页/我的页，
 * 桌面端保持原行为（/ → 对话, /me → 个人设置），桌面 UI 不受影响。
 */
function MobileHomeRoute() {
  // 桌面优先：只有真手机宽度（<768px）才进移动版首页，768~1023px 归桌面版
  const isMobile = useMediaQuery('(max-width: 767px)');
  return isMobile ? <MobileHomePage /> : <Navigate to="/chat" replace />;
}

function MobileMeRoute() {
  // 桌面优先：只有真手机宽度（<768px）才进移动版「我的」页
  const isMobile = useMediaQuery('(max-width: 767px)');
  return isMobile ? (
    <MobileMePage />
  ) : (
    <Navigate to="/settings?tab=profile" replace />
  );
}

let chatPagePromise:
  | Promise<{ default: typeof import('./pages/ChatPage').ChatPage }>
  | undefined;
const loadChatPage = () =>
  (chatPagePromise ??= import('./pages/ChatPage').then((m) => ({
    default: m.ChatPage,
  })));
const ChatPage = lazy(loadChatPage);
/** 工作台（v5 式扁平列表）。与 ChatPage 分开懒加载，互不拖累。 */
const WorkbenchPage = lazy(() =>
  import('./pages/WorkbenchPage').then((m) => ({ default: m.WorkbenchPage })),
);
/** 房间页（/room/:folder）：整页进房，两个世界物理隔离（docs/85 §3.2）。 */
const RoomPage = lazy(() =>
  import('./pages/RoomPage').then((m) => ({ default: m.RoomPage })),
);
/** 新建对话页：2026-11-08 起由 WorkbenchPage 在右侧详情区内渲染
 *  （不再独占整页），因此这里不需要单独的 lazy 入口。 */
/** /chat 与 /chat-classic 共用的加载态 */
function ChatRouteFallback() {
  return (
    <div
      className="flex h-full items-center justify-center text-sm text-muted-foreground motion-safe:animate-pulse"
      role="status"
      aria-live="polite"
    >
      正在加载会话…
    </div>
  );
}
/**
 * `/chat` 的版本选择器（docs/109）：
 *   - rooms（默认）：`WorkbenchPage` → `AiWorkbench`，扁平列表 + 房间看板；
 *   - classic：`ChatPage`，经典工作区栏 + 对话列表。
 *
 * 只切换页面组装方式，路由参数（groupFolder）原样交给对应页面，
 * 同一份 URL 在两个版本之间切换不会丢选中项。
 */
function ChatHomeRoute() {
  const { layout } = useChatLayout();
  const roomV2 = useFeatureFlag('roomV2');
  const { groupFolder } = useParams<{ groupFolder?: string }>();

  // docs/113：roomV2 on 时只有一种形态（房间版工作台，左栏已换成对话列表），
  // 忽略旧的 layout 偏好；关 flag 则完整回到经典版/房间版切换（回滚路径）。
  if (roomV2) return <WorkbenchPage />;

  if (layout === 'classic') {
    // docs/228：经典版原本把 /chat/new 重定向回 /chat，导致「叫它来帮忙」
    // 弹回已有会话、看不到新对话页。现在显式 /chat/new 交给 WorkbenchPage
    // （它支持 isNewConversation，左侧列表常驻），只对这条深链生效；
    // 经典版日常 /chat 仍走 ChatPage，不变。
    if (groupFolder === 'new') return <WorkbenchPage />;
    return <ChatPage />;
  }

  return <WorkbenchPage />;
}

/**
 * `/room/:folder` 同样受版本约束：经典版下房间实验关闭，
 * 直接把收藏的房间直链落回对应工作区的普通对话页，不停在没有入口的实验页。
 */
function RoomHomeRoute() {
  const { layout } = useChatLayout();
  const roomV2 = useFeatureFlag('roomV2');
  const { folder } = useParams<{ folder?: string }>();

  // docs/113：新形态没有「进房间」这个动作，roomV2 on 直链落回对话。
  if (roomV2) {
    return (
      <Navigate
        to={folder ? `/chat/${encodeURIComponent(folder)}` : '/chat'}
        replace
      />
    );
  }

  if (layout === 'classic') {
    return (
      <Navigate
        to={folder ? `/chat/${encodeURIComponent(folder)}` : '/chat'}
        replace
      />
    );
  }

  return <RoomPage />;
}

const LoginPage = lazy(() =>
  import('./pages/LoginPage').then((m) => ({ default: m.LoginPage })),
);
const RegisterPage = lazy(() =>
  import('./pages/RegisterPage').then((m) => ({ default: m.RegisterPage })),
);
const SetupPage = lazy(() =>
  import('./pages/SetupPage').then((m) => ({ default: m.SetupPage })),
);
const SetupProvidersPage = lazy(() =>
  import('./pages/SetupProvidersPage').then((m) => ({
    default: m.SetupProvidersPage,
  })),
);
const SetupChannelsPage = lazy(() =>
  import('./pages/SetupChannelsPage').then((m) => ({
    default: m.SetupChannelsPage,
  })),
);
const AppLayout = lazy(() =>
  import('./components/layout/AppLayout').then((m) => ({
    default: m.AppLayout,
  })),
);

// Start the expensive chat split as soon as the entry executes, but only for
// the default/chat routes. Static HTML modulepreloads made login, setup, tasks,
// and memory download ChatPage + MarkdownRenderer even when never used.
if (
  typeof window !== 'undefined' &&
  shouldPreloadChatRoute(
    window.location.pathname,
    window.location.hash,
    APP_BASE,
  )
) {
  void loadChatPage();
}
const SettingsPage = lazy(() =>
  import('./pages/SettingsPage').then((m) => ({ default: m.SettingsPage })),
);
const AgentProfilesPage = lazy(() =>
  import('./pages/AgentProfilesPage').then((m) => ({
    default: m.AgentProfilesPage,
  })),
);
const UsagePage = lazy(() =>
  import('./pages/UsagePage').then((m) => ({ default: m.UsagePage })),
);
const CreditsCenterPage = lazy(() => import('./pages/CreditsCenterPage'));
const AcademyPage = lazy(() => import('./pages/AcademyPage'));
const CreditsAdminPage = lazy(() => import('./pages/CreditsAdminPage'));
const OrgManagePage = lazy(() => import('./pages/OrgManagePage'));
const OrgsAdminPage = lazy(() => import('./pages/OrgsAdminPage'));
// 三施智能管理后台 · 业务层（新建，接底座 /admin/v1 + /base-sdk/v1）
const AdminOrgsPage = lazy(() => import('./pages/admin/AdminOrgsPage'));
const AdminAccountsPage = lazy(() => import('./pages/admin/AdminAccountsPage'));
const AdminCreditsPage = lazy(() => import('./pages/admin/AdminCreditsPage'));
const AdminAgentsPage = lazy(() => import('./pages/admin/AdminAgentsPage'));
const AdminDispatchPage = lazy(() => import('./pages/admin/AdminDispatchPage'));
const AdminCollabPage = lazy(() => import('./pages/admin/AdminCollabPage'));
// 派活：一条任务的两端（底座 tasks 表的唯一可视面）。与 /collab（智能体群聊记录）
// 和 /todo-center（本地 business store）是三个不同数据源，别互相替代。
const HandoffPage = lazy(() =>
  import('./pages/HandoffPage').then((m) => ({ default: m.HandoffPage })),
);
// 智能应用：一个公司工作台里的台里多应用（Odoo / CRM / 营销 / 视频）。
const AppsPage = lazy(() => import('./pages/AppsPage'));
// 智能ERP 模块导航（92 号）：origin=odoo 的配方在列表上合并成一个应用，模块在这一页里开。
// 注意与下面的 `pages/ErpPage`（/erp，走 /api/erp/* 的另一套数据）区分，两者不是同一件事。
const SmartErpPage = lazy(() => import('./pages/erp/SmartErpPage'));
// 智能应用形态演示：图片工坊（应用自己的界面：工作台/智能体/自动化 + 自定义内容）。
// 全屏接管，不套 AppLayout 全局侧栏（59 §十五）。
const ImageAppPage = lazy(() => import('./pages/ImageAppPage'));
// 智能应用形态演示：CRM 客户管理（从 Odoo 拆出的模块，59 §十六）。
const CrmAppPage = lazy(() => import('./pages/CrmAppPage'));
// 通用智能应用工厂入口：任何有配方的 Odoo 模块都能通过 /app/f/:appKey 打开，前端零改动。
const GenericAppPage = lazy(() => import('./factory/GenericAppPage'));
// 智能ERP 的模块页（92 号 §九′）：模块挂在 /apps/erp/:appKey 下，左栏内切模块，不跳出去。
const ErpModulePage = lazy(() => import('./pages/erp/ErpModulePage'));
// 智能业务 · 纯业务页（docs/101）：主导航「智能业务」里的模块走这里，不套应用外壳。
const BusinessPage = lazy(() => import('./factory/BusinessPage'));
// 我的组织（前台 · 所有人）；组织管理的 6 个页面已收进设置页，
// 由 SettingsPage 自己 lazy 加载，这里不再声明。
const MyOrgsPage = lazy(() => import('./pages/org/MyOrgsPage'));

// 三施智能 · 平台管理后台（独立账号 / 独立登录口 / 独立外壳）。
// 与前台那套（/login + AppLayout + 用户端智能体）完全分开：
// 两边各自问各自的接口（/console/v1/auth/me vs /api/auth/me），互不兑换。
const ConsoleLoginPage = lazy(() => import('./pages/console/ConsoleLoginPage'));
const ConsoleHomePage = lazy(() => import('./pages/console/ConsoleHomePage'));
const ConsoleOperatorsPage = lazy(
  () => import('./pages/console/ConsoleOperatorsPage'),
);
// 平台注册表（31 号 B 节）：能力 / 服务 / 应用审核，端点已齐，这里补 UI 入口。
const ConsoleCapabilitiesPage = lazy(
  () => import('./pages/console/ConsoleCapabilitiesPage'),
);
const ConsoleServicesPage = lazy(
  () => import('./pages/console/ConsoleServicesPage'),
);
const ConsoleAppReviewsPage = lazy(
  () => import('./pages/console/ConsoleAppReviewsPage'),
);
const ConsoleAppMarketPage = lazy(
  () => import('./pages/console/ConsoleAppMarketPage'),
);
const ConsoleLayout = lazy(() =>
  import('./components/console/ConsoleLayout').then((m) => ({
    default: m.ConsoleLayout,
  })),
);
const ConsoleGuard = lazy(() =>
  import('./components/console/ConsoleGuard').then((m) => ({
    default: m.ConsoleGuard,
  })),
);
// 2026-11-26 docs/201 §18：知识库已模块化到 modules/knowledge（模块对外只暴露 index）。
const KnowledgePage = lazy(() =>
  import('./modules/knowledge').then((m) => ({ default: m.KnowledgePage })),
);
// 2026-11-26 docs/201 §9：方案库从知识库移出 —— 它是「给某个客户的方案」，
// 有 customer_type / related_customer_id，跟着客户走，不是人写的知识条目。
const ProposalLibraryPage = lazy(() =>
  import('./pages/ProposalLibraryPage').then((m) => ({
    default: m.ProposalLibraryPage,
  })),
);
/* 海江知识库（2026-12-14）：三类资产分库 + 统一检索，与平台通用知识库 /knowledge 并存 */
const HaiKbPage = lazy(() => import('./modules/knowledge/HaiKbPage'));

const CrmPage = lazy(() =>
  import('./pages/CrmPage').then((m) => ({ default: m.CrmPage })),
);
/** 【docs/142 P1】客户 360 整页：点客户名进入，替代抽屉装不下的 9 个 tab */
const CrmCustomer360Page = lazy(() =>
  import('./components/crm/CrmCustomer360Page').then((m) => ({
    default: m.CrmCustomer360Page,
  })),
);
/** 【docs/142 P1】供应商 360 整页：点供应商名进入 */
const Supplier360Page = lazy(() =>
  import('./components/erp/Supplier360Page').then((m) => ({
    default: m.Supplier360Page,
  })),
);
const PurchaseOrderDetailPage = lazy(() =>
  import('./components/erp/PurchaseOrderDetailPage').then((m) => ({
    default: m.default,
  })),
);
const NewSalesOrderPage = lazy(() => import('./pages/NewSalesOrderPage'));
const NewInquiryPage = lazy(() => import('./pages/NewInquiryPage'));
const NewQuotationPage = lazy(() => import('./pages/NewQuotationPage'));
const SalesOrderDetailPage = lazy(() =>
  import('./pages/SalesOrderDetailPage').then((m) => ({
    default: m.default,
  })),
);
// 【docs/145 §2.1】询盘 / 报价详情整页（原型 inquiryDetailPage / quoteDetailPage）
const InquiryDetailPage = lazy(() =>
  import('./pages/InquiryDetailPage').then((m) => ({ default: m.default })),
);
const QuotationDetailPage = lazy(() =>
  import('./pages/QuotationDetailPage').then((m) => ({ default: m.default })),
);
// 【docs/145 §2.1】网站内容详情整页（原型 contentDetailPage）
const ContentDetailPage = lazy(() =>
  import('./pages/ContentDetailPage').then((m) => ({ default: m.default })),
);
// 【docs/145 §2.1】单份单证详情整页（原型 docDetailPage）
const DocDetailPage = lazy(() =>
  import('./pages/DocDetailPage').then((m) => ({ default: m.default })),
);
// 【docs/145 §2.1】应收详情整页（原型 receivableDetailPage）
const ReceivableDetailPage = lazy(() =>
  import('./pages/ReceivableDetailPage').then((m) => ({ default: m.default })),
);
const DevicesPage = lazy(() =>
  import('./pages/DevicesPage').then((m) => ({ default: m.DevicesPage })),
);
// 【D5 翻案 2026-11-24】看板改回原型固定版式 BusinessDashboardPage。
// 旧 CockpitDashboard（可拖拽驾驶舱）源码保留但不挂载，日后要恢复改这里即可。
const DashboardPage = lazy(() => import('./pages/dashboard/BusinessDashboardPage'));
const DigitalStaffPage = lazy(() =>
  import('./pages/DigitalStaffPage').then((m) => ({
    default: m.DigitalStaffPage,
  })),
);
const DigitalStaffDetailPage = lazy(() =>
  import('./pages/DigitalStaffDetailPage').then((m) => ({
    default: m.DigitalStaffDetailPage,
  })),
);
const ProjectsPage = lazy(() =>
  import('./pages/ProjectsPage').then((m) => ({ default: m.ProjectsPage })),
);
const TodoCenterPage = lazy(() =>
  import('./pages/TodoCenterPage').then((m) => ({
    default: m.TodoCenterPage,
  })),
);
const EmailBusinessPage = lazy(() =>
  import('./modules/mail').then((m) => ({
    default: m.EmailBusinessPage,
  })),
);
const SocialBusinessPage = lazy(() =>
  import('./modules/social').then((m) => ({
    default: m.default,
  })),
);
// 【docs/145 §2.1】原型 socialPostDetailPage：单条内容的整页详情。
// 与 /social/posts/new 并存（静态段优先匹配），不会把 "new" 当内容 id。
const SocialPostDetailPage = lazy(() =>
  import('./modules/social').then((m) => ({
    default: m.SocialPostDetailPage,
  })),
);
// 【docs/145 §2.1】原型 emailCampaignDetailPage：单封活动的整页详情。
const MailCampaignDetailPage = lazy(() =>
  import('./pages/MailCampaignDetailPage').then((m) => ({
    default: m.MailCampaignDetailPage,
  })),
);
const FinancePage = lazy(() =>
  import('./pages/FinancePage').then((m) => ({
    default: m.default,
  })),
);
/** 新增业务模块（docs/226 §19）：报销 / 人事 / 伙伴管理，前端自包含、不接后端。 */
const ExpensePage = lazy(() =>
  import('./modules/ExpensePage').then((m) => ({ default: m.default })),
);
const HrPage = lazy(() =>
  import('./modules/HrPage').then((m) => ({ default: m.default })),
);
const PartnerPage = lazy(() =>
  import('./modules/PartnerPage').then((m) => ({ default: m.default })),
);
/** 标书线索（2026-12-10 海江演示）：与伙伴管理同级，同一套 ModuleUI 壳。 */
const LeadsPage = lazy(() =>
  import('./modules/LeadsPage').then((m) => ({ default: m.default })),
);
/** 物料估量（2026-12-10 海江演示）：与招投标同壳，一行一个待估量项目。 */
const MaterialsPage = lazy(() =>
  import('./modules/MaterialsPage').then((m) => ({ default: m.default })),
);
const GrowthPage = lazy(() =>
  import('./pages/GrowthPage').then((m) => ({
    default: m.default,
  })),
);
const WebsitePage = lazy(() =>
  import('./modules/website').then((m) => ({
    default: m.default,
  })),
);
const OrderCenterPage = lazy(() =>
  import('./pages/OrderCenterPage').then((m) => ({
    default: m.OrderCenterPage,
  })),
);
const DocumentsCenterPage = lazy(() =>
  import('./pages/DocumentsCenterPage').then((m) => ({
    default: m.DocumentsCenterPage,
  })),
);
// docs/142 P0 第二批：单证包详情 / 新建 / 模板与规则
const DocPackageDetailPage = lazy(() =>
  import('./components/documents/DocPackageDetailPage').then((m) => ({
    default: m.DocPackageDetailPage,
  })),
);
const NewDocPackagePage = lazy(() =>
  import('./components/documents/NewDocPackagePage').then((m) => ({
    default: m.NewDocPackagePage,
  })),
);
const DocTemplatesPage = lazy(() =>
  import('./components/documents/DocTemplatesPage').then((m) => ({
    default: m.DocTemplatesPage,
  })),
);
const AutomationCenterPage = lazy(() =>
  import('./pages/AutomationCenterPage').then((m) => ({
    default: m.AutomationCenterPage,
  })),
);
const ErpPage = lazy(() =>
  import('./pages/ErpPage').then((m) => ({
    default: m.ErpPage,
  })),
);
// 【docs/145 §2.0】采购板块第 2 个标签「询价协作」（原型 collabListPage）。
// 独立页而不是 ErpPage 的一个 tab：它有自己的 URL（/erp/collabs），
// 且数据源是询盘、与 ErpPage 的 /api/erp/* 那套无关。
const SourcingCollabPage = lazy(() => import('./pages/SourcingCollabPage'));
// These four were the only synchronous authed routes left. CapabilitiesPage in
// particular statically pulls SkillsPage → MarkdownRenderer → KaTeX +
// highlight.js, which hoisted that whole chain into the entry chunk (~1.74MB
// raw, 517KB gzip) and made even /login download it.
const MemoryPage = lazy(() =>
  import('./pages/MemoryPage').then((m) => ({ default: m.MemoryPage })),
);
const UsersPage = lazy(() =>
  import('./pages/UsersPage').then((m) => ({ default: m.UsersPage })),
);
const MonitorPage = lazy(() =>
  import('./pages/MonitorPage').then((m) => ({ default: m.MonitorPage })),
);
const CapabilitiesPage = lazy(() =>
  import('./pages/CapabilitiesPage').then((m) => ({
    default: m.CapabilitiesPage,
  })),
);

function UsageRouteFallback() {
  return (
    <div
      className="min-h-full px-4 py-5 sm:px-6 lg:px-8 lg:py-8"
      role="status"
      aria-live="polite"
    >
      <div className="mx-auto max-w-7xl rounded-xl border border-border bg-card/40 p-6 text-sm text-muted-foreground motion-safe:animate-pulse">
        正在加载用量分析…
      </div>
    </div>
  );
}

function AgentProfilesRouteFallback() {
  return (
    <div
      className="min-h-full px-4 py-5 sm:px-6 lg:px-8 lg:py-8"
      role="status"
      aria-live="polite"
    >
      <div className="mx-auto max-w-6xl rounded-xl border border-border bg-card/40 p-6 text-sm text-muted-foreground motion-safe:animate-pulse">
        正在加载智能体设置…
      </div>
    </div>
  );
}

/**
 * 懒加载路由的通用占位（页头占位 + 内容骨架）。
 * 首访 chunk 未缓存时避免出现纯白屏：保留 role=status 供读屏器播报，
 * 同时用骨架块给出「页面正在加载」的视觉反馈。
 */
function ShellFallback() {
  return (
    <div
      // 与 PageShell/页面壳同一套 padding（px-4 / lg:px-6），保证加载态→内容态左边缘一致（差 ≤1px）
      className="min-h-[70vh] px-4 py-5 text-sm text-muted-foreground lg:px-6 lg:py-6"
      role="status"
      aria-live="polite"
      data-testid="shell-fallback"
    >
      {/* 【2026-11-23】不再限 max-w-7xl：加载态与内容态必须同一条左边缘，
          否则每次懒加载都会看到内容从 1280 居中跳到全宽。 */}
      <div>
        <div className="h-7 w-40 max-w-full rounded-md bg-muted motion-safe:animate-pulse" />
        <div className="mt-3 h-4 w-64 max-w-full rounded bg-muted/70 motion-safe:animate-pulse" />
        <div className="mt-6 rounded-xl border border-border bg-card/40 p-6">
          <p className="motion-safe:animate-pulse">正在加载…</p>
          <div className="mt-4 space-y-3">
            <div className="h-4 w-1/3 max-w-full rounded bg-muted motion-safe:animate-pulse" />
            <div className="h-4 w-2/3 max-w-full rounded bg-muted/70 motion-safe:animate-pulse" />
            <div className="h-4 w-1/2 max-w-full rounded bg-muted/70 motion-safe:animate-pulse" />
          </div>
        </div>
      </div>
    </div>
  );
}

function lazyShell(element: ReactNode) {
  return <Suspense fallback={<ShellFallback />}>{element}</Suspense>;
}

// 工厂通用应用入口：appKey 来自 URL，新增模块不需要改这里（T3 零代码验证点）。
function FactoryAppRoute() {
  const { appKey = 'crm' } = useParams();
  return <GenericAppPage appKey={appKey} />;
}

const appRoutes = createRoutesFromElements(
  <>
    {/* Public Routes */}
    <Route path="/login" element={lazyShell(<LoginPage />)} />
    <Route path="/register" element={lazyShell(<RegisterPage />)} />
    <Route path="/setup" element={lazyShell(<SetupPage />)} />
    <Route
      path="/setup/providers"
      element={<AuthGuard>{lazyShell(<SetupProvidersPage />)}</AuthGuard>}
    />
    <Route
      path="/setup/channels"
      element={<AuthGuard>{lazyShell(<SetupChannelsPage />)}</AuthGuard>}
    />

    {/* ── 后台（平台管理端）：独立登录口 + 独立账号 + 独立外壳 ────────────
        它不在 AuthGuard 底下 —— 进后台不要求先登录前台（那是另一套账号）。
        反过来，前台账号也进不来：ConsoleGuard 问的是 /console/v1/auth/me。 */}
    <Route path="/console/login" element={lazyShell(<ConsoleLoginPage />)} />
    <Route
      path="/console"
      element={
        <Suspense fallback={<ShellFallback />}>
          <ConsoleGuard>
            <Suspense fallback={<ShellFallback />}>
              <ConsoleLayout />
            </Suspense>
          </ConsoleGuard>
        </Suspense>
      }
    >
      <Route index element={lazyShell(<ConsoleHomePage />)} />
      <Route path="orgs" element={lazyShell(<AdminOrgsPage />)} />
      <Route path="operators" element={lazyShell(<ConsoleOperatorsPage />)} />
      <Route path="capabilities" element={lazyShell(<ConsoleCapabilitiesPage />)} />
      <Route path="services" element={lazyShell(<ConsoleServicesPage />)} />
      <Route path="reviews" element={lazyShell(<ConsoleAppReviewsPage />)} />
      <Route path="market" element={lazyShell(<ConsoleAppMarketPage />)} />
      <Route path="accounts" element={lazyShell(<AdminAccountsPage />)} />
      <Route path="credits" element={lazyShell(<AdminCreditsPage />)} />
      <Route path="agents" element={lazyShell(<AdminAgentsPage />)} />
      <Route path="dispatch" element={lazyShell(<AdminDispatchPage />)} />
    </Route>

    {/* 旧链接兜底：以前 /admin/xxx 是前台里的管理页，现在整体搬到 /console/xxx */}
    <Route path="/admin/*" element={<AdminLegacyRedirect />} />

    {/* 智能应用形态演示：应用自己的全屏界面（左边工作台/智能体/自动化 + 右边自定义内容）。
        单独挂在 AuthGuard 下、不套 AppLayout —— 因为"左边导航"是应用自己的三项，
        套上底座全局侧栏就变成两层导航，语义错了（59 §十五）。 */}
    <Route path="/app/image" element={<AuthGuard>{lazyShell(<ImageAppPage />)}</AuthGuard>} />
    <Route path="/app/crm" element={<AuthGuard>{lazyShell(<CrmAppPage />)}</AuthGuard>} />
    <Route path="/app/f/:appKey" element={<AuthGuard>{lazyShell(<FactoryAppRoute />)}</AuthGuard>} />
    {/* /workbench 是外壳里"返回工作台"的落点（70 号）。工作台实际由 /chat 承载，
        这里只做语义别名：应用返回不该丢组织上下文（组织在 localStorage + X-Base-Org，不在 URL）。 */}
    <Route path="/workbench" element={<Navigate to="/chat" replace />} />

    {/* Protected Routes with Layout */}
    <Route element={<AuthGuard>{lazyShell(<AppLayout />)}</AuthGuard>}>
      {/* 工作台：形态由「工作台版本」偏好决定（docs/109）。
          🔴 `/chat/new` 必须走这条动态路由，让 `groupFolder === 'new'`，
          WorkbenchPage 据此只在右侧详情区渲染 NewConversationPage、左侧列表常驻。
          不要再加 `/chat/new` 静态路由：静态段不带参数 ⇒ useParams() 拿不到
          groupFolder ⇒ isNewConversation 恒 false ⇒ 新建页根本不挂载。 */}
      <Route
        path="/chat/:groupFolder?"
        element={
          <Suspense fallback={<ChatRouteFallback />}>
            <ChatHomeRoute />
          </Suspense>
        }
      />
      {/* 固定直链：始终经典版，切形态出问题时一条 URL 就能回。 */}
      <Route
        path="/chat-classic/:groupFolder?"
        element={
          <Suspense fallback={<ChatRouteFallback />}>
            <ChatPage />
          </Suspense>
        }
      />
      {/* 房间页：整页进房，不含对话列表与右侧看板（docs/85 §3.2）。
          经典版下这里重定向回工作区的普通对话页，收藏的直链不会落到空页。 */}
      <Route
        path="/room/:folder"
        element={
          <Suspense fallback={<ChatRouteFallback />}>
            <RoomHomeRoute />
          </Suspense>
        }
      />
      <Route path="/" element={<MobileHomeRoute />} />
      <Route path="/me" element={<MobileMeRoute />} />
      <Route path="/groups" element={<Navigate to="/chat" replace />} />
      <Route
        path="/agent-profiles"
        element={
          <Suspense fallback={<AgentProfilesRouteFallback />}>
            <AgentProfilesPage />
          </Suspense>
        }
      />
      {/* 定时任务管理已并入自动化中心（docs/201 §11，页签已取消）；
          旧链接落到「自动化」，行操作与回收站都在那里 */}
      <Route path="/tasks" element={<Navigate to="/automation" replace />} />
      <Route
        path="/monitor"
        element={
          <AuthGuard requiredPermission="manage_system_config">
            <Suspense fallback={<ShellFallback />}>
              <MonitorPage />
            </Suspense>
          </AuthGuard>
        }
      />
      {/* 用量页（P0-5 收敛）：token 数据仅管理员可见 */}
      <Route
        path="/usage"
        element={
          <AuthGuard requiredPermission="manage_system_config">
            <Suspense fallback={<UsageRouteFallback />}>
              <UsagePage />
            </Suspense>
          </AuthGuard>
        }
      />
      {/* 【T09④】/billing 下线（方案 A）：旧 USD 账单界面退出路由。
          BillingPage 组件文件保留不删（将来回切 USD 模式可直接复用）。
          admin（有 manage_billing 权限）→ 积分运营后台；其他 → AI 工作台。 */}
      <Route
        path="/billing"
        element={
          <AuthGuard requiredPermission="manage_billing">
            <BillingLegacyRedirect />
          </AuthGuard>
        }
      />
      {/* 外贸学院（T12）：全员可用 */}
      <Route
        path="/academy"
        element={
          <Suspense fallback={<ShellFallback />}>
            <AcademyPage />
          </Suspense>
        }
      />
      {/* 积分中心（P0-3 客户侧）：全员可用 */}
      <Route
        path="/credits"
        element={
          <Suspense fallback={<ShellFallback />}>
            <CreditsCenterPage />
          </Suspense>
        }
      />
      {/* 积分运营后台（P0-2/4/7/8/10/11 管理侧） */}
      <Route
        path="/credits-admin"
        element={
          <AuthGuard requiredPermission="manage_billing">
            <Suspense fallback={<ShellFallback />}>
              <CreditsAdminPage />
            </Suspense>
          </AuthGuard>
        }
      />
      {/* 组织管理（多席位 P0-11：org_owner 专属）—— 原版页面挪到 /org-legacy。
          2026-11-14 第二轮：/org 改成三施自己的「组织管理」首页。
          原因：多席位那套判据是 org_role=org_owner，而当前实例的引擎用户
          org_role 为空（单租户形态），这页对真实管理员反而显示「无权限」。
          原版页面一行没改，需要时 /org-legacy 仍能打开，方便对照。 */}
      <Route
        path="/org-legacy"
        element={
          <Suspense fallback={<ShellFallback />}>
            <OrgManagePage />
          </Suspense>
        }
      />
      {/* 客户组织后台（多席位 P0-12 管理侧） */}
      <Route
        path="/orgs-admin"
        element={
          <AuthGuard requiredPermission="manage_billing">
            <Suspense fallback={<ShellFallback />}>
              <OrgsAdminPage />
            </Suspense>
          </AuthGuard>
        }
      />
      {/* 智能体协作记录：这是**用户端**的东西（我自己那几个智能体怎么互相派活），
          不是平台管理数据，所以留在前台。原路径 /admin/collab 由 AdminLegacyRedirect 兜。 */}
      <Route path="/collab" element={lazyShell(<AdminCollabPage />)} />
      {/* 派活：直连底座 tasks 表的两端（收到的 / 发出的）。这是「派活→接活→回读」
          那条链唯一的可视面 —— /collab 看的是智能体群聊讨论，/todo-center 看的是
          本地 store，两者都不读 tasks 表。 */}
      <Route path="/handoff" element={lazyShell(<HandoffPage />)} />
      {/* 智能应用：台里的 Odoo / CRM / 营销 / 视频，共用底座身份与智能层。 */}
      <Route path="/apps" element={lazyShell(<AppsPage />)} />
      <Route path="/apps/erp" element={lazyShell(<SmartErpPage />)} />
      {/* 模块页留在 ERP 命名空间内：切模块只换末段，URL 与外壳都不离开这个应用。
          /app/f/:appKey 仍保留（老链接兜底），但不再是任何入口的目标。 */}
      <Route path="/apps/erp/:appKey" element={lazyShell(<ErpModulePage />)} />

      {/* 智能业务（docs/101）：Odoo 模块的主入口，主导航「智能业务」点进来。
          纯业务页，不套应用外壳；/apps/erp/:appKey 旧路径保留兼容不 404。 */}
      <Route path="/biz/:appKey" element={lazyShell(<BusinessPage />)} />

      {/* 我的组织（前台 · 所有人）────────────────────────────────────────
          2026-11-14 第三轮：组织像群组。建组、加入、切组、看成员，谁都能用，
          所以这一页**不加 requireAdmin** —— 一个还没进任何组的人也要能建第一个。
          下面是「组织管理」，只对当前所在组织的 owner/admin 出现。 */}
      <Route path="/orgs" element={lazyShell(<MyOrgsPage />)} />

      {/* ── 组织管理（2026-11-20 收进「设置」）────────────────────────────
          页面组件已搬到 SettingsPage 的「组织管理」分组直接渲染。
          这些旧路径只做跳转，保证：① 老书签不 404；② 页面内原有的
          <Link to="/org/accounts"> 等链接会落回设置页对应 tab，不会跳出去。 */}
      <Route path="/org" element={<Navigate to="/settings?tab=org-overview" replace />} />
      <Route
        path="/org/connected-apps"
        element={<Navigate to="/settings?tab=org-apps" replace />}
      />
      <Route
        path="/org/accounts"
        element={<Navigate to="/settings?tab=org-accounts" replace />}
      />
      <Route
        path="/org/permissions"
        element={<Navigate to="/settings?tab=org-permissions" replace />}
      />
      <Route
        path="/org/credits"
        element={<Navigate to="/settings?tab=org-credits" replace />}
      />
      <Route
        path="/org/agents"
        element={<Navigate to="/settings?tab=org-agents" replace />}
      />
      <Route
        path="/org/dispatch"
        element={
          <AuthGuard requireAdmin>{lazyShell(<AdminDispatchPage />)}</AuthGuard>
        }
      />
      <Route
        path="/memory"
        element={
          <Suspense fallback={<ShellFallback />}>
            <MemoryPage />
          </Suspense>
        }
      />
      <Route
        path="/capabilities/:section?"
        element={
          <Suspense fallback={<ShellFallback />}>
            <CapabilitiesPage />
          </Suspense>
        }
      />
      <Route
        path="/knowledge"
        element={
          <Suspense fallback={<ShellFallback />}>
            <KnowledgePage />
          </Suspense>
        }
      />
      <Route
        path="/digital-staff"
        element={
          <Suspense fallback={<ShellFallback />}>
            <DigitalStaffPage />
          </Suspense>
        }
      />
      <Route
        path="/digital-staff/:id"
        element={
          <Suspense fallback={<ShellFallback />}>
            <DigitalStaffDetailPage />
          </Suspense>
        }
      />
      <Route
        path="/crm"
        element={
          <Suspense fallback={<ShellFallback />}>
            <CrmPage />
          </Suspense>
        }
      />
      {/* 【docs/137 第二轮】原型 CRM 四个标签 = 四个独立 URL 页面，均可独立打开/刷新/收藏。
          四个 path 都渲染同一个 CrmPage，由它按 location.pathname 决定渲染哪个视图，
          复用现有真实数据与能力，不造新页面。 */}
      {/* 2026-11-26 docs/201 §9：方案库从知识库移出，挂到「客户与商机」——
          它是「给某个客户的方案」（有 customer_type / related_customer_id），
          不是人写的知识条目。渲染独立页面，不经过 CrmPage（CrmPage 只认那四个视图）。 */}
      <Route
        path="/crm/proposals"
        element={
          <Suspense fallback={<ShellFallback />}>
            <ProposalLibraryPage />
          </Suspense>
        }
      />
      <Route
        path="/crm/customers"
        element={
          <Suspense fallback={<ShellFallback />}>
            <CrmPage />
          </Suspense>
        }
      />
      {/* 【docs/145 §2.0】原型 /crm/customers/new 是独立的新建客户页（newCustomerPage）。
          我们的新建客户是 Dialog，所以这条 URL 带上 state 回列表页，由 CrmPage 开表单。
          没有这条时 `/crm/customers/:id` 会把 "new" 当客户 id 去查，页面显示
          「没有找到该客户」—— 比 404 更误导。react-router v6 按静态段优先匹配，
          这条本来就会赢过 `:id`，写在这里是为了让人一眼看到两条的关系。 */}
      <Route
        path="/crm/customers/new"
        element={<Navigate to="/crm/customers" state={{ newCustomer: true }} replace />}
      />
      <Route
        path="/crm/customers/:id"
        element={
          <Suspense fallback={<ShellFallback />}>
            <CrmCustomer360Page />
          </Suspense>
        }
      />
      <Route
        path="/crm/pool"
        element={
          <Suspense fallback={<ShellFallback />}>
            <CrmPage />
          </Suspense>
        }
      />
      <Route
        path="/crm/opportunities"
        element={
          <Suspense fallback={<ShellFallback />}>
            <CrmPage />
          </Suspense>
        }
      />
      <Route
        path="/devices"
        element={
          <Suspense fallback={<ShellFallback />}>
            <DevicesPage />
          </Suspense>
        }
      />
      <Route
        path="/dashboard"
        element={
          <Suspense fallback={<ShellFallback />}>
            <DashboardPage />
          </Suspense>
        }
      />
      <Route
        path="/projects"
        element={
          <Suspense fallback={<ShellFallback />}>
            <ProjectsPage />
          </Suspense>
        }
      />
      {/* 原型 `/projects/new` 是独立整页（newProjectPage）。我们的新建项目是列表页
          对话框，所以这条 URL 也挂列表页，由 ProjectsPage 读 pathname 自动开表单 ——
          不做成独立的 /projects/new 空页。 */}
      <Route
        path="/projects/new"
        element={
          <Suspense fallback={<ShellFallback />}>
            <ProjectsPage />
          </Suspense>
        }
      />
      <Route
        path="/todo-center"
        element={
          <Suspense fallback={<ShellFallback />}>
            <TodoCenterPage />
          </Suspense>
        }
      />
      {/* 【docs/140】增长总览：聚合邮件/社媒/官网三块数据。11-26 起归入智能应用组（docs/193）。
          此前这条路由是 redirect 到 /email-business 的空壳（避免死链），页面落地后改指真页。 */}
      <Route
        path="/growth"
        element={
          <Suspense fallback={<ShellFallback />}>
            <GrowthPage />
          </Suspense>
        }
      />
      <Route
        path="/email-business"
        element={
          <Suspense fallback={<ShellFallback />}>
            <EmailBusinessPage />
          </Suspense>
        }
      />
      <Route
        path="/social"
        element={
          <Suspense fallback={<ShellFallback />}>
            <SocialBusinessPage />
          </Suspense>
        }
      />
      {/* 原型这三条是社媒的独立页：/social/posts/new（新建帖子）、/social/accounts
          （账号）、/social/analytics（数据分析）。我们是同页五页签，按 pathname
          选页签；analytics 没有回传数据源，落总览并在页内说明缺什么（不造 KPI）。 */}
      {['/social/posts/new', '/social/accounts', '/social/analytics'].map((path) => (
        <Route
          key={path}
          path={path}
          element={
            <Suspense fallback={<ShellFallback />}>
              <SocialBusinessPage />
            </Suspense>
          }
        />
      ))}
      {/* 单条内容详情：列表页卡片右上角「详情」进入。 */}
      <Route
        path="/social/posts/:id"
        element={
          <Suspense fallback={<ShellFallback />}>
            <SocialPostDetailPage />
          </Suspense>
        }
      />
      {/* 邮件活动详情：列表页活动名进入。 */}
      <Route
        path="/email/campaigns/:id"
        element={
          <Suspense fallback={<ShellFallback />}>
            <MailCampaignDetailPage />
          </Suspense>
        }
      />
      {/* 原型的 /email/campaigns/new（新建活动整页）与 /email/inbox（IMAP 收件箱）。
          走 Navigate + query 而不是直接挂载：这样 pathname 仍是 /email-business，
          板块导航和「邮件营销」标签的高亮才不会丢。页面按 query 打开对话框/滚到对应区。 */}
      <Route
        path="/email/campaigns/new"
        element={<Navigate to="/email-business?new=campaign" replace />}
      />
      <Route path="/email/inbox" element={<Navigate to="/email-business?inbox=1" replace />} />
      <Route
        path="/finance"
        element={
          <Suspense fallback={<ShellFallback />}>
            <FinancePage />
          </Suspense>
        }
      />
      {/* 【docs/139】财务台账独立 URL，都由 FinancePage 按 pathname 分派。
          【docs/142 §7.5】补齐现金流与盈利两页——原型 6 个标签现已全部有路由。 */}
      {['/finance/cashflow', '/finance/profitability', '/finance/invoices', '/finance/payments', '/finance/receivables'].map((path) => (
        <Route
          key={path}
          path={path}
          element={
            <Suspense fallback={<ShellFallback />}>
              <FinancePage />
            </Suspense>
          }
        />
      ))}
      {/* 【docs/145 §2.1】应收详情整页（原型 receivableDetailPage） */}
      <Route
        path="/finance/receivables/:id"
        element={
          <Suspense fallback={<ShellFallback />}>
            <ReceivableDetailPage />
          </Suspense>
        }
      />
      {/* 【docs/226 §19】报销 / 人事 / 伙伴管理：前端页面，含顶栏与本地交互。 */}
      <Route
        path="/expense"
        element={
          <Suspense fallback={<ShellFallback />}>
            <ExpensePage />
          </Suspense>
        }
      />
      <Route
        path="/hr"
        element={
          <Suspense fallback={<ShellFallback />}>
            <HrPage />
          </Suspense>
        }
      />
      <Route
        path="/partners"
        element={
          <Suspense fallback={<ShellFallback />}>
            <PartnerPage />
          </Suspense>
        }
      />
      {/* 海江知识库：三类资产（投标素材 / 材质参数 / 证照效期） */}
      <Route
        path="/kb"
        element={
          <Suspense fallback={<ShellFallback />}>
            <HaiKbPage />
          </Suspense>
        }
      />
      {/* 标书线索：平台内页面（左侧主导航照常在），数据来自每天 08:30 的采集脚本 */}
      <Route
        path="/leads"
        element={
          <Suspense fallback={<ShellFallback />}>
            <LeadsPage />
          </Suspense>
        }
      />
      {/* 物料估量：与招投标同壳同密度（海江演示），数据先用静态 JSON */}
      <Route
        path="/materials"
        element={
          <Suspense fallback={<ShellFallback />}>
            <MaterialsPage />
          </Suspense>
        }
      />
      <Route
        path="/website"
        element={
          <Suspense fallback={<ShellFallback />}>
            <WebsitePage />
          </Suspense>
        }
      />
      {/* 【docs/145 §2.0】原型把「关键词 / 技术体检 / 内容管道」做成独立 URL
          （/website/keywords、/website/audit、/website/content），我们合成单页六页签。
          这几条让原型的深链落到对应页签，不再掉进兜底（→ /chat）。
          注意 `/website/content` 必须和 `/website/content/:id` 并存：前者是内容管道看板，
          后者是单篇内容详情，React Router 按段数区分，不会打架。 */}
      {['/website/keywords', '/website/audit', '/website/content'].map((path) => (
        <Route
          key={path}
          path={path}
          element={
            <Suspense fallback={<ShellFallback />}>
              <WebsitePage />
            </Suspense>
          }
        />
      ))}
      {/* 【docs/145 §2.1】网站内容详情整页（原型 contentDetailPage） */}
      <Route
        path="/website/content/:id"
        element={
          <Suspense fallback={<ShellFallback />}>
            <ContentDetailPage />
          </Suspense>
        }
      />
      <Route
        path="/orders"
        element={
          <Suspense fallback={<ShellFallback />}>
            <OrderCenterPage />
          </Suspense>
        }
      />
      {/* 【docs/137 第四轮】订单与交付：每个标签一个独立 URL，全部渲染 OrderCenterPage，
          由它按 pathname 决定 tab（询盘 / 报价 / 销售订单 / 工作台）。 */}
      {['/orders/inquiries', '/orders/quotes', '/orders/sales'].map((path) => (
        <Route
          key={path}
          path={path}
          element={
            <Suspense fallback={<ShellFallback />}>
              <OrderCenterPage />
            </Suspense>
          }
        />
      ))}
      {/* 【docs/145 §2.2】新建询盘 / 新建报价。报价不是凭空新建——后端只有
          「询盘转报价」一个写入路径，页面据此做成「从跟进中的询盘转出」。 */}
      <Route
        path="/orders/inquiries/new"
        element={
          <Suspense fallback={<ShellFallback />}>
            <NewInquiryPage />
          </Suspense>
        }
      />
      <Route
        path="/orders/quotes/new"
        element={
          <Suspense fallback={<ShellFallback />}>
            <NewQuotationPage />
          </Suspense>
        }
      />
      {/* 【docs/145 §2.1】询盘 / 报价详情整页。数据走订单中心同一条管线
          （trade-order-demo.ts 的 loadTradeBoardFromApi 同时填充询盘与报价）。 */}
      <Route
        path="/orders/inquiries/:id"
        element={
          <Suspense fallback={<ShellFallback />}>
            <InquiryDetailPage />
          </Suspense>
        }
      />
      <Route
        path="/orders/quotes/:id"
        element={
          <Suspense fallback={<ShellFallback />}>
            <QuotationDetailPage />
          </Suspense>
        }
      />
      {/* 【docs/145 §2.2】新建销售订单三步向导（原型 newOrderPage） */}
      <Route
        path="/orders/sales/new"
        element={
          <Suspense fallback={<ShellFallback />}>
            <NewSalesOrderPage />
          </Suspense>
        }
      />
      {/* 【docs/142 P1】销售订单详情整页（原型 orderDetailPage）。数据走订单中心
          同一条管线（trade-order-demo.ts），不另起第二套订单读取。 */}
      <Route
        path="/orders/sales/:id"
        element={
          <Suspense fallback={<ShellFallback />}>
            <SalesOrderDetailPage />
          </Suspense>
        }
      />
      <Route
        path="/documents"
        element={
          <Suspense fallback={<ShellFallback />}>
            <DocumentsCenterPage />
          </Suspense>
        }
      />
      {/* 原型的单证板块是 5 个独立 URL；`/documents/packages` 与 `/documents` 同一页（列表） */}
      <Route
        path="/documents/packages"
        element={
          <Suspense fallback={<ShellFallback />}>
            <DocumentsCenterPage />
          </Suspense>
        }
      />
      <Route
        path="/documents/packages/new"
        element={
          <Suspense fallback={<ShellFallback />}>
            <NewDocPackagePage />
          </Suspense>
        }
      />
      <Route
        path="/documents/packages/:orderId"
        element={
          <Suspense fallback={<ShellFallback />}>
            <DocPackageDetailPage />
          </Suspense>
        }
      />
      <Route
        path="/documents/templates"
        element={
          <Suspense fallback={<ShellFallback />}>
            <DocTemplatesPage />
          </Suspense>
        }
      />
      {/* 【docs/145 §2.1】单份单证详情整页（原型 docDetailPage）。放在静态路由之后：
          React Router v6 静态段优先，但显式靠后更保险（templates 不会被 :id 吞）。 */}
      <Route
        path="/documents/:id"
        element={
          <Suspense fallback={<ShellFallback />}>
            <DocDetailPage />
          </Suspense>
        }
      />
      <Route
        path="/automation"
        element={
          <Suspense fallback={<ShellFallback />}>
            <AutomationCenterPage />
          </Suspense>
        }
      />
      {/* 2026-11-26 docs/201 §15：两个页签搬到顶栏后必须有独立路径
          （顶栏 tab 按 pathname 判定，不认 query）。 */}
      <Route
        path="/automation/runs"
        element={
          <Suspense fallback={<ShellFallback />}>
            <AutomationCenterPage />
          </Suspense>
        }
      />
      <Route
        path="/erp"
        element={
          <Suspense fallback={<ShellFallback />}>
            <ErpPage />
          </Suspense>
        }
      />
      {/* 【docs/145 §2.0】询价协作（原型 collabListPage）：采购与库存的第 2 个标签。
          独立页，不并进 ErpPage —— 数据取询盘，不碰 /api/erp/*。 */}
      <Route
        path="/erp/collabs"
        element={
          <Suspense fallback={<ShellFallback />}>
            <SourcingCollabPage />
          </Suspense>
        }
      />
      {/* 【docs/137 第四轮】采购与库存：同上，五个子标签共用 ErpPage，按 pathname 选 tab。
          【docs/142 P0】采购管理再拆三个视图（原型 purchaseListPage 的 viewTabs）：
          采购订单 / 采购计划 / 到货入库，各有独立 URL。
          【docs/143】产品与价格拆两视图（产品 / 供应商价格），库存拆两视图
          （库存台账 / 入库单）；发票与收付款只在 ERP 内可达（原型归财务板块，
          但财务台账还没有开票 CRUD，见 docs/143 §4）。 */}
      <Route
        path="/erp/suppliers/:id"
        element={
          <Suspense fallback={<ShellFallback />}>
            <Supplier360Page />
          </Suspense>
        }
      />
      {/* 【docs/142 P1】采购单详情整页（原型 purchaseDetailPage）：
          独立组件而不是塞进 ErpPage 的 Tabs —— 详情页没有板块页签，
          和供应商 360 同一模式。列表入口在 PurchaseOrdersTab 的单号列。 */}
      <Route
        path="/erp/purchases/:id"
        element={
          <Suspense fallback={<ShellFallback />}>
            <PurchaseOrderDetailPage />
          </Suspense>
        }
      />
      {[
        '/erp/suppliers',
        '/erp/products',
        '/erp/products/prices',
        // 原型产品页 quoteLedger 外销报价台账（ErpPage 的 quotations tab）
        '/erp/quotations',
        '/erp/purchases',
        '/erp/purchases/plan',
        '/erp/purchases/receipts',
        '/erp/stock',
        '/erp/stock/pickings',
        '/erp/manufacturing',
        '/erp/invoices',
        '/erp/payments',
      ].map(
        (path) => (
          <Route
            key={path}
            path={path}
            element={
              <Suspense fallback={<ShellFallback />}>
                <ErpPage />
              </Suspense>
            }
          />
        ),
      )}
      <Route
        path="/skills"
        element={<Navigate to="/capabilities/skills" replace />}
      />
      <Route
        path="/mcp-servers"
        element={<Navigate to="/capabilities/mcp" replace />}
      />
      <Route
        path="/plugins"
        element={<Navigate to="/capabilities/plugins" replace />}
      />
      {/* 系统设置：SettingsPage 内部已按 canManageSystemConfig 收敛技术
          tab（非管理员默认 profile），不整页加守卫——移动端 /me 依赖
          /settings?tab=profile 修改个人资料与密码。 */}
      <Route
        path="/settings"
        element={
          <Suspense fallback={<ShellFallback />}>
            <SettingsPage />
          </Suspense>
        }
      />
      <Route
        path="/users"
        element={
          <AuthGuard
            requiredAnyPermissions={[
              'manage_users',
              'manage_invites',
              'view_audit_log',
            ]}
          >
            <Suspense fallback={<ShellFallback />}>
              <UsersPage />
            </Suspense>
          </AuthGuard>
        }
      />
    </Route>
      {/* 【T21①③】旧路由重定向：询盘并入订单中心、方案库迁入知识库 */}
      <Route path="/inquiries" element={<Navigate to="/orders?tab=inquiries" replace />} />
      {/* 2026-11-26 docs/201 §9：方案库已从知识库移到「客户与商机」。旧链（含知识库内的
          ?tab=proposals）留重定向，不 404，也不落到知识库的空白页签。 */}
      <Route path="/proposals" element={<Navigate to="/crm/proposals" replace />} />
      <Route path="/knowledge/proposals" element={<Navigate to="/crm/proposals" replace />} />
      {/* 【docs/145 §2.0】原型里点得进去、我们这边会掉到兜底（→ /chat）的老 URL 补别名：
          · /orders/receivables 原型是应收台账的旧入口（subnav 里按财务应收高亮）；
          · /email、/email/campaigns 原型是「邮件营销」标签下的子页，我们合成了一页。 */}
      <Route path="/orders/receivables" element={<Navigate to="/finance/receivables" replace />} />
      <Route path="/email" element={<Navigate to="/email-business" replace />} />
      <Route path="/email/campaigns" element={<Navigate to="/email-business" replace />} />
      {/* 原型有两个权限页入口（/crm/permissions 与 /settings/permissions，都渲染
          permissionsPage）。我们的权限矩阵在设置页的 `org-permissions` 页签，
          所以两个老 URL 直接指到那个页签（绕开 /org/permissions 再跳一次）。 */}
      <Route
        path="/crm/permissions"
        element={<Navigate to="/settings?tab=org-permissions" replace />}
      />
      <Route
        path="/settings/permissions"
        element={<Navigate to="/settings?tab=org-permissions" replace />}
      />
      {/* 【docs/136 业务经营板块】路由别名（2026-11-26 归属修订见 docs/201 §6）。
          /todo 原为「业务经营」分区入口；待办已归「智能工作台」，别名保留只为旧链不 404，
          指向页面本体 /todo-center。
          /growth 已由上方真页接管（docs/140），这里不再 redirect。 */}
      <Route path="/todo" element={<Navigate to="/todo-center" replace />} />


    {/* Default redirect */}
    <Route path="*" element={<Navigate to="/chat" replace />} />
  </>,
);

export function createAppRouter(useHashRouter = shouldUseHashRouter()) {
  const options = {
    basename: APP_BASE === '/' ? undefined : APP_BASE,
  };
  return useHashRouter
    ? createHashRouter(appRoutes, options)
    : createBrowserRouter(appRoutes, options);
}

let appRouter: ReturnType<typeof createAppRouter> | undefined;

function getAppRouter() {
  appRouter ??= createAppRouter();
  return appRouter;
}

/**
 * 旧 /admin/* 链接的落点。
 *
 * 2026-11-14 第二轮：管理功能按**身份层级**拆成两处，所以旧链接也分两路：
 *
 *   · 平台级动作（开客户组织、后台账号）→ 后台 /console/*，用平台运营账号
 *   · 组织内动作（成员、权限、积分、智能体、派活）→ 前台 /org/*，组织管理员登录
 *   · 协作记录本来就是用户端数据 → /collab
 *
 * 这里只做 URL 搬家，不做会话迁移：没有对应身份的人会被各自的守卫挡住
 * （/org 由 OrgAdminGuard 挡，/console 由 ConsoleGuard 挡）。
 */
const LEGACY_ADMIN_TARGETS: Record<string, string> = {
  '/admin': '/org',
  '/admin/orgs': '/console/orgs',
  '/admin/collab': '/collab',
  '/admin/accounts': '/org/accounts',
  '/admin/permissions': '/org/permissions',
  '/admin/credits': '/org/credits',
  '/admin/agents': '/org/agents',
  '/admin/dispatch': '/org/dispatch',
};

function AdminLegacyRedirect() {
  const { pathname } = useLocation();
  const target =
    LEGACY_ADMIN_TARGETS[pathname] ??
    `/console${pathname.replace(/^\/admin/, '')}`;
  return <Navigate to={target} replace />;
}

/**
 * 【T09④】旧账单界面的重定向哨兵：admin → /credits-admin；其他（理论上
 * 被 AuthGuard 挡住，防御性兜底）→ /chat。
 */
function BillingLegacyRedirect() {
  const user = useAuthStore((s) => s.user);
  if (user?.role === 'admin' && user.permissions.includes('manage_billing')) {
    return <Navigate to="/credits-admin" replace />;
  }
  return <Navigate to="/chat" replace />;
}

export function App() {
  return (
    <>
      <Toaster position="top-right" richColors />
      <RouterProvider router={getAppRouter()} />
    </>
  );
}
