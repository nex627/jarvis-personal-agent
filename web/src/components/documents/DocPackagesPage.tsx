/**
 * 单证包列表（`/documents`，原型 `docPackageListPage`）
 *
 * 2026-11-22 第二次改版：从"订单手风琴 + 内嵌面板"改成原型的**表格 + 独立详情页**。
 *
 * 为什么改：手风琴一次只能看一单，且同一行的信息量（客户/目的地/条款/齐套/到期/状态）
 * 要展开才看得到，横向比不了。原型用一张 9 列表，把"哪单缺、缺多少、谁负责、什么时候到期"
 * 摊平——这才是这张表要回答的问题。展开面板搬到详情页（`/documents/packages/:orderId`）。
 *
 * 数据源没变：仍然是 `/api/business/documents/board`（订单齐套）+ `/documents`（审核状态）。
 * 单证包不落库，包号由订单号派生，见 `doc-package.ts` 顶部注释。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  ChevronRight,
  Clock,
  FileCheck2,
  FileStack,
  Loader2,
  RefreshCw,
  Search,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  CARD,
  EmptyHint,
  PageBody,
  Stat,
  StatGrid,
  TABLE,
  TD,
  TH,
  TR,
} from '@/components/biz/ui';
import {
  getDocumentBoard,
  listDocuments,
  type DocBoardOrder,
  type TradeDocument,
} from '@/services/documents-api';
import {
  DOC_PACKAGE_STATUS,
  DOC_PACKAGE_STATUS_CLASS,
  fmtMoney,
  toDocPackages,
  type DocPackageRow,
  type DocPackageStatus,
} from './doc-package';
import { DocViewTabs } from './DocViewTabs';

type Filter = 'all' | DocPackageStatus;

/** 筛选顺序照抄原型（全部 / 待完善 / 缺单证 / 待送审 / 已齐套 / 逾期） */
const FILTERS: Array<{ key: Filter; label: string }> = [
  { key: 'all', label: '全部' },
  ...DOC_PACKAGE_STATUS.map((s) => ({ key: s as Filter, label: s })),
];

