/**
 * 三施智能管理后台 · 积分管理（业务层）。
 *
 * 数据源：/admin/v1/overview（余额）+ /admin/v1/ledger（流水）。
 * 硬规则：余额 = 流水求和；只追加，退费是负数流水冲正。
 * 界面刻意不提供任何「修改余额」输入框。
 */

import { useCallback, useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';

import { PageShell } from '@/components/layout/PageShell';
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import {
  baseAdmin,
  type AdminOverview,
  type LedgerRow,
} from '@/api/console';

function errMsg(e: unknown): string {
  const m = (e as { message?: string } | null)?.message;
  return m || '请求失败';
}

export default function AdminCreditsPage() {
  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [rows, setRows] = useState<LedgerRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [ov, ledger] = await Promise.all([
        baseAdmin.overview(),
        baseAdmin.listLedger(),
      ]);
      setOverview(ov);
      setRows(ledger.items ?? []);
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
      title="积分管理"
      subtitle="余额 = 流水求和；只追加，退费是负数流水冲正"
      actions={
        <Button
          variant="outline"
          size="sm"
          onClick={() => void load()}
          disabled={loading}
        >
          <RefreshCw className="h-3.5 w-3.5" /> 刷新
        </Button>
      }
    >
      <div className="space-y-4">
        {error && (
          <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
            {error}
          </div>
        )}

        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {(overview
            ? [
                { label: '当前余额', value: overview.counts.balance },
                { label: '流水条数', value: overview.counts.ledger },
                { label: '调用智能体', value: overview.counts.agents },
                { label: '任务数', value: overview.counts.tasks },
              ]
            : [
                { label: '当前余额', value: '—' },
                { label: '流水条数', value: '—' },
                { label: '调用智能体', value: '—' },
                { label: '任务数', value: '—' },
              ]
          ).map((it) => (
            <Card key={it.label} size="sm">
              <CardContent>
                <div className="text-xs text-muted-foreground">{it.label}</div>
                <div className="mt-1 text-xl font-semibold tabular-nums">
                  {it.value}
                </div>
              </CardContent>
            </Card>
          ))}
        </div>

        <Card>
          <CardHeader>
            <CardTitle>最近流水（最多 100 条）</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="mb-3 text-xs text-muted-foreground">
              charged_to 由底座从会话解出；ref_id 幂等，重复提交不重复扣。
            </p>
            {loading ? (
              <div className="py-6 text-sm text-muted-foreground">加载中…</div>
            ) : rows.length === 0 ? (
              <div className="py-6 text-sm text-muted-foreground">暂无流水</div>
            ) : (
              <div className="overflow-x-auto rounded-xl ring-1 ring-border">
                <table className="w-full text-sm">
                  <thead className="bg-muted/50 text-xs text-muted-foreground">
                    <tr>
                      <th className="px-3 py-2 text-left font-medium">时间</th>
                      <th className="px-3 py-2 text-left font-medium">ref_id</th>
                      <th className="px-3 py-2 text-left font-medium">charged_to</th>
                      <th className="px-3 py-2 text-left font-medium">consumed_by</th>
                      <th className="px-3 py-2 text-right font-medium">金额</th>
                      <th className="px-3 py-2 text-left font-medium">类型</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => (
                      <tr key={r.id} className="border-t border-border">
                        <td className="px-3 py-2 text-muted-foreground">
                          {r.created_at}
                        </td>
                        <td className="px-3 py-2 font-mono text-xs">{r.ref_id}</td>
                        <td className="px-3 py-2 font-mono text-xs">{r.charged_to}</td>
                        <td className="px-3 py-2 font-mono text-xs">{r.consumed_by}</td>
                        <td
                          className={`px-3 py-2 text-right tabular-nums ${
                            r.amount < 0 ? 'text-destructive' : 'text-success'
                          }`}
                        >
                          {r.amount > 0 ? `+${r.amount}` : r.amount}
                        </td>
                        <td className="px-3 py-2">
                          <Badge variant="outline">{r.kind}</Badge>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </PageShell>
  );
}
