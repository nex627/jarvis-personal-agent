// 技术体检页签：基于页面台账字段的规则体检结果。
//
// 明确边界：只查台账里有的字段（title / meta / H1 / JSON-LD / slug / 正文），
// 不做真实抓取、不测速度、不替代 Search Console。问题是规则命中，不是爬虫结论。
import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertOctagon, AlertTriangle, Loader2, RefreshCw, Stethoscope } from 'lucide-react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { api } from '../../api/client';
import {
  EmptyHint,
  MetricCard,
  Panel,
  Pill,
  apiErrorMessage,
  formatDateTime,
  formatInt,
} from './shared';
import type { AuditIssue, AuditResult } from './types';

const BASE = '/api/business/website';

/** 技术体检页签入参。 */
export interface AuditTabProps {
  /** 体检完成后刷新概览（健康分可能变化）。 */
  onChanged: () => Promise<void>;
}

/** 单页分组。 */
interface PageGroup {
  pageId: string;
  title: string;
  slug: string;
  issues: AuditIssue[];
  score: number;
}

/** 严重度配色。 */
const SEVERITY_META: Record<string, { label: string; dot: string; tone: 'bad' | 'warn' | 'info' }> = {
  critical: { label: '严重', dot: 'bg-red-500', tone: 'bad' },
  warning: { label: '警告', dot: 'bg-amber-500', tone: 'warn' },
  info: { label: '提示', dot: 'bg-sky-500', tone: 'info' },
};

/**
 * 单页估算分：从 100 起，严重 −15、警告 −5，最低 0。
 * 后端只给整站平均分，这里的分页分只用于排序参考，页面上会标注「估算」。
 */
function estimatePageScore(issues: AuditIssue[]): number {
  const penalty = issues.reduce((sum, issue) => {
    if (issue.severity === 'critical') return sum + 15;
    if (issue.severity === 'warning') return sum + 5;
    return sum + 1;
  }, 0);
  return Math.max(0, 100 - penalty);
}

