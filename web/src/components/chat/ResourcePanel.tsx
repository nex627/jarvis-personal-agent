// 资源侧边栏 — 对话页右侧唯一侧栏（豆包式）：
//   home 形态：整列「打开xx」大按钮（搜索或输入网址 / 打开项目文件夹 / 打开云盘文件 /
//              打开终端 + 桌面客户端本机按钮），垂直居中、大字体，点击即在本栏展开。
//   内容形态：四个 Tab ——
//     1. 项目文件：工作区目录树（FilePanel 全功能：新建/上传/复制/删除/刷新/编辑/预览）
//     2. 方案库文档：方案库 + 平台共享资料（kb-service，全局只读），点击注入对话上下文
//     3. 知识库：本企业知识条目（/api/business/knowledge），检索后一键把正文插入对话
//     4. 工作区环境：ContainerEnvPanel 全部内容（环境变量管理）
//     （网页预览 / 单据详情为按需唤起的隐藏 Tab）
//        地址栏支持网址站内预览，搜索词直接发给 AI 联网搜索
//
// 权限：member（示例）只读预览、网页仅白名单；admin 可上传管理、任意网址。
// 与 ChatView 解耦：通过 resource-panel store 唤起，注入走 chat store 发送通道。
// 打开/收起/回入口页由右上角开关与 store 控制；宽度拖拽记忆到 localStorage。

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  FolderOpen,
  X,
  FileText,
  Loader2,
  Globe,
  Search,
  Send,
  Database,
  BookOpen,
  ExternalLink,
  ShieldAlert,
  Server,
  Cloud,
  HardDrive,
  Terminal,
  ArrowLeft,
  Maximize2,
  Minimize2,
} from 'lucide-react';
import { toast } from 'sonner';
import {
  useResourcePanelStore,
  type ResourceTab,
} from '../../stores/resource-panel';
import { useChatStore } from '../../stores/chat';
import { useBusinessStore } from '../../stores/business';
import { api } from '../../api/client';
import { withBasePath } from '../../utils/url';
import { getSanshiLocal } from '../../utils/sanshi-local';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { FilePanel } from './FilePanel';
import { ContainerEnvPanel } from './ContainerEnvPanel';
import { KnowledgeTab } from './KnowledgeTab';
import { BizDetailPanel } from '@/components/dashboard/BizDetailPanel';
import { useSideDock } from '../../stores/sideDock';

interface KbDocLite {
  id: string;
  filename: string;
  title: string | null;
  business_line: string | null;
}

