/**
 * 管理后台"客户组织"页：四面板 —— 组织列表 / 到期提醒 / 组织报表 /
 * 免费体验邀请。路由已包 AuthGuard(manage_billing)，后端接口同样
 * requirePermission 双重鉴权。
 */

import { useState } from 'react';
import {
  Building2,
  AlertTriangle,
  TrendingUp,
  KeyRound,
  Activity,
} from 'lucide-react';

import { PageShell } from '../components/layout/PageShell';
import {
  OrgsPanel,
  ExpiringPanel,
  OrgsReportPanel,
  FreeTrialPanel,
  BandwidthPanel,
} from '../components/orgs/OrgsAdminPanels';

type Tab = 'orgs' | 'expiring' | 'report' | 'bandwidth' | 'trial';

const TABS: { key: Tab; label: string; icon: typeof Building2 }[] = [
  { key: 'orgs', label: '客户组织', icon: Building2 },
  { key: 'expiring', label: '到期提醒', icon: AlertTriangle },
  { key: 'report', label: '组织报表', icon: TrendingUp },
  { key: 'bandwidth', label: '带宽观测', icon: Activity },
  { key: 'trial', label: '免费体验邀请', icon: KeyRound },
];

export default function OrgsAdminPage() {
  const [tab, setTab] = useState<Tab>('orgs');

  return (
    <PageShell
      title="客户组织"
      subtitle="组织、席位、版本档位与到期续费的统一运营后台"
      tabs={
        <nav
          className="flex flex-wrap gap-1"
          role="tablist"
          aria-label="客户组织面板"
        >
          {TABS.map(({ key, label, icon: Icon }) => (
            <button
              key={key}
              role="tab"
              aria-selected={tab === key}
              onClick={() => setTab(key)}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm transition-colors ${
                tab === key
                  ? 'bg-primary text-primary-foreground'
                  : 'text-muted-foreground hover:bg-muted hover:text-foreground'
              }`}
            >
              <Icon className="h-4 w-4" />
              {label}
            </button>
          ))}
        </nav>
      }
    >
      {tab === 'orgs' && <OrgsPanel />}
      {tab === 'expiring' && <ExpiringPanel />}
      {tab === 'report' && <OrgsReportPanel />}
      {tab === 'bandwidth' && <BandwidthPanel />}
      {tab === 'trial' && <FreeTrialPanel />}
    </PageShell>
  );
}