export function AuditTab({ onChanged }: AuditTabProps) {
  const [data, setData] = useState<AuditResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setData(await api.get<AuditResult>(`${BASE}/audit`));
    } catch (err) {
      setError(apiErrorMessage(err, '技术体检数据加载失败'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const runAudit = async () => {
    setRunning(true);
    try {
      const result = await api.post<AuditResult>(`${BASE}/audit/run`);
      setData(result);
      toast.success(
        `体检完成：${formatInt(result.summary.pages)} 页，严重 ${formatInt(result.summary.critical)}，警告 ${formatInt(result.summary.warning)}`,
      );
      await onChanged();
    } catch (err) {
      toast.error(apiErrorMessage(err, '重新体检失败'));
    } finally {
      setRunning(false);
    }
  };

  const groups = useMemo<PageGroup[]>(() => {
    if (!data) return [];
    const map = new Map<string, PageGroup>();
    data.issues.forEach((issue) => {
      const existing = map.get(issue.page_id);
      if (existing) {
        existing.issues.push(issue);
        return;
      }
      map.set(issue.page_id, {
        pageId: issue.page_id,
        title: issue.page_title || issue.slug || '未命名页面',
        slug: issue.slug,
        issues: [issue],
        score: 100,
      });
    });
    return Array.from(map.values())
      .map((group) => ({ ...group, score: estimatePageScore(group.issues) }))
      .sort((a, b) => a.score - b.score);
  }, [data]);

  if (loading && !data) {
    return (
      <div className="flex items-center justify-center gap-2 rounded-xl border border-dashed py-16 text-xs text-muted-foreground">
        <Loader2 className="size-4 animate-spin" />
        正在加载体检结果…
      </div>
    );
  }

  if (!data) {
    return (
      <div className="space-y-3">
        {error && (
          <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-700">
            <p>{error}</p>
            <Button size="sm" variant="outline" className="mt-2" onClick={() => void load()}>
              重试
            </Button>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-dashed bg-card px-4 py-4">
          <p className="text-xs text-muted-foreground">还没有体检结果，先跑一次。</p>
          <Button size="sm" className="ml-auto" disabled={running} onClick={() => void runAudit()}>
            {running ? <Loader2 className="size-3.5 animate-spin" /> : <Stethoscope className="size-3.5" />}
            重新体检
          </Button>
        </div>
      </div>
    );
  }

  const { summary } = data;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-xs text-muted-foreground">
          最近体检：{formatDateTime(summary.last_run)}
        </p>
        <Button size="sm" variant="outline" className="ml-auto" onClick={() => void load()}>
          <RefreshCw className="size-3.5" />
          刷新
        </Button>
        <Button size="sm" disabled={running} onClick={() => void runAudit()}>
          {running ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : (
            <Stethoscope className="size-3.5" />
          )}
          重新体检
        </Button>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <MetricCard
          label="平均分"
          value={summary.avg_score === null ? '未接入' : summary.avg_score.toFixed(1)}
          hint="按页规则体检得分均值"
          tone={
            summary.avg_score === null
              ? 'default'
              : summary.avg_score >= 80
                ? 'good'
                : summary.avg_score < 60
                  ? 'warn'
                  : 'default'
          }
        />
        <MetricCard
          label="严重问题"
          icon={<AlertOctagon className="size-3.5" />}
          value={formatInt(summary.critical)}
          hint="必须修：影响收录或结构化数据"
          tone={summary.critical > 0 ? 'warn' : 'default'}
        />
        <MetricCard
          label="警告"
          icon={<AlertTriangle className="size-3.5" />}
          value={formatInt(summary.warning)}
          hint="建议修：影响点击率与语义完整度"
          tone={summary.warning > 0 ? 'warn' : 'default'}
        />
        <MetricCard
          label="已检查页面"
          value={formatInt(summary.pages)}
          hint="来自页面台账，不含未登记页面"
        />
      </div>

      <p className="rounded-lg border border-dashed px-3 py-2 text-[11px] leading-4 text-muted-foreground">
        体检口径：规则校验基于页面台账字段（title / meta description / H1 / JSON-LD / slug / 正文），
        不含真实抓取、渲染与速度测试，也不替代 Search Console 的索引状态。
        单页得分是按严重 −15、警告 −5 从 100 起扣的估算值，仅用于排序，整站分以平均分为准。
      </p>

      {data.issues.length === 0 ? (
        <EmptyHint
          text={summary.pages === 0 ? '还没有可体检的页面' : '没有检出问题'}
          hint={
            summary.pages === 0
              ? '先在内容流水线把页面做到已上线，体检会读取台账字段。'
              : '当前规则下所有页面均通过，可继续关注排名与 GEO 引用。'
          }
        />
      ) : (
        <div className="space-y-2">
          {groups.map((group) => {
            const critical = group.issues.filter((issue) => issue.severity === 'critical').length;
            const warning = group.issues.filter((issue) => issue.severity === 'warning').length;
            return (
              <Panel
                key={group.pageId}
                title={group.title}
                icon={<Stethoscope className="size-4" />}
                action={
                  <>
                    {critical > 0 && <Pill tone="bad">{critical} 严重</Pill>}
                    {warning > 0 && <Pill tone="warn">{warning} 警告</Pill>}
                    <span
                      className={`text-xs font-semibold tabular-nums ${
                        group.score >= 80
                          ? 'text-emerald-600'
                          : group.score >= 60
                            ? 'text-amber-600'
                            : 'text-red-600'
                      }`}
                    >
                      {group.score} 分
                    </span>
                  </>
                }
                bodyClassName="px-0 py-0"
              >
                <p className="border-b px-4 py-1.5 font-mono text-[10px] text-muted-foreground">
                  /{group.slug || '—'}
                </p>
                <ul className="divide-y">
                  {group.issues.map((issue, index) => {
                    const severity = SEVERITY_META[issue.severity] ?? SEVERITY_META.info;
                    return (
                      <li
                        key={`${issue.code}-${index}`}
                        className="flex items-start gap-2 px-4 py-2"
                      >
                        <span
                          className={`mt-1.5 size-1.5 shrink-0 rounded-full ${severity.dot}`}
                          aria-hidden
                        />
                        <Pill tone={severity.tone} className="mt-0.5 shrink-0">
                          {severity.label}
                        </Pill>
                        <div className="min-w-0 flex-1">
                          <p className="text-xs">{issue.message}</p>
                          <p className="mt-0.5 font-mono text-[10px] text-muted-foreground">
                            {issue.code}
                          </p>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </Panel>
            );
          })}
        </div>
      )}
    </div>
  );
}
