import { tenantBrandName } from '@/config/tenant';
/**
 * 移动端「我的」页（手机专属设计，2026-09）
 *
 * 收容所有低频入口：业务页（驾驶舱/待办/项目）+ 资产库 + 数字员工体系 +
 * 系统管理 + 账户操作。底部 DOCK 只留高频 4 位，其余全部从这里进。
 */
import { useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  LogOut,
  UserCog,
  BarChart3,
  ChevronRight,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { useAuthStore } from '../stores/auth';
import { useBillingStore } from '../stores/billing';
import { EmojiAvatar } from '../components/common/EmojiAvatar';
import { LocalDataPlaceholder } from '../components/common/LocalDataPlaceholder';
import {
  filterNavGroups,
  filterTopNavItems,
} from '../components/layout/nav-items';
import { cn } from '@/lib/utils';

interface MenuRow {
  path: string;
  icon: LucideIcon;
  label: string;
  adminOnly?: boolean;
  requiresBilling?: boolean;
}

export function MobileMePage() {
  const navigate = useNavigate();
  const user = useAuthStore((s) => s.user);
  const billingEnabled = useBillingStore((s) => s.billingEnabled);
  const isAdmin = user?.role === 'admin';

  // 分组数据：与电脑版侧栏目录一致，仅权限过滤；
  // /chat、/crm 已占用底部 DOCK，这里不再重复列出。
  const sections = useMemo(() => {
    const top: MenuRow[] = filterTopNavItems(billingEnabled, isAdmin).filter(
      (i) => i.path !== '/chat' && i.path !== '/crm',
    );
    const groups = filterNavGroups(billingEnabled, isAdmin).map((g) => ({
      label: g.label,
      items: g.items as MenuRow[],
    }));
    return [{ label: '工作台', items: top }, ...groups];
  }, [billingEnabled, isAdmin]);

  const userInitial = (user?.display_name || user?.username || '?')[0].toUpperCase();

  const logout = async () => {
    await useAuthStore.getState().logout();
    navigate('/login');
  };

  const Row = ({ row }: { row: MenuRow }) => {
    const Icon = row.icon;
    return (
      <button
        key={row.path}
        type="button"
        onClick={() => navigate(row.path)}
        className="w-full flex items-center gap-3 rounded-xl px-3 py-3 text-left cursor-pointer active:bg-accent transition-colors"
      >
        <span className="grid place-items-center w-8 h-8 rounded-lg bg-muted">
          <Icon className="h-4 w-4 text-muted-foreground" />
        </span>
        <span className="flex-1 text-[13.5px] font-medium">{row.label}</span>
        <ChevronRight className="h-4 w-4 text-muted-foreground" />
      </button>
    );
  };

  return (
    <div className="min-h-full px-4 pt-4 pb-4">
      {/* 账号卡 */}
      <div className="flex items-center gap-3.5 rounded-2xl border border-border/70 bg-background/60 px-4 py-4">
        <EmojiAvatar
          imageUrl={user?.avatar_url}
          emoji={user?.avatar_emoji}
          color={user?.avatar_color}
          fallbackChar={userInitial}
          size="lg"
        />
        <div className="flex-1 min-w-0">
          <div className="text-[16px] font-bold truncate">
            {user?.display_name || user?.username}
          </div>
          <div className="text-[11px] text-muted-foreground mt-0.5">
            {user?.role === 'admin' ? '管理员' : '成员'} · AI 助手「{user?.ai_name || 'AI 助手'}」
          </div>
        </div>
        <button
          type="button"
          onClick={() => navigate('/settings?tab=profile')}
          className="grid place-items-center w-9 h-9 rounded-xl border border-border/70 text-muted-foreground cursor-pointer active:scale-95 transition-transform"
          aria-label="个人设置"
        >
          <UserCog className="h-4 w-4" />
        </button>
      </div>

      {/* 端云分工（edge）T03：本机资料库占位卡（组织成员；手机端明示数据在电脑上） */}
      <div className="mt-4">
        <LocalDataPlaceholder />
      </div>

      {/* 分组菜单 */}
      {sections.map((sec) => (
        <div key={sec.label} className="mt-4">
          <div className="px-3 pb-1 text-[11px] font-medium tracking-[0.06em] text-muted-foreground">
            {sec.label}
          </div>
          <div
            className={cn(
              'divide-y divide-border/50 rounded-2xl border border-border/70 bg-background/50 overflow-hidden',
            )}
          >
            {sec.items.map((row) => (
              <Row key={row.path} row={row} />
            ))}
          </div>
        </div>
      ))}

      {/* 账户操作 */}
      <div className="mt-4">
        <div className="px-3 pb-1 text-[11px] font-medium tracking-[0.06em] text-muted-foreground">
          账户
        </div>
        <div className="rounded-2xl border border-border/70 bg-background/50 divide-y divide-border/50 overflow-hidden">
          <button
            type="button"
            onClick={() => navigate('/usage')}
            className="w-full flex items-center gap-3 rounded-xl px-3 py-3 text-left cursor-pointer active:bg-accent transition-colors"
          >
            <span className="grid place-items-center w-8 h-8 rounded-lg bg-muted">
              <BarChart3 className="h-4 w-4 text-muted-foreground" />
            </span>
            <span className="flex-1 text-[13.5px] font-medium">用量统计</span>
            <ChevronRight className="h-4 w-4 text-muted-foreground" />
          </button>
          <button
            type="button"
            onClick={logout}
            className="w-full flex items-center gap-3 rounded-xl px-3 py-3 text-left cursor-pointer active:bg-destructive/10 transition-colors"
          >
            <span className="grid place-items-center w-8 h-8 rounded-lg bg-destructive/10">
              <LogOut className="h-4 w-4 text-destructive" />
            </span>
            <span className="flex-1 text-[13.5px] font-medium text-destructive">
              退出登录
            </span>
          </button>
        </div>
      </div>

      {/* 版本 */}
      <div className="text-center text-[10.5px] text-muted-foreground/70 mt-6 pb-2">
        {tenantBrandName()} · 移动端
      </div>
    </div>
  );
}
