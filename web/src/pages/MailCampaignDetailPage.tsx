// 邮件活动详情（docs/145 §2.1：原型 emailCampaignDetailPage 的落点）。
//
// 版式对齐原型：hero + 4 KPI + 4 页签（概览 / 数据报告 / 收件人 / 审批与记录）
// + 左「邮件内容 / 活动设置」+ 右「发送前检查 / 审批状态 / 活动记录」。
//
// 数据红线：后端活动卡只有 name / rule / schedule / status / sent / opened /
// replyRate / recipientTotal / pendingCount / suppressedCount / createdBy。
// 原型里的 subject / body / template / 逐位收件人 / 送达数 / 点击数 / 审批轨迹
// 都没有模型 —— 一律空态并说明，不拿样例文字填。审批动作走真接口，不造按钮。
import { useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { toast } from 'sonner';
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  CheckCircle2,
  FileText,
  Info,
  Loader2,
  Mail,
  Play,
  ShieldCheck,
  Target,
  Users,
} from 'lucide-react';

import { PageShell } from '../components/layout/PageShell';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { api } from '../api/client';
import {
  loadMailBoardFromApi,
  MAIL_CAMPAIGNS,
  type MailCampaignCard,
} from '../services/email-business';

type TabKey = 'overview' | 'report' | 'recipients' | 'approval';

const TABS: Array<{ key: TabKey; label: string; icon: typeof FileText }> = [
  { key: 'overview', label: '概览', icon: FileText },
  { key: 'report', label: '数据报告', icon: Target },
  { key: 'recipients', label: '收件人', icon: Users },
  { key: 'approval', label: '审批与记录', icon: ShieldCheck },
];

const toneOf = (status: string) => {
  if (status === 'completed') return 'bg-emerald-100 text-emerald-700';
  if (status === 'canceled' || status === 'paused')
    return 'bg-muted text-muted-foreground';
  if (status === 'pending_approval') return 'bg-amber-100 text-amber-700';
  return 'bg-sky-100 text-sky-700';
};

