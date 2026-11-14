// 数据资产（海关数据底座）—— R1-a 前端
//
// 三个 tab：概览 / 买家榜 / 导入。
// 数据全部来自后端 /api/data/*（导入 pipeline 见 src/services/customs/*）：
//   GET  /api/data/overview               数据集概况 + 信号计数
//   GET  /api/data/batches                导入批次
//   POST /api/data/batches/:id/rollback   回滚批次（仅 admin）
//   GET  /api/data/buyers                 买家榜（q/country/hs6/sort/page）
//   GET  /api/data/buyers/:id             买家详情（画像+明细+供应商结构+信号）
//   POST /api/data/imports                上传（multipart: file）
//   POST /api/data/imports/:id/preview    预检（不写库）
//   POST /api/data/imports/:id/commit     入库（仅 admin）
//
// 视觉：只用 navy(#1e3a5f)/bronze(#a1743a)/ivory(#faf8f2) 与 globals.css 语义
// token，没有引入新配色；三态（骨架/空态/错误）齐全。

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import {
  AlertTriangle,
  ArrowDownToLine,
  Building2,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Database,
  FileSpreadsheet,
  Globe2,
  Loader2,
  Package,
  RotateCcw,
  Search,
  Ship,
  Sparkles,
  Upload,
  Users,
  Wallet,
  X,
} from 'lucide-react';

import { api, apiFetch } from '../api/client';
import { useAuthStore } from '../stores/auth';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { EmptyState } from '@/components/common/EmptyState';
import { PageShell } from '@/components/layout/PageShell';

// ─────────────────────────── 类型 ───────────────────────────

type TabKey = 'overview' | 'buyers' | 'import';

interface SignalCounts {
  new_buyer: number;
  supplier_switch: number;
  surge: number;
  total: number;
}

interface Overview {
  shipments: number;
  buyers: number;
  suppliers: number;
  countries: number;
  amountUsd: number;
  firstDate: string | null;
  lastDate: string | null;
  batches: number;
  signals?: SignalCounts;
}

interface BatchRow {
  id: string;
  filename: string;
  source: string;
  sheet: string;
  total_rows: number;
  inserted: number;
  duplicated: number;
  skipped: number;
  status: 'preview' | 'committed' | 'rolled_back';
  created_at: string;
  committed_at: string | null;
}

interface TopHs {
  hs6: string;
  amountUsd: number;
  shipments: number;
}

interface BuyerRow {
  id: string;
  buyer_name: string;
  buyer_name_norm: string;
  country: string;
  domain: string | null;
  total_shipments: number;
  total_amount_usd: number;
  first_seen: string | null;
  last_seen: string | null;
  supplier_count: number;
  top_hs6: TopHs[];
  signal_types?: string[];
}

interface BuyerListResponse {
  total: number;
  page: number;
  pageSize: number;
  rows: BuyerRow[];
}

interface SupplierBreakdown {
  supplierName: string;
  supplierNameNorm: string;
  shipments: number;
  amountUsd: number;
  lastShipmentDate: string | null;
  sharePct: number;
}

interface BuyerDetail {
  profile: BuyerRow;
  shipments: Array<Record<string, unknown>>;
  suppliers: SupplierBreakdown[];
  signals: Array<{
    id: string;
    signal_type: string;
    confidence: number;
    evidence: Record<string, unknown> | null;
    generated_at: string;
  }>;
  summary: {
    totalAmountUsd: number;
    totalShipments: number;
    supplierCount: number;
    firstSeen: string | null;
    lastSeen: string | null;
    avgAmountUsd: number;
  };
}

interface UploadResult {
  uploadId: string;
  filename: string;
  ext: string;
  source: string;
  sheets: string[];
  columns: Record<string, string[]>;
  sample: Record<string, Array<Record<string, unknown>>>;
  suggestedMapping: Record<string, string>;
}

interface PreviewResult {
  uploadId: string;
  filename: string | null;
  sheet: string;
  mapping: Record<string, string>;
  totalRows: number;
  parsedRows: number;
  duplicateRows: number;
  skippedRows: number;
  skipReasons: Record<string, number>;
  amountTotalUsd: number;
  countries: Array<{ key: string; count: number }>;
  hsTop: Array<{ key: string; count: number }>;
  dateRange: { first: string | null; last: string | null };
  sample: Array<{
    buyerName: string;
    buyerCountry: string;
    supplierName: string;
    hs6: string;
    amountUsd: number;
    shipmentDate: string;
    productDesc: string;
  }>;
}

interface CommitResult {
  batchId: string;
  status: string;
  totalRows: number;
  inserted: number;
  duplicated: number;
  skipped: number;
  overview: Overview;
  signals: SignalCounts;
}

// ─────────────────────────── 常量 / 工具 ───────────────────────────

/** ISO2 → 中文国家名（后端已把国名归一成 ISO2；未收录的原样显示） */
const COUNTRY_LABELS: Record<string, string> = {
  CN: '中国',
  US: '美国',
  DE: '德国',
  IT: '意大利',
  FR: '法国',
  ES: '西班牙',
  GB: '英国',
  NL: '荷兰',
  PL: '波兰',
  RU: '俄罗斯',
  UA: '乌克兰',
  TR: '土耳其',
  AE: '阿联酋',
  SA: '沙特',
  IN: '印度',
  BR: '巴西',
  MX: '墨西哥',
  VN: '越南',
  TH: '泰国',
  ID: '印尼',
  MY: '马来西亚',
  KR: '韩国',
  JP: '日本',
  AU: '澳大利亚',
  ZA: '南非',
  EG: '埃及',
  NG: '尼日利亚',
};

/** 导入字段：label + 是否必填（与后端 mapping.REQUIRED_FIELDS 一致） */
const IMPORT_FIELDS: Array<{ key: string; label: string; required: boolean }> = [
  { key: 'record_no', label: '记录号', required: false },
  { key: 'direction', label: '贸易方向', required: false },
  { key: 'buyer_name', label: '进口商 / 买家', required: true },
  { key: 'buyer_country', label: '进口国', required: false },
  { key: 'supplier_name', label: '出口商 / 供应商', required: false },
  { key: 'hs_code', label: 'HS 编码', required: true },
  { key: 'product_desc', label: '品名', required: false },
  { key: 'quantity', label: '数量', required: false },
  { key: 'quantity_unit', label: '单位', required: false },
  { key: 'amount', label: '金额（折算 USD）', required: true },
  { key: 'currency', label: '币种', required: false },
  { key: 'shipment_date', label: '交易日期', required: true },
  { key: 'port', label: '港口', required: false },
];

const SIGNAL_META: Record<
  string,
  { label: string; desc: string; className: string }
> = {
  new_buyer: {
    label: '新买家',
    desc: '数据集内最近 90 天首次出现',
    className: 'border-[#1e3a5f]/20 bg-[#1e3a5f]/[0.07] text-[#1e3a5f]',
  },
  supplier_switch: {
    label: '换供应商',
    desc: '最近一批货换了供应商',
    className: 'border-[#a1743a]/25 bg-[#a1743a]/[0.1] text-[#6b4f2a]',
  },
  surge: {
    label: '采购激增',
    desc: '近 3 月月均 > 前 6 月月均 ×2',
    className: 'border-[#4a7c59]/30 bg-[#4a7c59]/[0.1] text-[#3d6a4a]',
  },
};

const SKIP_REASON_LABELS: Record<string, string> = {
  missing_buyer: '缺买家',
  missing_hs: '缺 HS 编码',
  missing_amount: '缺金额',
  bad_date: '日期无法解析',
  missing_supplier: '缺供应商',
};

