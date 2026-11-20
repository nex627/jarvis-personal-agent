/**
 * 应用外壳（docs/weave/70 号；布局调整 2026-11-19）
 *
 * 边界：**外壳归工厂，内容归应用**。
 *   侧栏顶部「返回工作台」—— 工厂统一
 *   侧栏导航 —— 应用给内容（配方 nav），样式由外壳决定
 *   侧栏底部「账户」—— 工厂统一，应用不可改
 *   内容区 —— 应用自己渲染（不再有右侧固定顶栏）
 *   状态条（数据来源 / 只读或可写 / 刷新时间）—— 工厂统一
 *
 * 2026-11-19 布局调整：原先右侧内容区顶部有一条固定 TopBar（返回/应用名/
 * 账户等），与应用自己的页头重复、且占掉一行高度。按用户要求：
 *   - 「返回工作台」移到侧栏最上边；
 *   - 「账户」移到侧栏最下边（用户环境无组织切换器/待办/通知界面，不加）；
 *   - 整条 TopBar 删除（应用名在侧栏头与内容页头已有，不丢信息）。
 * 安全边界不变：账户仍只有外壳能画（应用自绘就能做假登录框）。
 *
 * 这是**唯一**允许出现 `h-screen` 的文件（R8 门禁，scripts/verify-shell.mjs 检查）。
 */
import { useCallback, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  ArrowLeft, ChevronsUpDown, LogOut, RefreshCw, Settings, UserCog,
} from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { useAuthStore } from '../../stores/auth';
import { BAR_HEIGHT, DIVIDER, RADIUS, SIDEBAR_WIDTH, SURFACE, TEXT } from './tokens';

/** 数据面状态：由应用把自己知道的实况报给外壳，外壳负责怎么显示 */
export type ShellStatus = {
  /** 数据来源，如「Odoo 真实数据」 */
  source?: string;
  /** 可写 / 只读 —— 决定状态条颜色，不决定控件（控件由 66 号 actions 决定） */
  mode?: 'editable' | 'readonly';
  /** 底座健康：degraded 时状态条变琥珀色并提示重试 */
  health?: 'ok' | 'degraded' | 'unknown';
  /** 上次成功读取的时间（HH:mm:ss） */
  lastSync?: string;
  onRefresh?: () => void;
  refreshing?: boolean;
};

export type NavEntry = { key: string; label: string; group?: string };

export type AppShellProps = {
  appKey: string;
  title: string;
  subtitle?: string;
  /** 应用图标（配方 meta.icon 映射而来，由应用传） */
  icon?: ReactNode;
  /** 桌面侧栏内容（应用给） */
  nav?: ReactNode;
  /** 窄屏导航下拉用的数据（应用给，避免外壳猜配方结构） */
  navItems?: NavEntry[];
  navKey?: string;
  onNavChange?: (key: string) => void;
  status?: ShellStatus;
  children: ReactNode;
};

