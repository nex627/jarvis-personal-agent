// AI 头像生成：主 Agent（qwen-image-mcp）→ 资产ID → 下载图片 → 回填智能体头像
//
// 链路：AgentProfilesPage 【AI生成头像】按钮 → invokeDigitalEmployee 发消息
// → 主 Agent 调 MCP agent_generate_avatar → 回复带资产ID（qimg_…）
// → 前端轮询 /api/groups/:jid/messages?after=… 提取资产ID
// → 下载 /data/assets/qwen-image/… 文件 → uploadProfileAvatar 回填 avatar 字段。
import { toBase64Url } from '../stores/files';
import { withBasePath } from './url';

/** 主 Agent 回复中资产 ID 的出现模式（资产库 qimg_ 前缀，含 demo 占位） */
const ASSET_ID_RE = /\bqimg_(?:demo_)?\d{8}_?[0-9a-f]{6,}\b/g;

/** 从 agent 回复文本中提取全部资产 ID（按出现顺序去重）。 */
export function extractAssetIds(text: string): string[] {
  const ids = text.match(ASSET_ID_RE) ?? [];
  return [...new Set(ids)];
}

/** 资产ID → 文件下载 API 地址（资产库在主工作区 groups/main 下）。 */
export function assetIdToDownloadUrl(assetId: string, groupJid?: string): string {
  if (assetId.startsWith('qimg_demo_')) return ''; // demo 占位没有真实文件
  const day = assetId.slice('qimg_'.length, 'qimg_'.length + 10);
  const relative = `assets/qwen-image/${day}/${assetId}.png`;
  const jid = groupJid || 'web:main';
  const encoded = toBase64Url(relative);
  return withBasePath(
    `/api/groups/${encodeURIComponent(jid)}/files/download/${encoded}`,
  );
}

export interface AvatarGenOutcome {
  ok: boolean;
  demo?: boolean;
  assetIds: string[];
  imageUrl?: string;
  error?: string;
}

