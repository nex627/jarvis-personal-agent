import { create } from 'zustand';
import { api, apiFetch } from '../api/client';
import { extractErrorMessage } from '../utils/error';

export interface BotGroup {
  id: string;
  owner_user_id: string;
  name: string;
  description: string;
  status: 'active' | 'archived';
  created_at: string;
  updated_at: string;
  /** 含主持人的总人数 */
  member_count?: number;
  /** 不含主持人的成员数（列表统一读这个，口径只有一种） */
  bot_count?: number;
}

export interface BotGroupMember {
  id: string;
  group_id: string;
  profile_id: string;
  model?: string;
  role: string;
  is_host: number;
  sort_order: number;
  status: 'active' | 'disabled';
  created_at: string;
}

export interface AgentProfileOption {
  id: string;
  name: string;
  identity_prompt: string;
  avatar_emoji?: string | null;
  avatar_color?: string | null;
  avatar_url?: string | null;
  updated_at: string;
  /** 候选来源：数字员工 / 专家角色 / 用户自建（供选人抽屉分组） */
  source?: 'staff' | 'expert' | 'custom';
  /** 角色库的一句话岗位定位 */
  blurb?: string | null;
  /** 在角色库里的固定序号，选人列表按它排序（用 updated_at 会因改名而乱序） */
  order?: number;
}

/** 候选池里的一位专家（自动组队草案用）。 */
/** 候选池口径明细（与 /team-directory 的 staff/expert/selfBuilt 一一对应） */
export interface RosterCounts {
  staff: number;
  expert: number;
  custom: number;
  total: number;
  /** 名下智能体档案总数（含默认主智能体） */
  profilesTotal: number;
  /** 未进候选池的默认主智能体数量 */
  excludedDefault: number;
}

export interface RosterCandidate {
  profile_id: string;
  role_id: string;
  name: string;
  source: 'staff' | 'expert' | 'custom';
  blurb: string;
  tags: string;
  avatar_emoji: string | null;
  avatar_color: string | null;
  avatar_url: string | null;
}

export interface RosterMemberView extends RosterCandidate {
  /** 团队内的角色标签（讨论流里显示的名字） */
  role: string;
  /** 主持人给出的选角理由 */
  reason: string;
}

export interface RosterDraft {
  suggested_name: string;
  host: RosterMemberView;
  members: RosterMemberView[];
  candidates: RosterCandidate[];
  notes: string[];
}

export interface RosterLimits {
  min: number;
  max: number;
}

export interface BotGroupMessage {
  id: string;
  turn_id: string;
  group_id: string;
  actor_profile_id: string;
  target_member_id?: string;
  kind: 'directive' | 'reply' | 'final';
  content: string;
  seq: number;
  created_at: string;
  sender_name?: string;
  avatar_emoji?: string | null;
  avatar_color?: string | null;
  avatar_url?: string | null;
}

export interface BotGroupTurn {
  id: string;
  group_id: string;
  request: string;
  context?: string;
  moderator_profile_id: string;
  status: 'running' | 'done' | 'failed' | 'aborted';
  conclusion: string;
  summary: string;
  error?: string;
  /** 本场带进来的材料 id */
  attachment_ids?: string[];
  created_at: string;
  started_at?: string;
  finished_at?: string;
}

/**
 * 讨论材料。挂在团队上（一支队的材料架，可跨多场讨论复用），发起讨论时挑哪几份
 * 跟着这一场走。列表接口不回传抽取出的正文，界面上只用得到大小/截断这些元信息。
 */
export interface BotGroupAttachment {
  id: string;
  group_id: string;
  file_name: string;
  mime_type: string;
  size: number;
  /** image=专家直接看图；text=上传时抽成正文随简报带进去 */
  kind: 'image' | 'text';
  /** text 类抽出的正文字数（0 表示不是文本类） */
  text_chars: number;
  text_truncated: boolean;
  created_at: string;
  /**
   * 本地预览地址，**只在前端用**：首屏还没有团队时，材料先留在浏览器里（不落库），
   * 缩略图只能指向内存里的 blob。后端不会返回这个字段。
   */
  preview_url?: string;
}

/** 跨团队的最近讨论（首屏「继续上次那场」用）：比单队 turn 多一个队名。 */
export interface RecentTurn extends BotGroupTurn {
  group_name: string;
}

