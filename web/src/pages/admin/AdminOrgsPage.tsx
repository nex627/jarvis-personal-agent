/**
 * 平台治理 · 组织开户与治理
 *
 * ── 口径（11-17 收口）────────────────────────────────────────────────────
 * 组织（公司 / 租户）**只能由平台管理员创建**：本页是唯一的开户入口，
 * 前台 /orgs 的自由建组织已收口，用户只能凭邀请码 / 申请加入已建组织。
 *
 *   开户   平台管理员在这里新建组织，后端自动带一个 dev_admin 超管账号。
 *   审核   确认组织已完成平台核验；驳回是标记问题（不掐断使用）。
 *   解散   真要停掉一个组织：组织停用、全员退出、邀请码作废，业务数据保留。
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Check, Plus, RefreshCw, ShieldAlert, X } from 'lucide-react';

import { PageShell } from '@/components/layout/PageShell';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { consoleOrgs, consoleAdmin, type ConsoleOrgRow } from '@/api/console';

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
  const [creating, setCreating] = useState(false);
  const [newOrg, setNewOrg] = useState({ orgId: '', name: '' });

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

  const submitCreate = async () => {
    const orgId = newOrg.orgId.trim();
    if (!/^[a-z0-9_-]{2,32}$/.test(orgId)) {
      setError('组织标识只允许小写字母 / 数字 / -_（2-32 位）');
      return;
    }
    setBusy('__create__');
    setError(null);
    setNotice(null);
    try {
      const res = await consoleAdmin.createOrg({ org_id: orgId, display_name: newOrg.name.trim() || orgId });
      setNotice(`组织已创建：${res.org_id}，超管账号 dev_admin 已生成`);
      setNewOrg({ orgId: '', name: '' });
      setCreating(false);
      await load();
    } catch (e) {
      setError((e as { message?: string })?.message || '创建组织失败');
    } finally {
      setBusy(null);
    }
  };

  return (
    <PageShell
      title="组织治理"
      subtitle="组织由平台统一创建；平台负责开户、审核核验与解散治理。用户只能凭邀请码加入。"
      actions={
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading}>
            <RefreshCw className={loading ? 'size-3.5 animate-spin' : 'size-3.5'} />
            刷新
          </Button>
          <Button size="sm" onClick={() => setCreating((v) => !v)}>
            <Plus className="size-3.5" />
            新建组织
          </Button>
        </div>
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

        {creating && (
          <Card className="border-dashed">
            <CardContent className="flex flex-wrap items-end gap-2 p-3">
              <div className="min-w-[180px] flex-1">
                <div className="mb-1 text-[11px] text-muted-foreground">组织标识（英文 / 数字）</div>
                <Input
                  value={newOrg.orgId}
                  onChange={(e) => setNewOrg({ ...newOrg, orgId: e.target.value })}
                  placeholder="例如 sszz"
                  className="font-mono"
                />
              </div>
              <div className="min-w-[180px] flex-1">
                <div className="mb-1 text-[11px] text-muted-foreground">显示名称</div>
                <Input
                  value={newOrg.name}
                  onChange={(e) => setNewOrg({ ...newOrg, name: e.target.value })}
                  placeholder="例如 三施智造"
                />
              </div>
              <Button size="sm" onClick={() => void submitCreate()} disabled={busy === '__create__'}>
                创建
              </Button>
            </CardContent>
          </Card>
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
          组织由平台管理员统一开户（右上角「新建组织」），用户不能自行创建，只能凭邀请码 / 申请加入。
          审核通过表示已完成平台核验；驳回只是标记问题，不掐断使用。
          真要停下整个组织才用解散。解散不删业务数据，账本与任务仍在库里，方便追账与恢复。
        </p>
      </div>
    </PageShell>
  );
}
