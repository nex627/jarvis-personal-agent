/**
 * 增长总览 `/growth` —— 按原型 `growthHomePage()` 落（docs/140）
 *
 * 版式：4 张 KPI 卡（四列一行）→ 3 张渠道卡 → 左（增长漏斗 / 今天要推进）
 *       + 右（数据接入 / 本周重点 / 网站健康）。
 *
 * 与原型的三处差异是**故意的**，理由写在 docs/140 §4：
 *   - 「营销线索」→「待跟进回复」：社媒 insights 与官网表单留资两张表都不存在；
 *   - 「渠道联动」三行转换数 →「数据接入」状态：没有来源标记贯穿到 CRM，转换数永远是 0；
 *   - 「本周重点」四条写死的运营事项 → 按真实待办生成的动态清单。
 */
import { useNavigate } from 'react-router-dom';
import type { LucideIcon } from 'lucide-react';
import {
  AlertTriangle,
  ArrowRight,
  Circle,
  CircleCheck,
  Globe,
  Mail,
  Megaphone,
  Search,
  Send,
  ShieldCheck,
  Users,
} from 'lucide-react';
import { CARD, EmptyHint, PageBody, Panel, Stat, StatGrid } from '@/components/biz/ui';
import { Button } from '@/components/ui/button';
import { formatInt, formatPercent } from '@/components/website/shared';
import { fmtNum, pct, useGrowthData } from './growth-data';

/** 渠道卡图标底色：与 biz/ui 的 StatTone 同源（不写 hex，跟主题走） */
const CHIP = {
  navy: 'bg-brand-100 text-brand-600',
  green: 'bg-success-bg text-success',
  bronze: 'bg-accent text-accent-foreground',
} as const;

function ChannelCard({
  icon: Icon,
  tone,
  title,
  desc,
  metrics,
  onClick,
}: {
  icon: LucideIcon;
  tone: keyof typeof CHIP;
  title: string;
  desc: string;
  metrics: Array<{ label: string; value: string }>;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`${CARD} group flex flex-col items-start p-4 text-left transition hover:-translate-y-0.5 hover:bg-secondary/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring`}
    >
      <span className={`mb-2 grid size-9 place-items-center rounded-lg ${CHIP[tone]}`}>
        <Icon className="size-4" />
      </span>
      <span className="flex items-center gap-1 text-sm font-semibold text-foreground">
        {title}
        <ArrowRight className="size-3.5 text-muted-foreground opacity-0 transition group-hover:opacity-100" />
      </span>
      <p className="mt-1 min-h-10 text-xs leading-5 text-muted-foreground">{desc}</p>
      <div className="mt-3 flex w-full gap-5 border-t border-border/60 pt-3">
        {metrics.map((m) => (
          <div key={m.label} className="min-w-0">
            <b className="block truncate text-base font-semibold tabular-nums text-foreground">
              {m.value}
            </b>
            <span className="text-[11px] text-muted-foreground">{m.label}</span>
          </div>
        ))}
      </div>
    </button>
  );
}

/** 漏斗一格（原型 `.funnel-step`：label / value / amount） */
function FunnelStep({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <div className="rounded-lg border border-border/60 bg-secondary/40 px-3 py-2">
      <div className="truncate text-[11px] text-muted-foreground">{label}</div>
      <div className="mt-0.5 text-lg font-semibold tabular-nums text-foreground">{value}</div>
      <div className="mt-0.5 truncate text-[11px] text-bronze-600">{note}</div>
    </div>
  );
}

/** 右栏「数据接入」一行 */
function AccessRow({
  label,
  ok,
  detail,
}: {
  label: string;
  ok: boolean | null;
  detail: string;
}) {
  return (
    <li className="flex items-start justify-between gap-3 border-b border-border/50 py-2 last:border-b-0">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className="flex min-w-0 items-center gap-1.5 text-right">
        <span
          aria-hidden
          className={`size-1.5 shrink-0 rounded-full ${
            ok == null ? 'bg-muted-foreground/40' : ok ? 'bg-success' : 'bg-warning'
          }`}
        />
        <span className="truncate text-xs text-foreground">{detail}</span>
      </span>
    </li>
  );
}

