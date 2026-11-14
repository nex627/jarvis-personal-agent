/**
 * 单证中心（T39 / `/documents`）
 *
 *   跨订单集中视图：状态/到期/缺失筛选 + 订单维度分组 + 齐套分数与缺件清单 +
 *   批量催办提示。数据源与订单中心「物流与单证」Tab 完全同源
 *   （/api/business/documents），可见性继承订单域。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  CalendarClock,
  ClipboardList,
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
  getDocumentStats,
  listDocumentAlerts,
  listDocumentTypes,
  listDocuments,
  resolveDocumentAlert,
  scoreTone,
  statusLabelOf,
  type DocumentStats,
  type TradeDocument,
} from '@/services/documents-api';

const STATUS_FILTERS = [
  { value: 'all', label: '全部状态' },
  { value: 'pending_review', label: '待审核' },
  { value: 'issued', label: '已签发' },
  { value: 'draft', label: '草稿' },
  { value: 'rejected', label: '已驳回' },
  { value: 'archived', label: '已归档' },
];

const STATUS_CLASS: Record<string, string> = {
  draft: 'bg-slate-100 text-slate-600',
  pending_review: 'bg-amber-100 text-amber-700',
  issued: 'bg-emerald-100 text-emerald-700',
  archived: 'bg-slate-200 text-slate-600',
  rejected: 'bg-rose-100 text-rose-700',
  superseded: 'bg-slate-100 text-slate-400',
};

interface OrderGroup {
  orderId: string;
  orderNo: string;
  customerName: string;
  shipDate: string | null;
  docs: TradeDocument[];
}

export function DocumentsCenterPage() {
  const [docs, setDocs] = useState<TradeDocument[]>([]);
  const [stats, setStats] = useState<DocumentStats | null>(null);
  const [alerts, setAlerts] = useState<Array<{ id: number; title: string; detail: string }>>([]);
  const [types, setTypes] = useState<Array<{ code: string; name: string }>>([]);
  const [status, setStatus] = useState('all');
  const [docType, setDocType] = useState('');
  const [expiringIn, setExpiringIn] = useState('');
  const [keyword, setKeyword] = useState('');
  const [loading, setLoading] = useState(true);
  const [selectedOrder, setSelectedOrder] = useState<string>('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [listRes, statsRes, typesRes, alertRes] = await Promise.all([
        listDocuments({
          review_status: status === 'all' ? undefined : status,
          doc_type: docType || undefined,
          expiring_in: expiringIn ? Number(expiringIn) : undefined,
          q: keyword.trim() || undefined,
          page_size: 200,
        }),
        getDocumentStats().catch(() => null),
        listDocumentTypes().catch(() => ({ types: [] })),
        listDocumentAlerts().catch(() => ({ alerts: [] })),
      ]);
      setDocs(listRes.documents ?? []);
      setStats(statsRes ?? null);
      setTypes(typesRes.types ?? []);
      setAlerts(alertRes.alerts ?? []);
    } catch (err) {
      toast.error(`单证加载失败：${(err as Error).message}`);
    } finally {
      setLoading(false);
    }
  }, [status, docType, expiringIn, keyword]);

  useEffect(() => {
    void load();
  }, [load]);

  const groups = useMemo<OrderGroup[]>(() => {
    const map = new Map<string, OrderGroup>();
    for (const doc of docs) {
      const key = doc.order_id;
      const group =
        map.get(key) ??
        {
          orderId: key,
          orderNo: String(doc.order_no ?? key.slice(0, 8)),
          customerName: String(doc.customer_name ?? '—'),
          shipDate: doc.ship_date ?? null,
          docs: [],
        };
      group.docs.push(doc);
      map.set(key, group);
    }
    return [...map.values()];
  }, [docs]);

  /** 订单维度齐套估算：已签发类型数 / 该订单出现过的必备类型数（明细以订单面板为准） */
  const orderScore = (group: OrderGroup): number => {
    const issued = new Set(group.docs.filter((d) => d.review_status === 'issued').map((d) => d.doc_type));
    const all = new Set(group.docs.map((d) => d.doc_type));
    if (all.size === 0) return 0;
    return Math.round((issued.size / all.size) * 1000) / 10;
  };

  const needFollowUp = groups.filter((g) => g.docs.some((d) => d.review_status !== 'issued'));

  return (
    <div className="mx-auto w-full max-w-[1400px] space-y-4 p-4">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold text-foreground">单证中心</h1>
          <p className="mt-0.5 text-[11px] text-muted-foreground">
            跨订单查看报关与收汇单证：齐套情况、到期风险、审核状态与一键生成
          </p>
        </div>
        <Button size="sm" variant="outline" className="h-8 text-[11px]" onClick={() => void load()}>
          <RefreshCw className="mr-1 size-3" /> 刷新
        </Button>
      </header>

      {/* 四个数字卡 */}
      <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard
          icon={ClipboardList}
          label="待审核"
          value={stats?.pending_review ?? 0}
          hint="提交后待审核的单证"
          tone="text-amber-600"
        />
        <StatCard
          icon={CalendarClock}
          label="30 天内到期"
          value={stats?.expiring_30d ?? 0}
          hint="CO / 许可证 / 保险单"
          tone="text-rose-600"
        />
        <StatCard
          icon={ShieldAlert}
          label="齐套缺口"
          value={stats?.checklist_gaps ?? 0}
          hint="必备单证未齐的订单数"
          tone="text-[#966733]"
        />
        <StatCard
          icon={FileCheck2}
          label="本月已签发"
          value={stats?.issued_this_month ?? 0}
          hint="审核通过的签发件"
          tone="text-emerald-600"
        />
      </section>

      {/* 催办提示（到期/缺失提醒，来自 org_alerts） */}
      {alerts.length > 0 && (
        <section className="rounded-xl border border-amber-200 bg-amber-50/70 p-3">
          <p className="flex items-center gap-1.5 text-[11px] font-medium text-amber-800">
            <AlertTriangle className="size-3.5" /> 需要催办 {alerts.length} 条
          </p>
          <div className="mt-1 space-y-1">
            {alerts.slice(0, 5).map((alert) => (
              <div key={alert.id} className="flex items-start gap-2 text-[11px] text-amber-800">
                <span className="min-w-0 flex-1 truncate">
                  {alert.title}
                  <span className="ml-1 text-amber-700/70">{alert.detail}</span>
                </span>
                <button
                  type="button"
                  className="shrink-0 underline decoration-dotted"
                  onClick={() => {
                    void resolveDocumentAlert(alert.id)
                      .then(() => load())
                      .catch((err: Error) => toast.error(err.message));
                  }}
                >
                  标记已处理
                </button>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* 筛选 */}
      <section className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-card p-3">
        <select
          value={status}
          onChange={(e) => setStatus(e.target.value)}
          aria-label="按状态筛选"
          className="h-8 rounded-md border border-border bg-background px-2 text-xs"
        >
          {STATUS_FILTERS.map((item) => (
            <option key={item.value} value={item.value}>
              {item.label}
            </option>
          ))}
        </select>
        <select
          value={docType}
          onChange={(e) => setDocType(e.target.value)}
          aria-label="按类型筛选"
          className="h-8 rounded-md border border-border bg-background px-2 text-xs"
        >
          <option value="">全部类型</option>
          {types.map((type) => (
            <option key={type.code} value={type.code}>
              {type.name}
            </option>
          ))}
        </select>
        <select
          value={expiringIn}
          onChange={(e) => setExpiringIn(e.target.value)}
          aria-label="按到期筛选"
          className="h-8 rounded-md border border-border bg-background px-2 text-xs"
        >
          <option value="">到期不限</option>
          <option value="7">7 天内到期</option>
          <option value="15">15 天内到期</option>
          <option value="30">30 天内到期</option>
        </select>
        <Input
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
          placeholder="搜单证号 / 名称 / 订单号"
          className="h-8 w-56 text-xs"
        />
        <span className="ml-auto text-[10px] text-muted-foreground">
          共 {docs.length} 张 · {groups.length} 票订单
          {needFollowUp.length > 0 ? ` · ${needFollowUp.length} 票待跟进` : ''}
        </span>
      </section>

      {loading ? (
        <div className="flex items-center justify-center gap-2 py-12 text-xs text-muted-foreground">
          <Loader2 className="size-4 animate-spin" /> 正在读取单证…
        </div>
      ) : groups.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border px-4 py-12 text-center text-xs text-muted-foreground">
          没有匹配的单证。可到
          <Link to="/orders" className="mx-1 underline decoration-dotted">
            订单中心
          </Link>
          在订单详情里登记或生成单证。
        </div>
      ) : (
        <div className="space-y-2">
          {groups.map((group) => {
            const score = orderScore(group);
            const tone = scoreTone(score);
            const expanded = selectedOrder === group.orderId;
            return (
              <article key={group.orderId} className="rounded-xl border border-border bg-card">
                <button
                  type="button"
                  className="flex w-full flex-wrap items-center gap-2 px-3 py-2.5 text-left"
                  onClick={() => setSelectedOrder(expanded ? '' : group.orderId)}
                >
                  <FileText className="size-3.5 text-muted-foreground" />
                  <b className="text-xs text-foreground">{group.orderNo}</b>
                  <span className="text-[11px] text-muted-foreground">{group.customerName}</span>
                  {group.shipDate ? (
                    <span className="text-[10px] text-muted-foreground">船期 {String(group.shipDate).slice(0, 10)}</span>
                  ) : null}
                  <span className="ml-auto flex items-center gap-2">
                    <span className="text-[10px] text-muted-foreground">{group.docs.length} 张单证</span>
                    <span
                      className={`rounded-full px-2 py-0.5 text-[9px] font-medium ${
                        tone === 'ok'
                          ? 'bg-emerald-100 text-emerald-700'
                          : tone === 'warn'
                            ? 'bg-amber-100 text-amber-700'
                            : 'bg-rose-100 text-rose-700'
                      }`}
                    >
                      齐套 {score}%
                    </span>
                    <span className="text-[10px] text-muted-foreground">{expanded ? '收起' : '展开'}</span>
                  </span>
                </button>

                <div className="flex flex-wrap gap-1.5 border-t border-border/60 px-3 py-2">
                  {group.docs.map((doc) => (
                    <span
                      key={doc.id}
                      className={`rounded px-1.5 py-0.5 text-[9px] ${
                        STATUS_CLASS[doc.review_status] ?? 'bg-muted text-muted-foreground'
                      }`}
                      title={`${doc.doc_type_name} · ${statusLabelOf(doc.review_status)}`}
                    >
                      {doc.doc_type_name}
                      {doc.doc_no ? ` ${doc.doc_no}` : ''}
                    </span>
                  ))}
                </div>

                {expanded ? (
                  <div className="border-t border-border/60 p-3">
                    <DocumentOrderPanel
                      orderId={group.orderId}
                      orderNo={group.orderNo}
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
  icon: typeof ClipboardList;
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