export function ResourcePanel({
  groupJid,
  canUseTerminal,
  terminalOpen,
  onToggleTerminal,
}: {
  groupJid: string;
  /** Docker 工作区可用容器终端；宿主机（admin 主容器）不可用 */
  canUseTerminal: boolean;
  /** 底部终端面板当前是否展开 */
  terminalOpen: boolean;
  /** 点击「打开终端」：展开/收起底部终端面板 */
  onToggleTerminal: () => void;
}) {
  const {
    open,
    home,
    tab,
    width,
    pendingUrl,
    closePanel,
    backHome,
    openPanel,
    setTab,
    setWidth,
  } = useResourcePanelStore();
  const local = getSanshiLocal();
  // 业务卡片详情：BizCard 调 openDetail() 同时写 sideDock 与本面板的 tab，
  // 这里只负责渲染。两条 store 必须一起读，否则会出现「Tab 切了但没内容」。
  const detailTarget = useSideDock((s) => s.detail);
  const backToPanel = useSideDock((s) => s.closeDetail);

  // ─── 拖拽调宽（200–400px） ───
  const dragRef = useRef<{ startX: number; startW: number } | null>(null);
  useEffect(() => {
    if (!open) return;
    const onMove = (e: MouseEvent) => {
      if (!dragRef.current) return;
      const delta = dragRef.current.startX - e.clientX;
      setWidth(dragRef.current.startW + delta);
    };
    const onUp = () => (dragRef.current = null);
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [open, setWidth]);

  // ─── 点击面板外空白处关闭 ───
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        closePanel();
      }
    };
    // mousedown 延迟绑定，避免本面板打开按钮的点击事件立即触发关闭
    const timer = setTimeout(() => {
      document.addEventListener('mousedown', onDown);
    }, 0);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('mousedown', onDown);
    };
  }, [open, closePanel]);

  if (!open) return null;

  const TABS = [
    { key: 'files' as ResourceTab, label: '项目文件', icon: FolderOpen },
    { key: 'docs' as ResourceTab, label: '方案库文档', icon: BookOpen },
    { key: 'kb' as ResourceTab, label: '知识库', icon: Database },
    { key: 'env' as ResourceTab, label: '工作区环境', icon: Server },
  ];

  return (
    <aside
      ref={rootRef}
      className="flex h-full shrink-0 overflow-hidden border-l border-navy-900/[0.08] dark:border-white/[0.08] bg-[#FBF9F3] dark:bg-muted/30 shadow-[-8px_0_30px_rgba(14,27,44,0.06)] transition-[width] duration-200 ease-out"
      style={{ width }}
      role="complementary"
      aria-label="资源面板"
    >
      {/* 拖拽条 — 外层是 row flex，交叉轴默认 stretch 自动撑满全高。
          ⚠️ 不用 h-full：此前它在 flex-col 里独占 100% 高度，把头部/Tab/内容区
          全部挤出 aside 可视区（overflow-hidden 裁掉），造成"容器在、内容空白"。 */}
      <div
        className="w-1.5 shrink-0 cursor-col-resize hover:bg-ring/40"
        onMouseDown={(e) => {
          dragRef.current = { startX: e.clientX, startW: width };
        }}
        title="拖拽调节宽度"
      />

      {/* 内层列容器 — 完整高度继承：height:100% + display:flex + flex-direction:column */}
      <div className="flex h-full min-w-0 flex-1 flex-col">
        {/* 头部：内容页显示「返回入口页」，入口页显示标题 */}
        <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-2.5">
          {home ? (
            <span className="text-sm font-semibold text-foreground">
              侧边栏
            </span>
          ) : (
            <button
              onClick={backHome}
              className="-ml-1 flex items-center gap-1 rounded-md px-1.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground cursor-pointer"
              aria-label="返回侧边栏入口"
              title="返回"
            >
              <ArrowLeft className="size-3.5" />
              返回
            </button>
          )}
          <button
            onClick={closePanel}
            className="ml-auto rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            aria-label="收起面板"
            title="收起"
          >
            <X className="size-4" />
          </button>
        </div>

        {home ? (
          /* ─── 入口页：整列大按钮，垂直居中（豆包样式） ─── */
          <div className="flex min-h-0 flex-1 flex-col justify-center gap-1.5 px-3 py-4">
            <RailButton
              icon={Search}
              label="搜索或输入网址"
              title="输入网址站内预览；搜索词直接发给 AI 联网搜索"
              onClick={() => openPanel('web')}
            />
            <RailButton
              icon={FolderOpen}
              label="打开项目文件夹"
              title="当前工作区项目文件树（上传/下载/打开/预览）"
              onClick={() => openPanel('files')}
            />
            <RailButton
              icon={Cloud}
              label="打开云盘文件"
              title="方案库文档与平台共享资料（点击注入对话上下文）"
              onClick={() => openPanel('docs')}
            />
            <RailButton
              icon={Database}
              label="打开企业知识"
              title="本企业知识库检索，点击把条目正文插入当前对话"
              onClick={() => openPanel('kb')}
            />
            <RailButton
              icon={Terminal}
              label="打开终端"
              title={
                canUseTerminal
                  ? terminalOpen
                    ? '收起底部终端'
                    : '打开当前工作区终端'
                  : '宿主机工作区不支持容器终端'
              }
              disabled={!canUseTerminal}
              onClick={onToggleTerminal}
            />
            {local && (
              <>
                <RailButton
                  icon={HardDrive}
                  label="打开本机文件夹"
                  title="打开本机「Sanshi-输出」目录（桌面：电脑存储）"
                  onClick={() => void local.openFolder()}
                />
                <RailButton
                  icon={Terminal}
                  label="打开本机终端"
                  title="打开本机系统终端（cmd）"
                  onClick={() => void local.openTerminal()}
                />
              </>
            )}
          </div>
        ) : (
          <>
            {/* Tab 切换（3 个融合 Tab + 隐藏的 web Tab 由消息链接唤起
                + 隐藏的 detail Tab 由业务卡片「查看详情」唤起）；
                窄面板时横向滚动代替换行/裁剪 */}
            <div className="flex shrink-0 overflow-x-auto border-b border-border px-2 pt-1.5">
              {(() => {
                // 当前在 web / detail 这类"按需唤起"的 Tab 上时，把它补进 Tab 条，
                // 否则用户会看到一个没有任何高亮 Tab 的面板（不知道自己在哪）。
                const extra: { key: ResourceTab; label: string; icon: typeof Globe }[] = [];
                if (tab === 'web') extra.push({ key: 'web', label: '网页预览', icon: Globe });
                if (tab === 'detail') extra.push({ key: 'detail', label: '单据详情', icon: FileText });
                const list = extra.length ? [...TABS, ...extra] : TABS;
                return list.map(({ key, label, icon: Icon }) => (
                  <TabButton
                    key={key}
                    tab={tab}
                    tabKey={key}
                    label={label}
                    Icon={Icon}
                    setTab={setTab}
                  />
                ));
              })()}
            </div>

            {/* 内容区 — flex:1 1 0% + min-height:0 + overflow:hidden，拿到剩余全部高度 */}
            <div className="min-h-0 flex-1 overflow-hidden">
              {tab === 'files' && <FileTab groupJid={groupJid} />}
              {tab === 'docs' && <DocsTab groupJid={groupJid} />}
              {tab === 'kb' && <KnowledgeTab groupJid={groupJid} />}
              {tab === 'env' && (
                <ContainerEnvPanel groupJid={groupJid} onClose={closePanel} />
              )}
              {/* web Tab 常驻渲染：地址栏支持网址预览 + 搜索词转 AI 联网搜索；
                  消息内链点击（previewUrl）时由 pendingUrl 自动填入并加载 */}
              {tab === 'web' && (
                <WebPreviewTab groupJid={groupJid} pendingUrl={pendingUrl} />
              )}
              {/* detail Tab：业务卡片「查看详情」的目标。
                  🔴 此前 openDetail 只写 store、无人渲染 ⇒ 所有卡片的详情按钮都是死的。 */}
              {tab === 'detail' && detailTarget && (
                <BizDetailPanel
                  kind={detailTarget.kind}
                  name={detailTarget.name}
                  ref={detailTarget.ref}
                  onBack={backToPanel}
                />
              )}
              {tab === 'detail' && !detailTarget && (
                <div className="flex h-full items-center justify-center p-6 text-center text-sm text-muted-foreground">
                  点卡片上的「查看详情」打开单据
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </aside>
  );
}

function TabButton({
  tab,
  tabKey,
  label,
  Icon,
  setTab,
}: {
  tab: ResourceTab;
  tabKey: ResourceTab;
  label: string;
  Icon: typeof FolderOpen;
  setTab: (t: ResourceTab) => void;
}) {
  return (
    <button
      onClick={() => setTab(tabKey)}
      className={`flex items-center gap-1 whitespace-nowrap border-b-2 px-2 py-2 text-xs font-medium transition-colors ${
        tab === tabKey
          ? 'border-primary text-primary'
          : 'border-transparent text-muted-foreground hover:text-foreground'
      }`}
    >
      <Icon className="size-3.5" />
      {label}
    </button>
  );
}

/** 入口页大按钮：整列「打开xx」，点击在本栏展开内容（豆包样式） */
function RailButton({
  icon: Icon,
  label,
  title,
  onClick,
  disabled,
}: {
  icon: typeof FolderOpen;
  label: string;
  title: string;
  onClick?: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      aria-label={title}
      className={cn(
        'flex min-h-10 items-center gap-2.5 rounded-lg px-3 text-sm font-medium transition-colors cursor-pointer text-muted-foreground hover:bg-muted hover:text-foreground',
        disabled && 'opacity-40 cursor-not-allowed',
      )}
    >
      <Icon className="size-[18px] shrink-0" />
      {label}
    </button>
  );
}

// ═══════════ Tab 1: 项目文件（FilePanel 全功能迁移） ═══════════

function FileTab({ groupJid }: { groupJid: string }) {
  const { pendingFile } = useResourcePanelStore();
  // FilePanel 自带完整功能：目录树、新建文件夹、上传文件/文件夹、
  // 复制路径、编辑、下载、删除、刷新、系统文件灰色标记。
  // AI 输出推送（pendingFile）经 FilePanel 内部点击实现，此处仅消费避免 lint
  void pendingFile;
  return <FilePanel groupJid={groupJid} />;
}

// ═══════════ Tab 2: 方案库文档 + 知识库文档 ═══════════

function DocsTab({ groupJid }: { groupJid: string }) {
  const { proposals, loadProposals } = useBusinessStore();
  const [kbDocs, setKbDocs] = useState<KbDocLite[] | null>(null);
  const [kbQuery, setKbQuery] = useState('');
  const [kbLoading, setKbLoading] = useState(false);
  const [kbError, setKbError] = useState<string | null>(null);

  useEffect(() => {
    loadProposals();
  }, [loadProposals]);

  const loadKbDocs = useCallback(async (q: string) => {
    setKbLoading(true);
    setKbError(null);
    try {
      const params = new URLSearchParams();
      if (q.trim()) params.set('filename', q.trim());
      const d = await api.get<{ docs: KbDocLite[] }>(
        `/api/kb/documents${params.toString() ? `?${params}` : ''}`,
      );
      setKbDocs((d.docs || []).slice(0, 50));
    } catch {
      // kb-service 在部分环境未部署：不要伪装成「没有文档」，
      // 否则用户会以为自己的资料丢了。企业自己的知识在「知识库」Tab。
      setKbError('平台资料服务未启用');
      setKbDocs([]);
    } finally {
      setKbLoading(false);
    }
  }, []);

  useEffect(() => {
    if (kbDocs === null) loadKbDocs('');
  }, [kbDocs, loadKbDocs]);

  const injectToChat = async (text: string, label: string) => {
    const store = useChatStore.getState();
    const jid = store.currentGroup || groupJid;
    if (!jid) return;
    const ok = await store.sendMessage(jid, text);
    if (ok) toast.success(`已将「${label}」加载到对话上下文`);
  };

  return (
    <div className="flex h-full flex-col overflow-y-auto">
      {/* 方案库文档 */}
      <div className="p-3">
        <div className="mb-2 flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
          <BookOpen className="size-3" />
          方案库文档（{proposals.length}）
        </div>
        {proposals.length === 0 ? (
          <p className="py-2 text-center text-[11px] text-muted-foreground">
            暂无方案，请先在「方案库」创建
          </p>
        ) : (
          <ul className="space-y-1">
            {proposals.map((p) => (
              <li key={p.id}>
                <button
                  onClick={() =>
                    injectToChat(
                      `请阅读方案库中「${p.name}」（版本 ${p.version}）的完整内容，结合当前对话上下文使用。`,
                      p.name,
                    )
                  }
                  className="group flex w-full items-center gap-2 rounded-md bg-muted/40 px-2 py-1.5 text-left text-[11px] transition-colors hover:bg-brand-50"
                  title={`${p.name} · 点击加载到对话上下文`}
                >
                  <FileText className="size-3 shrink-0 text-primary" />
                  <span className="min-w-0 flex-1 truncate text-foreground">
                    {p.name}
                  </span>
                  <span className="shrink-0 text-muted-foreground">
                    {p.version}
                  </span>
                  <Send className="size-3 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* 平台共享资料（全局只读，来自 kb-service） */}
      <div className="border-t border-border/60 p-3">
        <div className="mb-2 flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
          <Database className="size-3" />
          平台共享资料
        </div>
        <div className="mb-2 flex gap-1.5">
          <Input
            value={kbQuery}
            onChange={(e) => setKbQuery(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && loadKbDocs(kbQuery)}
            placeholder="搜索资料文件名"
            className="h-7 flex-1 text-[11px]"
          />
          <Button
            size="sm"
            variant="outline"
            className="h-7 px-2 text-[11px]"
            onClick={() => loadKbDocs(kbQuery)}
          >
            <Search className="size-3" />
          </Button>
        </div>
        {kbLoading || kbDocs === null ? (
          <div className="flex justify-center py-4">
            <Loader2 className="size-4 animate-spin text-primary" />
          </div>
        ) : kbError ? (
          <p className="py-2 text-center text-[11px] text-muted-foreground">
            {kbError}
            <span className="mt-1 block text-[10px]">
              本企业自己的知识请看「知识库」页签
            </span>
          </p>
        ) : kbDocs.length === 0 ? (
          <p className="py-2 text-center text-[11px] text-muted-foreground">
            未找到文档
          </p>
        ) : (
          <ul className="max-h-72 space-y-1 overflow-y-auto">
            {kbDocs.map((d) => (
              <li key={d.id}>
                <button
                  onClick={() =>
                    injectToChat(
                      `请查询知识库文档「${d.title || d.filename}」的内容，结合当前对话上下文使用。`,
                      d.title || d.filename,
                    )
                  }
                  className="group flex w-full items-center gap-2 rounded-md bg-muted/40 px-2 py-1.5 text-left text-[11px] transition-colors hover:bg-brand-50"
                  title={`${d.filename} · 点击加载到对话上下文`}
                >
                  <FileText className="size-3 shrink-0 text-primary" />
                  <span
                    className="min-w-0 flex-1 truncate text-foreground"
                    title={d.filename}
                  >
                    {d.title || d.filename}
                  </span>
                  <span className="shrink-0 text-muted-foreground">
                    {d.business_line || ''}
                  </span>
                  <Send className="size-3 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

// ═══════════ Tab 3(隐藏): 网页预览 ═══════════
// 内容源：后端代理 /api/web-proxy?url=xxx（服务端抓取 + 重写相对链接 +
// 剥离脚本 + SSRF 防护），iframe 只加载代理地址，绝不直接 src 原始 URL。

const DEMO_SITES = [
  { label: '三思智能官网', url: 'https://sanshiai.com' },
  { label: '百度百科', url: 'https://baike.baidu.com' },
  { label: '工信部', url: 'https://www.miit.gov.cn' },
];

/** 判定失败是否属于"站点不允许内嵌/代理无法取回"类 —— 需要提供新标签页降级 */
function isEmbedBlocked(message: string): boolean {
  return (
    message.includes('禁止内嵌') ||
    message.includes('站点返回') ||
    message.includes('超时') ||
    message.includes('代理请求失败') ||
    message.includes('暂不支持预览') ||
    message.includes('响应超时')
  );
}

/** 本机开发预览地址判定：localhost / 127.0.0.0/8 / ::1。
 *  环回地址由用户浏览器直连 iframe（本地任务模式：AI 在本机起的 dev server），
 *  不走服务端代理（服务器视角访问不到用户本机，且 SSRF 防护会拒绝内网地址）。 */
function isLoopbackUrl(url: string): boolean {
  try {
    const h = new URL(url).hostname.toLowerCase();
    return h === 'localhost' || h === '::1' || /^127(\.\d+){3}$/.test(h);
  } catch {
    return false;
  }
}

interface PreviewError {
  /** 展示给用户的提示 */
  message: string;
  /** 代理无法取回内容时的降级出口：原始地址（新标签页打开） */
  url: string | null;
}

function WebPreviewTab({
  groupJid,
  pendingUrl,
}: {
  /** 当前群组：搜索词发送给 AI 的落点 */
  groupJid: string;
  pendingUrl: string | null;
}) {
  const [input, setInput] = useState(pendingUrl || '');
  const [activeUrl, setActiveUrl] = useState<string | null>(pendingUrl);
  const [error, setError] = useState<PreviewError | null>(null);
  const [loading, setLoading] = useState(false);
  /** 最大化（豆包式）：预览铺满整个窗口，可还原 */
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    if (pendingUrl) {
      setInput(pendingUrl);
      go(pendingUrl);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingUrl]);

  // 最大化时按 Esc 还原
  useEffect(() => {
    if (!expanded) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setExpanded(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [expanded]);

  /**
   * 服务端渲染空壳检测（主检测，在预检阶段完成）：
   * 百度百科首页、sanshiai.com 等现代站点是 JS 渲染的 SPA，HTML 只有
   * <div id="root"></div> 空容器；代理出于安全剥离全部 <script>，iframe
   * "加载成功"但永远白屏。直接分析预检响应的 body：无可见文字且无任何
   * 结构元素 → 判定无法内嵌预览，不渲染 iframe，直接进降级视图。
   * （比 iframe onLoad + contentDocument 读取可靠，无跨框架 DOM 依赖。）
   */
  const isBlankShellHtml = (html: string): boolean => {
    const body = /<body[^>]*>([\s\S]*?)<\/body>/i.exec(html)?.[1] ?? html;
    if (/<(img|table|ul|ol|form|svg|video|canvas)\b/i.test(body)) return false;
    const text = body
      .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
      .replace(/<[^>]+>/g, '')
      .replace(/&[a-z]+;|&#\d+;/gi, '')
      .replace(/\s+/g, '');
    return text.length === 0;
  };

  const go = async (raw?: string) => {
    const value = (raw ?? input).trim();
    if (!value) return;
    // 非网址（含空格 / 无点号 / 中文）→ 当作搜索词，直接发给 AI 联网搜索
    const looksLikeUrl =
      /^https?:\/\//i.test(value) ||
      /^localhost/i.test(value) ||
      /^127\.\d+(\.\d+){2}/i.test(value) ||
      (!/\s/.test(value) && value.includes('.') && !/[。，？！]/.test(value));
    if (!looksLikeUrl) {
      useChatStore
        .getState()
        .sendMessage(groupJid, `请帮我搜索并总结：${value}`);
      setInput('');
      return;
    }
    let url = value;
    // 本机地址默认补 http://（dev server 多为 http），其余补 https://
    if (!/^https?:\/\//i.test(url)) {
      url = /^localhost|^127\.|^\[::1\]/i.test(url)
        ? 'http://' + url
        : 'https://' + url;
    }
    setError(null);
    setLoading(true);
    setActiveUrl(url);
    // 本机/环回地址：浏览器直连 iframe（无脚本剥离，热更新实时）。
    // 现代 Chrome 的 Local Network Access 会拦截公网页面内嵌本机地址（fetch 同受拦截），
    // 因此先做 no-cors 探测：放行（桌面客户端旧 Chromium / 本地源页面）→ 直连 iframe；
    // 拦截 → 进降级视图提示「新标签页打开」（顶层导航不受 LNA 限制）。
    if (isLoopbackUrl(url)) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 4000);
      const reachable = await fetch(url, {
        mode: 'no-cors',
        cache: 'no-store',
        signal: controller.signal,
      }).then(
        () => true,
        () => false,
      );
      clearTimeout(timer);
      setLoading(false);
      if (!reachable) {
        setError({
          message:
            '本机地址暂不可内嵌预览：开发服务可能未启动，或被浏览器的「本地网络安全策略」（Local Network Access）拦截。请确认服务已启动，或点「新标签页打开」查看；桌面客户端中可直连预览。',
          url,
        });
        setActiveUrl(null);
      }
      return;
    }
    try {
      // 预检代理接口：同时完成错误检测与 SPA 空壳检测
      const resp = await fetch(
        withBasePath(`/api/web-proxy?url=${encodeURIComponent(url)}`),
        { credentials: 'include' },
      );
      const ct = resp.headers.get('content-type') || '';
      if (!resp.ok && ct.includes('application/json')) {
        const data = (await resp.json().catch(() => null)) as {
          error?: string;
        } | null;
        const msg = data?.error || `预览失败（${resp.status}）`;
        // 代理报错 → 展示错误视图；站点侧拒断（非权限类）附新标签页降级出口
        setError({
          message: isEmbedBlocked(msg) ? `该网站禁止内嵌预览（${msg}）` : msg,
          url: isEmbedBlocked(msg) ? url : null,
        });
        setActiveUrl(null);
      } else if (ct.includes('text/html')) {
        const html = await resp.text();
        if (isBlankShellHtml(html)) {
          setError({
            message:
              '该网站禁止内嵌预览（页面依赖浏览器脚本渲染，静态代理无法展示）',
            url,
          });
          setActiveUrl(null);
        }
      }
    } catch {
      setError({
        message: '该网站禁止内嵌预览（代理请求失败）',
        url,
      });
      setActiveUrl(null);
    } finally {
      setLoading(false);
    }
  };

  /** 降级出口：用户手动点击才打开外部浏览器，不做任何自动跳转。
   *  桌面客户端走系统默认浏览器（Electron 桥）；纯网页用新标签页。 */
  const openExternal = (url: string) => {
    const local = getSanshiLocal();
    if (local) {
      void local.openExternal(url);
      return;
    }
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  const directLocal = activeUrl ? isLoopbackUrl(activeUrl) : false;
  const proxied =
    activeUrl && !directLocal
      ? withBasePath(`/api/web-proxy?url=${encodeURIComponent(activeUrl)}`)
      : null;

  return (
    // Tab 根容器：宽度 100% 继承面板内容区，高度撑满；内部纵向滚动兜底，
    // 防止极端情况下（代理页自带超长内容/错误堆栈）溢出面板。
    // 最大化时：fixed inset-0 铺满窗口（iframe 保持挂载不重载），还原后回到侧栏内。
    <div
      className={cn(
        'flex h-full w-full min-w-0 flex-col overflow-y-auto',
        expanded && 'fixed inset-0 z-50 bg-background',
      )}
    >
      {/* 地址栏 */}
      <div className="flex shrink-0 items-center gap-2 border-b border-border/60 px-3 py-2">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && go()}
            placeholder="输入网址，或让 AI 搜索…"
            className="h-8 pl-8 text-xs"
          />
          {directLocal && (
            <span className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full bg-emerald-100 px-1.5 py-0.5 text-[9px] font-medium text-emerald-700">
              本机直连
            </span>
          )}
        </div>
        <Button
          size="sm"
          className="h-8 shrink-0 px-3 text-xs"
          onClick={() => go()}
        >
          <ExternalLink className="mr-1 size-3" />
          打开
        </Button>
        {/* 最大化/还原（豆包式右上角按钮） */}
        <Button
          size="sm"
          variant="outline"
          className="h-8 shrink-0 px-2.5 text-xs"
          onClick={() => setExpanded((v) => !v)}
          title={expanded ? '还原（Esc）' : '最大化'}
          aria-label={expanded ? '还原网页预览' : '最大化网页预览'}
        >
          {expanded ? (
            <Minimize2 className="size-3.5" />
          ) : (
            <Maximize2 className="size-3.5" />
          )}
        </Button>
      </div>

      {/* 预设网址 */}
      <div className="flex shrink-0 flex-wrap gap-1.5 border-b border-border/60 px-3 py-2">
        {DEMO_SITES.map((s) => (
          <button
            key={s.url}
            onClick={() => go(s.url)}
            className={`rounded-full border px-2.5 py-1 text-[11px] transition-colors ${
              activeUrl === s.url
                ? 'border-primary bg-brand-50 text-primary'
                : 'border-border text-muted-foreground hover:border-ring hover:text-foreground'
            }`}
          >
            {s.label}
          </button>
        ))}
      </div>

      {/* 预览区 — 父容器 flex-1 占满剩余高度；iframe width/height 100% 完全
          继承父面板尺寸，面板 300–900px 拖宽时预览区实时自适应 */}
      <div className="relative min-h-0 flex-1 bg-muted/20">
        {error ? (
          // 错误视图：不再空白一片；站点拒绝内嵌时提供【新标签页打开】手动降级
          <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
            <ShieldAlert className="size-8 text-error" />
            <p className="max-w-[280px] break-all text-xs text-error">
              {error.message}
            </p>
            <div className="flex items-center gap-2">
              {error.url && (
                <Button
                  size="sm"
                  className="h-7 text-xs"
                  onClick={() => openExternal(error.url!)}
                >
                  <ExternalLink className="mr-1 size-3" />
                  新标签页打开
                </Button>
              )}
              <Button
                size="sm"
                variant="outline"
                className="h-7 text-xs"
                onClick={() => {
                  setError(null);
                  setActiveUrl(null);
                }}
              >
                返回
              </Button>
            </div>
          </div>
        ) : !activeUrl ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-muted-foreground">
            <Globe className="size-8 opacity-40" />
            <p className="text-xs">输入网址开始预览</p>
            <p className="max-w-52 text-center text-[10px] opacity-70">
              公网页面经服务端安全代理加载；本机开发地址（localhost /
              127.0.0.1，如 AI 起的 dev server）由你的浏览器直连，实时热更新
            </p>
          </div>
        ) : (
          <>
            {/* loading 动画：代理预检 + iframe 加载期间持续显示，杜绝空白 */}
            {loading && (
              <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 bg-background/80">
                <Loader2 className="size-6 animate-spin text-primary" />
                <p className="text-[11px] text-muted-foreground">
                  正在通过代理加载…
                </p>
              </div>
            )}
            <iframe
              key={activeUrl}
              src={directLocal ? activeUrl! : proxied || undefined}
              className="h-full w-full border-0 bg-background"
              style={{ width: '100%', height: '100%' }}
              title="网页预览"
              onLoad={() => setLoading(false)}
              onError={() =>
                setError({ message: '该网站禁止内嵌预览', url: activeUrl })
              }
            />
          </>
        )}
      </div>
    </div>
  );
}
