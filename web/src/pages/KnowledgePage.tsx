// 资产库 · 知识库中心 — 在原知识库页面基础上按 §3.3 扩展。
// 「企业知识」页签：
//   ① 桌面端 + 本地库 ready → 本地加密库（T25，本机存储）；
//   ② 其余（浏览器）→ 云端条目面板 CloudKnowledgePanel，读写本组织的
//      /api/business/knowledge（docs/126：不再走全局只读的 /api/kb 代理）。
// 业务模板 / 素材文件 / 工作成果 / 待审核草稿 / 关联关系仍为业务资产层，
// 第一版使用 services/asset-library-demo.ts 示例常量（仅供预览界面结构）。
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useUiStyle } from '../hooks/useUiStyle';
import { NeoModuleNav, NeoContentFrame } from '../components/common/NeoModuleNav';
import {
  AlertTriangle,
  Award,
  BookOpen,
  Building2,
  ChevronDown,
  Database,
  Download,
  FileText,
  Image,
  Loader2,
  Package,
  Search,
  ShieldCheck,
  Sparkles,
  Table,
  Tag,
  Video,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { toast } from 'sonner';
import { KnowledgeGraph } from '../components/knowledge/KnowledgeGraph';
import {
  KnowledgeStorageBanner,
  LocalAssetsPanel,
  LocalKnowledgePanel,
  useLocalKnowledge,
} from '../components/knowledge/LocalKnowledge';
import { CloudKnowledgePanel } from '../components/knowledge/CloudKnowledgePanel';
import { ProposalLibraryPage } from './ProposalLibraryPage';
import { useSearchParams } from 'react-router-dom';
import { api, apiFetch } from '../api/client';
import { EmptyState } from '@/components/common/EmptyState';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { invokeDigitalEmployee } from '../utils/agent-bridge';
import { objectRoute } from '../utils/object-routes';
import {
  ASSET_PERMISSION_RULES,
  ASSET_RELATIONS,
  BUSINESS_TEMPLATES,
  MATERIAL_FILES,
  REVIEW_DRAFTS,
  WORK_PRODUCTS,
  getAssetStats,
  type MaterialFile as MaterialFileRow,
  type MaterialKind,
  type RelatedObject,
  type ReviewDraft,
  type TemplateCategory,
  type WorkProduct,
} from '../services/asset-library-demo';

// ---------- 通用小件 ----------

const REVIEW_TONE: Record<string, string> = {
  待审核: 'bg-amber-500/15 text-amber-700 dark:text-amber-400',
  已转正式: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400',
  已驳回: 'bg-zinc-500/10 text-zinc-600 dark:text-zinc-400',
  正式: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400',
  草稿: 'bg-amber-500/15 text-amber-700 dark:text-amber-400',
};

const OBJECT_TONE: Record<RelatedObject['type'], string> = {
  客户: 'bg-sky-500/10 text-sky-700 dark:text-sky-400',
  订单: 'bg-amber-500/10 text-amber-700 dark:text-amber-400',
  询盘: 'bg-violet-500/10 text-violet-700 dark:text-violet-400',
  报价: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400',
  任务: 'bg-rose-500/10 text-rose-700 dark:text-rose-400',
  产品: 'bg-teal-500/10 text-teal-700 dark:text-teal-400',
  数字员工: 'bg-indigo-500/10 text-indigo-700 dark:text-indigo-400',
};

function ReviewBadge({ state }: { state: string }) {
  return (
    <span
      className={`inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-[10px] font-semibold ${REVIEW_TONE[state] ?? REVIEW_TONE['已驳回']}`}
    >
      {state}
    </span>
  );
}

function ObjectBadge({ object }: { object: RelatedObject }) {
  const navigate = useNavigate();
  const route = objectRoute(object.type);
  return (
    <button
      type="button"
      onClick={() => route && navigate(route)}
      title={route ? `打开${object.type}列表` : undefined}
      className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-medium ${OBJECT_TONE[object.type]} ${route ? 'cursor-pointer transition-opacity hover:opacity-75' : 'cursor-default'}`}
    >
      {object.type} · {object.name}
    </button>
  );
}

function DemoBanner() {
  return (
    <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-700 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-400">
      示例数据 · 仅供预览界面结构
    </p>
  );
}

function FilterChips<T extends string>({
  options,
  value,
  onChange,
}: {
  options: T[];
  value: T;
  onChange: (next: T) => void;
}) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {options.map((option) => (
        <button
          key={option}
          type="button"
          onClick={() => onChange(option)}
          className={`rounded-full border px-3 py-1 text-xs transition-colors ${
            value === option
              ? 'border-primary bg-brand-50 text-primary dark:bg-primary/15'
              : 'border-border text-muted-foreground hover:border-ring hover:text-foreground'
          }`}
        >
          {option}
        </button>
      ))}
    </div>
  );
}

const MATERIAL_ICONS: Record<MaterialKind, LucideIcon> = {
  图片: Image,
  视频: Video,
  PDF: FileText,
  表格: Table,
  证书: Award,
  产品资料: Package,
};

// ---------- 企业知识（原知识库功能，逻辑未改动） ----------

interface KbDoc {
  id: string;
  filename: string;
  chunks: number;
  added_at: string;
  business_line: string | null;
  tags: string[];
  credibility: string | null;
  title: string | null;
}

interface KbStats {
  ok: boolean;
  documents: number;
  chunks: number;
  business_lines: Record<string, number>;
}

interface KbHit {
  score: number;
  source: string;
  text: string;
  title: string | null;
  business_line: string | null;
}

const PAGE_SIZE = 20;

/** kb 接口的有界加载超时：kb-service 缺失时后端要等上游超时才回 502，
 * 不设上限会出现「永续 spinner」。4s 足够覆盖正常内网往返。 */
const KB_TIMEOUT_MS = 4000;

function EnterpriseKnowledgeSection() {
  const { uiStyle } = useUiStyle();
  const [stats, setStats] = useState<KbStats | null>(null);
  const [docs, setDocs] = useState<KbDoc[]>([]);
  const [loadingDocs, setLoadingDocs] = useState(true);
  const [filterName, setFilterName] = useState('');
  const [filterLine, setFilterLine] = useState('all');
  const [visible, setVisible] = useState(PAGE_SIZE);
  /** kb 服务不可用（超时 / 502）。置位后整个区块进入降级态，不再转圈。 */
  const [kbDown, setKbDown] = useState(false);
  const [retrying, setRetrying] = useState(false);

  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [searched, setSearched] = useState(false);
  const [hits, setHits] = useState<KbHit[]>([]);

  useEffect(() => {
    let cancelled = false;
    apiFetch<KbStats>('/api/kb/stats', { timeoutMs: KB_TIMEOUT_MS })
      .then((d) => {
        if (!cancelled) setStats(d);
      })
      .catch(() => {
        if (!cancelled) setStats(null);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const loadDocs = useCallback(() => {
    setLoadingDocs(true);
    setRetrying(true);
    const params = new URLSearchParams();
    if (filterName.trim()) params.set('filename', filterName.trim());
    if (filterLine !== 'all') params.set('business_line', filterLine);
    const qs = params.toString();
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), KB_TIMEOUT_MS);
    apiFetch<{ ok: boolean; docs: KbDoc[] }>(
      `/api/kb/documents${qs ? `?${qs}` : ''}`,
      { signal: controller.signal, timeoutMs: KB_TIMEOUT_MS },
    )
      .then((d) => {
        setDocs(d.docs || []);
        setVisible(PAGE_SIZE);
        setKbDown(false); // 恢复：可能是服务刚启动
      })
      .catch(() => {
        setDocs([]);
        // 超时 / 5xx / 网络失败 → 降级态（不再永续转圈）
        setKbDown(true);
      })
      .finally(() => {
        window.clearTimeout(timer);
        setLoadingDocs(false);
        setRetrying(false);
      });
  }, [filterName, filterLine]);

  useEffect(() => {
    loadDocs();
  }, [loadDocs]);

  const businessLines = useMemo(
    () =>
      stats?.business_lines
        ? Object.entries(stats.business_lines)
            .filter(([name]) => name !== '未分类')
            .sort((a, b) => b[1] - a[1])
        : [],
    [stats],
  );

  const handleSearch = async () => {
    const q = query.trim();
    if (!q) return;
    setSearching(true);
    setSearched(true);
    try {
      const params = new URLSearchParams({ q, top_k: '6' });
      if (filterLine !== 'all') params.set('business_line', filterLine);
      const d = await api.get<{ ok: boolean; hits?: KbHit[] }>(
        `/api/kb/search?${params.toString()}`,
      );
      setHits(d.hits || []);
    } catch {
      setHits([]);
    } finally {
      setSearching(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* kb 服务不可用：整块降级提示，替代永续转圈；模板/素材在其它 tab 可正常浏览 */}
      {kbDown && (
        <div
          role="alert"
          data-kb-state="down"
          className="flex flex-wrap items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-400"
        >
          <AlertTriangle className="size-4 shrink-0" />
          <span className="min-w-0">
            知识库服务暂未接入，模板与素材可正常浏览
          </span>
          <Button
            size="sm"
            variant="outline"
            disabled={retrying}
            onClick={loadDocs}
            className="ml-auto h-7 border-amber-300 bg-white/80 text-[11px] text-amber-800 hover:bg-white dark:border-amber-500/40 dark:bg-transparent dark:text-amber-400"
          >
            <Loader2
              className={`mr-1 size-3 ${retrying ? 'animate-spin' : 'hidden'}`}
            />
            重试一次
          </Button>
        </div>
      )}

      {/* 检索卡片 */}
      <div className="rounded-xl border border-border bg-card p-4">
        <div className="flex flex-col gap-2 sm:flex-row">
          <div className="relative flex-1">
            <Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && handleSearch()}
              placeholder="检索知识库：如 信用证审单 / 出口退税 / 认证合规…"
              className="pl-9"
            />
          </div>
          <Select value={filterLine} onValueChange={setFilterLine}>
            <SelectTrigger className="h-9 w-full sm:w-40">
              <SelectValue placeholder="业务线" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">全部业务线</SelectItem>
              {businessLines.map(([name, count]) => (
                <SelectItem key={name} value={name}>
                  {name}（{count}）
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button
            onClick={handleSearch}
            disabled={searching || !query.trim()}
            className="h-9"
          >
            {searching ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <Search className="size-4" />
            )}
            检索
          </Button>
        </div>

        {searched && (
          <div className="mt-3 space-y-2">
            {searching && (
              <div className="py-4 text-center text-xs text-muted-foreground">
                正在检索…
              </div>
            )}
            {!searching && hits.length === 0 && (
              <div className="rounded-lg bg-muted/40 px-3 py-4 text-center text-xs text-muted-foreground">
                未找到相关内容，试试更换关键词或切换业务线
              </div>
            )}
            {!searching &&
              hits.map((h, i) => (
                <div
                  key={`${h.source}-${i}`}
                  className="rounded-lg border border-border/70 bg-muted/20 p-3"
                >
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="rounded bg-secondary px-1.5 py-0.5 text-[10px] text-muted-foreground">
                      相关度 {h.score.toFixed(2)}
                    </span>
                    {h.business_line && (
                      <span className="inline-flex items-center gap-1 text-muted-foreground">
                        <Building2 className="size-3" />
                        {h.business_line}
                      </span>
                    )}
                    <span className="ml-auto truncate font-medium text-foreground">
                      {h.title || h.source}
                    </span>
                  </div>
                  <p className="mt-2 line-clamp-3 text-xs leading-5 text-muted-foreground">
                    {h.text}
                  </p>
                </div>
              ))}
          </div>
        )}
      </div>

      {/* 业务线分布 */}
      {businessLines.length > 0 && (
        <div className="rounded-xl border border-border bg-card p-4">
          <div className="mb-3 flex items-center gap-2 text-sm font-medium text-foreground">
            <Database className="size-4 text-muted-foreground" />
            业务线分布
          </div>
          <div className="flex flex-wrap gap-2">
            {businessLines.map(([name, count]) => (
              <button
                key={name}
                onClick={() => setFilterLine(name)}
                className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs transition-colors ${
                  filterLine === name
                    ? 'border-primary bg-brand-50 text-primary'
                    : 'border-border text-muted-foreground hover:border-ring hover:text-foreground'
                }`}
              >
                {name}
                <span className="text-[10px] opacity-70">{count}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* 文档列表 */}
      <div className="rounded-xl border border-border bg-card">
        <div className="flex flex-col gap-2 border-b border-border/70 p-4 sm:flex-row sm:items-center">
          <div className="flex items-center gap-2 text-sm font-medium text-foreground">
            <FileText className="size-4 text-muted-foreground" />
            文档列表
            <span className="text-xs font-normal text-muted-foreground">
              {docs.length} 篇
            </span>
          </div>
          <div className="relative sm:ml-auto sm:w-64">
            <Search className="absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={filterName}
              onChange={(e) => setFilterName(e.target.value)}
              placeholder="按文件名筛选，回车应用"
              className="h-8 pl-8 text-xs"
              onKeyDown={(e) => e.key === 'Enter' && loadDocs()}
            />
          </div>
        </div>

        {loadingDocs ? (
          <div className="flex justify-center py-10">
            <Loader2 className="size-5 animate-spin text-primary" />
          </div>
        ) : kbDown ? (
          <div className="px-4 py-10 text-center text-xs leading-6 text-muted-foreground">
            知识库服务暂未接入。当前环境未部署知识检索服务（kb-service），
            企业知识文档与语义检索在服务接入后即可使用；
            上方「业务模板 / 素材文件」等页签不受影响。
          </div>
        ) : docs.length === 0 ? (
          uiStyle === 'neo' ? (
            <div className="py-10 text-center text-xs text-muted-foreground">
              没有匹配的文档
            </div>
          ) : filterName.trim() || filterLine !== 'all' ? (
            <EmptyState
              variant="classic"
              icon={Search}
              title="没有匹配的文档"
              description="换个关键词，或把业务线切回「全部业务线」再试一次。"
              action={
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setFilterName('');
                    setFilterLine('all');
                  }}
                >
                  清除筛选条件
                </Button>
              }
            />
          ) : (
            <EmptyState
              variant="classic"
              icon={FileText}
              title="知识库还没有文档"
              description="在后台管理上传 PDF / Word / Markdown 等资料，系统会自动切分、建立索引，之后就能在这里检索，并作为 AI 回答的依据被引用。"
            />
          )
        ) : (
          <ul className="divide-y divide-border/60">
            {docs.slice(0, visible).map((d) => (
              <li
                key={d.id}
                className="flex flex-col gap-1.5 px-4 py-3 transition-colors hover:bg-muted/30 sm:flex-row sm:items-center"
              >
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium text-foreground">
                    {d.title || d.filename}
                  </div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
                    {d.business_line && (
                      <span className="inline-flex items-center gap-1">
                        <Building2 className="size-3" />
                        {d.business_line}
                      </span>
                    )}
                    <span>{d.chunks} 片段</span>
                    <span>{d.added_at?.slice(0, 10)}</span>
                    {d.credibility && d.credibility !== '?' && (
                      <span className="rounded bg-secondary px-1 py-0.5">
                        {d.credibility}
                      </span>
                    )}
                  </div>
                </div>
                {d.tags?.length > 0 && (
                  <div className="flex flex-wrap gap-1">
                    {d.tags.slice(0, 3).map((t) => (
                      <span
                        key={t}
                        className="inline-flex items-center gap-0.5 rounded-full bg-accent px-2 py-0.5 text-[10px] text-accent-foreground"
                      >
                        <Tag className="size-2.5" />
                        {t}
                      </span>
                    ))}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}

        {docs.length > visible && (
          <div className="border-t border-border/60 p-3 text-center">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setVisible((v) => v + PAGE_SIZE)}
            >
              加载更多（剩余 {docs.length - visible} 篇）
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

/** 平台共享资料（只读）：原 kb-service 检索区。默认收起 —— 该服务未部署时
 *  展开会得到 502，收起状态不发请求，避免主界面被空态干扰。 */
function PlatformKnowledgeSection() {
  const [open, setOpen] = useState(false);
  return (
    <div className="rounded-xl border border-border bg-card/40">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs text-muted-foreground transition-colors hover:text-foreground"
      >
        <Database className="size-3.5" />
        <span className="font-medium text-foreground">平台共享资料（只读）</span>
        <span className="hidden text-[11px] sm:inline">三施整理的行业资料，全部企业可见</span>
        <span className="ml-auto">{open ? '收起' : '展开'}</span>
      </button>
      {open && (
        <div className="border-t border-border p-3">
          <EnterpriseKnowledgeSection />
        </div>
      )}
    </div>
  );
}

// ---------- 页面 ----------

const TEMPLATE_CATEGORIES: TemplateCategory[] = [
  '开发信',
  '跟进信',
  '报价模板',
  '合同模板',
  '单证模板',
  '自动化模板',
];
const MATERIAL_KINDS: MaterialKind[] = [
  '图片',
  '视频',
  'PDF',
  '表格',
  '证书',
  '产品资料',
];
const WORK_KINDS: WorkProduct['kind'][] = [
  '报告',
  '报价草稿',
  '邮件草稿',
  '客户分析',
  '会议纪要',
];
const RELATION_TYPES: RelatedObject['type'][] = [
  '客户',
  '产品',
  '订单',
  '询盘',
  '报价',
  '任务',
  '数字员工',
];

export function KnowledgePage() {
  const { uiStyle } = useUiStyle();
  const navigate = useNavigate();
  // 【T25】本地知识库探测：桌面端 + 本地库 ready → 本地模式；否则回落云端
  const localKnowledge = useLocalKnowledge();
  const [searchParams, setSearchParams] = useSearchParams();
  // 【T21③】支持 ?tab=proposals 定位（旧 /proposals 路由重定向落点）
  const queryTab = searchParams.get('tab');
  const initialTab = queryTab === 'proposals' ? 'proposals' : 'kb';
  const [tab, setTabState] = useState(initialTab);
  const setTab = (next: string) => {
    setTabState(next);
    setSearchParams(next === 'kb' ? {} : { tab: next }, { replace: true });
  };
  const [templateCategory, setTemplateCategory] = useState<
    TemplateCategory | '全部'
  >('全部');
  const [materialKind, setMaterialKind] = useState<MaterialKind | '全部'>(
    '全部',
  );
  const [workKind, setWorkKind] = useState<WorkProduct['kind'] | '全部'>(
    '全部',
  );
  const [relationType, setRelationType] = useState<
    RelatedObject['type'] | '全部'
  >('全部');
  const [detailDraft, setDetailDraft] = useState<ReviewDraft | null>(null);

  const assetStats = useMemo(() => getAssetStats(), []);
  const pendingCount = assetStats.pendingDrafts;

  const templates = useMemo(
    () =>
      templateCategory === '全部'
        ? BUSINESS_TEMPLATES
        : BUSINESS_TEMPLATES.filter((t) => t.category === templateCategory),
    [templateCategory],
  );
  const materials = useMemo(
    () =>
      materialKind === '全部'
        ? MATERIAL_FILES
        : MATERIAL_FILES.filter((m) => m.kind === materialKind),
    [materialKind],
  );
  const works = useMemo(
    () =>
      workKind === '全部'
        ? WORK_PRODUCTS
        : WORK_PRODUCTS.filter((w) => w.kind === workKind),
    [workKind],
  );
  const relations = useMemo(
    () =>
      relationType === '全部'
        ? ASSET_RELATIONS
        : ASSET_RELATIONS.filter((r) =>
            r.references.some((ref) => ref.type === relationType),
          ),
    [relationType],
  );

  // ── 素材文件：行展开 + 示例下载 ──
  const [expandedMaterial, setExpandedMaterial] = useState<string | null>(null);

  /** 示例素材没有真实文件可下：生成一份「说明文件」而不是伪造内容 */
  const downloadMaterial = (mat: MaterialFileRow) => {
    const text =
      '示例数据，文件内容未随示例包提供。\n\n' +
      `名称：${mat.name}\n类型：${mat.kind}\n大小：${mat.size}\n` +
      `上传人：${mat.uploader}\n上传时间：${mat.uploadedAt}\n` +
      `可见性：${mat.visibility}\n关联产品：${mat.linkedProducts.join('、') || '无'}\n` +
      (mat.note ? `备注：${mat.note}\n` : '') +
      '\n该条目来自界面示例数据（asset-library-demo.ts），仅用于预览素材库的界面结构。\n' +
      '接入知识服务后，这里会下载真实素材文件。';
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${mat.name.replace(/[\\/:*?"<>|]/g, '_').slice(0, 60)}.说明.txt`;
    a.click();
    URL.revokeObjectURL(url);
    toast.success('已下载示例说明文件（素材内容未随示例包提供）');
  };

  const askEmployee = async (
    kind: 'solution-draft' | 'intent-assess',
    label: string,
    context: string,
  ) => {
    const ok = await invokeDigitalEmployee(kind, context);
    if (ok) {
      toast.success(`已交给数字员工生成${label}，请到 AI 工作台查看`);
      navigate('/chat');
    } else {
      toast.error('未找到可用工作台，请先在 AI 工作台创建会话');
    }
  };

  return (
    <div data-neo-phase3={uiStyle === 'neo' ? 'knowledge' : undefined} className="min-h-full bg-background">
      {/* 顶栏 */}
      <div className="sticky top-0 z-20 border-b border-border bg-background/95 px-4 py-3 backdrop-blur lg:px-6">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-2">
          <BookOpen className="size-4 text-primary" />
          <span className="text-sm font-semibold text-foreground">
            资产库 · 知识库中心
          </span>
          {pendingCount > 0 && (
            <button
              type="button"
              onClick={() => setTab('drafts')}
              className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-semibold text-amber-700 dark:text-amber-400"
            >
              待审核草稿 {pendingCount}
            </button>
          )}

        </div>
      </div>

      <div className="px-4 py-4 lg:px-6">
        <div className="mx-auto max-w-7xl">
          <Tabs value={tab} onValueChange={setTab} className={uiStyle === 'neo' ? 'nc-library-layout' : 'space-y-4'}>
            {uiStyle === 'neo' ? <NeoModuleNav rail label="资料分类" value={tab} onChange={setTab} groups={[
              { key: 'knowledge', label: '知识库', items: [{ key: 'kb', label: '企业知识' }, { key: 'templates', label: '业务模板' }, { key: 'materials', label: '素材文件' }, { key: 'proposals', label: '方案库' }] },
              { key: 'output', label: '成果与审核', items: [{ key: 'works', label: '工作成果' }, { key: 'drafts', label: `待审核草稿（${pendingCount}）` }, { key: 'relations', label: '关联关系' }] },
            ]} /> : <TabsList className="h-auto w-full flex-wrap justify-start gap-1">
              <TabsTrigger value="kb" className="gap-1.5">
                <Database className="size-3.5" />
                企业知识
              </TabsTrigger>
              <TabsTrigger value="templates" className="gap-1.5">
                业务模板（{assetStats.templates}）
              </TabsTrigger>
              <TabsTrigger value="materials" className="gap-1.5">
                素材文件（{assetStats.materials}）
              </TabsTrigger>
              <TabsTrigger value="works" className="gap-1.5">
                工作成果（{assetStats.workProducts}）
              </TabsTrigger>
              <TabsTrigger value="drafts" className="gap-1.5">
                待审核草稿
                {pendingCount > 0 && (
                  <span className="rounded-full bg-amber-500/15 px-1.5 text-[10px] font-semibold text-amber-700 dark:text-amber-400">
                    {pendingCount}
                  </span>
                )}
              </TabsTrigger>
              <TabsTrigger value="proposals" className="gap-1.5">
                <FileText className="size-3.5" />
                方案库
              </TabsTrigger>
              <TabsTrigger value="relations" className="gap-1.5">
                关联关系（{ASSET_RELATIONS.length}）
              </TabsTrigger>
            </TabsList>}
            <NeoContentFrame enabled={uiStyle === 'neo'}>
            {/* 【T25】存储位置标识：本地 / 回落云端（不打扰提示，不报错） */}
            <div className="mb-3">
              <KnowledgeStorageBanner state={localKnowledge} />
            </div>
            {uiStyle === 'neo' && <div className="nc-list-heading"><div><span className="nc-eyebrow">知识库中心</span><h2>{({ kb: '企业知识', templates: '业务模板', materials: '素材文件', works: '工作成果', drafts: '待审核草稿', relations: '关联关系', proposals: '方案库' } as Record<string, string>)[tab]}</h2><p>{tab === 'kb' ? '检索企业知识，按现有权限访问资料。' : '以下为原有业务资产预览，数据与操作限制保持不变。'}</p></div></div>}

            {/* ---------- 企业知识 ---------- */}
            <TabsContent value="kb" className="space-y-4">
              {localKnowledge.ready ? (
                <LocalKnowledgePanel onChanged={localKnowledge.refresh} />
              ) : (
                <CloudKnowledgePanel onChanged={localKnowledge.refresh} />
              )}
              {/* 原有只读资料区（kb-service），默认收起 */}
              <PlatformKnowledgeSection />
            </TabsContent>

            {/* ---------- 业务模板 ---------- */}
            <TabsContent value="templates" className="space-y-3">
              <DemoBanner />
              <FilterChips
                options={['全部', ...TEMPLATE_CATEGORIES]}
                value={templateCategory}
                onChange={setTemplateCategory}
              />
              {templates.length === 0 ? (
                <div className="rounded-xl border border-border bg-card py-10 text-center text-xs text-muted-foreground">
                  该分类暂无模板
                </div>
              ) : (
                <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                  {templates.map((tpl) => (
                    <article
                      key={tpl.id}
                      className="flex flex-col rounded-xl border border-border bg-card p-4"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <h3 className="text-sm font-medium leading-5 text-foreground">
                          {tpl.name}
                        </h3>
                        <span className="shrink-0 rounded-full bg-secondary px-2 py-0.5 text-[10px] text-muted-foreground">
                          {tpl.category}
                        </span>
                      </div>
                      <p className="mt-2 line-clamp-3 flex-1 whitespace-pre-line text-[11px] leading-5 text-muted-foreground">
                        {tpl.preview}
                      </p>
                      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-muted-foreground">
                        <span className="font-mono">{tpl.code}</span>
                        <span>{tpl.version}</span>
                        <span>被使用 {tpl.usedCount} 次</span>
                        <span>可见性：{tpl.visibility}</span>
                      </div>
                      <div className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-border/60 pt-2.5 text-[10px] text-muted-foreground">
                        <span>维护：{tpl.owner}</span>
                        <span className="ml-auto">更新 {tpl.updatedAt}</span>
                      </div>
                      <div className="mt-3 flex justify-end">
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-7 text-[11px]"
                          onClick={() =>
                            void askEmployee(
                              'solution-draft',
                              '模板优化建议',
                              `【业务模板优化】请基于以下业务模板当前版本给出优化建议（结构、话术、合规与适配场景），只输出建议，不修改正式资产：\n\n编号：${tpl.code}（${tpl.category}）v${tpl.version}\n名称：${tpl.name}\n当前内容预览：${tpl.preview}\n维护人：${tpl.owner}；被使用 ${tpl.usedCount} 次；可见性 ${tpl.visibility}`,
                            )
                          }
                        >
                          <Sparkles className="mr-1 size-3" />
                          请数字员工提优化建议
                        </Button>
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </TabsContent>

            {/* ---------- 素材文件 ---------- */}
            <TabsContent value="materials" className="space-y-3">
              {/* 【T25】本地模式：素材走本机目录（pickAndStore，sha256 去重） */}
              {localKnowledge.ready ? (
                <LocalAssetsPanel onChanged={localKnowledge.refresh} />
              ) : null}
              {!localKnowledge.ready && (
              <>
              <DemoBanner />
              <FilterChips
                options={['全部', ...MATERIAL_KINDS]}
                value={materialKind}
                onChange={setMaterialKind}
              />
              <div className="overflow-hidden rounded-xl border border-border bg-card">
                {materials.length === 0 ? (
                  <div className="py-10 text-center text-xs text-muted-foreground">
                    该类型暂无素材
                  </div>
                ) : (
                  <ul className="divide-y divide-border/60">
                    {materials.map((mat) => {
                      const Icon = MATERIAL_ICONS[mat.kind];
                      const expanded = expandedMaterial === mat.id;
                      return (
                        <li
                          key={mat.id}
                          className="px-4 py-3"
                          data-material-row={mat.id}
                        >
                          <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center">
                            <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground">
                              <Icon className="size-4" />
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedMaterial(expanded ? null : mat.id)
                              }
                              aria-expanded={expanded}
                              className="min-w-0 flex-1 text-left"
                            >
                              <div className="truncate text-sm font-medium text-foreground">
                                {mat.name}
                              </div>
                              <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
                                <span className="rounded bg-secondary px-1.5 py-0.5">
                                  {mat.kind}
                                </span>
                                <span>{mat.size}</span>
                                <span>上传：{mat.uploader}</span>
                                <span>{mat.uploadedAt}</span>
                                <span>可见性：{mat.visibility}</span>
                                <span className="inline-flex items-center gap-0.5 text-primary">
                                  详情
                                  <ChevronDown
                                    className={`size-3 transition-transform ${
                                      expanded ? 'rotate-180' : ''
                                    }`}
                                  />
                                </span>
                              </div>
                            </button>
                            <Button
                              size="sm"
                              variant="outline"
                              className="h-7 shrink-0 text-[11px]"
                              onClick={() => downloadMaterial(mat)}
                            >
                              <Download className="mr-1 size-3" />
                              下载
                            </Button>
                          </div>
                          {expanded && (
                            <div className="mt-2.5 space-y-1.5 rounded-lg bg-muted/40 p-3 text-[11px] leading-5 text-muted-foreground">
                              <div>
                                <span className="font-medium text-foreground">
                                  名称：
                                </span>
                                {mat.name}
                              </div>
                              <div>
                                <span className="font-medium text-foreground">
                                  类型 / 大小：
                                </span>
                                {mat.kind} · {mat.size}
                              </div>
                              <div>
                                <span className="font-medium text-foreground">
                                  上传人 / 时间：
                                </span>
                                {mat.uploader} · {mat.uploadedAt}
                              </div>
                              <div>
                                <span className="font-medium text-foreground">
                                  可见性：
                                </span>
                                {mat.visibility}
                              </div>
                              {mat.linkedProducts.length > 0 && (
                                <div>
                                  <span className="font-medium text-foreground">
                                    关联产品：
                                  </span>
                                  {mat.linkedProducts.join('、')}
                                </div>
                              )}
                              {mat.note && (
                                <div>
                                  <span className="font-medium text-foreground">
                                    备注：
                                  </span>
                                  {mat.note}
                                </div>
                              )}
                              <p className="pt-1 text-[10px] text-muted-foreground/70">
                                示例数据 · 仅供预览界面结构；「下载」提供的是说明文件，素材内容未随示例包提供
                              </p>
                            </div>
                          )}
                          {!expanded && mat.linkedProducts.length > 0 && (
                            <div className="mt-1.5 flex flex-wrap gap-1">
                              {mat.linkedProducts.map((product) => (
                                <ObjectBadge
                                  key={product}
                                  object={{ type: '产品', name: product }}
                                />
                              ))}
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
              </>
              )}
            </TabsContent>

            {/* ---------- 工作成果 ---------- */}
            <TabsContent value="works" className="space-y-3">
              <DemoBanner />
              <FilterChips
                options={['全部', ...WORK_KINDS]}
                value={workKind}
                onChange={setWorkKind}
              />
              {works.length === 0 ? (
                <div className="rounded-xl border border-border bg-card py-10 text-center text-xs text-muted-foreground">
                  该类型暂无成果
                </div>
              ) : (
                <div className="grid gap-3 md:grid-cols-2">
                  {works.map((work) => (
                    <article
                      key={work.id}
                      className="rounded-xl border border-border bg-card p-4"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-sm font-medium leading-5 text-foreground">
                          {work.title}
                        </h3>
                        <span className="rounded-full bg-secondary px-2 py-0.5 text-[10px] text-muted-foreground">
                          {work.kind}
                        </span>
                        <ReviewBadge state={work.status} />
                      </div>
                      <p className="mt-2 text-[11px] leading-5 text-muted-foreground">
                        {work.summary}
                      </p>
                      <div className="mt-2.5 flex flex-wrap gap-1">
                        {work.relatedObjects.map((object) => (
                          <ObjectBadge key={object.name} object={object} />
                        ))}
                      </div>
                      <div className="mt-2.5 flex flex-wrap items-center gap-2 border-t border-border/60 pt-2.5 text-[10px] text-muted-foreground">
                        <span>
                          {work.creatorType === '数字员工' ? '🤖' : '👤'}{' '}
                          {work.creator}
                        </span>
                        <span className="ml-auto">{work.createdAt}</span>
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </TabsContent>

            {/* ---------- 待审核草稿 ---------- */}
            <TabsContent value="drafts" className="space-y-3">
              <DemoBanner />
              <p className="text-[11px] text-muted-foreground">
                草稿审核将在接入知识服务后开放；当前可查看草稿详情，或请数字员工给审核建议。
              </p>
              <div className="rounded-xl border border-border bg-card p-4">
                <div className="flex items-center gap-2 text-sm font-medium text-foreground">
                  <ShieldCheck className="size-4 text-primary" />
                  审核与权限规则
                </div>
                <ul className="mt-2.5 space-y-1.5 text-[11px] leading-5 text-muted-foreground">
                  {ASSET_PERMISSION_RULES.map((rule) => (
                    <li key={rule} className="flex gap-1.5">
                      <span className="text-primary">·</span>
                      {rule}
                    </li>
                  ))}
                </ul>
              </div>
              <div className="space-y-2">
                {REVIEW_DRAFTS.map((draft) => (
                  <button
                    key={draft.id}
                    type="button"
                    onClick={() => setDetailDraft(draft)}
                    className="flex w-full flex-col gap-1.5 rounded-xl border border-border bg-card px-4 py-3 text-left transition-colors hover:bg-muted/30"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-medium text-foreground">
                        {draft.title}
                      </span>
                      <span className="rounded-full bg-secondary px-2 py-0.5 text-[10px] text-muted-foreground">
                        → {draft.targetLibrary}
                      </span>
                      <ReviewBadge state={draft.reviewState} />
                    </div>
                    <p className="line-clamp-1 text-[11px] text-muted-foreground">
                      {draft.summary}
                    </p>
                    <div className="flex flex-wrap items-center gap-2 text-[10px] text-muted-foreground">
                      <span>来源：{draft.sourceAgent}</span>
                      <span>提交 {draft.submittedAt}</span>
                      {draft.reviewer && <span>审核：{draft.reviewer}</span>}
                      <span className="ml-auto">查看详情 →</span>
                    </div>
                  </button>
                ))}
              </div>
            </TabsContent>

            {/* ---------- 关联关系 ---------- */}
            <TabsContent value="proposals" className="space-y-3">
              {/* 【T21③】方案库迁入（报价与方案 ProposalLibrary 嵌入模式） */}
              <ProposalLibraryPage embed />
            </TabsContent>
            <TabsContent value="relations" className="space-y-3">
              {/* 【T14③】思维图谱并入内部知识库：可视化关联图（节点点击打开条目；可添加关联） */}
              <KnowledgeGraph />
              <DemoBanner />
              <p className="text-[11px] text-muted-foreground">
                资产与客户、产品、订单、询盘、报价、任务、数字员工之间的引用关系视图；真实引用索引由任务卡
                10 建立。
              </p>
              <FilterChips
                options={['全部', ...RELATION_TYPES]}
                value={relationType}
                onChange={setRelationType}
              />
              {relations.length === 0 ? (
                <div className="rounded-xl border border-border bg-card py-10 text-center text-xs text-muted-foreground">
                  没有包含该对象类型的关联
                </div>
              ) : (
                <div className="grid gap-3 md:grid-cols-2">
                  {relations.map((relation) => (
                    <article
                      key={relation.id}
                      className="rounded-xl border border-border bg-card p-4"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-sm font-medium leading-5 text-foreground">
                          {relation.assetName}
                        </h3>
                        <span className="rounded-full bg-secondary px-2 py-0.5 text-[10px] text-muted-foreground">
                          {relation.assetCategory}
                        </span>
                      </div>
                      <div className="mt-2.5 flex flex-wrap gap-1">
                        {relation.references.map((object) => (
                          <ObjectBadge
                            key={`${object.type}-${object.name}`}
                            object={object}
                          />
                        ))}
                      </div>
                      {relation.note && (
                        <p className="mt-2 text-[11px] text-muted-foreground">
                          {relation.note}
                        </p>
                      )}
                    </article>
                  ))}
                </div>
              )}
            </TabsContent>
            </NeoContentFrame>
          </Tabs>
        </div>
      </div>

      {/* ---------- 草稿详情 ---------- */}
      <Dialog
        open={detailDraft != null}
        onOpenChange={(open) => !open && setDetailDraft(null)}
      >
        <DialogContent data-neo-dialog="collaboration" className="max-h-[85vh] max-w-lg overflow-y-auto">
          {detailDraft ? (
            <>
              <DialogHeader>
                <DialogTitle className="flex flex-wrap items-center gap-2 pr-6 text-base">
                  {detailDraft.title}
                  <ReviewBadge state={detailDraft.reviewState} />
                </DialogTitle>
              </DialogHeader>
              <div className="space-y-3.5 text-sm">
                <div className="grid grid-cols-2 gap-3 rounded-xl bg-muted p-3 text-xs">
                  {[
                    ['来源', detailDraft.sourceAgent],
                    ['提交时间', detailDraft.submittedAt],
                    ['目标库', detailDraft.targetLibrary],
                    ['审核人', detailDraft.reviewer ?? '—'],
                  ].map(([label, value]) => (
                    <div key={label}>
                      <span className="text-muted-foreground">{label}</span>
                      <b className="mt-1 block">{value}</b>
                    </div>
                  ))}
                </div>
                <p className="text-xs leading-5 text-muted-foreground">
                  {detailDraft.summary}
                </p>
                <div>
                  <h3 className="text-xs font-semibold text-foreground">
                    内容预览
                  </h3>
                  <pre className="mt-1.5 whitespace-pre-wrap rounded-xl border border-border/70 bg-muted/40 p-3 font-sans text-[11px] leading-5 text-muted-foreground">
                    {detailDraft.contentPreview}
                  </pre>
                </div>
                {detailDraft.riskNotes && (
                  <p className="rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-[11px] leading-5 text-amber-700 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-400">
                    风险提示：{detailDraft.riskNotes}
                  </p>
                )}
                {detailDraft.reviewNote && (
                  <p className="rounded-lg border border-border bg-muted/40 p-2.5 text-[11px] leading-5 text-muted-foreground">
                    审核意见：{detailDraft.reviewNote}
                  </p>
                )}
                <div className="flex flex-wrap items-center justify-end gap-2">
                  <span className="mr-auto text-[11px] text-muted-foreground">
                    草稿审核将在接入知识服务后开放
                  </span>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      const draft = detailDraft;
                      setDetailDraft(null);
                      void askEmployee(
                        'intent-assess',
                        '审核建议',
                        `【知识草稿审核建议】请基于以下数字员工提交的草稿给出审核建议（质量、合规、是否建议转入${draft.targetLibrary}及需补充的信息），只输出建议，不做任何修改：\n\n标题：${draft.title}\n来源：${draft.sourceAgent}\n目标库：${draft.targetLibrary}\n摘要：${draft.summary}\n内容预览：${draft.contentPreview}\n${draft.riskNotes ? `风险提示：${draft.riskNotes}` : ''}`,
                      );
                    }}
                  >
                    <Sparkles className="mr-1.5 size-3.5" />
                    请数字员工给审核建议
                  </Button>
                </div>
              </div>
            </>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}