const PAGE_SIZES = [10, 20, 50];

function fmtInt(value: number | null | undefined): string {
  return Number(value ?? 0).toLocaleString('zh-CN');
}

function fmtUsd(value: number | null | undefined): string {
  return `$${Number(value ?? 0).toLocaleString('en-US', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  })}`;
}

function fmtUsd2(value: number | null | undefined): string {
  return `$${Number(value ?? 0).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function countryLabel(code: string): string {
  if (!code) return '未知';
  return COUNTRY_LABELS[code] ?? code;
}

/** 取错误对象上的人话消息（后端 400 的 message 直接展示） */
function errMessage(err: unknown, fallback: string): string {
  if (typeof err === 'object' && err !== null && 'message' in err) {
    const message = String((err as { message?: unknown }).message ?? '');
    if (message) return message;
  }
  return fallback;
}

// ─────────────────────────── 小组件 ───────────────────────────

function SignalTags({ types }: { types?: string[] }) {
  if (!types || types.length === 0) {
    return <span className="text-[11px] text-muted-foreground/70">—</span>;
  }
  return (
    <span className="flex flex-wrap gap-1">
      {types.map((type) => {
        const meta = SIGNAL_META[type];
        if (!meta) return null;
        return (
          <span
            key={type}
            title={meta.desc}
            className={`inline-flex items-center rounded-md border px-1.5 py-0.5 text-[10px] font-medium ${meta.className}`}
          >
            {meta.label}
          </span>
        );
      })}
    </span>
  );
}

function CountryCell({ code }: { code: string }) {
  return (
    <span className="flex items-center gap-1.5">
      <span className="text-foreground/85">{countryLabel(code)}</span>
      <span className="rounded bg-muted px-1 py-0.5 font-mono text-[10px] text-muted-foreground">
        {code || '—'}
      </span>
    </span>
  );
}

function MetricCard({
  icon: Icon,
  label,
  value,
  hint,
  accent,
}: {
  icon: typeof Database;
  label: string;
  value: string;
  hint?: string;
  accent?: boolean;
}) {
  return (
    <div className="rounded-xl border border-border bg-card p-3.5">
      <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
        <Icon className={`size-3.5 ${accent ? 'text-[#a1743a]' : 'text-[#1e3a5f]'}`} />
        {label}
      </div>
      <div
        className={`mt-1.5 text-[20px] font-semibold leading-none tabular-nums ${
          accent ? 'text-[#8a5f2e]' : 'text-[#1e3a5f]'
        }`}
      >
        {value}
      </div>
      {hint && <div className="mt-1 text-[10px] text-muted-foreground">{hint}</div>}
    </div>
  );
}

/** 骨架块 */
function SkeletonRows({ rows = 4 }: { rows?: number }) {
  return (
    <div className="space-y-2" aria-hidden="true">
      {Array.from({ length: rows }).map((_, i) => (
        <div
          key={i}
          className="h-9 animate-pulse rounded-lg bg-muted/60"
          style={{ animationDelay: `${i * 80}ms` }}
        />
      ))}
    </div>
  );
}

function ErrorBox({
  message,
  title = '加载失败',
  onRetry,
}: {
  message: string;
  /** 标题按场景区分：校验不通过不该叫「加载失败」 */
  title?: string;
  onRetry?: () => void;
}) {
  return (
    <div className="rounded-xl border border-destructive/30 bg-destructive/[0.04] p-4">
      <div className="flex items-start gap-2">
        <AlertTriangle className="mt-0.5 size-4 shrink-0 text-destructive" />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-destructive">{title}</p>
          <p className="mt-1 break-words text-xs leading-5 text-muted-foreground">
            {message}
          </p>
        </div>
        {onRetry && (
          <Button size="sm" variant="outline" onClick={onRetry}>
            重试
          </Button>
        )}
      </div>
    </div>
  );
}

// ─────────────────────────── 概览 tab ───────────────────────────

function OverviewTab({
  isAdmin,
  onGotoBuyers,
}: {
  isAdmin: boolean;
  onGotoBuyers: () => void;
}) {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [batches, setBatches] = useState<BatchRow[] | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [rollingBack, setRollingBack] = useState<string | null>(null);
  // 批次表默认只看已入库（示例/日常视角）；回滚记录是审计留痕，按需展开。
  const [showRolledBack, setShowRolledBack] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [ov, bs] = await Promise.all([
        api.get<Overview>('/api/data/overview'),
        api.get<{ rows: BatchRow[] }>('/api/data/batches'),
      ]);
      setOverview(ov);
      setBatches(bs.rows);
    } catch (err) {
      setError(errMessage(err, '无法获取数据集概况'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleRollback = async (batch: BatchRow) => {
    const ok = window.confirm(
      `回滚批次「${batch.filename}」？\n将删除该批次写入的 ${fmtInt(batch.inserted)} 条明细，并重算买家画像与信号。此操作不可撤销。`,
    );
    if (!ok) return;
    setRollingBack(batch.id);
    try {
      const result = await api.post<{ deleted: number }>(
        `/api/data/batches/${batch.id}/rollback`,
      );
      toast.success(`已回滚，删除 ${fmtInt(result.deleted)} 条明细`);
      await load();
    } catch (err) {
      toast.error(errMessage(err, '回滚失败'));
    } finally {
      setRollingBack(null);
    }
  };

  if (loading) {
    return (
      <div className="space-y-3">
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 xl:grid-cols-6">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="h-[86px] animate-pulse rounded-xl bg-muted/60" />
          ))}
        </div>
        <SkeletonRows rows={5} />
      </div>
    );
  }

  if (error) return <ErrorBox message={error} onRetry={() => void load()} />;
  if (!overview) return null;

  const empty = overview.shipments === 0;
  const rolledBackCount = (batches ?? []).filter((b) => b.status === 'rolled_back').length;
  // 开关只控制「已回滚」这一类：其它状态（将来若有 previewing 等）照常显示，
  // 与开关文案「显示已回滚记录」语义一致，不会连带隐藏新状态。
  const visibleBatches = (batches ?? []).filter(
    (batch) => showRolledBack || batch.status !== 'rolled_back',
  );

  return (
    <div className="space-y-3">
      {/* 6 张指标卡 */}
      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 xl:grid-cols-6">
        <MetricCard
          icon={Ship}
          label="交易记录"
          value={fmtInt(overview.shipments)}
          hint={empty ? '尚未导入' : `${fmtInt(overview.batches)} 个批次`}
        />
        <MetricCard
          icon={Building2}
          label="买家数"
          value={fmtInt(overview.buyers)}
          hint="按公司名归一聚合"
        />
        <MetricCard
          icon={Package}
          label="供应商数"
          value={fmtInt(overview.suppliers)}
          hint="中国出口方"
        />
        <MetricCard
          icon={Globe2}
          label="覆盖国家"
          value={fmtInt(overview.countries)}
          hint="按进口国统计"
        />
        <MetricCard
          icon={Wallet}
          label="金额合计"
          value={fmtUsd(overview.amountUsd)}
          hint="统一折算 USD"
          accent
        />
        <MetricCard
          icon={Sparkles}
          label="数据时间范围"
          value={
            overview.firstDate && overview.lastDate
              ? `${overview.firstDate.slice(0, 7)} ~ ${overview.lastDate.slice(0, 7)}`
              : '—'
          }
          hint={
            overview.firstDate && overview.lastDate
              ? `${overview.firstDate} ~ ${overview.lastDate}`
              : '暂无数据'
          }
        />
      </div>

      {/* 信号概览条 */}
      {!empty && overview.signals && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-card px-3.5 py-2.5 text-[11px]">
          <Sparkles className="size-3.5 text-[#a1743a]" />
          <span className="font-medium text-foreground">买家信号</span>
          {(['new_buyer', 'supplier_switch', 'surge'] as const).map((key) => (
            <span
              key={key}
              className={`rounded-md border px-1.5 py-0.5 ${SIGNAL_META[key].className}`}
              title={SIGNAL_META[key].desc}
            >
              {SIGNAL_META[key].label} {fmtInt(overview.signals?.[key] ?? 0)}
            </span>
          ))}
          <button
            type="button"
            onClick={onGotoBuyers}
            className="ml-auto text-[11px] font-medium text-[#1e3a5f] transition-colors hover:text-[#a1743a]"
          >
            查看买家榜 →
          </button>
        </div>
      )}

      {/* 空态 */}
      {empty && (
        <div className="rounded-xl border border-dashed border-border bg-card">
          <EmptyState
            icon={Database}
            title="还没有海关数据"
            description="去「导入」页上传国贸通的表格文件（.xlsx / .csv），系统会自动归一化公司名、去重、聚合买家画像并生成信号。"
          />
        </div>
      )}

      {/* 导入批次表（默认只看已入库；回滚记录是审计留痕，按需展开） */}
      <section className="rounded-xl border border-border bg-card">
        <div className="flex flex-wrap items-center gap-2 border-b border-border px-3.5 py-2.5">
          <ArrowDownToLine className="size-3.5 text-[#a1743a]" />
          <span className="text-xs font-semibold text-foreground">导入批次</span>
          <span className="text-[10.5px] text-muted-foreground">
            {batches
              ? showRolledBack
                ? `共 ${batches.length} 条`
                : `已入库 ${visibleBatches.length} 条`
              : ''}
          </span>
          {rolledBackCount > 0 && (
            <label className="ml-auto flex cursor-pointer items-center gap-1.5 text-[11px] text-muted-foreground">
              <input
                type="checkbox"
                checked={showRolledBack}
                onChange={(e) => setShowRolledBack(e.target.checked)}
                className="size-3 accent-[#1e3a5f]"
              />
              显示已回滚记录（{rolledBackCount}）
            </label>
          )}
        </div>
        {visibleBatches.length === 0 ? (
          <p className="px-3.5 py-6 text-center text-xs text-muted-foreground">
            {batches && batches.length > 0 ? '暂无已入库批次' : '暂无导入批次'}
          </p>
        ) : (
          <div className="scroll-x-pane overflow-x-auto">
            <table className="w-full min-w-[820px] text-xs">
              <thead>
                <tr className="border-b border-border text-left text-[10.5px] text-muted-foreground">
                  <th className="px-3.5 py-2 font-medium">文件名</th>
                  <th className="px-2 py-2 font-medium">状态</th>
                  <th className="px-2 py-2 text-right font-medium">总行</th>
                  <th className="px-2 py-2 text-right font-medium">入库</th>
                  <th className="px-2 py-2 text-right font-medium">重复</th>
                  <th className="px-2 py-2 text-right font-medium">跳过</th>
                  <th className="px-2 py-2 font-medium">时间</th>
                  {isAdmin && <th className="px-3.5 py-2 text-right font-medium">操作</th>}
                </tr>
              </thead>
              <tbody>
                {visibleBatches.map((batch) => {
                  const statusMeta =
                    batch.status === 'committed'
                      ? { label: '已入库', cls: 'border-[#4a7c59]/30 bg-[#4a7c59]/[0.08] text-[#3d6a4a]' }
                      : batch.status === 'rolled_back'
                        ? { label: '已回滚', cls: 'border-border bg-muted text-muted-foreground' }
                        : { label: '预览中', cls: 'border-[#a1743a]/25 bg-[#a1743a]/[0.08] text-[#6b4f2a]' };
                  return (
                    <tr
                      key={batch.id}
                      className={`border-b border-border/60 last:border-0 ${
                        batch.status === 'rolled_back' ? 'opacity-55' : ''
                      }`}
                    >
                      <td className="max-w-[260px] px-3.5 py-2">
                        <span className="block truncate" title={batch.filename}>
                          {batch.filename}
                        </span>
                        {batch.sheet && (
                          <span className="text-[10px] text-muted-foreground">
                            sheet: {batch.sheet}
                          </span>
                        )}
                      </td>
                      <td className="px-2 py-2">
                        <span
                          className={`inline-flex rounded-md border px-1.5 py-0.5 text-[10px] ${statusMeta.cls}`}
                        >
                          {statusMeta.label}
                        </span>
                      </td>
                      <td className="px-2 py-2 text-right tabular-nums">{fmtInt(batch.total_rows)}</td>
                      <td className="px-2 py-2 text-right tabular-nums font-medium text-foreground">
                        {fmtInt(batch.inserted)}
                      </td>
                      <td className="px-2 py-2 text-right tabular-nums text-muted-foreground">
                        {fmtInt(batch.duplicated)}
                      </td>
                      <td className="px-2 py-2 text-right tabular-nums text-muted-foreground">
                        {fmtInt(batch.skipped)}
                      </td>
                      <td className="whitespace-nowrap px-2 py-2 tabular-nums text-muted-foreground">
                        {(batch.created_at || '').replace('T', ' ').slice(0, 16)}
                      </td>
                      {isAdmin && (
                        <td className="px-3.5 py-2 text-right">
                          {batch.status === 'committed' ? (
                            <Button
                              size="sm"
                              variant="ghost"
                              className="h-7 text-[11px] text-destructive hover:text-destructive"
                              disabled={rollingBack === batch.id}
                              onClick={() => void handleRollback(batch)}
                            >
                              {rollingBack === batch.id ? (
                                <Loader2 className="size-3 animate-spin" />
                              ) : (
                                <RotateCcw className="size-3" />
                              )}
                              回滚
                            </Button>
                          ) : (
                            <span className="text-[10px] text-muted-foreground/60">—</span>
                          )}
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

// ─────────────────────────── 买家详情抽屉 ───────────────────────────

function BuyerDrawer({
  buyerId,
  onClose,
}: {
  buyerId: string;
  onClose: () => void;
}) {
  const [detail, setDetail] = useState<BuyerDetail | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    api
      .get<BuyerDetail>(`/api/data/buyers/${buyerId}`)
      .then((data) => {
        if (!cancelled) setDetail(data);
      })
      .catch((err) => {
        if (!cancelled) setError(errMessage(err, '无法获取买家详情'));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [buyerId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <>
      <div
        className="fixed inset-0 z-40 bg-black/25"
        onClick={onClose}
        aria-hidden
      />
      <aside
        className="fixed right-0 top-0 z-50 flex h-full w-full max-w-3xl flex-col border-l border-border bg-background shadow-2xl"
        role="dialog"
        aria-label="买家海关档案"
      >
        <div className="flex items-start gap-2 border-b border-border px-4 py-3">
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-center gap-2">
              <span className="truncate text-sm font-semibold text-foreground">
                {detail?.profile.buyer_name ?? '买家详情'}
              </span>
              {detail?.profile.country && (
                <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                  {detail.profile.country}
                </span>
              )}
            </div>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {detail
                ? `${countryLabel(detail.profile.country)} · 归一化：${detail.profile.buyer_name_norm}`
                : '加载中…'}
            </p>
          </div>
          <button
            onClick={onClose}
            className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
            aria-label="关闭"
          >
            <X className="size-4" />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
          {loading && <SkeletonRows rows={6} />}
          {error && !loading && <ErrorBox message={error} />}

          {detail && !loading && (
            <>
              {/* 概览 */}
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {[
                  { label: '采购金额', value: fmtUsd(detail.summary.totalAmountUsd) },
                  { label: '单量', value: fmtInt(detail.summary.totalShipments) },
                  { label: '供应商数', value: fmtInt(detail.summary.supplierCount) },
                  { label: '单均金额', value: fmtUsd(detail.summary.avgAmountUsd) },
                ].map((item) => (
                  <div key={item.label} className="rounded-lg border border-border bg-card p-2.5">
                    <div className="text-[10px] text-muted-foreground">{item.label}</div>
                    <div className="mt-1 text-sm font-semibold tabular-nums text-[#1e3a5f]">
                      {item.value}
                    </div>
                  </div>
                ))}
              </div>
              <p className="text-[11px] text-muted-foreground">
                首单 {detail.summary.firstSeen ?? '—'} · 末单{' '}
                {detail.summary.lastSeen ?? '—'} · 主要 HS：
                {detail.profile.top_hs6.length > 0
                  ? detail.profile.top_hs6.map((h) => h.hs6).join(' / ')
                  : '—'}
              </p>

              {/* 信号 */}
              <section className="rounded-xl border border-border bg-card p-3">
                <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-foreground">
                  <Sparkles className="size-3.5 text-[#a1743a]" />
                  信号与证据
                  <span className="text-[10px] font-normal text-muted-foreground">
                    {detail.signals.length} 条
                  </span>
                </div>
                {detail.signals.length === 0 ? (
                  <p className="text-[11px] text-muted-foreground">
                    暂无信号（新买家 / 换供应商 / 采购激增 会在导入重算时生成）
                  </p>
                ) : (
                  <ul className="space-y-1.5">
                    {detail.signals.map((signal) => {
                      const meta = SIGNAL_META[signal.signal_type];
                      return (
                        <li
                          key={signal.id}
                          className="rounded-lg border border-border/70 bg-muted/30 px-2.5 py-1.5"
                        >
                          <div className="flex items-center gap-2">
                            <span
                              className={`rounded-md border px-1.5 py-0.5 text-[10px] font-medium ${
                                meta?.className ?? 'border-border bg-muted text-muted-foreground'
                              }`}
                            >
                              {meta?.label ?? signal.signal_type}
                            </span>
                            <span className="text-[10px] text-muted-foreground">
                              置信度 {Math.round(signal.confidence * 100)}%
                            </span>
                          </div>
                          <p className="mt-1 text-[11px] leading-5 text-foreground/80">
                            {signalExplain(signal.signal_type, signal.evidence)}
                          </p>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>

              {/* 供应商结构 */}
              <section className="rounded-xl border border-border bg-card p-3">
                <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-foreground">
                  <Package className="size-3.5 text-[#a1743a]" />
                  供应商结构
                  <span className="text-[10px] font-normal text-muted-foreground">
                    {detail.suppliers.length} 家
                  </span>
                </div>
                {detail.suppliers.length === 0 ? (
                  <p className="text-[11px] text-muted-foreground">暂无供应商信息</p>
                ) : (
                  <ul className="space-y-2">
                    {detail.suppliers.slice(0, 10).map((supplier) => (
                      <li key={supplier.supplierNameNorm || supplier.supplierName}>
                        <div className="flex items-center gap-2 text-[11px]">
                          <span
                            className="min-w-0 flex-1 truncate text-foreground/85"
                            title={supplier.supplierName}
                          >
                            {supplier.supplierName || '未知供应商'}
                          </span>
                          <span className="shrink-0 tabular-nums text-muted-foreground">
                            {fmtInt(supplier.shipments)} 单
                          </span>
                          <span className="w-20 shrink-0 text-right tabular-nums font-medium text-[#8a5f2e]">
                            {fmtUsd(supplier.amountUsd)}
                          </span>
                          <span className="w-10 shrink-0 text-right tabular-nums text-muted-foreground">
                            {supplier.sharePct}%
                          </span>
                        </div>
                        <div className="mt-1 h-1 w-full overflow-hidden rounded-full bg-muted">
                          <div
                            className="h-full rounded-full bg-[#a1743a]"
                            style={{ width: `${Math.min(100, Math.max(2, supplier.sharePct))}%` }}
                          />
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              {/* 采购时间线 */}
              <section className="rounded-xl border border-border bg-card p-3">
                <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-foreground">
                  <Ship className="size-3.5 text-[#a1743a]" />
                  采购时间线
                  <span className="text-[10px] font-normal text-muted-foreground">
                    最近 {detail.shipments.length} 条（上限 50）
                  </span>
                </div>
                {detail.shipments.length === 0 ? (
                  <p className="text-[11px] text-muted-foreground">暂无采购明细</p>
                ) : (
                  <div className="scroll-x-pane overflow-x-auto">
                    <table className="w-full min-w-[620px] text-[11px]">
                      <thead>
                        <tr className="border-b border-border text-left text-[10px] text-muted-foreground">
                          <th className="py-1.5 pr-2 font-medium">日期</th>
                          <th className="py-1.5 pr-2 font-medium">HS</th>
                          <th className="py-1.5 pr-2 font-medium">品名</th>
                          <th className="py-1.5 pr-2 text-right font-medium">数量</th>
                          <th className="py-1.5 pr-2 text-right font-medium">金额</th>
                          <th className="py-1.5 pr-2 font-medium">供应商</th>
                          <th className="py-1.5 font-medium">港口</th>
                        </tr>
                      </thead>
                      <tbody>
                        {detail.shipments.map((row, index) => (
                          <tr
                            key={String(row.id ?? index)}
                            className="border-b border-border/50 last:border-0"
                          >
                            <td className="whitespace-nowrap py-1.5 pr-2 tabular-nums text-muted-foreground">
                              {String(row.shipment_date ?? '')}
                            </td>
                            <td className="whitespace-nowrap py-1.5 pr-2 font-mono text-[10px]">
                              {String(row.hs6 ?? '')}
                            </td>
                            <td className="max-w-[180px] py-1.5 pr-2">
                              <span className="block truncate" title={String(row.product_desc ?? '')}>
                                {String(row.product_desc ?? '—')}
                              </span>
                            </td>
                            <td className="whitespace-nowrap py-1.5 pr-2 text-right tabular-nums">
                              {row.quantity === null || row.quantity === undefined
                                ? '—'
                                : `${fmtInt(Number(row.quantity))} ${String(row.quantity_unit ?? '')}`}
                            </td>
                            <td className="whitespace-nowrap py-1.5 pr-2 text-right tabular-nums font-medium text-[#8a5f2e]">
                              {fmtUsd(Number(row.amount_usd ?? 0))}
                            </td>
                            <td className="max-w-[140px] py-1.5 pr-2">
                              <span
                                className="block truncate"
                                title={String(row.supplier_name ?? '')}
                              >
                                {String(row.supplier_name ?? '—')}
                              </span>
                            </td>
                            <td className="whitespace-nowrap py-1.5 text-muted-foreground">
                              {String(row.port ?? '—')}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </>
          )}
        </div>
      </aside>
    </>
  );
}

/** 把信号 evidence 翻成人话 */
function signalExplain(
  type: string,
  evidence: Record<string, unknown> | null,
): string {
  if (!evidence) return SIGNAL_META[type]?.desc ?? '—';
  if (type === 'new_buyer') {
    const firstSeen = String(evidence.firstSeen ?? '');
    const daysAgo = Number(evidence.daysAgo ?? 0);
    return `首次出现在 ${firstSeen}（距数据集最新船期 ${daysAgo} 天），属于新进入该品类的买家。`;
  }
  if (type === 'supplier_switch') {
    return `主供应商 ${String(evidence.primarySupplier ?? '—')}（${fmtInt(
      Number(evidence.primaryShipments ?? 0),
    )} 单），但最近一批货由 ${String(evidence.latestSupplier ?? '—')} 供货（${
      String(evidence.latestSupplierLastDate ?? '—')
    }），共产 ${fmtInt(Number(evidence.supplierCount ?? 0))} 家供应商。`;
  }
  if (type === 'surge') {
    return `近 3 月月均 ${fmtUsd(Number(evidence.recent3mAvgUsd ?? 0))}，是之前 6 月月均 ${fmtUsd(
      Number(evidence.baseline6mAvgUsd ?? 0),
    )} 的 ${Number(evidence.ratio ?? 0)} 倍，采购量明显放大。`;
  }
  return JSON.stringify(evidence);
}

// ─────────────────────────── 买家榜 tab ───────────────────────────

function BuyersTab({
  initialBuyerId,
  onConsumedInitial,
}: {
  initialBuyerId: string | null;
  onConsumedInitial: () => void;
}) {
  const [q, setQ] = useState('');
  const [debouncedQ, setDebouncedQ] = useState('');
  const [country, setCountry] = useState('');
  const [hs6, setHs6] = useState('');
  const [sort, setSort] = useState<'amount' | 'shipments' | 'recent'>('amount');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);

  const [data, setData] = useState<BuyerListResponse | null>(null);
  const [countries, setCountries] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [activeBuyer, setActiveBuyer] = useState<string | null>(initialBuyerId);

  // 搜索 300ms 防抖
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQ(q.trim());
      setPage(1);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [q]);

  // 国家下拉：从全量前 200 个买家画像里取 distinct（量级远超此数时需后端 facets）
  useEffect(() => {
    api
      .get<BuyerListResponse>('/api/data/buyers?pageSize=200&sort=amount')
      .then((res) => {
        const set = new Set<string>();
        for (const row of res.rows) if (row.country) set.add(row.country);
        setCountries([...set].sort());
      })
      .catch(() => setCountries([]));
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams();
      if (debouncedQ) params.set('q', debouncedQ);
      if (country) params.set('country', country);
      if (hs6.trim()) params.set('hs6', hs6.trim());
      params.set('sort', sort);
      params.set('page', String(page));
      params.set('pageSize', String(pageSize));
      const res = await api.get<BuyerListResponse>(`/api/data/buyers?${params.toString()}`);
      setData(res);
    } catch (err) {
      setError(errMessage(err, '无法获取买家榜'));
    } finally {
      setLoading(false);
    }
  }, [debouncedQ, country, hs6, sort, page, pageSize]);

  useEffect(() => {
    void load();
  }, [load]);

  const totalPages = useMemo(() => {
    if (!data) return 1;
    return Math.max(1, Math.ceil(data.total / data.pageSize));
  }, [data]);

  const resetFilters = () => {
    setQ('');
    setCountry('');
    setHs6('');
    setSort('amount');
    setPage(1);
  };

  const filtersActive = !!debouncedQ || !!country || !!hs6.trim();

  return (
    <div className="space-y-3">
      {/* 工具条 */}
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-card px-3 py-2.5">
        <div className="relative w-full sm:w-64">
          <Search className="absolute left-2.5 top-2.5 size-3.5 text-muted-foreground" />
          <Input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="搜索买家名称"
            aria-label="搜索买家名称"
            className="h-8 pl-8 text-xs"
          />
        </div>
        <select
          value={country}
          onChange={(e) => {
            setCountry(e.target.value);
            setPage(1);
          }}
          aria-label="按国家筛选"
          className="h-8 rounded-lg border border-border bg-card px-2 text-xs outline-none"
        >
          <option value="">全部国家</option>
          {countries.map((code) => (
            <option key={code} value={code}>
              {countryLabel(code)}（{code}）
            </option>
          ))}
        </select>
        <Input
          value={hs6}
          onChange={(e) => {
            setHs6(e.target.value);
            setPage(1);
          }}
          placeholder="HS6（如 730719）"
          aria-label="按 HS6 筛选"
          className="h-8 w-32 text-xs"
        />
        <select
          value={sort}
          onChange={(e) => {
            setSort(e.target.value as 'amount' | 'shipments' | 'recent');
            setPage(1);
          }}
          aria-label="排序方式"
          className="h-8 rounded-lg border border-border bg-card px-2 text-xs outline-none"
        >
          <option value="amount">按采购金额</option>
          <option value="shipments">按单量</option>
          <option value="recent">按最近船期</option>
        </select>
        <select
          value={pageSize}
          onChange={(e) => {
            setPageSize(Number(e.target.value));
            setPage(1);
          }}
          aria-label="每页条数"
          className="h-8 rounded-lg border border-border bg-card px-2 text-xs outline-none"
        >
          {PAGE_SIZES.map((size) => (
            <option key={size} value={size}>
              每页 {size}
            </option>
          ))}
        </select>
        {filtersActive && (
          <button
            type="button"
            onClick={resetFilters}
            className="text-[11px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
          >
            清除筛选
          </button>
        )}
        <span className="ml-auto text-[11px] text-muted-foreground">
          {data ? `共 ${fmtInt(data.total)} 个买家` : ''}
        </span>
      </div>

      {error && <ErrorBox message={error} onRetry={() => void load()} />}

      {/* 表格 */}
      <section className="rounded-xl border border-border bg-card">
        {loading ? (
          <div className="p-3">
            <SkeletonRows rows={6} />
          </div>
        ) : !data || data.rows.length === 0 ? (
          <EmptyState
            icon={filtersActive ? Search : Database}
            title={filtersActive ? '没有匹配的买家' : '还没有买家数据'}
            description={
              filtersActive
                ? '换个关键词，或把国家 / HS6 筛选清空再试。'
                : '先到「导入」页上传一份海关数据表格，买家榜会自动生成。'
            }
            action={
              filtersActive ? (
                <Button size="sm" variant="outline" onClick={resetFilters}>
                  清除筛选条件
                </Button>
              ) : undefined
            }
          />
        ) : (
          <div className="scroll-x-pane overflow-x-auto">
            <table className="w-full min-w-[1000px] text-xs">
              <thead>
                <tr className="border-b border-border text-left text-[10.5px] text-muted-foreground">
                  <th className="px-3.5 py-2 font-medium">买家</th>
                  <th className="px-2 py-2 font-medium">国家</th>
                  <th
                    className="px-2 py-2 text-right font-medium"
                    title="全量口径；近 12 个月口径见详情抽屉"
                  >
                    采购金额
                  </th>
                  <th className="px-2 py-2 text-right font-medium">单量</th>
                  <th className="px-2 py-2 text-right font-medium">供应商</th>
                  <th className="px-2 py-2 font-medium">主要 HS</th>
                  <th className="px-2 py-2 font-medium">最近船期</th>
                  <th className="px-3.5 py-2 font-medium">信号</th>
                </tr>
              </thead>
              <tbody>
                {data.rows.map((row) => (
                  <tr
                    key={row.id}
                    onClick={() => setActiveBuyer(row.id)}
                    className="cursor-pointer border-b border-border/60 transition-colors last:border-0 hover:bg-[#f5efe2]/60"
                    data-buyer-row={row.id}
                  >
                    <td className="max-w-[280px] px-3.5 py-2">
                      <span
                        className="block truncate font-medium text-foreground"
                        title={row.buyer_name}
                      >
                        {row.buyer_name}
                      </span>
                    </td>
                    <td className="px-2 py-2">
                      <CountryCell code={row.country} />
                    </td>
                    <td className="whitespace-nowrap px-2 py-2 text-right tabular-nums font-semibold text-[#8a5f2e]">
                      {fmtUsd(row.total_amount_usd)}
                    </td>
                    <td className="px-2 py-2 text-right tabular-nums">{fmtInt(row.total_shipments)}</td>
                    <td className="px-2 py-2 text-right tabular-nums text-muted-foreground">
                      {fmtInt(row.supplier_count)}
                    </td>
                    <td className="px-2 py-2">
                      {row.top_hs6.length === 0 ? (
                        <span className="text-muted-foreground/70">—</span>
                      ) : (
                        <span className="flex flex-wrap gap-1">
                          {row.top_hs6.slice(0, 3).map((h) => (
                            <span
                              key={h.hs6}
                              className="rounded bg-[#1e3a5f]/[0.07] px-1.5 py-0.5 font-mono text-[10px] text-[#1e3a5f]"
                              title={`${h.hs6} · ${fmtUsd(h.amountUsd)} · ${fmtInt(h.shipments)} 单`}
                            >
                              {h.hs6}
                            </span>
                          ))}
                        </span>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-2 py-2 tabular-nums text-muted-foreground">
                      {row.last_seen ?? '—'}
                    </td>
                    <td className="px-3.5 py-2">
                      <SignalTags types={row.signal_types} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {/* 分页 */}
        {data && data.rows.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 border-t border-border px-3.5 py-2">
            <span className="text-[11px] text-muted-foreground">
              第 {data.page} / {totalPages} 页
            </span>
            <div className="ml-auto flex items-center gap-1">
              <Button
                size="sm"
                variant="outline"
                className="h-7 px-2"
                disabled={data.page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                aria-label="上一页"
              >
                <ChevronLeft className="size-3.5" />
              </Button>
              <Button
                size="sm"
                variant="outline"
                className="h-7 px-2"
                disabled={data.page >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                aria-label="下一页"
              >
                <ChevronRight className="size-3.5" />
              </Button>
            </div>
          </div>
        )}
      </section>

      {activeBuyer && (
        <BuyerDrawer
          buyerId={activeBuyer}
          onClose={() => {
            setActiveBuyer(null);
            if (initialBuyerId) onConsumedInitial();
          }}
        />
      )}
    </div>
  );
}

// ─────────────────────────── 导入 tab ───────────────────────────

/** 导入三步：上传 → 映射 → 预览/提交 */
function ImportTab({ onGotoBuyers }: { onGotoBuyers: () => void }) {
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [upload, setUpload] = useState<UploadResult | null>(null);
  const [sheet, setSheet] = useState('');
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<PreviewResult | null>(null);
  const [committed, setCommitted] = useState<CommitResult | null>(null);
  const [busy, setBusy] = useState<'' | 'upload' | 'preview' | 'commit'>('');
  const [error, setError] = useState('');
  // 错误标题按步骤区分：校验/预检失败不该显示「加载失败」
  const [errorTitle, setErrorTitle] = useState('上传失败');
  const [dragging, setDragging] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const columns = useMemo(
    () => (upload && sheet ? upload.columns[sheet] ?? [] : []),
    [upload, sheet],
  );
  const sampleRows = useMemo(
    () => (upload && sheet ? upload.sample[sheet] ?? [] : []),
    [upload, sheet],
  );

  const reset = () => {
    setStep(1);
    setUpload(null);
    setSheet('');
    setMapping({});
    setPreview(null);
    setCommitted(null);
    setError('');
    if (fileRef.current) fileRef.current.value = '';
  };

  const handleFile = async (file: File) => {
    setError('');
    // 扩展名闸门：accept 只是选择框的提示，拖拽/改后缀都能绕过，这里再挡一次。
    // 只认真正的表格文件；.txt/.tsv 常是说明文档，放进映射页只会让人困惑。
    const ext = file.name.slice(file.name.lastIndexOf('.')).toLowerCase();
    if (!['.xlsx', '.xls', '.csv'].includes(ext)) {
      toast.error('只支持 Excel（.xlsx/.xls）或 CSV 文件');
      return;
    }
    if (file.size > 50 * 1024 * 1024) {
      setError('文件超过 50MB 上限，请拆分后再导入。');
      return;
    }
    setBusy('upload');
    try {
      const formData = new FormData();
      formData.append('file', file);
      const result = await apiFetch<UploadResult>('/api/data/imports', {
        method: 'POST',
        body: formData,
      });
      const firstSheet = result.sheets[0] ?? '';
      setUpload(result);
      setSheet(firstSheet);
      setMapping({ ...(result.suggestedMapping ?? {}) });
      setPreview(null);
      setStep(2);
      if (result.sheets.length > 1) {
        toast.info(`文件含 ${result.sheets.length} 个工作表，已选中「${firstSheet}」`);
      }
    } catch (err) {
      setErrorTitle('上传失败');
      setError(errMessage(err, '上传失败，请确认文件格式'));
    } finally {
      setBusy('');
    }
  };

  const runPreview = async () => {
    if (!upload) return;
    setBusy('preview');
    setError('');
    try {
      const result = await api.post<PreviewResult>(
        `/api/data/imports/${upload.uploadId}/preview`,
        { sheet, mapping },
      );
      setPreview(result);
      setStep(3);
    } catch (err) {
      setErrorTitle('预检未通过');
      setError(errMessage(err, '预检失败'));
    } finally {
      setBusy('');
    }
  };

  const runCommit = async () => {
    if (!upload) return;
    const ok = window.confirm(
      `确认将 ${fmtInt(preview?.parsedRows ?? 0)} 条记录写入海关数据库？\n重复与跳过的行不会入库。`,
    );
    if (!ok) return;
    setBusy('commit');
    setError('');
    try {
      const result = await api.post<CommitResult>(
        `/api/data/imports/${upload.uploadId}/commit`,
        { sheet, mapping },
      );
      setCommitted(result);
      toast.success(`已入库 ${fmtInt(result.inserted)} 条`);
    } catch (err) {
      setErrorTitle('入库未完成');
      setError(errMessage(err, '入库失败'));
    } finally {
      setBusy('');
    }
  };

  // ── 结果页 ──
  if (committed) {
    return (
      <div className="rounded-xl border border-border bg-card p-5">
        <div className="flex items-start gap-2">
          <CheckCircle2 className="mt-0.5 size-5 text-[#4a7c59]" />
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-foreground">导入完成</p>
            <p className="mt-1 text-xs leading-5 text-muted-foreground">
              批次 {committed.batchId.slice(0, 8)}… 已提交，买家画像与信号已重新计算。
            </p>
          </div>
        </div>
        <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
          {[
            { label: '总行数', value: committed.totalRows },
            { label: '已入库', value: committed.inserted },
            { label: '重复跳过', value: committed.duplicated },
            { label: '不合格跳过', value: committed.skipped },
          ].map((item) => (
            <div key={item.label} className="rounded-lg border border-border bg-background p-2.5">
              <div className="text-[10px] text-muted-foreground">{item.label}</div>
              <div className="mt-1 text-sm font-semibold tabular-nums text-[#1e3a5f]">
                {fmtInt(item.value)}
              </div>
            </div>
          ))}
        </div>
        <div className="mt-4 flex flex-wrap gap-2">
          <Button size="sm" onClick={onGotoBuyers}>
            <Users className="size-3.5" />
            查看买家榜
          </Button>
          <Button size="sm" variant="outline" onClick={reset}>
            再导入一个文件
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {/* 步骤条 */}
      <ol className="flex flex-wrap items-center gap-2 text-[11px]">
        {[
          { n: 1, label: '上传文件' },
          { n: 2, label: '字段映射' },
          { n: 3, label: '预检并提交' },
        ].map((item) => {
          const active = step === item.n;
          const done = step > item.n;
          return (
            <li
              key={item.n}
              className={`flex items-center gap-1.5 rounded-full border px-2.5 py-1 ${
                active
                  ? 'border-[#1e3a5f]/25 bg-[#1e3a5f]/[0.07] font-medium text-[#1e3a5f]'
                  : done
                    ? 'border-[#4a7c59]/30 bg-[#4a7c59]/[0.08] text-[#3d6a4a]'
                    : 'border-border bg-card text-muted-foreground'
              }`}
            >
              <span className="grid size-4 place-items-center rounded-full bg-white/70 text-[9px]">
                {done ? '✓' : item.n}
              </span>
              {item.label}
            </li>
          );
        })}
      </ol>

      {error && <ErrorBox title={errorTitle} message={error} />}

      {/* Step 1：上传 */}
      {step === 1 && (
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            const file = e.dataTransfer.files?.[0];
            if (file) void handleFile(file);
          }}
          className={`rounded-xl border-2 border-dashed p-8 text-center transition-colors ${
            dragging
              ? 'border-[#a1743a] bg-[#a1743a]/[0.05]'
              : 'border-border bg-card'
          }`}
        >
          <div className="flex flex-col items-center gap-2">
            <span className="grid size-11 place-items-center rounded-xl border border-border bg-background text-[#a1743a]">
              <FileSpreadsheet className="size-5" />
            </span>
            <p className="text-sm font-medium text-foreground">
              拖拽表格文件到此处，或点击选择
            </p>
            <p className="text-[11px] leading-5 text-muted-foreground">
              支持 .xlsx / .xls / .csv，单个文件不超过 50MB。
              <br />
              首次导入建议先用样本文件跑一遍：data/imports/sample/guomaotong-sample.csv
            </p>
            <input
              ref={fileRef}
              type="file"
              accept=".xlsx,.xls,.csv"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void handleFile(file);
              }}
            />
            <Button
              size="sm"
              className="mt-1"
              disabled={busy === 'upload'}
              onClick={() => fileRef.current?.click()}
            >
              {busy === 'upload' ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <Upload className="size-3.5" />
              )}
              选择文件
            </Button>
          </div>
        </div>
      )}

      {/* Step 2：映射 */}
      {step === 2 && upload && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-card px-3.5 py-2.5">
            <FileSpreadsheet className="size-3.5 text-[#a1743a]" />
            <span className="max-w-[280px] truncate text-xs font-medium text-foreground" title={upload.filename}>
              {upload.filename}
            </span>
            <span className="text-[11px] text-muted-foreground">
              {columns.length} 列
            </span>
            {upload.sheets.length > 1 && (
              <label className="ml-auto flex items-center gap-1.5 text-[11px] text-muted-foreground">
                工作表
                <select
                  value={sheet}
                  onChange={(e) => {
                    const next = e.target.value;
                    setSheet(next);
                    // 换 sheet 后列头可能不同，重新按新列头预填
                    const cols = upload.columns[next] ?? [];
                    const nextMapping: Record<string, string> = {};
                    for (const [field, column] of Object.entries(upload.suggestedMapping ?? {})) {
                      if (cols.includes(column)) nextMapping[field] = column;
                    }
                    setMapping(nextMapping);
                  }}
                  aria-label="选择工作表"
                  className="h-7 rounded-lg border border-border bg-card px-2 text-xs outline-none"
                >
                  {upload.sheets.map((name) => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <Button
              size="sm"
              variant="outline"
              className={upload.sheets.length > 1 ? 'h-7' : 'ml-auto h-7'}
              onClick={reset}
            >
              重新上传
            </Button>
          </div>

          <div className="rounded-xl border border-border bg-card p-3.5">
            <div className="mb-2 flex items-center gap-1.5">
              <span className="text-xs font-semibold text-foreground">字段映射</span>
              <span className="text-[10.5px] text-muted-foreground">
                带 <span className="text-destructive">*</span> 为必填；留空表示该字段不入库
              </span>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
              {IMPORT_FIELDS.map((field) => (
                <label key={field.key} className="flex items-center gap-2">
                  <span className="w-28 shrink-0 text-[11px] text-foreground/80">
                    {field.label}
                    {field.required && <span className="ml-0.5 text-destructive">*</span>}
                  </span>
                  <select
                    value={mapping[field.key] ?? ''}
                    onChange={(e) => {
                      const value = e.target.value;
                      // 清空时保留「空串」而不是删除 key：让后端区分
                      // 「用户明确不导入该字段」与「没表态（可自动补）」，
                      // 否则清掉必填字段会被自动建议值悄悄填回来。
                      setMapping((prev) => ({ ...prev, [field.key]: value }));
                    }}
                    aria-label={`${field.label}对应列`}
                    className={`h-8 min-w-0 flex-1 rounded-lg border bg-background px-2 text-xs outline-none ${
                      field.required && !mapping[field.key]
                        ? 'border-destructive/50'
                        : 'border-border'
                    }`}
                  >
                    <option value="">（不导入）</option>
                    {columns.map((column) => (
                      <option key={column} value={column}>
                        {column}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
            </div>
          </div>

          {/* 前 3 行预览 */}
          <div className="rounded-xl border border-border bg-card">
            <div className="border-b border-border px-3.5 py-2 text-xs font-semibold text-foreground">
              原始数据预览（前 3 行）
            </div>
            <div className="scroll-x-pane overflow-x-auto">
              <table className="w-full min-w-[720px] text-[11px]">
                <thead>
                  <tr className="border-b border-border text-left text-[10px] text-muted-foreground">
                    {columns.slice(0, 8).map((column) => (
                      <th key={column} className="whitespace-nowrap px-2.5 py-1.5 font-medium">
                        {column}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {sampleRows.slice(0, 3).map((row, index) => (
                    <tr key={index} className="border-b border-border/50 last:border-0">
                      {columns.slice(0, 8).map((column) => (
                        <td key={column} className="max-w-[160px] px-2.5 py-1.5">
                          <span className="block truncate" title={String(row[column] ?? '')}>
                            {String(row[column] ?? '')}
                          </span>
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" disabled={busy === 'preview'} onClick={() => void runPreview()}>
              {busy === 'preview' ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <Search className="size-3.5" />
              )}
              预检（不写库）
            </Button>
            <Button size="sm" variant="outline" onClick={reset}>
              取消
            </Button>
          </div>
        </div>
      )}

      {/* Step 3：预览/提交 */}
      {step === 3 && preview && (
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {[
              { label: '总行数', value: preview.totalRows, tone: 'text-foreground' },
              { label: '可入库', value: preview.parsedRows, tone: 'text-[#1e3a5f]' },
              { label: '重复', value: preview.duplicateRows, tone: 'text-[#8a5f2e]' },
              { label: '跳过', value: preview.skippedRows, tone: 'text-destructive' },
            ].map((item) => (
              <div key={item.label} className="rounded-xl border border-border bg-card p-3">
                <div className="text-[10.5px] text-muted-foreground">{item.label}</div>
                <div className={`mt-1 text-lg font-semibold tabular-nums ${item.tone}`}>
                  {fmtInt(item.value)}
                </div>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <section className="rounded-xl border border-border bg-card p-3.5">
              <div className="mb-2 text-xs font-semibold text-foreground">跳过原因</div>
              {preview.skippedRows === 0 ? (
                <p className="text-[11px] text-muted-foreground">没有不合格行</p>
              ) : (
                <ul className="space-y-1 text-[11px]">
                  {Object.entries(preview.skipReasons)
                    .filter(([, count]) => count > 0)
                    .map(([reason, count]) => (
                      <li key={reason} className="flex items-center justify-between">
                        <span className="text-foreground/80">
                          {SKIP_REASON_LABELS[reason] ?? reason}
                        </span>
                        <span className="tabular-nums text-destructive">{fmtInt(count)}</span>
                      </li>
                    ))}
                </ul>
              )}
              <div className="mt-2 border-t border-border/70 pt-2 text-[11px] text-muted-foreground">
                金额合计 <span className="font-medium text-[#8a5f2e]">{fmtUsd2(preview.amountTotalUsd)}</span>
                {' · '}
                日期 {preview.dateRange.first ?? '—'} ~ {preview.dateRange.last ?? '—'}
              </div>
            </section>

            <section className="rounded-xl border border-border bg-card p-3.5">
              <div className="mb-2 text-xs font-semibold text-foreground">分布</div>
              <div className="flex flex-wrap gap-1">
                {preview.countries.map((item) => (
                  <span
                    key={item.key}
                    className="rounded-md bg-[#1e3a5f]/[0.07] px-1.5 py-0.5 text-[10px] text-[#1e3a5f]"
                  >
                    {countryLabel(item.key)} {fmtInt(item.count)}
                  </span>
                ))}
              </div>
              <div className="mt-2 flex flex-wrap gap-1 border-t border-border/70 pt-2">
                {preview.hsTop.slice(0, 6).map((item) => (
                  <span
                    key={item.key}
                    className="rounded-md bg-[#a1743a]/[0.1] px-1.5 py-0.5 font-mono text-[10px] text-[#6b4f2a]"
                  >
                    {item.key} {fmtInt(item.count)}
                  </span>
                ))}
              </div>
            </section>
          </div>

          {/* 归一化后的前 3 行 */}
          {preview.sample.length > 0 && (
            <section className="rounded-xl border border-border bg-card">
              <div className="border-b border-border px-3.5 py-2 text-xs font-semibold text-foreground">
                归一化结果预览（前 3 行）
              </div>
              <div className="scroll-x-pane overflow-x-auto">
                <table className="w-full min-w-[720px] text-[11px]">
                  <thead>
                    <tr className="border-b border-border text-left text-[10px] text-muted-foreground">
                      <th className="px-2.5 py-1.5 font-medium">日期</th>
                      <th className="px-2.5 py-1.5 font-medium">进口商</th>
                      <th className="px-2.5 py-1.5 font-medium">国家</th>
                      <th className="px-2.5 py-1.5 font-medium">HS6</th>
                      <th className="px-2.5 py-1.5 font-medium">供应商</th>
                      <th className="px-2.5 py-1.5 text-right font-medium">金额</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.sample.slice(0, 3).map((row, index) => (
                      <tr key={index} className="border-b border-border/50 last:border-0">
                        <td className="whitespace-nowrap px-2.5 py-1.5 tabular-nums text-muted-foreground">
                          {row.shipmentDate}
                        </td>
                        <td className="max-w-[200px] px-2.5 py-1.5">
                          <span className="block truncate" title={row.buyerName}>
                            {row.buyerName}
                          </span>
                        </td>
                        <td className="whitespace-nowrap px-2.5 py-1.5">
                          {countryLabel(row.buyerCountry)}
                        </td>
                        <td className="whitespace-nowrap px-2.5 py-1.5 font-mono text-[10px]">
                          {row.hs6}
                        </td>
                        <td className="max-w-[180px] px-2.5 py-1.5">
                          <span className="block truncate" title={row.supplierName}>
                            {row.supplierName || '—'}
                          </span>
                        </td>
                        <td className="whitespace-nowrap px-2.5 py-1.5 text-right tabular-nums font-medium text-[#8a5f2e]">
                          {fmtUsd2(row.amountUsd)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              disabled={busy === 'commit' || preview.parsedRows === 0}
              onClick={() => void runCommit()}
            >
              {busy === 'commit' ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <CheckCircle2 className="size-3.5" />
              )}
              确认入库（{fmtInt(preview.parsedRows)} 条）
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setStep(2);
                setPreview(null);
              }}
            >
              返回修改映射
            </Button>
            <Button size="sm" variant="ghost" onClick={reset}>
              取消
            </Button>
            {preview.parsedRows === 0 && (
              <span className="text-[11px] text-muted-foreground">
                没有可入库的新行（全部重复或不合格），不会写入任何数据。
              </span>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// ─────────────────────────── 页面 ───────────────────────────

export function DataAssetsPage() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const isAdmin = useAuthStore((s) => s.user?.role === 'admin');

  const initialTab = ((): TabKey => {
    const tab = searchParams.get('tab');
    return tab === 'buyers' || tab === 'import' ? tab : 'overview';
  })();
  const [tab, setTab] = useState<TabKey>(initialTab);
  const buyerParam = searchParams.get('buyer');

  // 从 CRM 跳过来时（?buyer=xxx）直接落到买家榜并打开该买家
  useEffect(() => {
    if (buyerParam) setTab('buyers');
  }, [buyerParam]);

  const changeTab = (next: string) => {
    const key = (next as TabKey) ?? 'overview';
    setTab(key);
    const params = new URLSearchParams(searchParams);
    params.set('tab', key);
    if (key !== 'buyers') params.delete('buyer');
    setSearchParams(params, { replace: true });
  };

  const consumedInitialBuyer = () => {
    if (!buyerParam) return;
    const params = new URLSearchParams(searchParams);
    params.delete('buyer');
    setSearchParams(params, { replace: true });
  };

  return (
    <div className="min-h-full bg-background">
      <Tabs value={tab} onValueChange={changeTab} className="contents">
        <PageShell
          title="海关数据"
          badge={
            <span className="rounded-full bg-[#a1743a]/[0.1] px-1.5 py-0.5 text-[10px] text-[#6b4f2a]">
              R1 数据底座
            </span>
          }
          tabs={
            <TabsList>
              <TabsTrigger value="overview" className="text-xs">
                概览
              </TabsTrigger>
              <TabsTrigger value="buyers" className="text-xs">
                买家榜
              </TabsTrigger>
              <TabsTrigger value="import" className="text-xs">
                导入
              </TabsTrigger>
            </TabsList>
          }
          actions={
            <Button
              size="sm"
              variant="outline"
              className="h-8"
              onClick={() => navigate('/crm')}
            >
              <Building2 className="size-3.5" />
              客户管理
            </Button>
          }
        >
            <TabsContent value="overview" className="mt-0">
              <OverviewTab
                isAdmin={isAdmin}
                onGotoBuyers={() => changeTab('buyers')}
              />
            </TabsContent>
            <TabsContent value="buyers" className="mt-0">
              <BuyersTab
                initialBuyerId={buyerParam}
                onConsumedInitial={consumedInitialBuyer}
              />
            </TabsContent>
            <TabsContent value="import" className="mt-0">
              <ImportTab onGotoBuyers={() => changeTab('buyers')} />
            </TabsContent>
        </PageShell>
      </Tabs>
    </div>
  );
}
