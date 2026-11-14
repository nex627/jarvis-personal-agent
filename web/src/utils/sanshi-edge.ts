// 桌面客户端（Electron）注入的端云分工桥 — 纯网页环境为 undefined。
// 与 desktop-client/src/web-preload.js 的 sanshiEdge contextBridge 一一对应。
// 术语红线：本文件是「探测/调用」层，注释与调用方文案不得出现 Token/模型名/密钥。

export interface EdgeParseResult {
  docId: string | null;
  kind: 'excel_customer' | 'pdf_customs' | 'unsupported';
  sheets?: string[];
  pages?: number;
  rows?: number;
  hitFields?: string[];
  error?: string;
  /** D1 云端管道模式（桌面桥不可用）：片段已由服务端同规则裁剪返回 */
  fragments?: EdgeFragment[];
  totalTokens?: number;
  masked?: boolean;
  /** 云端模式：确认走 /api/edge/doc/confirm */
  cloudMode?: boolean;
}

export interface EdgeFragment {
  index: number;
  preview: string;
  estTokens: number;
}

export interface EdgeBuildResult {
  fragments: EdgeFragment[];
  totalTokens: number;
  masked: boolean;
}

export interface EdgeVaultStatus {
  ready: boolean;
  encrypted: boolean;
  orgId: string | null;
  health: 'ok' | 'corrupt' | 'key_lost' | 'not_initialized';
  capacityBytes: number;
  lastSyncAt: string | null;
  schemaVersion: string | null;
  recoveryCodeRv: number | null;
  migration?: Array<{ scope: string; done: boolean }>;
  deviceKeySource?: string;
}

/** 统一 IPC 包体（主进程保证） */
export interface EdgeEnvelope<T> {
  ok: boolean;
  data?: T;
  error?: string;
}

