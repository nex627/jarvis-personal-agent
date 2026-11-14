import { NavLink, useLocation } from 'react-router-dom';
import { flatItems, groupBySection } from './nav-items';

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
 * 分区（2026-11-14 重新规划）：
 *   · 置顶直达：AI工作台 / 待办中心（无标题）
 *   · 智能层：自动化 / 智能体 / 智能体管理（原版能力 + 其管理面）
 *   · 业务管理：组织管理 / 账号管理 / 权限 / 积分管理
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

  const visible = sections.filter(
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
