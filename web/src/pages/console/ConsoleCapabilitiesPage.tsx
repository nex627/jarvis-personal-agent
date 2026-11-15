/**
 * 平台能力注册表（31 号 B 节）。
 *
 * 与前台 /capabilities 的区别：这里不加 org 过滤，能看到全平台的能力，
 * 连 available=0（已下架）的也列出；full 视图还带 input_schema / org_id /
 * owner_id。后台唯一可做的写动作是「下架」，且仅 role=platform 可用 ——
 * 服务端对 console 会话硬拒登记（console_readonly 403），所以本页没有新建表单。
 */

import { useCallback, useEffect, useState } from 'react';
import { Ban, RefreshCw, SlidersHorizontal } from 'lucide-react';

import { PageShell } from '@/components/layout/PageShell';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { consoleRegistry, type ConsoleCapabilityRow } from '@/api/console';
import { useConsoleAuth } from '@/stores/consoleAuth';

function errMsg(e: unknown): string {
  return (e as { message?: string })?.message || '请求失败';
}

export default function ConsoleCapabilitiesPage() {
  const { isPlatform } = useConsoleAuth();
  const [rows, setRows] = useState<ConsoleCapabilityRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await consoleRegistry.capabilities();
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

  const disable = async (row: ConsoleCapabilityRow) => {
    if (!window.confirm(`确认下架能力「${row.subject_id}」？下架后前台不再可见。`)) return;
    setBusy(row.subject_id);
    setError(null);
    setNotice(null);
    try {
      await consoleRegistry.disableCapability(row.subject_id, row.kind);
      setNotice(`已下架 ${row.subject_id}`);
      await load();
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <PageShell
      title="能力注册表"
      subtitle="全平台能力清单（含已下架）；登记权归能力所属组织，后台只做查看与下架"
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
        {notice && (
          <div className="rounded-xl border border-success/30 bg-success-bg p-3 text-[13px] text-success">
            {notice}
          </div>
        )}

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-[14px]">
              <SlidersHorizontal className="size-4" />
              能力列表
              <span className="text-[12px] font-normal text-muted-foreground">
                {rows.length} 项 · 可用 {rows.filter((r) => !!r.available).length} 项
              </span>
            </CardTitle>
          </CardHeader>
          <CardContent className="p-0">
            <div className="overflow-x-auto">
              <table className="w-full text-[13px]">
                <thead>
                  <tr className="border-y border-border bg-muted/40 text-[11px] text-muted-foreground">
                    <th className="px-4 py-2 text-left font-medium">主体</th>
                    <th className="px-4 py-2 text-left font-medium">类型 / 归属</th>
                    <th className="px-4 py-2 text-left font-medium">能做什么</th>
                    <th className="px-4 py-2 text-left font-medium">边界 / 标签</th>
                    <th className="px-4 py-2 text-left font-medium">范围 / 成本</th>
                    <th className="px-4 py-2 text-left font-medium">状态</th>
                    <th className="px-4 py-2 text-right font-medium">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={`${r.kind}:${r.subject_id}`} className="border-b border-border/60 last:border-0">
                      <td className="px-4 py-2.5">
                        <div className="font-medium text-foreground">{r.subject_id}</div>
                        {r.input_schema && (
                          <details className="mt-1 text-[11px] text-muted-foreground">
                            <summary className="cursor-pointer">入参 schema</summary>
                            <pre className="mt-1 max-w-xs overflow-auto rounded bg-muted p-2 text-[10px]">
                              {JSON.stringify(r.input_schema, null, 2)}
                            </pre>
                          </details>
                        )}
                      </td>
                      <td className="px-4 py-2.5">
                        <Badge variant="outline">{r.kind}</Badge>
                        <div className="mt-1 font-mono text-[11px] text-muted-foreground">
                          {r.org_id || '平台级'}
                        </div>
                      </td>
                      <td className="max-w-xs px-4 py-2.5 text-muted-foreground">
                        {r.does || '—'}
                      </td>
                      <td className="max-w-xs px-4 py-2.5">
                        <div className="text-muted-foreground">{r.does_not || '—'}</div>
                        <div className="mt-1 flex flex-wrap gap-1">
                          {(r.tags || []).map((t) => (
                            <Badge key={t} variant="secondary" className="text-[10px]">
                              {t}
                            </Badge>
                          ))}
                        </div>
                      </td>
                      <td className="px-4 py-2.5 text-[12px] text-muted-foreground">
                        <div>{r.scope}</div>
                        <div>{r.cost_hint || '—'}</div>
                      </td>
                      <td className="px-4 py-2.5">
                        <Badge variant={r.available ? 'success' : 'error'}>
                          {r.available ? '可用' : '已下架'}
                        </Badge>
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        {isPlatform() && !!r.available && (
                          <Button
                            variant="ghost"
                            size="sm"
                            className="text-[12px]"
                            disabled={busy === r.subject_id}
                            onClick={() => void disable(r)}
                          >
                            <Ban className="mr-1 size-3.5" />
                            下架
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))}
                  {!loading && rows.length === 0 && (
                    <tr>
                      <td colSpan={7} className="px-4 py-8 text-center text-muted-foreground">
                        能力注册表为空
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
