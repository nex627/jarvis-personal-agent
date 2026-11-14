/**
 * 后台首页 · 平台概览。
 *
 * 视角与前台首页不同：前台是「我今天要干什么」（待办、工作台、智能体），
 * 后台是「这个平台现在什么状况」（有几个组织、多少人、多少积分、多少活）。
 */

import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Building2,
  Coins,
  Package,
  RefreshCw,
  Users,
  Wallet,
  ArrowUpRight,
} from 'lucide-react';

import { PageShell } from '@/components/layout/PageShell';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { consoleAdmin, type PlatformOverview } from '@/api/console';
import { useConsoleAuth } from '@/stores/consoleAuth';

function Stat({
  icon: Icon,
  label,
  value,
  hint,
}: {
  icon: typeof Building2;
  label: string;
  value: string | number;
  hint?: string;
}) {
  return (
    <Card className="bg-card/60">
      <CardContent className="flex items-start gap-3 p-4">
        <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
          <Icon className="size-4" />
        </div>
        <div className="min-w-0">
          <div className="text-[11px] text-muted-foreground">{label}</div>
          <div className="mt-0.5 text-xl font-semibold tabular-nums text-foreground">{value}</div>
          {hint && <div className="mt-0.5 text-[11px] text-muted-foreground">{hint}</div>}
        </div>
      </CardContent>
    </Card>
  );
}

export default function ConsoleHomePage() {
  const { account, isPlatform, switchOrg, currentOrg } = useConsoleAuth();
  const navigate = useNavigate();

  const [data, setData] = useState<PlatformOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setData(await consoleAdmin.platformOverview());
    } catch (e) {
      setError((e as { message?: string })?.message || '加载失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const counts = data?.counts;

  return (
    <PageShell
      title="平台概览"
      subtitle="组织、成员、智能体、积分一屏看全；切视角组织后，其余页面都按该组织读数据"
      actions={
        <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading}>
          <RefreshCw className={`mr-1.5 size-3.5 ${loading ? 'animate-spin' : ''}`} />
          刷新
        </Button>
      }
    >
      <div className="space-y-5 px-4 pb-10 pt-6 lg:px-6">
        {/* 身份说明：这是后台，另一边的账号进不来 */}
        <Card className="border-dashed">
          <CardContent className="flex flex-wrap items-center gap-x-6 gap-y-2 p-4 text-[12px]">
            <div>
              <span className="text-muted-foreground">当前后台账号：</span>
              <span className="font-medium text-foreground">
                {account?.display_name || account?.username}
              </span>
              <span className="ml-1.5 font-mono text-[11px] text-muted-foreground">
                ({account?.username})
              </span>
            </div>
            <div>
              <span className="text-muted-foreground">角色：</span>
              <Badge variant={isPlatform() ? 'default' : 'secondary'} className="ml-1">
                {isPlatform() ? '平台运营' : '组织管理员'}
              </Badge>
            </div>
            <div>
              <span className="text-muted-foreground">可管范围：</span>
              <span className="text-foreground">
                {isPlatform() ? '全部组织' : account?.org_scope || '本组织'}
              </span>
            </div>
            <div className="text-muted-foreground">
              客户端账号（用户端智能体）在
              <a href="/" className="mx-1 text-primary underline-offset-2 hover:underline">
                另一个入口
              </a>
              登录，与这里互不相通。
            </div>
          </CardContent>
        </Card>

        {error && (
          <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-4 text-[13px] text-destructive">
            {error}
          </div>
        )}

        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <Stat icon={Building2} label="在册组织" value={counts?.orgs ?? '—'} hint="含客户组织与事业部" />
          <Stat icon={Users} label="成员账号" value={counts?.accounts ?? '—'} hint="前台用户账号（不含后台账号）" />
          <Stat icon={Package} label="智能体 / 资源" value={counts?.resources ?? '—'} hint="在架资源总数" />
          <Stat icon={Wallet} label="积分余额合计" value={counts?.credits ?? '—'} hint="按 ledger 求和" />
        </div>

        <div className="grid gap-3 sm:grid-cols-3">
          <Stat icon={Coins} label="后台账号" value={counts?.console_accounts ?? '—'} hint="能进这个后台的人" />
          <Stat icon={Users} label="任务总数" value={counts?.tasks ?? '—'} hint="含跨组织派单" />
          <Stat icon={Package} label="模型调用" value={counts?.model_calls ?? '—'} hint="累计计量记录" />
        </div>

        <Card>
          <CardHeader className="flex-row items-center justify-between space-y-0">
            <CardTitle className="text-[14px]">
              {isPlatform() ? '组织一览' : '我的组织'}
            </CardTitle>
            {isPlatform() && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => navigate('/console/orgs')}
                className="text-[12px]"
              >
                组织管理
                <ArrowUpRight className="ml-1 size-3.5" />
              </Button>
            )}
          </CardHeader>
          <CardContent className="p-0">
            <div className="overflow-x-auto">
              <table className="w-full text-[13px]">
                <thead>
                  <tr className="border-y border-border bg-muted/40 text-[11px] text-muted-foreground">
                    <th className="px-4 py-2 text-left font-medium">组织</th>
                    <th className="px-4 py-2 text-right font-medium">成员</th>
                    <th className="px-4 py-2 text-right font-medium">资源</th>
                    <th className="px-4 py-2 text-right font-medium">任务</th>
                    <th className="px-4 py-2 text-right font-medium">积分</th>
                    <th className="px-4 py-2 text-right font-medium">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {(data?.orgs || []).map((o) => (
                    <tr
                      key={o.org_id}
                      className={`border-b border-border/60 last:border-0 ${
                        o.org_id === currentOrg ? 'bg-primary/[0.04]' : ''
                      }`}
                    >
                      <td className="px-4 py-2.5">
                        <div className="font-medium text-foreground">
                          {o.display_name || o.org_id}
                        </div>
                        <div className="font-mono text-[11px] text-muted-foreground">
                          {o.org_id}
                        </div>
                      </td>
                      <td className="px-4 py-2.5 text-right tabular-nums">{o.accounts}</td>
                      <td className="px-4 py-2.5 text-right tabular-nums">{o.resources}</td>
                      <td className="px-4 py-2.5 text-right tabular-nums">{o.tasks}</td>
                      <td className="px-4 py-2.5 text-right tabular-nums">{o.credits}</td>
                      <td className="px-4 py-2.5 text-right">
                        <Button
                          variant="ghost"
                          size="sm"
                          className="text-[12px]"
                          onClick={() => {
                            switchOrg(o.org_id);
                            navigate('/console/accounts');
                          }}
                        >
                          切到该组织
                        </Button>
                      </td>
                    </tr>
                  ))}
                  {!loading && (data?.orgs || []).length === 0 && (
                    <tr>
                      <td colSpan={6} className="px-4 py-8 text-center text-muted-foreground">
                        还没有组织
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      </div>
    </PageShell>
  );
}