export function AppShell({
  appKey, title, subtitle: _subtitle, icon: _icon, nav, navItems, navKey, onNavChange, status, children,
}: AppShellProps) {
  return (
    /*
     * 平铺结构，与主站同构（2026-11-18 用户「要保持跟组织的一个样式规范」）：
     *   侧栏贯穿整高、贴左、200px、右侧一条边框；
     *   侧栏 = 顶部「返回工作台」+ 应用导航 + 底部「账户/通知」；
     *   右侧列 = 内容 + 状态条（2026-11-19 起不再有固定顶栏）。
     */
    <div className="flex h-screen bg-background" data-app-shell={appKey}>
      {/* 侧栏始终渲染：顶部返回 / 底部账户是工厂级入口，不能等数据（nav 为 null 时
          加载骨架阶段也要能返回、能看账户；只有中间导航内容依赖配方数据）。 */}
      <aside className={`hidden ${SIDEBAR_WIDTH} flex-col overflow-hidden ${DIVIDER.right} ${SURFACE.sidebar} md:flex`}>
        <SidebarTop />
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">{nav}</div>
        <SidebarBottom />
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        {/* 窄屏导航：侧栏藏起来，改用下拉，避免 375px 下横向滚动（A8 响应式下限）。
            返回/账户入口也补在这里，否则窄屏就丢了这两个工厂级入口。 */}
        <div className={`md:hidden ${DIVIDER.bottom} ${SURFACE.topbar}`}>
          <div className="flex items-center gap-2 px-3 py-2">
            <SidebarTop compact />
            <span className={`min-w-0 flex-1 truncate ${TEXT.hint} text-muted-foreground`}>{title}</span>
            <SidebarBottom compact />
          </div>
          {navItems && navItems.length > 0 && (
            <div className="px-3 pb-2">
              <select
                aria-label="切换视图"
                value={navKey || ''}
                onChange={(e) => onNavChange?.(e.target.value)}
                className={`h-9 w-full ${RADIUS.control} border border-border bg-background px-3 ${TEXT.table} outline-none`}
              >
                {navItems.map((n) => (
                  <option key={n.key} value={n.key}>{n.group ? `${n.group} · ${n.label}` : n.label}</option>
                ))}
              </select>
            </div>
          )}
        </div>

        <main className={`min-h-0 flex-1 overflow-hidden ${SURFACE.page}`}>
          {children}
        </main>
        <StatusBar status={status} />
      </div>
    </div>
  );
}

/* ── 侧栏顶部：返回工作台（工厂统一，固定在导航最上边）───────────────── */
function SidebarTop({ compact = false }: { compact?: boolean }) {
  return (
    <Link
      to="/workbench"
      title="返回工作台"
      aria-label="返回工作台"
      className={
        compact
          ? `inline-flex shrink-0 items-center gap-1.5 ${RADIUS.control} px-1.5 py-1 ${TEXT.table} text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground`
          : `inline-flex shrink-0 items-center gap-1.5 ${DIVIDER.bottom} px-3 py-3 ${TEXT.table} text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground`
      }
    >
      <ArrowLeft className="size-4" />
      <span>工作台</span>
    </Link>
  );
}

/* ── 侧栏底部：账户卡片（工厂统一，固定在导航最下边）───────────────────
 * 用户环境没有独立通知界面：原铃铛指向 /handoff（派活演示页），点了会跳离应用，
 * 属误导入口，2026-11-19 去掉。通知未来做成应用内页面再加回。
 */
function SidebarBottom({ compact = false }: { compact?: boolean }) {
  if (compact) {
    return <AccountMenu />;
  }
  return (
    <div className={`shrink-0 ${DIVIDER.top} p-2.5`}>
      <AccountMenu full />
    </div>
  );
}

