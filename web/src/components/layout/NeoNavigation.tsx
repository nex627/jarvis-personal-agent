import { NavLink, useLocation } from 'react-router-dom';
import { flatItems, groupBySection } from './nav-items';
import { isErpOrigin, useFactoryApps } from '@/hooks/useFactoryApps';
import { resolveAppIcon } from '@/lib/app-icon';

interface NavItemLike {
  path: string;
  label: string;
  section?: string;
  icon: React.ComponentType<{ size?: number; strokeWidth?: number; className?: string }>;
  adminOnly?: boolean;
  requiresBilling?: boolean;
  requiresCredits?: boolean;
  orgOwnerOnly?: boolean;
  planNotFree?: boolean;
}

function compactItems(items: Array<NavItemLike | undefined>): NavItemLike[] {
  return items.filter((item): item is NavItemLike => Boolean(item));
}

/**
 * 构建导航条目（模块加载时构建一次，纯静态数据）。
 * 分组（section）在渲染时切块，见下方 groupBySection。
 */
function buildFlatSections(): NavItemLike[] {
  return compactItems(flatItems.map((item) => ({ ...item })));
}

/** 左导航数据（模块加载时构建一次，纯静态数据）。 */
const sections: NavItemLike[] = buildFlatSections();

/**
 * Neo 风格左侧主导航（按分区渲染）。
 *
 * 分区顺序（docs/101，2026-11-20 定）：
 *   · 智能工作台：对话 / 待办中心 / 自动化 / 智能体 / 知识库（一个人干活的入口）
 *   · 智能业务：已上架的 odoo 模块（动态读配方，上架即出现）→ /biz/:appKey
 *   · 智能应用：按文档对接的独立应用（apps 表）
 * 「智能业务」夹在「智能工作台」与「智能应用」之间；组织管理 6 项已收进「设置」页；
 * 派活标为测试功能，两者都不进主导航。
 * 「设置」不在主导航内，由侧栏底部紧邻用户卡的入口提供。
 *
 * @param props.billingEnabled 是否开启计费（未开启时隐藏 requiresBilling 条目）
 * @param props.creditsEnabled 是否开启积分（未开启时隐藏 requiresCredits 条目）
 * @param props.isAdmin 是否管理员（非管理员隐藏 adminOnly 条目）
 * @param props.orgRole 组织角色（org_owner 显示组织管理入口）
 * @param props.orgPlan 组织档位（free 隐藏 planNotFree 条目，如海关数据）
 * @param props.todoCount 未完成待办数量，展示在「待办中心」右侧
 * @param props.orderTodoCount 采购类站内待办未读数，展示在「订单中心」右侧
 * @returns 分区导航列表
 */
export function NeoNavigation({
  billingEnabled,
  isAdmin,
  todoCount,
  orderTodoCount = 0,
  creditsEnabled = false,
  orgRole,
  orgPlan}: {
  billingEnabled: boolean;
  isAdmin: boolean;
  todoCount: number;
  orderTodoCount?: number;
  creditsEnabled?: boolean;
  orgRole?: string | null;
  orgPlan?: string | null;
}) {
  const { pathname } = useLocation();
  const digitalActive = ['/digital-staff', '/capabilities'].some((path) =>
    pathname.startsWith(path),
  );

  /**
   * 「智能业务」分区（docs/101）：动态读取已上架的 odoo 配方，
   * 上架一个模块 → 主导航自动多一项，前端零改动。只在 origin=odoo +
   * published + recipe_exists 时列出，与 ErpModulePage 的模块口径一致。
   * 图标取配方 meta.icon（registry 里已带下来），不再统一用 Building2。
   */
  const { rows, origins } = useFactoryApps();
  const bizItems: NavItemLike[] = rows
    .filter((r) => isErpOrigin(origins[r.app_key]) && r.status === 'published' && r.recipe_exists)
    .map((r) => ({
      path: `/biz/${encodeURIComponent(r.app_key)}`,
      label: r.title,
      icon: resolveAppIcon(r.icon),
      section: '智能业务',
    }));

  // 顺序（docs/101）：智能工作台 → 智能业务 → 智能应用。
  // 插在「智能应用」首项之前；groupBySection 按连续 section 切块，无需重排其它项。
  const appIndex = sections.findIndex((s) => s.section === '智能应用');
  const all = appIndex >= 0
    ? [...sections.slice(0, appIndex), ...bizItems, ...sections.slice(appIndex)]
    : [...sections, ...bizItems];
  const visible = all.filter(
    (item) =>
      (!item.adminOnly || isAdmin) &&
      (!item.requiresBilling || billingEnabled) &&
      (!item.requiresCredits || creditsEnabled) &&
      (!item.orgOwnerOnly || orgRole === 'org_owner') &&
      (!item.planNotFree || orgPlan !== 'free'),
  );

  return (
    <div className="neo-navigation">
      {groupBySection(visible).map((group, gi) => (
        <section key={group.label ?? `top-${gi}`}>
          {group.label && <div className="neo-nav-heading">{group.label}</div>}
          {group.items.map(({ path, label, icon: Icon }) => (
            <NavLink
              key={path}
              to={path}
              end={path.startsWith('/biz/')}
              className={({ isActive }) =>
                `neo-nav-link${
                  isActive || (path === '/digital-staff' && digitalActive) ? ' is-active' : ''
                }`
              }
            >
              <Icon size={17} strokeWidth={1.6} />
              <span>{label}</span>
              {path === '/todo-center' && todoCount > 0 && (
                <small>{todoCount > 99 ? '99+' : todoCount}</small>
              )}
              {/* 订单中心：采购申请等待办（点了才产生，不是常驻噪音） */}
              {path === '/orders' && orderTodoCount > 0 && (
                <small>{orderTodoCount > 99 ? '99+' : orderTodoCount}</small>
              )}
            </NavLink>
          ))}
        </section>
      ))}
    </div>
  );
}
