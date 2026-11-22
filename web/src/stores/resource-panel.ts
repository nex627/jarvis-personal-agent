// 资源面板全局状态 — 豆包式右侧栏（唯一右侧面板，宽度可拖）。
// 两种形态：
//   home  → 入口页：整列「打开xx」大按钮（搜索/项目文件夹/云盘/终端 + 桌面本机按钮）
//   false → 内容页：按钮被点击后同一栏内展开对应 Tab 内容
// 外部调用（MessageInput「项目资源」、MarkdownRenderer 链接预览、AI 文件推送）
// 直接 openPanel(tab) 进入内容页；用户点右上角开关 openRail() 回到入口页。
// open/width 记忆到 localStorage（沿用旧 quick-rail 键名，升级后偏好不丢）。

import { create } from 'zustand';

/**
 * `detail` = 业务卡片详情（点「查看详情」进）。
 *
 * 🔴 2026-11-05：这条路径此前**是断的** —— BizCard 会 openDetail() 写入 sideDock，
 *    但没有任何组件渲染它，于是 18 类卡片的「查看详情」点了全都没反应。
 *    现在接进本面板作为第 5 个 Tab（本面板是「唯一右侧面板」，不能另起一栏争位置）。
 */
export type ResourceTab = 'files' | 'docs' | 'kb' | 'env' | 'web' | 'detail';

interface PendingFile {
  path: string;
  name: string;
}

interface ResourcePanelState {
  open: boolean;
  /** 入口页（大按钮列表）还是内容页（Tab 内容） */
  home: boolean;
  tab: ResourceTab;
  /** 宽度（px），支持拖拽调节（200–400，入口页默认宽度） */
  width: number;
  /** 待预览的网页地址（Tab=web 时打开） */
  pendingUrl: string | null;
  /** 待预览的文件（Tab=files 时定位） */
  pendingFile: PendingFile | null;
  /** 项目过滤：只展示该项目关联资料（与输入框「项目」标签联动） */
  projectFilter: string | null;

  /** 右上角开关：打开侧栏并显示入口页 */
  openRail: () => void;
  /** 内容入口：打开侧栏并定位到目标 Tab */
  openPanel: (tab?: ResourceTab) => void;
  /** 内容页 → 返回入口页（大按钮列表） */
  backHome: () => void;
  closePanel: () => void;
  setTab: (tab: ResourceTab) => void;
  setWidth: (w: number) => void;
  previewUrl: (url: string) => void;
  previewFile: (path: string, name?: string) => void;
  setProjectFilter: (projectId: string | null) => void;
}

const DEFAULT_WIDTH = 360;
const MIN_WIDTH = 240;
const MAX_WIDTH = 560;
const OPEN_STORAGE_KEY = 'sanshi-quick-rail-open';
const WIDTH_STORAGE_KEY = 'sanshi-quick-rail-width';

function readStoredOpen(): boolean {
  try {
    return localStorage.getItem(OPEN_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function readStoredWidth(): number {
  try {
    const n = Number(localStorage.getItem(WIDTH_STORAGE_KEY));
    return Number.isFinite(n) && n >= MIN_WIDTH && n <= MAX_WIDTH
      ? n
      : DEFAULT_WIDTH;
  } catch {
    return DEFAULT_WIDTH;
  }
}

function persistOpen(open: boolean) {
  try {
    localStorage.setItem(OPEN_STORAGE_KEY, open ? '1' : '0');
  } catch {
    /* 忽略 storage 异常 */
  }
}

function persistWidth(width: number) {
  try {
    localStorage.setItem(WIDTH_STORAGE_KEY, String(width));
  } catch {
    /* 忽略 storage 异常 */
  }
}

export const useResourcePanelStore = create<ResourcePanelState>((set) => ({
  open: readStoredOpen(),
  home: true,
  tab: 'files',
  width: readStoredWidth(),
  pendingUrl: null,
  pendingFile: null,
  projectFilter: null,

  openRail: () => {
    persistOpen(true);
    set({ open: true, home: true });
  },
  openPanel: (tab) => {
    persistOpen(true);
    set((s) => ({ open: true, home: false, tab: tab ?? s.tab }));
  },
  backHome: () => set({ home: true }),
  closePanel: () => {
    persistOpen(false);
    set({ open: false });
  },
  setTab: (tab) => set({ tab }),
  setWidth: (w) => {
    const clamped = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, w));
    persistWidth(clamped);
    set({ width: clamped });
  },
  previewUrl: (url) => {
    persistOpen(true);
    set({ open: true, home: false, tab: 'web', pendingUrl: url });
  },
  previewFile: (path, name) => {
    persistOpen(true);
    set({
      open: true,
      home: false,
      tab: 'files',
      pendingFile: { path, name: name ?? path.split('/').pop() ?? path },
    });
  },
  setProjectFilter: (projectId) => set({ projectFilter: projectId }),
}));
