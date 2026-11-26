import type { StreamEvent, WorkflowRunSnapshot } from './stream-event.types.js';

export interface AdditionalMount {
  hostPath: string; // Absolute canonical path on host
  containerPath: string; // Relative suffix mounted below /workspace/extra
  readonly?: boolean; // Default: true for safety
}

/**
 * Mount Allowlist - Security configuration for additional mounts
 * Stored at config/mount-allowlist.json in the project root.
 */
export interface MountAllowlist {
  // Directories that can be mounted into containers
  allowedRoots: AllowedRoot[];
  // Glob patterns for paths that should never be mounted (e.g., ".ssh", ".gnupg")
  blockedPatterns: string[];
  // If true, non-main groups can only mount read-only regardless of config
  nonMainReadOnly: boolean;
}

export interface AllowedRoot {
  // Absolute path or ~ for home (e.g., "~/projects", "/var/repos")
  path: string;
  // Whether read-write mounts are allowed under this root
  allowReadWrite: boolean;
  // Optional description for documentation
  description?: string;
}

export interface ContainerConfig {
  version?: 1;
  additionalMounts?: AdditionalMount[];
  timeout?: number; // Default: 300000 (5 minutes)
}

export type ExecutionMode = 'container' | 'host';
/** User-visible interaction contract owned by one Workspace↔Agent binding. */
export type InteractionMode = 'assistant' | 'proactive';
export type ConversationSource = 'manual' | 'native_thread' | 'feishu_thread';
export type ConversationNavMode = 'horizontal' | 'vertical_threads';
export type ImBindingMode = 'single_context' | 'thread_map';
export type ChannelRoutingMode = 'single_session' | 'thread_map';
export type AudienceMode = 'everyone' | 'owner_only';

/** Provider-proven relation between two physical inbound messages. */
export interface ChannelContentLink {
  kind: 'forward_bundle' | 'rapid_topic_bundle';
  /** Stable identity for one forward operation, normally its root message id. */
  bundleId: string;
  role: 'forwarded_content' | 'forwarder_comment';
  relatedMessageId?: string;
  /** The host resolved the complete provider material and may reuse it. */
  materialResolved?: boolean;
  /** Product fallback when an admitted forward receives no authored note. */
  defaultAction?: 'summarize';
}

/**
 * Provider-fetched context for a message referenced by the current inbound
 * turn. The text is prompt-only metadata: `NewMessage.content` remains scoped
 * to the current turn and its own attachment markers.
 */
export interface ChannelReferencedMessage {
  id: string;
  sender?: string;
  text: string;
  /** Structural relation asserted by the provider adapter, never inferred from text. */
  contentLink?: ChannelContentLink;
  /** Provider material was fetched beyond a placeholder-only forward shell. */
  materialResolved?: boolean;
  /** Prompt hints for referenced files/images that were materialized locally. */
  attachmentHints?: string[];
  /**
   * Raw `messages.attachments` indexes owned by this reference. The host uses
   * them to avoid resending quoted image bytes when the referenced turn is
   * already present in the active session.
   */
  attachmentIndexes?: number[];
}

/**
 * Sanitized provider context for one inbound turn.
 *
 * This object is safe to persist and expose to the Agent. It intentionally
 * contains public routing identifiers only: credentials, access tokens and
 * application secrets must never be added here.
 */
export interface ChannelTurnContext {
  schemaVersion: 1;
  provider: string;
  channelAccountId: string | null;
  sourceJid: string;
  targetJid?: string;
  workspaceJid?: string;
  sessionAgentId?: string | null;
  bot?: {
    appId?: string;
    openId?: string;
    name?: string;
    avatarUrl?: string;
  };
  chat: {
    id: string;
    type?: 'p2p' | 'group';
    name?: string;
    mode?: string;
    groupMessageType?: string;
    isTopicStyle?: boolean;
  };
  message: {
    id: string;
    rootId?: string;
    parentId?: string;
    threadId?: string;
    type?: string;
    /** Structural relation asserted by the provider adapter. */
    contentLink?: ChannelContentLink;
    referencedMessages?: ChannelReferencedMessage[];
  };
  sender?: {
    openId?: string;
    userId?: string;
    unionId?: string;
    name?: string;
    tenantKey?: string;
    type?: string;
  };
  mentions?: Array<{
    key?: string;
    name?: string;
    openId?: string;
    userId?: string;
    unionId?: string;
  }>;
  /** Capability names are populated by the host broker, never by the model. */
  capabilities?: string[];
  /**
   * 对话内业务卡片（HC-CARD-RECEIPT）。
   * 🔴 只有 AI 回复才有；值来自工具回执（结构性凭据）或模型手写的 wh-card 围栏。
   * 前端 MessageBubble 读这个字段渲染 <BizCardList>，只对 is_from_me 的 AI 消息生效。
   */
  bizCard?: {
    cards: Array<{
      tool: 'wh-card' | 'receipt';
      data: Record<string, unknown>;
      actions: Array<{ label: string; message: string }>;
    }>;
  };
}

export interface ChannelMount {
  channel_jid: string;
  channel_account_id?: string | null;
  channel_type: string;
  workspace_jid: string;
  session_id?: string | null;
  routing_mode: ChannelRoutingMode;
  reply_policy: 'source_only' | 'mirror';
  activation_mode:
    | 'auto'
    | 'always'
    | 'when_mentioned'
    | 'owner_mentioned'
    | 'disabled';
  audience_mode: AudienceMode;
  owner_im_id?: string | null;
  created_at: string;
  updated_at: string;
}

/** Provider-native topic/thread metadata used by workspace thread_map routing. */
export interface ChannelMessageMeta {
  provider?: string;
  chatType?: 'p2p' | 'group';
  mentionedBot?: boolean;
  nativeContextType?: 'thread';
  contextId?: string;
  threadId?: string;
  rootId?: string;
  parentId?: string;
  messageId?: string;
  text?: string;
  title?: string;
  channelContext?: ChannelTurnContext;
}

/** @deprecated Use ChannelMessageMeta. Kept for connector compatibility. */
export type FeishuMessageMeta = ChannelMessageMeta;