export interface SanshiEdgeBridge {
  db: {
    status(): Promise<EdgeEnvelope<EdgeVaultStatus>>;
    initLocalVault(recoveryCode: string): Promise<EdgeEnvelope<{ ok: boolean; needRecovery: boolean }>>;
    exportPlain(confirmPhrase: string): Promise<EdgeEnvelope<{ path: string; rows: number }>>;
  };
  recovery: {
    bindRecoveryCode(code: string): Promise<EdgeEnvelope<{ ok: boolean; rv: number; error?: string }>>;
    startRecovery(ticketId: string, code: string): Promise<EdgeEnvelope<{ ok: boolean; error?: string; rv?: number }>>;
    pendingRotation(): Promise<EdgeEnvelope<{ rv: number; confirmed: boolean } | null>>;
  };
  pipeline: {
    parseDocument(payload: { filePath: string } | string): Promise<EdgeEnvelope<EdgeParseResult>>;
    buildFragments(docId: string, instruction: string, budgetTokens: number): Promise<EdgeEnvelope<EdgeBuildResult>>;
    confirmFragments(docId: string, indexes: number[]): Promise<EdgeEnvelope<{ sealedPayload: string }>>;
  };
  masking: {
    isEnabled(): Promise<EdgeEnvelope<boolean>>;
    maskPreview(text: string): Promise<EdgeEnvelope<{ text: string; replacedCount: number }>>;
    restore(text: string): Promise<EdgeEnvelope<{ text: string; unresolved: string[] }>>;
  };
  sync: {
    trigger(): Promise<EdgeEnvelope<{ cursors: Record<string, string>; pendingOutbox: number }>>;
    reportCount(count: number): Promise<EdgeEnvelope<{ queued: boolean }>>;
  };
  /**
   * 本地知识库（T25）。可选：老版本桌面端没有这一组，调用方必须先判空再回落云端。
   * 正文/素材只在桌面端本地解密，网页侧只拿展示所需字段。
   */
  knowledge?: {
    status(): Promise<EdgeEnvelope<LocalKnowledgeStatus>>;
    list(options?: { query?: string; type?: string; limit?: number }): Promise<EdgeEnvelope<LocalKnowledgeItem[]>>;
    get(itemId: string): Promise<EdgeEnvelope<{ item: LocalKnowledgeItem; content: string } | null>>;
    search(payload: { q: string; limit?: number }): Promise<EdgeEnvelope<LocalKnowledgeHit[]>>;
    save(payload: LocalKnowledgeSaveInput): Promise<EdgeEnvelope<{ itemId: string; version: number; fragments: number }>>;
    remove(itemId: string): Promise<EdgeEnvelope<{ ok: true }>>;
    importBatch(payload: { items: LocalKnowledgeImportItem[] }): Promise<
      EdgeEnvelope<{ imported: number; skipped: number; failed: number; errors: Array<{ cloudItemId: string; error: string }> }>
    >;
    /** P1：发布预览（脱敏结果，只读不落库） */
    publishPreview(itemId: string): Promise<EdgeEnvelope<LocalKnowledgePublishPreview>>;
    /** P1：云端写入成功后回写本地发布留痕 */
    markPublished(payload: {
      itemId: string; versionNo: number; cloudItemId: string; cloudVersionNo?: number;
    }): Promise<EdgeEnvelope<{ id: string }>>;
    /** P1：发布历史（itemId 省略 = 全部条目） */
    publishLog(itemId?: string): Promise<EdgeEnvelope<LocalKnowledgePublishLog[]>>;
    /** P2：撤回发布留痕（云端 DELETE 成功后调用；本地清空 cloudItemId） */
    markUnpublished(payload: {
      itemId: string; versionNo: number; cloudItemId?: string;
    }): Promise<EdgeEnvelope<{ id: string; clearedCloudItemId: boolean }>>;
    /** P2：敏感词表（发布前补扫，零漏脱敏）。term 明文只在桌面端主进程解密。 */
    terms: {
      list(): Promise<EdgeEnvelope<LocalKnowledgeTerm[]>>;
      upsert(payload: LocalKnowledgeTermInput): Promise<
        EdgeEnvelope<{ id: string; created: boolean; term: LocalKnowledgeTerm }>
      >;
      remove(termId: string): Promise<EdgeEnvelope<{ ok: true }>>;
    };
    assets: {
      pickAndStore(itemId: string): Promise<EdgeEnvelope<LocalKnowledgeAsset | null>>;
      open(assetId: string): Promise<EdgeEnvelope<{ opened: boolean; path: string }>>;
      list(itemId: string): Promise<EdgeEnvelope<LocalKnowledgeAsset[]>>;
      remove(assetId: string): Promise<EdgeEnvelope<{ ok: true }>>;
    };
  };
  /**
   * 本地海关数据文件夹（T38/T40）。可选：老版本桌面端没有这一组。
   * 明细只在本机加密库，网页侧只拿展示字段；**不上云**。
   * 方法名为桌面端 preload 的实际形态（扁平 listFolders/addFolder…，不是 folders.* 对象）。
   */
  customs?: {
    /** 弹原生目录选择器；用户取消返回 null */
    pickFolder(): Promise<EdgeEnvelope<{ path: string; displayName: string } | null>>;
    listFolders(): Promise<EdgeEnvelope<CustomsFolder[]>>;
    addFolder(payload: { rootPath: string; displayName?: string }): Promise<
      EdgeEnvelope<{ folderId: string; alreadyAdded: boolean }>
    >;
    /** 只解绑，不删磁盘上的原文件夹 */
    removeFolder(folderId: string): Promise<EdgeEnvelope<{ ok: true }>>;
    relocateFolder(payload: { folderId: string; newRootPath: string }): Promise<EdgeEnvelope<{ ok: true }>>;
    scan(
      folderId: string,
      options?: { force?: boolean },
    ): Promise<EdgeEnvelope<CustomsScanResult>>;
    cancelScan(folderId: string): Promise<EdgeEnvelope<{ ok: true; cancelled: boolean }>>;
    /** 订阅扫描进度，返回取消订阅函数（只收本窗口发起的扫描） */
    onScanProgress(handler: (payload: CustomsScanProgressEvent) => void): () => void;
    listBuyers(payload: {
      folderId?: string; q?: string; country?: string; hs6?: string;
      sort?: 'recent' | 'amount' | 'count'; limit?: number;
    }): Promise<EdgeEnvelope<CustomsBuyerHit[]>>;
    buyerDetail(payload: {
      folderId: string; buyerKey: string; page?: number; pageSize?: number;
    }): Promise<EdgeEnvelope<CustomsBuyerDetail>>;
    searchRecords(payload: {
      q?: string; folderId?: string; hs6?: string; country?: string; limit?: number;
    }): Promise<EdgeEnvelope<CustomsRecordSnippet[]>>;
    stats(folderId: string): Promise<EdgeEnvelope<CustomsFolderStats>>;
    /** 线索草稿（只存本机；确认后才写本地 CRM） */
    drafts: {
      create(payload: { folderId?: string | null; drafts: Array<Record<string, unknown>> }): Promise<
        EdgeEnvelope<{ created: number; skipped: number; ids: string[] }>
      >;
      list(payload?: { status?: CustomsDraftStatusFilter; limit?: number }): Promise<
        EdgeEnvelope<CustomsLeadDraft[]>
      >;
      get(draftId: string): Promise<EdgeEnvelope<CustomsLeadDraft>>;
      confirm(payload: { id: string; tags?: string[] }): Promise<EdgeEnvelope<CustomsConfirmResult>>;
      /** 忽略（桌面端口径为 dismiss，状态值 dismissed） */
      dismiss(payload: { id: string; reason?: string }): Promise<EdgeEnvelope<{ ok: true }>>;
    };
    /**
     * 行级失败明细（T41，桌面端 schema v6 起提供）。
     * 老版本桌面端没有这一组 → 调用方必须判空，「导出失败行」按钮禁用并说明，绝不伪造数据。
     */
    errors?: {
      list(payload: { folderId: string; fileId?: string; limit?: number; offset?: number }): Promise<
        EdgeEnvelope<CustomsRowError[]>
      >;
    };
  };
}