/** 单场讨论最多挂几份材料：与后端 MAX_ATTACHMENTS_PER_TURN 一致。 */
export const MAX_TURN_ATTACHMENTS = 6;

interface BotGroupsState {
  groups: BotGroup[];
  loading: boolean;
  error: string | null;
  loadGroups: () => Promise<void>;
  /** 首屏大厅：跨团队最近讨论（失败返回空数组，见实现里的降级说明） */
  fetchRecentTurns: (limit?: number) => Promise<RecentTurn[]>;
  /** 首屏大厅：全部候选角色（数字员工 + 专家角色） */
  fetchRosterCandidates: () => Promise<RosterCandidate[]>;
  fetchRosterSnapshot: () => Promise<{
    candidates: RosterCandidate[];
    counts: RosterCounts | null;
  }>;
  createGroup: (input: {
    name: string;
    description?: string;
  }) => Promise<BotGroup | null>;
  renameGroup: (id: string, name: string) => Promise<void>;
  deleteGroup: (id: string) => Promise<void>;
  fetchGroupDetail: (id: string) => Promise<{
    group: BotGroup;
    members: BotGroupMember[];
    profiles: AgentProfileOption[];
  } | null>;
  addMember: (input: {
    group_id: string;
    profile_id: string;
    role?: string;
    model?: string;
    is_host?: boolean;
  }) => Promise<void>;
  removeMember: (memberId: string) => Promise<void>;
  setMemberHost: (memberId: string, isHost: boolean) => Promise<void>;
  /** 改角色标签（讨论流里显示的名字） */
  setMemberRole: (memberId: string, role: string) => Promise<boolean>;
  addMembersBatch: (input: {
    group_id: string;
    members: Array<{ profile_id: string; role?: string }>;
    host_profile_id?: string;
  }) => Promise<{
    added: Array<{ profile_id: string; member_id: string; role: string }>;
    skipped: Array<{ profile_id: string; reason: string }>;
  } | null>;
  startTurn: (input: {
    group_id: string;
    request: string;
    context?: string;
    maxRounds?: number;
    /** 本场随简报带上的材料 id（请求体是 camelCase，落库那侧才叫 attachment_ids） */
    attachmentIds?: string[];
  }) => Promise<string | null>;
  /** 自动组队第一步：出阵容草案（不落库、不跑讨论） */
  draftRoster: (input: {
    request: string;
    context?: string;
  }) => Promise<{ draft: RosterDraft; limits: RosterLimits } | null>;
  /** 自动组队第二步：按确认后的阵容建队/并队并开跑，同步拿到 teamId */
  startRosterTurn: (input: {
    request: string;
    context?: string;
    /** 用户在草案卡上确认/改过的队名与主持人人选——键名必须与路由一致，否则会被静默忽略 */
    teamName?: string;
    hostProfileId?: string;
    members: Array<{ profile_id: string; role?: string }>;
    group_id?: string;
    maxRounds?: number;
    attachmentIds?: string[];
  }) => Promise<{ teamId: string; turnId: string } | null>;
  fetchTurn: (turnId: string) => Promise<BotGroupTurn | null>;
  fetchMessages: (turnId: string) => Promise<BotGroupMessage[]>;
  fetchTurns: (groupId: string) => Promise<BotGroupTurn[]>;
  /** 中止讨论：接口把 turn 落 aborted，编排器在下一个轮次边界退出 */
  abortTurn: (turnId: string) => Promise<boolean>;

  // ─── 讨论材料 ─────────────────────────────────────────
  fetchAttachments: (groupId: string) => Promise<BotGroupAttachment[]>;
  /**
   * 上传材料。失败时返回后端那句**能照着做**的话（如「PDF 请先截图」），
   * 而不是塞进全局 error —— 上传失败只该弹一个 toast，不该把整页顶红。
   */
  uploadAttachments: (
    groupId: string,
    files: File[],
  ) => Promise<
    { ok: true; attachments: BotGroupAttachment[] } | { ok: false; error: string }
  >;
  deleteAttachment: (attachmentId: string) => Promise<boolean>;
  /** 某场讨论带进来的材料（历史场次靠它还原「本场材料」） */
  fetchTurnAttachments: (turnId: string) => Promise<BotGroupAttachment[]>;
}