export interface RegisteredGroup {
  name: string;
  folder: string;
  added_at: string;
  /** Provider-hosted avatar URL for an external IM chat. */
  avatar_url?: string;
  containerConfig?: ContainerConfig;
  /** Invalid persisted JSON is retained as a runtime safety block, never ignored. */
  containerConfigError?: string;
  executionMode?: ExecutionMode; // 默认 'container'
  customCwd?: string; // 宿主机模式的自定义工作目录（绝对路径）
  initSourcePath?: string; // 容器模式下复制来源的宿主机绝对路径
  initGitUrl?: string; // 容器模式下 clone 来源的 Git URL
  created_by?: string;
  /** Channel account that owns this external chat. Null means legacy/default. */
  channel_account_id?: string;
  is_home?: boolean; // 用户主容器标记
  /** Direct-chat binding target: a specific workspace conversation session. */
  target_agent_id?: string;
  /**
   * Binding target stored as the canonical workspace JID.
   * Group chats own the workspace main context. Direct chats must not use
   * this slot — they bind through `target_agent_id` so they do not share
   * the workspace main channel-owner key with a group.
   */
  target_main_jid?: string;
  reply_policy?: 'source_only' | 'mirror'; // IM 绑定的回复策略
  require_mention?: boolean; // 群聊是否需要 @机器人 才响应（默认 false）
  activation_mode?:
    | 'auto'
    | 'always'
    | 'when_mentioned'
    | 'owner_mentioned'
    | 'disabled'; // 消息门控模式（默认 'auto'，兼容 require_mention）
  audience_mode?: AudienceMode; // 响应对象，与是否需要 @ 独立（默认 everyone）
  owner_im_id?: string; // audience_mode 为 owner_only 时，仅此 IM 标识符的发送者被响应
  /** Provenance for privileged owner workflows. Weak automatic/explicit claims
   * and credential-transfer quarantine cannot authorize Agent Builder. */
  owner_claim_source?:
    | 'explicit'
    | 'configured'
    | 'trusted_direct'
    | 'auto_feishu'
    | 'transfer_reset';
  sender_allowlist?: string[] | null; // null/undefined = 不限制，[] = 仅 owner 可触发（未 /claim 时无人可触发），[ids] = 白名单
  mcp_mode?: 'inherit' | 'custom'; // MCP 配置模式（默认 'inherit' 继承用户配置）
  selected_mcps?: string[] | null; // custom 模式下选中的 MCP server IDs
  conversation_source?: ConversationSource; // 工作区会话来源（默认 manual）
  conversation_nav_mode?: ConversationNavMode; // 工作区会话导航模式（默认 horizontal）
  binding_mode?: ImBindingMode; // IM 绑定模式（默认 single_context）
  native_context_type?: 'none' | 'thread'; // 渠道原生上下文能力（如飞书话题、Telegram Forum）
  feishu_chat_mode?: string; // 飞书群模式：group/topic/p2p 等
  feishu_group_message_type?: string; // 飞书群消息形式：chat/thread
}

export type ChannelProvider =
  | 'feishu'
  | 'telegram'
  | 'qq'
  | 'wechat'
  | 'wecom'
  | 'dingtalk'
  | 'discord'
  | 'whatsapp';

export type ChannelAuthMode = 'credentials' | 'bot_token' | 'qr_session';
export type ChannelAuthStatus =
  | 'draft'
  | 'awaiting_scan'
  | 'authorized'
  | 'revoked'
  | 'error';
export type ChannelTransportStatus =
  | 'disconnected'
  | 'connecting'
  | 'reconnecting'
  | 'connected'
  | 'error';