// ── 本地知识库类型（与 desktop-client/src/edge/knowledge.ts 对齐） ──────────

export interface LocalKnowledgeStatus {
  ready: boolean;
  locked: boolean;
  itemCount: number;
  assetBytes: number;
  assetsDir?: string;
}

export interface LocalKnowledgeItem {
  id: string;
  type: string;
  title: string;
  tags: string[];
  permissionScope: string;
  status: string;
  latestVersion: number;
  cloudItemId: string | null;
  updatedAt: string;
  createdAt: string;
}

export interface LocalKnowledgeHit {
  itemId: string;
  title: string;
  version: number;
  fragmentIndex: number;
  snippet: string;
  estTokens: number;
}

export interface LocalKnowledgeAsset {
  id: string;
  itemId: string;
  fileName: string;
  mime: string;
  sizeBytes: number;
  sha256: string;
  relPath: string;
  createdAt: string;
}

/** 替换统计类别：前三者与桌面端 alias_map.kind 一致；custom = 自定义敏感词命中 */
export type LocalKnowledgeReplacementKind = 'customer_name' | 'email' | 'phone' | 'custom';

export interface LocalKnowledgePublishPreview {
  itemId: string;
  versionNo: number;
  title: string;
  maskedTitle: string;
  maskedContent: string;
  replacements: Array<{ kind: LocalKnowledgeReplacementKind; alias: string; count: number }>;
  estimatedTokens: number;
  /** 本轮参与替换扫描的启用中自定义敏感词条数（0 ⇒ 无词表兜底，需自行检查正文） */
  scannedTerms: number;
}

/** 发布日志动作：publish=发布到团队；revoke=撤回发布 */
export type LocalKnowledgePublishAction = 'publish' | 'revoke';

export interface LocalKnowledgePublishLog {
  id: string;
  itemId: string;
  versionNo: number;
  publishedAt: string;
  cloudItemId: string | null;
  cloudVersionNo: number | null;
  /** P2：区分「发布 / 撤回」（老版本桌面端可能不返回 → 调用方按 publish 兜底） */
  action?: LocalKnowledgePublishAction;
}

/** 敏感词表词条（桌面端解密后返回） */
export interface LocalKnowledgeTerm {
  id: string;
  term: string;
  kind: string;
  enabled: boolean;
  createdAt: string;
}

/** 词条新增/更新入参（id 省略 = 新增；同 term 不同大小写视为同一条） */
export interface LocalKnowledgeTermInput {
  id?: string;
  term: string;
  kind?: string;
  enabled?: boolean;
}

export interface LocalKnowledgeSaveInput {
  itemId?: string;
  type?: string;
  title: string;
  content: string;
  tags?: string[];
  permissionScope?: string;
  status?: string;
}

export interface LocalKnowledgeImportItem {
  cloudItemId: string;
  type?: string;
  title: string;
  content: string;
  tags?: string[];
  permissionScope?: string;
  status?: string;
  updatedAt?: string;
}

// ── 本地海关数据类型（与 desktop-client/src/edge/customs.ts 对齐） ──────────

/** 扫描进度阶段：列目录 → 遍历文件 → 解析 → 聚合 */
export type CustomsScanPhase = 'listing' | 'scanning' | 'parsing' | 'aggregating' | 'done';

export interface CustomsScanProgress {
  phase: CustomsScanPhase;
  filesTotal: number;
  filesDone: number;
  currentFile?: string;
}

/** 主进程经 scan-progress 通道推给发起窗口的进度事件 */
export interface CustomsScanProgressEvent {
  folderId: string;
  progress: CustomsScanProgress;
}

export interface CustomsScanResult {
  batchId: string;
  folderId: string;
  filesTotal: number;
  filesOk: number;
  filesSkipped: number;
  filesFailed: number;
  rowsInserted: number;
  rowsDuplicated: number;
  cancelled: boolean;
  /** 文件级失败（逐行明细见 CustomsFailureRow，桌面端补齐后可用） */
  errors: Array<{ relPath: string; error: string }>;
  warnings: string[];
  elapsedMs: number;
}

