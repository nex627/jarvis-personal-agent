import {
  MessageCircle,
  Bot,
  Settings,
  Workflow,
  CheckSquare,
  Boxes,
  Library,
  LayoutDashboard,
  Users,
  ShoppingCart,
  Wallet,
  Warehouse,
  Receipt,
  UserRound,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { BUILTIN_APPS } from '../../apps.registry';

export interface NavItem {
  path: string;
  icon: LucideIcon;
  label: string;
  /**
   * 分区标题（可选）。同 section 的连续项归为一组，渲染时在该组首项上方插入
   * 一行小标题。留空 = 置顶直达区（不显示标题）。
   * 注意：这是「视觉分区」，不是可折叠分组（可折叠分组仍是 navGroups）。
   */
  section?: string;
  requiresBilling?: boolean;
  /** 积分中心入口：creditsEnabled 时可见（客户商业化视图） */
  requiresCredits?: boolean;
  hideOnMobile?: boolean;
  /** 仅管理员可见（示例账号/客户账号隐藏） */
  adminOnly?: boolean;
  /** 【T09②】管理员隐藏（admin 有自己的运营入口，不进客户视图） */
  hideForAdmin?: boolean;
  /** 多席位：仅组织管理员（org_owner）可见（组织管理入口） */
  orgOwnerOnly?: boolean;
  /** 多席位：免费版隐藏入口（P0-8③ 导航隐藏 + API 403 双保证） */
  planNotFree?: boolean;
}

/** 分组导航结构 — 点击分组标题展开/收起（禁 hover 展开） */
export interface NavGroup {
  key: string;
  label: string;
  icon: LucideIcon;
  items: NavItem[];
}

/** 导航过滤上下文（org 维度经 org store 注入）。 */
export interface NavFilterContext {
  billingEnabled: boolean;
  creditsEnabled: boolean;
  isAdmin: boolean;
  /** 组织角色（org_owner 显示组织管理入口） */
  orgRole?: string | null;
  /** 组织档位（free 隐藏 planNotFree 入口） */
  orgPlan?: string | null;
}

/**
 * 前台（用户端）导航。
 *
 * ── 2026-11-14 第三轮：组织像群组，角色是「组内身份」──────────────────
 *
 *   人        一个账号，可以属于 0..N 个组织
 *   组织      群组：谁都能建、能邀请、能申请加入
 *   组内角色  owner / admin / member / viewer —— 同一个人在 A 组是群主、
 *             在 B 组只是成员，这很正常
 *   平台      只做治理（审核 / 解散），在 /console，另一套账号
 *
 * 因此菜单分三块，判据不再是一个全局 role：
 *   · 智能工作台 对话 / 待办 / 自动化 / 智能体 / 知识库 —— 跟组织无关
 *   · 智能层    自动化 / 智能体 / 协作记录 —— 原版能力，不动
 *   · 组织      「我的组织」（所有人）：建组、加入、切组、看成员
 *   · 组织管理  2026-11-20 起收进「设置」页的「组织管理」分组，不再占主导航；
 *              仅组织管理员可见（SettingsNav 里按 isAdmin 过滤）
 *
 * ── 保留但不进侧栏 ────────────────────────────────────────────────────
 *   · happyclaw 外贸业务模块（CRM/订单/ERP/单证/邮件/社媒/独立站/财务/
 *     学院/项目/设备）：路由仍在（旧链接不 404），但不进侧栏导航。
 *     （知识库已例外回归，见 flatItems 里的注释。）
 *   · 原 /admin/* 的地址：/console/*（平台）或 /org/*（组织），
 *     由 App.tsx 的 AdminLegacyRedirect 兜住。
 */
export const flatItems: NavItem[] = [
  // ── 智能工作台（2026-11-20 合并）────────────────────────────────────
  // 原「置顶直达」的 AI工作台/待办中心 + 原「智能层」的自动化/智能体，
  // 都是一个人干活时要用的入口，合并成一个分组；原 AI工作台 最终定名「对话」。
  // 派活（/handoff）标为测试功能撤下（需两个组织互派，当前只有 sszz），
  // 路由保留不 404，等有第二个组织再上架。
  { path: '/chat', icon: MessageCircle, label: '对话', section: '智能工作台' },
  // 待办 2026-11-26 从「业务经营」搬回「智能工作台」（docs/201 §6）。判据是数据真源在不在
  // Odoo：待办只写本地 biz_todos，不写 Odoo，就不属于业务经营；它又是对话/自动化产出的
  // 事的收口，紧跟「对话」更顺。
  // 入口直接指页面本体 /todo-center：此前写 /todo 再重定向，NavLink 按路径段匹配，
  // /todo-center 不匹配 /todo → 选中态不亮（2026-11-26 修）。/todo 别名仍保留给旧链。
  { path: '/todo-center', icon: CheckSquare, label: '待办', section: '智能工作台' },
  { path: '/automation', icon: Workflow, label: '自动化', section: '智能工作台' },
  { path: '/digital-staff', icon: Bot, label: '智能体', section: '智能工作台' },
  // 知识库（2026-11-22 重新进主导航）：此前从侧栏撤下，是因为点进去只有
  // 一个指向未部署 kb-service 的只读检索框 + 5 个假数据页签，等于空壳。
  // docs/127 把「企业知识」换成可写的云端条目面板后，它对企业是有用的入口；
  // 对话页右侧栏的「知识库」页签只是同一份数据的快捷入口，不是唯一入口。
  { path: '/knowledge', icon: Library, label: '知识库', section: '智能工作台' },
  // 协作记录 /org/collab、跨组织派活 /org/dispatch、我的组织 /orgs：
  // 11-17 §十四 起「一人一组织 + 组织间重协作」叙事先隐藏 —— 路由保留旧链接不 404，
  // 只从侧栏撤下入口。组织改由平台建（§十三），用户不再自建 / 加入 / 切组。

  // ── 智能应用（不走 Odoo 的业务应用）────────────────────────────────
  // 口径见 docs/193：智能应用 = 不写 Odoo 的业务应用，两种接入方式——
  // ① 平台登记、按文档对接的外部应用（apps 表，如三施影创）；
  // ② 本仓内建的独立模块（邮件 / 社媒 / 独立站）。
  // 判定看数据源不看实现位置：写 Odoo 的归业务经营，不写 Odoo 的归这里。
  { path: '/apps', icon: Boxes, label: '智能应用', section: '智能应用' },
  // 2026-11-26：本机自带的三个应用与 /apps 页共用一份声明（apps.registry.ts），
  // 不再侧栏写一遍、页面写一遍——两边少一个就会「入口有、页面没有」。
  ...BUILTIN_APPS.map((app) => ({
    path: app.path,
    icon: app.icon,
    label: app.name,
    section: '智能应用',
  })),
  // 增长总览（/growth）2026-11-26 撤出入口、保留路由：它的四张卡是邮件 / 社媒 /
  // 独立站三块数据的二次搬运，三个模块各自都有看板，不提供新信息（docs/194 §5 方案 B）。
  // 深链 /growth 仍可访问，页面内的板块 tab 也还在；侧栏不再出现。
  // 单证中心从主导航撤下：订单与交付里已有「单证」tab（同一路由 /documents）。

  // ── 业务经营（2026-11-22 docs/136；2026-11-26 缩为 5 项，见 docs/201 §6）──
  // 判据：数据真源在 Odoo 才进这里（docs/193）。入口指向现有页面本体（路由都在），
  // 只做归组 + 二级 tab + 路由别名，不重写页面（功能分轮，见 docs/136）。
  // 原型 7 板块里：「营销增长」已撤（docs/193），「待办中心」已移回智能工作台（docs/201 §6）。
  { path: '/dashboard', icon: LayoutDashboard, label: '经营看板', section: '业务经营' },
  { path: '/crm', icon: Users, label: '客户与商机', section: '业务经营' },
  { path: '/orders', icon: ShoppingCart, label: '订单与交付', section: '业务经营' },
  { path: '/erp', icon: Warehouse, label: '采购与库存', section: '业务经营' },
  // 「营销增长」板块 2026-11-26 撤销（docs/193）：三个渠道页与增长总览移入智能应用组。
  // 页面顶部的板块子导航仍保留，只服务那四页互跳，不再是主导航入口。
  { path: '/finance', icon: Wallet, label: '财务', section: '业务经营' },
  // docs/226 §19 + docs/227：报销 / 人事是平台自有页面（Odoo 有同名模块但不跳，见 227 D1/D2）。
  // 伙伴管理 Odoo 无对应模块，按 docs/193 判据归「智能应用」，由 apps.registry.ts 声明，不在此处写第二遍。
  { path: '/expense', icon: Receipt, label: '费用报销', section: '业务经营' },
  { path: '/hr', icon: UserRound, label: '人事', section: '业务经营' },

  // ── 组织管理（2026-11-20 收进「设置」）──────────────────────────────
  // 原来的 6 项（组织概览/成员账号/智能体管理/积分账本/已启用应用/权限说明）
  // 都搬到设置页的「组织管理」分组，页面组件原样复用，不重写。
  // /org/* 旧路由保留为跳转，旧链接和页面内 Link 不会 404。
];

/**
 * 底部「设置」入口（不在主导航列表内，由 UnifiedSidebar 渲染在用户卡上方）。
 * 保留为 NavItem 形态，供移动端 / 其它壳复用同一份定义。
 */
export const settingsNavItem: NavItem = {
  path: '/settings',
  icon: Settings,
  label: '设置',
  adminOnly: true,
};

/** 兼容旧消费方（UnifiedSidebar/NeoNavigation 等） */
export const topNavItems: NavItem[] = flatItems;

// 分组已收敛为单层平铺 + 分区标题（原 T20② 决定）；保留空导出兼容旧消费方
export const navGroups: NavGroup[] = [];

function passesNavFilters(item: NavItem, ctx: NavFilterContext): boolean {
  if (item.requiresBilling && !ctx.billingEnabled) return false;
  if (item.requiresCredits && !ctx.creditsEnabled) return false;
  if (item.adminOnly && !ctx.isAdmin) return false;
  if (item.hideForAdmin && ctx.isAdmin) return false;
  if (item.orgOwnerOnly && ctx.orgRole !== 'org_owner') return false;
  if (item.planNotFree && ctx.orgPlan === 'free') return false;
  return true;
}

export const baseNavItems: NavItem[] = [
  ...topNavItems,
  ...navGroups.flatMap((g) => g.items),
];

/** 兼容旧签名：无 org 上下文时按一期口径过滤。 */
export function filterNavItems(
  billingEnabled: boolean,
  isAdmin = true,
  creditsEnabled = false,
  orgCtx?: { orgRole?: string | null; orgPlan?: string | null },
) {
  const ctx: NavFilterContext = {
    billingEnabled,
    creditsEnabled,
    isAdmin,
    orgRole: orgCtx?.orgRole ?? null,
    orgPlan: orgCtx?.orgPlan ?? null,
  };
  return baseNavItems.filter((item) => passesNavFilters(item, ctx));
}

/** 按权限过滤一级平铺菜单 */
export function filterTopNavItems(
  billingEnabled: boolean,
  isAdmin: boolean,
  creditsEnabled = false,
  orgCtx?: { orgRole?: string | null; orgPlan?: string | null },
) {
  const ctx: NavFilterContext = {
    billingEnabled,
    creditsEnabled,
    isAdmin,
    orgRole: orgCtx?.orgRole ?? null,
    orgPlan: orgCtx?.orgPlan ?? null,
  };
  return topNavItems.filter((item) => passesNavFilters(item, ctx));
}

/** 按权限过滤分组（非管理员隐藏 adminOnly 子项；组内为空则整组隐藏） */
export function filterNavGroups(
  billingEnabled: boolean,
  isAdmin: boolean,
  creditsEnabled = false,
  orgCtx?: { orgRole?: string | null; orgPlan?: string | null },
) {
  const ctx: NavFilterContext = {
    billingEnabled,
    creditsEnabled,
    isAdmin,
    orgRole: orgCtx?.orgRole ?? null,
    orgPlan: orgCtx?.orgPlan ?? null,
  };
  return navGroups
    .map((g) => ({
      ...g,
      items: g.items.filter((item) => passesNavFilters(item, ctx)),
    }))
    .filter((g) => g.items.length > 0);
}

/** 把扁平菜单按 section 切成连续区块（保持原顺序，section 为空归入置顶块）。 */
export function groupBySection<T extends { section?: string }>(
  items: T[],
): Array<{ label: string | null; items: T[] }> {
  const out: Array<{ label: string | null; items: T[] }> = [];
  for (const item of items) {
    const label = item.section ?? null;
    const last = out[out.length - 1];
    if (last && last.label === label) last.items.push(item);
    else out.push({ label, items: [item] });
  }
  return out;
}
