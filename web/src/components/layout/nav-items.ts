import {
  MessageCircle,
  Bot,
  Settings,
  Workflow,
  CheckSquare,
  ArrowRightLeft,
  Building2,
  UserCog,
  Coins,
  Package,
  ShieldCheck,
  Send,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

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
 *   · 置顶      工作台 / 待办 —— 跟组织无关
 *   · 智能层    自动化 / 智能体 / 协作记录 —— 原版能力，不动
 *   · 组织      「我的组织」（所有人）：建组、加入、切组、看成员
 *   · 组织管理  仅当**当前所在组织**里是 owner/admin 才出现（adminOnly 沿用
 *              user.role 的投影，服务端按 X-Base-Org 重算，见 currentUser）
 *
 * ── 保留但不进侧栏 ────────────────────────────────────────────────────
 *   · happyclaw 外贸业务模块（CRM/订单/ERP/单证/邮件/社媒/独立站/财务/知识库/
 *     学院/项目/设备）：路由仍在（旧链接不 404），但不进侧栏导航。
 *   · 原 /admin/* 的地址：/console/*（平台）或 /org/*（组织），
 *     由 App.tsx 的 AdminLegacyRedirect 兜住。
 */
export const flatItems: NavItem[] = [
  // ── 置顶直达（无分区标题）─────────────────────────────────────────────
  { path: '/chat', icon: MessageCircle, label: 'AI工作台' },
  { path: '/todo-center', icon: CheckSquare, label: '待办中心' },
  // 派活与待办是同一件事的两端：待办中心看「派给我的（本地 store）」，
  // 派活看底座 tasks 表里的「收到的 / 发出的」。紧挨着放，别让人找不到。
  { path: '/handoff', icon: Send, label: '派活' },

  // ── 智能层（原版能力，不动）──────────────────────────────────────────
  { path: '/automation', icon: Workflow, label: '自动化', section: '智能层' },
  { path: '/digital-staff', icon: Bot, label: '智能体', section: '智能层' },
  // 协作记录：我的几个智能体之间怎么互相派活。这是**用户视角**的流水，
  // 不是平台管理数据，所以留在前台、不进后台。
  { path: '/collab', icon: ArrowRightLeft, label: '协作记录', section: '智能层' },

  // ── 组织（所有人）───────────────────────────────────────────────────
  // 「我的组织」不是管理页：建组、加入、切组、退出，谁都能用。
  // 管理入口在它下面，只对当前组的管理者出现。
  { path: '/orgs', icon: Building2, label: '我的组织', section: '组织' },

  // ── 组织管理（当前组织的 owner/admin 可见）───────────────────────────
  { path: '/org', icon: Building2, label: '组织概览', section: '组织管理', adminOnly: true },
  { path: '/org/accounts', icon: UserCog, label: '成员账号', section: '组织管理', adminOnly: true },
  { path: '/org/agents', icon: Package, label: '智能体管理', section: '组织管理', adminOnly: true },
  { path: '/org/credits', icon: Coins, label: '积分账本', section: '组织管理', adminOnly: true },
  { path: '/org/dispatch', icon: ArrowRightLeft, label: '跨组织派活', section: '组织管理', adminOnly: true },
  { path: '/org/permissions', icon: ShieldCheck, label: '权限说明', section: '组织管理', adminOnly: true },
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
