import { NavLink, useLocation } from 'react-router-dom';
import { MessageCircle, Bot, Megaphone, LogOut, Receipt, Users, Handshake } from 'lucide-react';
import { cn } from '@/lib/utils';
import { appPath } from '@/lib/appBase';

// 侧栏分两组：智能工作台沿用既有入口；业务模块是 docs/226 §18 新增的三个页面。
const groups = [
  {
    label: '智能工作台',
    items: [
      { to: '/chat', label: '对话', icon: MessageCircle },
      { to: '/agents', label: '智能体', icon: Bot },
    ],
  },
  {
    label: '业务模块',
    items: [
      { to: '/expense', label: '费用报销', icon: Receipt },
      { to: '/hr', label: '人事', icon: Users },
      { to: '/partners', label: '伙伴管理', icon: Handshake },
    ],
  },
  {
    label: '运营',
    items: [{ to: '/social', label: '社媒运营', icon: Megaphone }],
  },
];

export default function AppShell({ children }: { children: React.ReactNode }) {
  const loc = useLocation();
  return (
    <div className="flex h-screen w-full bg-[#FAF9F6] dark:bg-background">
      <nav className="h-full w-[133px] min-w-[133px] flex-shrink-0 flex flex-col border-r border-navy-900/[0.06] bg-[#F5F3EE]/80 dark:bg-muted/30">
        <div className="flex flex-col items-center gap-1 px-2.5 pt-4 pb-3 flex-shrink-0">
          <div className="w-8 h-8 rounded-lg overflow-hidden bg-bronze-500 flex items-center justify-center text-white text-[13px] font-bold">三</div>
          <span className="text-[12px] font-semibold text-navy-900 select-none">社媒运营</span>
          <span className="text-[9px] tracking-wider text-muted-foreground">V1.0</span>
        </div>
        <div className="flex-1 overflow-y-auto px-2.5 py-2">
          {groups.map((group) => (
            <div key={group.label} className="mb-2">
              <div className="px-2 pb-1 pt-1 text-[9px] font-semibold tracking-wider text-muted-foreground/70">{group.label}</div>
              <div className="space-y-0.5">
                {group.items.map(({ to, label, icon: Icon }) => {
                  const active = loc.pathname.startsWith(to);
                  return (
                    <NavLink
                      key={to}
                      to={to}
                      className={cn(
                        'sidebar-nav-item relative flex items-center gap-1.5 rounded-lg px-2 py-2 text-[13px] leading-[1.5] transition-colors',
                        active ? 'bg-bronze-100/50 font-bold text-navy-900' : 'font-semibold text-foreground/75 hover:bg-accent/60'
                      )}
                    >
                      {active && <span className="sidebar-nav-indicator absolute left-0 top-1/2 -translate-y-1/2 h-5 w-[3px] rounded-r bg-bronze-500" />}
                      <Icon className="w-4 h-4 shrink-0" strokeWidth={1.75} />
                      <span className="truncate">{label}</span>
                    </NavLink>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
        <div className="flex-shrink-0 border-t border-navy-900/[0.06] px-3 py-2">
          <a href={appPath('/logout')} className="flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-[13px] font-semibold text-foreground/75 hover:bg-accent/60">
            <LogOut className="w-4 h-4 shrink-0" strokeWidth={1.75} />
            <span className="truncate">退出</span>
          </a>
        </div>
      </nav>
      <main className="flex-1 min-w-0 overflow-auto">{children}</main>
    </div>
  );
}