export function MailCampaignDetailPage() {
  const { id = '' } = useParams();
  const [campaign, setCampaign] = useState<MailCampaignCard | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<TabKey>('overview');
  const [acting, setActing] = useState(false);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError(null);
    loadMailBoardFromApi()
      .then(() => {
        if (!alive) return;
        setCampaign(MAIL_CAMPAIGNS.find((c) => c.id === id) ?? null);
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

  // 审批动作只有后端真有的那一个，失败显示后端原话
  const approve = async () => {
    if (!campaign || acting) return;
    setActing(true);
    try {
      const res = await api.post<{ queued_recipients?: number }>(
        `/api/business/mail/campaigns/${campaign.id}/approve`,
      );
      const detail =
        typeof res?.queued_recipients === 'number'
          ? `（${res.queued_recipients} 位收件人入队）`
          : '';
      toast.success(`活动已通过并排队${detail}`);
      setCampaign({ ...campaign, status: 'approved', statusLabel: '运行中' });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setActing(false);
    }
  };

  const checks = useMemo(() => {
    if (!campaign) return [];
    const approved = !['draft', 'pending_approval'].includes(campaign.status);
    return [
      { label: '活动名称与规则已填写', done: Boolean(campaign.name && campaign.rule) },
      { label: '有有效收件人', done: campaign.recipientTotal > 0 },
      { label: '销售负责人审批', done: approved },
      { label: '发送时间已确认', done: Boolean(campaign.schedule) },
    ];
  }, [campaign]);

  if (loading) {
    return (
      <div className="flex justify-center py-20" role="status">
        <Loader2 className="size-5 animate-spin text-primary" />
      </div>
    );
  }
  if (error) {
    return (
      <PageShell title="邮件活动" subtitle="读取失败">
        <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">
          <p>{error}</p>
        </div>
      </PageShell>
    );
  }
  if (!campaign) {
    return (
      <PageShell title="邮件活动" subtitle="没有找到这个活动">
        <div className="rounded-xl border border-dashed p-10 text-center text-sm text-muted-foreground">
          <p>没有找到这个邮件活动（{id}）。</p>
          <Button asChild variant="outline" size="sm" className="mt-4">
            <Link to="/email-business?tab=mail-campaigns">返回活动列表</Link>
          </Button>
        </div>
      </PageShell>
    );
  }

  const flow = [
    { label: '提交', done: true },
    {
      label: campaign.status === 'canceled' ? '已取消' : '审批',
      done: !['draft', 'pending_approval'].includes(campaign.status),
    },
    {
      label: '排期发送',
      done: ['approved', 'completed'].includes(campaign.status),
    },
  ];

  return (
    <div data-neo-phase3="mail-campaign-detail" className="min-h-full bg-background">
      <PageShell
        title={campaign.name}
        subtitle={`${campaign.id} · ${campaign.rule || '未设置规则'} · ${campaign.recipientTotal} 位收件人`}
        actions={
          <Button asChild variant="outline" size="sm">
            <Link to="/email-business?tab=mail-campaigns">
              <ArrowLeft className="mr-1.5 size-3.5" />
              返回活动
            </Link>
          </Button>
        }
      >
        {/* hero */}
        <section className="rounded-xl border border-border bg-card p-4">
          <div className="flex flex-wrap items-start gap-3">
            <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-amber-100 text-amber-700">
              <Mail className="size-5" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-[10px] font-semibold tracking-wider text-muted-foreground">
                EMAIL CAMPAIGN
              </div>
              <div className="mt-0.5 flex flex-wrap items-center gap-2">
                <h2 className="text-base font-semibold">{campaign.name}</h2>
                <Badge className={toneOf(campaign.status)}>
                  {campaign.statusLabel}
                </Badge>
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                {campaign.rule || '未设置分组规则'} · {campaign.schedule || '未设置节奏'}
              </p>
            </div>
            <Badge variant="outline" className="text-[11px] font-normal">
              {campaign.createdBy || '创建人未记录'} 创建
            </Badge>
          </div>
        </section>

        {/* 4 KPI：全部为真值；未配置追踪时打开数为 0，以 meta 说明 */}
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {[
            { label: '已发送', value: String(campaign.sent), note: `目标 ${campaign.recipientTotal} 人` },
            {
              label: '打开数',
              value: String(campaign.opened),
              note: campaign.opened > 0 ? '追踪像素回源' : '未配置追踪或尚无回源',
            },
            { label: '回复率', value: campaign.replyRate || '—', note: '后端口径' },
            {
              label: '收件人',
              value: String(campaign.recipientTotal),
              note: `待发 ${campaign.pendingCount} · 抑制 ${campaign.suppressedCount ?? '—'}`,
            },
          ].map((m) => (
            <div key={m.label} className="rounded-xl border border-border bg-card p-3.5">
              <div className="text-[11px] text-muted-foreground">{m.label}</div>
              <div className="mt-1 text-sm font-semibold">{m.value}</div>
              <div className="mt-0.5 text-[10px] text-muted-foreground">{m.note}</div>
            </div>
          ))}
        </div>

        <nav className="flex flex-wrap gap-1" role="tablist" aria-label="邮件活动详情">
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
                <h3 className="text-[13px] font-semibold">邮件内容</h3>
                <p className="mt-3 rounded-lg border border-dashed px-3 py-6 text-center text-[11px] leading-5 text-muted-foreground">
                  后端活动卡没有保存<b>主题与正文</b>字段，这里不显示原型里的示例邮件。
                  正文在「新建开发信活动」表单里填写，当前接口未回传。
                </p>
              </section>
              <section className="rounded-xl border border-border bg-card p-4">
                <h3 className="text-[13px] font-semibold">活动设置</h3>
                <div className="mt-3 grid gap-x-4 gap-y-2 text-[11px] sm:grid-cols-2">
                  {[
                    ['收件人分组', campaign.rule || '—'],
                    ['收件人数', `${campaign.recipientTotal} 人`],
                    ['发送节奏', campaign.schedule || '—'],
                    ['负责人', campaign.createdBy || '—'],
                    ['待发送', `${campaign.pendingCount}`],
                    ['已抑制', campaign.suppressedCount == null ? '—' : `${campaign.suppressedCount}`],
                  ].map(([k, v]) => (
                    <div key={k} className="flex justify-between gap-2 border-b border-border/60 pb-1.5">
                      <span className="text-muted-foreground">{k}</span>
                      <span className="text-right">{v}</span>
                    </div>
                  ))}
                </div>
              </section>
            </div>
            <div className="space-y-3">
              <section className="rounded-xl border border-border bg-card p-4">
                <div className="flex items-center gap-2">
                  <CheckCircle2 className="size-4 text-emerald-600" />
                  <h3 className="text-[13px] font-semibold">发送前检查</h3>
                </div>
                <div className="mt-3 space-y-2">
                  {checks.map((c) => (
                    <div key={c.label} className="flex items-center gap-2 text-[11px]">
                      <Check
                        className={`size-3.5 shrink-0 ${c.done ? 'text-emerald-600' : 'text-muted-foreground/50'}`}
                      />
                      <span className={c.done ? '' : 'text-muted-foreground'}>{c.label}</span>
                    </div>
                  ))}
                </div>
              </section>
              <section className="rounded-xl border border-border bg-card p-4">
                <div className="flex items-center gap-2">
                  <ShieldCheck className="size-4 text-sky-600" />
                  <h3 className="text-[13px] font-semibold">审批状态</h3>
                </div>
                <div className="mt-3 flex flex-wrap items-center gap-1.5">
                  {flow.map((s, i) => (
                    <span key={s.label} className="flex items-center gap-1.5">
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] ${
                          s.done
                            ? 'bg-emerald-100 text-emerald-700'
                            : 'bg-muted text-muted-foreground'
                        }`}
                      >
                        {s.label}
                      </span>
                      {i < flow.length - 1 && <span className="text-muted-foreground">→</span>}
                    </span>
                  ))}
                </div>
                <div className="mt-3 space-y-1.5 text-[11px]">
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">当前状态</span>
                    <span>{campaign.statusLabel}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">审批人 / 意见</span>
                    <span>未建模 —</span>
                  </div>
                </div>
              </section>
              <section className="rounded-xl border border-border bg-card p-4">
                <div className="flex items-center gap-2">
                  <FileText className="size-4 text-amber-600" />
                  <h3 className="text-[13px] font-semibold">活动记录</h3>
                </div>
                <p className="mt-3 rounded-lg border border-dashed px-3 py-4 text-center text-[11px] text-muted-foreground">
                  后端只存当前状态，不存逐步轨迹。不编造审批时间线。
                </p>
              </section>
            </div>
          </div>
        )}

        {tab === 'report' && (
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {[
                ['已发送', campaign.sent, `目标 ${campaign.recipientTotal}`],
                ['送达', null, '后端未提供送达数'],
                ['打开', campaign.opened, campaign.opened ? '像素回源' : '未配置追踪'],
                ['回复率', campaign.replyRate, '后端口径'],
              ].map(([label, value, note]) => (
                <div key={String(label)} className="rounded-xl border border-border bg-card p-3.5">
                  <div className="text-[11px] text-muted-foreground">{label}</div>
                  <div className="mt-1 text-lg font-semibold">{value ?? '—'}</div>
                  <div className="mt-0.5 text-[10px] text-muted-foreground">{note}</div>
                </div>
              ))}
            </div>
            <section className="rounded-xl border border-border bg-card p-4">
              <h3 className="text-[13px] font-semibold">转化漏斗</h3>
              <div className="mt-3 space-y-2">
                {[
                  ['送达', null, '后端未提供'],
                  ['打开', campaign.opened, '追踪像素回源'],
                  ['点击', null, '后端未提供'],
                  ['回复率', campaign.replyRate, '后端口径'],
                ].map(([label, value, note]) => (
                  <div key={String(label)} className="flex items-center justify-between border-b border-border/60 pb-2 text-[11px]">
                    <span>{label}</span>
                    <span className="text-muted-foreground">
                      {value ?? '—'} · {note}
                    </span>
                  </div>
                ))}
              </div>
              {campaign.sent === 0 && (
                <div className="mt-3 flex gap-2 rounded-lg bg-sky-50 p-3 text-[11px] text-sky-900">
                  <Info className="mt-0.5 size-3.5 shrink-0" />
                  活动尚未发送，发送后这里才会回填打开与回复数据。
                </div>
              )}
            </section>
          </div>
        )}

        {tab === 'recipients' && (
          <section className="rounded-xl border border-border bg-card p-4">
            <h3 className="text-[13px] font-semibold">收件人</h3>
            <div className="mt-3 grid grid-cols-3 gap-3">
              {[
                ['收件人数', campaign.recipientTotal],
                ['待发送', campaign.pendingCount],
                ['已抑制', campaign.suppressedCount ?? '—'],
              ].map(([k, v]) => (
                <div key={String(k)} className="rounded-lg border border-border p-3 text-center">
                  <div className="text-[10px] text-muted-foreground">{k}</div>
                  <div className="mt-1 text-base font-semibold">{v}</div>
                </div>
              ))}
            </div>
            <p className="mt-4 rounded-lg border border-dashed px-3 py-8 text-center text-[11px] leading-5 text-muted-foreground">
              原型这里逐位列出收件人、发送状态与最近互动。后端活动卡只回<b>汇总人数</b>，
              没有逐人明细接口，所以不编造收件人名单。要补齐需后端开放 recipients 明细。
            </p>
          </section>
        )}

        {tab === 'approval' && (
          <div className="grid gap-3 lg:grid-cols-2">
            <section className="rounded-xl border border-border bg-card p-4">
              <h3 className="text-[13px] font-semibold">审批流程</h3>
              <p className="mt-1 text-[11px] text-muted-foreground">
                邮件活动需审批后才能排期（审批人不能与创建人相同，后端强制回避）
              </p>
              <div className="mt-4 flex flex-wrap items-center gap-1.5">
                {flow.map((s, i) => (
                  <span key={s.label} className="flex items-center gap-1.5">
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] ${
                        s.done
                          ? 'bg-emerald-100 text-emerald-700'
                          : 'bg-muted text-muted-foreground'
                      }`}
                    >
                      {s.label}
                    </span>
                    {i < flow.length - 1 && <span className="text-muted-foreground">→</span>}
                  </span>
                ))}
              </div>
              <div className="mt-4 space-y-1.5 text-[11px]">
                <div className="flex justify-between">
                  <span className="text-muted-foreground">创建人</span>
                  <span>{campaign.createdBy || '—'}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">审批人</span>
                  <span>未建模 —</span>
                </div>
              </div>
              {campaign.status === 'pending_approval' && (
                <div className="mt-4 flex justify-end gap-2">
                  <Button size="sm" disabled={acting} onClick={() => void approve()}>
                    <Play className="mr-1 size-3" />
                    通过并排队
                  </Button>
                </div>
              )}
              {campaign.status === 'draft' && (
                <p className="mt-4 flex gap-2 rounded-lg bg-amber-50 p-3 text-[11px] text-amber-900">
                  <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                  草稿需先在活动列表提交审批，这里不提供越级操作。
                </p>
              )}
            </section>
            <section className="rounded-xl border border-border bg-card p-4">
              <h3 className="text-[13px] font-semibold">操作记录</h3>
              <p className="mt-3 rounded-lg border border-dashed px-3 py-8 text-center text-[11px] text-muted-foreground">
                后端没有活动级别的操作轨迹表，只有当前状态。不编造「创建 → 提交 → 审批」的时间线。
              </p>
            </section>
          </div>
        )}
      </PageShell>
    </div>
  );
}
