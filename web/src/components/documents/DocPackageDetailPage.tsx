/**
 * 单证包详情（`/documents/packages/:orderId`，原型 `docPackageDetailPage`）
 *
 * 路由参数用 **orderId**（主键）而不是派生包号：包号 `DOC-{order_no}` 里带订单号，
 * 订单号可能含 `/`、空格，塞进 URL 再解析回来容易错位；orderId 稳定。
 *
 * 齐套百分比**只认一个来源**：`checkOrderDocuments(orderId)` 的实时结果。
 * 不用 board 的 score —— board 是批量算的，可能滞后，一页里两个百分比会打架
 * （顶部环形图 80% + 面板 75%，用户第一反应是"这系统不准"）。
 * board 在本页只用于取订单头（客户/目的地/条款/金额/船期）。
 *
 * 4 个页签的能力来源：
 *   单证清单 → 直接嵌 `DocumentOrderPanel`（生成/登记/送审/签发/驳回/归档/重新签发，能力超集）
 *   生成记录 → 单证列表的 version + created_at（含已被替代的历史版本）
 *   审核记录 → 单证列表的 review_status / reviewed_by / reviewed_at / reject_reason
 *   关联信息 → 订单头 + 关联单据入口
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  Download,
  FileStack,
  Loader2,
  RefreshCw,
  Send,
  Sparkles,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { CARD, EmptyHint, PageBody } from '@/components/biz/ui';
import { DocumentOrderPanel } from './DocumentOrderPanel';
import {
  checkOrderDocuments,
  getDocumentBoard,
  listDocumentTypes,
  listDocuments,
  statusLabelOf,
  type CompletenessResult,
  type DocBoardOrder,
  type DocumentType,
  type TradeDocument,
} from '@/services/documents-api';
import { DOC_PACKAGE_STATUS_CLASS, fmtMoney, todayLocal } from './doc-package';

type Tab = 'docs' | 'records' | 'audit' | 'related';

const TABS: Array<{ key: Tab; label: string }> = [
  { key: 'docs', label: '单证清单' },
  { key: 'records', label: '生成记录' },
  { key: 'audit', label: '审核记录' },
  { key: 'related', label: '关联信息' },
];

export function DocPackageDetailPage() {
  const { orderId: rawId } = useParams<{ orderId: string }>();
  const orderId = rawId ? decodeURIComponent(rawId) : '';
  const navigate = useNavigate();

  const [order, setOrder] = useState<DocBoardOrder | null>(null);
  const [check, setCheck] = useState<CompletenessResult | null>(null);
  const [docs, setDocs] = useState<TradeDocument[]>([]);
  const [types, setTypes] = useState<DocumentType[]>([]);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [tab, setTab] = useState<Tab>('docs');

  const load = useCallback(async () => {
    if (!orderId) return;
    setLoading(true);
    try {
      const [boardRes, checkRes, docsRes, typesRes] = await Promise.allSettled([
        getDocumentBoard({ limit: 500 }),
        checkOrderDocuments(orderId),
        listDocuments({ order_id: orderId, page_size: 200, include_superseded: true }),
        listDocumentTypes(),
      ]);

      if (boardRes.status === 'fulfilled') {
        const hit = (boardRes.value.orders ?? []).find((o) => o.order_id === orderId) ?? null;
        setOrder(hit);
        setNotFound(!hit);
      }
      if (checkRes.status === 'fulfilled') setCheck(checkRes.value.check ?? null);
      if (docsRes.status === 'fulfilled') setDocs(docsRes.value.documents ?? []);
      if (typesRes.status === 'fulfilled') setTypes(typesRes.value.types ?? []);

      // 订单头拿不到就是真找不到（其余接口失败只影响各自区块）
      if (boardRes.status === 'rejected') throw new Error(String(boardRes.reason));
    } catch (err) {
      toast.error(`单证包加载失败：${(err as Error).message}`);
    } finally {
      setLoading(false);
    }
  }, [orderId]);

  useEffect(() => {
    void load();
  }, [load]);

  /** code → 中文名：缺件清单直接写「提单 B/L」，不把 bill_of_lading 丢给业务看 */
  const typeName = useMemo(() => {
    const map = new Map(types.map((t) => [t.code, t.name]));
    return (code: string) => map.get(code) ?? code;
  }, [types]);

  /** 齐套真值：优先实时检查结果，其次 board 的批量结果 */
  const progress = useMemo(() => {
    const total = check?.required.length ?? order?.required.length ?? 0;
    const done = check?.issued.length ?? order?.issued.length ?? 0;
    const missing = check?.missing ?? order?.missing ?? [];
    return {
      total,
      done,
      missing,
      pct: total === 0 ? 0 : Math.round((done / total) * 100),
      complete: total > 0 && done >= total,
    };
  }, [check, order]);

  const today = todayLocal();
  const due = order?.ship_date ? String(order.ship_date).slice(0, 10) : null;
  const overdue = !progress.complete && !!due && due < today;
  const pendingReview = docs.filter((d) => d.review_status === 'pending_review').length;

  /** 状态口径与列表页一致（这里只用于 hero 上的徽标，不重复实现筛选） */
  const statusLabel = progress.complete
    ? '已齐套'
    : pendingReview > 0
      ? '待送审'
      : overdue
        ? '逾期'
        : progress.total - progress.done >= 2
          ? '缺单证'
          : '待完善';

  if (loading) {
    return (
      <PageBody>
        <div className="flex items-center justify-center gap-2 py-20 text-xs text-muted-foreground">
          <Loader2 className="size-4 animate-spin" /> 正在读取单证包…
        </div>
      </PageBody>
    );
  }

  if (notFound || !order) {
    return (
      <PageBody>
        <div className={[CARD, 'overflow-hidden'].join(' ')}>
          <EmptyHint
            title="单证包不存在"
            hint="这个订单可能已取消，或不在当前订单源里。单证包随订单生成，不能单独创建。"
            action={
              <Button size="sm" variant="outline" className="h-8 text-[11px]" onClick={() => navigate('/documents')}>
                <ArrowLeft className="mr-1 size-3" /> 返回单证包列表
              </Button>
            }
          />
        </div>
      </PageBody>
    );
  }

  const pkgId = `DOC-${order.order_no ?? order.order_id}`;

  return (
    <PageBody>
      {/* hero：原型 entity-hero 的同构（头像 + kicker + 标题 + 徽标 + 副行 + 右侧动作） */}
      <section className={[CARD, 'p-5'].join(' ')}>
        <div className="flex flex-wrap items-start gap-4">
          <div className="grid size-11 shrink-0 place-items-center rounded-xl bg-accent text-accent-foreground">
            <FileStack className="size-5" aria-hidden />
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-[11px] uppercase tracking-wider text-muted-foreground">
              DOCUMENT PACKAGE · {pkgId} · {order.order_no ?? order.order_id}
            </p>
            <h1 className="mt-1 flex flex-wrap items-center gap-2 text-lg font-semibold text-foreground">
              {order.customer_name ?? '未命名客户'}
              <span
                className={[
                  'inline-flex rounded-full px-2 py-0.5 text-[10px] font-medium',
                  DOC_PACKAGE_STATUS_CLASS[statusLabel],
                ].join(' ')}
              >
                {statusLabel}
              </span>
              <span
                className={[
                  'inline-flex rounded-full px-2 py-0.5 text-[10px] font-medium',
                  progress.complete ? 'bg-success-bg text-success' : 'bg-warning-bg text-warning',
                ].join(' ')}
              >
                {progress.done} / {progress.total || '—'} 已生成
              </span>
            </h1>
            <p className="mt-1 text-[11px] text-muted-foreground">
              {[order.destination, order.delivery_term, due ? `到期 ${due}` : null]
                .filter(Boolean)
                .join(' · ')}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="outline" className="h-8 text-[11px]" onClick={() => navigate('/documents')}>
              <ArrowLeft className="mr-1 size-3" /> 返回列表
            </Button>
            <Button
              size="sm"
              variant="outline"
              className="h-8 text-[11px]"
              onClick={() =>
                toast.info('批量下载待接入：当前可到「单证清单」逐份打开后打印为 PDF')
              }
            >
              <Download className="mr-1 size-3" /> 下载全部
            </Button>
            <Button
              size="sm"
              variant="outline"
              className="h-8 text-[11px]"
              onClick={() => {
                setTab('docs');
                toast.info(
                  progress.missing.length > 0
                    ? `还缺 ${progress.missing.length} 份，到下方清单逐份生成（批量生成会掩盖单份失败）`
                    : '必备单证已齐，无需生成',
                );
              }}
            >
              <Sparkles className="mr-1 size-3" /> 生成缺失
            </Button>
            <Button
              size="sm"
              className="h-8 text-[11px]"
              onClick={() => {
                setTab('docs');
                toast.info('在下方清单选择单证后「提交审核」；制单人不能审核自己制的单');
              }}
            >
              <Send className="mr-1 size-3" /> 提交审核
            </Button>
            <Button size="sm" variant="ghost" className="h-8 text-[11px]" onClick={() => void load()}>
              <RefreshCw className="size-3" />
            </Button>
          </div>
        </div>
      </section>

      {/* 齐套进度卡：环形图 + 缺哪几份 + 进度条 + 单证 tag 行（原型 card-body 四件套） */}
      <section className={[CARD, 'p-5'].join(' ')}>
        <div className="flex flex-wrap items-center gap-4">
          <div
            className="grid size-16 shrink-0 place-items-center rounded-full"
            style={{
              background: `conic-gradient(${
                progress.complete ? 'var(--success)' : 'var(--warning)'
              } 0 ${progress.pct}%, var(--secondary) ${progress.pct}% 100%)`,
            }}
            aria-label={`齐套进度 ${progress.pct}%`}
          >
            <div className="grid size-12 place-items-center rounded-full bg-card">
              <b
                className={[
                  'text-sm tabular-nums',
                  progress.complete ? 'text-success' : 'text-warning',
                ].join(' ')}
              >
                {progress.pct}%
              </b>
            </div>
          </div>

          <div className="min-w-[240px] flex-1">
            <p className="text-[13px] font-semibold text-foreground">
              齐套进度 {progress.done} / {progress.total || '—'}
            </p>
            <p className="mt-1 text-[11px] text-muted-foreground">
              {progress.total === 0
                ? '规则未命中：这张单的目的地/贸易条款没有匹配到必备单证清单，无法判定齐套。'
                : progress.missing.length > 0
                  ? `还缺：${progress.missing.map(typeName).join('、')}`
                  : '所有必需单证已生成，可以送审。'}
            </p>
            <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-secondary">
              <div
                className={['h-full rounded-full', progress.complete ? 'bg-success' : 'bg-warning'].join(' ')}
                style={{ width: `${progress.total === 0 ? 0 : Math.max(progress.pct, 2)}%` }}
              />
            </div>
          </div>
        </div>

        {/* 单证 tag 行独占一行：和进度文字并排会把中文单证名挤成竖排（实测 1440 宽下） */}
        <div className="mt-3 flex flex-wrap gap-1.5">
          {(check?.required ?? order?.required ?? []).map((code) => {
            const has = (check?.issued ?? order?.issued ?? []).includes(code);
            return (
              <span
                key={code}
                className={[
                  'rounded px-1.5 py-0.5 text-[10px] font-medium',
                  has ? 'bg-success-bg text-success' : 'bg-error-bg text-error',
                ].join(' ')}
              >
                {typeName(code)} {has ? '已生成' : '待生成'}
              </span>
            );
          })}
          {progress.total === 0 && (
            <span className="text-[10px] text-muted-foreground">无必备清单</span>
          )}
        </div>
      </section>

      <div className="flex flex-wrap items-center gap-1 border-b border-border/60">
        {TABS.map((t) => {
          const active = tab === t.key;
          return (
            <button
              key={t.key}
              type="button"
              onClick={() => setTab(t.key)}
              aria-current={active ? 'page' : undefined}
              className={[
                '-mb-px border-b-2 px-3 py-2 text-[13px] font-medium transition-colors',
                active
                  ? 'border-primary text-foreground'
                  : 'border-transparent text-muted-foreground hover:text-foreground',
              ].join(' ')}
            >
              {t.label}
              {t.key === 'docs' && docs.length > 0 && (
                <span className="ml-1 text-[10px] tabular-nums text-muted-foreground">{docs.length}</span>
              )}
            </button>
          );
        })}
      </div>

      {tab === 'docs' && (
        <section className={[CARD, 'p-4'].join(' ')}>
          <DocumentOrderPanel
            orderId={order.order_id}
            orderNo={order.order_no ?? order.order_id}
            onChanged={() => void load()}
          />
          <p className="mt-3 rounded-lg bg-secondary/60 px-3 py-2 text-[11px] text-muted-foreground">
            生成后仍需审核；提单与产地证一旦审核通过，修改会生成新版本并保留记录。
          </p>
        </section>
      )}

      {tab === 'records' && <RecordsTab docs={docs} />}
      {tab === 'audit' && <AuditTab docs={docs} />}
      {tab === 'related' && (
        <RelatedTab
          order={order}
          pkgId={pkgId}
          onOpenOrder={() => navigate('/orders/sales')}
        />
      )}
    </PageBody>
  );
}

