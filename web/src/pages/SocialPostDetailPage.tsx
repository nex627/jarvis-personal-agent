// 社媒内容详情（docs/145 §2.1：原型 socialPostDetailPage 的落点）。
//
// 版式对齐原型：hero + 4 指标 + 4 页签（内容概览 / 平台版本 / 审批与发布 / 评论）
// + 左「发布文案」+ 右「数据表现 / 落地页」。
//
// 数据红线：后端 /api/business/social/posts 只有发布执行字段（content / status /
// scheduled_at / published_at / post_url / fail_reason）。原型的 variants（多平台版本）、
// approval 审批轨迹、comments 评论、metrics 曝光互动线索都没有对应模型 —— 这些地方
// 一律空态并说明缺什么，**不拿样例文字冒充**。有真值的字段照填。
import { useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  ExternalLink,
  FileText,
  Globe2,
  Info,
  Loader2,
  MessageSquare,
  Send,
  Sparkles,
} from 'lucide-react';

import { PageShell } from '../components/layout/PageShell';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import {
  fetchSocialAccounts,
  fetchSocialPosts,
  type PostStatus,
  type SocialPost,
} from '../services/social-business';

type TabKey = 'overview' | 'variants' | 'approval' | 'comments';

const TABS: Array<{ key: TabKey; label: string; icon: typeof FileText }> = [
  { key: 'overview', label: '内容概览', icon: FileText },
  { key: 'variants', label: '平台版本', icon: Globe2 },
  { key: 'approval', label: '审批与发布', icon: Send },
  { key: 'comments', label: '评论', icon: MessageSquare },
];

const STATUS_LABEL: Record<PostStatus, string> = {
  draft: '草稿',
  pending_approval: '待审批',
  approved: '已通过',
  queued: '已排期',
  published: '已发布',
  failed: '发布失败',
  canceled: '已取消',
  awaiting_manual: '待人工发布',
  browser_session_expired: '浏览器会话过期',
};

const formatTs = (iso?: string | null) => {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(d);
};

/** 与列表页同一套状态配色，避免两个页面对同一状态显示不同颜色 */
const toneOf = (s: PostStatus) => {
  if (s === 'published') return 'bg-emerald-100 text-emerald-700';
  if (s === 'failed' || s === 'browser_session_expired')
    return 'bg-red-100 text-red-700';
  if (s === 'pending_approval' || s === 'awaiting_manual')
    return 'bg-amber-100 text-amber-700';
  if (s === 'queued' || s === 'approved') return 'bg-sky-100 text-sky-700';
  if (s === 'canceled') return 'bg-muted text-muted-foreground';
  return 'bg-muted text-muted-foreground';
};

