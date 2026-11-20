/**
 * 智能体列表 · 可复用模块（docs/88）。
 *
 * 与平台「数字员工名册」(/digital-staff, team-directory 的 38 个编制岗位) 不是一套数据：
 * 这里显示的是 base-sdk 注册表里 **挂了 product_id 的应用专属 agent**（如 CRM 助理 → prod_sszz_crm）。
 * 用户诉求：应用内只显示"该应用专属的智能体"，列表样式与平台 AdminAgentsPage 一致（同一套表格）。
 *
 * 模块约束（与 AiWorkbench 一致）：
 *   1. 不读全局 activeOrg、不 navigate —— scope 由宿主注入，隔离由服务端 X-Base-Org 重算；
 *   2. 三端共用宿主 Router context，不套 MemoryRouter；
 *   3. productId 决定过滤：给了就只显示归属该产品的 agent；不给显示全部（平台/组织端）。
 */
import { useCallback, useEffect, useState } from 'react';
import { Bot, RefreshCw } from 'lucide-react';
import { api } from '../../api/client';
import { Badge } from '../ui/badge';

export type StaffScope = {
  source: 'platform' | 'app' | 'org';
  orgId?: string;
  /** 该应用的 product_id；给了就只显示归属它的 agent */
  productId?: string | null;
};

type AgentRow = {
  id: string;
  name: string;
  summary?: string | null;
  product_id?: string | null;
  visibility?: string | null;
  status?: string | null;
  price?: number | string | null;
};

function visibilityVariant(v?: string | null): 'default' | 'outline' | 'secondary' | 'destructive' {
  if (v === 'public') return 'default';
  if (v === 'private' || v === 'shared') return 'secondary';
  return 'outline';
}

export function StaffModule({ scope }: { scope: StaffScope }) {
  const [items, setItems] = useState<AgentRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.get<{ ok: boolean; items: AgentRow[] }>(
        '/base-sdk/v1/resources?type=agent',
      );
      const all = res.items ?? [];
      // 应用内按 product_id 收窄；平台/组织端（无 productId）显示全部
      const rows = scope.productId
        ? all.filter((r) => r.product_id === scope.productId)
        : all;
      setItems(rows);
    } catch (e) {
      setError(e instanceof Error ? e.message : '加载智能体失败');
    } finally {
      setLoading(false);
    }
  }, [scope.productId]);

  useEffect(() => {
    void load();
  }, [load]);

  const count = items.length;
  const title = scope.productId ? '专属智能体' : '智能体';
  const hint = scope.productId
    ? '本应用挂载的智能体，列表样式与平台一致。'
    : '平台注册的全部智能体。';

  return (
    <div
      data-staff-module
      data-staff-source={scope.source}
      data-staff-product={scope.productId ?? ''}
      className="flex h-full flex-col overflow-hidden"
    >
      <div className="flex items-start justify-between gap-3 border-b border-border/60 px-5 py-4">
        <div className="flex items-center gap-2.5">
          <Bot size={18} className="text-muted-foreground" />
          <div>
            <h2 className="text-base font-semibold leading-tight">{title}</h2>
            <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          className="inline-flex items-center gap-1.5 rounded-md border border-border px-2.5 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-accent"
        >
          <RefreshCw size={13} /> 刷新
        </button>
      </div>

      <div className="flex-1 overflow-auto p-5">
        {error && (
          <div className="mb-4 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
            {error}
          </div>
        )}

        <div className="mb-3 text-xs text-muted-foreground">共 {count} 个智能体</div>

        {loading ? (
          <div className="py-16 text-center text-sm text-muted-foreground">加载中…</div>
        ) : count === 0 ? (
          <div className="py-16 text-center text-sm text-muted-foreground">
            {scope.productId
              ? '本应用还没有挂载专属智能体。'
              : '暂无注册的智能体。'}
          </div>
        ) : (
          <div className="overflow-x-auto rounded-xl ring-1 ring-border">
            <table className="w-full text-sm">
              <thead className="bg-muted/50 text-xs text-muted-foreground">
                <tr>
                  <th className="px-3 py-2 text-left font-medium">名称</th>
                  <th className="px-3 py-2 text-left font-medium">ID</th>
                  <th className="px-3 py-2 text-left font-medium">所属产品</th>
                  <th className="px-3 py-2 text-left font-medium">可见性</th>
                  <th className="px-3 py-2 text-left font-medium">状态</th>
                </tr>
              </thead>
              <tbody>
                {items.map((r) => (
                  <tr key={r.id} className="border-t border-border">
                    <td className="px-3 py-2">
                      <div className="font-medium">{r.name}</div>
                      {r.summary && (
                        <div className="text-xs text-muted-foreground">{r.summary}</div>
                      )}
                    </td>
                    <td className="px-3 py-2 font-mono text-xs">{r.id}</td>
                    <td className="px-3 py-2 text-muted-foreground">{r.product_id || '—'}</td>
                    <td className="px-3 py-2">
                      <Badge variant={visibilityVariant(r.visibility)}>
                        {r.visibility || '—'}
                      </Badge>
                    </td>
                    <td className="px-3 py-2">
                      <Badge variant={r.status === 'active' ? 'default' : 'outline'}>
                        {r.status || '—'}
                      </Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
