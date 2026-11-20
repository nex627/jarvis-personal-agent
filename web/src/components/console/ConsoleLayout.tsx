/**
 * 后台壳（ConsoleLayout）—— 平台运营端，与前台 AppLayout 是两套壳。
 *
 * ── 这里只放「平台级」的东西（2026-11-14 第二轮修正）───────────────────
 *   平台概览、客户组织（开户/停用）、后台账号 —— 这三件是只有平台运营才做
 *   得的动作，也是这个后台存在的理由。
 *
 *   后面「巡检」那一组是视角功能：平台运营切到某个客户组织后，能看到该组织
 *   的成员、智能体、账本、派活，用来做客服和支持。它们和前台 /org 用的是
 *   同一批页面，只是数据范围由 X-Console-Org 决定。
 *
 * ── 不在这里的东西 ────────────────────────────────────────────────────
 *   组织管理员自己的管理动作（管本组织的人、额度、智能体）在**前台 /org**。
 *   组织管理员是用户端的人，不该再发一个后台账号；他登录用户端就能管。
 *   权限矩阵也留在前台（那是"我的组织里谁能干什么"的说明）。
 *
 * 视觉上刻意跟前台区分开：石墨侧栏 + 冷灰内容 + 青蓝强调，前台是象牙白 +
 * 暖光。一眼能看出自己现在在管平台还是在用自己的智能体。
 */

import { useEffect, useMemo } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom';
import {
  BarChart3,
  Building2,
  Coins,
  LogOut,
  Package,
  UserCog,
  Users,
  ArrowRightLeft,
  ExternalLink,
  ClipboardCheck,
  Database,
  SlidersHorizontal,
  Store,
} from 'lucide-react';

import { useConsoleAuth } from '@/stores/consoleAuth';
import { cn } from '@/lib/utils';

interface ConsoleNavItem {
  path: string;
  label: string;
  icon: typeof BarChart3;
  section: string;
  platformOnly?: boolean;
}

const NAV: ConsoleNavItem[] = [
  { path: '/console', label: '平台概览', icon: BarChart3, section: '平台' },
  { path: '/console/orgs', label: '客户组织', icon: Building2, section: '平台', platformOnly: true },
  { path: '/console/operators', label: '后台账号', icon: Users, section: '平台', platformOnly: true },
  // 应用市场（93 号 §二）：平台只做两件事——上架、记账。这里是"上架"的唯一入口。
  { path: '/console/market', label: '应用市场', icon: Store, section: '平台', platformOnly: true },
  // 注册表（31 号 B 节）：平台级全量视图，与「巡检」的组织视角分开。
  { path: '/console/capabilities', label: '能力注册表', icon: SlidersHorizontal, section: '注册表' },
  { path: '/console/services', label: '服务注册表', icon: Database, section: '注册表' },
  { path: '/console/reviews', label: '应用审核', icon: ClipboardCheck, section: '注册表' },
  // 巡检：先在上方切换「视角组织」，再看该组织的明细。只读为主。
  { path: '/console/accounts', label: '成员账号', icon: UserCog, section: '巡检' },
  { path: '/console/agents', label: '智能体', icon: Package, section: '巡检' },
  { path: '/console/credits', label: '积分账本', icon: Coins, section: '巡检' },
  { path: '/console/dispatch', label: '跨组织派活', icon: ArrowRightLeft, section: '巡检' },
];

