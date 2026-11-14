// 概览页签：站点条 + 四个 KPI + 告警 + 诊断三栏 + 流水线 + 建站专家入口。
//
// 这一屏只回答四个问题：站是什么、效果如何、哪里有问题、下一步派什么活。
// 不做内容生产，也不展示任何凭空的 0——数据源缺失一律显示「未接入」。
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Bot,
  FileQuestion,
  Gauge,
  Globe2,
  KeyRound,
  Link2,
  Loader2,
  MousePointerClick,
  Search,
  Settings2,
  Sparkles,
  Target,
  TrendingUp,
} from 'lucide-react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { api } from '../../api/client';
import {
  CONNECTION_LABELS,
  EmptyHint,
  MetricCard,
  PLATFORM_LABELS,
  Panel,
  Pill,
  SITE_STATUS_LABELS,
  apiErrorMessage,
  citationMentioned,
  citationPromptText,
  citationTime,
  formatDateTime,
  formatInt,
  formatPercent,
  profileLanguages,
} from './shared';
import { buildSiteContext, dispatchToSiteExpert } from './dispatch';
import type { Diagnostics, DiagGap, WebsiteOverview, WebsiteTabKey } from './types';

const BASE = '/api/business/website';

/** 概览页签入参。 */
export interface OverviewTabProps {
  overview: WebsiteOverview | null;
  loading: boolean;
  onReload: () => Promise<void>;
  onNavigate: (tab: WebsiteTabKey) => void;
}

/** 流水线六态在概览里的展示顺序与配色。 */
const PIPELINE_STEPS: Array<{
  key: keyof WebsiteOverview['pipeline'];
  label: string;
  cls: string;
}> = [
  { key: 'backlog', label: '待立项', cls: 'bg-slate-100 text-slate-700' },
  { key: 'assigned', label: '已派活', cls: 'bg-sky-50 text-sky-700' },
  { key: 'drafting', label: '撰写中', cls: 'bg-violet-50 text-violet-700' },
  { key: 'review', label: '待审', cls: 'bg-amber-50 text-amber-700' },
  { key: 'approved', label: '已批准', cls: 'bg-emerald-50 text-emerald-700' },
  { key: 'published', label: '已上线', cls: 'bg-teal-50 text-teal-700' },
];

