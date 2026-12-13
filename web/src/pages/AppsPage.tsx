/**
 * 智能应用 — 一个公司工作台里的「台里多应用」。
 *
 * 口径（docs/193 + docs/201 §1.3，2026-11-27 按 §1.3 落地）：
 *   · 智能应用 = 不写 Odoo 的业务应用（判据是数据源，不是代码位置）；
 *   · 内置应用与平台接入应用**排在同一个网格**，不再分「本机自带 / 平台接入」两组
 *     （分组已在 docs/201 §1.2 作废：同一件事说三遍，「本机自带」还容易被误读）；
 *   · 内置清单在 apps.registry.ts，与侧栏「智能应用」组同一份声明；
 *   · 平台应用来自 /base-sdk/v1/my/apps（普通成员可读），只显示本组织已启用且有 entry_url 的；
 *   · 智能ERP：Odoo 那一套业务底座（配方 origin=odoo，内部按需启用模块）。
 *
 * 智能体（人）**不上这一页**，仍归 /digital-staff；resources(type='product') 是计费挂点，不是应用。
 */
import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight, Boxes, ExternalLink, Package } from 'lucide-react';

import { PageShell } from '@/components/layout/PageShell';
import { withBasePath } from '@/utils/url';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { isErpOrigin, useFactoryApps } from '@/hooks/useFactoryApps';
import { baseAdmin, type MarketApp } from '@/api/console';
import { BUILTIN_APPS } from '@/apps.registry';

export default function AppsPage() {
  return (
    <PageShell
      title="智能应用"
      subtitle="一个应用一件事，点开即用：内置应用随版本更新，平台应用按组织启用。智能ERP 是 Odoo 那套业务底座。"
    >
      <SmartApps />
      <RegistryApps />
    </PageShell>
  );
}

/* ── 智能应用：内置 + 平台接入排在同一个网格 ─────────────────────────────
 * docs/201 §1.3：不再分组。卡片只留图标 + 名字 + 一句话职责 + 「打开」；
 * 去掉 key、「内置」徽标、「随版本上线不能单独关」——交付方式在副标题说一次。
 * 平台应用为空时这一块自然不渲染，不摆空框。
 */
function SmartApps() {
  const { rows: externalApps } = useEnabledMarketApps();

  return (
    <section className="mb-6">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {BUILTIN_APPS.map((app) => {
          const Icon = app.icon;
          return (
            <Card key={`builtin-${app.key}`} className="transition-colors hover:border-primary/40">
              <CardContent className="p-4">
                <div className="flex min-w-0 items-center gap-2">
                  <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                    <Icon className="size-4" />
                  </div>
                  <div className="min-w-0 truncate text-[14px] font-medium">{app.name}</div>
                </div>

                <p className="mt-2 min-h-[32px] text-[12px] leading-relaxed text-muted-foreground">
                  {app.summary}
                </p>

                <div className="mt-3 border-t border-border pt-2">
                  <Button size="sm" asChild>
                    <Link to={app.path}>
                      打开 <ArrowRight className="ml-1 size-3.5" />
                    </Link>
                  </Button>
                </div>
              </CardContent>
            </Card>
          );
        })}

        {externalApps.map((app) => (
          <Card key={`market-${app.id}`} className="transition-colors hover:border-primary/40">
            <CardContent className="p-4">
              <div className="flex min-w-0 items-center gap-2">
                <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                  <Boxes className="size-4" />
                </div>
                <div className="min-w-0 truncate text-[14px] font-medium">{app.name}</div>
              </div>

              <p className="mt-2 min-h-[32px] text-[12px] leading-relaxed text-muted-foreground">
                {app.slug}
              </p>

              <div className="mt-3 border-t border-border pt-2">
                <Button size="sm" asChild>
                  {/* 219 §9：同源子路径进应用，不再 target="_blank" 跳外部站点。
                      222：子路径部署（/base-test/）下入口也要带外层前缀。 */}
                  <a href={withBasePath(`/app/${app.slug}/`)}>
                    <ExternalLink className="mr-1 size-3.5" /> 进入
                  </a>
                </Button>
              </div>
            </CardContent>
          </Card>
        ))}
      </div>
    </section>
  );
}

