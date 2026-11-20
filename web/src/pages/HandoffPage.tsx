/**
 * 派活 — 一条任务的两端（54 号 MVP 的演示面 / 56 号 §5 N1 的消费侧）。
 *
 * 为什么单独一页，而不是并进「待办中心」或「协作记录」：
 *   · /todo-center  TodoCenterPage      → 走前端 stores/business，是本地数据
 *   · /collab       AdminCollabPage     → 走 /api/bot-groups，是智能体群聊的讨论记录
 *   两者都不碰底座的 tasks 表。而「派活→接活→回读」这条链的真身在 tasks 表里，
 *   此前**没有任何页面**能看见它 —— 本页就是那一屏。
 *
 * 两端严格互补（服务端口径，见 56 §5.3）：
 *   · /tasks/mine  按「分身 + user_id」汇聚**派给我的**
 *   · /tasks/sent  按 requester 认**我发出的**
 * 同一账号在同组织里不会两边都出现同一条。
 *
 * 边界（写清做什么、不做什么）：
 *   · 做：看两端、改收到的任务状态、派一条新活。
 *   · 不做：push 通知（事件驱动，随编排 P-e）、编排规则（56 §4 未落地）、
 *     结果正文（只给 result_ref 指针，正文受 52 号 L2 脱敏约束，52 已挂起）。
 *     所以现在必须点「刷新」才看到对方处理完，这是已知边界，不是缺陷。
 */

import { useCallback, useEffect, useState } from 'react';
import { ArrowRight, Inbox, Loader2, RefreshCw, Send } from 'lucide-react';
import { toast } from 'sonner';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { baseTasks, type PersonTaskRow } from '@/api/base';

const STATUS_STYLE: Record<string, { label: string; cls: string; dot: string }> = {
  open: { label: '待接', cls: 'border-slate-400/40 text-slate-600', dot: 'bg-slate-400' },
  doing: { label: '处理中', cls: 'border-sky-500/40 text-sky-600', dot: 'bg-sky-500' },
  waiting_human: {
    label: '等人处理',
    cls: 'border-amber-500/40 text-amber-600',
    dot: 'bg-amber-500',
  },
  done: { label: '已完成', cls: 'border-emerald-500/40 text-emerald-600', dot: 'bg-emerald-500' },
  rejected: { label: '已驳回', cls: 'border-rose-500/40 text-rose-600', dot: 'bg-rose-500' },
};

const STATUSES = ['open', 'doing', 'waiting_human', 'done', 'rejected'];

function StatusBadge({ status }: { status: string }) {
  const s = STATUS_STYLE[status] ?? { label: status, cls: '', dot: 'bg-slate-400' };
  return (
    <Badge variant="outline" className={`shrink-0 gap-1 text-[11px] ${s.cls}`}>
      {s.label}
    </Badge>
  );
}

function fmtTime(iso?: string) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function errMsg(err: unknown, fallback: string) {
  const e = err as { message?: string; status?: number };
  if (e?.status === 401) return '底座会话失效，请重新登录';
  return e?.message || fallback;
}

