import { tenantBrandName } from '@/config/tenant';
/**
 * 移动端工作台首页（手机专属设计，2026-09）
 *
 * 手机界面信息密度低、拇指操作为主，因此把电脑版 14 个菜单 +
 * 8 个工作区平铺重排为「首页」：
 *   顶栏：Logo · 当前工作区 pill（点击弹底部抽屉）· 头像（进「我的」）
 *   我的任务摘要卡：待办 / 审批 / 通知计数 → 工作台任务
 *   快捷宫格：保留业务模块，任务不再重复占一个入口
 *   最近对话：按活跃时间取前 3 个工作区
 *   底部 DOCK：首页 · 对话 · ✉️（发起对话）· 客户 · 我的
 */
import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  MessageCircle,
  Building2,
  FolderKanban,
  Bot,
  LayoutDashboard,
  Mail,
  BookOpen,
  BookOpenCheck,
  ChevronDown,
  Plus,
  Pin,
  Check,
  Sparkles,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { useAuthStore } from '../stores/auth';
import { useBillingStore } from '../stores/billing';
import { useChatStore } from '../stores/chat';
import { useBusinessStore } from '../stores/business';
import { EmojiAvatar } from '../components/common/EmojiAvatar';
import { CreateContainerDialog } from '../components/chat/CreateContainerDialog';
import { filterNavItems } from '../components/layout/nav-items';
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { cn } from '@/lib/utils';
import { compareByLastActivity, type GroupEntry } from '../utils/group-utils';

/** 首页快捷宫格（实际可见项按权限过滤） */
interface QuickEntry {
  path: string;
  label: string;
  icon: LucideIcon;
  tint: string;
}

const QUICK_ENTRIES: QuickEntry[] = [
  { path: '/chat', label: 'AI 工作台', icon: MessageCircle, tint: 'bg-sky-500/15 text-sky-500' },
  { path: '/crm', label: 'CRM系统', icon: Building2, tint: 'bg-emerald-500/15 text-emerald-500' },
  { path: '/email-business', label: '邮件业务', icon: Mail, tint: 'bg-rose-500/15 text-rose-500' },
  { path: '/projects', label: '项目管理', icon: FolderKanban, tint: 'bg-violet-500/15 text-violet-500' },
  { path: '/digital-staff', label: '数字员工', icon: Bot, tint: 'bg-orange-500/15 text-orange-500' },
  { path: '/dashboard', label: '业务驾驶舱', icon: LayoutDashboard, tint: 'bg-cyan-500/15 text-cyan-500' },
  { path: '/knowledge', label: '知识库', icon: BookOpen, tint: 'bg-indigo-500/15 text-indigo-500' },
  { path: '/proposals', label: '方案库', icon: BookOpenCheck, tint: 'bg-stone-500/15 text-stone-500' },
];

/** 相对时间：刚刚 / N 分钟前 / N 小时前 / 昨天 / 日期 */
function formatRelative(time?: string): string {
  if (!time) return '';
  const t = new Date(time).getTime();
  if (Number.isNaN(t)) return '';
  const diff = Date.now() - t;
  if (diff < 60_000) return '刚刚';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  if (diff < 172_800_000) return '昨天';
  const d = new Date(t);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

/** 摘要文本：去除同步/图片等方括号标记 */
function excerpt(msg?: string): string {
  return (msg || '').replace(/\[[^\]]*\]/g, '').trim().slice(0, 40);
}

