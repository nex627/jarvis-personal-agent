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
 * 分区顺序（2026-11-22 docs/136 更新）：
 *   · 智能工作台：对话 / 自动化 / 智能体 / 知识库（一个人干活的入口）
 *   · 业务经营：经营看板 / 待办 / 客户商机 / 订单交付 / 采购库存 / 营销增长 / 财务
 *   · 智能应用：智能应用 / 邮件营销 / 单证中心
 * 【2026-11-22】原「智能业务」分区（动态读 Odoo 配方的 /biz/:appKey 入口）已撤下：
 * 它与新增的「业务经营」7 板块内容重复。分区定义统一收敛到 nav-items.ts 的 section，
 * NeoNavigation 只管渲染，不再自己拼模块。/biz/:appKey 路由保留，旧链接不 404。
 * 组织管理 6 项已收进「设置」页；派活标为测试功能，不进主导航。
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

  // 【2026-11-22】分区完全由 nav-items.ts 的 section 定义驱动（统一真相源）。
  // 原「智能业务」动态 Odoo 配方入口已撤下——与「业务经营」7 板块重复。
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
              end={path.startsWith('/biz/')}
              className={({ isActive }) =>
                `neo-nav-link${
                  isActive || (path === '/digital-staff' && digitalActive) ? ' is-active' : ''
                }`
              }
            >
              <Icon size={17} strokeWidth={1.6} />
              <span>{label}</span>
              {(path === '/todo' || path === '/todo-center') && todoCount > 0 && (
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
