/**
 * 海关线索（T41）—— CRM 页内 Tab 的主体。
 *
 * 数据全在本机加密库：文件夹、逐笔记录、买家聚合、线索草稿**都不上云**。
 * 因此本组件在纯网页（无 `sanshiEdge.customs`）下不查询、不兜底、不伪造，
 * 只渲染一句「需在桌面客户端使用」。
 *
 * 三段结构（自上而下）：
 *   ① 数据文件夹：添加/扫描（进度+取消）/重新定位/移除（只解绑不删盘）
 *   ② 数据质量：文件级统计 + 失败行导出（逐行 CSV，桌面端补齐行级明细后点亮）
 *   ③ 线索草稿：默认待确认，按 ICP 匹配度倒序；确认入库 / 忽略；已确认留列表打徽标
 *
 * 口径：草稿 7 天惰性过期（桌面端在读的时候标 expired），本组件不跑定时器。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Download,
  FolderOpen,
  Loader2,
  MonitorDown,
  RefreshCw,
  ScanLine,
  ShieldCheck,
  Target,
  Trash2,
  XCircle,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  getCustomsBridge,
  unwrap,
  type CustomsBuyerHit,
  type CustomsDraftStatusFilter,
  type CustomsFolder,
  type CustomsFolderStats,
  type CustomsLeadDraft,
  type CustomsScanPhase,
  type CustomsScanProgress,
} from '@/utils/sanshi-edge';
import {
  buildFailureCsv,
  downloadCsv,
  failureCsvFileName,
} from '@/components/customs/customs-csv';

export interface CustomsLeadsPanelProps {
  /** 待确认草稿数变化（CRM 侧栏/顶部 Tab 徽标用；不传则忽略） */
  onPendingCountChange?: (pending: number) => void;
  /** 打开已入库客户（默认跳 /crm?customer=<id>；测试可注入） */
  onOpenCustomer?: (customerId: string) => void;
}

/** 草稿状态筛选（顺序即 UI 顺序） */
const STATUS_TABS: Array<{ key: CustomsDraftStatusFilter; label: string }> = [
  { key: 'pending', label: '待确认' },
  { key: 'confirmed', label: '已确认' },
  { key: 'dismissed', label: '已忽略' },
  { key: 'expired', label: '已过期' },
  { key: 'all', label: '全部' },
];

const PHASE_LABEL: Record<CustomsScanPhase, string> = {
  listing: '正在列目录',
  scanning: '正在遍历文件',
  parsing: '正在解析表格',
  aggregating: '正在聚合买家',
  done: '扫描完成',
};

/** 桌面端错误里含这些字样即视为「本地库锁定」，给恢复指引而不是裸报错 */
const LOCKED_HINT = /未解锁|锁定|key_lost|恢复码/;

const fmtNum = (n: number | null | undefined): string =>
  typeof n === 'number' && Number.isFinite(n) ? n.toLocaleString('zh-CN') : '—';

const fmtDate = (iso: string | null | undefined): string => {
  if (!iso) return '—';
  const text = String(iso);
  return text.length >= 10 ? text.slice(0, 10) : text;
};

const fmtDateTime = (iso: string | null | undefined): string => {
  if (!iso) return '—';
  const date = new Date(String(iso));
  if (Number.isNaN(date.getTime())) return String(iso);
  return date.toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
};

const scoreTone = (score: number): { bar: string; text: string } => {
  if (score >= 80) return { bar: 'bg-emerald-500', text: 'text-emerald-700' };
  if (score >= 60) return { bar: 'bg-amber-500', text: 'text-amber-700' };
  return { bar: 'bg-slate-400', text: 'text-slate-600' };
};

/** 草稿排序：ICP 匹配度倒序（空值最后）→ 最近交易倒序 → 公司名 */
export function sortDraftsByIcp(drafts: CustomsLeadDraft[]): CustomsLeadDraft[] {
  const score = (d: CustomsLeadDraft): number =>
    typeof d.icpScore === 'number' && Number.isFinite(d.icpScore) ? d.icpScore : -1;
  return [...drafts].sort((a, b) => {
    const byScore = score(b) - score(a);
    if (byScore !== 0) return byScore;
    const byDate = (b.lastTradeAt ?? '').localeCompare(a.lastTradeAt ?? '');
    if (byDate !== 0) return byDate;
    return a.companyName.localeCompare(b.companyName, 'zh-Hans-CN');
  });
}