export const useBotGroupsStore = create<BotGroupsState>((set, get) => ({
  groups: [],
  loading: false,
  error: null,

  loadGroups: async () => {
    set({ loading: true, error: null });
    try {
      const data = await api.get<{ groups: BotGroup[] }>('/api/bot-groups');
      set({ groups: data.groups, loading: false });
    } catch (err) {
      set({ error: extractErrorMessage(err), loading: false });
    }
  },

  // 首屏大厅的两块辅助数据（最近讨论 / 角色墙）都是"锦上添花"：拉不到就整块不渲染，
  // 绝不能因为它们在页面上顶一条红色横幅——首屏的主体是「写一句话开会」，
  // 而且这两块在旧后端上必然 404（新接口要重启才生效）。
  fetchRecentTurns: async (limit = 6) => {
    try {
      const data = await api.get<{ turns: RecentTurn[] }>(
        `/api/bot-groups/recent-turns?limit=${limit}`,
      );
      return data.turns;
    } catch {
      return [];
    }
  },

  fetchRosterCandidates: async () => {
    try {
      const data = await api.get<{ candidates: RosterCandidate[] }>(
        '/api/bot-groups/roster/candidates',
      );
      return data.candidates;
    } catch {
      return [];
    }
  },

  /**
   * 候选池快照（T27）：candidates + counts breakdown。
   * counts 用来把「名单总数 vs 可参会人数」的差值讲清楚（默认主智能体不参会）。
   */
  fetchRosterSnapshot: async () => {
    try {
      const data = await api.get<{
        candidates: RosterCandidate[];
        counts?: RosterCounts;
      }>('/api/bot-groups/roster/candidates');
      return { candidates: data.candidates ?? [], counts: data.counts ?? null };
    } catch {
      return { candidates: [] as RosterCandidate[], counts: null };
    }
  },

  createGroup: async (input) => {
    try {
      const data = await api.post<{ group: BotGroup }>(
        '/api/bot-groups',
        input,
      );
      await get().loadGroups();
      return data.group;
    } catch (err) {
      set({ error: extractErrorMessage(err) });
      return null;
    }
  },

  renameGroup: async (id, name) => {
    try {
      await api.patch(`/api/bot-groups/${id}`, { name });
      await get().loadGroups();
    } catch (err) {
      set({ error: extractErrorMessage(err) });
    }
  },

  deleteGroup: async (id) => {
    try {
      await api.delete(`/api/bot-groups/${id}`);
      set((s) => ({ groups: s.groups.filter((g) => g.id !== id) }));
    } catch (err) {
      set({ error: extractErrorMessage(err) });
    }
  },

  fetchGroupDetail: async (id) => {
    try {
      const data = await api.get<{
        group: BotGroup;
        members: BotGroupMember[];
        profiles: AgentProfileOption[];
      }>(`/api/bot-groups/${id}`);
      return data;
    } catch (err) {
      set({ error: extractErrorMessage(err) });
      return null;
    }
  },

  addMember: async (input) => {
    try {
      await api.post(`/api/bot-groups/${input.group_id}/members`, {
        profile_id: input.profile_id,
        role: input.role,
        model: input.model,
        is_host: input.is_host,
      });
    } catch (err) {
      set({ error: extractErrorMessage(err) });
    }
  },

  removeMember: async (memberId) => {
    try {
      await api.delete(`/api/bot-groups/members/${memberId}`);
    } catch (err) {
      set({ error: extractErrorMessage(err) });
    }
  },

  setMemberHost: async (memberId, isHost) => {
    try {
      await api.patch(`/api/bot-groups/members/${memberId}`, {
        is_host: isHost,
      });
    } catch (err) {
      set({ error: extractErrorMessage(err) });
    }
  },

  setMemberRole: async (memberId, role) => {
    try {
      await api.patch(`/api/bot-groups/members/${memberId}`, { role });
      return true;
    } catch (err) {
      set({ error: extractErrorMessage(err) });
      return false;
    }
  },

  addMembersBatch: async (input) => {
    try {
      const data = await api.post<{
        added: Array<{ profile_id: string; member_id: string; role: string }>;
        skipped: Array<{ profile_id: string; reason: string }>;
      }>(
        `/api/bot-groups/${input.group_id}/members/batch`,
        {
          members: input.members,
          host_profile_id: input.host_profile_id,
        },
        60000,
      );
      return data;
    } catch (err) {
      set({ error: extractErrorMessage(err) });
      return null;
    }
  },

  startTurn: async (input) => {
    try {
      const data = await api.post<{ turnId: string }>(
        `/api/bot-groups/${input.group_id}/turns`,
        input,
        60000,
      );
      return data.turnId;
    } catch (err) {
      set({ error: extractErrorMessage(err) });
      return null;
    }
  },

  draftRoster: async (input) => {
    set({ error: null });
    try {
      // 选角要调用一次模型，通常几秒；给足超时，失败文案由后端返回。
      const data = await api.post<{ draft: RosterDraft; limits: RosterLimits }>(
        '/api/bot-groups/roster/draft',
        input,
        120000,
      );
      return data;
    } catch (err) {
      set({ error: extractErrorMessage(err) });
      return null;
    }
  },

  startRosterTurn: async (input) => {
    set({ error: null });
    try {
      const data = await api.post<{ teamId: string; turnId: string }>(
        '/api/bot-groups/auto/turns',
        input,
        180000,
      );
      await get().loadGroups();
      return data;
    } catch (err) {
      set({ error: extractErrorMessage(err) });
      return null;
    }
  },

  fetchTurn: async (turnId) => {
    try {
      const data = await api.get<{ turn: BotGroupTurn }>(
        `/api/bot-groups/turns/${turnId}`,
      );
      return data.turn;
    } catch (err) {
      set({ error: extractErrorMessage(err) });
      return null;
    }
  },

  fetchMessages: async (turnId) => {
    try {
      const data = await api.get<{ messages: BotGroupMessage[] }>(
        `/api/bot-groups/turns/${turnId}/messages`,
      );
      return data.messages;
    } catch (err) {
      set({ error: extractErrorMessage(err) });
      return [];
    }
  },

  fetchTurns: async (groupId) => {
    try {
      const data = await api.get<{ turns: BotGroupTurn[] }>(
        `/api/bot-groups/${groupId}/turns`,
      );
      return data.turns;
    } catch (err) {
      set({ error: extractErrorMessage(err) });
      return [];
    }
  },

  abortTurn: async (turnId) => {
    set({ error: null });
    try {
      await api.post(`/api/bot-groups/turns/${turnId}/abort`, {}, 15000);
      return true;
    } catch (err) {
      set({ error: extractErrorMessage(err) });
      return false;
    }
  },

  // ─── 讨论材料 ───────────────────────────────────────────

  fetchAttachments: async (groupId) => {
    try {
      const data = await api.get<{ attachments: BotGroupAttachment[] }>(
        `/api/bot-groups/${groupId}/attachments`,
      );
      return data.attachments;
    } catch {
      // 材料架是辅助数据：拉不到就当作空的，不该把整页顶红（页面主体是团队与讨论流）。
      // 真正操作失败时（上传/删除）会各自弹 toast，那时候用户才有可照做的下一步。
      return [];
    }
  },

  uploadAttachments: async (groupId, files) => {
    if (files.length === 0) return { ok: true, attachments: [] };
    const formData = new FormData();
    for (const file of files) formData.append('files', file);
    try {
      // apiFetch 见到 FormData 会自动放宽超时到 120s，但图片动辄几 MB，
      // 这里再按体积给一次更宽的预算（与文件页上传同一口径）。
      const totalBytes = files.reduce((n, f) => n + f.size, 0);
      const timeoutMs = Math.min(
        300_000,
        Math.max(120_000, Math.ceil(totalBytes / 100_000) * 1000),
      );
      const data = await apiFetch<{ attachments: BotGroupAttachment[] }>(
        `/api/bot-groups/${groupId}/attachments`,
        { method: 'POST', body: formData, headers: {}, timeoutMs },
      );
      return { ok: true, attachments: data.attachments };
    } catch (err) {
      return { ok: false, error: extractErrorMessage(err) };
    }
  },

  deleteAttachment: async (attachmentId) => {
    try {
      await api.delete(`/api/bot-groups/attachments/${attachmentId}`);
      return true;
    } catch (err) {
      set({ error: extractErrorMessage(err) });
      return false;
    }
  },

  fetchTurnAttachments: async (turnId) => {
    try {
      const data = await api.get<{ attachments: BotGroupAttachment[] }>(
        `/api/bot-groups/turns/${turnId}/attachments`,
      );
      return data.attachments;
    } catch {
      // 历史场次的材料读取失败不该打扰用户：讨论流少一行材料清单而已
      return [];
    }
  },
}));
