/**
 * 三施智能管理后台 · 跨组织派活（业务层）。
 *
 * 场景：A 组织把一张任务单派给 B 组织，B 承接、交付并回填结果，
 *      A 在自己的列表里看到状态与回填内容。
 *
 * 边界（重要）：
 *   - 跨组织只发生在「任务单」这一个实体上，且只有 assignee_org_id 一个维度。
 *   - 派发方读自己派出去的（/admin/v1/tasks 里 assignee_org_id 非空的行），
 *     承接方读派给自己的（/admin/v1/tasks/inbound）。
 *   - 双方的账号、积分、智能体、资源仍然各自硬隔离，本页不碰那些数据。
 *
 * 数据源：base-server /admin/v1 的 peer-orgs / tasks / tasks/inbound / tasks/:id/{accept,deliver,reject}。
 * 不改 happyclaw 原版页面（原版待办中心仍走它自己的链路）。
 */

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { ArrowRight, Check, Inbox, RefreshCw, Send, X } from 'lucide-react';

import { PageShell } from '@/components/layout/PageShell';
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  baseAdmin,
  type InboundTaskRow,
  type PeerOrg,
  type TaskRow,
} from '@/api/console';

type BadgeVariant =
  | 'default'
  | 'success'
  | 'warning'
  | 'error'
  | 'info'
  | 'neutral';

function statusMeta(s: string): { label: string; variant: BadgeVariant } {
  switch (s) {
    case 'open':
      return { label: '待承接', variant: 'warning' };
    case 'doing':
      return { label: '进行中', variant: 'info' };
    case 'done':
      return { label: '已交付', variant: 'success' };
    case 'rejected':
      return { label: '已拒接', variant: 'error' };
    case 'waiting_human':
      return { label: '待人处理', variant: 'warning' };
    default:
      return { label: s, variant: 'neutral' };
  }
}

function errMsg(e: unknown): string {
  const m = (e as { message?: string } | null)?.message;
  return m || '请求失败';
}

