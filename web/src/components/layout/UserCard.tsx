/**
 * 底部用户卡片（T13②，对齐 WorkBuddy 左下角样式）：
 *   头像 + 姓名 + 副标题（组织名·套餐；平台账号/admin 显示「平台运营」）
 *   点击弹出向上菜单：个人资料 / 修改密码 / (admin) 个人相关 / 退出登录——管理入口在侧栏管理组，不重复。
 */
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { UserCog, KeyRound, LogOut, ChevronsUpDown, Coins, Ticket, CheckSquare, Palette, GraduationCap, Zap, Bug, Timer } from 'lucide-react';
import { EmojiAvatar } from '../common/EmojiAvatar';
import { useAuthStore } from '../../stores/auth';
import { useOrgStore } from '../../stores/org';
import { useBugReportStore } from '../../stores/bug-report';

interface MySummary { balance: number; dailyCap: number; lowBalance: boolean }
function useMySummary(open: boolean) {
  const [summary, setSummary] = useState<MySummary | null>(null);
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    fetch('/api/credits/my/summary', { headers: { accept: 'application/json' } })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (!cancelled) setSummary(d); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [open]);
  return summary;
}

const PLAN_LABELS: Record<string, string> = {
  free: '免费版',
  standard: '标准版',
  upgrade: '升级版',
  flagship: '旗舰版'};

