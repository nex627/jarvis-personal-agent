/**
 * 积分运营后台（管理员）：六面板 —— 客户管理 / 兑换码批次 / 用量报表 /
 * 余额告警 / 费率配置 / 计费审计（【T09③】billing 侧审计并入）。路由已包 AuthGuard(manage_billing)，后端接口
 * 同样 requirePermission 双重鉴权。
 */

import { useState } from 'react';
import { Users, Ticket, TrendingUp, AlertTriangle, SlidersHorizontal, FileText } from 'lucide-react';

import { PageShell } from '../components/layout/PageShell';
import {
  CustomersPanel,
  BatchesPanel,
  ReportsPanel,
  AlertsPanel,
  RateConfigPanel,
  AuditPanel,
} from '../components/credits/AdminCreditsPanels';

type Tab = 'customers' | 'batches' | 'reports' | 'alerts' | 'rate' | 'audit';

const TABS: { key: Tab; label: string; icon: typeof Users }[] = [
  { key: 'customers', label: '客户管理', icon: Users },
  { key: 'batches', label: '兑换码批次', icon: Ticket },
  { key: 'reports', label: '用量报表', icon: TrendingUp },
  { key: 'alerts', label: '余额告警', icon: AlertTriangle },
  { key: 'rate', label: '费率配置', icon: SlidersHorizontal },
  { key: 'audit', label: '计费审计', icon: FileText },
];

export default function CreditsAdminPage() {
  const [tab, setTab] = useState<Tab>('customers');

  return (
    <PageShell
      title="积分运营"
      subtitle="客户、兑换码、报表、告警与费率的统一管理后台"
      tabs={
        <nav
          className="flex flex-wrap gap-1"
          role="tablist"
          aria-label="积分运营面板"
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
      {tab === 'customers' && <CustomersPanel />}
      {tab === 'batches' && <BatchesPanel />}
      {tab === 'reports' && <ReportsPanel />}
      {tab === 'alerts' && <AlertsPanel />}
      {tab === 'rate' && <RateConfigPanel />}
      {tab === 'audit' && <AuditPanel />}
    </PageShell>
  );
}
