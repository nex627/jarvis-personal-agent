/**
 * CRM 悬浮操作栏 · 跨组件桥接（docs/137 第二轮，对齐原型 topbar 三段式）。
 *
 * 背景：原型顶部悬浮栏右侧有「搜索 / 新建 / 导入 / 导出 / 公海规则」等操作，
 * 但按钮渲染在 AppLayout 的 BusinessSubNav（全局挂载），行为函数却属于
 * CrmPage（懒加载、进 /crm 才挂载）。二者不在同一组件树层级，用 store 做注册桥接：
 *   - CrmPage 挂载时把真实 handler 注册进来，卸载时清空；
 *   - BusinessSubNav 只在 handler 存在时把它渲染为「真实可点」，
 *     handler 缺省时渲染为「占位」（点了给明确提示），切走板块自动清空。
 *
 * 占位约定（用户 2026-11-22 拍板）：原型有的按钮一律先补齐占位，
 * 没有真实功能的后续再完善——不隐藏、不做点了没反应的死按钮。
 * 客户「导入」现有系统没有实现 → 占位；其余（搜索/新建/导出/公海规则）接真实能力。
 */
import { create } from 'zustand';

export interface CrmTopbarHandlers {
  /** 搜索客户：把悬浮栏输入值同步到 CrmPage 的客户过滤 query */
  onSearch?: (value: string) => void;
  /** 新建客户：接 CrmPage 的 openCreate */
  onNewCustomer?: () => void;
  /** 导入客户：现有系统未实现，缺省=占位提示；将来接 CrmPage 的真实导入 */
  onImport?: () => void;
  /** 导出客户 CSV：基于当前真实客户数据下载，接 CrmPage handler（可选，缺省=占位） */
  onExport?: () => void;
  /** 公海规则：切到客户公海视图（可选，缺省=占位） */
  onPoolRules?: () => void;
}

interface CrmTopbarState extends CrmTopbarHandlers {
  /** 悬浮栏搜索框的受控值 */
  search: string;
  register: (handlers: CrmTopbarHandlers) => void;
  clear: () => void;
  setSearch: (value: string) => void;
}

export const useCrmTopbarStore = create<CrmTopbarState>((set) => ({
  search: '',
  register: (handlers) => set({ ...handlers, search: '' }),
  clear: () => set({ onSearch: undefined, onNewCustomer: undefined, onImport: undefined, onExport: undefined, onPoolRules: undefined, search: '' }),
  setSearch: (value) => set({ search: value }),
}));
