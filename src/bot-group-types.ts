/**
 * Bot 群聊（多 Agent 团队协作）数据模型。
 *
 * 让 HappyClaw 具备 Hermes Bot 模式的能力：
 *  - 一个「团队」(bot_group) 里挂多个 Agent 成员 (bot_group_members)，
 *    每个成员可独立指定模型 (一期) / provider (二期通过 base_url+api_key)。
 *  - 一次「群任务」(bot_group_turns) 由主持 Agent 编排，各成员依次发言，
 *    发言全部写入共享的「群广播流」(bot_group_messages)，成员互相可见、可接话。
 */

/** 单个 Bot 的模型绑定（二期可扩展到独立 provider）。一期只填 model。 */
export interface AgentModelBinding {
  profile_id: string;
  /** 模型名，如 claude-sonnet-4-20250514、claude-opus-4-... */
  model: string;
  /** 二期：自定义 provider 的 OpenAI 兼容 baseURL，为空则用全局 Provider */
  base_url?: string;
  /** 二期：该 provider 的 API key（模拟期可留空用全局 key） */
  api_key?: string;
  updated_at: string;
}

/** Bot 团队 */
export interface BotGroup {
  id: string;
  owner_user_id: string;
  name: string;
  description: string;
  status: 'active' | 'archived';
  created_at: string;
  updated_at: string;
}

/** 团队内的一名 Bot 成员 */
export interface BotGroupMember {
  id: string;
  group_id: string;
  profile_id: string;
  /** 模型覆盖，缺省沿用 agent_model_bindings 或全局 model */
  model?: string;
  /** 角色标签，例如 财务/销售/策划；用于群内点名的名字后缀 */
  role: string;
  /** 是否主持 Agent（负责编排接话顺序），一组仅一名 */
  is_host: number;
  sort_order: number;
  status: 'active' | 'disabled';
  created_at: string;
}

/** 一次群任务 / 讨论运行 */
export interface BotGroupTurn {
  id: string;
  group_id: string;
  request: string;
  /** 本轮的背景 / 附加约束，主持人会并入 */
  context?: string;
  /** 编排主持人（bot_group_members 里 is_host 那名的 profile_id） */
  moderator_profile_id: string;
  status: 'running' | 'done' | 'failed' | 'aborted';
  conclusion: string;
  summary: string;
  error?: string;
  /** 本场讨论随简报带上的材料 id 列表（由 createTurn 写入，落库为 JSON 字符串） */
  attachment_ids?: string[];
  created_at: string;
  started_at?: string;
  finished_at?: string;
}

/**
 * 讨论材料（用户上传的图片 / 文本类文件）。
 *
 * 专家成员走的是 text-only 的 sdkQuery：图片以多模态 content block 注入，
 * 文本类文件在上传时就抽成 text_content 随简报正文带进去。落盘文件名一律用
 * 随机 id，原始文件名只用于展示，避免路径穿越。
 */
export interface BotGroupAttachment {
  id: string;
  group_id: string;
  owner_user_id: string;
  /** 用户上传时的原始文件名，仅用于展示 */
  file_name: string;
  mime_type: string;
  size: number;
  /** image=走多模态注入；text=抽取正文进简报 */
  kind: 'image' | 'text';
  /** 落盘文件名（相对附件根目录），随机 id + 扩展名 */
  stored_name: string;
  /** text 类抽取出的正文；image 类为空 */
  text_content?: string;
  /** text 类正文超过上限被截断时为 1 */
  text_truncated: number;
  created_at: string;
}

/** 群内的单条发言 / 指令，按 seq 有序，构成共享上下文 */
export interface BotGroupMessage {
  id: string;
  turn_id: string;
  group_id: string;
  /** 发言/指令的生产者（bot 或主持人）。主持人给某 bot 派活时 producer 是主持人 */
  actor_profile_id: string;
  /** host=主持人指令/总结；reply=某 bot 发言；final=结论 */
  kind: 'directive' | 'reply' | 'final';
  content: string;
  /** 该条用于唤醒的目标成员 id（主持人派活时指定） */
  target_member_id?: string;
  seq: number;
  created_at: string;
}
