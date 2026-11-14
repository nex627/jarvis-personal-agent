/**
 * 平台治理 · 组织（群组）审核与解散
 *
 * ── 这一页为什么变成「治理台」而不是「开组织」────────────────────────────
 * 2026-11-14 第三轮把组织改成了群组：用户在 /orgs 自己建组、邀请、申请，
 * 平台不再替人开组织。那平台在这里做什么？只剩两件**治理**动作：
 *
 *   审核   建组即用，同时进队列。通过是确认，驳回是标记问题（不掐断使用）。
 *   解散   真要停掉一个组：组织停用、全员退出、邀请码作废，业务数据保留。
 *
 * 「自由创建」和「可治理」是一对：只给自由就是无主之地，只给审核就没人用。
 * 所以默认是**先建后用 + 事后审核**，这一页就是那个"事后"。
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Check, RefreshCw, ShieldAlert, X } from 'lucide-react';

import { PageShell } from '@/components/layout/PageShell';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { consoleOrgs, type ConsoleOrgRow } from '@/api/console';

const POLICY_LABEL: Record<string, string> = {
  open: '任何人可加入',
  apply: '申请后批准',
  invite: '仅邀请码',
};

const REVIEW_META: Record<
  string,
  { text: string; variant: 'warning' | 'success' | 'error' | 'neutral' }
> = {
  pending: { text: '待审核', variant: 'warning' },
  approved: { text: '已通过', variant: 'success' },
  rejected: { text: '已驳回', variant: 'error' },
};

type Filter = 'all' | 'pending' | 'active' | 'dissolved';

export default function AdminOrgsPage() {
  const [orgs, setOrgs] = useState<ConsoleOrgRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>('all');
  const [busy, setBusy] = useState<string | null>(null);
  const [dissolving, setDissolving] = useState<string | null>(null);
  const [reason, setReason] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await consoleOrgs.list();
      setOrgs(res.items || []);
    } catch (e) {
      setError((e as { message?: string })?.message || '读取组织失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const counts = useMemo(
    () => ({
      all: orgs.filter((o) => o.status !== 'dissolved').length,
      pending: orgs.filter((o) => o.review_status === 'pending' && o.status !== 'dissolved').length,
      active: orgs.filter((o) => o.status === 'active').length,
      dissolved: orgs.filter((o) => o.status === 'dissolved').length,
    }),
    [orgs],
  );

  const shown = orgs.filter((o) => {
    if (filter === 'all') return o.status !== 'dissolved';
    if (filter === 'pending') return o.review_status === 'pending' && o.status !== 'dissolved';
    if (filter === 'active') return o.status === 'active';
    return o.status === 'dissolved';
  });

  const act = async (orgId: string, fn: () => Promise<void>, text: string) => {
    setBusy(orgId);
    setError(null);
    setNotice(null);
    try {
      await fn();
      setNotice(text);
      await load();
    } catch (e) {
      setError((e as { message?: string })?.message || '操作失败');
    } finally {
      setBusy(null);
    }
  };

  return (
    <PageShell
      title="组织治理"
      subtitle="组织由用户自己创建和加入；平台只做两件事：审核新建的组、解散该停的组。"
      actions={
        <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading}>
          <RefreshCw className={loading ? 'size-3.5 animate-spin' : 'size-3.5'} />
          刷新
        </Button>
      }
      tabs={
        <div className="flex items-center gap-1">
          {(
            [
              ['all', '在用', counts.all],
              ['pending', '待审核', counts.pending],
              ['active', '运行中', counts.active],
              ['dissolved', '已解散', counts.dissolved],
            ] as Array<[Filter, string, number]>
          ).map(([key, label, n]) => (
            <button
              key={key}
              onClick={() => setFilter(key)}
              className={`rounded-md px-2.5 py-1 text-[12px] transition-colors ${
                filter === key
                  ? 'bg-primary/10 font-medium text-primary'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              {label}
              <span className="ml-1 tabular-nums opacity-60">{n}</span>
            </button>
          ))}
        </div>
      }
    >
      <div className="space-y-3">
        {(error || notice) && (
          <div
            className={`rounded-lg border px-3 py-2 text-[12px] ${
              error
                ? 'border-destructive/30 bg-destructive/5 text-destructive'
                : 'border-success/30 bg-success-bg text-success'
            }`}
          >
            {error || notice}
          </div>
        )}

        {dissolving && (
          <Card className="border-destructive/30">
            <CardContent className="flex flex-wrap items-end gap-2 p-3">
              <div className="flex-1">
                <div className="mb-1 text-[11px] text-destructive">
                  解散 <span className="font-mono">{dissolving}</span>：全员退出、邀请码作废，业务数据保留。
                </div>
                <Input
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="解散原因（会留痕给平台内部看）"
                  className="h-8"
                />
              </div>
              <Button
                variant="destructive"
                size="sm"
                disabled={busy === dissolving}
                onClick={() =>
                  void act(
                    dissolving,
                    async () => {
                      await consoleOrgs.dissolve(dissolving, reason || '平台解散');
                      setDissolving(null);
                      setReason('');
                    },
                    '组织已解散',
                  )
                }
              >
                确认解散
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setDissolving(null)}>
                取消
              </Button>
            </CardContent>
          </Card>
        )}

        <Card>
          <CardContent className="p-0">
            {loading ? (
              <div className="py-8 text-center text-[12px] text-muted-foreground">加载中…</div>
            ) : shown.length === 0 ? (
              <div className="py-8 text-center text-[12px] text-muted-foreground">
                这一栏是空的
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-[13px]">
                  <thead className="bg-muted/50 text-[11px] text-muted-foreground">
                    <tr>
                      <th className="px-3 py-2 text-left font-medium">组织</th>
                      <th className="px-3 py-2 text-left font-medium">创建者</th>
                      <th className="px-3 py-2 text-left font-medium">加入方式</th>
                      <th className="px-3 py-2 text-right font-medium">成员</th>
                      <th className="px-3 py-2 text-left font-medium">审核</th>
                      <th className="px-3 py-2 text-left font-medium">状态</th>
                      <th className="px-3 py-2 text-right font-medium">操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {shown.map((o) => {
                      const review = REVIEW_META[o.review_status] || REVIEW_META.pending;
                      const dissolved = o.status === 'dissolved';
                      return (
                        <tr key={o.org_id} className="border-t border-border align-middle">
                          <td className="px-3 py-2">
                            <div className="font-medium">{o.display_name || o.org_id}</div>
                            <div className="font-mono text-[10px] text-muted-foreground">
                              {o.org_id}
                            </div>
                          </td>
                          <td className="px-3 py-2 text-muted-foreground">
                            {o.created_by || '—'}
                          </td>
                          <td className="px-3 py-2 text-muted-foreground">
                            {POLICY_LABEL[o.join_policy] || o.join_policy}
                          </td>
                          <td className="px-3 py-2 text-right tabular-nums">{o.members}</td>
                          <td className="px-3 py-2">
                            <Badge variant={review.variant}>{review.text}</Badge>
                            {o.review_note && (
                              <div className="mt-0.5 max-w-[200px] truncate text-[10px] text-muted-foreground">
                                {o.review_note}
                              </div>
                            )}
                          </td>
                          <td className="px-3 py-2">
                            <Badge variant={dissolved ? 'neutral' : 'success'}>
                              {dissolved ? '已解散' : '运行中'}
                            </Badge>
                            {dissolved && o.dissolve_reason && (
                              <div className="mt-0.5 max-w-[180px] truncate text-[10px] text-muted-foreground">
                                {o.dissolve_reason}
                              </div>
                            )}
                          </td>
                          <td className="px-3 py-2">
                            <div className="flex justify-end gap-1.5">
                              {!dissolved && o.review_status !== 'approved' && (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  disabled={busy === o.org_id}
                                  onClick={() =>
                                    void act(
                                      o.org_id,
                                      () => consoleOrgs.review(o.org_id, 'approve').then(() => undefined),
                                      `已通过：${o.display_name || o.org_id}`,
                                    )
                                  }
                                >
                                  <Check className="size-3.5" />
                                  通过
                                </Button>
                              )}
                              {!dissolved && o.review_status !== 'rejected' && (
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  disabled={busy === o.org_id}
                                  onClick={() =>
                                    void act(
                                      o.org_id,
                                      () => consoleOrgs.review(o.org_id, 'reject').then(() => undefined),
                                      `已驳回：${o.display_name || o.org_id}`,
                                    )
                                  }
                                >
                                  <X className="size-3.5" />
                                  驳回
                                </Button>
                              )}
                              {!dissolved && (
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  className="text-destructive hover:text-destructive"
                                  disabled={busy === o.org_id}
                                  onClick={() => {
                                    setDissolving(o.org_id);
                                    setReason('');
                                  }}
                                >
                                  <ShieldAlert className="size-3.5" />
                                  解散
                                </Button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>

        <p className="text-[11px] leading-relaxed text-muted-foreground">
          建组不需要平台批准：用户在「我的组织」里建完即可用，同时进待审核队列。
          驳回只是标记问题，不掐断使用；真要停下整个组才用解散。解散不删业务数据，
          账本与任务仍在库里，方便追账与恢复。
        </p>
      </div>
    </PageShell>
  );
}