export function ConsoleLayout() {
  const { account, orgs, currentOrg, switchOrg, logout, isPlatform } = useConsoleAuth();
  const location = useLocation();

  // 首屏若还没选组织（平台账号第一次进来），默认落到第一个可管组织
  useEffect(() => {
    if (!currentOrg && orgs.length) switchOrg(orgs[0].org_id);
  }, [currentOrg, orgs, switchOrg]);

  const items = useMemo(
    () => NAV.filter((i) => !i.platformOnly || isPlatform()),
    [isPlatform],
  );
  const sections = useMemo(() => {
    const out: Array<{ label: string; items: ConsoleNavItem[] }> = [];
    for (const item of items) {
      const last = out[out.length - 1];
      if (last && last.label === item.section) last.items.push(item);
      else out.push({ label: item.section, items: [item] });
    }
    return out;
  }, [items]);

  const currentOrgName =
    orgs.find((o) => o.org_id === currentOrg)?.display_name || currentOrg || '未选择组织';

  const title =
    [...NAV]
      .sort((a, b) => b.path.length - a.path.length)
      .find((i) => location.pathname === i.path || location.pathname.startsWith(i.path + '/'))
      ?.label || '平台概览';

  return (
    <div className="console-theme flex min-h-screen bg-background text-foreground">
      {/* ── 左侧：石墨 rail（青蓝强调，与前台的海军蓝+青铜是两套）─────── */}
      <aside className="hidden w-60 shrink-0 flex-col bg-[#0c141f] text-slate-300 md:flex">
        <div className="flex items-center gap-2.5 px-5 py-5">
          <div className="flex size-9 items-center justify-center rounded-md bg-white/[0.08] text-[13px] font-semibold text-[#22d3ee]">
            三施
          </div>
          <div className="min-w-0">
            <div className="truncate text-[13px] font-medium text-white">三施智能平台</div>
            <div className="font-mono text-[10px] uppercase tracking-[0.16em] text-slate-500">
              console
            </div>
          </div>
        </div>
        <div className="console-topline mx-5 h-[2px] rounded-full opacity-70" />

        <nav className="flex-1 space-y-6 px-3 py-2">
          {sections.map((section) => (
            <div key={section.label}>
              <div className="px-2 pb-1.5 text-[10px] font-medium uppercase tracking-[0.14em] text-slate-500">
                {section.label}
              </div>
              <div className="space-y-0.5">
                {section.items.map((item) => {
                  const Icon = item.icon;
                  const active =
                    location.pathname === item.path ||
                    location.pathname.startsWith(item.path + '/');
                  return (
                    <NavLink
                      key={item.path}
                      to={item.path}
                      className={cn(
                        'group relative flex items-center gap-2.5 rounded-md px-2.5 py-2 text-[13px] transition-colors',
                        active
                          ? 'bg-white/[0.09] text-white'
                          : 'text-slate-400 hover:bg-white/[0.05] hover:text-slate-100',
                      )}
                    >
                      {active && (
                        <span className="absolute left-0 top-1/2 h-4 w-[2px] -translate-y-1/2 rounded-full bg-[#22d3ee]" />
                      )}
                      <Icon className="size-4 shrink-0 opacity-80" />
                      {item.label}
                    </NavLink>
                  );
                })}
              </div>
            </div>
          ))}
        </nav>

        <div className="border-t border-white/[0.07] px-3 py-3">
          <a
            href="/"
            target="_blank"
            rel="noreferrer"
            className="flex items-center gap-2 rounded-md px-2.5 py-2 text-[12px] text-slate-400 transition-colors hover:bg-white/[0.05] hover:text-slate-200"
          >
            <ExternalLink className="size-3.5" />
            打开用户端
          </a>
          <div className="mt-1 flex items-center gap-2 px-2.5 py-2">
            <div className="flex size-7 items-center justify-center rounded-full bg-white/10 text-[11px] font-medium text-white">
              {(account?.display_name || account?.username || '?').slice(0, 1)}
            </div>
            <div className="min-w-0 flex-1">
              <div className="truncate text-[12px] text-slate-200">
                {account?.display_name || account?.username}
              </div>
              <div className="text-[10px] text-slate-500">
                {isPlatform() ? '平台运营' : '组织管理员（只读）'}
              </div>
            </div>
            <button
              type="button"
              onClick={() => void logout()}
              title="退出后台"
              className="rounded p-1 text-slate-500 hover:bg-white/10 hover:text-slate-200"
            >
              <LogOut className="size-4" />
            </button>
          </div>
        </div>
      </aside>

      {/* ── 右侧：内容区 ──────────────────────────────────────────────── */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* 顶部青蓝细线：后台独有的记号，跨页面恒定 */}
        <div className="console-topline h-[2px] shrink-0" />
        <header className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-border bg-card/70 px-4 backdrop-blur lg:px-6">
          <div className="flex min-w-0 items-center gap-2">
            <span className="text-[13px] font-medium text-foreground">{title}</span>
            <span className="hidden text-[11px] text-muted-foreground sm:inline">
              / {currentOrgName}
            </span>
          </div>

          <div className="flex items-center gap-2">
            {isPlatform() && orgs.length > 0 && (
              <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                <span className="hidden sm:inline">视角组织</span>
                <select
                  value={currentOrg || ''}
                  onChange={(e) => switchOrg(e.target.value)}
                  className="max-w-[220px] rounded-md border border-border bg-background px-2 py-1.5 text-[12px] text-foreground outline-none focus:ring-2 focus:ring-primary/20"
                >
                  {orgs.map((o) => (
                    <option key={o.org_id} value={o.org_id}>
                      {o.display_name || o.org_id}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <span className="hidden rounded-full border border-[#0891b2]/30 bg-[#0891b2]/[0.08] px-2 py-0.5 text-[10px] uppercase tracking-wider text-[#0e7490] sm:inline dark:text-[#67e8f9]">
              {isPlatform() ? 'platform' : 'org admin'}
            </span>
          </div>
        </header>

        {/* 移动端（窄屏）时的横向导航：后台主要给桌面用，但手机临时看一眼也能进去 */}
        <div className="flex gap-1 overflow-x-auto border-b border-border bg-card/40 px-3 py-2 md:hidden">
          {items.map((i) => (
            <Link
              key={i.path}
              to={i.path}
              className={cn(
                'shrink-0 rounded-md px-2.5 py-1 text-[12px]',
                location.pathname === i.path
                  ? 'bg-foreground text-background'
                  : 'text-muted-foreground',
              )}
            >
              {i.label}
            </Link>
          ))}
        </div>

        {/* key=currentOrg：切组织即整页重挂，避免各页各自监听组织变化 */}
        <main key={currentOrg || 'no-org'} className="min-h-0 flex-1 overflow-y-auto">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
