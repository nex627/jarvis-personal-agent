/**
 * 智能应用 — 一个公司工作台里的「台里多应用」。
 *
 * 口径（docs/193，2026-11-26 按 docs/194 §2 补充）：
 *   · 智能应用：**不写 Odoo 的业务应用**。两类接入方式，页面上分两组——
 *       ① 本机自带：随版本上线、数据在自己库里（mail_* / social_* / site_*），不能按组织单独关；
 *          清单在 apps.registry.ts，与侧栏「智能应用」组同一份声明；
 *       ② 平台接入：平台登记、按文档对接、按组织启用（apps 表，如三施影创）。
 *   · 智能ERP：Odoo 那一套业务底座（配方 origin=odoo，内部按需启用模块）。
 *
 * 智能体（人）**不上这一页**，仍归 /digital-staff；resources(type='product') 是计费挂点，不是应用。
 */
import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight, Boxes, ExternalLink, Package } from 'lucide-react';

import { PageShell } from '@/components/layout/PageShell';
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
      subtitle="不写 Odoo 的业务应用：本机自带的随版本上线，平台接入的按组织开启。智能ERP 是 Odoo 那套业务底座。"
    >
      <SmartApps />
      <RegistryApps />
    </PageShell>
  );
}

/* ── 智能应用：本机自带 + 平台接入 ────────────────────────────────────
 * 两组的管理方式不同，所以分开摆：
 *   · 本机自带随版本上线，管理后台关不掉，混在一排会让人找不到开关；
 *   · 平台接入按组织启用，没开启就不显示。
 */
function SmartApps() {
  return (
    <section className="mb-6">
      <div className="mb-3">
        <h2 className="text-[13px] font-semibold">智能应用</h2>
        <p className="text-[11px] text-muted-foreground">
          一个应用一件事，点「打开」进各自首页；它们的数据与智能ERP 分开，互不影响。
        </p>
      </div>

      <div className="mb-5">
        <h3 className="mb-2 text-[12px] font-medium text-muted-foreground">本机自带</h3>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {BUILTIN_APPS.map((app) => {
            const Icon = app.icon;
            return (
              <Card key={app.key} className="transition-colors hover:border-primary/40">
                <CardContent className="p-4">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                        <Icon className="size-4" />
                      </div>
                      <div className="min-w-0">
                        <div className="truncate text-[14px] font-medium">{app.name}</div>
                        <div className="truncate font-mono text-[10px] text-muted-foreground">
                          {app.key} · 本机
                        </div>
                      </div>
                    </div>
                    <Badge variant="neutral">内置</Badge>
                  </div>

                  <p className="mt-2 min-h-[32px] text-[12px] leading-relaxed text-muted-foreground">
                    {app.summary}
                  </p>

                  <div className="mt-3 flex items-center gap-2 border-t border-border pt-2">
                    <Button size="sm" asChild>
                      <Link to={app.path}>
                        打开 <ArrowRight className="ml-1 size-3.5" />
                      </Link>
                    </Button>
                    <span className="text-[10px] text-muted-foreground">随版本上线，不能单独关</span>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      </div>

      <div>
        <h3 className="mb-2 text-[12px] font-medium text-muted-foreground">平台接入</h3>
        <ExternalAppsGrid />
      </div>
    </section>
  );
}

/* ── 平台接入（平台市场 apps 表，按组织开启状态显示）─────────────────────
 * 数据源是 /admin/v1/market（平台登记的 apps + 本组织启用状态），
 * 只显示 enable_status=active 且有 entry_url 的——即组织当前真正可进入的。
 * 平台上新开启一个应用，这里自动出现，前端无需写死。
 * 与「设置 → 已启用应用」是同一份数据、两个入口（见 99 号交接文档）。
 */
function ExternalAppsGrid() {
  const [rows, setRows] = useState<MarketApp[]>([]);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await baseAdmin.listAppMarket();
      setRows(
        (res.items ?? []).filter(
          (r) => r.enable_status === 'active' && !!r.entry_url,
        ),
      );
    } catch {
      // 接口失败就当没有：本机自带与智能ERP 区块照常显示，不拖垮整页
      setRows([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (loading) {
    return (
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {Array.from({ length: 2 }).map((_, i) => (
          <div key={i} className="h-[104px] animate-pulse rounded-xl border border-border bg-muted/40" />
        ))}
      </div>
    );
  }

  if (rows.length === 0) {
    return (
      <Card>
        <CardContent className="flex flex-col items-center gap-1 p-6 text-center text-[12px] text-muted-foreground">
          <Package className="size-5" />
          <span>当前组织还没有已开启的平台应用</span>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {rows.map((app) => (
        <Card key={app.id} className="transition-colors hover:border-primary/40">
          <CardContent className="p-4">
            <div className="flex items-start justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                  <Boxes className="size-4" />
                </div>
                <div className="min-w-0">
                  <div className="truncate text-[14px] font-medium">{app.name}</div>
                  <div className="truncate font-mono text-[10px] text-muted-foreground">{app.slug}</div>
                </div>
              </div>
              <Badge variant="success">已开启</Badge>
            </div>
            <div className="mt-3 flex items-center gap-2 border-t border-border pt-2">
              <Button size="sm" asChild>
                <a href={app.entry_url!} target="_blank" rel="noreferrer">
                  <ExternalLink className="mr-1 size-3.5" /> 进入
                </a>
              </Button>
              <span className="truncate text-[10px] text-muted-foreground">{app.entry_url}</span>
            </div>
          </CardContent>
        </Card>
      ))}
    </div>
  );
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