export function DocPackagesPage() {
  const navigate = useNavigate();
  const [orders, setOrders] = useState<DocBoardOrder[]>([]);
  const [docs, setDocs] = useState<TradeDocument[]>([]);
  const [source, setSource] = useState<'odoo' | 'local'>('local');
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<Filter>('all');
  const [keyword, setKeyword] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [boardRes, docsRes] = await Promise.all([
        getDocumentBoard({ limit: 500 }),
        // 审核状态单拉一次：board 只给齐套分数，不给"哪份在待审"。
        // 拉不到就降级成 0 份待审（列表照常可用），不整页失败。
        listDocuments({ page_size: 500, include_superseded: false }).catch(() => ({
          documents: [] as TradeDocument[],
          total: 0,
          page: 1,
          page_size: 0,
        })),
      ]);
      setOrders(boardRes.orders ?? []);
      setSource(boardRes.source);
      setDocs(docsRes.documents ?? []);
    } catch (err) {
      toast.error(`单证包加载失败：${(err as Error).message}`);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const all = useMemo(() => toDocPackages(orders, docs), [orders, docs]);

  const rows = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    return all.filter((r) => {
      if (filter !== 'all' && r.status !== filter) return false;
      if (!q) return true;
      return `${r.id} ${r.orderNo} ${r.customer ?? ''} ${r.destination ?? ''}`
        .toLowerCase()
        .includes(q);
    });
  }, [all, filter, keyword]);

  const counts = useMemo(() => {
    const by = (s: DocPackageStatus) => all.filter((r) => r.status === s).length;
    return {
      all: all.length,
      waitFill: by('待完善'),
      missing: by('缺单证'),
      overdue: by('逾期'),
      pendingReview: by('待送审'),
      complete: by('已齐套'),
    };
  }, [all]);

  /** KPI 卡点进去等于切筛选（原型 kpi 不可点，这里加点击是因为成本为零、收益直接） */
  const applyFilter = (f: Filter) => setFilter(f);

  return (
    <PageBody>
      <DocViewTabs value="packages" />

      <StatGrid>
        <Stat
          icon={FileStack}
          label="单证包"
          value={counts.all}
          meta={`覆盖 ${counts.all} 张在履约订单`}
          tone="bronze"
          onClick={() => applyFilter('all')}
        />
        <Stat
          icon={Clock}
          label="待完善"
          value={counts.waitFill}
          meta={counts.waitFill ? '缺 1 份，补齐即可送审' : '没有待补齐的包'}
          tone="amber"
          onClick={() => applyFilter('待完善')}
        />
        <Stat
          icon={AlertTriangle}
          label="缺单证"
          value={counts.missing}
          meta={counts.overdue ? `另有 ${counts.overdue} 单已逾期` : '缺 2 份以上'}
          tone="red"
          onClick={() => applyFilter('缺单证')}
        />
        <Stat
          icon={FileCheck2}
          label="已齐套"
          value={counts.complete}
          meta={counts.all ? `占比 ${Math.round((counts.complete / counts.all) * 100)}%` : '—'}
          tone="green"
          onClick={() => applyFilter('已齐套')}
        />
      </StatGrid>

      <section className={[CARD, 'overflow-hidden'].join(' ')}>
        <div className="flex flex-wrap items-center gap-2 border-b border-border/60 px-4 py-3">
          {/* 视图条：与采购/库存同一套写法（docs/143 §6.3），不另造视觉语言 */}
          <div className="inline-flex overflow-hidden rounded-lg border border-border">
            {FILTERS.map((f) => {
              const active = filter === f.key;
              const n =
                f.key === 'all'
                  ? counts.all
                  : f.key === '待完善'
                    ? counts.waitFill
                    : f.key === '缺单证'
                      ? counts.missing
                      : f.key === '待送审'
                        ? counts.pendingReview
                        : f.key === '已齐套'
                          ? counts.complete
                          : counts.overdue;
              return (
                <button
                  key={f.key}
                  type="button"
                  onClick={() => setFilter(f.key)}
                  aria-current={active ? 'page' : undefined}
                  className={[
                    'px-3 py-1.5 text-xs font-medium transition-colors',
                    active
                      ? 'bg-primary text-primary-foreground'
                      : 'bg-background text-muted-foreground hover:text-foreground',
                  ].join(' ')}
                >
                  {f.label}
                  {n > 0 && (
                    <span className={['ml-1 tabular-nums', active ? 'opacity-80' : 'opacity-60'].join(' ')}>
                      {n}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          <div className="relative ml-auto">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              placeholder="搜索单证包、订单、客户或目的地"
              className="h-8 w-72 pl-8 text-xs"
            />
          </div>
          <Button
            size="sm"
            variant="outline"
            className="h-8 text-[11px]"
            onClick={() => void load()}
            disabled={loading}
          >
            <RefreshCw className={['mr-1 size-3', loading ? 'animate-spin' : ''].join(' ')} />
            刷新
          </Button>
          {/* 「新建单证包」不在页内重复：顶栏动作区已经有同一个按钮（BusinessSubNav） */}
        </div>

        {loading ? (
          <div className="flex items-center justify-center gap-2 py-16 text-xs text-muted-foreground">
            <Loader2 className="size-4 animate-spin" /> 正在核对订单齐套…
          </div>
        ) : all.length === 0 ? (
          <EmptyHint
            title={source === 'odoo' ? 'Odoo 里还没有已确认的销售订单' : '本地订单表为空'}
            hint={
              source === 'odoo'
                ? '报价单不计入单证齐套。确认订单后，这里会按订单一单一个包自动出现。'
                : '把 DOC_ORDER_SOURCE 切到 odoo 可读 Odoo 销售订单；单证包不手工建，随订单生成。'
            }
          />
        ) : rows.length === 0 ? (
          <EmptyHint
            title="没有匹配的单证包"
            hint="调整筛选条件或清空搜索词。"
            action={
              <Button
                size="sm"
                variant="outline"
                className="h-8 text-[11px]"
                onClick={() => {
                  setFilter('all');
                  setKeyword('');
                }}
              >
                重置筛选
              </Button>
            }
          />
        ) : (
          <div className="overflow-x-auto">
            <table className={TABLE}>
              <thead>
                <tr className="border-b border-border/60">
                  <th className={TH}>单证包</th>
                  <th className={TH}>订单 / 客户</th>
                  <th className={TH}>目的地</th>
                  <th className={TH}>贸易条款</th>
                  <th className={TH}>齐套</th>
                  <th className={TH}>负责人</th>
                  <th className={TH}>到期</th>
                  <th className={TH}>状态</th>
                  <th className={TH} />
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <PackageRow key={r.orderId} row={r} onOpen={() => navigate(`/documents/packages/${encodeURIComponent(r.orderId)}`)} />
                ))}
              </tbody>
            </table>
          </div>
        )}

        {!loading && rows.length > 0 && (
          <div className="flex items-center justify-between border-t border-border/60 px-4 py-2 text-[11px] text-muted-foreground">
            <span>
              共 {rows.length} 个单证包{filter !== 'all' ? `（筛选中：${filter}）` : ''}
            </span>
            <span>
              待送审 {counts.pendingReview} · 逾期 {counts.overdue}
            </span>
          </div>
        )}
      </section>
    </PageBody>
  );
}

function PackageRow({ row, onOpen }: { row: DocPackageRow; onOpen: () => void }) {
  const complete = row.total > 0 && row.done >= row.total;
  return (
    <tr
      className={[TR, 'cursor-pointer'].join(' ')}
      onClick={onOpen}
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onOpen();
        }
      }}
    >
      <td className={TD}>
        <span className="block text-[13px] font-semibold text-foreground">{row.id}</span>
        <span className="mt-0.5 block text-[11px] tabular-nums text-muted-foreground">
          {fmtMoney(row.amount, row.currency)}
        </span>
      </td>
      <td className={TD}>
        <span className="block text-[13px] text-foreground">{row.orderNo}</span>
        <span className="mt-0.5 block text-[11px] text-muted-foreground">{row.customer ?? '—'}</span>
      </td>
      <td className={[TD, 'text-[13px]'].join(' ')}>{row.destination ?? '—'}</td>
      <td className={[TD, 'text-[13px]'].join(' ')}>{row.terms ?? '—'}</td>
      <td className={TD}>
        <div className="flex items-center gap-2">
          <div className="h-1.5 w-[78px] overflow-hidden rounded-full bg-secondary">
            <div
              className={['h-full rounded-full', complete ? 'bg-success' : 'bg-warning'].join(' ')}
              style={{ width: `${row.total === 0 ? 0 : Math.max(row.pct, 2)}%` }}
            />
          </div>
          <span className="text-[11px] font-medium tabular-nums text-foreground">
            {row.total === 0 ? '—' : `${row.done}/${row.total}`}
          </span>
        </div>
        {row.total === 0 && (
          <span className="mt-0.5 block text-[10px] text-muted-foreground">规则未命中</span>
        )}
      </td>
      <td className={[TD, 'text-[13px]'].join(' ')}>{row.owner ?? '—'}</td>
      <td className={[TD, 'text-[13px] tabular-nums'].join(' ')}>
        {row.due ? row.due.slice(5) : '—'}
      </td>
      <td className={TD}>
        <span
          className={[
            'inline-flex rounded-full px-2 py-0.5 text-[10px] font-medium',
            DOC_PACKAGE_STATUS_CLASS[row.status],
          ].join(' ')}
        >
          {row.status}
        </span>
        {row.pendingReview > 0 && (
          <span className="mt-0.5 block text-[10px] text-muted-foreground">
            {row.pendingReview} 份待审
          </span>
        )}
      </td>
      <td className={[TD, 'text-right'].join(' ')}>
        <span className="inline-flex items-center gap-0.5 text-[11px] text-brand-600">
          详情 <ChevronRight className="size-3" />
        </span>
      </td>
    </tr>
  );
}

export default DocPackagesPage;