export function UserCard() {
  const navigate = useNavigate();
  const user = useAuthStore((s) => s.user);
  const orgOverview = useOrgStore((s) => s.overview);
  const isAdmin = user?.role === 'admin';
  const userInitial = (user?.display_name || user?.username || '?')[0].toUpperCase();

  // 副标题：组织名+套餐（member 访问 /api/org/overview 403 → 平台账号）
  const [subtitle, setSubtitle] = useState<string>('…');
  useEffect(() => {
    if (isAdmin) {
      setSubtitle('平台运营');
      return;
    }
    if (!user?.org_id) {
      setSubtitle('平台账号');
      return;
    }
    // org store 已有 overview（侧栏进站已拉）直接用；否则按角色兜底。
    // 注意：组织成员访问 /api/org/overview 会 403（需要 org_role），
    // 这时不能标成「平台账号」——那是平台管理员的身份，标错了会让人以为
    // 自己有平台权限。有 org_id 就是组织成员。
    const orgName = orgOverview?.name ?? '';
    const planLabel = orgOverview?.planLabel ?? PLAN_LABELS[orgOverview?.plan ?? ''] ?? '';
    if (orgName) {
      setSubtitle(planLabel ? `${orgName} · ${planLabel}` : orgName);
    } else {
      setSubtitle('组织成员');
    }
  }, [isAdmin, user?.org_id, orgOverview]);

  const go = (path: string) => {
    navigate(path);
  };

  const menuItemCls =
    'w-full flex items-center gap-2.5 px-3 py-2 text-sm rounded-md hover:bg-accent text-foreground cursor-pointer';

  const [menuOpen, setMenuOpen] = useState(false);
  const summary = useMySummary(menuOpen);
  // 余量占比：分母取「日上限」与「当前余额」的较大者（余额可能因充值远大于日上限），并封顶 100%
  const todayLeftPct = summary && summary.dailyCap > 0
    ? Math.min(100, Math.max(0, Math.round((summary.balance / Math.max(summary.dailyCap, summary.balance)) * 100)))
    : null;

  return (
    <Popover open={menuOpen} onOpenChange={setMenuOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="flex w-full items-center gap-2.5 rounded-xl border border-navy-900/[0.08] bg-white/60 px-2.5 py-2 text-left transition-colors hover:bg-accent/70 cursor-pointer dark:bg-white/5"
        >
          <EmojiAvatar
            imageUrl={user?.avatar_url}
            emoji={user?.avatar_emoji}
            color={user?.avatar_color}
            fallbackChar={userInitial}
            size="md"
            className="w-8 h-8 shrink-0"
          />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-semibold leading-tight text-navy-900">
              {user?.display_name || user?.username}
            </span>
            <span className="block truncate text-xs leading-tight text-muted-foreground">
              {subtitle}
            </span>
          </span>
          <ChevronsUpDown className="w-3.5 h-3.5 shrink-0 text-muted-foreground/70" />
        </button>
      </PopoverTrigger>
      <PopoverContent side="top" align="start" className="w-72 p-1.5">
        <div className="px-3 py-2 text-xs font-medium text-muted-foreground truncate border-b border-border mb-1">
          {user?.display_name || user?.username}
        </div>
        {/* 积分余量速览（参考图片样式：余额大数字 + 今日余量进度条 + GLM 配额入口） */}
        {summary ? (
          <button
            className="w-full px-3 py-2.5 mb-1 rounded-md bg-muted/60 hover:bg-muted cursor-pointer text-left"
            onClick={() => go('/credits')}
          >
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <Zap className="w-3.5 h-3.5 text-amber-500" /> 积分余额
              </span>
              <span className="text-[11px] text-muted-foreground">
                今日剩 {todayLeftPct !== null ? `${todayLeftPct}%` : '—'}
              </span>
            </div>
            <div className="mt-0.5 text-xl font-bold leading-tight tabular-nums text-foreground">
              {summary.balance.toLocaleString()}
            </div>
            <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-border/60">
              <div
                className={`h-full rounded-full ${summary.lowBalance ? 'bg-red-500' : 'bg-emerald-500'}`}
                style={{ width: `${todayLeftPct ?? 0}%` }}
              />
            </div>
            <div className="mt-1 text-[10px] text-muted-foreground">
              日上限 {summary.dailyCap.toLocaleString()}
              {summary.lowBalance && <span className="ml-1 text-red-500 font-medium">余额偏低</span>}
            </div>
          </button>
        ) : (
          <button
            className="w-full px-3 py-2 mb-1 rounded-md bg-muted/60 hover:bg-muted cursor-pointer text-left"
            onClick={() => go('/credits')}
          >
            <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <Zap className="w-3.5 h-3.5 text-amber-500" /> 积分与配额 →
            </span>
          </button>
        )}
        <button className={menuItemCls} onClick={() => go('/settings?tab=profile')}>
          <UserCog className="w-4 h-4" /> 个人资料
        </button>
        {/* 2026-11-09 用户要求：定时任务入口放到「个人资料」下面。
            2026-11-26 docs/201 §11：自动化 4 个页签 → 3 个，「定时任务」页签已取消，
            它的操作并进「自动化」表格行与回收站抽屉。入口保留，但改叫「自动化」并
            指向页面本身 —— 再叫「定时任务」会把人送到一个没有该页签的页面。 */}
        <button className={menuItemCls} onClick={() => go('/automation')}>
          <Timer className="w-4 h-4" /> 自动化
        </button>
        <button className={menuItemCls} onClick={() => go('/settings?tab=security')}>
          <KeyRound className="w-4 h-4" /> 修改密码
        </button>
        <button className={menuItemCls} onClick={() => go('/credits')}>
          <Coins className="w-4 h-4" /> 我的积分余额
        </button>
        <button className={menuItemCls} onClick={() => go('/credits?tab=redeem')}>
          <Ticket className="w-4 h-4" /> 兑换码
        </button>
        <button className={menuItemCls} onClick={() => go('/todo-center')}>
          <CheckSquare className="w-4 h-4" /> 我的待办
        </button>
        <button className={menuItemCls} onClick={() => go('/settings?tab=preferences')}>
          <Palette className="w-4 h-4" /> 外观与偏好
        </button>
        <button className={menuItemCls} onClick={() => go('/academy')}>
          <GraduationCap className="w-4 h-4" /> 学习中心
        </button>
        <button className={menuItemCls} onClick={() => useBugReportStore.getState().setOpen(true)}>
          <Bug className="w-4 h-4" /> 报告问题
        </button>
        <div className="my-1 border-t border-border" />
        <button
          className="w-full flex items-center gap-2 px-3 py-2 text-sm rounded-md hover:bg-destructive/10 text-destructive cursor-pointer"
          onClick={async () => {
            await useAuthStore.getState().logout();
            navigate('/login');
          }}
        >
          <LogOut className="w-4 h-4" /> 退出登录
        </button>
      </PopoverContent>
    </Popover>
  );
}
