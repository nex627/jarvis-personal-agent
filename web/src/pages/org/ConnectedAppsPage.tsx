/**
 * 已启用应用（前台 · 组织视角）。
 *
 * 定位（2026-11-20 订正）：**平台是自研应用的登记与记账处，不做自助申请。**
 * 应用在平台侧上架后，由平台直接按组织开启；组织端这里只读展示已开启的应用，
 * 提供进入入口。原先的「申请启用 / 等待审批」流程已撤下（用户 2026-11-20 明确）。
 *
 * 注意：这里管的是 apps 表的外接应用；/apps 页管的是 app_registry 的内部配方应用。
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { ExternalLink, RefreshCw } from 'lucide-react';

import { PageShell } from '@/components/layout/PageShell';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { baseAdmin, type MarketApp } from '@/api/console';

function errMsg(e: unknown): string {
  return (e as { message?: string } | null)?.message || '请求失败';
}

export default function ConnectedAppsPage() {
  const [rows, setRows] = useState<MarketApp[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await baseAdmin.listAppMarket();
      // 组织端只看已开启的：未开启 / 审批中 / 已收回都不展示，避免露出走不通的流程
      setRows((res.items ?? []).filter((r) => r.enable_status === 'active'));
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const withEntry = useMemo(() => rows.filter((r) => !!r.entry_url), [rows]);

  return (
    <PageShell
      title="已启用应用"
      subtitle="平台已在你的组织开启的应用。入口由平台配置，这里只负责打开。"
    >
      <div className="space-y-4">
        {error && (
          <div className="rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-[12px] text-destructive">
            {error}
          </div>
        )}

        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-[14px]">
              可用应用 <span className="font-normal text-muted-foreground">· {withEntry.length}</span>
            </CardTitle>
            <Button size="sm" variant="ghost" onClick={() => void load()} disabled={loading}>
              <RefreshCw className={`size-3.5 ${loading ? 'animate-spin' : ''}`} />
            </Button>
          </CardHeader>
          <CardContent className="p-0">
            {loading ? (
              <div className="px-4 py-8 text-center text-[12px] text-muted-foreground">加载中…</div>
            ) : withEntry.length === 0 ? (
              <div className="px-4 py-8 text-center text-[12px] text-muted-foreground">
                当前组织还没有可进入的应用。需要新增请联系平台管理员。
              </div>
            ) : (
              <div className="divide-y divide-border">
                {withEntry.map((app) => (
                  <div key={app.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-[13px] font-medium">{app.name}</span>
                        <Badge variant="success">已开启</Badge>
                        {app.kind === 'internal' && <Badge variant="outline">自研</Badge>}
                      </div>
                      <div className="mt-0.5 truncate font-mono text-[10px] text-muted-foreground">
                        {app.slug}
                        {app.enabled_at && ` · 开启于 ${app.enabled_at.slice(0, 10)}`}
                      </div>
                    </div>
                    <Button size="sm" variant="outline" asChild>
                      <a href={app.entry_url!} target="_blank" rel="noreferrer">
                        <ExternalLink className="mr-1 size-3.5" /> 进入
                      </a>
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </PageShell>
  );
}
