import { tenantBrandName } from '@/config/tenant';
import {
  Gauge,
  Info,
  MessageSquare,
  Palette,
  Shield,
  ShieldCheck,
  Bot,
  ServerCog,
  Settings2,
  SlidersHorizontal,
  User,
  UserCog,
  UserPlus, Monitor, Wrench, Coins, Landmark,
  Building2, PlugZap} from 'lucide-react';

import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import type { SettingsTab } from './types';
import { useUiStyle } from '../../hooks/useUiStyle';

interface NavItem {
  key: SettingsTab;
  label: string;
  icon: React.ReactNode;
}

const accountItems: NavItem[] = [
  { key: 'profile', label: '个人资料', icon: <User className="size-4" /> },
  {
    key: 'preferences',
    label: '常规',
    icon: <Settings2 className="size-4" />,
  },
  {
    key: 'my-channels',
    label: '消息渠道',
    icon: <MessageSquare className="size-4" />,
  },
  { key: 'security', label: '安全与设备', icon: <Shield className="size-4" /> },
];

const systemItems: NavItem[] = [
  {
    key: 'appearance',
    label: '常规与品牌',
    icon: <Palette className="size-4" />,
  },
  {
    key: 'claude',
    label: '模型配置',
    icon: <ShieldCheck className="size-4" />,
  },
  {
    key: 'main-agent',
    label: `主 ${tenantBrandName()}`,
    icon: <Bot className="size-4" />,
  },
  {
    key: 'system',
    label: '高级参数',
    icon: <SlidersHorizontal className="size-4" />,
  },
  {
    key: 'host-integration',
    label: '本机执行（按需）',
    icon: <ServerCog className="size-4" />,
  },
];

const managementItems: NavItem[] = [
  {
    key: 'registration',
    label: '注册策略',
    icon: <UserPlus className="size-4" />,
  },
  { key: 'users', label: '用户与访问', icon: <UserCog className="size-4" /> },
  { key: 'monitor', label: '运行状态', icon: <Gauge className="size-4" /> },
  { key: 'devices', label: '设备与执行节点', icon: <Monitor className="size-4" /> },
  { key: 'capabilities', label: '能力库', icon: <Wrench className="size-4" /> },
  { key: 'agent-profiles', label: '智能体', icon: <Bot className="size-4" /> },
  { key: 'credits-admin', label: '积分运营', icon: <Coins className="size-4" /> },
  { key: 'orgs-admin', label: '客户组织', icon: <Landmark className="size-4" /> },
];

/**
 * 组织管理（2026-11-20 从主导航收进来）。
 * 都是「当前组织自己内部的管理」，不是平台运营，也不是个人设置，单独一组。
 * 仅组织管理员可见（原导航项 adminOnly: true）。
 */
const orgManageItems: NavItem[] = [
  { key: 'org-overview', label: '组织概览', icon: <Building2 className="size-4" /> },
  { key: 'org-accounts', label: '成员账号', icon: <UserCog className="size-4" /> },
  { key: 'org-agents', label: '智能体管理', icon: <Bot className="size-4" /> },
  { key: 'org-credits', label: '积分账本', icon: <Coins className="size-4" /> },
  { key: 'org-apps', label: '已启用应用', icon: <PlugZap className="size-4" /> },
  { key: 'org-permissions', label: '权限说明', icon: <ShieldCheck className="size-4" /> },
];

const aboutItem: NavItem = {
  key: 'about',
  label: `关于 ${tenantBrandName()}`,
  icon: <Info className="size-4" />,
};

interface SettingsNavProps {
  activeTab: SettingsTab;
  onTabChange: (tab: SettingsTab) => void;
  canManageSystemConfig: boolean;
  canManageUsers: boolean;
  /** 【T14④】host 执行模式（adminHostOnlyMode 或部署 env）时才显示「本机执行（按需）」 */
  showHostIntegration: boolean;
  isAdmin: boolean;
  mustChangePassword: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}