export function GrowthOverviewPage() {
  const navigate = useNavigate();
  const { mail, social, site, loading } = useGrowthData();
  const kpis = site.kpis;
  const busy = loading;

  const impressions = kpis?.impressions_28d ?? null;
  const clicks = kpis?.clicks_28d ?? null;

  /** 漏斗是否有内容：两个渠道任一有量才画，否则给空态（不展示一排 0） */
  const hasFunnel = (impressions ?? 0) > 0 || (clicks ?? 0) > 0 || mail.sent > 0;

  const siteWarn = site.alerts.filter((a) => a.level === 'warn').length + (kpis?.gaps ?? 0);

  /** 今天要推进：全部来自真实数据，没有就不出现 */
  const todos: Array<{
    key: string;
    icon: LucideIcon;
    title: string;
    sub: string;
    to: string;
    tag: string;
    danger?: boolean;
  }> = [];

  for (const c of mail.pending) {
    todos.push({
      key: `mail-${c.id}`,
      icon: Mail,
      title: c.name,
      sub: `邮件活动 · ${c.recipients} 位收件人${c.owner ? ` · ${c.owner}` : ''}`,
      to: '/email-business',
      tag: c.scheduledAt ? `计划 ${c.scheduledAt.slice(5, 16).replace('T', ' ')}` : '待审批',
    });
  }
  if (social.pending > 0) {
    todos.push({
      key: 'social-pending',
      icon: Megaphone,
      title: `${social.pending} 条社媒内容待审批`,
      sub: '审批通过后进入发布队列',
      to: '/social',
      tag: '待审批',
    });
  }
  if (mail.failed > 0) {
    todos.push({
      key: 'mail-failed',
      icon: AlertTriangle,
      title: `${mail.failed} 封邮件发送失败`,
      sub: '到邮件看板的「发送失败」筛选里逐条重试',
      to: '/email-business',
      tag: '待处理',
      danger: true,
    });
  }
  if (siteWarn > 0) {
    todos.push({
      key: 'site-warn',
      icon: Globe,
      title: `官网 ${siteWarn} 项待修（含关键词缺口）`,
      sub: site.alerts.find((a) => a.level === 'warn')?.text ?? '到技术体检查看明细',
      to: '/website',
      tag: '待修复',
      danger: true,
    });
  }

  /** 本周重点：每条 = 一个真实待办计数，0 条打勾 */
  const focus = [
    { label: '审批待发送的邮件活动', count: mail.pendingApproval, to: '/email-business' },
    { label: '审批待发布的社媒内容', count: social.pending, to: '/social' },
    { label: '处理发布失败的内容', count: mail.failed + social.failed, to: '/email-business' },
    { label: '修复官网高优先级问题', count: siteWarn, to: '/website' },
  ];

  const health = kpis?.health_score ?? null;
  const gsc = site.profile?.gsc_status ?? null;
  const ga4 = site.profile?.ga4_status ?? null;
  const connectLabel = (v: string | null) =>
    v === 'connected' ? '已连接' : v === 'imported' ? '已导入' : v ? v : '未接入';

  return (
    <PageBody>
      {/* ── 4 张 KPI 卡 ── */}
      <StatGrid>
        <Stat
          icon={Send}
          tone="navy"
          label="邮件触达"
          value={busy ? '—' : fmtNum(mail.sent)}
          meta={
            mail.available
              ? `打开 ${fmtNum(mail.opened)} 次 · 打开率 ${pct(mail.opened, mail.sent)}（按已发送计）`
              : '邮件接口不可用'
          }
          onClick={() => navigate('/email-business')}
        />
        <Stat
          icon={Users}
          tone="green"
          label="社媒粉丝"
          value={busy ? '—' : social.followers == null ? '—' : fmtNum(social.followers)}
          meta={
            social.accounts === 0
              ? '尚未绑定社媒账号'
              : social.followers == null
                ? `${social.accounts} 个账号 · 未填粉丝数`
                : `${social.accounts} 个账号已连接${
                    social.followersFilled < social.accounts
                      ? ` · ${social.accounts - social.followersFilled} 个未填`
                      : ''
                  }`
          }
          onClick={() => navigate('/social')}
        />
        <Stat
          icon={Search}
          tone="bronze"
          label="搜索曝光（28 天）"
          value={busy ? '—' : formatInt(impressions)}
          meta={
            clicks == null
              ? 'GSC 未接入，曝光与点击暂缺'
              : `${formatInt(clicks)} 次点击 · CTR ${formatPercent(kpis?.avg_ctr)}`
          }
          onClick={() => navigate('/website')}
        />
        <Stat
          icon={Mail}
          tone="amber"
          label="待跟进回复"
          value={busy ? '—' : fmtNum(mail.replied)}
          meta={
            mail.failed > 0
              ? `${mail.failed} 封发送失败 · ${mail.pendingApproval} 个活动待审批`
              : `${mail.pendingApproval} 个活动待审批 · 留资口径待接`
          }
          onClick={() => navigate('/email-business')}
        />
      </StatGrid>

      {/* ── 3 张渠道卡 ── */}
      <section className="grid gap-3 md:grid-cols-3">
        <ChannelCard
          icon={Mail}
          tone="navy"
          title="邮件营销"
          desc="按市场分组触达，跟踪打开、点击和回复，把高意向回复直接转成商机和任务。"
          metrics={[
            { label: '进行中活动', value: busy ? '—' : fmtNum(mail.active) },
            { label: '累计回复', value: busy ? '—' : fmtNum(mail.replied) },
            { label: '打开率', value: busy ? '—' : pct(mail.opened, mail.sent) },
          ]}
          onClick={() => navigate('/email-business')}
        />
        <ChannelCard
          icon={Megaphone}
          tone="green"
          title="社媒运营"
          desc="多个平台统一排期，审批通过后发布；账号与内容状态都在社媒页闭环。"
          metrics={[
            { label: '已发布', value: busy ? '—' : fmtNum(social.published) },
            { label: '待审批', value: busy ? '—' : fmtNum(social.pending) },
            // 第三格用「排队中」而不是「粉丝合计」：粉丝已经在上面 KPI 卡里，
            // 这里给"已发 / 待批 / 待发"三态，读者一眼能看出内容管线堵在哪。
            { label: '排队中', value: busy ? '—' : fmtNum(social.queued) },
          ]}
          onClick={() => navigate('/social')}
        />
        <ChannelCard
          icon={Globe}
          tone="bronze"
          title="独立站增长"
          desc="用关键词、内容流水线和 GEO 体检，把官网变成可持续的询盘入口。"
          metrics={[
            { label: 'Top 10 关键词', value: busy ? '—' : formatInt(kpis?.keywords_top10) },
            { label: '在线内容', value: busy ? '—' : formatInt(kpis?.published_pages) },
            { label: '健康分', value: busy ? '—' : health == null ? '未体检' : String(health) },
          ]}
          onClick={() => navigate('/website')}
        />
      </section>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_360px]">
        {/* ── 左栏 ── */}
        <div className="flex min-w-0 flex-col gap-4">
          <Panel
            title="增长漏斗"
            subtitle="从被搜到被回应：每段转化只在同一渠道内计算，不跨渠道拼比率"
            action={
              <span className="rounded-md bg-accent px-2 py-0.5 text-[11px] font-medium text-accent-foreground">
                管理口径
              </span>
            }
          >
            {!hasFunnel ? (
              <EmptyHint
                title={busy ? '正在加载…' : '本月还没有触达数据'}
                hint="绑定发件邮箱、接入 Search Console 之后，曝光 → 点击 → 触达 → 打开 → 回复会出现在这里。"
              />
            ) : (
              <div className="px-5 pb-5">
                <div className="grid grid-cols-2 gap-2 md:grid-cols-5">
                  <FunnelStep
                    label="搜索曝光"
                    value={formatInt(impressions)}
                    note="28 天 · Search Console"
                  />
                  <FunnelStep
                    label="搜索点击"
                    value={formatInt(clicks)}
                    note={`CTR ${formatPercent(kpis?.avg_ctr)}`}
                  />
                  <FunnelStep label="邮件触达" value={fmtNum(mail.sent)} note="已发送累计" />
                  <FunnelStep
                    label="邮件打开"
                    value={fmtNum(mail.opened)}
                    note={`打开率 ${pct(mail.opened, mail.sent)}`}
                  />
                  <FunnelStep
                    label="邮件回复"
                    value={fmtNum(mail.replied)}
                    note={`回复率 ${pct(mail.replied, mail.sent)}`}
                  />
                </div>
                <p className="mt-3 text-xs leading-5 text-muted-foreground">
                  线索与商机归 CRM 管理，营销侧统计到「回复」为止；留资（社媒 leads / 官网表单）尚未回传，
                  因此没有「新增线索」这一环。
                </p>
              </div>
            )}
          </Panel>

          <Panel
            title="今天要推进"
            subtitle="营销动作与审批"
            action={
              <span
                className={`rounded-md px-2 py-0.5 text-[11px] font-medium ${
                  todos.length ? 'bg-warning-bg text-warning' : 'bg-success-bg text-success'
                }`}
              >
                {todos.length ? `${todos.length} 项待处理` : '已清空'}
              </span>
            }
          >
            {todos.length === 0 ? (
              <EmptyHint
                title={busy ? '正在加载…' : '今天没有待办'}
                hint="没有待审批的活动、没有失败的发送、官网也没有告警。"
              />
            ) : (
              <ul className="px-2 pb-2">
                {todos.map((t) => {
                  const Icon = t.icon;
                  return (
                    <li key={t.key}>
                      <button
                        type="button"
                        onClick={() => navigate(t.to)}
                        className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left transition hover:bg-secondary"
                      >
                        <span
                          className={`grid size-8 shrink-0 place-items-center rounded-lg ${
                            t.danger ? 'bg-error-bg text-error' : 'bg-accent text-accent-foreground'
                          }`}
                        >
                          <Icon className="size-4" />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-medium text-foreground">
                            {t.title}
                          </span>
                          <span className="block truncate text-xs text-muted-foreground">
                            {t.sub}
                          </span>
                        </span>
                        <span className="shrink-0 text-xs text-muted-foreground">{t.tag}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </Panel>
        </div>

        {/* ── 右栏 ── */}
        <div className="flex min-w-0 flex-col gap-4">
          <Panel title="数据接入" subtitle="指标为 0 时，先看这里哪条链路没接上">
            <ul className="px-5 pb-3">
              <AccessRow
                label="邮件追踪域名"
                ok={mail.available ? mail.trackingOn : null}
                detail={mail.available ? mail.trackingDetail : '接口不可用'}
              />
              <AccessRow
                label="社媒账号"
                ok={social.accounts > 0}
                detail={social.accounts > 0 ? `${social.accounts} 个账号` : '未绑定'}
              />
              <AccessRow label="官网 Search Console" ok={gsc === 'connected'} detail={connectLabel(gsc)} />
              <AccessRow label="官网 GA4" ok={ga4 === 'connected'} detail={connectLabel(ga4)} />
            </ul>
            <div className="mx-5 mb-4 rounded-lg bg-secondary/60 px-3 py-2 text-xs leading-5 text-muted-foreground">
              所有线索最终回到客户 360，营销只负责触达和识别意向。
            </div>
            <div className="px-5 pb-4">
              <Button
                variant="outline"
                size="sm"
                className="w-full gap-1.5"
                onClick={() => navigate('/crm/opportunities')}
              >
                查看商机管道
                <ArrowRight className="size-3.5" />
              </Button>
            </div>
          </Panel>

          <Panel title="本周重点" subtitle="按真实待办生成，清零即打勾">
            <ul className="px-5 pb-4">
              {focus.map((f) => (
                <li key={f.label}>
                  <button
                    type="button"
                    onClick={() => navigate(f.to)}
                    className="flex w-full items-center gap-2.5 rounded-md py-1.5 text-left text-xs transition hover:text-foreground"
                  >
                    {f.count > 0 ? (
                      <Circle className="size-3.5 shrink-0 text-bronze-600" />
                    ) : (
                      <CircleCheck className="size-3.5 shrink-0 text-success" />
                    )}
                    <span
                      className={`min-w-0 flex-1 truncate ${
                        f.count > 0 ? 'text-foreground' : 'text-muted-foreground line-through'
                      }`}
                    >
                      {f.label}
                    </span>
                    <span className="shrink-0 tabular-nums text-muted-foreground">
                      {f.count > 0 ? f.count : ''}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </Panel>

          <Panel title="网站健康" subtitle="技术、内容与 GEO 综合评分">
            <div className="flex flex-col items-center px-5 pb-4">
              <div
                className="relative grid size-24 place-items-center rounded-full"
                style={{
                  background:
                    health == null
                      ? 'var(--secondary)'
                      : `conic-gradient(var(--success) 0 ${health}%, var(--secondary) ${health}% 100%)`,
                }}
              >
                <div className="absolute inset-[10px] grid place-items-center rounded-full bg-card">
                  <b className="text-xl tabular-nums text-foreground">
                    {health == null ? '—' : health}
                  </b>
                </div>
              </div>
              <p className="mt-3 text-center text-xs leading-5 text-muted-foreground">
                {health == null
                  ? '尚未体检：接入 Search Console 后跑一次技术体检即可出分。'
                  : `健康分 ${health} / 100 · ${formatInt(kpis?.published_pages)} 篇内容在线`}
              </p>
              <Button
                variant="outline"
                size="sm"
                className="mt-3 w-full gap-1.5"
                onClick={() => navigate('/website')}
              >
                <ShieldCheck className="size-3.5" />
                查看体检报告
              </Button>
            </div>
          </Panel>
        </div>
      </div>
    </PageBody>
  );
}