/** 生成记录：单证的版本历史按时间倒排（含被替代的旧版本；草稿也是"生成过"的证据，不过滤） */
function RecordsTab({ docs }: { docs: TradeDocument[] }) {
  const entries = useMemo(() => {
    return [...docs].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  }, [docs]);

  if (entries.length === 0) {
    return (
      <div className={[CARD, 'overflow-hidden'].join(' ')}>
        <EmptyHint
          title="还没有生成记录"
          hint="生成第一份单证后，版本历史会出现在这里。版本号只在签发后修改时递增。"
        />
      </div>
    );
  }

  return (
    <section className={[CARD, 'p-4'].join(' ')}>
      <ol className="space-y-0">
        {entries.map((d) => {
          const superseded = d.review_status === 'superseded';
          return (
            <li key={d.id} className="flex gap-3 border-b border-border/50 py-2.5 last:border-b-0">
              <span
                className={[
                  'mt-1.5 size-2 shrink-0 rounded-full',
                  superseded ? 'bg-muted-foreground/40' : 'bg-brand-500',
                ].join(' ')}
              />
              <div className="min-w-0 flex-1">
                <p className="text-[13px] text-foreground">
                  <b>{d.doc_type_name}</b> 生成 v{d.version}
                  {d.doc_no ? ` · ${d.doc_no}` : ''}
                  {superseded && (
                    <span className="ml-1.5 rounded bg-secondary px-1.5 py-0.5 text-[9px] text-muted-foreground">
                      已被替代
                    </span>
                  )}
                </p>
                <p className="mt-0.5 text-[11px] text-muted-foreground">
                  {String(d.created_at).slice(0, 16).replace('T', ' ')} · {d.issuer ?? '—'} · {d.id}
                </p>
              </div>
              <span className="shrink-0 self-center text-[10px] text-muted-foreground">
                {statusLabelOf(d.review_status)}
              </span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/** 审核记录：制单 / 审核人 / 结果 / 时间 */
function AuditTab({ docs }: { docs: TradeDocument[] }) {
  const rows = useMemo(
    () => [...docs].sort((a, b) => String(a.doc_type).localeCompare(String(b.doc_type))),
    [docs],
  );

  if (rows.length === 0) {
    return (
      <div className={[CARD, 'overflow-hidden'].join(' ')}>
        <EmptyHint title="还没有可审核的单证" hint="生成单证后提交审核，审核结果会记录在这里。" />
      </div>
    );
  }

  const passed = rows.filter((d) => d.review_status === 'issued' || d.review_status === 'archived').length;

  return (
    <section className={[CARD, 'overflow-hidden'].join(' ')}>
      <div className="flex flex-wrap items-center gap-2 border-b border-border/60 px-5 py-3">
        <b className="text-[13px] text-foreground">审核状态</b>
        <span className="text-[11px] text-muted-foreground">
          通过 {passed} / {rows.length} 份
        </span>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left">
          <thead>
            <tr className="border-b border-border/60">
              <th className="px-5 py-2.5 text-left text-xs font-medium text-muted-foreground">单证</th>
              <th className="px-5 py-2.5 text-left text-xs font-medium text-muted-foreground">制单人</th>
              <th className="px-5 py-2.5 text-left text-xs font-medium text-muted-foreground">审核人</th>
              <th className="px-5 py-2.5 text-left text-xs font-medium text-muted-foreground">结果</th>
              <th className="px-5 py-2.5 text-left text-xs font-medium text-muted-foreground">时间</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((d) => (
              <tr key={d.id} className="border-b border-border/60 last:border-b-0">
                <td className="px-5 py-3 text-sm text-foreground align-middle">
                  <span className="block text-[13px] font-medium">{d.doc_type_name}</span>
                  <span className="text-[11px] text-muted-foreground">{d.id}</span>
                </td>
                <td className="px-5 py-3 text-[13px] text-foreground align-middle">{d.issuer ?? '—'}</td>
                <td className="px-5 py-3 text-[13px] text-foreground align-middle">
                  {d.reviewed_by ?? '—'}
                </td>
                <td className="px-5 py-3 align-middle">
                  <span
                    className={[
                      'inline-flex rounded-full px-2 py-0.5 text-[10px] font-medium',
                      d.review_status === 'issued' || d.review_status === 'archived'
                        ? 'bg-success-bg text-success'
                        : d.review_status === 'rejected'
                          ? 'bg-error-bg text-error'
                          : d.review_status === 'pending_review'
                            ? 'bg-warning-bg text-warning'
                            : 'bg-secondary text-muted-foreground',
                    ].join(' ')}
                  >
                    {statusLabelOf(d.review_status)}
                  </span>
                  {d.reject_reason && (
                    <span className="mt-0.5 block text-[10px] text-error">{d.reject_reason}</span>
                  )}
                </td>
                <td className="px-5 py-3 text-[11px] tabular-nums text-muted-foreground align-middle">
                  {d.reviewed_at ? String(d.reviewed_at).slice(0, 16).replace('T', ' ') : '—'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="border-t border-border/60 bg-secondary/50 px-5 py-2.5 text-[11px] text-muted-foreground">
        单证审核遵循「制单人 ≠ 审核人」——同一份单不能由制单人自己审核通过。
      </p>
    </section>
  );
}

function RelatedTab({
  order,
  pkgId,
  onOpenOrder,
}: {
  order: DocBoardOrder;
  pkgId: string;
  onOpenOrder: () => void;
}) {
  const items: Array<{ label: string; value: string }> = [
    { label: '单证包', value: pkgId },
    { label: '关联订单', value: order.order_no ?? order.order_id },
    { label: '客户', value: order.customer_name ?? '—' },
    { label: '目的地', value: order.destination ?? '—' },
    { label: '贸易条款', value: order.delivery_term ?? '—' },
    { label: '订单金额', value: fmtMoney(order.total_amount, order.currency) },
    { label: '船期（单证到期）', value: order.ship_date ? String(order.ship_date).slice(0, 10) : '—' },
    { label: '付款条件', value: '未接入（订单源未返回该字段）' },
  ];

  return (
    <div className="grid gap-4 lg:grid-cols-[1fr_320px] lg:items-start">
      <section className={[CARD, 'p-5'].join(' ')}>
        <h2 className="text-sm font-semibold text-foreground">关联信息</h2>
        <p className="mt-1 text-xs text-muted-foreground">
          这些字段全部继承自销售订单，单证包不单独维护第二份。
        </p>
        <dl className="mt-4 grid gap-x-6 gap-y-3 sm:grid-cols-2">
          {items.map((it) => (
            <div key={it.label}>
              <dt className="text-[11px] text-muted-foreground">{it.label}</dt>
              <dd className="mt-0.5 text-[13px] text-foreground">{it.value}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section className={[CARD, 'p-5'].join(' ')}>
        <h2 className="text-sm font-semibold text-foreground">关联单据</h2>
        <div className="mt-3 space-y-2">
          <button
            type="button"
            onClick={onOpenOrder}
            className="flex w-full items-center justify-between gap-2 rounded-lg border border-border/70 px-3 py-2 text-left transition-colors hover:bg-secondary"
          >
            <span className="min-w-0">
              <span className="block text-[13px] text-foreground">销售订单 {order.order_no ?? order.order_id}</span>
              <span className="block text-[11px] text-muted-foreground">
                {order.customer_name ?? '—'} · {fmtMoney(order.total_amount, order.currency)}
              </span>
            </span>
            <span className="shrink-0 text-[11px] text-brand-600">查看 →</span>
          </button>

          <div className="rounded-lg border border-dashed border-border px-3 py-2">
            <p className="text-[13px] text-foreground">交付项目</p>
            <p className="mt-0.5 text-[11px] text-muted-foreground">
              未接入：项目表与销售订单之间还没有关联字段（docs/142 P1 待办）。
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}

export default DocPackageDetailPage;