export function SettingsNav({
  activeTab,
  onTabChange,
  canManageSystemConfig,
  canManageUsers,
  showHostIntegration,
  isAdmin,
  mustChangePassword,
  open,
  onOpenChange,
}: SettingsNavProps) {
  const { uiStyle } = useUiStyle();
  const system = systemItems.filter((item) => {
    if (item.key === 'host-integration') {
      return isAdmin && showHostIntegration;
    }
    if (item.key === 'main-agent') {
      return isAdmin;
    }
    return canManageSystemConfig;
  });
  const management = managementItems.filter((item) => {
    if (item.key === 'users') return canManageUsers;
    return canManageSystemConfig;
  });
  const sections = [
    { label: '账户设置', items: accountItems },
    ...(isAdmin ? [{ label: '组织管理', items: orgManageItems }] : []),
    ...(system.length ? [{ label: '系统配置', items: system }] : []),
    ...(management.length ? [{ label: '管理后台', items: management }] : []),
  ];

  const disabled = (item: NavItem) =>
    mustChangePassword && item.key !== 'security';

  const navigation = (
    <>
      {sections.map((section, index) => (
        <div key={section.label} className={index > 0 ? 'mt-6' : ''}>
          <div className="mb-2 px-3 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            {section.label}
          </div>
          <div className="space-y-1">
            {section.items.map((item) => (
              <button
                key={item.key}
                type="button"
                disabled={disabled(item)}
                aria-current={activeTab === item.key ? 'page' : undefined}
                onClick={() => {
                  if (disabled(item)) return;
                  onTabChange(item.key);
                  onOpenChange?.(false);
                }}
                className={`flex min-h-11 w-full items-center gap-3 rounded-lg px-3 py-2 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                  activeTab === item.key
                    ? 'bg-brand-50 font-medium text-primary'
                    : disabled(item)
                      ? 'cursor-not-allowed text-muted-foreground/50'
                      : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                }`}
              >
                {item.icon}
                {item.label}
              </button>
            ))}
          </div>
        </div>
      ))}
      <div className="mt-6 border-t border-border pt-4">
        <button
          type="button"
          disabled={mustChangePassword}
          aria-current={activeTab === aboutItem.key ? 'page' : undefined}
          onClick={() => {
            if (mustChangePassword) return;
            onTabChange(aboutItem.key);
            onOpenChange?.(false);
          }}
          className={`flex min-h-11 w-full items-center gap-3 rounded-lg px-3 py-2 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
            activeTab === aboutItem.key
              ? 'bg-brand-50 font-medium text-primary'
              : mustChangePassword
                ? 'cursor-not-allowed text-muted-foreground/50'
                : 'text-muted-foreground hover:bg-muted hover:text-foreground'
          }`}
        >
          {aboutItem.icon}
          {aboutItem.label}
        </button>
      </div>
    </>
  );

  return (
    <>
      <nav className="hidden w-56 shrink-0 border-r border-border bg-background px-3 py-6 lg:sticky lg:top-0 lg:block lg:h-dvh lg:self-start lg:overflow-y-auto">
        {uiStyle === 'neo' && <div className="nc-settings-brand"><span className="nc-eyebrow">PREFERENCES</span><h2>设置与管理</h2><p>账户 · 系统 · 访问</p></div>}
        {navigation}
      </nav>
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent
          side="left"
          className="flex w-64 flex-col p-0"
          showCloseButton={false}
        >
          <SheetHeader className="px-4 pb-2 pt-5">
            <SheetTitle className="text-base">设置</SheetTitle>
            <SheetDescription className="sr-only">
              选择账户、系统配置或管理后台中的设置页面
            </SheetDescription>
          </SheetHeader>
          <nav className="min-h-0 flex-1 overflow-y-auto px-3 pb-28">
            {navigation}
          </nav>
        </SheetContent>
      </Sheet>
    </>
  );
}
