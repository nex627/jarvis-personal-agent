// 应用内对话页 —— 对齐平台工作台的对话语言（docs/212 §UI）。
//
// 视觉口径（与「社媒运营」等工作台页面同一套 token，不引第二套风格）：
//   · 会话列 218px 卡片式；主区 57px 页头条 + 850px 消息列 + 浮起输入卡
//   · 智能体消息 = 40px 头像列 + 名称/时间行 + 正文（Markdown 渲染）
//   · 用户消息 = 右对齐气泡（primary 实底、白字、最大 85%）
//   · 空态给 4 个可点起点，点了直接发出去，不是装饰
//
// 数据来源：/api/chat/*（后端转发平台 SDK 对话端点）。会话就是本人在平台
// 工作台的 home 会话 —— 记忆、文件、工具都在引擎里，应用不另存一份历史。
// 平台会话不可删除、也不存在"第二个新会话"，所以这里没有新建/删除按钮
// （按钮点了没变化，比没有按钮更差）。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  Bot,
  CalendarDays,
  ListChecks,
  Loader2,
  MessageCircle,
  PenLine,
  RefreshCw,
  Send,
  Sparkles,
  TrendingUp,
} from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import { Markdown } from '@/lib/markdown';
import { Button } from '@/components/ui/button';
import { appPath } from '@/lib/appBase';

type Session = { id: string; title: string; created_at: string | null; updated_at: string | null };
type Msg = { role: 'user' | 'assistant'; content: string; created_at?: string | null; sender_name?: string | null };

