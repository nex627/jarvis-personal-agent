/**
 * 配方 icon 名 → 导航图标组件（docs/103 补充，2026-11-20）。
 *
 * 配方 `meta.icon` 存的是 kebab-case 名字（见 recipes/*.json），不是组件。
 * 导航原本把所有「智能业务」条目硬编码成同一个 Building2，导致 6 个模块
 * 长得一模一样。这里做一次显式映射：配方换 icon 名即可换图标，前端零改动。
 *
 * 约定：只做白名单映射，**未知名字回落 Boxes**，不使用动态 import，
 * 避免打包器把整个 lucide 图标集拖进首屏。
 *
 * 注意：这里只能用「图标组件值」，不能 `import { LucideIcon }` 这种类型导出——
 * vite.config.ts 的 lucideDirectImports 插件会把命名导入重写成
 * `lucide-react/dist/esm/icons/<name>`，遇到非图标导出会直接 throw 构建失败。
 * 组件类型用 `typeof Boxes` 推导。
 */
import {
  Boxes,
  Building2,
  ClipboardList,
  Factory,
  FolderKanban,
  Package,
  Receipt,
  ShoppingCart,
  Store,
  Truck,
  Users,
  Wallet,
} from 'lucide-react';

/** 图标组件类型（由真实图标值推导，避免引入 LucideIcon 类型导出）。 */
export type AppIcon = typeof Boxes;

/** 配方 icon 名 → 图标。新增模块时在这里补一行即可。 */
const APP_ICONS: Record<string, AppIcon> = {
  users: Users,
  wallet: Wallet,
  package: Package,
  'shopping-cart': ShoppingCart,
  'clipboard-list': ClipboardList,
  'folder-kanban': FolderKanban,
  // 老配方（sale）用的是泛名 list：订单语义下取 ClipboardList，不落到兜底
  list: ClipboardList,
  boxes: Boxes,
  truck: Truck,
  receipt: Receipt,
  factory: Factory,
  store: Store,
  building: Building2,
};

/** 兜底：未知 icon 名用 Boxes（「一个模块」的中性语义，不误导成组织/公司）。 */
export const FALLBACK_APP_ICON: AppIcon = Boxes;

/**
 * 取配方 icon 对应的组件。
 * @param name 配方 meta.icon（可能为 null：老配方未声明）
 */
export function resolveAppIcon(name: string | null | undefined): AppIcon {
  if (!name) return FALLBACK_APP_ICON;
  return APP_ICONS[name.trim().toLowerCase()] || FALLBACK_APP_ICON;
}