function fmt(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export default function AdminDispatchPage() {
  const [inbound, setInbound] = useState<InboundTaskRow[]>([]);
  const [outbound, setOutbound] = useState<TaskRow[]>([]);
  const [peers, setPeers] = useState<PeerOrg[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  // 行内回填：交付 / 拒接都需要一句说明
  const [noteFor, setNoteFor] = useState<{ id: string; action: 'deliver' | 'reject' } | null>(null);
  const [note, setNote] = useState('');

  // 派单表单
  const [toOrg, setToOrg] = useState('');
  const [title, setTitle] = useState('');
  const [deadline, setDeadline] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [ib, ob, pr] = await Promise.all([
        baseAdmin.listInboundTasks(),
        baseAdmin.listTasks(),
        baseAdmin.listPeerOrgs(),
      ]);
      setInbound(ib.items ?? []);
      // 本页只关心跨组织的活；组织内任务（assignee_org_id 为空）留在原待办中心
      setOutbound((ob.items ?? []).filter((t) => t.assignee_org_id));
      setPeers(pr.items ?? []);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const runAction = async (id: string, fn: () => Promise<unknown>) => {
    setBusy(id);
    setError(null);
    try {
      await fn();
      setNoteFor(null);
      setNote('');
      await load();
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(null);
    }
  };

  const handleDispatch = async (e: FormEvent) => {
    e.preventDefault();
    if (!toOrg || !title.trim()) return;
    setBusy('dispatch');
    setError(null);
    try {
      await baseAdmin.dispatchTask({
        to_org_id: toOrg,
        title: title.trim(),
        deadline: deadline ? new Date(`${deadline}T10:00:00`).toISOString() : null,
      });
      setTitle('');
      setDeadline('');
      await load();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(null);
    }
  };

  const pendingIn = inbound.filter((t) => t.status === 'open' || t.status === 'doing').length;
  const pendingOut = outbound.filter((t) => t.status === 'open' || t.status === 'doing').length;

  return (
    <PageShell
      title="跨组织派活"
      subtitle="把任务单派给另一个组织，对方承接并回填结果；双方的账号与积分仍然各自隔离"
      actions={
        <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading}>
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
          <Card size="sm">
            <CardContent>
              <div className="text-xs text-muted-foreground">派给我的（待处理）</div>
              <div className="mt-1 text-xl font-semibold tabular-nums">{pendingIn}</div>
            </CardContent>
          </Card>
          <Card size="sm">
            <CardContent>
              <div className="text-xs text-muted-foreground">我派出的（在途）</div>
              <div className="mt-1 text-xl font-semibold tabular-nums">{pendingOut}</div>
            </CardContent>
          </Card>
          <Card size="sm">
            <CardContent>
              <div className="text-xs text-muted-foreground">可派单组织</div>
              <div className="mt-1 text-xl font-semibold tabular-nums">{peers.length}</div>
            </CardContent>
          </Card>
          <Card size="sm">
            <CardContent>
              <div className="text-xs text-muted-foreground">已交付</div>
              <div className="mt-1 text-xl font-semibold tabular-nums">
                {outbound.filter((t) => t.status === 'done').length}
              </div>
            </CardContent>
          </Card>
        </div>

        {/* ── 收件箱：别人派给我的 ───────────────────────────────── */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Inbox className="h-4 w-4" /> 派给我的
              <span className="text-xs font-normal text-muted-foreground">
                别的组织派到本组织的活
              </span>
            </CardTitle>
          </CardHeader>
          <CardContent>
            {loading ? (
              <div className="py-6 text-sm text-muted-foreground">加载中…</div>
            ) : inbound.length === 0 ? (
              <div className="py-6 text-sm text-muted-foreground">
                暂无外部派单。对方派单后会出现在这里。
              </div>
            ) : (
              <div className="space-y-3">
                {inbound.map((t) => {
                  const meta = statusMeta(t.status);
                  const editing = noteFor?.id === t.id;
                  return (
                    <div key={t.id} className="rounded-xl border border-border p-3">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <Badge variant={meta.variant}>{meta.label}</Badge>
                            <span className="text-xs text-muted-foreground">
                              来自 {t.from_org_name || t.from_org_id} · 派单 {fmt(t.dispatched_at)}
                            </span>
                          </div>
                          <div className="mt-1.5 text-sm font-medium">{t.title}</div>
                          <div className="mt-1 text-xs text-muted-foreground">
                            截止 {fmt(t.deadline)} · 类型 {t.type} · 单号 {t.id}
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-2">
                          {t.status === 'open' && (
                            <>
                              <Button
                                size="sm"
                                disabled={busy === t.id}
                                onClick={() => void runAction(t.id, () => baseAdmin.acceptTask(t.id))}
                              >
                                <Check className="h-3.5 w-3.5" /> 承接
                              </Button>
                              <Button
                                variant="outline"
                                size="sm"
                                disabled={busy === t.id}
                                onClick={() => {
                                  setNoteFor({ id: t.id, action: 'reject' });
                                  setNote('');
                                }}
                              >
                                <X className="h-3.5 w-3.5" /> 拒接
                              </Button>
                            </>
                          )}
                          {t.status === 'doing' && (
                            <Button
                              size="sm"
                              disabled={busy === t.id}
                              onClick={() => {
                                setNoteFor({ id: t.id, action: 'deliver' });
                                setNote('');
                              }}
                            >
                              <Send className="h-3.5 w-3.5" /> 交付
                            </Button>
                          )}
                        </div>
                      </div>

                      {t.result_note && !editing && (
                        <div className="mt-2 rounded-lg bg-muted/60 px-3 py-2 text-xs whitespace-pre-wrap">
                          {t.result_note}
                        </div>
                      )}

                      {editing && (
                        <div className="mt-2 space-y-2">
                          <Textarea
                            value={note}
                            onChange={(e) => setNote(e.target.value)}
                            rows={3}
                            placeholder={
                              noteFor.action === 'deliver'
                                ? '写清交付结果：做了什么、结论是什么、下一步谁来做'
                                : '写清拒接原因，别让对方猜'
                            }
                          />
                          <div className="flex items-center gap-2">
                            <Button
                              size="sm"
                              disabled={busy === t.id}
                              onClick={() =>
                                void runAction(t.id, () =>
                                  noteFor.action === 'deliver'
                                    ? baseAdmin.deliverTask(t.id, note)
                                    : baseAdmin.rejectTask(t.id, note),
                                )
                              }
                            >
                              确认{noteFor.action === 'deliver' ? '交付' : '拒接'}
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => {
                                setNoteFor(null);
                                setNote('');
                              }}
                            >
                              取消
                            </Button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </CardContent>
        </Card>

        {/* ── 我派出去的 ────────────────────────────────────────── */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <ArrowRight className="h-4 w-4" /> 我派出去的
              <span className="text-xs font-normal text-muted-foreground">
                对方承接与交付的进度
              </span>
            </CardTitle>
          </CardHeader>
          <CardContent>
            {loading ? (
              <div className="py-6 text-sm text-muted-foreground">加载中…</div>
            ) : outbound.length === 0 ? (
              <div className="py-6 text-sm text-muted-foreground">
                还没派过单。用下面的表单把活派给另一个组织。
              </div>
            ) : (
              <div className="overflow-x-auto rounded-xl ring-1 ring-border">
                <table className="w-full text-sm">
                  <thead className="bg-muted/50 text-xs text-muted-foreground">
                    <tr>
                      <th className="px-3 py-2 text-left font-medium">任务</th>
                      <th className="px-3 py-2 text-left font-medium">承接方</th>
                      <th className="px-3 py-2 text-left font-medium">状态</th>
                      <th className="px-3 py-2 text-left font-medium">对方回填</th>
                      <th className="px-3 py-2 text-left font-medium">派单时间</th>
                    </tr>
                  </thead>
                  <tbody>
                    {outbound.map((t) => {
                      const meta = statusMeta(t.status);
                      return (
                        <tr key={t.id} className="border-t border-border align-top">
                          <td className="px-3 py-2">
                            <div className="font-medium">{t.title}</div>
                            <div className="font-mono text-[11px] text-muted-foreground">{t.id}</div>
                          </td>
                          <td className="px-3 py-2">{t.assignee_org_name || t.assignee_org_id}</td>
                          <td className="px-3 py-2">
                            <Badge variant={meta.variant}>{meta.label}</Badge>
                          </td>
                          <td className="max-w-[280px] px-3 py-2 text-xs whitespace-pre-wrap text-muted-foreground">
                            {t.result_note || '—'}
                          </td>
                          <td className="px-3 py-2 text-xs text-muted-foreground">
                            {fmt(t.dispatched_at)}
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

        {/* ── 新建派单 ──────────────────────────────────────────── */}
        <Card>
          <CardHeader>
            <CardTitle>派一张单给别的组织</CardTitle>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleDispatch} className="flex flex-wrap items-end gap-3">
              <div className="flex flex-col gap-1">
                <label className="text-xs text-muted-foreground" htmlFor="to-org">
                  承接组织
                </label>
                <Select value={toOrg} onValueChange={setToOrg}>
                  <SelectTrigger id="to-org" className="h-8 w-56">
                    <SelectValue placeholder="选择组织" />
                  </SelectTrigger>
                  <SelectContent>
                    {peers.map((p) => (
                      <SelectItem key={p.org_id} value={p.org_id}>
                        {p.display_name || p.org_id}
                        {p.pending > 0 ? `（待办 ${p.pending}）` : ''}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="flex flex-col gap-1">
                <label className="text-xs text-muted-foreground" htmlFor="task-title">
                  任务标题
                </label>
                <Input
                  id="task-title"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="Q4 包装纸箱询价（3 家比价）"
                  className="h-8 w-80"
                />
              </div>
              <div className="flex flex-col gap-1">
                <label className="text-xs text-muted-foreground" htmlFor="task-deadline">
                  截止日期
                </label>
                <Input
                  id="task-deadline"
                  type="date"
                  value={deadline}
                  onChange={(e) => setDeadline(e.target.value)}
                  className="h-8 w-40"
                />
              </div>
              <Button type="submit" size="sm" disabled={busy === 'dispatch' || !toOrg || !title.trim()}>
                <Send className="h-3.5 w-3.5" /> 派单
              </Button>
            </form>
            <p className="mt-2 text-xs text-muted-foreground">
              只有管理员能对外派单。对方在自己的「派给我的」里看到，承接后你这边状态会变成「进行中」，
              交付后连同回填内容一起显示。
            </p>
          </CardContent>
        </Card>
      </div>
    </PageShell>
  );
}
