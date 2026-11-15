/**
 * 平台服务注册表（31 号 B 节）。
 *
 * 与前台 /services 的区别：前台走 SERVICE_PUBLIC 白名单，看不到 endpoint /
 * credential_ref / tenant_key；这里是后台 full 视图，**全列可见**。
 * 只读页：服务端对 console 会话硬拒登记服务（console_readonly 403），
 * 所以本页没有写操作，也不做新建表单。
 */

import { useCallback, useEffect, useState } from 'react';
import { Database, EyeOff, RefreshCw } from 'lucide-react';

import { PageShell } from '@/components/layout/PageShell';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { consoleRegistry, type ConsoleServiceRow } from '@/api/console';

function errMsg(e: unknown): string {
  return (e as { message?: string })?.message || '请求失败';
}

const HIDDEN_IN_ORG_VIEW = ['endpoint', 'credential_ref', 'tenant_key'];

export default function ConsoleServicesPage() {
  const [rows, setRows] = useState<ConsoleServiceRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await consoleRegistry.services();
      setRows(res.items || []);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <PageShell
      title="服务注册表"
      subtitle="全平台服务清单（后台全字段视图）；前台组织视图只看到摘要，不含端点与凭据"
      actions={
        <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading}>
          <RefreshCw className={`mr-1.5 size-3.5 ${loading ? 'animate-spin' : ''}`} />
          刷新
        </Button>
      }
    >
      <div className="space-y-5 px-4 pb-10 pt-6 lg:px-6">
        {error && (
          <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-3 text-[13px] text-destructive">
            {error}
          </div>
        )}

        <Card>
          <CardContent className="flex items-start gap-3 p-4 text-[12px] text-muted-foreground">
            <EyeOff className="mt-0.5 size-4 shrink-0" />
            <div>
              下面标红的 <strong className="text-foreground">端点 / 凭据引用 / tenant_key</strong>{' '}
              只在后台可见（P5 摘要口径）；组织视图拿不到这三列。
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-[14px]">
              <Database className="size-4" />
              服务列表
              <span className="text-[12px] font-normal text-muted-foreground">
                {rows.length} 项
              </span>
            </CardTitle>
          </CardHeader>
          <CardContent className="p-0">
            <div className="overflow-x-auto">
              <table className="w-full text-[13px]">
                <thead>
                  <tr className="border-y border-border bg-muted/40 text-[11px] text-muted-foreground">
                    <th className="px-4 py-2 text-left font-medium">服务</th>
                    <th className="px-4 py-2 text-left font-medium">归属 / 状态</th>
                    <th className="px-4 py-2 text-left font-medium">端点</th>
                    <th className="px-4 py-2 text-left font-medium">凭据引用</th>
                    <th className="px-4 py-2 text-left font-medium">隔离键</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.id} className="border-b border-border/60 last:border-0">
                      <td className="px-4 py-2.5">
                        <div className="font-medium text-foreground">{r.name}</div>
                        <div className="font-mono text-[11px] text-muted-foreground">{r.id}</div>
                      </td>
                      <td className="px-4 py-2.5">
                        <div className="font-mono text-[11px] text-muted-foreground">
                          {r.org_id || '平台级'}
                        </div>
                        <div className="mt-1 flex gap-1">
                          <Badge variant={r.status === 'active' ? 'success' : 'neutral'}>
                            {r.status || '—'}
                          </Badge>
                          {r.visibility && <Badge variant="outline">{r.visibility}</Badge>}
                        </div>
                      </td>
                      {HIDDEN_IN_ORG_VIEW.map((k) => (
                        <td key={k} className="max-w-xs px-4 py-2.5">
                          <span className="rounded bg-destructive/5 px-1.5 py-0.5 font-mono text-[11px] text-destructive">
                            {String(r[k] ?? '—')}
                          </span>
                        </td>
                      ))}
                    </tr>
                  ))}
                  {!loading && rows.length === 0 && (
                    <tr>
                      <td colSpan={5} className="px-4 py-8 text-center text-muted-foreground">
                        服务注册表为空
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
