// 社媒运营工作台：LinkedIn 起步。账号接入 → 内容日历（草稿→待审→排期→发布）→
// 数据看板。数据全部来自后端 /api/business/social（social_accounts / social_posts），
// 无示例假数据——后端不可达或空库时如实显示空态。
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import {
  CalendarDays,
  CheckCircle2,
  Globe2,
  Info,
  Linkedin as LinkedinIcon,
  Loader2,
  Plus,
  RefreshCw,
  Send,
  Sparkles,
  Trash2,
  XCircle,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { toast } from 'sonner';
import { PageShell } from '@/components/layout/PageShell';
import { PLATFORM_GUIDES, UNSUPPORTED_NOTE } from '../config/social-platforms-meta';
import { invokeDigitalEmployee } from '../utils/agent-bridge';
import {
  createSocialAccount,
  createSocialPost,
  deleteSocialAccount,
  deleteSocialPost,
  fetchPostSuggestions,
  fetchSocialAccounts,
  fetchSocialDashboard,
  fetchSocialPosts,
  transitionPost,
  type PostSuggestion,
  type PostStatus,
  type SocialAccount,
  type SocialDashboard,
  type SocialPost,
  publishNow,
  confirmPublished,
} from '../services/social-business';

const POST_STATUS_META: Record<PostStatus, { label: string; cls: string }> = {
  draft: { label: '草稿', cls: 'bg-slate-100 text-slate-600 ring-slate-200' },
  pending_approval: { label: '待人审', cls: 'bg-amber-50 text-amber-700 ring-amber-200' },
  approved: { label: '已批准', cls: 'bg-sky-50 text-sky-700 ring-sky-200' },
  queued: { label: '已排期', cls: 'bg-emerald-50 text-emerald-700 ring-emerald-200' },
  published: { label: '已发布', cls: 'bg-indigo-50 text-indigo-700 ring-indigo-200' },
  failed: { label: '失败', cls: 'bg-red-50 text-red-700 ring-red-200' },
  canceled: { label: '已取消', cls: 'bg-slate-100 text-slate-400 ring-slate-200' },
  // 【T15】三路线新状态
  awaiting_manual: { label: '待手动发布', cls: 'bg-orange-50 text-orange-700 ring-orange-200' },
  browser_session_expired: { label: '浏览器会话过期', cls: 'bg-red-50 text-red-700 ring-red-200' },
};

function formatTime(iso: string | null): string {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleString('zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

export default function SocialBusinessPage() {
  const [accounts, setAccounts] = useState<SocialAccount[]>([]);
  const [posts, setPosts] = useState<SocialPost[]>([]);
  const [dash, setDash] = useState<SocialDashboard | null>(null);
  const [suggestions, setSuggestions] = useState<PostSuggestion[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<PostStatus | ''>('');

  // 新建内容
  const [composerOpen, setComposerOpen] = useState(false);
  const [draftContent, setDraftContent] = useState('');
  const [draftHashtags, setDraftHashtags] = useState('');
  const [draftMarket, setDraftMarket] = useState('');
  const [draftAccount, setDraftAccount] = useState('');
  const [draftSchedule, setDraftSchedule] = useState('');
  const [posting, setPosting] = useState(false);

  // 新建账号
  const [accountOpen, setAccountOpen] = useState(false);
  const [accName, setAccName] = useState('');
  const [accHandle, setAccHandle] = useState('');
  const [accToken, setAccToken] = useState('');
  const [accBusy, setAccBusy] = useState(false);
  // 【T16②B1】五 Tab：overview | schedule | compose | accounts | guide
  type SocialTab = 'overview' | 'schedule' | 'compose' | 'accounts' | 'guide';
  /**
   * 原型里这三条是**独立 URL**，我们同页换成页签（URL → 状态单向映射）。
   * `/social/posts/new` 意图很明确就是新建，所以额外把 composer 直接打开。
   * `/social/analytics` 原型是数据分析页（曝光/互动/受众画像），我们没有那套
   * 回传数据（LinkedIn 只给了发布结果），落 overview 但顶部必须说明缺什么，
   * 否则会被读成「数据分析页做好了只是空的」。
   */
  const PATH_TAB: Record<string, SocialTab> = {
    '/social/posts/new': 'compose',
    '/social/accounts': 'accounts',
    '/social/analytics': 'overview',
  };
  const { pathname } = useLocation();
  const [tab, setTab] = useState<SocialTab>(() => PATH_TAB[pathname] ?? 'overview');
  const isAnalyticsPath = pathname === '/social/analytics';

  // 从原型深链进来时把 composer 打开（只在挂载时做一次，用户关掉不要再弹）
  useEffect(() => {
    if (PATH_TAB[pathname] === 'compose') setComposerOpen(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError(null);
    try {
      const [acc, po, d, sug] = await Promise.all([
        fetchSocialAccounts(),
        fetchSocialPosts(statusFilter || undefined),
        fetchSocialDashboard().catch(() => null),
        fetchPostSuggestions().catch(() => [] as PostSuggestion[]),
      ]);
      setAccounts(acc);
      setPosts(po);
      setDash(d);
      setSuggestions(sug);
    } catch (err) {
      setError(
        err instanceof Error && err.message ? err.message : '社媒看板加载失败，请稍后重试',
      );
    } finally {
      setLoading(false);
    }
  }, [statusFilter]);

  useEffect(() => {
    void load();
  }, [load]);

  const hasData = accounts.length > 0 || posts.length > 0;
  const state: 'loading' | 'error' | 'empty' | 'real' = loading
    ? 'loading'
    : error
      ? 'error'
      : hasData
        ? 'real'
        : 'empty';

  const accountById = useMemo(() => {
    const m = new Map<string, SocialAccount>();
    accounts.forEach((a) => m.set(a.id, a));
    return m;
  }, [accounts]);

  const submitPost = async () => {
    if (!draftContent.trim()) {
      toast.error('请填写内容');
      return;
    }
    setPosting(true);
    try {
      await createSocialPost({
        content: draftContent.trim(),
        hashtags: draftHashtags.trim() || undefined,
        target_market: draftMarket.trim() || undefined,
        account_id: draftAccount || undefined,
        scheduled_at: draftSchedule || undefined,
        source_kind: 'manual',
      });
      toast.success('已存入内容日历（草稿）');
      setComposerOpen(false);
      setDraftContent('');
      setDraftHashtags('');
      setDraftMarket('');
      setDraftSchedule('');
      await load(true);
    } catch (err) {
      toast.error(err instanceof Error && err.message ? err.message : '保存失败');
    } finally {
      setPosting(false);
    }
  };

  const createAccount = async () => {
    if (!accName.trim()) {
      toast.error('请填写账号名称');
      return;
    }
    setAccBusy(true);
    try {
      await createSocialAccount({
        display_name: accName.trim(),
        handle: accHandle.trim() || undefined,
        access_token: accToken.trim() || undefined,
        platform: 'linkedin',
      });
      toast.success('账号已添加');
      setAccountOpen(false);
      setAccName('');
      setAccHandle('');
      setAccToken('');
      await load(true);
    } catch (err) {
      toast.error(err instanceof Error && err.message ? err.message : '添加失败');
    } finally {
      setAccBusy(false);
    }
  };

  const act = async (post: SocialPost, action: 'submit' | 'approve' | 'queue' | 'cancel') => {
    try {
      await transitionPost(post.id, action);
      toast.success('状态已更新');
      await load(true);
    } catch (err) {
      toast.error(err instanceof Error && err.message ? err.message : '操作失败');
    }
  };

  // 【T15①路线C】一键发布：复制全文 → 打开 LinkedIn → 提示回来点标记
  const oneClickPublish = async (postId: string) => {
    try {
      const data = await publishNow(postId);
      try {
        await navigator.clipboard.writeText(data.content);
        toast.success('全文已复制到剪贴板');
      } catch {
        toast.info('复制失败，请在弹窗中手动复制');
      }
      window.open(data.shareUrl, '_blank', 'noopener');
      toast('发布完成后回到这里点「标记已发布」', { duration: 8000 });
    } catch {
      toast.error('获取发布素材失败');
    }
  };

  const markPublished = async (postId: string) => {
    try {
      await confirmPublished(postId);
      toast.success('已标记为发布');
      void load();
    } catch {
      toast.error('操作失败');
    }
  };

  const askContentStaff = async () => {
    const ok = await invokeDigitalEmployee(
      'solution-draft',
      '【社媒内容策划】请为我们的管道管件业务制定下周 LinkedIn 发布计划：\n' +
        '- 结合近期买家活跃市场（如有海关信号请参考），选 3 个优先主题\n' +
        '- 每个主题给一条英文帖文草稿（含 hashtag 建议）\n' +
        '- 输出格式：主题 / 目标市场 / 帖文 / hashtag，方便我直接贴进内容日历',
      { title: '社媒内容策划', subtitle: '品牌内容设计顾问 · LinkedIn 周计划' },
    );
    if (ok) toast.success('已交给宣传岗生成内容计划，请在 AI 工作台查看');
    else toast.error('未找到可用工作台');
  };

  return (
    <PageShell
      title="社媒运营"
      subtitle="LinkedIn 内容日历与发布管理 · 与买家信号联动"
      badge="多平台"
      tabs={
        <nav className="flex flex-wrap gap-1" role="tablist" aria-label="社媒运营面板">
          {([['overview', '总览'], ['schedule', '排期与发布'], ['compose', '内容创作'], ['accounts', '账号管理'], ['guide', '发布指南']] as const).map(([k, label]) => (
            <button
              key={k}
              role="tab"
              aria-selected={tab === k}
              onClick={() => setTab(k)}
              className={`rounded-md px-3 py-1.5 text-sm transition-colors ${
                tab === k ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted hover:text-foreground'
              }`}
            >
              {label}
            </button>
          ))}
        </nav>
      }
      actions={
        <>
          <Button variant="outline" size="sm" onClick={() => void load()}>
            <RefreshCw className="mr-1.5 size-3.5" />
            刷新
          </Button>
          <Button variant="outline" size="sm" onClick={() => setAccountOpen(true)}>
            <LinkedinIcon className="mr-1.5 size-3.5" />
            添加账号
          </Button>
          <Button size="sm" onClick={() => setComposerOpen(true)}>
            <Plus className="mr-1.5 size-3.5" />
            新建内容
          </Button>
        </>
      }
    >

      {/* 原型 `/social/analytics` 是数据分析页，我们没有对应的回传数据源。
          不造 KPI，但也不能让人以为「这页做好了只是空的」。 */}
      {isAnalyticsPath && (
        <div className="mb-3 flex gap-2 rounded-xl border border-amber-200 bg-amber-50/70 px-4 py-3 text-[12px] leading-relaxed text-amber-900">
          <Info className="mt-0.5 size-3.5 shrink-0" />
          <span>
            原型这里是<b>数据分析</b>页（曝光 / 互动 / 受众画像 / 内容效果排名）。
            当前系统只接入了 LinkedIn 的<b>发布结果</b>（是否发成功、外链、时间），
            拿不到曝光与互动回传 —— 缺的是数据源，不是版式。要补齐需先申请
            LinkedIn 组织页的 analytics 权限，再把回传统计落到 `social_posts` 的指标字段。
            下面显示的是<b>运营总览</b>，不是分析报表。
          </span>
        </div>
      )}

      {/* ──【T16③B2】排期与发布：月视图（列表/月历切换） ── */}
      {tab === 'schedule' && <ScheduleCalendar posts={posts} onPick={() => { void load(); }} />}

      {tab === 'accounts' && <AccountsBoards accounts={accounts} onReload={() => void load()} />}

      {tab === 'guide' && <PublishGuide />}

      {(tab === 'overview' || tab === 'schedule' || tab === 'compose') && (
      <>
      {state === 'loading' && (
        <div className="flex items-center justify-center gap-2 rounded-xl border border-dashed py-16 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" />
          正在加载社媒看板…
        </div>
      )}

      {state === 'error' && (
        <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">
          <p>{error}</p>
          <Button size="sm" variant="outline" className="mt-2" onClick={() => void load()}>
            重试
          </Button>
        </div>
      )}

      {state === 'empty' && (
        <div className="rounded-xl border border-dashed px-6 py-16 text-center text-sm text-muted-foreground">
          <p>还没有社媒账号和内容。</p>
          <p className="mt-1 text-xs">先「添加账号」接入 LinkedIn，再「新建内容」开始排期。</p>
          <div className="mt-4 flex justify-center gap-2">
            <Button size="sm" variant="outline" onClick={() => setAccountOpen(true)}>
              添加账号
            </Button>
            <Button size="sm" onClick={() => setComposerOpen(true)}>
              新建内容
            </Button>
          </div>
        </div>
      )}

      {state === 'real' && (
        <div className="space-y-4">
          {/* 看板数字 */}
          {dash && (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
              {(
                [
                  ['草稿', dash.totals.draft],
                  ['待人审', dash.totals.pending],
                  ['已排期', dash.totals.queued],
                  ['已发布', dash.totals.published],
                  ['失败', dash.totals.failed],
                ] as Array<[string, number]>
              ).map(([label, n]) => (
                <div key={label} className="rounded-xl border bg-card px-4 py-3">
                  <p className="text-xs text-muted-foreground">{label}</p>
                  <p className="mt-1 text-2xl font-semibold tabular-nums">{n}</p>
                </div>
              ))}
            </div>
          )}

          <div className="grid gap-4 lg:grid-cols-[260px_1fr]">
            {/* 左列：账号 + 建议 */}
            <div className="space-y-4">
              <div className="rounded-xl border bg-card p-4">
                <h3 className="flex items-center gap-1.5 text-sm font-semibold">
                  <LinkedinIcon className="size-4 text-sky-600" />
                  账号（{accounts.length}）
                </h3>
                <div className="mt-3 space-y-2">
                  {accounts.length === 0 && (
                    <p className="text-xs text-muted-foreground">尚未添加账号</p>
                  )}
                  {accounts.map((a) => (
                    <div
                      key={a.id}
                      className="flex items-center gap-2 rounded-lg border px-3 py-2"
                    >
                      <span
                        className={`size-2 rounded-full ${
                          a.status === 'connected' ? 'bg-emerald-500' : 'bg-slate-300'
                        }`}
                        aria-hidden="true"
                      />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-xs font-medium">{a.display_name}</p>
                        <p className="truncate text-[10px] text-muted-foreground">
                          {a.handle || '未设置 handle'} ·{' '}
                          {a.status === 'connected' ? '已连接' : '未连接'}
                        </p>
                      </div>
                      <button
                        className="text-muted-foreground/60 hover:text-red-500"
                        aria-label={`删除 ${a.display_name}`}
                        onClick={() => {
                          if (confirm(`确认删除账号「${a.display_name}」？其排期内容会退回草稿。`)) {
                            void deleteSocialAccount(a.id).then(() => load(true));
                          }
                        }}
                      >
                        <Trash2 className="size-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>

              {suggestions.length > 0 && (
                <div className="rounded-xl border bg-card p-4">
                  <h3 className="flex items-center gap-1.5 text-sm font-semibold">
                    <Sparkles className="size-4 text-amber-500" />
                    来自买家信号的建议
                  </h3>
                  <div className="mt-3 space-y-2">
                    {suggestions.map((s, i) => (
                      <div key={i} className="rounded-lg border border-amber-200/60 bg-amber-50/50 px-3 py-2">
                        <p className="text-xs font-medium">{s.title}</p>
                        <p className="mt-0.5 text-[10px] leading-4 text-muted-foreground">
                          {s.reason}
                        </p>
                      </div>
                    ))}
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    className="mt-3 w-full"
                    onClick={() => void askContentStaff()}
                  >
                    <Sparkles className="mr-1 size-3.5" />
                    让宣传岗出周计划
                  </Button>
                </div>
              )}
            </div>

            {/* 右列：内容日历 */}
            <div className="rounded-xl border bg-card">
              <div className="flex flex-wrap items-center gap-1.5 border-b px-4 py-3">
                <CalendarDays className="mr-1 size-4 text-muted-foreground" />
                {(
                  [
                    ['', '全部'],
                    ['draft', '草稿'],
                    ['pending_approval', '待人审'],
                    ['queued', '已排期'],
                    ['published', '已发布'],
                  ] as Array<[PostStatus | '', string]>
                ).map(([val, label]) => (
                  <button
                    key={label}
                    onClick={() => setStatusFilter(val)}
                    className={`rounded-full px-2.5 py-1 text-xs transition-colors ${
                      statusFilter === val
                        ? 'bg-primary text-primary-foreground'
                        : 'text-muted-foreground hover:bg-muted'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div className="divide-y">
                {posts.length === 0 && (
                  <p className="px-4 py-10 text-center text-xs text-muted-foreground">
                    这个状态下暂无内容
                  </p>
                )}
                {posts.map((p) => {
                  const meta = POST_STATUS_META[p.status];
                  const acc = p.account_id ? accountById.get(p.account_id) : null;
                  const nextAction =
                    p.status === 'draft'
                      ? ('submit' as const)
                      : p.status === 'pending_approval'
                        ? ('approve' as const)
                        : p.status === 'approved'
                          ? ('queue' as const)
                          : null;
                  return (
                    <article key={p.id} className="px-4 py-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ring-1 ${meta.cls}`}
                        >
                          {meta.label}
                        </span>
                        {acc && (
                          <span className="text-[10px] text-muted-foreground">
                            @{acc.display_name}
                          </span>
                        )}
                        {p.target_market && (
                          <span className="inline-flex items-center gap-0.5 text-[10px] text-muted-foreground">
                            <Globe2 className="size-3" />
                            {p.target_market}
                          </span>
                        )}
                        <span className="ml-auto text-[10px] text-muted-foreground">
                          {p.status === 'published'
                            ? `发布于 ${formatTime(p.published_at)}`
                            : p.scheduled_at
                              ? `排期 ${formatTime(p.scheduled_at)}`
                              : formatTime(p.created_at)}
                        </span>
                        {/* 【docs/145 §2.1】原型 socialPostDetailPage 的入口 */}
                        <Link
                          to={`/social/posts/${encodeURIComponent(p.id)}`}
                          className="text-[10px] text-primary hover:underline"
                        >
                          详情
                        </Link>
                      </div>
                      <p className="mt-2 line-clamp-3 whitespace-pre-wrap text-xs leading-5 text-foreground/90">
                        {p.content}
                      </p>
                      {p.hashtags && (
                        <p className="mt-1 text-[10px] text-sky-600">{p.hashtags}</p>
                      )}
                      {p.fail_reason && (
                        <p className="mt-1 text-[10px] text-red-600">失败原因：{p.fail_reason}</p>
                      )}
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {/* 【T15①路线C】待手动发布/已排期：一键发布（复制+跳转）+ 标记已发布 */}
                        {['awaiting_manual', 'queued'].includes(p.status) && (
                          <>
                            <Button
                              size="sm"
                              className="h-7 bg-orange-600 px-2.5 text-[11px] text-white hover:bg-orange-700"
                              onClick={() => void oneClickPublish(p.id)}
                            >
                              <Send className="mr-1 size-3" /> 一键发布
                            </Button>
                            <Button
                              size="sm"
                              variant="outline"
                              className="h-7 px-2.5 text-[11px]"
                              onClick={() => void markPublished(p.id)}
                            >
                              <CheckCircle2 className="mr-1 size-3" /> 标记已发布
                            </Button>
                          </>
                        )}
                        {p.status === 'browser_session_expired' && (
                          <span className="text-[11px] text-red-600">
                            浏览器会话已过期，请在账号卡片重新上传 li_at cookie
                          </span>
                        )}
                        {nextAction && (
                          <Button
                            size="sm"
                            className="h-7 px-2.5 text-[11px]"
                            onClick={() => void act(p, nextAction)}
                          >
                            {nextAction === 'submit' && <Send className="mr-1 size-3" />}
                            {nextAction === 'approve' && (
                              <CheckCircle2 className="mr-1 size-3" />
                            )}
                            {nextAction === 'queue' && <CalendarDays className="mr-1 size-3" />}
                            {nextAction === 'submit'
                              ? '提交人审'
                              : nextAction === 'approve'
                                ? '批准'
                                : '加入排期'}
                          </Button>
                        )}
                        {['draft', 'pending_approval', 'approved', 'queued', 'failed'].includes(
                          p.status,
                        ) && (
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-7 px-2.5 text-[11px]"
                            onClick={() => void act(p, 'cancel')}
                          >
                            <XCircle className="mr-1 size-3" />
                            取消
                          </Button>
                        )}
                        {['draft', 'canceled'].includes(p.status) && (
                          <button
                            className="text-[10px] text-muted-foreground/60 hover:text-red-500"
                            onClick={() => {
                              if (confirm('确认删除这条内容？')) {
                                void deleteSocialPost(p.id).then(() => load(true));
                              }
                            }}
                          >
                            删除
                          </button>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
            </div>
          </div>

          <p className="text-[10px] leading-4 text-muted-foreground">
            发布通道说明：LinkedIn API 实际投递通道接入前，「加入排期」的内容会保持排队状态并标注原因，不会伪造发布结果。
            宣传岗内容生成走{' '}
            <Link to="/digital-staff" className="underline">
              数字员工
            </Link>
            ；买家信号来自海关数据。
          </p>
        </div>
      )}

      {/* 新建内容 Dialog */}
      </>
      )}

      <Dialog open={composerOpen} onOpenChange={setComposerOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>新建社媒内容</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <Textarea
              placeholder="帖文内容（支持英文面向海外买家）…"
              rows={5}
              value={draftContent}
              onChange={(e) => setDraftContent(e.target.value)}
            />
            <div className="grid grid-cols-2 gap-2">
              <Input
                placeholder="hashtag，如 #flange #pipefitting"
                value={draftHashtags}
                onChange={(e) => setDraftHashtags(e.target.value)}
              />
              <Input
                placeholder="目标市场，如 Russia"
                value={draftMarket}
                onChange={(e) => setDraftMarket(e.target.value)}
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <select
                className="h-9 rounded-lg border bg-background px-3 text-sm"
                value={draftAccount}
                onChange={(e) => setDraftAccount(e.target.value)}
                aria-label="发布账号"
              >
                <option value="">选择账号（可稍后选）</option>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.display_name}
                  </option>
                ))}
              </select>
              <Input
                type="datetime-local"
                aria-label="排期时间"
                value={draftSchedule}
                onChange={(e) => setDraftSchedule(e.target.value)}
              />
            </div>
          </div>
          <div className="mt-2 flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setComposerOpen(false)}>
              取消
            </Button>
            <Button disabled={posting} onClick={() => void submitPost()}>
              {posting && <Loader2 className="mr-1.5 size-3.5 animate-spin" />}
              存为草稿
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* 添加账号 Dialog */}
      <Dialog open={accountOpen} onOpenChange={setAccountOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>添加 LinkedIn 账号</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <Input
              placeholder="账号名称（如：Sanshi Steel 公司页）"
              value={accName}
              onChange={(e) => setAccName(e.target.value)}
            />
            <Input
              placeholder="主页 handle（如 sanshi-steel）"
              value={accHandle}
              onChange={(e) => setAccHandle(e.target.value)}
            />
            <Input
              type="password"
              placeholder="Access Token（选填，稍后可在测试连接时验证）"
              value={accToken}
              onChange={(e) => setAccToken(e.target.value)}
            />
            <p className="text-[10px] leading-4 text-muted-foreground">
              Token 加密存储、永不回传。未配置时账号显示「未连接」，内容照常排期。
            </p>
          </div>
          <div className="mt-2 flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setAccountOpen(false)}>
              取消
            </Button>
            <Button disabled={accBusy} onClick={() => void createAccount()}>
              {accBusy && <Loader2 className="mr-1.5 size-3.5 animate-spin" />}
              添加
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </PageShell>
  );
}

// ──【T16②B1】账号管理两板块 + 发布指南（多平台） ──────────────────────────────

function AccountsBoards({
  accounts,
  onReload,
}: {
  accounts: Array<{ id: string; platform: string; display_name: string; status: string }>;
  onReload: () => void;
}) {
  const connectedKeys = new Set(accounts.filter((a) => a.status === 'connected').map((a) => a.platform));
  return (
    <div className="space-y-6">
      {/* 板块 A：可全自动 */}
      <section>
        <h2 className="mb-3 flex items-center gap-2 text-base font-semibold text-foreground">
          <span className="inline-flex size-5 items-center justify-center rounded-full bg-emerald-100 text-xs text-emerald-700">✓</span>
          可全自动（官方 API · 合规自动化）
        </h2>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {PLATFORM_GUIDES.filter((g) => g.feasibility === 'auto' && g.enabled).map((g) => (
            <div key={g.key} className="rounded-xl border border-emerald-200 bg-emerald-50/40 p-4">
              <div className="flex items-center justify-between">
                <h3 className="font-medium text-foreground">{g.name}</h3>
                {connectedKeys.has(g.key) ? (
                  <span className="text-xs text-emerald-700">已连接 ✓{accounts.find((a) => a.platform === g.key)?.display_name ?? ''}</span>
                ) : (
                  <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-medium text-emerald-700">官方 API</span>
                )}
              </div>
              <p className="mt-1.5 text-[11px] leading-4 text-muted-foreground">{g.notes}</p>
              {!connectedKeys.has(g.key) && (
                <Button size="sm" className="mt-2.5 h-7 w-full text-[11px]" onClick={onReload}>
                  立即连接
                </Button>
              )}
            </div>
          ))}
        </div>
      </section>

      {/* 板块 B：需审核/付费 */}
      <section>
        <h2 className="mb-3 flex items-center gap-2 text-base font-semibold text-foreground">
          <span className="inline-flex size-5 items-center justify-center rounded-full bg-amber-100 text-xs text-amber-700">⚠</span>
          需审核 / 付费（前置条件就绪后接入）
        </h2>
        <div className="grid gap-3 lg:grid-cols-3">
          {PLATFORM_GUIDES.filter((g) => g.feasibility === 'review').map((g) => (
            <div key={g.key} className="rounded-xl border border-amber-200 bg-amber-50/40 p-4">
              <div className="flex items-center justify-between">
                <h3 className="font-medium text-foreground">{g.name}</h3>
                <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-medium text-amber-700">
                  {g.enabled ? '需审核' : '按预算（B5 期）'}
                </span>
              </div>
              <ul className="mt-2 space-y-1">
                {g.prerequisite.map((req, i) => (
                  <li key={i} className="flex gap-1.5 text-[11px] leading-4 text-muted-foreground">
                    <span className="text-amber-600">▸</span>
                    <span>{req}</span>
                  </li>
                ))}
              </ul>
              <p className="mt-2 text-[10px] text-muted-foreground">审核周期：{g.reviewCycle}</p>
              <a
                href={g.docsUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-1 inline-block text-[10px] text-sky-600 hover:underline"
              >
                官方文档 ↗
              </a>
              <Button size="sm" variant="outline" className="mt-2.5 h-7 w-full text-[11px]">
                我已完成平台准备，开始接入
              </Button>
            </div>
          ))}
        </div>
      </section>

      {/* 明确不支持 */}
      <section className="rounded-xl border border-slate-200 bg-slate-50/60 p-4">
        <h3 className="text-sm font-semibold text-foreground">明确不支持自动发布</h3>
        <p className="mt-1 text-[11px] leading-4 text-muted-foreground">
          以下平台无合规自动发布通道；可在「内容创作」生成文案后人工发布：
        </p>
        <ul className="mt-2 space-y-1">
          {UNSUPPORTED_NOTE.map((u) => (
            <li key={u.name} className="text-[11px] text-muted-foreground">
              <span className="font-medium text-foreground">{u.name}</span>——{u.reason}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

/** 发布指南：每平台折叠卡（前置/步骤/凭据/注意/红线；LinkedIn 含路线教程） */
function PublishGuide() {
  return (
    <div className="space-y-3">
      <p className="text-xs leading-5 text-muted-foreground">
        各平台接入前置条件、申请步骤与封号红线。原则：自动化只走官方 API（LinkedIn 浏览器通道为历史遗留特殊产物）。
      </p>
      {PLATFORM_GUIDES.map((g) => (
        <details key={g.key} className="rounded-xl border border-border bg-card">
          <summary className="cursor-pointer px-4 py-3 text-sm font-medium text-foreground">
            {g.name}
            <span className={`ml-2 rounded-full px-2 py-0.5 text-[10px] ${
              g.feasibility === 'auto' ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-700'
            }`}>
              {g.feasibility === 'auto' ? '可全自动' : '需审核/付费'}
            </span>
          </summary>
          <div className="space-y-3 border-t border-border px-4 py-3 text-xs leading-5">
            <div>
              <p className="font-medium text-foreground">前置条件</p>
              <ul className="mt-1 list-disc pl-5 text-muted-foreground">
                {g.prerequisite.map((r, i) => <li key={i}>{r}</li>)}
              </ul>
            </div>
            <div>
              <p className="font-medium text-foreground">申请步骤</p>
              <ol className="mt-1 list-decimal pl-5 text-muted-foreground">
                {g.steps.map((s, i) => <li key={i}>{s}</li>)}
              </ol>
            </div>
            <div>
              <p className="font-medium text-foreground">凭据获取</p>
              <p className="mt-0.5 text-muted-foreground">{g.credential}</p>
            </div>
            <div>
              <p className="font-medium text-foreground">注意事项</p>
              <p className="mt-0.5 text-muted-foreground">{g.notes}</p>
            </div>
            <div>
              <p className="font-medium text-red-600">封号红线</p>
              <p className="mt-0.5 text-muted-foreground">{g.redlines}</p>
            </div>
            <p className="text-[10px] text-muted-foreground">
              审核周期：{g.reviewCycle} · <a href={g.docsUrl} target="_blank" rel="noopener noreferrer" className="text-sky-600 hover:underline">官方文档 ↗</a>
            </p>
          </div>
        </details>
      ))}
      <div className="rounded-xl border border-border bg-muted/40 p-4">
        <h3 className="text-sm font-semibold text-foreground">LinkedIn 专用路线说明</h3>
        <ul className="mt-1.5 space-y-1 text-[11px] leading-4 text-muted-foreground">
          <li><strong className="text-foreground">路线 A（官方 API）</strong>：配置 AccessToken 后排期帖到点自动发布；令牌 60 天过期前系统提醒。</li>
          <li><strong className="text-foreground">路线 C（手动提醒）</strong>：无令牌时到点转「待手动发布」并通知——点「一键发布」复制全文+跳转 LinkedIn，发布后点「标记已发布」。</li>
          <li><strong className="text-foreground">路线 B（浏览器兜底）</strong>：上传 li_at 会话后可截图预览人工确认发布（每日 ≤2 条，随机延迟 30-120 秒；封号风险自担）。</li>
        </ul>
      </div>
    </div>
  );
}

// ──【T16③B2】排期月视图（simple grid） ───────────────────────────────────────

function ScheduleCalendar({
  posts,
  onPick,
}: {
  posts: Array<{ id: string; content: string; platform?: string; status: string; scheduled_at: string | null }>;
  onPick: (postId: string) => void;
}) {
  const [view, setView] = useState<'list' | 'month'>('list');
  const [cursor, setCursor] = useState(() => new Date());
  const year = cursor.getFullYear();
  const month = cursor.getMonth();
  const firstDay = new Date(year, month, 1);
  const startWeekday = firstDay.getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();

  const byDay = new Map<number, Array<{ id: string; content: string; status: string }>>();
  for (const p of posts) {
    if (!p.scheduled_at) continue;
    const d = new Date(p.scheduled_at);
    if (d.getFullYear() === year && d.getMonth() === month) {
      const list = byDay.get(d.getDate()) ?? [];
      list.push(p);
      byDay.set(d.getDate(), list);
    }
  }

  const cells: Array<number | null> = [];
  for (let i = 0; i < startWeekday; i += 1) cells.push(null);
  for (let d = 1; d <= daysInMonth; d += 1) cells.push(d);

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <Button size="sm" variant={view === 'list' ? 'default' : 'outline'} onClick={() => setView('list')}>
          列表
        </Button>
        <Button size="sm" variant={view === 'month' ? 'default' : 'outline'} onClick={() => setView('month')}>
          月历
        </Button>
        {view === 'month' && (
          <>
            <Button size="sm" variant="ghost" onClick={() => setCursor(new Date(year, month - 1, 1))}>
              ←
            </Button>
            <span className="text-sm font-medium">{year} 年 {month + 1} 月</span>
            <Button size="sm" variant="ghost" onClick={() => setCursor(new Date(year, month + 1, 1))}>
              →
            </Button>
          </>
        )}
      </div>
      {view === 'month' && (
        <div className="rounded-xl border border-border bg-card p-3">
          <div className="grid grid-cols-7 gap-1 text-center text-[10px] text-muted-foreground">
            {['日', '一', '二', '三', '四', '五', '六'].map((w) => <div key={w}>{w}</div>)}
          </div>
          <div className="mt-1 grid grid-cols-7 gap-1">
            {cells.map((d, i) => (
              <div
                key={i}
                className={`min-h-16 rounded-lg border p-1 text-left text-[10px] ${
                  d ? 'border-border bg-background' : 'border-transparent'
                }`}
              >
                {d && (
                  <>
                    <div className="text-muted-foreground">{d}</div>
                    {(byDay.get(d) ?? []).slice(0, 2).map((p) => (
                      <button
                        key={p.id}
                        onClick={() => onPick(p.id)}
                        className="mt-0.5 block w-full truncate rounded bg-emerald-100 px-1 py-0.5 text-[9px] text-emerald-800 hover:bg-emerald-200"
                        title={p.content}
                      >
                        {p.content.slice(0, 12)}
                      </button>
                    ))}
                    {(byDay.get(d)?.length ?? 0) > 2 && (
                      <div className="text-[9px] text-muted-foreground">+{byDay.get(d)!.length - 2} 更多</div>
                    )}
                  </>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
      {view === 'list' && <p className="text-xs text-muted-foreground">列表视图见上方「排期与发布」主区。</p>}
    </div>
  );
}
