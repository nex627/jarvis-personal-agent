// 轻财务驾驶舱：应收账龄 / 多币种敞口 / 垫资占用 / 客户集中度 / 付款计划。
// 数据来自 /api/business/finance/dashboard（聚合 erp_invoices/erp_payments），
// 只做呈现与预警，不做记账。空库如实显示空态。
import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Clock3,
  Coins,
  Loader2,
  PieChart,
  RefreshCw,
  Wallet,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { PageShell } from '@/components/layout/PageShell';
import { api } from '../api/client';
import { invokeDigitalEmployee } from '../utils/agent-bridge';

interface FinanceDashboard {
  receivable: {
    total_cny: number;
    buckets: Record<string, number>;
    overdue_top: Array<{
      invoice_no: string;
      partner: string;
      currency: string;
      outstanding: number;
      overdue_days: number;
    }>;
  };
  exposure: Array<{
    currency: string;
    receivable: number;
    payable: number;
    net_cny: number;
  }>;
  advance_occupied_cny: number;
  concentration: Array<{ partner: string; amount_cny: number; pct: number }>;
  upcoming_due: Array<{
    invoice_no: string;
    partner: string;
    currency: string;
    outstanding: number;
    due_date: string;
  }>;
  fx_note: string;
  has_data: boolean;
}

function wan(n: number): string {
  return n >= 10000 ? `${(n / 10000).toFixed(1)} 万` : n.toLocaleString('zh-CN');
}