export function MobileHomePage() {
  const navigate = useNavigate();
  const user = useAuthStore((s) => s.user);
  const billingEnabled = useBillingStore((s) => s.billingEnabled);
  const isAdmin = user?.role === 'admin';
  const { groups, currentGroup, selectGroup, loadGroups } = useChatStore();
  const todos = useBusinessStore((s) => s.todos);
  const loadTodos = useBusinessStore((s) => s.loadTodos);

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);

  useEffect(() => {
    loadGroups();
    loadTodos({});
  }, [loadGroups, loadTodos]);

  // 工作区（按最近活跃排序；主工作区在前）
  const entries = useMemo(() => {
    const arr: GroupEntry[] = Object.entries(groups).map(([jid, info]) => ({
      jid,
      ...info,
    }));
    arr.sort((a, b) => {
      if (a.is_my_home) return -1;
      if (b.is_my_home) return 1;
      return compareByLastActivity(a, b);
    });
    return arr;
  }, [groups]);

  const currentWs = entries.find((e) => e.jid === currentGroup) || entries[0];

  // 待办计数（与待办中心一致：只数开放项）
  const todoCounts = useMemo(() => {
    const c = { work: 0, approval: 0, notice: 0 };
    for (const t of todos) {
      if (t.status === 'open') c[t.kind] = (c[t.kind] || 0) + 1;
    }
    return c;
  }, [todos]);
  const todoTotal = todoCounts.work + todoCounts.approval + todoCounts.notice;

  // 宫格按权限过滤（billing/adminOnly 与侧栏目录一致）
  const quick = useMemo(() => {
    const allowed = new Set(
      filterNavItems(billingEnabled, isAdmin).map((i) => i.path),
    );
    return QUICK_ENTRIES.filter((e) => allowed.has(e.path));
  }, [billingEnabled, isAdmin]);

  const recent = useMemo(() => entries.slice(0, 3), [entries]);

  const openWs = (e: GroupEntry) => {
    selectGroup(e.jid);
    setDrawerOpen(false);
    navigate(`/chat/${e.folder}`);
  };

  const userInitial = (user?.display_name || user?.username || '?')[0].toUpperCase();

  return (
    <div className="min-h-full pb-2">
      {/* 顶栏 */}
      <header className="flex items-center gap-2.5 px-4 pt-4 pb-2">
        <img
          src={`${import.meta.env.BASE_URL}icons/brand-mark.png`}
          alt={tenantBrandName()}
          className="h-8 w-8 flex-shrink-0"
        />
        <button
          type="button"
          onClick={() => setDrawerOpen(true)}
          className="flex-1 flex items-center justify-between gap-2 rounded-xl border border-border/70 bg-background/60 px-3.5 py-2.5 text-left cursor-pointer active:scale-[0.98] transition-transform"
        >
          <span className="text-[15px] font-semibold truncate">
            {currentWs?.name || '选择工作区'}
          </span>
          <ChevronDown className="h-4 w-4 flex-shrink-0 text-muted-foreground" />
        </button>
        <button
          type="button"
          onClick={() => navigate('/me')}
          className="rounded-full cursor-pointer"
          aria-label="我的"
        >
          <EmojiAvatar
            imageUrl={user?.avatar_url}
            emoji={user?.avatar_emoji}
            color={user?.avatar_color}
            fallbackChar={userInitial}
            size="md"
            className="w-8 h-8"
          />
        </button>
      </header>

      {/* AI 工作台中的“我的任务”摘要 */}
      <section className="px-4 mt-2">
        <button
          type="button"
          onClick={() => navigate('/todo-center')}
          className="w-full flex items-center gap-3 rounded-2xl border border-border/70 bg-gradient-to-r from-sky-500/10 via-indigo-500/10 to-violet-500/10 px-4 py-3.5 text-left cursor-pointer active:scale-[0.99] transition-transform"
        >
          <div className="grid place-items-center w-10 h-10 rounded-xl bg-sky-500/15 text-sky-500">
            <Sparkles className="h-5 w-5" />
          </div>
          <div className="flex-1 min-w-0">
            <div className="text-[13px] font-semibold">我的任务</div>
            <div className="text-[11px] text-muted-foreground mt-0.5 truncate">
              我的待办 {todoCounts.work} · 待审批 {todoCounts.approval} · 通知 {todoCounts.notice}
            </div>
          </div>
          {todoTotal > 0 && (
            <span className="grid place-items-center min-w-5 h-5 rounded-full bg-primary text-[10px] font-bold text-primary-foreground px-1.5">
              {todoTotal}
            </span>
          )}
          <ChevronDown className="h-4 w-4 text-muted-foreground -rotate-90" />
        </button>
      </section>

      {/* 8 宫格 */}
      <section className="px-4 mt-4">
        <div className="grid grid-cols-4 gap-2.5">
          {quick.map(({ path, label, icon: Icon, tint }) => (
            <button
              key={path}
              type="button"
              onClick={() => navigate(path)}
              className="flex flex-col items-center gap-1.5 rounded-2xl border border-border/70 bg-background/60 px-1 pb-2.5 pt-3 cursor-pointer active:scale-[0.96] transition-transform"
            >
              <span className={cn('grid place-items-center w-9 h-9 rounded-xl', tint)}>
                <Icon className="h-[18px] w-[18px]" />
              </span>
              <span className="text-[10.5px] font-medium text-muted-foreground">
                {label}
              </span>
            </button>
          ))}
        </div>
      </section>

      {/* 最近对话 */}
      {recent.length > 0 && (
        <section className="px-4 mt-5">
          <div className="px-1 pb-1 text-[11px] font-medium tracking-[0.06em] text-muted-foreground">
            最近对话
          </div>
          <div className="space-y-1.5">
            {recent.map((e) => (
              <button
                key={e.jid}
                type="button"
                onClick={() => openWs(e)}
                className="w-full flex items-center gap-3 rounded-xl border border-border/60 bg-background/50 px-3 py-2.5 text-left cursor-pointer active:scale-[0.99] transition-transform"
              >
                <span className="grid place-items-center w-9 h-9 rounded-lg bg-muted text-[15px] font-bold flex-shrink-0">
                  {(e.name || '?')[0]}
                </span>
                <span className="flex-1 min-w-0">
                  <span className="flex items-center gap-1.5">
                    <span className="text-[13px] font-semibold truncate">{e.name}</span>
                    {e.is_my_home && (
                      <span className="text-[9px] font-bold text-primary shrink-0">主</span>
                    )}
                  </span>
                  <span className="block text-[11px] text-muted-foreground truncate">
                    {excerpt(e.lastMessage) || '尚未对话'}
                  </span>
                </span>
                <span className="text-[10px] text-muted-foreground flex-shrink-0">
                  {formatRelative(e.lastMessageTime)}
                </span>
              </button>
            ))}
          </div>
        </section>
      )}

      {/* 工作区切换（底部抽屉） */}
      <Sheet open={drawerOpen} onOpenChange={setDrawerOpen}>
        <SheetContent
          side="bottom"
          className="flex flex-col h-[72%] rounded-t-2xl px-3 pb-4"
        >
          <SheetHeader className="px-1">
            <SheetTitle className="text-base">切换工作区</SheetTitle>
          </SheetHeader>
          <div className="flex-1 overflow-y-auto -mx-1 px-1 space-y-1 mt-1">
            {entries.map((e) => {
              const active = e.jid === currentGroup;
              return (
                <button
                  key={e.jid}
                  type="button"
                  onClick={() => openWs(e)}
                  className={cn(
                    'w-full flex items-center gap-3 rounded-xl px-3 py-2.5 text-left cursor-pointer active:scale-[0.99] transition-transform',
                    active ? 'bg-primary/10 border border-primary/25' : 'border border-transparent',
                  )}
                >
                  <span className="grid place-items-center w-9 h-9 rounded-lg bg-muted text-[15px] font-bold flex-shrink-0">
                    {(e.name || '?')[0]}
                  </span>
                  <span className="flex-1 min-w-0">
                    <span className="flex items-center gap-1.5">
                      <span className="text-[13.5px] font-semibold truncate">{e.name}</span>
                      {e.is_my_home && (
                        <span className="text-[9px] font-bold text-primary shrink-0">主</span>
                      )}
                      <span className="text-[9px] text-muted-foreground shrink-0">
                        {formatRelative(e.lastMessageTime)}
                      </span>
                    </span>
                    <span className="block text-[11px] text-muted-foreground truncate">
                      {excerpt(e.lastMessage) || '尚未对话'}
                    </span>
                  </span>
                  {e.pinned_at && <Pin className="h-3.5 w-3.5 text-muted-foreground flex-shrink-0" />}
                  {active && <Check className="h-4 w-4 text-primary flex-shrink-0" />}
                </button>
              );
            })}
          </div>
          <button
            type="button"
            onClick={() => {
              setDrawerOpen(false);
              setCreateOpen(true);
            }}
            className="mt-2 flex items-center justify-center gap-1.5 rounded-xl border border-dashed border-border py-3 text-[13px] font-medium text-muted-foreground cursor-pointer active:scale-[0.99] transition-transform"
          >
            <Plus className="h-4 w-4" /> 新建工作区
          </button>
        </SheetContent>
      </Sheet>

      <CreateContainerDialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={(jid, folder) => {
          selectGroup(jid);
          navigate(`/chat/${folder}`);
        }}
      />
    </div>
  );
}
