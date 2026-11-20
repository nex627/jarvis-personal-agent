/**
 * 应用外壳视觉 token（docs/weave/70 号）
 *
 * 数值来源：**Semi Design 2.80.0 真实 token**
 *   —— 与本仓库 `console/tokens.css` 同源（那份是从 semi.css 提取的）。
 *   这里只做「数值映射」，不引入 `@douyinfe/semi-ui` 依赖
 *   （31 号契约：不新造组件库、不引入新依赖）。
 *
 * **品牌色例外**：颜色仍走主站的语义变量（`bg-card` / `primary` / `border`），
 * 因为应用必须和主站长得一样。Semi 管「尺度」（字号/行高/圆角/间距/阴影），
 * 主站管「品牌」（当前 neo 主题墨绿 #216554，与 Semi 品牌绿 #17855F 同族）。
 *
 * 对齐主站（2026-11-18 用户「新版应用的 UI 要保持跟组织的一个样式规范」）：
 * 应用不是独立站点。尺寸取自主站实测（`/apps`：侧栏 200px、页头内距 28px、
 * 卡片 12px 圆角）。主站用 neo 主题，应用页也必须进去 —— 否则主色会从
 * 墨绿掉回 classic 的深蓝 #1e3a5f，一眼两个系统。
 *
 * 硬规则：页面里不许出现硬编码颜色（#hex）、不许自造字号（text-[14.5px]）。
 */

/** 间距：4 的倍数（Semi --space-1…12） */
export const SPACE = {
  /** 卡片内 20（Semi --card-pad = space-5） */
  card: 'p-5',
  /** 视图内容区 24（Semi --layout-pad 的近邻，与主站 PageShell 同构） */
  section: 'px-6 py-5',
} as const;

/** 圆角三档（Semi --radius-sm/md/lg = 3 / 6 / 12） */
export const RADIUS = {
  card: 'rounded-xl',
  control: 'rounded-md',
  chip: 'rounded-sm',
} as const;

/**
 * 字号六阶（Semi --text-*，行高成对给，不单写字号）：
 *   20 / 16 / 14 / 13 / 12
 * 比自造的五阶（16/13/12/11/10）更接近 Semi 的默认密度：
 * 正文 14 而不是 13，最小 12 而不是 10（10px 中文在 1080p 下已经难认）。
 */
export const TEXT = {
  /** 页面标题 20 / 行高 28（Semi --text-xl） */
  pageTitle: 'text-[20px] font-semibold leading-[28px]',
  /** 顶栏应用名 / 大标题 16 / 24（--text-lg） */
  title: 'text-[16px] font-semibold leading-6',
  /** 区块标题 14 / 22（--text-base + 加粗） */
  h2: 'text-[14px] font-semibold leading-[22px]',
  /** 正文 14 / 22（--text-base） */
  body: 'text-[14px] leading-[22px]',
  /** 表格 13 / 20（--text-sm） */
  table: 'text-[13px] leading-5',
  /** 辅助 12 / 20（--text-xs） */
  hint: 'text-[12px] leading-5',
  /** 微标 12 / 16（最小档，靠颜色降权，不再造 10px） */
  micro: 'text-[12px] leading-4',
} as const;

/** 表面：只用语义色，不写死 hex */
export const SURFACE = {
  /** 整页底：主站在 --background 上平铺，不再浮一张卡 */
  page: 'bg-background',
  /** 卡片：Semi --shadow-card（1px 描边 + 2/6 柔和投影） */
  card: 'border border-border bg-card shadow-[0_0_1px_rgb(0_0_0/0.08),0_2px_6px_rgb(0_0_0/0.04)]',
  /** 侧栏：主站侧栏是 --sidebar（#f8faf8）+ 右边框，不是独立圆角卡片 */
  sidebar: 'bg-sidebar',
  topbar: 'bg-card',
} as const;

/** 交互态（Semi 过渡 160ms cubic-bezier(.4,0,.2,1)） */
export const STATE = {
  hover: 'hover:bg-muted/40',
  active: 'bg-accent text-accent-foreground',
  focus: 'focus:border-primary/50',
} as const;

/** 图标尺寸：行内 16，顶栏 18 */
export const ICON = {
  inline: 'size-4',
  topbar: 'size-[18px]',
} as const;

/** 侧栏宽度：与主站一致 200px（`[data-ui-style="neo"] .sidebar-nav` 同为 200） */
export const SIDEBAR_WIDTH = 'w-[200px] shrink-0';

/** 顶栏与状态条高度：顶栏对齐主站 .nb-app-header 的 54px */
export const BAR_HEIGHT = { top: 'h-[54px]', status: 'h-7' } as const;

/** 外壳分隔线：平铺结构靠边框分区，不靠阴影 */
export const DIVIDER = {
  right: 'border-r border-border',
  bottom: 'border-b border-border',
  top: 'border-t border-border',
} as const;