export default function FinancePage() {
  const [data, setData] = useState<FinanceDashboard | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setData(await api.get<FinanceDashboard>('/api/business/finance/dashboard'));
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : '财务看板加载失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const askFinanceStaff = async () => {
    const ok = await invokeDigitalEmployee(
      'intent-assess',
      '【财务简报】请基于 ERP 发票与收付款数据做一次资金风险简报：\n' +
        '- 应收账龄结构与超期客户\n- 多币种敞口与垫资占用\n- 客户信用集中度\n' +
        '- 输出：三个最需要本周处理的风险点 + 建议动作',
      { title: '财务简报', subtitle: '财务经营顾问 · 资金风险三件事' },
    );
    if (!ok) {
      import('sonner').then(({ toast }) => toast.error('未找到可用工作台'));
    }
  };

  return (
    <PageShell
      // 财务驾驶舱是多列看板，宽屏下不该被 1280 卡住（用户反馈：没填满屏幕）
      maxWidth="full"
      title="财务驾驶舱"
      subtitle="资金风险视图 · 应收/敞口/垫资（呈现与预警，不做记账）"
      badge="轻财务"
      actions={
        <>
          <Button variant="outline" size="sm" onClick={() => void load()}>
            <RefreshCw className="mr-1.5 size-3.5" />
            刷新
          </Button>
          <Button size="sm" onClick={() => void askFinanceStaff()}>
            <PieChart className="mr-1.5 size-3.5" />
            让财务岗出简报
          </Button>
        </>
      }
    >
      {loading && (
        <div className="flex items-center justify-center gap-2 rounded-xl border border-dashed py-16 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" />
          正在聚合发票与收付款…
        </div>
      )}

      {error && (
        <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">
          <p>{error}</p>
          <Button size="sm" variant="outline" className="mt-2" onClick={() => void load()}>
            重试
          </Button>
        </div>
      )}

      {data && !data.has_data && (
        <div className="rounded-xl border border-dashed px-6 py-16 text-center text-sm text-muted-foreground">
          还没有发票与收付款数据。
          <p className="mt-1 text-xs">在外贸 ERP 里录入发票/收付款后，这里自动生成资金视图。</p>
        </div>
      )}

      {data && data.has_data && (
        <div className="flex min-h-[calc(100vh-190px)] flex-col gap-4">
          {/* 头排：应收总额 + 垫资 */}
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="rounded-xl border bg-card px-4 py-3">
              <p className="flex items-center gap-1 text-xs text-muted-foreground">
                <Coins className="size-3.5" />
                应收总额（折 CNY）
              </p>
              <p className="mt-1 text-2xl font-semibold tabular-nums">
                ¥{wan(data.receivable.total_cny)}
              </p>
            </div>
            <div className="rounded-xl border bg-card px-4 py-3">
              <p className="flex items-center gap-1 text-xs text-muted-foreground">
                <Wallet className="size-3.5" />
                垫资占用（付款-收款净额）
              </p>
              <p
                className={`mt-1 text-2xl font-semibold tabular-nums ${
                  data.advance_occupied_cny > data.receivable.total_cny * 0.5
                    ? 'text-amber-600'
                    : ''
                }`}
              >
                ¥{wan(data.advance_occupied_cny)}
              </p>
            </div>
            <div className="rounded-xl border bg-card px-4 py-3">
              <p className="flex items-center gap-1 text-xs text-muted-foreground">
                <AlertTriangle className="size-3.5" />
                90+ 天超期
              </p>
              <p
                className={`mt-1 text-2xl font-semibold tabular-nums ${
                  data.receivable.buckets['90+'] > 0 ? 'text-red-600' : ''
                }`}
              >
                ¥{wan(data.receivable.buckets['90+'] ?? 0)}
              </p>
            </div>
          </div>

          <div className="grid flex-1 auto-rows-fr gap-4 lg:grid-cols-2">
            {/* 应收账龄 */}
            <div className="flex h-full flex-col rounded-xl border bg-card p-4">
              <h3 className="text-sm font-semibold">应收账龄结构</h3>
              <div className="mt-3 space-y-2">
                {(['0-30', '31-60', '61-90', '90+'] as const).map((k) => {
                  const v = data.receivable.buckets[k] ?? 0;
                  const pct =
                    data.receivable.total_cny > 0
                      ? Math.round((v / data.receivable.total_cny) * 100)
                      : 0;
                  return (
                    <div key={k} className="flex items-center gap-2">
                      <span className="w-14 text-xs text-muted-foreground">{k} 天</span>
                      <div className="h-2.5 flex-1 overflow-hidden rounded-full bg-muted">
                        <div
                          className={`h-full rounded-full ${
                            k === '90+'
                              ? 'bg-red-500'
                              : k === '61-90'
                                ? 'bg-amber-500'
                                : 'bg-emerald-500'
                          }`}
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                      <span className="w-20 text-right text-xs tabular-nums">
                        ¥{wan(v)}
                      </span>
                    </div>
                  );
                })}
              </div>
              {data.receivable.overdue_top.length > 0 && (
                <div className="mt-4 border-t pt-3">
                  <p className="text-xs font-semibold text-red-600">超期待催收（Top）</p>
                  <div className="mt-2 space-y-1.5">
                    {data.receivable.overdue_top.map((o) => (
                      <div key={o.invoice_no} className="flex items-center gap-2 text-xs">
                        <span className="rounded bg-red-50 px-1.5 py-0.5 font-mono text-[10px] text-red-700">
                          {o.overdue_days}天
                        </span>
                        <span className="min-w-0 flex-1 truncate">{o.partner}</span>
                        <span className="tabular-nums text-muted-foreground">
                          {o.currency} {o.outstanding.toLocaleString('zh-CN')}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* 多币种敞口 */}
            <div className="flex h-full flex-col rounded-xl border bg-card p-4">
              <h3 className="text-sm font-semibold">多币种敞口</h3>
              {data.exposure.length === 0 ? (
                <p className="mt-3 text-xs text-muted-foreground">暂无在途外币敞口</p>
              ) : (
                <table className="mt-3 w-full text-xs">
                  <thead>
                    <tr className="border-b text-left text-muted-foreground">
                      <th className="py-1.5 font-medium">币种</th>
                      <th className="py-1.5 text-right font-medium">应收</th>
                      <th className="py-1.5 text-right font-medium">应付(流出)</th>
                      <th className="py-1.5 text-right font-medium">净敞口(CNY)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.exposure.map((e) => (
                      <tr key={e.currency} className="border-b last:border-0">
                        <td className="py-1.5 font-medium">{e.currency}</td>
                        <td className="py-1.5 text-right tabular-nums">
                          {e.receivable.toLocaleString('zh-CN')}
                        </td>
                        <td className="py-1.5 text-right tabular-nums text-muted-foreground">
                          {e.payable.toLocaleString('zh-CN')}
                        </td>
                        <td
                          className={`py-1.5 text-right font-semibold tabular-nums ${
                            Math.abs(e.net_cny) > 1000000 ? 'text-amber-600' : ''
                          }`}
                        >
                          {e.net_cny >= 0 ? '' : '-'}¥{wan(Math.abs(e.net_cny))}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>

            {/* 客户集中度 */}
            <div className="flex h-full flex-col rounded-xl border bg-card p-4">
              <h3 className="text-sm font-semibold">客户信用集中度（应收 Top5）</h3>
              {data.concentration.length === 0 ? (
                <p className="mt-3 text-xs text-muted-foreground">暂无应收分布</p>
              ) : (
                <div className="mt-3 space-y-2">
                  {data.concentration.map((cp) => (
                    <div key={cp.partner} className="flex items-center gap-2 text-xs">
                      <span className="w-40 truncate" title={cp.partner}>
                        {cp.partner}
                      </span>
                      <div className="h-2 flex-1 overflow-hidden rounded-full bg-muted">
                        <div
                          className={`h-full rounded-full ${
                            cp.pct >= 40 ? 'bg-red-500' : cp.pct >= 25 ? 'bg-amber-500' : 'bg-sky-500'
                          }`}
                          style={{ width: `${Math.min(100, cp.pct)}%` }}
                        />
                      </div>
                      <span className="w-24 text-right tabular-nums text-muted-foreground">
                        {cp.pct}% · ¥{wan(cp.amount_cny)}
                      </span>
                    </div>
                  ))}
                  <p className="text-[10px] text-muted-foreground">
                    单客户 ≥40% 标红：坏账一单伤全局，建议分散或买信保。
                  </p>
                </div>
              )}
            </div>

            {/* 付款计划 */}
            <div className="flex h-full flex-col rounded-xl border bg-card p-4">
              <h3 className="flex items-center gap-1 text-sm font-semibold">
                <Clock3 className="size-4 text-muted-foreground" />
                未来 30 天到期（催收提醒）
              </h3>
              {data.upcoming_due.length === 0 ? (
                <p className="mt-3 text-xs text-muted-foreground">近 30 天无到期应收</p>
              ) : (
                <div className="mt-3 space-y-1.5">
                  {data.upcoming_due.map((d) => (
                    <div key={d.invoice_no} className="flex items-center gap-2 text-xs">
                      <span className="rounded bg-sky-50 px-1.5 py-0.5 font-mono text-[10px] text-sky-700">
                        {d.due_date.slice(5, 10)}
                      </span>
                      <span className="min-w-0 flex-1 truncate">{d.partner}</span>
                      <span className="tabular-nums text-muted-foreground">
                        {d.currency} {d.outstanding.toLocaleString('zh-CN')}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          <p className="text-[10px] leading-4 text-muted-foreground">{data.fx_note}。
            口径：应收=销售发票未付部分；垫资=历史付款-收款净额；应付敞口按采购付款流出近似。记账与报税不在本系统范围。
          </p>
        </div>
      )}
    </PageShell>
  );
}