/* ── 账户菜单：安全边界，只有外壳能画 ─────────────────────────────────── */
function AccountMenu({ full = false }: { full?: boolean }) {
  const user = useAuthStore((s) => s.user);
  const logout = useAuthStore((s) => s.logout);
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const busyRef = useRef(false);

  const name = user?.display_name || user?.username || '未登录';
  const initial = name.slice(0, 1).toUpperCase();
  const avatarColor = user?.avatar_color || undefined;
  const subtitle = user?.role === 'admin' ? '平台运营' : (user?.org_name || '组织成员');

  const doLogout = useCallback(async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    try {
      await logout();
    } finally {
      busyRef.current = false;
      navigate('/login', { replace: true });
    }
  }, [logout, navigate]);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          aria-label="账户菜单"
          className={
            full
              ? `flex w-full items-center gap-2.5 rounded-lg border border-border bg-background/60 px-2 py-2 text-left transition-colors hover:bg-muted/60`
              : `inline-flex items-center gap-1.5 ${RADIUS.control} p-0.5 pr-1 transition-colors hover:bg-muted/60`
          }
        >
          <span
            className={`flex ${full ? 'size-8' : 'size-6'} shrink-0 items-center justify-center rounded-md ${TEXT.hint} font-semibold text-white ${avatarColor ? '' : 'bg-muted-foreground/70'}`}
            style={avatarColor ? { backgroundColor: avatarColor } : undefined}
          >
            {user?.avatar_emoji || initial}
          </span>
          <span className={`min-w-0 ${full ? 'flex-1' : `hidden max-w-[90px] ${TEXT.hint} text-muted-foreground lg:inline`}`}>
            <span className={`block truncate ${full ? TEXT.table + ' font-semibold' : ''}`}>{name}</span>
            {full && <span className={`block truncate ${TEXT.micro} text-muted-foreground`}>{subtitle}</span>}
          </span>
          {full && <ChevronsUpDown className="size-3.5 shrink-0 text-muted-foreground/70" />}
        </button>
      </PopoverTrigger>
      <PopoverContent side={full ? 'top' : 'bottom'} align="start" className="w-56 p-1">
        <div className="px-2 py-1.5">
          <div className={`truncate ${TEXT.table} font-medium`}>{name}</div>
          <div className={`truncate ${TEXT.micro} text-muted-foreground`}>{subtitle}</div>
        </div>
        <div className="my-1 h-px bg-border" />
        <button
          onClick={() => { setOpen(false); navigate('/settings?tab=profile'); }}
          className={`flex w-full items-center gap-2 ${RADIUS.control} px-2 py-1.5 text-left ${TEXT.table} hover:bg-muted/60`}
        >
          <UserCog className="size-3.5" />个人资料
        </button>
        <button
          onClick={() => { setOpen(false); navigate('/settings'); }}
          className={`flex w-full items-center gap-2 ${RADIUS.control} px-2 py-1.5 text-left ${TEXT.table} hover:bg-muted/60`}
        >
          <Settings className="size-3.5" />设置
        </button>
        <div className="my-1 h-px bg-border" />
        <button
          onClick={() => void doLogout()}
          className={`flex w-full items-center gap-2 ${RADIUS.control} px-2 py-1.5 text-left ${TEXT.table} text-destructive hover:bg-destructive/10`}
        >
          <LogOut className="size-3.5" />退出登录
        </button>
      </PopoverContent>
    </Popover>
  );
}

/* ── 状态条：数据来源 / 可写或只读 / 刷新 ─────────────────────────────── */
function StatusBar({ status }: { status?: ShellStatus }) {
  if (!status) return null;
  const degraded = status.health === 'degraded';
  return (
    <footer
      className={`flex ${BAR_HEIGHT.status} shrink-0 items-center gap-2 ${DIVIDER.top} ${SURFACE.topbar} px-3 md:px-6 ${TEXT.hint} text-muted-foreground`}
      aria-label="应用状态条"
    >
      <span className={`inline-flex items-center gap-1 ${degraded ? 'text-amber-600' : ''}`}>
        <span className={`size-1.5 rounded-full ${degraded ? 'bg-amber-500' : status.health === 'ok' ? 'bg-emerald-500' : 'bg-muted-foreground/40'}`} />
        {degraded
          ? '底座异常'
          // 没拿到数据时不能显示"数据已连接"：状态条谎报健康比不显示更糟
          : status.source || (status.health === 'ok' ? '数据已连接' : '尚未读取到数据')}
      </span>
      {status.mode && (
        <>
          <span className="text-border">|</span>
          <span className={status.mode === 'editable' ? 'text-primary' : ''}>
            {status.mode === 'editable' ? '可编辑写回' : '只读'}
          </span>
        </>
      )}
      <span className="ml-auto flex items-center gap-2">
        <span className="hidden sm:inline">配方驱动 · 通用渲染</span>
        {status.lastSync && <span className="hidden md:inline">更新于 {status.lastSync}</span>}
        {status.onRefresh && (
          <button
            onClick={status.onRefresh}
            disabled={status.refreshing}
            className="inline-flex items-center gap-1 transition-colors hover:text-foreground disabled:opacity-50"
          >
            <RefreshCw className={`size-2.5 ${status.refreshing ? 'animate-spin' : ''}`} />刷新
          </button>
        )}
      </span>
    </footer>
  );
}
