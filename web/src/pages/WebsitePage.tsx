// 独立站增长驾驶舱。
//
// 定位：这一页只做四件事——看资产、看效果、派活、验收。
// 建站与写内容由数字员工「建站专家」在会话里完成，本页不提供
// 「新建页面 / 填标题 slug / 贴正文 / 复制 JSON-LD」这类内容生产入口。
//
// 六个页签对应六类资产与动作：
//   概览（看效果 + 派活）、关键词（资产台账）、内容流水线（验收看板）、
//   GEO 监测（AI 引用抽样）、技术体检（规则体检）、站点设置（口径登记）。
import { useCallback, useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import {
  Bot,
  KeyRound,
  LayoutDashboard,
  ListChecks,
  Loader2,
  RefreshCw,
  Settings2,
  Sparkles,
  Stethoscope,
} from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { PageShell } from '@/components/layout/PageShell';
import { api } from '../api/client';
import { AuditTab } from '../components/website/AuditTab';
import { GeoTab } from '../components/website/GeoTab';
import { KeywordsTab } from '../components/website/KeywordsTab';
import { OverviewTab } from '../components/website/OverviewTab';
import { PipelineTab } from '../components/website/PipelineTab';
import { SettingsTab } from '../components/website/SettingsTab';
import { buildSiteContext, dispatchToSiteExpert } from '../components/website/dispatch';
import { apiErrorMessage } from '../components/website/shared';
import type { WebsiteOverview, WebsiteTabKey } from '../components/website/types';

const BASE = '/api/business/website';

/** 页签定义（顺序即使用频率）。 */
const TABS: Array<{ key: WebsiteTabKey; label: string; icon: typeof LayoutDashboard }> = [
  { key: 'overview', label: '概览', icon: LayoutDashboard },
  { key: 'keywords', label: '关键词', icon: KeyRound },
  { key: 'pipeline', label: '内容流水线', icon: ListChecks },
  { key: 'geo', label: 'GEO 监测', icon: Bot },
  { key: 'audit', label: '技术体检', icon: Stethoscope },
  { key: 'settings', label: '站点设置', icon: Settings2 },
];

/**
 * 原型里这几个是**独立 URL**（`/website/keywords`、`/website/audit`、`/website/content`），
 * 用户从原型点过来会落到对应页签。我们是单页 + 页签，所以这里做「URL → 页签」的
 * 单向映射：进页面按 URL 选页签，页面内切页签不改 URL
 * （双向同步会把页签切换变成 history 噪声，参考订单中心的教训）。
 */
const TAB_PATH: Record<string, WebsiteTabKey> = {
  '/website': 'overview',
  '/website/keywords': 'keywords',
  '/website/audit': 'audit',
  // 原型 `/website/content` 是「内容管道」看板（待立项/写作中/待审/已批准/已上线 五列），
  // 对应我们的「内容流水线」页签。
  '/website/content': 'pipeline',
};

export default function WebsitePage() {
  const { pathname } = useLocation();
  const [tab, setTab] = useState<WebsiteTabKey>(() => TAB_PATH[pathname] ?? 'overview');
  const [overview, setOverview] = useState<WebsiteOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // 从别的路由进到 /website/keywords 这类深链时，页签要跟着 URL 走
  useEffect(() => {
    const target = TAB_PATH[pathname];
    if (target) setTab(target);
  }, [pathname]);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setOverview(await api.get<WebsiteOverview>(`${BASE}/overview`));
    } catch (err) {
      setError(apiErrorMessage(err, '增长概览加载失败'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  // 页头派活也带上站点盘子（诊断明细在概览页签内，这里只带档案与 KPI）。
  const siteContext = buildSiteContext({
    profile: overview?.profile ?? null,
    kpis: overview?.kpis ?? null,
    gaps: [],
    striking: [],
    pageCount: overview?.kpis.published_pages ?? null,
  });

  return (
    <Tabs
      value={tab}
      onValueChange={(value) => setTab(value as WebsiteTabKey)}
      className="contents"
    >
      <PageShell
        title="独立站增长"
        subtitle="SEO 搜索 + GEO AI 引用 · 建站专家执行，看板管验收"
        badge={
          <span className="rounded-full bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary">
            SEO / GEO
          </span>
        }
        tabs={
          <div className="overflow-x-auto">
            <TabsList>
              {TABS.map(({ key, label, icon: Icon }) => (
                <TabsTrigger key={key} value={key} className="text-xs">
                  <Icon className="size-3.5" />
                  {label}
                </TabsTrigger>
              ))}
            </TabsList>
          </div>
        }
        actions={
          <>
            <Button variant="outline" size="sm" onClick={() => void loadOverview()}>
              {loading ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <RefreshCw className="size-3.5" />
              )}
              刷新
            </Button>
            <Button size="sm" onClick={() => void dispatchToSiteExpert('diagnose', siteContext)}>
              <Sparkles className="size-3.5" />
              让建站专家做规划
            </Button>
          </>
        }
      >
        <div className="space-y-4 pb-6">
          {error && (
            <div
              role="alert"
              className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-700"
            >
              <p>{error}</p>
              <Button size="sm" variant="outline" className="mt-2" onClick={() => void loadOverview()}>
                重试
              </Button>
            </div>
          )}

          <TabsContent value="overview" className="mt-0">
            <OverviewTab
              overview={overview}
              loading={loading}
              onReload={loadOverview}
              onNavigate={setTab}
            />
          </TabsContent>

          <TabsContent value="keywords" className="mt-0">
            <KeywordsTab onChanged={loadOverview} />
          </TabsContent>

          <TabsContent value="pipeline" className="mt-0">
            <PipelineTab onChanged={loadOverview} />
          </TabsContent>

          <TabsContent value="geo" className="mt-0">
            <GeoTab onChanged={loadOverview} />
          </TabsContent>

          <TabsContent value="audit" className="mt-0">
            <AuditTab onChanged={loadOverview} />
          </TabsContent>

          <TabsContent value="settings" className="mt-0">
            <SettingsTab
              profile={overview?.profile ?? null}
              loading={loading}
              onSaved={loadOverview}
            />
          </TabsContent>
        </div>
      </PageShell>
    </Tabs>
  );
}
