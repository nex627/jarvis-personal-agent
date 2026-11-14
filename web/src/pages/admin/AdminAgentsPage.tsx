/**
 * 三施智能管理后台 · 智能体管理（业务层）。
 *
 * 数据源：/base-sdk/v1/resources（统一注册表）+ /base-sdk/v1/register + /base-sdk/v1/agent/:id。
 * 与智能层「/digital-staff」是两面：这里管注册 / 可见性 / 单价；那里是使用面。
 */

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Plus, RefreshCw, Play } from 'lucide-react';

import { PageShell } from '@/components/layout/PageShell';
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { baseAdmin, type ResourceRow } from '@/api/console';

const TYPES = ['agent', 'tool', 'kb'] as const;
const VISIBILITIES = ['team', 'org', 'shared', 'private'] as const;

function errMsg(e: unknown): string {
  const m = (e as { message?: string } | null)?.message;
  return m || '请求失败';
}

function visibilityVariant(v: string) {
  if (v === 'org') return 'info' as const;
  if (v === 'shared') return 'secondary' as const;
  return 'neutral' as const;
}

export default function AdminAgentsPage() {
  const [items, setItems] = useState<ResourceRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [name, setName] = useState('');
  const [type, setType] = useState<string>('agent');
  const [productId, setProductId] = useState('');
  const [visibility, setVisibility] = useState<string>('team');
  const [price, setPrice] = useState('1');
  const [busy, setBusy] = useState(false);

  const [invokeId, setInvokeId] = useState('');
  const [invokeInput, setInvokeInput] = useState('');
  const [invokeOut, setInvokeOut] = useState<string | null>(null);
  const [invoking, setInvoking] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await baseAdmin.listResources();
      setItems(res.items ?? []);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const products = items.filter((i) => i.type === 'product');
  const agents = items.filter((i) => i.type === 'agent');

  const handleRegister = async (e: FormEvent) => {
    e.preventDefault();
    const n = name.trim();
    if (!n) return;
    setBusy(true);
    setError(null);
    try {
      await baseAdmin.registerResource({
        type,
        name: n,
        product_id: productId || null,
        visibility,
        price: Number(price) || 0,
      });
      setName('');
      setPrice('1');
      await load();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };

  const handleInvoke = async () => {
    const id = invokeId.trim();
    if (!id) return;
    setInvoking(true);
    setError(null);
    setInvokeOut(null);
    try {
      const out = await baseAdmin.invokeAgent(
        id,
        invokeInput.trim() || '你好',
      );
      setInvokeOut(JSON.stringify(out, null, 2));
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setInvoking(false);
    }
  };

  return (
    <PageShell
      title="智能体管理"
      subtitle="注册、配置与上下架；产品是容器，可挂多个智能体，工具与智能体共用同一张注册表"
      actions={
        <Button
          variant="outline"
          size="sm"
          onClick={() => void load()}
          disabled={loading}
        >
          <RefreshCw className="h-3.5 w-3.5" /> 刷新
        </Button>
      }
    >
      <div className="space-y-4">
        {error && (
          <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
            {error}
          </div>
        )}

        <Card>
          <CardHeader>
            <CardTitle>注册表（{items.length}）</CardTitle>
          </CardHeader>
          <CardContent>
            {loading ? (
              <div className="py-6 text-sm text-muted-foreground">加载中…</div>
            ) : items.length === 0 ? (
              <div className="py-6 text-sm text-muted-foreground">暂无注册资源</div>
            ) : (
              <div className="overflow-x-auto rounded-xl ring-1 ring-border">
                <table className="w-full text-sm">
                  <thead className="bg-muted/50 text-xs text-muted-foreground">
                    <tr>
                      <th className="px-3 py-2 text-left font-medium">类型</th>
                      <th className="px-3 py-2 text-left font-medium">名称</th>
                      <th className="px-3 py-2 text-left font-medium">ID</th>
                      <th className="px-3 py-2 text-left font-medium">所属产品</th>
                      <th className="px-3 py-2 text-left font-medium">可见性</th>
                      <th className="px-3 py-2 text-right font-medium">单价</th>
                      <th className="px-3 py-2 text-left font-medium">操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((r) => (
                      <tr key={r.id} className="border-t border-border">
                        <td className="px-3 py-2">
                          <Badge variant="outline">{r.type}</Badge>
                        </td>
                        <td className="px-3 py-2">
                          <div className="font-medium">{r.name}</div>
                          {r.summary && (
                            <div className="text-xs text-muted-foreground">
                              {r.summary}
                            </div>
                          )}
                        </td>
                        <td className="px-3 py-2 font-mono text-xs">{r.id}</td>
                        <td className="px-3 py-2 text-muted-foreground">
                          {r.product_id || '—'}
                        </td>
                        <td className="px-3 py-2">
                          <Badge variant={visibilityVariant(r.visibility)}>
                            {r.visibility}
                          </Badge>
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums">
                          {r.price}
                        </td>
                        <td className="px-3 py-2">
                          {r.type === 'agent' ? (
                            <Button
                              variant="outline"
                              size="xs"
                              onClick={() => {
                                setInvokeId(r.id);
                                setInvokeOut(null);
                              }}
                            >
                              <Play className="h-3 w-3" /> 选为测试
                            </Button>
                          ) : (
                            <span className="text-xs text-muted-foreground">—</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>注册智能体</CardTitle>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleRegister} className="flex flex-wrap items-end gap-3">
              <div className="flex flex-col gap-1">
                <label className="text-xs text-muted-foreground" htmlFor="ag-name">
                  名称
                </label>
                <Input
                  id="ag-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="视频智能体"
                  className="h-8 w-44"
                />
              </div>
              <div className="flex flex-col gap-1">
                <label className="text-xs text-muted-foreground" htmlFor="ag-type">
                  类型
                </label>
                <select
                  id="ag-type"
                  value={type}
                  onChange={(e) => setType(e.target.value)}
                  className="h-8 rounded-lg border border-border bg-background px-2 text-sm"
                >
                  {TYPES.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex flex-col gap-1">
                <label className="text-xs text-muted-foreground" htmlFor="ag-product">
                  产品容器
                </label>
                <select
                  id="ag-product"
                  value={productId}
                  onChange={(e) => setProductId(e.target.value)}
                  className="h-8 rounded-lg border border-border bg-background px-2 text-sm"
                >
                  <option value="">（无）</option>
                  {products.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex flex-col gap-1">
                <label className="text-xs text-muted-foreground" htmlFor="ag-vis">
                  可见性
                </label>
                <select
                  id="ag-vis"
                  value={visibility}
                  onChange={(e) => setVisibility(e.target.value)}
                  className="h-8 rounded-lg border border-border bg-background px-2 text-sm"
                >
                  {VISIBILITIES.map((v) => (
                    <option key={v} value={v}>
                      {v}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex flex-col gap-1">
                <label className="text-xs text-muted-foreground" htmlFor="ag-price">
                  单价
                </label>
                <Input
                  id="ag-price"
                  type="number"
                  step="0.5"
                  value={price}
                  onChange={(e) => setPrice(e.target.value)}
                  className="h-8 w-24"
                />
              </div>
              <Button type="submit" size="sm" disabled={busy || !name.trim()}>
                <Plus className="h-3.5 w-3.5" /> 注册
              </Button>
            </form>
            <p className="mt-2 text-xs text-muted-foreground">
              注册完不需要改底座代码。调用一次会产生一条流水，可在「积分管理」查到
              charged_to / consumed_by。
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>调用测试（{agents.length} 个智能体）</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="flex flex-wrap items-end gap-3">
              <div className="flex flex-col gap-1">
                <label className="text-xs text-muted-foreground" htmlFor="inv-id">
                  智能体 ID
                </label>
                <Input
                  id="inv-id"
                  value={invokeId}
                  onChange={(e) => setInvokeId(e.target.value)}
                  placeholder="agent_video"
                  className="h-8 w-48 font-mono"
                />
              </div>
              <div className="flex flex-col gap-1">
                <label className="text-xs text-muted-foreground" htmlFor="inv-input">
                  输入
                </label>
                <Input
                  id="inv-input"
                  value={invokeInput}
                  onChange={(e) => setInvokeInput(e.target.value)}
                  placeholder="你好"
                  className="h-8 w-64"
                />
              </div>
              <Button
                size="sm"
                onClick={() => void handleInvoke()}
                disabled={invoking || !invokeId.trim()}
              >
                <Play className="h-3.5 w-3.5" /> 调用一次
              </Button>
            </div>
            {invokeOut && (
              <pre className="mt-3 max-h-64 overflow-auto rounded-lg bg-muted p-3 text-xs">
                {invokeOut}
              </pre>
            )}
          </CardContent>
        </Card>
      </div>
    </PageShell>
  );
}