export function HandoffPage() {
  const [mine, setMine] = useState<PersonTaskRow[]>([]);
  const [sent, setSent] = useState<PersonTaskRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [title, setTitle] = useState('');
  const [assignee, setAssignee] = useState('agent_video');
  const [dispatching, setDispatching] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [m, s] = await Promise.all([baseTasks.mine(), baseTasks.sent()]);
      setMine(m.items ?? []);
      setSent(s.items ?? []);
    } catch (err) {
      setLoadError(errMsg(err, '加载失败'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const dispatchTask = async () => {
    const t = title.trim();
    const a = assignee.trim();
    if (!t || !a) {
      toast.error('任务标题和接活方都要填');
      return;
    }
    setDispatching(true);
    try {
      await baseTasks.create({ title: t, assignee: a, type: 'generic' });
      setTitle('');
      toast.success('已派出，右侧「我发出的」多了一条');
      await load();
    } catch (err) {
      toast.error(errMsg(err, '派活失败'));
    } finally {
      setDispatching(false);
    }
  };

  const changeStatus = async (id: string, status: string) => {
    setBusyId(id);
    try {
      await baseTasks.update(id, { status });
      toast.success('状态已更新');
      await load();
    } catch (err) {
      toast.error(errMsg(err, '改状态失败'));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="min-h-full bg-background">
      <header className="sticky top-0 z-20 border-b border-border bg-background/95 px-4 py-3 backdrop-blur lg:px-6">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <h1 className="text-base font-semibold text-foreground">派活</h1>
              <Badge variant="outline" className="border-amber-500/40 text-amber-600">
                测试功能
              </Badge>
            </div>
            <p className="text-xs leading-5 text-muted-foreground">
              一条任务的两端：派出去的等结果，收到的动手做。需两个组织互派才有用，暂未上架。
            </p>
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={() => void load()}
            disabled={loading}
            className="gap-1.5"
          >
            {loading ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <RefreshCw className="size-4" />
            )}
            刷新
          </Button>
        </div>
      </header>

      <div className="mx-auto max-w-7xl px-4 py-5 lg:px-6">
        {loadError && (
          <div className="mb-4 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
            底座接口不可用：{loadError}
          </div>
        )}

        <div className="grid gap-4 lg:grid-cols-2">
          {/* ── 我收到的 ───────────────────────────────────────────── */}
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="flex items-center gap-2 text-sm">
                <Inbox className="size-4 text-muted-foreground" />
                我收到的
                <span className="text-xs font-normal text-muted-foreground">
                  {mine.length} 条
                </span>
              </CardTitle>
            </CardHeader>
            <CardContent className="pt-0">
              {mine.length === 0 ? (
                <p className="py-6 text-center text-xs leading-5 text-muted-foreground">
                  没有派给你的活。
                  <br />
                  换一个接活方账号登录，或让对方先派一条过来。
                </p>
              ) : (
                <ul className="divide-y divide-border/60">
                  {mine.map((t) => (
                    <li key={t.id} className="flex items-start gap-3 py-3 first:pt-0 last:pb-0">
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium text-foreground">
                          {t.title}
                        </p>
                        <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
                          来自 {t.requester || '—'}
                          {t.updated_at ? ` · ${fmtTime(t.updated_at)}` : ''}
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        {/* 下拉本身就是当前状态的展示，再放一枚写着同一状态的徽章是重复的；
                            这里换成色彩点，只保留语义提示。 */}
                        <span
                          aria-hidden
                          className={`size-2 shrink-0 rounded-full ${
                            STATUS_STYLE[t.status]?.dot ?? 'bg-slate-400'
                          }`}
                        />
                        <select
                          aria-label="改状态"
                          className="h-7 rounded-md border border-input bg-background px-1.5 text-[11px] text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                          value={t.status}
                          disabled={busyId === t.id}
                          onChange={(e) => void changeStatus(t.id, e.target.value)}
                        >
                          {STATUSES.map((s) => (
                            <option key={s} value={s}>
                              {STATUS_SET(s)}
                            </option>
                          ))}
                        </select>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>

          {/* ── 我发出的 ───────────────────────────────────────────── */}
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="flex items-center gap-2 text-sm">
                <Send className="size-4 text-muted-foreground" />
                我发出的
                <span className="text-xs font-normal text-muted-foreground">
                  {sent.length} 条
                </span>
              </CardTitle>
            </CardHeader>
            <CardContent className="pt-0">
              {sent.length === 0 ? (
                <p className="py-6 text-center text-xs leading-5 text-muted-foreground">
                  还没派出过活。
                  <br />
                  用下面的表单派一条，这里会立刻出现。
                </p>
              ) : (
                <ul className="divide-y divide-border/60">
                  {sent.map((t) => (
                    <li key={t.id} className="flex items-start gap-3 py-3 first:pt-0 last:pb-0">
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium text-foreground">
                          {t.title}
                        </p>
                        <p className="mt-0.5 flex items-center gap-1 truncate text-[11px] text-muted-foreground">
                          <ArrowRight className="size-3 shrink-0" />
                          {t.assignee || '—'}
                          {t.created_at ? ` · ${fmtTime(t.created_at)}` : ''}
                        </p>
                        {t.status === 'done' && t.result_ref && (
                          <p className="mt-1 truncate text-[11px]">
                            <span className="text-muted-foreground">结果 </span>
                            <code className="rounded bg-muted px-1 py-0.5 text-[10px] text-foreground">
                              {t.result_ref}
                            </code>
                            {t.finished_at && (
                              <span className="text-muted-foreground">
                                {' '}
                                · {fmtTime(t.finished_at)}
                              </span>
                            )}
                          </p>
                        )}
                      </div>
                      <div className="flex shrink-0 flex-col items-end gap-1">
                        <StatusBadge status={t.status} />
                        {t.status !== 'done' && t.status !== 'rejected' && (
                          <span className="text-[10px] text-muted-foreground">
                            等待接活方
                          </span>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        </div>

        {/* ── 派一条 ───────────────────────────────────────────────── */}
        <Card className="mt-4">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm">派一条</CardTitle>
          </CardHeader>
          <CardContent className="pt-0">
            <div className="flex flex-wrap items-end gap-3">
              <div className="min-w-[240px] flex-1">
                <Label htmlFor="handoff-title" className="text-xs">
                  任务标题
                </Label>
                <Input
                  id="handoff-title"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="把新品介绍剪成 60 秒竖屏"
                  className="mt-1 h-9"
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void dispatchTask();
                  }}
                />
              </div>
              <div className="w-[200px]">
                <Label htmlFor="handoff-assignee" className="text-xs">
                  接活方
                </Label>
                <Input
                  id="handoff-assignee"
                  value={assignee}
                  onChange={(e) => setAssignee(e.target.value)}
                  placeholder="agent_video 或某个账号"
                  className="mt-1 h-9"
                />
              </div>
              <Button
                onClick={() => void dispatchTask()}
                disabled={dispatching}
                className="h-9 gap-1.5"
              >
                {dispatching ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <Send className="size-4" />
                )}
                派活
              </Button>
            </div>
            <p className="mt-3 text-xs leading-5 text-muted-foreground">
              派完留在本页：右侧「我发出的」多一条待接；换接活方账号，在左侧把它改成已完成，
              再切回来点刷新，就能看到完成时间和结果引用。
            </p>
          </CardContent>
        </Card>

        {/* ── 边界 ─────────────────────────────────────────────────── */}
        <div className="mt-4 rounded-lg border border-border/70 bg-muted/30 px-4 py-3">
          <p className="text-xs leading-5 text-muted-foreground">
            本页只做 <span className="font-medium text-foreground">pull（可查）</span>：
            <code className="mx-1 rounded bg-background px-1 text-[11px]">/tasks/mine</code>
            按分身汇聚收到的，
            <code className="mx-1 rounded bg-background px-1 text-[11px]">/tasks/sent</code>
            按发起人认发出的。两者口径不同 —— 所以
            <span className="font-medium text-foreground">
              「自己派出、又落在自己分身上」的任务会在两栏同时出现
            </span>
            ，那反映的是「我既发起又承接」，不是重复计数。
            <span className="font-medium text-foreground"> push（自动通知发起方）</span>
            属事件驱动，随编排的 P-e 一起做；结果正文只给引用不给全文（受 52 号 L2 脱敏约束）。
            所以现在要手动刷新才看到结果 —— 这是已知边界，不是缺陷。
          </p>
        </div>
      </div>
    </div>
  );
}

/** select 里的文案与徽章保持一致，避免同一状态两种叫法 */
function STATUS_SET(s: string) {
  return STATUS_STYLE[s]?.label ?? s;
}