/** Public metadata only. Credentials live behind secret_ref and are never serialized. */
export interface ChannelAccount {
  id: string;
  owner_user_id: string;
  provider: ChannelProvider;
  name: string;
  secret_ref: string;
  enabled: boolean;
  is_default: boolean;
  /** Legacy singleton keeps unscoped JIDs so existing history/bindings survive. */
  is_legacy_default: boolean;
  /** How this provider authorizes an account. Derived at creation and immutable. */
  auth_mode: ChannelAuthMode;
  /** Authorization lifecycle; separate from the live transport connection. */
  auth_status: ChannelAuthStatus;
  /** Live socket/stream lifecycle. */
  transport_status: ChannelTransportStatus;
  /** @deprecated Compatibility projection of transport_status. */
  status:
    | 'disconnected'
    | 'connecting'
    | 'reconnecting'
    | 'connected'
    | 'error';
  default_agent_profile_id: string | null;
  default_workspace_jid: string | null;
  last_error: string | null;
  connected_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface ChannelAccountPublic extends Omit<
  ChannelAccount,
  'secret_ref' | 'default_agent_profile_id'
> {
  has_credentials: boolean;
  options?: {
    bypassProxy?: boolean;
    streamingMode?: 'card' | 'text' | 'edit' | 'off';
    phoneNumber?: string;
  };
}

export interface AgentProfile {
  id: string;
  owner_user_id: string;
  name: string;
  /** IDENTITY: concise role and public identity. */
  identity_prompt: string;
  /** SOUL: values, temperament, and durable judgment principles. */
  soul_prompt: string;
  /** AGENTS: operating rules, workflows, and collaboration behavior. */
  agents_prompt: string;
  /** TOOLS: tool-selection and tool-usage guidance. */
  tools_prompt: string;
  /** Append to or replace the Claude Code preset. Platform runtime instructions remain. */
  prompt_mode: AgentProfilePromptMode;
  /** @deprecated Compatibility alias for prompt_mode === 'append'. */
  include_claude_preset: boolean;
  avatar_emoji: string | null;
  avatar_color: string | null;
  avatar_url: string | null;
  /** Null means inherit the system default model configuration. */
  model_config_id: string | null;
  runtime_policy: AgentProfileRuntimePolicy;
  identity_hash: string;
  version: number;
  is_default: boolean;
  status: 'active' | 'archived';
  created_at: string;
  updated_at: string;
}

export type AgentProfilePromptMode = 'append' | 'replace';

export type AgentEffortLevel =
  | 'inherit'
  | 'low'
  | 'medium'
  | 'high'
  | 'xhigh'
  | 'max';

export interface AgentProfilePrompts {
  identity_prompt: string;
  soul_prompt: string;
  agents_prompt: string;
  tools_prompt: string;
  prompt_mode: AgentProfilePromptMode;
}

export interface AgentProfilePromptVersion extends AgentProfilePrompts {
  id: string;
  agent_profile_id: string;
  version: number;
  name: string;
  identity_hash: string;
  change_source: 'create' | 'update' | 'restore' | 'migration';
  restored_from_version: number | null;
  created_at: string;
}

/** Durable Workspace↔AgentProfile binding and its interaction contract. */
export interface WorkspaceAgentProfileBinding {
  group_folder: string;
  agent_profile_id: string;
  interaction_mode: InteractionMode;
  created_at: string;
  updated_at: string;
}

export interface AgentProfileRuntimePolicy {
  reasoning: {
    /** Inherit Provider customEnv first, then the SDK model-aware default. */
    effort: AgentEffortLevel;
  };
  context: {
    source: 'managed' | 'host_claude';
    auto_compact_window: number;
    auto_compact_percentage: number;
  };
  skills: {
    mode: 'inherit' | 'custom' | 'disabled';
    ids: string[];
    /**
     * Native host ~/.claude/skills selection. Missing is a legacy sentinel:
     * follow the effective context source (host_claude => inherit, otherwise
     * disabled). New profiles persist this field explicitly.
     */
    host?: {
      mode: 'inherit' | 'custom' | 'disabled';
      ids: string[];
    };
  };
  mcp: {
    mode: 'inherit' | 'custom' | 'disabled';
    ids: string[];
  };
}

export interface AgentBuilderDefinition extends AgentProfilePrompts {
  name: string;
  avatar_emoji: string | null;
  avatar_color: string | null;
  runtime_policy: AgentProfileRuntimePolicy;
}

export interface AgentBuilderDraft {
  id: string;
  owner_user_id: string;
  source_group: string;
  source_chat_jid: string;
  target_agent_profile_id: string | null;
  base_agent_version: number | null;
  revision: number;
  state: 'ready' | 'published' | 'discarded';
  definition: AgentBuilderDefinition;
  assumptions: string[];
  prepared_turn_id: string | null;
  confirmation_phrase: string;
  published_agent_profile_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface NewMessage {
  id: string;
  chat_jid: string;
  /** Host-assigned durable arrival order. Provider clocks never participate. */
  ingest_sequence?: number;
  source_jid?: string;
  sender: string;
  sender_name: string;
  content: string;
  timestamp: string;
  attachments?: string;
  token_usage?: string;
  /** Sanitized provider-native identifiers for this exact inbound turn. */
  channel_context?: ChannelTurnContext;
  /** Session-derived Claude Code Workflow snapshots for historical replay. */
  workflow_runs?: WorkflowRunSnapshot[];
  turn_id?: string | null;
  session_id?: string | null;
  sdk_message_uuid?: string | null;
  source_kind?: MessageSourceKind | null;
  finalization_reason?: MessageFinalizationReason | null;
  task_id?: string | null;
  delivery_mode?: FollowUpMode | null;
  delivery_status?: FollowUpStatus | null;
  delivery_run_id?: string | null;
  delivery_priority?: number | null;
  delivery_updated_at?: string | null;
}

export type FollowUpMode = 'queue' | 'steer';

export type FollowUpStatus =
  | 'queued'
  | 'promoting'
  | 'released'
  | 'cancelled'
  /** Forward material is visible but intentionally held for a companion note. */
  | 'awaiting_companion'
  /** Preserved in history, but already delivered through a linked physical input. */
  | 'subsumed';

export interface QueuedFollowUp {
  id: string;
  chat_jid: string;
  ingest_sequence?: number;
  source_jid?: string;
  sender: string;
  sender_name: string;
  content: string;
  timestamp: string;
  attachments?: string;
  channel_context?: ChannelTurnContext;
  delivery_mode: FollowUpMode;
  delivery_status: 'queued' | 'promoting';
  delivery_run_id?: string | null;
  delivery_priority: number;
}

export interface FollowUpTransition {
  id: string;
  delivery_status: 'released' | 'cancelled';
  delivery_run_id?: string | null;
  delivery_updated_at: string;
}

export interface FollowUpDisposition {
  disposition: 'started' | 'queued' | 'steered';
  runId?: string;
  position?: number;
}

export type FollowUpAction = 'steer' | 'cancel' | 'interrupt_and_run';

export interface FollowUpActionResult {
  ok: boolean;
  state?: 'steered' | 'cancelled' | 'interrupting' | 'queued';
  message: string;
  item?: QueuedFollowUp;
}

export type MessageSourceKind =
  | 'sdk_final'
  | 'sdk_send_message'
  | 'proactive_sdk_fallback'
  | 'input_rejection_warning'
  /**
   * Standalone notice that the primary model hit a model-scope wall and the
   * turn is being answered by the configured fallback model instead. Like
   * 'input_rejection_warning' it is an out-of-band notice, never the answer.
   */
  | 'provider_fallback_notice'
  | 'interrupt_partial'
  | 'overflow_partial'
  | 'compact_partial'
  | 'user_command'
  | 'scheduled_task_prompt'
  | 'scheduled_task_result'
  | 'legacy'
  | 'auto_continue'
  | 'truncation_continue';

export type MessageFinalizationReason =
  | 'completed'
  | 'delivery_uncertain'
  | 'interrupted'
  | 'error'
  | 'shutdown'
  | 'crash_recovery'
  | 'truncated';

export interface MessageAttachment {
  type: 'image';
  data: string; // base64 编码的图片数据
  mimeType?: string; // 如 'image/png'、'image/jpeg'
}

export interface MessageCursor {
  timestamp: string;
  id: string;
  /** Durable host ingest position. Missing only on legacy persisted cursors. */
  sequence?: number;
}

export interface ScheduledTask {
  id: string;
  group_folder: string;
  chat_jid: string;
  prompt: string;
  schedule_type: 'cron' | 'interval' | 'once';
  schedule_value: string;
  context_mode: 'group' | 'isolated';
  execution_type: 'agent' | 'script';
  script_command: string | null;
  execution_mode?: 'host' | 'container' | null;
  workspace_jid?: string | null;
  workspace_folder?: string | null;
  running_until?: string | null;
  runner_id?: string | null;
  next_run: string | null;
  last_run: string | null;
  last_result: string | null;
  status: 'active' | 'paused' | 'completed' | 'parsing';
  created_at: string;
  created_by?: string;
  notify_channels?: string[] | null;
  /**
   * Concrete delivery route captured when the task was created.
   *
   * `chat_jid` is workspace-level, so execution used to re-derive its target and
   * could fall back to another group in the same folder. This JID carries the
   * whole binding — provider, external chat, channel account and Feishu
   * thread/root — so a run either reaches the place it was scheduled from or
   * fails; it never silently picks somewhere else.
   */
  delivery_route_jid?: string | null;
  /** 【T04】运行位置：cloud=云端执行（默认）；device=在本机执行（离线延迟队列） */
  run_location?: 'cloud' | 'device';
  /** 【T04】补跑策略：last=只补最近一次（默认）；all=全部补跑 */
  catchup_policy?: 'last' | 'all';
  /** 任务时区（docs/201 §14）：cron 按此 IANA 时区解释。
   *  空串/未设置 = 沿用全局 TIMEZONE（存量任务行为不变）。 */
  timezone?: string | null;
  /** Optimistic-concurrency revision for edits made through REST/MCP/UI. */
  revision: number;
  updated_at: string;
  /** Soft deletion keeps task history queryable while removing future fires. */
  deleted_at: string | null;
}

export type TaskRunTrigger = 'scheduled' | 'manual' | 'backfill';

export type TaskRunStatus =
  | 'queued'
  | 'running'
  | 'retry_wait'
  | 'success'
  | 'failed'
  | 'cancelled'
  | 'missed'
  | 'delivered';

export type TaskRunNotificationStatus =
  | 'pending'
  | 'success'
  | 'partial_failed'
  | 'failed'
  | 'uncertain'
  | 'skipped';

export interface TaskRunNotificationSummary {
  attempted: number;
  succeeded: number;
  failed: number;
  failed_channels: string[];
  /** Subset of failed attempts whose provider acceptance is unknown. */
  uncertain?: number;
  uncertain_channels?: string[];
}

export interface TaskRunNotificationReceipt {
  status: Exclude<TaskRunNotificationStatus, 'pending'>;
  summary: TaskRunNotificationSummary;
  error?: string | null;
}

/**
 * Immutable, non-secret definition used by one occurrence. A queued/retried run
 * must never silently switch to a newer task definition.
 */
export interface TaskRunDefinitionSnapshot {
  prompt: string;
  group_folder: string;
  chat_jid: string;
  delivery_route_jid: string | null;
  context_mode: 'group' | 'isolated';
  execution_type: 'agent' | 'script';
  execution_mode: 'host' | 'container' | null;
  script_command: string | null;
  notify_channels: string[] | null;
  /**
   * Delivery contract frozen when a group-mode occurrence crosses the durable
   * workspace-prompt hand-off.  It is intentionally absent on historical and
   * isolated runs; consumers fall back to the workspace mode only for those
   * legacy rows.
   */
  interaction_mode?: InteractionMode;
}

/** Durable state for one scheduled/manual occurrence. */
export interface TaskRun {
  id: string;
  task_id: string;
  trigger_type: TaskRunTrigger;
  idempotency_key: string | null;
  scheduled_for: string;
  definition_revision: number;
  definition_snapshot: TaskRunDefinitionSnapshot;
  status: TaskRunStatus;
  attempt: number;
  available_at: string;
  lease_owner: string | null;
  lease_token: number;
  lease_expires_at: string | null;
  started_at: string | null;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
  duration_ms: number;
  result: string | null;
  error: string | null;
  notification_status: TaskRunNotificationStatus;
  notification_error: string | null;
  notification_summary: TaskRunNotificationSummary | null;
  notification_attempt: number;
  notification_available_at: string | null;
}

export interface ClaimedTaskRun extends TaskRun {
  status: 'running';
  lease_owner: string;
  lease_expires_at: string;
}

export interface TaskRunLog {
  id?: number;
  run_id?: string;
  task_id: string;
  run_at: string;
  duration_ms: number;
  /** `queued` means a group-mode prompt was delivered to the workspace queue;
   * it does not claim that the Agent has finished executing it. */
  status: 'running' | 'queued' | 'success' | 'error';
  result: string | null;
  error: string | null;
}

// --- Auth types ---

export type UserRole = 'admin' | 'member';
export type UserStatus = 'active' | 'disabled' | 'deleted';

export interface AuthUser {
  id: string;
  username: string;
  role: UserRole;
  status: 'active' | 'disabled' | 'deleted';
  display_name: string;
  permissions: Permission[];
  must_change_password: boolean;
  /** 【能力位】实时勾选（middleware/auth 注入；空数组=仅业务） */
  capabilities?: string[];
  /**
   * 【数据范围】self=仅自己负责的（业务岗隔离，默认）；all=全公司数据（职能岗）。
   * 见 src/orgs/data-scope.ts。
   */
  data_scope?: 'self' | 'all';
}

export type Permission =
  | 'manage_system_config'
  | 'manage_group_env'
  | 'manage_users'
  | 'manage_invites'
  | 'view_audit_log'
  | 'manage_billing';

export type PermissionTemplateKey =
  | 'admin_full'
  | 'member_basic'
  | 'ops_manager'
  | 'user_admin';

export interface User {
  id: string;
  username: string;
  password_hash: string;
  display_name: string;
  role: UserRole;
  status: UserStatus;
  permissions: Permission[];
  must_change_password: boolean;
  disable_reason: string | null;
  notes: string | null;
  avatar_emoji: string | null;
  avatar_color: string | null;
  avatar_url: string | null;
  ai_name: string | null;
  ai_avatar_emoji: string | null;
  ai_avatar_color: string | null;
  ai_avatar_url: string | null;
  /**
   * Per-user default for require_mention on auto-registered IM group chats.
   * When true, newly auto-registered Feishu/Telegram/etc groups start with
   * require_mention=1 (only @bot triggers a response). false preserves the
   * legacy default of responding to every owner-sent message in the group.
   * Existing groups are not retroactively changed.
   */
  default_require_mention: boolean;
  /** 本机执行确认三档（账号级偏好）：0=严格确认 1=按需确认 2=完全放开 */
  confirm_mode: number;
  created_at: string;
  updated_at: string;
  last_login_at: string | null;
  deleted_at: string | null;
  /** 多席位：归属组织（client_orgs.id 逻辑关联） */
  org_id?: string | null;
  /** 多席位：组织内角色（org_owner/member/org_manager） */
  org_role?: string | null;
  /** 【能力位】职能勾选 JSON 数组（trade/purchase/production/finance）；NULL=仅业务 */
  capabilities?: string | null;
  /** 【数据范围】self=仅自己（业务岗，默认）；all=全公司（职能岗）。见 data-scope.ts */
  data_scope?: 'self' | 'all';
}

export interface UserPublic {
  id: string;
  username: string;
  display_name: string;
  role: UserRole;
  status: UserStatus;
  permissions: Permission[];
  must_change_password: boolean;
  disable_reason: string | null;
  notes: string | null;
  avatar_emoji: string | null;
  avatar_color: string | null;
  avatar_url: string | null;
  ai_name: string | null;
  ai_avatar_emoji: string | null;
  ai_avatar_color: string | null;
  ai_avatar_url: string | null;
  default_require_mention: boolean;
  /** 本机执行确认三档（账号级偏好）：0=严格确认 1=按需确认 2=完全放开 */
  confirm_mode: number;
  created_at: string;
  last_login_at: string | null;
  last_active_at: string | null;
  deleted_at: string | null;
  /** 所属组织（客户账号才有；平台员工为空） */
  org_id?: string | null;
  org_role?: string | null;
  org_name?: string | null;
  org_plan?: OrgPlan | null;
  org_valid_to?: string | null;
  /** 【权限双模式】有效能力位（full 模式/管理角色/无组织 → 全 4 位） */
  capabilities?: string[];
  /** 【数据范围】self=仅自己（业务岗，默认）；all=全公司（职能岗）。见 data-scope.ts */
  data_scope?: 'self' | 'all';
}

export interface UserSession {
  id: string;
  user_id: string;
  ip_address: string | null;
  user_agent: string | null;
  created_at: string;
  expires_at: string;
  last_active_at: string;
}

export interface UserSessionWithUser extends UserSession {
  username: string;
  role: UserRole;
  status: UserStatus;
  display_name: string;
  permissions: Permission[];
  must_change_password: boolean;
  /** 【数据范围】self=仅自己（业务岗）/ all=全公司（职能岗） */
  data_scope?: 'self' | 'all';
}

export interface InviteCode {
  code: string;
  created_by: string;
  role: UserRole;
  permission_template: PermissionTemplateKey | null;
  permissions: Permission[];
  max_uses: number;
  used_count: number;
  expires_at: string | null;
  created_at: string;
  /** 多席位：成员邀请挂组织（注册入组 org_role='member'） */
  org_id?: string | null;
  /** 多席位：'free_trial' = 免费体验邀请（注册建单人 free 组织） */
  org_kind?: 'free_trial' | null;
}

export interface InviteCodeWithCreator extends InviteCode {
  creator_username: string;
}

export type AuthEventType =
  | 'login_success'
  | 'login_failed'
  | 'logout'
  | 'password_changed'
  | 'profile_updated'
  | 'user_created'
  | 'user_disabled'
  | 'user_enabled'
  | 'user_deleted'
  | 'user_restored'
  | 'user_updated'
  | 'role_changed'
  | 'session_revoked'
  | 'invite_created'
  | 'invite_deleted'
  | 'invite_used'
  | 'recovery_reset'
  | 'register_success'
  | 'system_settings_updated'
  | 'host_integration_updated'
  | 'device_paired'
  | 'device_task_created'
  | 'device_task_canceled'
  | 'device_detached'
  | 'device_updated'
  | 'device_staff_bound'
  | 'device_staff_unbound'
  | 'device_task_expired';

export interface AuthAuditLog {
  id: number;
  event_type: AuthEventType;
  username: string;
  actor_username: string | null;
  ip_address: string | null;
  user_agent: string | null;
  details: Record<string, unknown> | null;
  created_at: string;
}

// --- Sub-Agent types ---

export type AgentStatus = 'idle' | 'running' | 'completed' | 'error';
export type AgentKind = 'task' | 'conversation' | 'spawn';

export interface SubAgent {
  id: string;
  group_folder: string;
  chat_jid: string;
  name: string;
  prompt: string;
  status: AgentStatus;
  kind: AgentKind;
  created_by: string | null;
  created_at: string;
  completed_at: string | null;
  result_summary: string | null;
  last_im_jid: string | null;
  /** 发起 /spawn 命令的源会话 JID，用于完成后结果回注 */
  spawned_from_jid: string | null;
  source_kind?:
    | 'manual'
    | 'native_thread'
    | 'feishu_thread'
    | 'auto_im'
    | 'channel_direct'
    | 'room'
    | null;
  thread_id?: string | null;
  root_message_id?: string | null;
  title_source?:
    | 'manual'
    | 'native_root'
    | 'feishu_root'
    | 'auto'
    | 'auto_pending'
    | null;
  last_active_at?: string | null;
}

export interface ImContextBinding {
  source_jid: string;
  context_type: 'thread';
  context_id: string;
  workspace_jid: string;
  agent_id: string;
  root_message_id: string | null;
  title: string | null;
  last_active_at: string;
  created_at: string;
  updated_at: string;
}

export interface ActiveRunSnapshot {
  chatJid: string;
  runId: string;
  startedAt: string;
  // No 'queued': a queued message has no exact attempt identity yet, so it can
  // never receive a matching run_finished terminal. Queued chats travel in
  // `queuedChatJids` on the snapshot message instead.
  phase: 'preparing' | 'running';
  /**
   * docs/132 P1: server-owned held sub-state. Reconnect snapshots carry it so
   * the client can keep counting from the SERVER's heldAt instead of a local
   * timestamp that WS churn resets (the 14:33 empty-spinner bug). Absent means
   * the run is not held; `held` remains a child of `running`, never a terminal.
   */
  held?: {
    reason: HeldReason;
    heldAt: string;
    seq: number;
    pendingBgTasks?: number;
  };
}

/** docs/132 P1: why a run is temporarily holding its reply open. */
export type HeldReason = 'bg_tasks' | 'truncated';

export type RunFinishReason =
  | 'completed'
  | 'released'
  | 'runner_exit'
  | 'stopped'
  /** docs/132 P2: held run produced no continuation within the watchdog window. */
  | 'upstream_stalled';

// WebSocket message types
export type WsMessageOut =
  | {
      type: 'new_message';
      chatJid: string;
      message: NewMessage & { is_from_me: boolean };
      agentId?: string;
      source?: string;
    }
  | {
      type: 'message_deleted';
      /** Workspace JID used to route the event in the Web client. */
      chatJid: string;
      /** Exact composite-key chat_jid of the deleted SQLite row. */
      messageChatJid: string;
      messageId: string;
      agentId?: string;
    }
  | {
      type: 'agent_reply';
      chatJid: string;
      text: string;
      timestamp: string;
      agentId?: string;
    }
  | { type: 'typing'; chatJid: string; isTyping: boolean; agentId?: string }
  | {
      type: 'status_update';
      activeContainers: number;
      activeHostProcesses: number;
      activeTotal: number;
      queueLength: number;
    }
  | {
      type: 'stream_event';
      chatJid: string;
      event: StreamEvent;
      agentId?: string;
      /** Exact GroupQueue attempt that owns this stream event. */
      runId?: string;
    }
  | {
      type: 'agent_status';
      chatJid: string;
      agentId: string;
      status: AgentStatus;
      kind?: AgentKind;
      name: string;
      prompt: string;
      resultSummary?: string;
      titleGenerating?: boolean;
    }
  | {
      type: 'runner_state';
      chatJid: string;
      state: 'idle' | 'running';
    }
  | {
      type: 'run_started';
      chatJid: string;
      runId: string;
      startedAt: string;
      phase: 'preparing';
    }
  | {
      type: 'run_finished';
      chatJid: string;
      runId: string;
      finishedAt: string;
      reason: RunFinishReason;
    }
  | {
      /** docs/132 P1: run is alive but holding its reply (truncation/bg tasks). */
      type: 'run_held';
      chatJid: string;
      runId: string;
      heldAt: string;
      reason: HeldReason;
      pendingBgTasks?: number;
    }
  | {
      /** docs/132 P1: same run produced another held fragment; reset the client timer. */
      type: 'run_continued';
      chatJid: string;
      runId: string;
      continuedAt: string;
      seq: number;
      sourceKind?: string;
    }
  | {
      type: 'active_run_snapshot';
      runs: ActiveRunSnapshot[];
      /**
       * Chats whose message is enqueued behind a busy runner. They have no run
       * identity yet, so they cannot be `runs` entries — but the client still
       * has to show a wait state, otherwise a user who reloads mid-queue sees
       * an idle composer and sends the same message twice.
       */
      queuedChatJids: string[];
    }
  | {
      type: 'follow_up_update';
      chatJid: string;
      items: QueuedFollowUp[];
      agentId?: string;
      transition?: FollowUpTransition;
    }
  | {
      type: 'task_state';
      chatJid: string;
      taskId: string;
      status: 'running' | 'completed' | 'error';
      name: string;
      prompt: string;
      resultSummary?: string;
      kind?: AgentKind;
    }
  | { type: 'terminal_output'; chatJid: string; data: string }
  | { type: 'terminal_started'; chatJid: string }
  | { type: 'terminal_stopped'; chatJid: string; reason?: string }
  | { type: 'terminal_error'; chatJid: string; error: string }
  | { type: 'group_created'; jid: string; folder: string; name: string }
  | { type: 'docker_pull_log'; line: string }
  | { type: 'docker_pull_complete'; success: boolean; error?: string }
  | {
      type: 'whatsapp_status';
      userId: string;
      accountId?: string;
      status: 'connecting' | 'qr' | 'connected' | 'disconnected' | 'logged_out';
      qr?: string;
      qrDataUrl?: string;
      error?: string;
      meJid?: string;
      meName?: string;
    }
  | {
      type: 'channel_account_status';
      userId: string;
      accountId: string;
      transportStatus: ChannelTransportStatus;
      lastError?: string | null;
      connectedAt?: string | null;
      errorCode?: string;
      consecutiveFailures?: number;
      nextRetryMs?: number;
    }
  | {
      type: 'billing_update';
      userId: string;
      usage: BillingAccessResult;
    }
  | { type: 'ws_error'; error: string; chatJid?: string }
  | {
      type: 'stream_snapshot';
      chatJid: string;
      /** Exact GroupQueue attempt that owns this reconnect snapshot. */
      runId?: string;
      snapshot: {
        partialText: string;
        thinkingText?: string;
        activeTools: Array<{
          toolName: string;
          toolUseId: string;
          startTime: number;
          toolInputSummary?: string;
          parentToolUseId?: string | null;
        }>;
        recentEvents: Array<{
          id: string;
          timestamp: number;
          text: string;
          kind:
            | 'tool'
            | 'skill'
            | 'hook'
            | 'status'
            | 'task'
            | 'memory'
            | 'debug'
            | 'context'
            | 'permission';
        }>;
        traceEvents?: Array<{
          id: string;
          timestamp: number;
          kind:
            | 'tool'
            | 'skill'
            | 'hook'
            | 'status'
            | 'task'
            | 'memory'
            | 'debug'
            | 'context'
            | 'permission';
          scope?: StreamEvent['agentScope'];
          title: string;
          summary?: string;
          detail?: string;
          taskId?: string;
          toolUseId?: string;
          parentToolUseId?: string | null;
          displayLevel?: StreamEvent['displayLevel'];
        }>;
        taskStates?: Record<string, unknown>;
        contextAudit?: StreamEvent['contextAudit'];
        todos?: Array<{ id: string; content: string; status: string }>;
        systemStatus: string | null;
        isThinking?: boolean;
        activeHook?: { hookName: string; hookEvent: string } | null;
        turnId?: string;
      };
    };

export type WsMessageIn =
  | {
      type: 'send_message';
      chatJid: string;
      content: string;
      attachments?: MessageAttachment[];
      agentId?: string;
      followUpBehavior?: FollowUpMode;
    }
  | { type: 'terminal_start'; chatJid: string; cols: number; rows: number }
  | { type: 'terminal_input'; chatJid: string; data: string }
  | { type: 'terminal_resize'; chatJid: string; cols: number; rows: number }
  | { type: 'terminal_stop'; chatJid: string };

// --- Streaming event types (canonical source: shared/stream-event.ts) ---
export type { StreamEventType } from './stream-event.types.js';
export type { StreamEvent };

// --- Billing types ---

export interface BillingPlan {
  id: string;
  name: string;
  description: string | null;
  tier: number; // 0=免费, 10=基础, 20=专业, 30=企业
  monthly_cost_usd: number;
  monthly_token_quota: number | null; // null=无限
  monthly_cost_quota: number | null; // null=无限
  daily_cost_quota: number | null; // null=无限
  weekly_cost_quota: number | null; // null=无限
  daily_token_quota: number | null; // null=无限
  weekly_token_quota: number | null; // null=无限
  rate_multiplier: number; // 费用倍率，默认 1.0
  trial_days: number | null; // 试用天数
  sort_order: number; // 排序权重
  display_price: string | null; // 展示价格文本（如 "¥99/月"）
  highlight: boolean; // 推荐标记
  max_groups: number | null;
  max_concurrent_containers: number | null;
  max_im_channels: number | null;
  max_mcp_servers: number | null;
  max_storage_mb: number | null;
  allow_overage: boolean;
  features: string[]; // JSON 特性标签
  is_default: boolean;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface UserSubscription {
  id: string;
  user_id: string;
  plan_id: string;
  status: 'active' | 'expired' | 'cancelled';
  started_at: string;
  expires_at: string | null;
  cancelled_at: string | null;
  trial_ends_at: string | null;
  notes: string | null;
  auto_renew: boolean;
  created_at: string;
}

export interface UserBalance {
  user_id: string;
  balance_usd: number;
  total_deposited_usd: number;
  total_consumed_usd: number;
  updated_at: string;
}

export type BalanceTransactionType =
  | 'deposit'
  | 'deduction'
  | 'refund'
  | 'adjustment'
  | 'redeem';
export type BalanceTransactionSource =
  | 'admin_manual_recharge'
  | 'admin_manual_deduct'
  | 'usage_charge'
  | 'redeem_code'
  | 'migration_opening'
  | 'refund'
  | 'subscription_renewal'
  | 'system_adjustment';
export type BalanceOperatorType = 'system' | 'admin' | 'user';
export type BalanceReferenceType =
  | 'message'
  | 'usage_event'
  | 'task'
  | 'subscription'
  | 'redeem_code'
  | 'admin_adjust';

export interface BalanceTransaction {
  id: number;
  user_id: string;
  type: BalanceTransactionType;
  amount_usd: number; // 正=入账, 负=扣除
  balance_after: number;
  description: string | null;
  reference_type: BalanceReferenceType | null;
  reference_id: string | null;
  actor_id: string | null;
  source: BalanceTransactionSource;
  operator_type: BalanceOperatorType;
  notes: string | null;
  idempotency_key: string | null;
  created_at: string;
}

export interface MonthlyUsage {
  user_id: string;
  month: string; // YYYY-MM
  total_input_tokens: number;
  total_output_tokens: number;
  total_cost_usd: number;
  message_count: number;
  updated_at: string;
}

export type RedeemCodeType = 'balance' | 'subscription' | 'trial';

export interface RedeemCode {
  code: string;
  type: RedeemCodeType;
  value_usd: number | null;
  plan_id: string | null;
  duration_days: number | null;
  max_uses: number;
  used_count: number;
  expires_at: string | null;
  created_by: string;
  notes: string | null;
  batch_id: string | null;
  created_at: string;
}

export type BillingAuditEventType =
  | 'plan_created'
  | 'plan_updated'
  | 'plan_deleted'
  | 'subscription_assigned'
  | 'subscription_cancelled'
  | 'subscription_expired'
  | 'balance_adjusted'
  | 'manual_recharge'
  | 'manual_deduct'
  | 'balance_deducted'
  | 'code_created'
  | 'code_redeemed'
  | 'code_deleted'
  | 'wallet_blocked'
  | 'wallet_unblocked'
  | 'quota_exceeded'
  | 'billing_settings_updated'
  // 积分系统审计（事件名前缀 credit_）
  | 'credit_daily_cap_triggered'
  | 'credit_daily_cap_recovered'
  | 'credit_admin_adjust_up'
  | 'credit_admin_adjust_down'
  | 'credit_welcome_granted'
  | 'credit_batch_created'
  | 'credit_code_voided'
  | 'credit_code_redeemed'
  | 'credit_rate_config_updated'
  | 'credit_customer_status_changed'
  | 'credit_alert_handled'
  // 多席位组织审计（事件名前缀 org_，红线§8.10）
  | 'org_member_invited'
  | 'org_member_deactivated'
  | 'org_member_reactivated'
  | 'org_channel_reassigned'
  | 'org_crm_sharing_changed'
  | 'org_customs_unlocked'
  | 'org_customs_quota_denied'
  | 'org_free_daily_granted'
  | 'org_migration_report';

export interface BillingAuditLog {
  id: number;
  event_type: BillingAuditEventType;
  user_id: string;
  actor_id: string | null;
  details: Record<string, unknown> | null;
  created_at: string;
}

export interface DailyUsage {
  user_id: string;
  date: string; // YYYY-MM-DD
  total_input_tokens: number;
  total_output_tokens: number;
  total_cost_usd: number;
  message_count: number;
}

export interface QuotaWindowUsage {
  costUsed: number;
  costQuota: number | null;
  tokenUsed: number;
  tokenQuota: number | null;
}

export interface QuotaCheckResult {
  allowed: boolean;
  reason?: string;
  exceededWindow?: 'daily' | 'weekly' | 'monthly'; // 哪个窗口超限
  resetAt?: string; // 下次重置时间 ISO
  warningPercent?: number; // 当前用量百分比 (0-100+)
  usage?: QuotaWindowUsage & {
    daily?: QuotaWindowUsage;
    weekly?: QuotaWindowUsage;
  };
}

export type BillingBlockType =
  | 'insufficient_balance'
  | 'plan_inactive'
  | 'quota_exceeded'
  | 'resource_limit'
  | 'insufficient_credits'
  | 'daily_cap_exceeded'
  // 多席位（组织状态/席位月上限）
  | 'monthly_cap_exceeded'
  | 'org_read_only';

export interface BillingAccessResult {
  allowed: boolean;
  blockType?: BillingBlockType;
  reason?: string;
  balanceUsd: number;
  minBalanceUsd: number;
  balanceMissingUsd?: number;
  planId: string | null;
  planName: string | null;
  subscriptionStatus: 'active' | 'expired' | 'cancelled' | 'default' | null;
  warningPercent?: number;
  usage?: QuotaCheckResult['usage'];
  exceededWindow?: QuotaCheckResult['exceededWindow'];
  resetAt?: string;
}

// ==================== 积分系统类型（credit_*）====================

/** 费率配置（版本化；当前生效 = 最大 version）。 */
export interface CreditRateConfig {
  id: number;
  version: number;
  /** 高峰·输入未命中缓存 积分/百万tokens */
  peak_input_per_m: number;
  /** 高峰·输入命中缓存 */
  peak_input_cached_per_m: number;
  /** 高峰·输出 */
  peak_output_per_m: number;
  valley_input_per_m: number;
  valley_input_cached_per_m: number;
  valley_output_per_m: number;
  /** 高峰起（含），上海时区 [start, end) 为峰 */
  peak_start_hour: number;
  /** 高峰止（不含） */
  peak_end_hour: number;
  /** 单客户日上限（积分/自然日） */
  daily_cap_credits: number;
  /** 低余额告警线 */
  low_balance_threshold: number;
  /** 单任务输出上限 tokens；0=不限 */
  output_token_cap: number;
  effective_from: string;
  created_by: string | null;
  created_at: string;
}

/** 积分钱包（多席位：org 键 + granted_balance 分账记账）。 */
export interface CreditWallet {
  /** 单人组织兼容口径：多席位后钱包按 org_id 存储，此字段为归属用户的兼容别名 */
  user_id: string;
  /** 多席位：钱包归属组织（一组织一钱包） */
  org_id?: string;
  /** 积分余额（内部多小数，展示取 0.1；允许短暂为负=末笔扣穿） */
  balance: number;
  /** 赠送部分（随版本年度作废的唯一对象；先扣充值后扣赠送） */
  granted_balance?: number;
  total_granted: number;
  total_consumed: number;
  updated_at: string;
}

export type CreditTransactionType =
  | 'usage'
  | 'redeem'
  | 'admin_adjust'
  | 'grant'
  | 'expire';

/** 积分流水（usage 类型带 token 内部明细，客户 API 不返回）。 */
export interface CreditTransaction {
  id: number;
  /** usage 类型 = usage_event 的 eventId；其余类型 null */
  event_id: string | null;
  /** 双维度：user_id=消耗/操作人，org_id=记账组织 */
  org_id?: string | null;
  user_id: string;
  type: CreditTransactionType;
  /** 正=入账，负=扣减 */
  amount: number;
  balance_after: number;
  phase: 'peak' | 'valley' | null;
  input_tokens: number;
  cached_input_tokens: number;
  output_tokens: number;
  rate_version: number | null;
  /** JSON: {input,cachedInput,output} 单价快照 */
  rate_snapshot: string | null;
  credits_input: number;
  credits_cached_input: number;
  credits_output: number;
  /** 客户可见事由 */
  reason: string;
  reference_type: string | null;
  reference_id: string | null;
  /** admin_adjust 必填 */
  actor_id: string | null;
  created_at: string;
}

/** 定价输出。 */
export interface CreditBreakdown {
  phase: 'peak' | 'valley';
  creditsInput: number;
  creditsCachedInput: number;
  creditsOutput: number;
  totalCredits: number;
  rateVersion: number;
  rateSnapshot: Record<string, number>;
}

/** 积分闸门结果（多席位三段判定：组织状态→池余额→席位月上限）。 */
export interface CreditAccessResult {
  allowed: boolean;
  blockType?:
    | 'insufficient_credits'
    | 'daily_cap_exceeded'
    | 'monthly_cap_exceeded'
    | 'org_read_only';
  reason?: string;
  balance: number;
  todayUsed: number;
  dailyCap: number;
  /** 多席位扩展：本月个人用量（上海月键） */
  monthUsed?: number;
  /** 多席位扩展：席位月上限 */
  monthlyCap?: number;
}

/** 兑换码批次。 */
export interface CreditRedeemBatch {
  id: string;
  /** 单码面值（积分） */
  face_value: number;
  quantity: number;
  /** 批次备注（客户名，对账必填） */
  note: string;
  created_by: string;
  created_at: string;
}

export type CreditRedeemCodeStatus = 'unused' | 'used' | 'voided';

/** 兑换码（一码一用）。 */
export interface CreditRedeemCode {
  code: string;
  batch_id: string;
  face_value: number;
  status: CreditRedeemCodeStatus;
  expires_at: string;
  redeemed_by: string | null;
  redeemed_at: string | null;
  created_at: string;
}

/** 积分日汇总（日上限判定 + 报表；date 为上海自然日）。 */
export interface CreditDailyUsage {
  user_id: string;
  date: string;
  peak_credits: number;
  valley_credits: number;
  total_credits: number;
  request_count: number;
  updated_at: string;
}

/** 低余额告警跟进标记。 */
export interface CreditAlertHandled {
  user_id: string;
  handled_by: string;
  note: string | null;
  handled_at: string;
}

// ============================================================================
// 多席位体系（组织 + 席位 + 版本档位）类型
// ============================================================================

/** 版本档位（定版价格矩阵：免费/标准 ¥4,980/升级 ¥9,980/旗舰 ¥19,800 年费）。 */
export type OrgPlan = 'free' | 'standard' | 'upgrade' | 'flagship';

/** 组织内角色（与平台 UserRole 严格分层，不进 Permission 枚举）。 */
export type OrgRole = 'org_owner' | 'member' | 'org_manager';

/** 组织状态机：active →(到期)→ read_only →(+90天)→ disabled；续费即恢复 active。 */
export type OrgStatus = 'active' | 'read_only' | 'disabled';

/** 客户组织（售卖与记账单元；一组织一积分钱包）。 */
export interface ClientOrg {
  id: string;
  name: string;
  /** 组织管理员 = 客户主账号（1 个） */
  owner_user_id: string;
  plan: OrgPlan;
  /** 增购席位 0~3（旗舰 5+3=8 封顶） */
  extra_seats: number;
  valid_from: string | null;
  /** NULL = 不过期（存量待补录 / 免费版） */
  valid_to: string | null;
  status: OrgStatus;
  status_changed_at: string | null;
  /** 组织级 CRM 共享策略开关（默认开） */
  crm_sharing_enabled: number;
  /** 赠送积分覆盖到（null = 无赠送窗口）：开户日 + N 个月，到期未用完作废 */
  gift_covered_until?: string | null;
  /** 已计入赠送额度的席位数（加席补发基准，防重复发放） */
  gift_seats_basis?: number;
  /** 【权限双模式】full=满权限原模式（默认） caps=能力位细分管控 */
  permission_mode?: 'full' | 'caps';
  created_at: string;
  updated_at: string;
}

/** 组织 resolveUserOrg 输出（org 口径唯一来源 org-context.ts）。 */
export interface UserOrgContext {
  org_id: string;
  org_role: OrgRole | null;
  plan: OrgPlan;
  status: OrgStatus;
  /** 当前 active 席位数（含主账号） */
  seats: number;
  valid_to: string | null;
  /** 【权限双模式】随 org 上下文带出（与 org 缓存同生命周期） */
  permission_mode: 'full' | 'caps';
}

/** 版本矩阵常量（org-context.ts PLAN_MATRIX 的单档结构）。 */
export interface OrgPlanLimits {
  baseSeats: number;
  monthlySeatCap: number;
  oneTimeGrant: number;
  dailyGrant: number;
  customsMonthlyQuota: number;
  crmCustomerLimit: number;
  allowedChannels: string[];
}

/** 组织版本操作留痕（开通/变更/续费/增购/状态流转）。 */
export interface OrgPlanEvent {
  id: number;
  org_id: string;
  action:
    | 'open'
    | 'change_plan'
    | 'renew'
    | 'set_extra_seats'
    | 'status_change'
    | 'manual_edit';
  before_plan: string | null;
  after_plan: string | null;
  before_valid_to: string | null;
  after_valid_to: string | null;
  note: string | null;
  created_by: string;
  created_at: string;
}

/** 席位月度用量（闸门判定键 org_id+user_id+月份，上海时区）。 */
export interface CreditMonthlyUsage {
  org_id: string;
  user_id: string;
  month: string;
  credits_used: number;
  request_count: number;
  updated_at: string;
}

/** 海关解锁去重账本（org+buyer 主键；月度计数=当月新解锁数）。 */
export interface CustomsUnlock {
  org_id: string;
  buyer_id: string;
  month: string;
  unlocked_by: string;
  created_at: string;
}

// ===== 端云分工（edge）T01：恢复码/票据/本地计数 =====

/** 恢复申请（成员提交 → org_owner 审批签发凭证）。 */
export interface RecoveryRequest {
  id: string;
  org_id: string;
  user_id: string;
  device_id: string;
  device_name: string | null;
  status: 'pending' | 'issued' | 'used' | 'expired' | 'cancelled';
  note: string | null;
  created_at: string;
  updated_at: string;
}

/** 恢复凭证（一次性；D4：默认 30 分钟、云端可配置、同申请可重签即时失效旧凭证）。 */
export interface RecoveryTicket {
  id: string;
  org_id: string;
  target_user_id: string;
  device_id: string;
  request_id: string | null;
  expires_at: string;
  used_at: string | null;
  revoked_at: string | null;
  issued_by: string;
  created_at: string;
}

/** 恢复审计（永久留痕；成员可查本人被恢复记录）。 */
export interface RecoveryAudit {
  id: number;
  org_id: string;
  user_id: string;
  device_id: string;
  recovery_code_rv: number;
  result: 'success' | 'wrong_code' | 'ticket_invalid';
  created_at: string;
}

/** 组织开关（edge）：脱敏 / 纯本地聊天（org_owner 域读写，客户端只读缓存）。 */
export interface EdgeSwitches {
  masking_enabled: number;
  pure_local_chat: number;
  recovery_code_rv: number;
}

/** Q1 本地计数心跳（无明细，只聚合数字）。 */
export interface LocalCountReport {
  org_id: string;
  user_id: string;
  date_key: string;
  local_private_count: number;
}