export function SocialPostDetailPage() {
  const { id = '' } = useParams();
  const [post, setPost] = useState<SocialPost | null>(null);
  const [accountName, setAccountName] = useState('—');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<TabKey>('overview');

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError(null);
    Promise.all([fetchSocialPosts(), fetchSocialAccounts()])
      .then(([posts, accounts]) => {
        if (!alive) return;
        const found = posts.find((p) => p.id === id) ?? null;
        setPost(found);
        const acc = accounts.find((a) => a.id === found?.account_id);
        setAccountName(acc ? `${acc.platform} · ${acc.display_name}` : '—');
      })
      .catch((e: unknown) => {
        if (alive) setError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [id]);

  const title = useMemo(() => {
    const first = (post?.content || '').split('\n')[0].trim();
    return first.length > 60 ? `${first.slice(0, 60)}…` : first || '未命名内容';
  }, [post]);

  if (loading) {
    return (
      <div className="flex justify-center py-20" role="status">
        <Loader2 className="size-5 animate-spin text-primary" />
      </div>
    );
  }

  if (error) {
    return (
      <PageShell title="社媒内容" subtitle="读取失败">
        <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">
          <p>{error}</p>
          <Button variant="outline" size="sm" className="mt-3" onClick={() => window.location.reload()}>
            重试
          </Button>
        </div>
      </PageShell>
    );
  }

  if (!post) {
    return (
      <PageShell title="社媒内容" subtitle="没有找到这条内容">
        <div className="rounded-xl border border-dashed p-10 text-center text-sm text-muted-foreground">
          <p>没有找到这条社媒内容（{id}）。</p>
          <p className="mt-1 text-xs">它可能已被删除，或不在当前账号可见范围内。</p>
          <Button asChild variant="outline" size="sm" className="mt-4">
            <Link to="/social">返回社媒运营</Link>
          </Button>
        </div>
      </PageShell>
    );
  }

  const flow: Array<{ label: string; done: boolean }> = [
    { label: '草稿', done: true },
    { label: '审批', done: post.status !== 'draft' },
    {
      label: '排期',
      done: ['queued', 'published', 'awaiting_manual'].includes(post.status),
    },
    { label: '发布', done: post.status === 'published' },
  ];

  return (
    <div data-neo-phase3="social-detail" className="min-h-full bg-background">
      <PageShell
        title={title}
        subtitle={`${post.id} · ${accountName} · ${STATUS_LABEL[post.status] || post.status}`}
        actions={
          <Button asChild variant="outline" size="sm">
            <Link to="/social">
              <ArrowLeft className="mr-1.5 size-3.5" />
              返回社媒运营
            </Link>
          </Button>
        }
      >
        {/* hero：原型 entity-hero */}
        <section className="rounded-xl border border-border bg-card p-4">
          <div className="flex flex-wrap items-start gap-3">
            <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-violet-100 text-violet-700">
              <Sparkles className="size-5" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-[10px] font-semibold tracking-wider text-muted-foreground">
                SOCIAL POST
              </div>
              <div className="mt-0.5 flex flex-wrap items-center gap-2">
                <h2 className="text-base font-semibold">{title}</h2>
                <Badge className={toneOf(post.status)}>
                  {STATUS_LABEL[post.status] || post.status}
                </Badge>
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                {formatTs(post.scheduled_at)} · {post.language || '未标语言'} ·{' '}
                {post.target_market || '未标目标市场'}
              </p>
            </div>
            <Badge variant="outline" className="text-[11px] font-normal">
              {accountName}
            </Badge>
          </div>
        </section>

        {/* 4 指标：取真值，缺的用 — */}
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {[
            { label: '状态', value: STATUS_LABEL[post.status] || post.status, note: '当前发布状态' },
            { label: '平台账号', value: accountName, note: '发布目标账号' },
            { label: '计划发布', value: formatTs(post.scheduled_at), note: '排期时间' },
            { label: '实际发布', value: formatTs(post.published_at), note: post.post_url ? '已有外链' : '无外链' },
          ].map((m) => (
            <div key={m.label} className="rounded-xl border border-border bg-card p-3.5">
              <div className="text-[11px] text-muted-foreground">{m.label}</div>
              <div className="mt-1 truncate text-sm font-semibold" title={m.value}>
                {m.value}
              </div>
              <div className="mt-0.5 text-[10px] text-muted-foreground">{m.note}</div>
            </div>
          ))}
        </div>

        {post.status === 'failed' && post.fail_reason && (
          <div className="flex gap-2 rounded-xl border border-rose-200 bg-rose-50 p-4 text-xs text-rose-900">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" />
            <div>
              <b>发布失败</b>
              <p className="mt-1">{post.fail_reason}</p>
            </div>
          </div>
        )}

        {/* 页签：原型 tabbar */}
        <nav className="flex flex-wrap gap-1" role="tablist" aria-label="社媒内容详情">
          {TABS.map(({ key, label, icon: Icon }) => (
            <button
              key={key}
              role="tab"
              aria-selected={tab === key}
              onClick={() => setTab(key)}
              className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs transition-colors ${
                tab === key
                  ? 'bg-primary text-primary-foreground'
                  : 'text-muted-foreground hover:bg-muted'
              }`}
            >
              <Icon className="size-3.5" />
              {label}
            </button>
          ))}
        </nav>

        {tab === 'overview' && (
          <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
            <div className="space-y-3">
              <section className="rounded-xl border border-border bg-card p-4">
                <div className="flex items-center justify-between">
                  <h3 className="text-[13px] font-semibold">发布文案</h3>
                  <span className="text-[11px] text-muted-foreground">
                    {post.hashtags || '无话题标签'}
                  </span>
                </div>
                <p className="mt-3 whitespace-pre-wrap text-[13px] leading-6">
                  {post.content || '（正文为空）'}
                </p>
              </section>
              {post.source_note && (
                <section className="rounded-xl border border-border bg-card p-4">
                  <h3 className="text-[13px] font-semibold">来源与备注</h3>
                  <p className="mt-2 whitespace-pre-wrap text-xs leading-5 text-muted-foreground">
                    {post.source_note}
                  </p>
                </section>
              )}
            </div>
            <div className="space-y-3">
              <section className="rounded-xl border border-border bg-card p-4">
                <div className="flex items-center gap-2">
                  <Sparkles className="size-4 text-violet-600" />
                  <h3 className="text-[13px] font-semibold">数据表现</h3>
                </div>
                <p className="mt-3 rounded-lg border border-dashed px-3 py-5 text-center text-[11px] leading-5 text-muted-foreground">
                  原型这里有曝光 / 互动率 / 点击 / 线索 —— 当前系统只接入 LinkedIn
                  <b>发布结果</b>，没有回传统计，所以不显示数字。要补齐需先申请组织页 analytics 权限。
                </p>
                <div className="mt-3 space-y-1.5 text-[11px]">
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">负责人</span>
                    <span>未建模 —</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">计划发布</span>
                    <span>{formatTs(post.scheduled_at)}</span>
                  </div>
                </div>
              </section>
              <section className="rounded-xl border border-border bg-card p-4">
                <div className="flex items-center gap-2">
                  <Globe2 className="size-4 text-sky-600" />
                  <h3 className="text-[13px] font-semibold">落地页 / 外链</h3>
                </div>
                {post.post_url ? (
                  <a
                    href={post.post_url}
                    target="_blank"
                    rel="noreferrer"
                    className="mt-3 flex items-center gap-1 break-all text-xs text-primary hover:underline"
                  >
                    {post.post_url}
                    <ExternalLink className="size-3 shrink-0" />
                  </a>
                ) : (
                  <p className="mt-3 text-[11px] text-muted-foreground">
                    未记录外链（发布后回填）
                  </p>
                )}
              </section>
            </div>
          </div>
        )}

        {tab === 'variants' && (
          <div className="space-y-3">
            <section className="rounded-xl border border-border bg-card p-4">
              <h3 className="text-[13px] font-semibold">平台版本</h3>
              <div className="mt-3 rounded-lg border border-border p-3">
                <div className="text-[11px] font-medium">{accountName}</div>
                <p className="mt-2 whitespace-pre-wrap text-xs leading-5">
                  {post.content || '（正文为空）'}
                </p>
              </div>
            </section>
            <div className="flex gap-2 rounded-xl border border-sky-200 bg-sky-50 p-3 text-[11px] text-sky-900">
              <Info className="mt-0.5 size-3.5 shrink-0" />
              原型支持按平台分别改文案；我们目前一条内容对应一个账号，没有多平台版本模型。
              没有第二个版本可显示，不造空版本。
            </div>
          </div>
        )}

        {tab === 'approval' && (
          <div className="grid gap-3 lg:grid-cols-2">
            <section className="rounded-xl border border-border bg-card p-4">
              <h3 className="text-[13px] font-semibold">审批与发布</h3>
              <p className="mt-1 text-[11px] text-muted-foreground">
                发布前由市场负责人审核（当前系统按状态机流转，审批人字段未建模）
              </p>
              <div className="mt-4 flex flex-wrap items-center gap-2">
                {flow.map((s, i) => (
                  <span key={s.label} className="flex items-center gap-2">
                    <span
                      className={`rounded-full px-2.5 py-1 text-[11px] ${
                        s.done
                          ? 'bg-emerald-100 text-emerald-700'
                          : 'bg-muted text-muted-foreground'
                      }`}
                    >
                      {s.label}
                    </span>
                    {i < flow.length - 1 && (
                      <span className="text-xs text-muted-foreground">→</span>
                    )}
                  </span>
                ))}
              </div>
              <div className="mt-4 space-y-1.5 text-[11px]">
                <div className="flex justify-between">
                  <span className="text-muted-foreground">审批人</span>
                  <span>未建模 —</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">发布时间</span>
                  <span>{formatTs(post.published_at)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">账号</span>
                  <span>{accountName}</span>
                </div>
              </div>
            </section>
            <section className="rounded-xl border border-border bg-card p-4">
              <h3 className="text-[13px] font-semibold">操作记录</h3>
              <p className="mt-3 rounded-lg border border-dashed px-3 py-5 text-center text-[11px] leading-5 text-muted-foreground">
                后端只保存当前状态与更新时间（{formatTs(post.updated_at)}），
                没有逐步的操作轨迹。不编造审批时间线。
              </p>
            </section>
          </div>
        )}

        {tab === 'comments' && (
          <section className="rounded-xl border border-border bg-card p-4">
            <h3 className="text-[13px] font-semibold">这条内容下的评论</h3>
            <div className="mt-3 rounded-lg border border-dashed px-4 py-10 text-center text-xs text-muted-foreground">
              <MessageSquare className="mx-auto size-5 opacity-50" />
              <p className="mt-2">还没有接入评论回传</p>
              <p className="mt-1 text-[11px]">
                原型这里会同步 LinkedIn / Facebook 评论并把询价转为线索。
                当前系统一期不拉评论，空态不代表「没有客户留言」。
              </p>
            </div>
          </section>
        )}
      </PageShell>
    </div>
  );
}
