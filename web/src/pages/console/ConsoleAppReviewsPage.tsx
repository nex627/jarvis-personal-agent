/**
 * 平台应用审核队列（31 号 B 节）。
 *
 * 对应 P3 分级审核：visibility=platform 的应用 submit 后进 review，
 * 由平台运营在这里批准（active）或驳回（draft + 理由）。
 * 只有 role=platform 能执行；组织管理员可以看队列但看不到操作列。
 */

import { useCallback, useEffect, useState } from 'react';
import { Check, ClipboardCheck, RefreshCw, X } from 'lucide-react';

import { PageShell } from '@/components/layout/PageShell';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { consoleRegistry, type ConsoleAppReviewRow } from '@/api/console';
import { useConsoleAuth } from '@/stores/consoleAuth';

function errMsg(e: unknown): string {
  return (e as { message?: string })?.message || '请求失败';
}

export default function ConsoleAppReviewsPage() {
  const { isPlatform } = useConsoleAuth();
  const [rows, setRows] = useState<ConsoleAppReviewRow[]>([]);
  const [schema, setSchema] = useState<{ visibility_platform: boolean; app_status_machine: boolean } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await consoleRegistry.reviews();
      setRows(res.items || []);
      setSchema(res.schema || null);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const decide = async (row: ConsoleAppReviewRow, decision: 'approve' | 'reject') => {
    let note = '';
    if (decision === 'reject') {
      note = window.prompt(`驳回「${row.name}」的理由（必填）`)?.trim() || '';
      if (!note) {
        setError('驳回必须填写理由');
        return;
      }
    } else if (!window.confirm(`确认批准「${row.name}」上架为全平台共享？`)) {
      return;
    }
    setBusy(row.id);
    setError(null);
    setNotice(null);
    try {
      const res = await consoleRegistry.reviewApp(row.id, decision, note);
      setNotice(`${row.name} 已${decision === 'approve' ? '批准' : '驳回'} → ${res.status}`);
      await load();
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <PageShell
      title="应用审核"
      subtitle="申请上架为全平台共享（visibility=platform）的应用队列；组织内应用免审"
      badge={
        schema && (
          <Badge variant={schema.visibility_platform && schema.app_status_machine ? 'success' : 'warning'}>
            {schema.visibility_platform && schema.app_status_machine
              ? '分级审核已启用'
              : '待执行 M8 迁移'}
          </Badge>
        )
      }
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
              <ClipboardCheck className="size-4" />
              待审应用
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
                    <th className="px-4 py-2 text-left font-medium">应用</th>
                    <th className="px-4 py-2 text-left font-medium">组织</th>
                    <th className="px-4 py-2 text-left font-medium">状态 / 可见度</th>
                    <th className="px-4 py-2 text-left font-medium">提交时间</th>
                    <th className="px-4 py-2 text-right font-medium">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.id} className="border-b border-border/60 last:border-0">
                      <td className="px-4 py-2.5">
                        <div className="font-medium text-foreground">{r.name}</div>
                        <div className="font-mono text-[11px] text-muted-foreground">
                          {r.slug} · {r.id}
                        </div>
                      </td>
                      <td className="px-4 py-2.5 font-mono text-[11px] text-muted-foreground">
                        {r.org_id}
                      </td>
                      <td className="px-4 py-2.5">
                        <div className="flex gap-1">
                          <Badge variant="warning">{r.status}</Badge>
                          <Badge variant="outline">{r.visibility || '—'}</Badge>
                        </div>
                      </td>
                      <td className="px-4 py-2.5 text-[12px] text-muted-foreground">
                        {r.created_at ? r.created_at.slice(0, 19).replace('T', ' ') : '—'}
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        {isPlatform() && (
                          <div className="flex justify-end gap-1">
                            <Button
                              variant="ghost"
                              size="sm"
                              className="text-[12px]"
                              disabled={busy === r.id}
                              onClick={() => void decide(r, 'approve')}
                            >
                              <Check className="mr-1 size-3.5" />
                              批准
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              className="text-[12px]"
                              disabled={busy === r.id}
                              onClick={() => void decide(r, 'reject')}
                            >
                              <X className="mr-1 size-3.5" />
                              驳回
                            </Button>
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                  {!loading && rows.length === 0 && (
                    <tr>
                      <td colSpan={5} className="px-4 py-8 text-center text-muted-foreground">
                        当前没有待审应用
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
