import { tenantBrandName } from '@/config/tenant';
import { NavLink, useLocation } from 'react-router-dom';
import { useState } from 'react';
import { Menu, Moon, Monitor, Sun, PanelRightClose, PanelRightOpen } from 'lucide-react';
import { useAuthStore } from '../../stores/auth';
import { useBillingStore } from '../../stores/billing';
import { useCreditsStore } from '../../stores/credits';
import { useBusinessStore } from '../../stores/business';
import { useResourcePanelStore } from '../../stores/resource-panel';
import { useThemeToggle } from '../../hooks/useThemeToggle';
import { Sheet, SheetContent, SheetTitle, SheetDescription, SheetTrigger } from '../ui/sheet';
import { NeoNavigation } from './NeoNavigation';
import { baseNavItems } from './nav-items';

export function NeoAppHeader() {
  const { pathname } = useLocation();
  const [menuOpen, setMenuOpen] = useState(false);
  const isAdmin = useAuthStore((s) => s.user?.role === 'admin');
  const billingEnabled = useBillingStore((s) => s.billingEnabled);
  const creditsEnabled = useCreditsStore((s) => s.status?.creditsEnabled === true);
  const todoCount = useBusinessStore((s) => s.openTodoCount);
  const appName = useAuthStore((s) => s.appearance?.appName) || tenantBrandName();
  const { theme, toggleTheme } = useThemeToggle();
  const railOpen = useResourcePanelStore((s) => s.open);
  const toggleRail = () => {
    const st = useResourcePanelStore.getState();
    if (st.open) st.closePanel();
    else st.openRail();
  };
  const themeTitle = theme === 'light' ? '切换到暗色模式' : theme === 'dark' ? '跟随系统' : '切换到亮色模式';
  const name = pathname.startsWith('/chat') ? '工作台' : pathname === '/dashboard' ? '经营总览' : pathname === '/crm' ? 'CRM系统' : pathname === '/todo-center' ? '待办中心' : baseNavItems.find((i) => pathname.startsWith(i.path))?.label || '业务平台';
  const digitalRoutes = [['/digital-staff', '数字员工'], ['/capabilities', '能力库']];
  const isDigital = digitalRoutes.some(([path]) => pathname.startsWith(path));
  return <>
    <div className="nb-app-header"><div className="flex items-center gap-2">
      <Sheet open={menuOpen} onOpenChange={setMenuOpen}><SheetTrigger asChild><button className="nb-button md:hidden" aria-label="打开业务导航"><Menu size={16} /></button></SheetTrigger><SheetContent side="left" className="w-64 overflow-y-auto p-4"><SheetTitle>业务导航</SheetTitle><SheetDescription className="sr-only">选择需要进入的业务模块</SheetDescription><div onClick={(e) => { if ((e.target as HTMLElement).closest('a')) setMenuOpen(false); }}><NeoNavigation billingEnabled={billingEnabled} isAdmin={isAdmin} todoCount={todoCount} creditsEnabled={creditsEnabled} /></div></SheetContent></Sheet>
      <span>{appName}<span className="nb-crumb-divider">/</span>{name}</span></div><div className="flex items-center gap-1">
      <time dateTime={new Date().toISOString().slice(0, 10)}>{new Date().toLocaleDateString('zh-CN', { year: 'numeric', month: 'long', day: 'numeric', weekday: 'long' })}</time>
      <button type="button" onClick={toggleTheme} className="nb-icon-btn" title={themeTitle} aria-label={themeTitle}>
        {theme === 'light' ? <Moon size={16} /> : theme === 'dark' ? <Monitor size={16} /> : <Sun size={16} />}
      </button>
      <button type="button" onClick={toggleRail} className="nb-icon-btn" title={railOpen ? '收起文件区' : '展开文件区'} aria-label={railOpen ? '收起文件区' : '展开文件区'} aria-pressed={railOpen}>
        {railOpen ? <PanelRightClose size={16} /> : <PanelRightOpen size={16} />}
      </button>
    </div></div>
    {isDigital && <nav className="nb-section-tabs" aria-label="数字员工模块">{digitalRoutes.map(([path,label]) => <NavLink key={path} to={path}>{label}</NavLink>)}</nav>}
  </>;
}