export function CustomsLeadsPanel({ onPendingCountChange, onOpenCustomer }: CustomsLeadsPanelProps) {
  const navigate = useNavigate();
  const bridge = typeof window === 'undefined' ? undefined : getCustomsBridge();
  const supported = Boolean(bridge);

  const [folders, setFolders] = useState<CustomsFolder[]>([]);
  const [statsMap, setStatsMap] = useState<Record<string, CustomsFolderStats>>({});
  const [drafts, setDrafts] = useState<CustomsLeadDraft[]>([]);
  const [status, setStatus] = useState<CustomsDraftStatusFilter>('pending');
  const [buyers, setBuyers] = useState<Record<string, CustomsBuyerHit>>({});
  const [loading, setLoading] = useState(false);
  const [draftsLoading, setDraftsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [locked, setLocked] = useState(false);
  const [busyFolderId, setBusyFolderId] = useState<string | null>(null);
  const [busyDraftId, setBusyDraftId] = useState<string | null>(null);
  const [scan, setScan] = useState<{ folderId: string; progress: CustomsScanProgress | null } | null>(
    null,
  );
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [exportingId, setExportingId] = useState<string | null>(null);

  const scanRef = useRef<{ folderId: string; progress: CustomsScanProgress | null } | null>(null);
  scanRef.current = scan;

  const handleFailure = useCallback((err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err ?? '未知错误');
    if (LOCKED_HINT.test(msg)) {
      setLocked(true);
      setError(msg);
      return;
    }
    setError(msg);
  }, []);

  /** 文件夹 + 统计 */
  const loadFolders = useCallback(async (): Promise<CustomsFolder[]> => {
    if (!bridge) return [];
    setLoading(true);
    try {
      const list = unwrap(await bridge.listFolders());
      setFolders(list);
      const pairs = await Promise.all(
        list.map(async (folder) => {
          try {
            return [folder.id, unwrap(await bridge.stats(folder.id))] as const;
          } catch {
            return null;
          }
        }),
      );
      const next: Record<string, CustomsFolderStats> = {};
      for (const pair of pairs) if (pair) next[pair[0]] = pair[1];
      setStatsMap(next);
      setError(null);
      setLocked(false);
      return list;
    } catch (err) {
      handleFailure(err);
      return [];
    } finally {
      setLoading(false);
    }
  }, [bridge, handleFailure]);

  /** 草稿列表（按状态筛选；桌面端排序是 created_at DESC，这里再按 ICP 倒序） */
  const loadDrafts = useCallback(
    async (nextStatus: CustomsDraftStatusFilter): Promise<CustomsLeadDraft[]> => {
      if (!bridge) return [];
      setDraftsLoading(true);
      try {
        const rows = unwrap(await bridge.drafts.list({ status: nextStatus, limit: 200 }));
        const sorted = sortDraftsByIcp(rows);
        setDrafts(sorted);
        setError(null);
        return sorted;
      } catch (err) {
        handleFailure(err);
        return [];
      } finally {
        setDraftsLoading(false);
      }
    },
    [bridge, handleFailure],
  );

  /** 交易次数在买家聚合里（草稿本身不存），按需按文件夹批量取一次，失败不影响主流程 */
  const loadBuyers = useCallback(
    async (list: CustomsLeadDraft[]) => {
      if (!bridge) return;
      const folderIds = Array.from(
        new Set(list.map((d) => d.folderId).filter((id): id is string => Boolean(id))),
      );
      if (folderIds.length === 0) return;
      const next: Record<string, CustomsBuyerHit> = {};
      await Promise.all(
        folderIds.map(async (folderId) => {
          try {
            const hits = unwrap(await bridge.listBuyers({ folderId, limit: 500 }));
            for (const hit of hits) next[`${folderId}:${hit.buyerKey}`] = hit;
          } catch {
            /* 买家聚合拿不到就少显示交易次数，不影响确认入库 */
          }
        }),
      );
      setBuyers((prev) => ({ ...prev, ...next }));
    },
    [bridge],
  );

  const refresh = useCallback(async () => {
    const list = await loadFolders();
    const rows = await loadDrafts(status);
    void loadBuyers(rows);
    if (list.length === 0) setDrafts([]);
  }, [loadDrafts, loadFolders, loadBuyers, status]);

  // 首次挂载：文件夹 + 草稿 + 买家聚合（后续切筛选只走下面那个 effect）
  const firstStatusRun = useRef(true);
  useEffect(() => {
    if (!supported || !bridge) return;
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [supported]);

  useEffect(() => {
    if (!bridge) return;
    const off = bridge.onScanProgress((evt) => {
      const current = scanRef.current;
      if (!current || !evt || evt.folderId !== current.folderId) return;
      setScan({ folderId: current.folderId, progress: evt.progress });
    });
    return () => {
      try {
        off?.();
      } catch {
        /* 取消订阅失败：忽略 */
      }
    };
  }, [bridge]);

  // 切换筛选只重取草稿（首帧由上面的 mount effect 负责，避免重复读库）
  useEffect(() => {
    if (!supported || !bridge) return;
    if (firstStatusRun.current) {
      firstStatusRun.current = false;
      return;
    }
    void (async () => {
      const rows = await loadDrafts(status);
      void loadBuyers(rows);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status]);

  // 待确认数上报（只在 pending 视图下准确；其余视图取不到全量计数，保持上一次的值）
  useEffect(() => {
    if (!onPendingCountChange) return;
    if (status !== 'pending') return;
    onPendingCountChange(drafts.filter((d) => d.status === 'pending').length);
  }, [drafts, onPendingCountChange, status]);

  const pendingVisible = useMemo(
    () => drafts.filter((d) => d.status === 'pending').length,
    [drafts],
  );

  const totalRows = useMemo(
    () => folders.reduce((sum, f) => sum + (statsMap[f.id]?.rowCount ?? 0), 0),
    [folders, statsMap],
  );

  const totalFailures = useMemo(
    () =>
      folders.reduce(
        (sum, f) => sum + (statsMap[f.id]?.filesFailed ?? 0) + (statsMap[f.id]?.rowFailed ?? 0),
        0,
      ),
    [folders, statsMap],
  );

  // ── 文件夹操作 ──────────────────────────────────────────────────────────

  const startScan = useCallback(
    async (folderId: string, force: boolean) => {
      if (!bridge) return;
      setScan({ folderId, progress: { phase: 'listing', filesTotal: 0, filesDone: 0 } });
      try {
        const result = unwrap(await bridge.scan(folderId, { force }));
        const parts = [
          `新入库 ${fmtNum(result.rowsInserted)} 行`,
          result.rowsDuplicated > 0 ? `重复跳过 ${fmtNum(result.rowsDuplicated)} 行` : '',
          result.filesSkipped > 0 ? `未变更跳过 ${result.filesSkipped} 个文件` : '',
          result.filesFailed > 0 ? `失败 ${result.filesFailed} 个文件` : '',
          result.cancelled ? '已取消（已完成部分保留）' : '',
        ].filter(Boolean);
        toast.success(`扫描完成：${parts.join(' · ') || '没有可解析数据'}`);
        if (result.warnings.length > 0) toast.message(result.warnings[0]);
      } catch (err) {
        handleFailure(err);
      } finally {
        setScan(null);
        await refresh();
      }
    },
    [bridge, handleFailure, refresh],
  );

  const handleAdd = useCallback(async () => {
    if (!bridge) return;
    try {
      const picked = unwrap(await bridge.pickFolder());
      if (!picked) return;
      const added = unwrap(
        await bridge.addFolder({ rootPath: picked.path, displayName: picked.displayName }),
      );
      if (added.alreadyAdded) {
        toast.message('这个文件夹已经添加过了，已为你刷新列表');
        await refresh();
        return;
      }
      toast.success('已添加，开始扫描');
      await refresh();
      await startScan(added.folderId, false);
    } catch (err) {
      handleFailure(err);
    }
  }, [bridge, handleFailure, refresh, startScan]);

  const handleRelocate = useCallback(
    async (folderId: string) => {
      if (!bridge) return;
      setBusyFolderId(folderId);
      try {
        const picked = unwrap(await bridge.pickFolder());
        if (!picked) return;
        unwrap(await bridge.relocateFolder({ folderId, newRootPath: picked.path }));
        toast.success('路径已更新，可以重新扫描了');
        await refresh();
      } catch (err) {
        handleFailure(err);
      } finally {
        setBusyFolderId(null);
      }
    },
    [bridge, handleFailure, refresh],
  );

  const handleRemove = useCallback(
    async (folder: CustomsFolder) => {
      if (!bridge) return;
      const ok = window.confirm(
        `移除「${folder.displayName}」？\n\n只是不再把它纳入海关线索，**磁盘上的原文件夹和里面的文件不会被删除**。\n本机已解析入库的数据会被清掉。`,
      );
      if (!ok) return;
      setBusyFolderId(folder.id);
      try {
        unwrap(await bridge.removeFolder(folder.id));
        toast.success('已移除（原文件夹仍在磁盘上）');
        await refresh();
      } catch (err) {
        handleFailure(err);
      } finally {
        setBusyFolderId(null);
      }
    },
    [bridge, handleFailure, refresh],
  );

  const handleCancelScan = useCallback(
    async (folderId: string) => {
      if (!bridge) return;
      try {
        unwrap(await bridge.cancelScan(folderId));
        toast.message('已请求取消，已解析部分会保留');
      } catch (err) {
        handleFailure(err);
      }
    },
    [bridge, handleFailure],
  );

  // ── 草稿操作 ────────────────────────────────────────────────────────────

  const handleConfirm = useCallback(
    async (draft: CustomsLeadDraft) => {
      if (!bridge) return;
      setBusyDraftId(draft.id);
      try {
        const result = unwrap(await bridge.drafts.confirm({ id: draft.id }));
        // 就地打标，不从列表里抽走：用户要能看到「刚确认的这条去哪了」
        setDrafts((prev) =>
          prev.map((item) =>
            item.id === draft.id
              ? { ...item, status: 'confirmed', confirmedCustomerId: result.customerId }
              : item,
          ),
        );
        toast.success(
          result.alreadyExists
            ? `已在 CRM 里（同公司名客户已存在）：${draft.companyName}`
            : `已入 CRM：${draft.companyName}`,
        );
      } catch (err) {
        handleFailure(err);
      } finally {
        setBusyDraftId(null);
      }
    },
    [bridge, handleFailure],
  );

  const handleDismiss = useCallback(
    async (draft: CustomsLeadDraft) => {
      if (!bridge) return;
      const ok = window.confirm(`忽略「${draft.companyName}」这条线索？\n忽略后不会进 CRM，可在「已忽略」里查看。`);
      if (!ok) return;
      setBusyDraftId(draft.id);
      try {
        unwrap(await bridge.drafts.dismiss({ id: draft.id }));
        // 待确认视图下忽略后应移出列表；其它视图就地打标
        setDrafts((prev) =>
          status === 'pending' || status === 'all'
            ? prev.map((item) => (item.id === draft.id ? { ...item, status: 'dismissed' } : item))
            : prev,
        );
        toast.success('已忽略');
        if (status === 'pending') {
          const rows = await loadDrafts('pending');
          void loadBuyers(rows);
        }
      } catch (err) {
        handleFailure(err);
      } finally {
        setBusyDraftId(null);
      }
    },
    [bridge, handleFailure, loadBuyers, loadDrafts, status],
  );

  const openCustomer = useCallback(
    (customerId: string) => {
      if (onOpenCustomer) {
        onOpenCustomer(customerId);
        return;
      }
      navigate(`/crm?customer=${encodeURIComponent(customerId)}`);
    },
    [navigate, onOpenCustomer],
  );

  // ── 失败行导出 ──────────────────────────────────────────────────────────

  const errorsBridge = bridge?.errors;
  const failuresSupported = Boolean(errorsBridge);

  const handleExportFailures = useCallback(
    async (folder: CustomsFolder) => {
      if (!errorsBridge) return;
      setExportingId(folder.id);
      try {
        const rows = unwrap(await errorsBridge.list({ folderId: folder.id, limit: 5000 }));
        if (rows.length === 0) {
          toast.message('这个文件夹没有失败行，无需导出');
          return;
        }
        downloadCsv(failureCsvFileName(), buildFailureCsv(rows));
        toast.success(`已导出 ${rows.length} 条失败行`);
      } catch (err) {
        handleFailure(err);
      } finally {
        setExportingId(null);
      }
    },
    [errorsBridge, handleFailure],
  );

  // ── 渲染 ────────────────────────────────────────────────────────────────

  if (!supported) {
    return (
      <section
        data-customs-desktop-only
        className="mx-auto max-w-3xl rounded-2xl border border-[#e2d8cc] bg-[#fffdf8] p-6 text-center"
      >
        <MonitorDown className="mx-auto size-8 text-[#a1743a]" />
        <h3 className="mt-3 text-sm font-semibold text-[#3d3427]">
          海关线索需在桌面客户端使用（数据只存本机，不上传云端）
        </h3>
        <p className="mx-auto mt-2 max-w-xl text-xs leading-relaxed text-[#8a7f6b]">
          海关数据的解析、索引与线索草稿全部在你自己电脑上完成，网页端读不到这些明细，
          因此这里不做任何展示或替代。请打开三施桌面客户端，在「CRM系统 → 海关线索」里添加数据文件夹；
          还没有客户端可在官网下载安装包，装好登录同一个账号即可。
        </p>
      </section>
    );
  }

  if (locked) {
    return (
      <section
        data-customs-locked
        className="mx-auto max-w-3xl rounded-2xl border border-amber-300 bg-amber-50 p-6 text-center"
      >
        <AlertTriangle className="mx-auto size-8 text-amber-600" />
        <h3 className="mt-3 text-sm font-semibold text-amber-900">本地库已锁定，暂时读不到海关线索</h3>
        <p className="mx-auto mt-2 max-w-xl text-xs leading-relaxed text-amber-800">
          本机数据是加密存储的，需要用恢复码解锁后才能读取。请到桌面客户端完成解锁/恢复，回到这里会自动重新加载。
          {error && <span className="mt-1 block text-[11px] opacity-70">（{error}）</span>}
        </p>
        <Button size="sm" variant="outline" className="mt-3" onClick={() => void refresh()}>
          <RefreshCw className="mr-1.5 size-3.5" />重新尝试
        </Button>
      </section>
    );
  }

  const noFolders = folders.length === 0;
  const noRows = !noFolders && totalRows === 0;
  const noDrafts = drafts.length === 0;

  return (
    <div data-customs-panel className="space-y-4 px-4 py-4 lg:px-6">
      {error && !locked && (
        <div
          data-customs-error
          className="mx-auto flex max-w-7xl items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2.5 text-xs text-red-700"
        >
          <XCircle className="mt-0.5 size-4 shrink-0" />
          <span className="min-w-0 flex-1 break-words">读取本地海关数据失败：{error}</span>
          <button
            type="button"
            onClick={() => void refresh()}
            className="shrink-0 rounded-md border border-red-300 px-2 py-0.5 text-[11px] hover:bg-red-100"
          >
            重试
          </button>
        </div>
      )}

      {/* ① 数据文件夹 */}
      <section className="mx-auto max-w-7xl rounded-2xl border border-[#e2d8cc] bg-[#fffdf8] p-4">
        <header className="mb-3 flex flex-wrap items-center gap-2">
          <FolderOpen className="size-4 text-[#a1743a]" />
          <h3 className="text-sm font-semibold text-[#3d3427]">数据文件夹</h3>
          <span className="rounded-full bg-[#f3eadc] px-2 py-0.5 text-[10px] text-[#8a5f2e]">
            {folders.length} 个
          </span>
          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] text-emerald-700">
            <ShieldCheck className="size-3" />仅本人可见 · 不上传云端
          </span>
          <div className="ml-auto flex items-center gap-2">
            <Button size="sm" variant="outline" onClick={() => void refresh()} disabled={loading}>
              {loading ? <Loader2 className="mr-1.5 size-3.5 animate-spin" /> : <RefreshCw className="mr-1.5 size-3.5" />}
              刷新
            </Button>
            <Button size="sm" onClick={() => void handleAdd()}>
              <FolderOpen className="mr-1.5 size-3.5" />添加数据文件夹
            </Button>
          </div>
        </header>

        {noFolders ? (
          <div data-customs-empty-folders className="rounded-xl border border-dashed border-[#dfd3bf] px-4 py-8 text-center">
            <FolderOpen className="mx-auto size-7 text-[#c6b79c]" />
            <p className="mt-2 text-xs font-medium text-[#3d3427]">还没添加数据文件夹</p>
            <p className="mx-auto mt-1 max-w-md text-[11px] leading-relaxed text-[#8a7f6b]">
              把你的海关数据交付包根目录选进来（支持 .xlsx / .xls / .csv，最多 3 层子目录）。
              解析出的买家与交易明细只保存在本机。
            </p>
            <Button size="sm" className="mt-3" onClick={() => void handleAdd()}>
              <FolderOpen className="mr-1.5 size-3.5" />添加数据文件夹
            </Button>
          </div>
        ) : (
          <ul className="space-y-2.5">
            {folders.map((folder) => {
              const stat = statsMap[folder.id];
              const scanning = scan?.folderId === folder.id;
              const missing = stat?.missing ?? false;
              return (
                <li
                  key={folder.id}
                  data-customs-folder={folder.id}
                  className="rounded-xl border border-[#e8dfcf] bg-white p-3.5"
                >
                  <div className="flex flex-wrap items-start gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-sm font-semibold text-[#3d3427]">
                          {folder.displayName}
                        </span>
                        {missing && (
                          <span className="shrink-0 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] text-amber-800">
                            路径已失效
                          </span>
                        )}
                        {scanning && (
                          <span className="shrink-0 rounded-full bg-blue-50 px-2 py-0.5 text-[10px] text-blue-700">
                            扫描中
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 truncate text-[11px] text-[#9a8f7b]" title={folder.rootPath}>
                        {folder.rootPath}
                      </p>
                    </div>
                    <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                      {missing ? (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={busyFolderId === folder.id}
                          onClick={() => void handleRelocate(folder.id)}
                        >
                          重新定位
                        </Button>
                      ) : null}
                      {scanning ? (
                        <Button size="sm" variant="outline" onClick={() => void handleCancelScan(folder.id)}>
                          取消扫描
                        </Button>
                      ) : (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={missing || Boolean(scan)}
                          onClick={() => void startScan(folder.id, true)}
                        >
                          <ScanLine className="mr-1.5 size-3.5" />重新扫描
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="outline"
                        className="text-red-600"
                        disabled={busyFolderId === folder.id || scanning}
                        onClick={() => void handleRemove(folder)}
                      >
                        <Trash2 className="mr-1.5 size-3.5" />移除
                      </Button>
                    </div>
                  </div>

                  <dl className="mt-2.5 grid grid-cols-2 gap-x-3 gap-y-1.5 text-[11px] sm:grid-cols-4">
                    <div>
                      <dt className="text-[#9a8f7b]">文件数</dt>
                      <dd className="tabular-nums font-medium text-[#3d3427]">
                        {fmtNum(stat?.fileCount ?? folder.fileCount)}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[#9a8f7b]">行数</dt>
                      <dd className="tabular-nums font-medium text-[#3d3427]">
                        {fmtNum(stat?.rowCount ?? folder.rowCount)}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[#9a8f7b]">买家数</dt>
                      <dd className="tabular-nums font-medium text-[#3d3427]">
                        {fmtNum(stat?.buyerCount ?? folder.buyerCount)}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[#9a8f7b]">最近扫描</dt>
                      <dd className="font-medium text-[#3d3427]">
                        {fmtDateTime(stat?.lastScanAt ?? folder.lastScanAt)}
                      </dd>
                    </div>
                  </dl>

                  {/* ② 数据质量 */}
                  <div className="mt-2.5 rounded-lg bg-[#faf8f2] px-3 py-2">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[#6b6154]">
                      <span className="font-medium text-[#3d3427]">数据质量</span>
                      <span>成功 {fmtNum(stat?.filesOk ?? 0)} 个文件</span>
                      <span className={stat?.filesFailed ? 'text-amber-700' : ''}>
                        失败 {fmtNum(stat?.filesFailed ?? 0)} 个文件
                      </span>
                      <span>格式不支持 {fmtNum(stat?.filesUnsupported ?? 0)} 个</span>
                      <span className={stat?.rowFailed ? 'text-amber-700' : ''}>
                        失败行 {fmtNum(stat?.rowFailed ?? 0)} 行
                      </span>
                      <span className="ml-auto">
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={!failuresSupported || exportingId === folder.id || (stat?.rowFailed ?? 0) + (stat?.filesFailed ?? 0) === 0}
                          title={
                            failuresSupported
                              ? '逐失败行导出，含行号与失败原因（Excel 可直接打开）'
                              : '当前桌面客户端还没有提供行级失败明细，升级客户端后可用'
                          }
                          onClick={() => void handleExportFailures(folder)}
                        >
                          {exportingId === folder.id ? (
                            <Loader2 className="mr-1.5 size-3.5 animate-spin" />
                          ) : (
                            <Download className="mr-1.5 size-3.5" />
                          )}
                          导出失败行
                        </Button>
                      </span>
                    </div>
                    {!failuresSupported && (
                      <p className="mt-1 text-[10.5px] leading-relaxed text-[#9a8f7b]">
                        当前桌面客户端只提供文件级失败原因，逐行明细（行号 + 原因 + 字段摘要）需升级客户端后可用。
                      </p>
                    )}
                  </div>

                  {scanning && (
                    <div data-customs-progress className="mt-2.5">
                      <div className="flex items-center justify-between text-[11px] text-[#6b6154]">
                        <span>
                          {PHASE_LABEL[scan?.progress?.phase ?? 'listing']}
                          {scan?.progress?.currentFile ? ` · ${scan.progress.currentFile}` : ''}
                        </span>
                        <span className="tabular-nums">
                          {fmtNum(scan?.progress?.filesDone ?? 0)} / {fmtNum(scan?.progress?.filesTotal ?? 0)}
                        </span>
                      </div>
                      <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-[#efe6d7]">
                        <div
                          className="h-full rounded-full bg-[#c9974f] transition-all duration-300"
                          style={{
                            width: `${
                              scan?.progress && scan.progress.filesTotal > 0
                                ? Math.min(
                                    100,
                                    Math.round(
                                      (scan.progress.filesDone / scan.progress.filesTotal) * 100,
                                    ),
                                  )
                                : 5
                            }%`,
                          }}
                        />
                      </div>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* ③ 线索草稿 */}
      <section className="mx-auto max-w-7xl rounded-2xl border border-[#e2d8cc] bg-[#fffdf8] p-4">
        <header className="mb-3 flex flex-wrap items-center gap-2">
          <Target className="size-4 text-[#a1743a]" />
          <h3 className="text-sm font-semibold text-[#3d3427]">线索草稿</h3>
          <span className="rounded-full bg-[#f3eadc] px-2 py-0.5 text-[10px] text-[#8a5f2e]">
            待确认 {fmtNum(pendingVisible)}
          </span>
          <div className="ml-auto flex flex-wrap items-center gap-1">
            {STATUS_TABS.map((tab) => (
              <button
                key={tab.key}
                type="button"
                data-customs-status-tab={tab.key}
                aria-pressed={status === tab.key}
                onClick={() => setStatus(tab.key)}
                className={`rounded-full px-2.5 py-1 text-[11px] transition-colors ${
                  status === tab.key
                    ? 'bg-[#a1743a] font-semibold text-white'
                    : 'bg-[#f3eadc] text-[#8a5f2e] hover:bg-[#ece0cc]'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </header>

        {draftsLoading && noDrafts ? (
          <div className="flex items-center justify-center py-8 text-xs text-[#9a8f7b]">
            <Loader2 className="mr-2 size-4 animate-spin" />正在读取本机线索草稿
          </div>
        ) : noDrafts ? (
          <div data-customs-empty-drafts className="rounded-xl border border-dashed border-[#dfd3bf] px-4 py-8 text-center">
            <Target className="mx-auto size-7 text-[#c6b79c]" />
            <p className="mt-2 text-xs font-medium text-[#3d3427]">
              {status === 'pending'
                ? noRows
                  ? '文件夹里没有可解析数据'
                  : '暂无待确认线索'
                : '这个状态下没有线索'}
            </p>
            <p className="mx-auto mt-1 max-w-lg text-[11px] leading-relaxed text-[#8a7f6b]">
              {status !== 'pending'
                ? '换个状态看看：「已确认」是已进 CRM 的，「已忽略 / 已过期」能查到为什么没入库。'
                : noRows
                  ? '常见原因：文件格式不支持（只认 .xlsx / .xls / .csv，PDF 需文本型）、表头列名没被识别（买家/日期/金额至少要能认出两列）、或文件夹还没扫描过。'
                  : '线索草稿由桌面端基于本机海关数据生成，生成后会出现在这里等你确认。确认之前不会写入 CRM。'}
            </p>
          </div>
        ) : (
          <ul className="space-y-2.5">
            {drafts.map((draft) => {
              const isBusy = busyDraftId === draft.id;
              const score = typeof draft.icpScore === 'number' ? draft.icpScore : null;
              const tone = scoreTone(score ?? 0);
              const key = draft.folderId && draft.buyerKey ? `${draft.folderId}:${draft.buyerKey}` : '';
              const buyer = key ? buyers[key] : undefined;
              const open = Boolean(expanded[draft.id]);
              const canAct = draft.status === 'pending';
              return (
                <li
                  key={draft.id}
                  data-customs-draft={draft.id}
                  data-draft-status={draft.status}
                  className="rounded-xl border border-[#e8dfcf] bg-white p-3.5"
                >
                  <div className="flex flex-wrap items-start gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-sm font-semibold text-[#3d3427]">
                          {draft.companyName || '（未命名公司）'}
                        </span>
                        {draft.status === 'confirmed' && (
                          <span
                            data-customs-confirmed-badge
                            className="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-medium text-emerald-700"
                          >
                            <CheckCircle2 className="size-3" />已入 CRM
                          </span>
                        )}
                        {draft.status === 'dismissed' && (
                          <span className="shrink-0 rounded-full bg-slate-100 px-2 py-0.5 text-[10px] text-slate-600">
                            已忽略
                          </span>
                        )}
                        {draft.status === 'expired' && (
                          <span className="shrink-0 rounded-full bg-slate-100 px-2 py-0.5 text-[10px] text-slate-600">
                            已过期
                          </span>
                        )}
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-[#6b6154]">
                        <span>{draft.country || '国家待核实'}</span>
                        <span>HS {draft.hs6 || '—'}</span>
                        <span>最近交易 {fmtDate(draft.lastTradeAt)}</span>
                        <span>交易次数 {fmtNum(buyer?.tradeCount ?? null)}</span>
                        <span>估算规模 {draft.scaleEstimate || draft.amountRange || '待核实'}</span>
                      </div>
                    </div>
                    <div className="w-28 shrink-0">
                      <div className="flex items-baseline justify-between text-[10.5px] text-[#9a8f7b]">
                        <span>匹配度</span>
                        <span className={`tabular-nums font-semibold ${tone.text}`}>
                          {score === null ? '—' : score}
                        </span>
                      </div>
                      <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-[#efe6d7]">
                        <div
                          className={`h-full rounded-full ${tone.bar}`}
                          style={{ width: `${Math.max(0, Math.min(100, score ?? 0))}%` }}
                        />
                      </div>
                    </div>
                  </div>

                  {(draft.reason || draft.pitch) && (
                    <div className="mt-2">
                      <button
                        type="button"
                        aria-expanded={open}
                        onClick={() =>
                          setExpanded((prev) => ({ ...prev, [draft.id]: !prev[draft.id] }))
                        }
                        className="inline-flex items-center gap-1 text-[11px] font-medium text-[#a1743a]"
                      >
                        {open ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
                        {open ? '收起判断理由与话术' : '展开判断理由与切入话术'}
                      </button>
                      {open && (
                        <div className="mt-1.5 space-y-1.5 rounded-lg bg-[#faf8f2] px-3 py-2 text-[11px] leading-relaxed text-[#4e463b]">
                          {draft.reason && (
                            <p>
                              <span className="font-medium text-[#3d3427]">判断理由：</span>
                              {draft.reason}
                            </p>
                          )}
                          {draft.pitch && (
                            <p>
                              <span className="font-medium text-[#3d3427]">切入话术：</span>
                              {draft.pitch}
                            </p>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-[#f1e9db] pt-2">
                    {canAct ? (
                      <>
                        <Button size="sm" disabled={isBusy} onClick={() => void handleConfirm(draft)}>
                          {isBusy ? (
                            <Loader2 className="mr-1.5 size-3.5 animate-spin" />
                          ) : (
                            <CheckCircle2 className="mr-1.5 size-3.5" />
                          )}
                          确认入库
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={isBusy}
                          onClick={() => void handleDismiss(draft)}
                        >
                          忽略
                        </Button>
                      </>
                    ) : draft.status === 'confirmed' ? (
                      draft.confirmedCustomerId ? (
                        <button
                          type="button"
                          data-customs-open-customer={draft.confirmedCustomerId}
                          onClick={() => openCustomer(draft.confirmedCustomerId as string)}
                          className="inline-flex items-center gap-1 text-[11px] font-medium text-[#a1743a] hover:underline"
                        >
                          在 CRM 里查看这条客户
                          <ArrowRight className="size-3.5" />
                        </button>
                      ) : (
                        <span className="text-[11px] text-[#6b6154]">已入 CRM（未返回客户 ID）</span>
                      )
                    ) : draft.status === 'expired' ? (
                      <span className="text-[11px] text-[#8a7f6b]">
                        已过期（7 天），重新扫描后可再生成
                      </span>
                    ) : (
                      <span className="text-[11px] text-[#8a7f6b]">已忽略，不会进 CRM</span>
                    )}
                    <span className="ml-auto text-[10.5px] text-[#b3a894]">
                      {draft.status === 'pending'
                        ? `过期时间 ${fmtDate(draft.expiresAt)}`
                        : `更新于 ${fmtDateTime(draft.updatedAt)}`}
                    </span>
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        {totalFailures > 0 && failuresSupported && (
          <p className="mt-2.5 text-[10.5px] leading-relaxed text-[#9a8f7b]">
            有 {fmtNum(totalFailures)} 项数据质量问题（失败文件 / 失败行），可在上方各文件夹的「导出失败行」里拿到逐行明细。
          </p>
        )}
      </section>
    </div>
  );
}

export default CustomsLeadsPanel;