const api = async (p: string, init?: RequestInit) => {
  const r = await fetch(appPath(p), {
    credentials: 'same-origin',
    ...init,
    headers: { 'content-type': 'application/json', ...(init?.headers || {}) },
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) {
    if (r.status === 401) { window.location.href = appPath('/auth/start'); throw new Error('relogin'); }
    throw new Error(d.error || d.reason || '请求失败');
  }
  return d;
};

const STARTERS = [
  {
    icon: CalendarDays,
    title: '这周该发什么',
    desc: '结合账号定位与内容日历，给三条能直接用的选题。',
    prompt: '结合当前账号定位和内容日历，给我三条这周可以发的内容选题，每条说明为什么适合现在发。',
  },
  {
    icon: PenLine,
    title: '写一条 LinkedIn 帖',
    desc: '给一个主题，产出国贸场景的中英双语文案与话题标签。',
    prompt: '帮我写一条 LinkedIn 帖子，主题是：我们的工业紧固件交付周期缩短到 15 天。要面向采购负责人，中英双语，附话题标签。',
  },
  {
    icon: ListChecks,
    title: '梳理排期风险',
    desc: '汇总草稿、待审、已排期，指出可能赶不上节点的内容。',
    prompt: '把当前所有内容按状态汇总一遍，并指出哪些可能赶不上排期、各自卡在哪一步。',
  },
  {
    icon: TrendingUp,
    title: '复盘上一批发布',
    desc: '看互动表现，给出下一轮选题和发布节奏的调整建议。',
    prompt: '复盘最近一批已发布内容的表现，说明哪几条值得复用、下一轮的选题和发布节奏该怎么调。',
  },
] as const;

const fmtTime = (s?: string | null) => {
  if (!s) return '';
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
};

export default function ChatPage() {
  const nav = useNavigate();
  const { id } = useParams();
  const [sessions, setSessions] = useState<Session[]>([]);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [booting, setBooting] = useState(true);
  const bottom = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);

  const loadSessions = useCallback(async () => {
    try {
      const d = await api('/api/chat/sessions');
      const list: Session[] = d.sessions || [];
      setSessions(list);
      return list;
    } catch {
      return [];
    }
  }, []);

  const loadMessages = useCallback(async (sid: string) => {
    try {
      const d = await api('/api/chat/' + encodeURIComponent(sid) + '/messages');
      setMsgs(d.messages || []);
    } catch {
      setMsgs([]);
    }
  }, []);

  // 进入页面：拿会话坐标；没有 :id 就落到唯一会话上（平台按人只有一个 home 会话）
  useEffect(() => {
    let alive = true;
    (async () => {
      const list = await loadSessions();
      if (!alive) return;
      if (!id && list[0]) nav('/chat/' + list[0].id, { replace: true });
      setBooting(false);
    })();
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (id) void loadMessages(id);
  }, [id, loadMessages]);

  useEffect(() => {
    bottom.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [msgs, sending]);

  // textarea 随内容长高，最多 180px 再自己滚
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight, 180) + 'px';
  }, [input]);

  const current = useMemo(() => sessions.find((s) => s.id === id) || sessions[0], [sessions, id]);
  const lastLine = useMemo(() => {
    const last = msgs[msgs.length - 1];
    if (!last) return '还没有消息，说一句话试试';
    return last.content.replace(/\s+/g, ' ').slice(0, 80);
  }, [msgs]);

  const send = useCallback(async (text: string) => {
    const sid = id || current?.id;
    const content = text.trim();
    if (!sid || !content || sending) return;
    setInput('');
    setSending(true);
    setMsgs((m) => [...m, { role: 'user', content, created_at: new Date().toISOString() }]);
    try {
      const d = await api('/api/chat/' + encodeURIComponent(sid) + '/messages', {
        method: 'POST',
        body: JSON.stringify({ content }),
      });
      // 用平台返回的那条替换本地乐观插入，时间戳与 sender_name 都以引擎为准
      setMsgs((m) => {
        const head = m.slice(0, -1);
        const userMsg: Msg = d.user?.content
          ? { role: 'user', content: d.user.content, created_at: d.user.created_at ?? null }
          : { role: 'user', content, created_at: new Date().toISOString() };
        const reply: Msg = {
          role: 'assistant',
          content: String(d.assistant?.content ?? d.assistant ?? ''),
          created_at: d.assistant?.created_at ?? null,
          sender_name: d.assistant?.sender_name ?? null,
        };
        return [...head, userMsg, reply];
      });
    } catch (e) {
      const msg = (e as Error).message;
      if (msg !== 'relogin') {
        toast.error(msg);
        setMsgs((m) => m.slice(0, -1));
        setInput(content); // 发失败把内容还回输入框，不用重打
      }
    } finally {
      setSending(false);
    }
  }, [id, current, sending]);

  const reload = () => {
    void loadSessions();
    if (id) void loadMessages(id);
  };

  const empty = msgs.length === 0;

  return (
    <div className="flex h-full min-h-0 bg-background">
      {/* ── 会话列：218px，卡片式（与平台工作台同宽）────────────────── */}
      <aside className="hidden w-[218px] min-w-[218px] flex-col border-r border-border bg-muted/40 md:flex">
        <div className="flex items-center justify-between px-3 pb-1 pt-3">
          <span className="text-[11px] font-semibold tracking-[.02em] text-muted-foreground">会话</span>
          <Button variant="ghost" size="icon-xs" onClick={reload} title="刷新会话" aria-label="刷新会话">
            <RefreshCw className="size-3.5" />
          </Button>
        </div>
        <div className="min-h-0 flex-1 space-y-1 overflow-y-auto px-2 py-1">
          {booting && (
            <div className="px-2 py-3 text-[12px] text-muted-foreground">正在读取会话…</div>
          )}
          {!booting && sessions.length === 0 && (
            <div className="px-2 py-3 text-[12px] leading-[1.6] text-muted-foreground">
              还没有会话。首次进入会由平台按你的账号建一个工作台会话。
            </div>
          )}
          {sessions.map((s) => {
            const active = s.id === current?.id;
            return (
              <button
                key={s.id}
                onClick={() => nav('/chat/' + s.id)}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  'w-full rounded-lg border px-2.5 py-2 text-left transition-colors',
                  active
                    ? 'border-border bg-card shadow-sm'
                    : 'border-transparent hover:bg-card/70',
                )}
              >
                <span className="flex items-center gap-1.5">
                  <MessageCircle className={cn('size-3.5 shrink-0', active ? 'text-primary' : 'text-muted-foreground')} />
                  <span className={cn('truncate text-[13px]', active ? 'font-semibold text-foreground' : 'font-medium text-foreground/80')}>
                    {s.title}
                  </span>
                </span>
                <span className="mt-1 line-clamp-2 block text-[11px] leading-[1.5] text-muted-foreground">
                  {active ? lastLine : '与工作台智能体的对话'}
                </span>
              </button>
            );
          })}
        </div>
        <p className="shrink-0 px-3 py-3 text-[11px] leading-[1.6] text-muted-foreground">
          与平台工作台是同一个会话，记忆和文件都在平台侧。
        </p>
      </aside>

      {/* ── 主区 ────────────────────────────────────────────────────── */}
      <section className="flex min-w-0 flex-1 flex-col bg-card">
        <header className="flex h-[57px] shrink-0 items-center gap-2.5 border-b border-border px-4 lg:px-5">
          <div className="grid size-8 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
            <Bot className="size-4" />
          </div>
          <div className="min-w-0">
            <div className="truncate text-[13px] font-semibold leading-[1.3] text-foreground">工作台对话</div>
            <div className="truncate text-[11px] leading-[1.3] text-muted-foreground">三施智造 · 社媒运营助手</div>
          </div>
          <div className="ml-auto flex items-center gap-1">
            <Button variant="ghost" size="icon-sm" onClick={reload} title="刷新" aria-label="刷新对话">
              <RefreshCw className="size-4" />
            </Button>
          </div>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-[850px] px-4 py-6 lg:px-6">
            {empty && !booting ? (
              <div className="flex flex-col items-center pt-6">
                <div className="grid size-10 place-items-center rounded-xl bg-primary/10 text-primary">
                  <Sparkles className="size-5" />
                </div>
                <h2 className="mt-3 text-[19px] font-semibold tracking-[-.02em] text-foreground">开始本次对话</h2>
                <p className="mt-2 max-w-[460px] text-center text-[13px] leading-[1.7] text-muted-foreground">
                  我能读写这个工作台的文件与记忆，也能调用平台上的工具。挑一个起点，或者直接说你要什么。
                </p>
                <div className="mt-6 grid w-full max-w-[720px] grid-cols-1 gap-3 sm:grid-cols-2">
                  {STARTERS.map(({ icon: Icon, title, desc, prompt }) => (
                    <button
                      key={title}
                      onClick={() => void send(prompt)}
                      className="group rounded-xl border border-border bg-card px-4 py-3.5 text-left transition-colors hover:border-primary/40 hover:bg-muted/50"
                    >
                      <span className="flex items-center gap-2">
                        <Icon className="size-4 shrink-0 text-primary" />
                        <span className="text-[13px] font-semibold text-foreground">{title}</span>
                      </span>
                      <span className="mt-1.5 block text-[12px] leading-[1.6] text-muted-foreground">{desc}</span>
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <ul className="space-y-[26px]">
                {msgs.map((m, i) =>
                  m.role === 'user' ? (
                    <li key={i} className="flex justify-end">
                      <div className="max-w-[85%] whitespace-pre-wrap break-words rounded-2xl rounded-br-md border border-border bg-muted px-4 py-2.5 text-[14px] leading-[1.7] text-foreground">
                        {m.content}
                      </div>
                    </li>
                  ) : (
                    <li key={i} className="flex gap-3">
                      <div className="mt-0.5 grid size-10 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">
                        <Bot className="size-5" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="mb-1.5 flex items-baseline gap-2">
                          <span className="text-[13px] font-semibold text-foreground">{m.sender_name || '三施智造'}</span>
                          {fmtTime(m.created_at) && (
                            <span className="text-[11px] tabular-nums text-muted-foreground">{fmtTime(m.created_at)}</span>
                          )}
                        </div>
                        <div className="text-[14px] leading-[1.85] text-foreground/90">
                          <Markdown text={m.content} />
                        </div>
                      </div>
                    </li>
                  ),
                )}
                {sending && (
                  <li className="flex gap-3">
                    <div className="mt-0.5 grid size-10 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">
                      <Bot className="size-5" />
                    </div>
                    <div className="flex min-w-0 flex-1 items-center gap-2 pt-1">
                      <Loader2 className="size-3.5 animate-spin text-muted-foreground" />
                      <span className="text-[13px] text-muted-foreground">正在思考，首次回复可能要十几秒…</span>
                    </div>
                  </li>
                )}
              </ul>
            )}
            <div ref={bottom} />
          </div>
        </div>

        {/* ── 输入区：浮起卡片，发送键是输入区的一部分 ─────────────── */}
        <div className="shrink-0 px-4 pb-4 pt-2 lg:px-6">
          <div className="mx-auto w-full max-w-[850px]">
            <div className="rounded-2xl border border-border bg-card px-3 py-2.5 shadow-[0_1px_2px_rgba(28,43,58,.05),0_10px_28px_-14px_rgba(28,43,58,.22)] transition-colors focus-within:border-primary/40">
              <textarea
                ref={box}
                value={input}
                rows={1}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void send(input);
                  }
                }}
                placeholder="今天想让它做什么？可直接说需求，也可以粘贴一段草稿让它改。"
                className="max-h-[180px] w-full resize-none bg-transparent px-1 py-1 text-[14px] leading-[1.8] text-foreground outline-none placeholder:text-muted-foreground"
                aria-label="对话输入框"
              />
              <div className="mt-1 flex items-center justify-between gap-3">
                <span className="pl-1 text-[11px] text-muted-foreground">Enter 发送 · Shift + Enter 换行</span>
                <button
                  onClick={() => void send(input)}
                  disabled={!input.trim() || sending || !current}
                  aria-label="发送"
                  className="grid size-8 shrink-0 place-items-center rounded-full bg-primary text-primary-foreground transition-colors hover:bg-primary/90 disabled:cursor-not-allowed disabled:bg-muted disabled:text-muted-foreground/70"
                >
                  {sending ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />}
                </button>
              </div>
            </div>
            <p className="mt-2 text-center text-[11px] leading-[1.5] text-muted-foreground">
              内容由 AI 生成，涉及价格与交期请核实后再对外发送
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}
