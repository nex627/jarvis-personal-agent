/**
 * CRM 悬浮操作栏 · 跨组件桥接（docs/137 第二轮 + 本轮「按页面变化」）。
 *
 * 背景：原型顶部悬浮栏右侧的操作**随页面变化**（`syncTopbarActions()` 把当前页
 * `page-actions` 搬进顶栏）。四页各自的动作集合：
 *   工作台     `/crm`                 新建客户（主）+ 导入
 *   客户列表   `/crm/customers`       导入 + 导出 + 新建客户（主）
 *   客户公海   `/crm/pool`            公海规则
 *   商机管道   `/crm/opportunities`   新建商机（主）
 * 搜索框只在需要它的三页出现（工作台没有列表可搜）。
 *
 * 但按钮渲染在 AppLayout 的 BusinessSubNav（全局挂载），行为函数属于
 * CrmPage（懒加载、进 /crm 才挂载）。二者不在同一组件树层级，用 store 做注册桥接：
 *   - CrmPage 按当前页注册 handler，切页/卸载时清空；
 *   - BusinessSubNav 只渲染当前页该有的按钮；handler 缺省时渲染为「占位」，
 *     点下去给明确提示而不是静默无反应。
 *
 * 占位约定（用户 2026-11-22 拍板）：原型有的按钮一律先补齐占位，
 * 没有真实功能的后续再完善——不隐藏、不做点了没反应的死按钮。
 */
import { create } from 'zustand';

/** CRM 四页：与 URL 一一对应，也是顶栏动作集合的键 */
export type CrmPageKey = 'workbench' | 'customers' | 'pool' | 'opportunities';

export interface CrmTopbarHandlers {
  /** 搜索：把悬浮栏输入值同步到当前页的过滤条件 */
  onSearch?: (value: string) => void;
  /** 新建客户：接 CrmPage 的 openCreate */
  onNewCustomer?: () => void;
  /** 导入客户：现有系统未实现，缺省=占位提示 */
  onImport?: () => void;
  /** 导出客户 CSV：接 CrmPage handler */
  onExport?: () => void;
  /** 公海规则：滚到公海策略卡（已在公海页）或切到公海页 */
  onPoolRules?: () => void;
  /** 新建商机：现有系统无商机主档，缺省=占位提示 */
  onNewOpportunity?: () => void;
}

interface CrmTopbarState extends CrmTopbarHandlers {
  /** 当前注册 handler 的页面（切页时重置搜索值） */
  page: CrmPageKey | null;
  /** 悬浮栏搜索框的受控值 */
  search: string;
  register: (page: CrmPageKey, handlers: CrmTopbarHandlers) => void;
  clear: () => void;
  setSearch: (value: string) => void;
}

const NO_HANDLERS: CrmTopbarHandlers = {
  onSearch: undefined,
  onNewCustomer: undefined,
  onImport: undefined,
  onExport: undefined,
  onPoolRules: undefined,
  onNewOpportunity: undefined,
};

export const useCrmTopbarStore = create<CrmTopbarState>((set, get) => ({
  search: '',
  page: null,
  ...NO_HANDLERS,
  register: (page, handlers) =>
    set({
      ...NO_HANDLERS,
      ...handlers,
      page,
      // 换页清空搜索；同一页重复注册（例如依赖变化）保留用户已输入的关键词
      search: get().page === page ? get().search : '',
    }),
  clear: () => set({ ...NO_HANDLERS, page: null, search: '' }),
  setSearch: (value) => set({ search: value }),
}));
