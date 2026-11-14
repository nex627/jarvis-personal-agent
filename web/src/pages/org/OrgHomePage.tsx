/**
 * 组织概览（前台 · 组织管理员视角）。
 *
 * 与后台 /console 的「平台概览」是两件事：
 *   · 后台：这个平台有几个客户组织、多少后台账号（跨组织，平台运营看）
 *   · 这里：**我这个组织**有多少人、多少智能体、剩多少积分（单组织，管理员看）
 *
 * 数据来自 /admin/v1/overview，服务端按 org_id 硬隔离，前端不需要也不应该
 * 传组织参数 —— 传了也不会被采纳（只有平台运营能用 X-Console-Org 切）。
 */

import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Bot,
  Coins,
  RefreshCw,
  Users,
  Wallet,
  ArrowRight,
  ClipboardList,
} from 'lucide-react';

import { PageShell } from '@/components/layout/PageShell';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { consoleAdmin } from '@/api/console';
import { useAuthStore } from '@/stores/auth';

interface Counts {
  orgs: number;
  accounts: number;
  agents: number;
  products: number;
  tasks: number;
  ledger: number;
  balance: number;
}

const CARDS: Array<{
  key: keyof Counts;
  label: string;
  hint: string;
  icon: typeof Users;
  to?: string;
}> = [
  { key: 'accounts', label: '成员账号', hint: '本组织可登录的人', icon: Users, to: '/org/accounts' },
  { key: 'agents', label: '智能体', hint: '已注册可派活的', icon: Bot, to: '/org/agents' },
  { key: 'tasks', label: '任务', hint: '含派给别的组织的', icon: ClipboardList, to: '/org/dispatch' },
  { key: 'balance', label: '积分余额', hint: '账本实时求和', icon: Wallet, to: '/org/credits' },
];

export default function OrgHomePage() {
  const user = useAuthStore((s) => s.user);
  const [counts, setCounts] = useState<Counts | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await consoleAdmin.overview();
      setCounts(res.counts as Counts);
    } catch (err) {
      setError((err as { message?: string })?.message || '读取组织概览失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <PageShell
      title="组织概览"
      subtitle="你所在组织的人和用量。平台级的动作（开客户组织、后台账号）在运营端，不在这里。"
      actions={
        <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading}>
          <RefreshCw className={`mr-1.5 size-3.5 ${loading ? 'animate-spin' : ''}`} />
          刷新
        </Button>
      }
    >
      {error && (
        <Card className="mb-4 border-destructive/30 bg-destructive/5">
          <CardContent className="p-4 text-[13px] text-destructive">{error}</CardContent>
        </Card>
      )}

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {CARDS.map((c) => {
          const Icon = c.icon;
          const value = counts ? counts[c.key] : null;
          const body = (
            <Card className="h-full transition-colors hover:border-primary/40">
              <CardContent className="flex items-start gap-3 p-4">
                <div className="mt-0.5 flex size-9 items-center justify-center rounded-lg bg-primary/[0.08] text-primary">
                  <Icon className="size-4" />
                </div>
                <div className="min-w-0">
                  <div className="text-[11px] text-muted-foreground">{c.label}</div>
                  <div className="mt-0.5 text-[22px] font-semibold leading-none text-foreground">
                    {loading && value === null ? '—' : value ?? '—'}
                  </div>
                  <div className="mt-1 text-[11px] text-muted-foreground">{c.hint}</div>
                </div>
              </CardContent>
            </Card>
          );
          return c.to ? (
            <Link key={c.key} to={c.to} className="block">
              {body}
            </Link>
          ) : (
            <div key={c.key}>{body}</div>
          );
        })}
      </div>

      <Card className="mt-4">
        <CardContent className="flex flex-wrap items-center justify-between gap-3 p-4">
          <div className="text-[13px] text-foreground">
            <span className="font-medium">{user?.display_name || user?.username}</span>
            <span className="ml-2 text-muted-foreground">
              你是这个组织的管理员：可以开成员账号、改组内角色、看积分、上下架智能体、派活给合作方。
            </span>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button asChild variant="outline" size="sm">
              <Link to="/org/accounts">
                成员账号 <ArrowRight className="ml-1 size-3.5" />
              </Link>
            </Button>
            <Button asChild variant="outline" size="sm">
              <Link to="/org/credits">
                <Coins className="mr-1 size-3.5" /> 积分账本
              </Link>
            </Button>
          </div>
        </CardContent>
      </Card>
    </PageShell>
  );
}
