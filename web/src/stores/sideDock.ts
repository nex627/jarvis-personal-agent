// HC-OWN ──────────────────────────────────────────────────────────────────
// 本平台新增文件（非上游文件，请勿被上游覆盖）。需求: HC-ARCH-01（WorkHub 融合 M1）
// 用途: 聊天页右侧容器（SideDock）状态机 —— 文件 / 经营看板 切换 + 业务事件驱动
// 设计: docs/workhub-integration/01-INTERACTION-SPEC.md §2
//       （2026-10-15 二次修订：B 方案「意图跟随」—— 看板四场景 Tab 跟随工具域；
//        去双栏；📊 为开/关切换，见 CHANGELOG）
// 换 harness 时的迁移依据: hc-manifest/REQUIREMENTS.md
// ──────────────────────────────────────────────────────────────────
import { create } from 'zustand';
import { wsManager } from '../api/ws';

export type DockView = 'files' | 'dash' | 'detail';
/** 看板场景（与引擎 web.ts 的 DashboardScene 对齐）。 */
export type DashScene = 'orders' | 'prod' | 'moves' | 'alerts';
/** 详情目标（D 方案：点击对话卡片 → 右侧详情）。
 *  🔴 8 类全支持：此前只有 sale/mo/picking，其余 kind 点「查看详情」只能发一句话
 *  让模型现查（白烧 token）。现在全部落到 /api/odoo/detail/:kind 真实只读接口。 */
export interface DetailTarget {
  kind:
    | 'sale'
    | 'mo'
    | 'picking'
    | 'product'
    | 'partner'
    | 'bom'
    | 'routing'
    | 'rfq'
    | 'po'
    | 'invoice'
    | 'lead'
    | 'buyer'
    | 'quote'
    | 'expense'
    | 'ticket'
    | 'employee'
    | 'leave'
    | 'qcorder'
    | 'qcline';
  name: string;
  /**
   * 机器读主键（buyer=海关画像 id / lead=CRM id）。
   * 有它就用它查详情 —— 名字可能重名（同名不同国），主键不会。
   */
  ref?: string;
}

/** 手动锁定时长：人点了 Tab 后，自动跟随暂停这么久（尊重人的主动选择）。 */
export const MANUAL_LOCK_MS = 30_000;

interface SideDockState {
  dock: DockView;
  /** 有未读业务事件且看板不可见（驱动 📊 红点） */
  unreadBiz: boolean;
  /** 最近一次业务事件时间戳（驱动面板刷新/行闪） */
  dirtyAt: number;
  /** 最近一次业务事件的看板场景（驱动 Tab 跟随） */
  scene: DashScene | null;
  /** 手动锁定截止时间戳；0 = 未锁定 */
  lockedUntil: number;
  /** D 方案：当前详情目标（dock==='detail' 时有效） */
  detail: DetailTarget | null;
  toggleDash: () => void;
  toggleFiles: () => void;
  markRead: () => void;
  /** 点击对话卡片：右侧切「详情模式」（唯一入口，用户驱动零自动） */
  openDetail: (t: DetailTarget) => void;
  /** 关闭详情（返回原来停靠的面板）。 */ 
  closeDetail: () => void;
  /** 手动点 Tab：切场景 + 触发锁定 */
  selectScene: (s: DashScene) => void;
  /** WS 事件入口（dashboard_dirty）：跟随 + 刷新 */
  onBizEvent: (scene: DashScene) => void;
}

export const useSideDock = create<SideDockState>((set, get) => ({
  dock: 'files',
  unreadBiz: false,
  dirtyAt: 0,
  scene: null,
  lockedUntil: 0,
  detail: null,

  toggleDash: () => set({ dock: 'dash', unreadBiz: false }),
  toggleFiles: () => set({ dock: 'files' }),
  markRead: () => set({ unreadBiz: false }),
  openDetail: (t) => set({ dock: 'detail', detail: t, unreadBiz: false }),
  closeDetail: () => set({ dock: 'files', detail: null }),

  selectScene: (s) => set({ dock: 'dash', unreadBiz: false, scene: s, lockedUntil: Date.now() + MANUAL_LOCK_MS }),

  onBizEvent: (scene) => {
    const locked = Date.now() < get().lockedUntil;
    const vis = get().dock === 'dash';
    // 数据永远刷新（行闪由 dirtyAt 驱动）；Tab 跟随尊重手动锁定
    if (!locked) set({ scene });
    if (vis) {
      set({ dirtyAt: Date.now() });
    } else {
      // 不可见 → 自动弹出看板并落到事件场景
      set({ dock: 'dash', unreadBiz: true, dirtyAt: Date.now() });
    }
  },
}));

let bound = false;
/** 在 ChatView 挂载时调用一次：订阅 WS 业务事件 */
export function bindSideDockEvents() {
  if (bound) return;
  bound = true;
  wsManager.on('dashboard_dirty', (payload: unknown) => {
    const scene = (payload as { scene?: DashScene }).scene ?? 'orders';
    useSideDock.getState().onBizEvent(scene);
  });
}