/** 轮询主 Agent 回复直到出现资产ID 或超时。 */
export async function pollAgentAvatarAssets(options: {
  jid: string;
  sinceTimestamp: string;
  timeoutMs?: number;
  intervalMs?: number;
  signal?: AbortSignal;
}): Promise<{ assetIds: string[]; replyText: string }> {
  const { jid, sinceTimestamp, timeoutMs = 180_000, intervalMs = 4_000, signal } = options;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (signal?.aborted) throw new DOMException('aborted', 'AbortError');
    const url = withBasePath(
      `/api/groups/${encodeURIComponent(jid)}/messages?after=${encodeURIComponent(sinceTimestamp)}&limit=50`,
    );
    const res = await fetch(url, { signal });
    if (res.ok) {
      const data = (await res.json()) as { messages?: Array<{ content?: string; is_from_me?: boolean; sender?: string }> };
      const replies = (data.messages ?? []).filter((m) => !m.is_from_me);
      for (const m of replies) {
        const ids = extractAssetIds(m.content || '');
        if (ids.length > 0) return { assetIds: ids, replyText: m.content || '' };
      }
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return { assetIds: [], replyText: '' };
}

/** 组装发给主 Agent 的生图指令（自然语言，主 Agent 自行调 MCP 工具）。 */
export function buildAvatarGenPrompt(params: {
  agentName: string;
  dept: string;
  styleRefAssetId?: string | null;
  count?: number;
}): string {
  const lines = [
    '请为以下数字员工生成头像，调用 agent_generate_avatar 工具（qwen-image-mcp）：',
    `- agent_name：${params.agentName}`,
    `- dept：${params.dept}`,
  ];
  if (params.styleRefAssetId) lines.push(`- style_ref_asset_id：${params.styleRefAssetId}（锁定画风）`);
  lines.push(`- count：${Math.min(2, Math.max(1, params.count ?? 1))}`);
  lines.push('');
  lines.push('生成完成后，请在回复中原样列出返回的 asset_id（qimg_ 开头），并说明是写实秘书模板还是商务卡通模板。');
  return lines.join('\n');
}

// ─────────────────────────────────────────────────────────
// pending「待领取」兜底（轮询超时后主动查资产库）与批量生成
// ─────────────────────────────────────────────────────────

export interface PendingItem {
  asset_id: string;
  file_path: string;
  agent_name: string;
  dept: string;
  template: string;
  style_locked: boolean;
  created_at: string;
}

export interface BatchProgress {
  batch_id: string;
  status: 'running' | 'completed';
  demo: boolean;
  total: number;
  done: number;
  failed: number;
  current: { id: number; name: string; dept: string } | null;
  started_at: string;
  finished_at: string | null;
  results: Array<{
    id: number;
    name: string;
    dept: string;
    asset_id?: string;
    file_path?: string;
    template?: string;
    elapsed_s?: number;
    error?: { code: string; message: string };
  }>;
}

/** 主工作区文件 → 下载 API 地址（资产库与进度文件都挂在 web:main 下）。 */
function workspaceFileUrl(relative: string): string {
  const jid = 'web:main';
  return withBasePath(
    `/api/groups/${encodeURIComponent(jid)}/files/download/${toBase64Url(relative)}`,
  );
}

/**
 * pending 兜底：轮询 Agent 回复超时后调用。读主工作区 pending.json，
 * 按时间窗口 + 数字员工名匹配最近的待领取资产。
 */
export async function fetchPendingAsset(options: {
  agentName: string;
  sinceTimestamp: string;
  groupJid?: string;
}): Promise<{ assetId: string; downloadUrl: string } | null> {
  const url = workspaceFileUrl('assets/qwen-image/pending.json');
  const res = await fetch(url);
  if (!res.ok) return null;
  const data = (await res.json()) as { items?: PendingItem[] };
  const items = (data.items ?? [])
    .filter((x) => x.created_at >= options.sinceTimestamp)
    .filter((x) =>
      x.agent_name.includes(options.agentName.replace(/[｜|].*$/, '')) ||
      options.agentName.includes(x.agent_name),
    )
    .sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
  const hit = items[0];
  if (!hit) return null;
  return {
    assetId: hit.asset_id,
    downloadUrl: workspaceFileUrl(hit.file_path),
  };
}

/** 领取资产（前端拿到后回调，从 pending 列表移除）。best-effort。 */
export async function consumePendingAsset(assetId: string): Promise<void> {
  try {
    // 无独立 API；下一次同 asset 生成会自动覆盖。读取-过滤-回写走主进程
    // 不现实，这里仅做本地缓存标记，避免重复弹提示。
    localStorage.setItem(`qimg_consumed_${assetId}`, '1');
  } catch { /* ignore */ }
}

/**
 * 启动批量生成（admin）。专用端点以 detached 子进程拉起 bin/batch.mjs，
 * 不走定时任务 script 通道——scriptTimeout 全局上限 10min，覆盖不了
 * 26 人串行 ≈ 35min 的批量时长；进度经 batch-progress.json 轮询展示。
 */
export async function startBatchGeneration(
  limit?: number,
): Promise<{ started: boolean; pid?: number; alreadyRunning?: boolean } | null> {
  const res = await fetch(withBasePath('/api/avatar-batch/start'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(limit ? { limit } : {}),
  });
  if (!res.ok) return null;
  return (await res.json()) as { started: boolean; pid?: number };
}

/** 读批量进度（主工作区 batch-progress.json）。 */
export async function fetchBatchProgress(): Promise<BatchProgress | null> {
  const t = Date.now();
  const url = `${workspaceFileUrl('assets/qwen-image/batch-progress.json')}?_t=${t}`;
  const res = await fetch(url);
  if (!res.ok) return null;
  return (await res.json()) as BatchProgress;
}

/**
 * 读批量进度，并区分两种失败：
 *  - gone ：404/410，文件确实不存在（主工作区从没跑过批量），重试也没用，调用方应停止轮询
 *  - error：网络抖动 / 5xx，可重试
 */
export async function fetchBatchProgressState(): Promise<
  { state: 'ok'; data: BatchProgress } | { state: 'gone' } | { state: 'error' }
> {
  try {
    const url = `${workspaceFileUrl('assets/qwen-image/batch-progress.json')}?_t=${Date.now()}`;
    const res = await fetch(url);
    if (res.status === 404 || res.status === 410) return { state: 'gone' };
    if (!res.ok) return { state: 'error' };
    return { state: 'ok', data: (await res.json()) as BatchProgress };
  } catch {
    return { state: 'error' };
  }
}

/** 批量结果 asset file_path → 下载地址。 */
export function batchAssetUrl(filePath: string): string {
  return workspaceFileUrl(filePath);
}

// ─────────────────────────────────────────────────────────
// 批量头像持久缓存：生成结果为持久资产（文件长期存在），
// 不应随「2 小时进度窗口」失效；首次取到后写 localStorage，
// 后续会话直接回填，重新生成同名头像时覆盖。
// ─────────────────────────────────────────────────────────

const BATCH_AVATAR_CACHE_KEY = 'qimg_batch_avatar_map_v1';

export function loadBatchAvatarCache(): Record<string, string> {
  try {
    const raw = localStorage.getItem(BATCH_AVATAR_CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, string>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function saveBatchAvatarMap(map: Record<string, string>): void {
  try {
    const prev = loadBatchAvatarCache();
    localStorage.setItem(BATCH_AVATAR_CACHE_KEY, JSON.stringify({ ...prev, ...map }));
  } catch {
    /* 存储满/隐私模式时静默放弃 */
  }
}