/** 只返回本组织已启用且有入口的平台应用；接口失败静默为空，不拖垮整页。 */
function useEnabledMarketApps() {
  const [rows, setRows] = useState<MarketApp[]>([]);

  const load = useCallback(async () => {
    try {
      const res = await baseAdmin.listMyApps();
      setRows((res.items ?? []).filter((r) => r.enable_status === 'active' && !!r.entry_url));
    } catch {
      setRows([]);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return { rows };
}

/* ── 智能ERP（配方 origin=odoo，69 号 W1.5）──────────────────────────────
 * 来源是底座的应用注册表（扫 recipes/*.json 自动登记）。
 * origin=odoo 的配方是「模块」，不是「应用」：列表上只以「智能ERP」一个入口出现，
 * 模块在 /apps/erp 里按需启用。判断走 origin，不写死 app_key 名单——
 * 采购、库存、单据中心以后加进来不用改代码。
 */
function RegistryApps() {
  const navigate = useNavigate();
  const { rows, origins, loading, error } = useFactoryApps();
  const erpModules = rows.filter((r) => isErpOrigin(origins[r.app_key]));

  /** 多个 Odoo 模块在列表上只占一张聚合卡，模块在应用内启用。 */
  const renderErpCard = () => {
    const usableCount = erpModules.filter((m) => m.status === 'published' && m.recipe_exists).length;
    const badge = usableCount === 0
      ? { text: '未启用', variant: 'neutral' as const }
      : usableCount === erpModules.length
        ? { text: `${usableCount} 个模块`, variant: 'success' as const }
        : { text: `${usableCount}/${erpModules.length} 可用`, variant: 'warning' as const };

    return (
      <Card className="transition-colors hover:border-primary/40">
        <CardContent className="p-4">
          <div className="flex items-start justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                <Boxes className="size-4" />
              </div>
              <div className="min-w-0">
                <div className="truncate text-[14px] font-medium">智能ERP</div>
                <div className="truncate font-mono text-[10px] text-muted-foreground">
                  erp · {erpModules.length} 个模块
                </div>
              </div>
            </div>
            <Badge variant={badge.variant}>{badge.text}</Badge>
          </div>

          <p className="mt-2 min-h-[32px] text-[12px] leading-relaxed text-muted-foreground">
            一套 Odoo 底座上的多个业务模块，单据天生关联，可顺着链路跳转。
          </p>

          <div className="mt-2 flex flex-wrap items-center gap-1 text-[10px] text-muted-foreground">
            {erpModules.map((m) => (
              <span key={m.app_key} className="rounded bg-muted/50 px-1 py-0.5">{m.title}</span>
            ))}
          </div>

          <div className="mt-3 flex items-center gap-2 border-t border-border pt-2">
            <Button size="sm" disabled={usableCount === 0} onClick={() => navigate('/apps/erp')}>
              打开智能ERP
            </Button>
            <span className="text-[10px] text-muted-foreground">模块在应用内启用</span>
          </div>
        </CardContent>
      </Card>
    );
  };

  return (
    <section className="mb-6">
      <div className="mb-3">
        <h2 className="text-[13px] font-semibold">智能ERP</h2>
        <p className="text-[11px] text-muted-foreground">
          CRM、订单、采购、库存共用一个业务底座，所以合并成一个应用；模块在应用内开启。
        </p>
      </div>

      {error && (
        <div className="mb-3 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-[12px] text-destructive">
          {error}
        </div>
      )}

      {loading && !rows.length ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: 3 }).map((_, i) => (
            <div key={i} className="h-[104px] animate-pulse rounded-xl border border-border bg-muted/40" />
          ))}
        </div>
      ) : !erpModules.length ? (
        <Card>
          <CardContent className="flex flex-col items-center gap-1 p-6 text-center text-[12px] text-muted-foreground">
            <Package className="size-5" />
            <span>还没有模块。origin=odoo 的配方放进 recipes/ 后会出现。</span>
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {renderErpCard()}
        </div>
      )}
    </section>
  );
}