export interface CustomsFolder {
  id: string;
  ownerUserId: string;
  rootPath: string;
  displayName: string;
  addedAt: string;
  lastScanAt: string | null;
  fileCount: number;
  rowCount: number;
  buyerCount: number;
  scanStatus: string;
}

export interface CustomsFolderStats {
  folderId: string;
  fileCount: number;
  filesOk: number;
  filesFailed: number;
  filesUnsupported: number;
  rowCount: number;
  rowFailed: number;
  buyerCount: number;
  lastScanAt: string | null;
  /** 登记的根路径已不存在（需重新定位） */
  missing: boolean;
}

export interface CustomsBuyerHit {
  buyerKey: string;
  buyerName: string;
  country: string | null;
  tradeCount: number;
  amountSumUsd: number;
  firstTradeAt: string | null;
  lastTradeAt: string | null;
  hsTop: string | null;
  supplierCount: number;
  folderId: string;
}

export interface CustomsBuyerDetail {
  buyer: CustomsBuyerHit;
  records: Array<{
    id: string;
    supplierName: string;
    hs6: string | null;
    country: string | null;
    port: string | null;
    tradeDate: string | null;
    amountUsd: number | null;
    quantity: number | null;
    unit: string | null;
    currency: string | null;
  }>;
  page: number;
  pageSize: number;
  total: number;
}

export interface CustomsRecordSnippet {
  id: string;
  buyerName: string;
  buyerKey: string;
  supplierName: string;
  hs6: string | null;
  country: string | null;
  port: string | null;
  tradeDate: string | null;
  amountUsd: number | null;
  quantity: number | null;
  unit: string | null;
}

/** 草稿状态：pending=待确认 confirmed=已入 CRM dismissed=已忽略 expired=已过期（7 天） */
export type CustomsLeadDraftStatus = 'pending' | 'confirmed' | 'dismissed' | 'expired';

/** 列表筛选：单个状态或全部 */
export type CustomsDraftStatusFilter = CustomsLeadDraftStatus | 'all';

export interface CustomsLeadDraft {
  id: string;
  folderId: string | null;
  buyerKey: string | null;
  companyName: string;
  country: string | null;
  hs6: string | null;
  lastTradeAt: string | null;
  amountRange: string | null;
  scaleEstimate: string | null;
  icpScore: number | null;
  reason: string | null;
  pitch: string | null;
  status: CustomsLeadDraftStatus;
  sourceModel: string | null;
  confirmedCustomerId: string | null;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
}

export interface CustomsConfirmResult {
  draftId: string;
  customerId: string;
  /** 同公司名客户已存在（未重复建，指向已有客户） */
  alreadyExists: boolean;
}

/**
 * 行级失败明细（CSV 导出用；与 desktop-client/src/edge/customs.ts 的 CustomsRowError 对齐）。
 * 行号 1 基、含表头：表头是第 1 行，首条数据是第 2 行。
 * `excerpt` 是桌面端加密存储的「关键字段摘要」（买家/日期/金额/HS，≤200 字）。
 */
export interface CustomsRowError {
  id: string;
  folderId: string;
  folderName: string;
  fileId: string;
  /** 文件相对文件夹根目录的路径 */
  relPath: string;
  rowNo: number;
  reason: string;
  excerpt: string;
  createdAt: string;
}

/** 取桌面端 edge 桥（纯网页/未启用本地库时为 undefined——调用方需优雅降级） */
export function getSanshiEdge(): SanshiEdgeBridge | undefined {
  if (typeof window === 'undefined') return undefined;
  return (window as unknown as { sanshiEdge?: SanshiEdgeBridge }).sanshiEdge;
}

/** 本地知识库桥（老版本桌面端 / 纯网页 = undefined → 调用方回落云端） */
export function getLocalKnowledgeBridge() {
  return getSanshiEdge()?.knowledge;
}

/** 本地海关数据桥（纯网页 / 老版本桌面端 = undefined → 整块提示「需在桌面客户端使用」） */
export function getCustomsBridge() {
  return getSanshiEdge()?.customs;
}

/** 桌面端 + edge 桥同时可用（入口组件用于决定是否显示本地解析入口） */
export function isEdgeAvailable(): boolean {
  return getSanshiEdge() !== undefined;
}

/** 解开封套（ok=false 抛中文错误；调用方 catch 后 toast） */
export function unwrap<T>(envelope: EdgeEnvelope<T>): T {
  if (!envelope.ok) throw new Error(envelope.error ?? '桌面端处理失败');
  return envelope.data as T;
}