export function OverviewTab({ overview, loading, onReload, onNavigate }: OverviewTabProps) {
  const [diagnostics, setDiagnostics] = useState<Diagnostics | null>(null);
  const [diagLoading, setDiagLoading] = useState(true);
  const [creatingKey, setCreatingKey] = useState<string | null>(null);

  const loadDiagnostics = useCallback(async () => {
    setDiagLoading(true);
    try {
      setDiagnostics(await api.get<Diagnostics>(`${BASE}/diagnostics`));
    } catch {
      // 诊断失败不阻塞概览主体：三栏各自显示空态即可。
      setDiagnostics(null);
    } finally {
      setDiagLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadDiagnostics();
  }, [loadDiagnostics]);

  /** 派活上下文：站点盘子 + KPI + 缺口 + 临门一脚，专家拿到就能直接干活。 */
  const siteContext = useMemo(
    () =>
      buildSiteContext({
        profile: overview?.profile ?? null,
        kpis: overview?.kpis ?? null,
        gaps: diagnostics?.gaps ?? [],
        striking: diagnostics?.striking ?? [],
        pageCount: overview?.kpis.published_pages ?? null,
      }),
    [overview, diagnostics],
  );

  /** 从「有量无页」直接落一条 Brief，再让用户去流水线派活。 */
  const createBriefFromGap = async (gap: DiagGap) => {
    const key = gap.keyword_id ?? gap.keyword;
    setCreatingKey(key);
    try {
      await api.post(`${BASE}/briefs`, {
        keyword_id: gap.keyword_id ?? undefined,
        primary_keyword: gap.keyword,
        title: gap.keyword,
        intent: 'commercial',
      });
      toast.success(`已为「${gap.keyword}」生成 Brief`);
      await Promise.all([onReload(), loadDiagnostics()]);
    } catch (err) {
      toast.error(apiErrorMessage(err, '生成 Brief 失败'));
    } finally {
      setCreatingKey(null);
    }
  };

  if (loading && !overview) {
    return (
      <div className="flex items-center justify-center gap-2 rounded-xl border border-dashed py-16 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" />
        正在加载增长概览…
      </div>
    );
  }

  if (!overview) {
    return (
      <EmptyHint
        text="增长概览暂时取不到数据"
        hint="其他页签仍可使用；概览依赖 /overview 聚合，稍后点右上角「刷新」重试。"
      />
    );
  }

  const { kpis, profile, alerts, pipeline, recent_citations: citations } = overview;
  const hasSite = Boolean(profile && (profile.domain || profile.brand_name));
  const siteStatus = profile?.launch_status ?? 'planning';

  return (
    <div className="space-y-4">
      {/* 站点条 / 未建档引导 */}
      {hasSite && profile ? (
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 rounded-xl border bg-card px-4 py-3">
          <div className="flex min-w-0 items-center gap-2">
            <Globe2 className="size-4 shrink-0 text-muted-foreground" />
            <span className="truncate text-sm font-semibold">{profile.domain}</span>
            <Pill tone={siteStatus === 'live' ? 'good' : siteStatus === 'building' ? 'warn' : 'muted'}>
              {SITE_STATUS_LABELS[siteStatus] ?? siteStatus}
            </Pill>
          </div>
          <span className="text-xs text-muted-foreground">
            平台：{PLATFORM_LABELS[profile.platform ?? 'unknown'] ?? (profile.platform || '未确认')}
          </span>
          <span className="text-xs text-muted-foreground">
            主市场：{profile.primary_market || '未填'}
          </span>
          <span className="text-xs text-muted-foreground">语言：{profileLanguages(profile)}</span>
          <span className="text-xs text-muted-foreground">
            GSC：
            <span className={profile.gsc_status === 'connected' ? 'text-emerald-600' : ''}>
              {CONNECTION_LABELS[profile.gsc_status ?? 'not_connected'] ??
                profile.gsc_status ??
                '未接入'}
            </span>
          </span>
          <Button
            size="sm"
            variant="outline"
            className="ml-auto"
            onClick={() => onNavigate('settings')}
          >
            <Settings2 className="size-3.5" />
            站点设置
          </Button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-dashed bg-card px-4 py-4">
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold">还没有站点档案</p>
            <p className="mt-1 text-xs text-muted-foreground">
              先登记域名、平台与主市场，驾驶舱才能把关键词、Brief 与 GEO 抽查挂到同一个站上。
              不会填就让建站专家先做一轮诊断与规划。
            </p>
          </div>
          <Button size="sm" variant="outline" onClick={() => onNavigate('settings')}>
            <Settings2 className="size-3.5" />
            填写站点信息
          </Button>
          <Button size="sm" onClick={() => void dispatchToSiteExpert('diagnose', siteContext)}>
            <Sparkles className="size-3.5" />
            让建站专家做规划
          </Button>
        </div>
      )}

      {/* 四个 KPI */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <MetricCard
          label="28 天自然点击"
          icon={<MousePointerClick className="size-3.5" />}
          value={kpis.clicks_28d === null ? '未接入' : formatInt(kpis.clicks_28d)}
          hint={
            kpis.clicks_28d === null
              ? 'GSC 未接入，可在站点设置登记或导入 CSV'
              : `展现 ${formatInt(kpis.impressions_28d)} · CTR ${formatPercent(kpis.avg_ctr)}`
          }
        />
        <MetricCard
          label="Top10 关键词"
          icon={<Target className="size-3.5" />}
          value={formatInt(kpis.keywords_top10)}
          hint={`在跟 ${formatInt(kpis.keywords_tracked)} 个词 · 台账共 ${formatInt(kpis.keywords_total)} 个`}
          tone={kpis.keywords_top10 > 0 ? 'good' : 'default'}
        />
        <MetricCard
          label="GEO 引用率"
          icon={<Bot className="size-3.5" />}
          value={formatPercent(kpis.geo_citation_rate)}
          hint={
            kpis.geo_checks > 0
              ? `${formatInt(kpis.geo_checks)} 次抽查 · ${formatInt(kpis.geo_prompts)} 个问题`
              : '还没有抽查记录，去 GEO 监测记一条'
          }
        />
        <MetricCard
          label="内容缺口"
          icon={<FileQuestion className="size-3.5" />}
          value={formatInt(kpis.gaps)}
          hint={`已发布 ${formatInt(kpis.published_pages)} 页 · 在跑 ${formatInt(kpis.pipeline_active)} 条 Brief`}
          tone={kpis.gaps > 0 ? 'warn' : 'default'}
          onClick={() => onNavigate('keywords')}
        />
      </div>

      {/* 告警 */}
      {alerts.length > 0 && (
        <div className="space-y-1.5">
          {alerts.slice(0, 4).map((alert, index) => (
            <div
              key={`${alert.level}-${index}`}
              className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-xs ${
                alert.level === 'warn'
                  ? 'border-amber-200 bg-amber-50 text-amber-800'
                  : 'border-sky-200 bg-sky-50 text-sky-800'
              }`}
            >
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
              <span className="min-w-0 flex-1">{alert.text}</span>
            </div>
          ))}
        </div>
      )}

      {/* 诊断三栏 */}
      <div className="grid gap-3 lg:grid-cols-3">
        <Panel
          title="有量无页"
          icon={<TrendingUp className="size-4" />}
          action={<span className="text-[11px] text-muted-foreground">有搜索量但没内容</span>}
          bodyClassName="pt-2 pb-2"
        >
          {diagLoading ? (
            <p className="py-6 text-center text-xs text-muted-foreground">诊断中…</p>
          ) : !diagnostics || diagnostics.gaps.length === 0 ? (
            <EmptyHint text="没有检测到缺口" hint="关键词都有对应页面，或还没有带量的词。" />
          ) : (
            <ul className="divide-y">
              {diagnostics.gaps.slice(0, 6).map((gap) => {
                const key = gap.keyword_id ?? gap.keyword;
                return (
                  <li key={key} className="flex items-center gap-2 py-2">
                    <span className="min-w-0 flex-1 truncate text-xs" title={gap.keyword}>
                      {gap.keyword}
                    </span>
                    <span className="w-14 shrink-0 text-right text-[11px] tabular-nums text-muted-foreground">
                      {formatInt(gap.volume)}
                    </span>
                    <span className="w-16 shrink-0 truncate text-right text-[10px] text-muted-foreground">
                      {gap.cluster || '未分簇'}
                    </span>
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={creatingKey === key}
                      onClick={() => void createBriefFromGap(gap)}
                    >
                      {creatingKey === key ? (
                        <Loader2 className="size-3 animate-spin" />
                      ) : (
                        <Sparkles className="size-3" />
                      )}
                      生成 Brief
                    </Button>
                  </li>
                );
              })}
            </ul>
          )}
        </Panel>

        <Panel
          title="临门一脚"
          icon={<Search className="size-4" />}
          action={<span className="text-[11px] text-muted-foreground">排名 11–20</span>}
          bodyClassName="pt-2 pb-2"
        >
          {diagLoading ? (
            <p className="py-6 text-center text-xs text-muted-foreground">诊断中…</p>
          ) : !diagnostics || diagnostics.striking.length === 0 ? (
            <EmptyHint text="暂时没有 11–20 名的词" hint="补齐排名数据后这里会列出差一步进首页的机会。" />
          ) : (
            <ul className="divide-y">
              {diagnostics.striking.slice(0, 6).map((item) => (
                <li key={item.keyword_id ?? item.keyword} className="flex items-center gap-2 py-2">
                  <span className="min-w-0 flex-1 truncate text-xs" title={item.keyword}>
                    {item.keyword}
                  </span>
                  <span className="rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-amber-700">
                    #{formatInt(item.rank)}
                  </span>
                  <span className="w-16 shrink-0 whitespace-nowrap text-right text-[11px] tabular-nums text-muted-foreground">
                    {formatInt(item.clicks)} 点击
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Panel>

        <Panel
          title="关键词内耗"
          icon={<Link2 className="size-4" />}
          action={<span className="text-[11px] text-muted-foreground">多页抢同一词</span>}
          bodyClassName="pt-2 pb-2"
        >
          {diagLoading ? (
            <p className="py-6 text-center text-xs text-muted-foreground">诊断中…</p>
          ) : !diagnostics || diagnostics.cannibalization.length === 0 ? (
            <EmptyHint text="没有内耗" hint="同一关键词只被一页承接，权重不分散。" />
          ) : (
            <ul className="divide-y">
              {diagnostics.cannibalization.slice(0, 6).map((item) => (
                <li
                  key={item.keyword}
                  className="flex items-center gap-2 py-2"
                  title={item.pages
                    .map((page) => page.title || page.slug || '未命名页面')
                    .join('、')}
                >
                  <span className="min-w-0 flex-1 truncate text-xs" title={item.keyword}>
                    {item.keyword}
                  </span>
                  <Pill tone="bad">{item.pages.length} 页冲突</Pill>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>

      {/* 流水线概览 */}
      <Panel
        title="内容流水线"
        icon={<Gauge className="size-4" />}
        action={
          <Button size="xs" variant="ghost" onClick={() => onNavigate('pipeline')}>
            去派活
            <ArrowRight className="size-3" />
          </Button>
        }
      >
        <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
          {PIPELINE_STEPS.map((step) => (
            <button
              key={step.key}
              type="button"
              onClick={() => onNavigate('pipeline')}
              className="rounded-lg border px-3 py-2 text-left transition-colors hover:border-foreground/20 hover:bg-muted/40"
            >
              <p className="text-[11px] text-muted-foreground">{step.label}</p>
              <p className="mt-0.5 text-xl font-semibold tabular-nums text-foreground">
                {formatInt(pipeline[step.key])}
              </p>
            </button>
          ))}
        </div>
      </Panel>

      <div className="grid gap-3 lg:grid-cols-2">
        {/* 建站专家 */}
        <div className="rounded-xl border bg-card p-4">
          <div className="flex items-center gap-2">
            <span className="flex size-8 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <Sparkles className="size-4" />
            </span>
            <div className="min-w-0">
              <p className="text-sm font-semibold">建站专家</p>
              <p className="truncate text-[11px] text-muted-foreground">
                独立站信息架构 · SEO 文案 · 技术 SEO · GEO 结构化数据
              </p>
            </div>
          </div>
          <p className="mt-2 text-xs leading-5 text-muted-foreground">
            本页只做看资产、看效果、派活、验收。关键词挖掘、Brief 撰写、页面正文与
            JSON-LD 都由建站专家在会话里完成，产出回到这里的台账与流水线。
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={() => void dispatchToSiteExpert('diagnose', siteContext)}>
              <Gauge className="size-3.5" />
              站点诊断与规划
            </Button>
            <Button size="sm" variant="outline" onClick={() => void dispatchToSiteExpert('briefs', siteContext)}>
              <KeyRound className="size-3.5" />
              批量出 Brief
            </Button>
            <Button size="sm" variant="outline" onClick={() => void dispatchToSiteExpert('geo', siteContext)}>
              <Bot className="size-3.5" />
              GEO 问题库优化
            </Button>
          </div>
        </div>

        {/* 最近 GEO 引用 */}
        <Panel
          title="最近 GEO 引用"
          icon={<Bot className="size-4" />}
          action={
            <Button size="xs" variant="ghost" onClick={() => onNavigate('geo')}>
              全部
              <ArrowRight className="size-3" />
            </Button>
          }
        >
          {citations.length === 0 ? (
            <EmptyHint
              text="还没有抽查记录"
              hint="GEO 没有公开 API，需要在 GEO 监测里手动记录每次抽查结果。"
            />
          ) : (
            <ul className="divide-y">
              {citations.slice(0, 5).map((citation, index) => (
                <li key={citation.id ?? `${index}`} className="flex items-center gap-2 py-2">
                  <Pill tone={citationMentioned(citation) ? 'good' : 'muted'}>
                    {citationMentioned(citation) ? '已引用' : '未引用'}
                  </Pill>
                  <span className="min-w-0 flex-1 truncate text-xs" title={citationPromptText(citation)}>
                    {citationPromptText(citation)}
                  </span>
                  <span className="shrink-0 text-[10px] text-muted-foreground">
                    {citation.engine || '未记引擎'} · {formatDateTime(citationTime(citation))}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>
    </div>
  );
}
