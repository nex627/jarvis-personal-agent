/**
 * 单证中心（T39 / `/documents`）— 2026-11-20 改为**订单驱动**
 *
 * 为什么要改：这一页原来是「先拉单证、再按订单分组」，而 `trade_order_documents`
 * 当前是 0 行 —— 即使把订单源接到 Odoo（318 单），页面也只会显示「没有匹配的单证」。
 * 真正要回答的问题是「这些出口单里，哪些缺件、缺什么」，所以主键换成订单：
 *
 *   订单源（Odoo sale.order / 本地表） → 逐单齐套分数 + 缺件清单 → 点开做检查/生成
 *
 * 齐套判定、状态机、生成件仍全部在引擎侧（/api/business/documents），本页只负责呈现。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CalendarClock,
  FileCheck2,
  FileText,
  Loader2,
  RefreshCw,
  ShieldAlert,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { DocumentOrderPanel } from '@/components/documents/DocumentOrderPanel';
import {
  getDocumentBoard,
  getDocumentStats,
  listDocumentTypes,
  scoreTone,
  type DocBoardOrder,
  type DocumentStats,
} from '@/services/documents-api';

const TONE_CLASS: Record<string, string> = {
  ok: 'bg-emerald-100 text-emerald-700',
  warn: 'bg-amber-100 text-amber-700',
  bad: 'bg-rose-100 text-rose-700',
};

export function DocumentsCenterPage() {
  const [board, setBoard] = useState<DocBoardOrder[]>([]);
  const [source, setSource] = useState<'odoo' | 'local'>('local');
  const [gaps, setGaps] = useState(0);
  const [stats, setStats] = useState<DocumentStats | null>(null);
  const [types, setTypes] = useState<Array<{ code: string; name: string }>>([]);
  const [keyword, setKeyword] = useState('');
  const [loading, setLoading] = useState(true);
  const [expanded, setExpanded] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [boardRes, statsRes, typesRes] = await Promise.all([
        getDocumentBoard({ q: keyword.trim() || undefined, limit: 500 }),
        getDocumentStats().catch(() => null),
        listDocumentTypes().catch(() => ({ types: [] })),
      ]);
      setBoard(boardRes.orders ?? []);
      setSource(boardRes.source);
      setGaps(boardRes.gaps ?? 0);
      setStats(statsRes ?? null);
      setTypes(typesRes.types ?? []);
    } catch (err) {
      toast.error(`单证加载失败：${(err as Error).message}`);
    } finally {
      setLoading(false);
    }
  }, [keyword]);

  useEffect(() => {
    void load();
  }, [load]);

  /** 单证类型 code → 中文名（缺件清单里显示人话，不显示 commercial_invoice） */
  const typeName = useMemo(() => {
    const map = new Map<string, string>();
    for (const t of types) map.set(t.code, t.name);
    return (code: string) => map.get(code) ?? code;
  }, [types]);

  const complete = Math.max(0, board.length - gaps);

  return (
    <div className="mx-auto w-full max-w-[1400px] space-y-4 p-4">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold text-foreground">单证中心</h1>
          <p className="mt-0.5 text-[11px] text-muted-foreground">
            按订单看报关与收汇单证齐套情况，缺口直接指到缺哪一份
          </p>
        </div>
        <div className="flex items-center gap-2">
          <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] text-muted-foreground">
            订单源：{source === 'odoo' ? 'Odoo 销售订单' : '本地订单'}
          </span>
          <Button size="sm" variant="outline" className="h-8 text-[11px]" onClick={() => void load()}>
            <RefreshCw className="mr-1 size-3" /> 刷新
          </Button>
        </div>
      </header>

      <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard
          icon={FileText}
          label="订单总数"
          value={board.length}
          hint="当前订单源里可核的单"
          tone="text-foreground"
        />
        <StatCard
          icon={ShieldAlert}
          label="齐套缺口"
          value={gaps}
          hint="有必备件未签发的订单"
          tone="text-[#966733]"
        />
        <StatCard
          icon={FileCheck2}
          label="已齐套"
          value={complete}
          hint="必备单证全部签发"
          tone="text-emerald-600"
        />
        <StatCard
          icon={CalendarClock}
          label="30 天内到期"
          value={stats?.expiring_30d ?? 0}
          hint="CO / 许可证 / 保险单"
          tone="text-rose-600"
        />
      </section>

      <section className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-card p-3">
        <Input
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
          placeholder="搜订单号 / 客户"
          className="h-8 w-64 text-xs"
        />
        {source === 'local' && board.length === 0 ? (
          <span className="flex items-center gap-1 text-[11px] text-amber-700">
            <AlertTriangle className="size-3.5" /> 本地订单表为空，切到 Odoo 订单源（DOC_ORDER_SOURCE=odoo）才有数据
          </span>
        ) : (
          <span className="ml-auto text-[10px] text-muted-foreground">
            共 {board.length} 单 · {gaps} 单有缺口
          </span>
        )}
      </section>

      {loading ? (
        <div className="flex items-center justify-center gap-2 py-12 text-xs text-muted-foreground">
          <Loader2 className="size-4 animate-spin" /> 正在核对订单齐套…
        </div>
      ) : board.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border px-4 py-12 text-center text-xs text-muted-foreground">
          {source === 'odoo'
            ? 'Odoo 里还没有已确认的销售订单（报价单不计入单证齐套）。确认订单后这里会自动出现。'
            : '本地订单表为空。把 DOC_ORDER_SOURCE 切到 odoo 可读 Odoo 销售订单。'}
        </div>
      ) : (
        <div className="space-y-2">
          {board.map((order) => {
            const tone = scoreTone(order.score);
            const open = expanded === order.order_id;
            return (
              <article key={order.order_id} className="rounded-xl border border-border bg-card">
                <button
                  type="button"
                  className="flex w-full flex-wrap items-center gap-2 px-3 py-2.5 text-left"
                  onClick={() => setExpanded(open ? '' : order.order_id)}
                >
                  <FileText className="size-3.5 text-muted-foreground" />
                  <b className="text-xs text-foreground">{order.order_no ?? order.order_id}</b>
                  <span className="text-[11px] text-muted-foreground">{order.customer_name ?? '—'}</span>
                  {order.destination ? (
                    <span className="rounded bg-muted px-1.5 py-0.5 text-[9px] text-muted-foreground">
                      {order.destination}
                    </span>
                  ) : null}
                  {order.delivery_term ? (
                    <span className="rounded bg-muted px-1.5 py-0.5 text-[9px] text-muted-foreground">
                      {order.delivery_term}
                    </span>
                  ) : null}
                  {order.ship_date ? (
                    <span className="text-[10px] text-muted-foreground">
                      船期 {String(order.ship_date).slice(0, 10)}
                    </span>
                  ) : null}
                  <span className="ml-auto flex items-center gap-2">
                    {order.missing.length > 0 ? (
                      <span className="hidden max-w-[360px] truncate text-[10px] text-rose-600 sm:inline">
                        缺：{order.missing.map(typeName).join('、')}
                      </span>
                    ) : (
                      <span className="hidden text-[10px] text-emerald-600 sm:inline">齐套</span>
                    )}
                    <span
                      className={`rounded-full px-2 py-0.5 text-[9px] font-medium ${
                        TONE_CLASS[tone] ?? 'bg-muted text-muted-foreground'
                      }`}
                    >
                      {order.score}%
                    </span>
                    <span className="text-[10px] text-muted-foreground">{open ? '收起' : '展开'}</span>
                  </span>
                </button>

                {order.issues.length > 0 ? (
                  <div className="flex flex-wrap gap-1.5 border-t border-border/60 px-3 py-2">
                    {order.issues.map((issue, idx) => (
                      <span
                        key={`${order.order_id}-${idx}`}
                        className={`rounded px-1.5 py-0.5 text-[9px] ${
                          issue.severity === 'severe'
                            ? 'bg-rose-50 text-rose-700'
                            : 'bg-amber-50 text-amber-700'
                        }`}
                      >
                        {issue.message}
                      </span>
                    ))}
                  </div>
                ) : null}

                {open ? (
                  <div className="border-t border-border/60 p-3">
                    <DocumentOrderPanel
                      orderId={order.order_id}
                      orderNo={order.order_no ?? order.order_id}
                      onChanged={() => void load()}
                    />
                  </div>
                ) : null}
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}

function StatCard({
  icon: Icon,
  label,
  value,
  hint,
  tone,
}: {
  icon: typeof FileText;
  label: string;
  value: number;
  hint: string;
  tone: string;
}): React.ReactElement {
  return (
    <div className="rounded-xl border border-border bg-card p-3">
      <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
        <Icon className={`size-3.5 ${tone}`} /> {label}
      </p>
      <p className="mt-1 text-xl font-semibold text-foreground">{value}</p>
      <p className="text-[10px] text-muted-foreground">{hint}</p>
    </div>
  );
}

export default DocumentsCenterPage;
