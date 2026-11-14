/**
 * 三施智能管理后台 · 智能体协作记录（智能层）。
 *
 * 解决的问题：多智能体协作在引擎里本来就能跑（主持人 host 用 delegate 指令
 * 把子任务逐个点名派给成员），但原版前端只在首屏把「最近讨论」当锦上添花、
 * 且 `recent-turns` 接口根本没有被任何页面消费 —— 也就是说派了活，事后
 * 无处可查。本页把这条链路还原成可读的记录：
 *
 *   用户任务 → 主持人派活(directive，指向具体成员) → 成员回复(reply)
 *            → 主持人带着前序结论继续派活 → … → 最终结论(final)
 *
 * 边界：本页只读，不改 happyclaw 原版的团队页与讨论执行逻辑。
 * 数据源：GET /api/bot-groups/recent-turns、GET /api/bot-groups/turns/:id/messages。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  Clock3,
  RefreshCw,
  Users,
  XCircle,
  Loader2,
  CornerDownRight,
} from 'lucide-react';

import { PageShell } from '@/components/layout/PageShell';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { useBotGroupsStore } from '@/stores/bot-groups';
import type { BotGroupMessage, RecentTurn } from '@/stores/bot-groups';
import { MarkdownRenderer } from '@/components/chat/MarkdownRenderer';

const STATUS_LABEL: Record<string, string> = {
  running: '进行中',
  done: '已完成',
  failed: '失败',
  aborted: '已中止',
};

function StatusBadge({ status }: { status: string }) {
  if (status === 'done') {
    return (
      <Badge variant="outline" className="gap-1 border-emerald-500/40 text-emerald-600">
        <CheckCircle2 size={12} /> {STATUS_LABEL[status] ?? status}
      </Badge>
    );
  }
  if (status === 'running') {
    return (
      <Badge variant="outline" className="gap-1 border-sky-500/40 text-sky-600">
        <Loader2 size={12} className="animate-spin" /> {STATUS_LABEL[status] ?? status}
      </Badge>
    );
  }
  if (status === 'failed') {
    return (
      <Badge variant="outline" className="gap-1 border-rose-500/40 text-rose-600">
        <XCircle size={12} /> {STATUS_LABEL[status] ?? status}
      </Badge>
    );
  }
  return (
    <Badge variant="outline" className="gap-1">
      <Clock3 size={12} /> {STATUS_LABEL[status] ?? status}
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

/** 一条消息：派活（directive）与回复（reply）在视觉上必须一眼可分。 */
function MessageRow({ msg }: { msg: BotGroupMessage }) {
  const isDirective = msg.kind === 'directive';
  const name = msg.sender_name || msg.actor_profile_id?.slice(0, 8) || '未知';
  const emoji = msg.avatar_emoji || (isDirective ? '🧭' : '🤖');

  if (isDirective) {
    return (
      <div className="relative pl-4">
        <span className="absolute left-0 top-1 bottom-1 w-[3px] rounded-full bg-sky-400/70" />
        <div className="flex items-start gap-2.5">
          <span className="mt-0.5 text-base leading-none">{emoji}</span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
              <span className="font-medium text-foreground">{name}</span>
              <span>派活给</span>
              <span className="inline-flex items-center gap-0.5 rounded bg-sky-500/10 px-1.5 py-0.5 text-sky-700 dark:text-sky-300">
                <CornerDownRight size={11} />
                {msg.target_member_id ? '指定的成员' : '团队'}
              </span>
            </div>
            <div className="mt-1 text-sm leading-relaxed text-foreground/90">
              <MarkdownRenderer
                content={msg.content.replace(/^点名：/, '')}
                variant="chat"
              />
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="rounded-lg border border-border/60 bg-muted/30 p-3">
      <div className="mb-1.5 flex items-center gap-1.5 text-xs text-muted-foreground">
        <span className="text-sm leading-none">{emoji}</span>
        <span className="font-medium text-foreground">{name}</span>
        <span>回复</span>
      </div>
      <div className="text-sm leading-relaxed text-foreground/90">
        <MarkdownRenderer content={msg.content} variant="chat" />
      </div>
    </div>
  );
}

export default function AdminCollabPage() {
  const fetchRecentTurns = useBotGroupsStore((s) => s.fetchRecentTurns);
  const fetchMessages = useBotGroupsStore((s) => s.fetchMessages);

  const [turns, setTurns] = useState<RecentTurn[]>([]);
  const [loading, setLoading] = useState(true);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [messages, setMessages] = useState<BotGroupMessage[]>([]);
  const [msgLoading, setMsgLoading] = useState(false);
  const pollRef = useRef<number | null>(null);

  const loadTurns = useCallback(async () => {
    const list = await fetchRecentTurns(30);
    setTurns(list);
    setLoading(false);
    setActiveId((prev) => prev ?? list[0]?.id ?? null);
    return list;
  }, [fetchRecentTurns]);

  useEffect(() => {
    void loadTurns();
  }, [loadTurns]);

  // 选中某场讨论 → 拉消息
  useEffect(() => {
    if (!activeId) return;
    let cancelled = false;
    setMsgLoading(true);
    void (async () => {
      const msgs = await fetchMessages(activeId);
      if (!cancelled) {
        setMessages(msgs);
        setMsgLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [activeId, fetchMessages]);

  const active = turns.find((t) => t.id === activeId) ?? null;

  // 进行中的讨论自动刷新（只看这一场，不打扰其它）
  useEffect(() => {
    if (pollRef.current) window.clearInterval(pollRef.current);
    if (!active || active.status !== 'running') return;
    pollRef.current = window.setInterval(() => {
      void (async () => {
        const msgs = await fetchMessages(active.id);
        setMessages(msgs);
        void loadTurns();
      })();
    }, 5000);
    return () => {
      if (pollRef.current) window.clearInterval(pollRef.current);
    };
  }, [active, fetchMessages, loadTurns]);

  const stats = useMemo(() => {
    const delegated = turns.filter((t) => t.status === 'done').length;
    const running = turns.filter((t) => t.status === 'running').length;
    return { total: turns.length, delegated, running };
  }, [turns]);

  // 本场里「派活」次数与参与成员数
  const turnInfo = useMemo(() => {
    const directives = messages.filter((m) => m.kind === 'directive');
    const actors = new Set(messages.map((m) => m.actor_profile_id));
    return { handoffs: Math.max(0, directives.length - 1), participants: actors.size };
  }, [messages]);

  return (
    <PageShell
      title="协作记录"
      subtitle="智能体之间的派活与回复：谁把什么交给了谁，结论怎么一步步形成的。"
      actions={
        <Button variant="outline" size="sm" onClick={() => void loadTurns()}>
          <RefreshCw size={14} className="mr-1.5" /> 刷新
        </Button>
      }
    >
      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        <Card>
          <CardContent className="flex items-center gap-3 py-3">
            <Users size={18} className="text-muted-foreground" />
            <div>
              <div className="text-lg font-semibold leading-tight">{stats.total}</div>
              <div className="text-xs text-muted-foreground">讨论场次</div>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="flex items-center gap-3 py-3">
            <CheckCircle2 size={18} className="text-emerald-500" />
            <div>
              <div className="text-lg font-semibold leading-tight">{stats.delegated}</div>
              <div className="text-xs text-muted-foreground">已完成</div>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="flex items-center gap-3 py-3">
            <Loader2 size={18} className={stats.running ? 'text-sky-500' : 'text-muted-foreground'} />
            <div>
              <div className="text-lg font-semibold leading-tight">{stats.running}</div>
              <div className="text-xs text-muted-foreground">进行中</div>
            </div>
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-[320px_minmax(0,1fr)]">
        {/* 左：讨论列表 */}
        <Card className="h-fit">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm">最近讨论</CardTitle>
          </CardHeader>
          <CardContent className="space-y-1.5 pt-0">
            {loading && <div className="py-6 text-center text-sm text-muted-foreground">读取中…</div>}
            {!loading && turns.length === 0 && (
              <div className="py-8 text-center text-sm text-muted-foreground">
                还没有协作记录。
                <br />
                在「智能体」页选几位成员发起一次协作，这里就会出现。
              </div>
            )}
            {turns.map((t) => {
              const on = t.id === activeId;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setActiveId(t.id)}
                  className={`w-full rounded-lg border p-2.5 text-left transition-colors ${
                    on
                      ? 'border-primary/50 bg-primary/5'
                      : 'border-border/60 hover:bg-accent/50'
                  }`}
                >
                  <div className="line-clamp-2 text-sm font-medium leading-snug">{t.request}</div>
                  <div className="mt-1.5 flex items-center gap-2 text-[11px] text-muted-foreground">
                    <StatusBadge status={t.status} />
                    <span>{(t as RecentTurn).group_name || '协作'}</span>
                    <span className="ml-auto">{fmtTime(t.created_at)}</span>
                  </div>
                </button>
              );
            })}
          </CardContent>
        </Card>

        {/* 右：这一场的过程 */}
        <Card className="min-h-[420px]">
          {!active && (
            <CardContent className="flex h-full items-center justify-center py-16 text-sm text-muted-foreground">
              左侧选一场协作
            </CardContent>
          )}
          {active && (
            <>
              <CardHeader className="border-b border-border/60 pb-3">
                <div className="flex items-start justify-between gap-3">
                  <CardTitle className="text-sm leading-relaxed">{active.request}</CardTitle>
                  <StatusBadge status={active.status} />
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-3 text-[11px] text-muted-foreground">
                  <span className="inline-flex items-center gap-1">
                    <ArrowRight size={11} /> 派活 {turnInfo.handoffs} 次
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <Users size={11} /> 参与 {turnInfo.participants} 个智能体
                  </span>
                  <span>开始于 {fmtTime(active.created_at)}</span>
                  {active.error && (
                    <span className="text-rose-600">错误：{active.error.slice(0, 80)}</span>
                  )}
                </div>
              </CardHeader>
              <CardContent className="space-y-3 pt-4">
                {msgLoading && (
                  <div className="py-6 text-center text-sm text-muted-foreground">读取过程…</div>
                )}
                {!msgLoading && messages.length === 0 && (
                  <div className="py-6 text-center text-sm text-muted-foreground">
                    这场还没有产生消息（可能刚发起）。
                  </div>
                )}
                {messages.map((m) => (
                  <MessageRow key={m.id} msg={m} />
                ))}
                {active.status === 'done' && active.conclusion && (
                  <div className="mt-4 rounded-lg border border-emerald-500/30 bg-emerald-500/[0.06] p-3">
                    <div className="mb-1 flex items-center gap-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-300">
                      <CheckCircle2 size={12} /> 最终结论
                    </div>
                    <div className="text-sm leading-relaxed">
                      <MarkdownRenderer content={active.conclusion} variant="chat" />
                    </div>
                  </div>
                )}
              </CardContent>
            </>
          )}
        </Card>
      </div>
    </PageShell>
  );
}
