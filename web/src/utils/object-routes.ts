// 关联对象 → 页面路由映射（§3.6 全局收口：统一客户、订单、员工、任务的跳转）。
// 仅跳转到对应业务列表页；无法精确定位详情时由目标页自行展示列表。
export const OBJECT_ROUTES: Record<string, string> = {
  客户: '/crm',
  订单: '/orders',
  询盘: '/orders',
  报价: '/orders',
  任务: '/automation',
  自动化: '/automation',
  数字员工: '/digital-staff',
  产品: '/knowledge',
  设备: '/devices',
};

/** 取对象类型的跳转路由；未登记的类型返回 null（渲染为纯徽章）。 */
export function objectRoute(type: string): string | null {
  return OBJECT_ROUTES[type] ?? null;
}
