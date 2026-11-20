/**
 * 智能ERP · 模块导航（docs/92 §九，一期前端）。
 *
 * 为什么有这个页面：CRM、订单、采购、库存背后是同一个 Odoo 数据库，单据天生关联
 * （订单要指客户、采购要指订单）。它们是**一套 ERP 的模块**，不是四个互不相干的应用。
 * 所以列表上只留一个「智能ERP」入口，模块在这一页里按需启用、各自打开。
 *
 * 边界（重要，避免以后又绕回去）：
 *   · ERP 壳**没有配方**——它没有业务数据、没有 stage、没有连接器字段。硬造一个空配方
 *     只会让工厂的 R1/R2 对账去校验一个壳。壳在前端，模块仍然各自是配方。
 *   · 加模块 = 加配方（`recipes/*.json` 且 origin=odoo），本页自动出现，不用改代码。
 *   · 智能编排（订单在模块间自动流转）是二期，这里只标注"规划中"，不做假入口。
 */
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowLeft,
  BarChart3,
  Bot,
  Boxes,
  Building2,
  ClipboardList,
  Database,
  Network,
  Rocket,
  Target,
  Undo2,
} from 'lucide-react';

import { PageShell } from '@/components/layout/PageShell';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { useAuthStore } from '@/stores/auth';
import { isErpOrigin, useFactoryApps, type RegistryApp } from '@/hooks/useFactoryApps';

const APP_ICONS: Record<string, typeof Building2> = {
  users: Building2, funnel: BarChart3, target: Target, bot: Bot, list: ClipboardList,
};

const STATUS_TEXT: Record<RegistryApp['status'], string> = {
  draft: '未上架', published: '已上架', offline: '已下线',
};

/** 顶部三个说明块：解释"为什么合并"，而不是重复一遍标题 */
function InfoTile({
  icon: Icon, title, desc, muted,
}: {
  icon: typeof Boxes;
  title: string;
  desc: string;
  muted?: boolean;
}) {
  return (
    <div className="rounded-lg border border-border bg-card p-3">
      <div className="flex items-center gap-1.5">
        <Icon className={`size-3.5 ${muted ? 'text-muted-foreground' : 'text-primary'}`} />
        <span className={`text-[12px] font-medium ${muted ? 'text-muted-foreground' : ''}`}>{title}</span>
      </div>
      <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">{desc}</p>
    </div>
  );
}

export default function SmartErpPage() {
  const navigate = useNavigate();
  const isAdmin = useAuthStore((s) => s.user?.role) === 'admin';
  const [showAll, setShowAll] = useState(false);
  const { rows, origins, loading, error, busy, toggle } = useFactoryApps({ showAll, isAdmin });

  const modules = rows.filter((r) => isErpOrigin(origins[r.app_key]));

  const renderModule = (row: RegistryApp) => {
    const Icon = APP_ICONS[row.icon || 'users'] || Building2;
    const usable = row.status === 'published' && row.recipe_exists;
    return (
      <Card key={row.app_key} className="transition-colors hover:border-primary/40">
        <CardContent className="p-4">
          <div className="flex items-start justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                <Icon className="size-4" />
              </div>
              <div className="min-w-0">
                <div className="truncate text-[14px] font-medium">{row.title}</div>
                <div className="truncate font-mono text-[10px] text-muted-foreground">{row.app_key}</div>
              </div>
            </div>
            <Badge variant={row.status === 'published' ? 'success' : 'neutral'}>
              {STATUS_TEXT[row.status]}
            </Badge>
          </div>

          <p className="mt-2 min-h-[32px] text-[12px] leading-relaxed text-muted-foreground">
            {row.description || '这个模块还没有说明'}
          </p>

          <div className="mt-2 flex flex-wrap items-center gap-1 text-[10px] text-muted-foreground">
            {row.views.slice(0, 4).map((v) => (
              <span key={v} className="rounded bg-muted/50 px-1 py-0.5">{v}</span>
            ))}
            {!row.recipe_exists && <span className="text-destructive">配方文件已不存在</span>}
            {row.recipe_changed && <span className="text-amber-600">配方已更新</span>}
          </div>

          <div className="mt-3 flex items-center gap-2 border-t border-border pt-2">
            <Button
              size="sm"
              variant={usable ? 'default' : 'outline'}
              disabled={!usable}
              onClick={() => navigate(`/apps/erp/${encodeURIComponent(row.app_key)}`)}
            >
              打开模块
            </Button>
            {isAdmin && (
              <Button
                size="sm"
                variant="outline"
                disabled={busy === row.app_key}
                onClick={() => void toggle(row)}
              >
                {row.status === 'published'
                  ? <><Undo2 className="mr-1 size-3.5" />下线</>
                  : <><Rocket className="mr-1 size-3.5" />上架</>}
              </Button>
            )}
          </div>
        </CardContent>
      </Card>
    );
  };

  return (
    <PageShell
      title="智能ERP"
      subtitle="一套 Odoo 底座上的多个业务模块。单据天生关联，所以合在一个应用里。"
      actions={
        <Button variant="outline" size="sm" onClick={() => navigate('/apps')}>
          <ArrowLeft className="mr-1 size-3.5" /> 全部应用
        </Button>
      }
    >
      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        <InfoTile
          icon={Database}
          title="一套底座"
          desc="CRM、订单、采购、库存共用一个 Odoo 数据库，所以能从客户直接跳到他的订单。"
        />
        <InfoTile
          icon={Boxes}
          title="模块按需启用"
          desc="装了就在，没装的不占位置。加一个模块 = 加一个配方，这一页自动出现。"
        />
        <InfoTile
          icon={Network}
          title="智能编排 · 规划中"
          desc="订单在模块间自动流转，按企业配置而不写死流程。二期再做，这里不放假入口。"
          muted
        />
      </div>

      {error && (
        <div className="mb-3 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-[12px] text-destructive">
          {error}
        </div>
      )}

      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-[12px] font-semibold">
            模块
            <span className="font-normal text-muted-foreground"> · {modules.length}</span>
          </h3>
          <p className="text-[11px] text-muted-foreground">
            每个模块是一个配方。点开后在 ERP 内切换模块，地址始终在 /apps/erp 下，不跳出去。
          </p>
        </div>
        {isAdmin && (
          <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
            <input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} />
            显示未上架
          </label>
        )}
      </div>

      {loading && !rows.length ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: 2 }).map((_, i) => (
            <div key={i} className="h-[150px] animate-pulse rounded-xl border border-border bg-muted/40" />
          ))}
        </div>
      ) : modules.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center gap-1 p-6 text-center text-[12px] text-muted-foreground">
            <Boxes className="size-5" />
            <span>还没有模块</span>
            <span className="text-[11px]">
              把 origin=odoo 的配方放进 recipes/ 重启后会出现；管理员可在 /apps 勾选「显示未上架」查看草稿。
            </span>
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {modules.map(renderModule)}
        </div>
      )}
    </PageShell>
  );
}
