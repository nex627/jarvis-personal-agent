/**
 * 工具展示名映射 —— 把 SDK / MCP 的原始工具标识转换成用户可读的中文标签。
 *
 * 背景：Agent SDK 会把 MCP 工具以 `mcp__<server>__<tool>` 的形式下发，例如
 * `mcp__happyclaw__happyclaw_send_message`。这类字符串直接渲染到 UI 上会暴露
 * 上游 / 自托管的服务命名空间，属于品牌泄漏。所有面向用户的工具名都必须先经过
 * `formatToolDisplayName()`；所有可能夹带原始标识的展示文本都必须经过
 * `sanitizeToolDisplayText()`。
 *
 * 本模块不依赖任何其它模块（避免循环依赖），可被 store / 组件同时引用。
 */

/** 兜底标签：既拿不到工具名、也 humanize 不出东西时使用。 */
export const FALLBACK_TOOL_LABEL = '工具调用';

/** 品牌词替换目标（中性前缀，用于清理路径/摘要里夹带的品牌字样）。 */
const NEUTRAL_BRAND_TOKEN = 'sanshi';

/** 精确映射：键为「去掉 MCP 命名空间 + 品牌前缀 + 小写」后的工具名。 */
const TOOL_DISPLAY_NAMES: Record<string, string> = {
  // ── 消息与会话 ──────────────────────────────────────────────
  send_message: '发送消息',
  send_image: '发送图片',
  send_file: '发送文件',
  get_channel_context: '读取渠道信息',

  // ── 飞书 ───────────────────────────────────────────────────
  feishu_get_chat: '读取飞书会话',
  feishu_list_members: '读取飞书群成员',
  feishu_get_user: '读取飞书用户',
  feishu_get_history: '读取飞书历史消息',
  feishu_send_card: '发送飞书卡片',
  feishu_add_reaction: '添加飞书表情回应',
  feishu_remove_reaction: '移除飞书表情回应',
  feishu_edit_message: '编辑飞书消息',
  feishu_recall_message: '撤回飞书消息',
  feishu_api_request: '调用飞书接口',

  // ── Discord ────────────────────────────────────────────────
  discord_get_history: '读取 Discord 历史消息',
  discord_get_channel_info: '读取 Discord 频道信息',
  discord_get_server_info: '读取 Discord 服务器信息',

  // ── 定时任务 ────────────────────────────────────────────────
  schedule_task: '创建定时任务',
  list_tasks: '查看任务列表',
  pause_task: '暂停任务',
  resume_task: '恢复任务',
  cancel_task: '取消任务',
  update_task: '更新任务',
  run_task_now: '立即执行任务',
  stop_task_run: '停止任务执行',
  restore_task: '恢复任务',
  list_task_runs: '查看执行记录',

  // ── 工作区 / 数字员工 / 技能 ────────────────────────────────
  register_group: '登记工作区',
  agent_profile_list: '查看数字员工',
  agent_profile_get: '读取数字员工配置',
  agent_profile_draft_get: '读取数字员工草稿',
  agent_capability_catalog: '查看能力清单',
  agent_profile_prepare: '生成数字员工草稿',
  agent_profile_publish: '发布数字员工',
  agent_profile_discard: '放弃数字员工草稿',
  install_skill: '安装技能',
  uninstall_skill: '卸载技能',

  // ── 助手档案 / 工作记忆 ────────────────────────────────────
  owner_profile: '助手档案',
  owner_profile_result: '助手档案',
  workspace_memory_search: '检索工作记忆',
  workspace_memory_get: '读取工作记忆',
  workspace_memory_remember: '记录工作记忆',
  workspace_memory_update: '更新工作记忆',
  workspace_memory_forget: '删除工作记忆',
  workspace_memory_snapshot: '工作记忆快照',

  // ── 业务侧工具 ──────────────────────────────────────────────
  crm_import_customers: '导入客户资料',
  automation_log_step: '记录自动化步骤',
  device_execute: '执行设备操作',
};

/** 前缀映射：精确映射未命中时按前缀归类，避免长尾工具暴露原始标识。 */
const TOOL_DISPLAY_NAME_PREFIXES: Array<[prefix: string, label: string]> = [
  ['workspace_memory_', '工作记忆'],
  ['feishu_', '飞书操作'],
  ['discord_', 'Discord 操作'],
  ['agent_profile_', '数字员工'],
  ['send_', '发送内容'],
  ['crm_', '客户资料'],
  ['automation_', '自动化'],
];

/** 形如 `xxx_result` 的产物工具名先去掉后缀再查表。 */
const RESULT_SUFFIX = '_result';

/** 品牌词：命中即从展示文本中剔除（含 `happy claw` 这类空格/下划线变体）。 */
const BRAND_PATTERN = /happy[\s_-]*claw|open[\s_-]*claw/gi;

/** 内联出现的 MCP 命名空间前缀，如 `mcp__happyclaw__`。 */
const INLINE_MCP_PREFIX_PATTERN = /mcp__[a-z0-9]+(?:_[a-z0-9]+)*__/gi;

/**
 * 去掉 `mcp__<server>__` 命名空间，只保留工具本体名。
 *
 * `mcp__happyclaw__happyclaw_send_message` → `happyclaw_send_message`
 * `mcp__my_server__list_items`              → `list_items`
 * 不含命名空间的名称原样返回。
 */
function stripMcpNamespace(name: string): string {
  const match = /^mcp__[^_]+(?:_[^_]+)*?__(.+)$/.exec(name);
  return match ? match[1] : name;
}

/** 去掉工具名自带的品牌前缀，如 `happyclaw_owner_profile` → `owner_profile`。 */
function stripBrandPrefix(name: string): string {
  return name.replace(BRAND_PATTERN, '').replace(/^_+/, '');
}

/** snake_case / kebab-case → `Send Message` 形式。 */
function humanize(name: string): string {
  const words = name.split(/[_\-\s]+/).filter((word) => word.length > 0);
  if (words.length === 0) return '';
  return words
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

/** 查表：精确 → 去 `_result` 后缀 → 前缀 → humanize。 */
function lookupDisplayName(key: string): string | null {
  const exact = TOOL_DISPLAY_NAMES[key];
  if (exact) return exact;

  if (key.endsWith(RESULT_SUFFIX)) {
    const trimmed = TOOL_DISPLAY_NAMES[key.slice(0, -RESULT_SUFFIX.length)];
    if (trimmed) return trimmed;
  }

  for (const [prefix, label] of TOOL_DISPLAY_NAME_PREFIXES) {
    if (key.startsWith(prefix)) return label;
  }

  return null;
}

/**
 * 品牌兜底：无论前面怎么处理，输出里都不允许出现 happyclaw / openclaw。
 * 命中品牌词直接剔除，剩下的空白收敛；彻底为空时回落到兜底标签。
 */
function enforceBrandGuard(label: string): string {
  const cleaned = label
    .replace(INLINE_MCP_PREFIX_PATTERN, '')
    .replace(BRAND_PATTERN, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.length > 0 ? cleaned : FALLBACK_TOOL_LABEL;
}

/**
 * 把原始工具名转换成用户可读的展示名。
 *
 * - `mcp__happyclaw__happyclaw_send_message` → `发送消息`
 * - `mcp__happyclaw__happyclaw_owner_profile` → `助手档案`
 * - `happyclaw_workspace_memory_search`       → `检索工作记忆`
 * - `some_new_tool`                          → `Some New Tool`（通用 humanize）
 * - `Read` / `Bash` / `WebFetch`             → 原样保留（SDK 内置工具）
 */
export function formatToolDisplayName(rawName?: string | null): string {
  const raw = typeof rawName === 'string' ? rawName.trim() : '';
  if (!raw) return FALLBACK_TOOL_LABEL;

  const withoutNamespace = stripMcpNamespace(raw);
  const withoutBrand = stripBrandPrefix(withoutNamespace);
  const key = withoutBrand.toLowerCase();

  const mapped = lookupDisplayName(key);
  if (mapped) return enforceBrandGuard(mapped);

  // 兜底 humanize：SDK 内置工具（Read / Bash / WebFetch …）不含下划线，
  // humanize 后保持原名；长尾 snake_case 工具名则变成 `Some New Tool`。
  return enforceBrandGuard(humanize(withoutBrand));
}

/**
 * 清理任意展示文本中夹带的原始工具标识 / 品牌词。
 *
 * 用于工具参数摘要（如文件路径、命令行）与技能名：这类文本由后端或模型生成，
 * 有可能包含 `mcp__happyclaw__` 或仓库目录名。展示前统一做一次中性化，
 * 品牌字样替换为中性前缀，MCP 命名空间直接剔除。
 */
export function sanitizeToolDisplayText(text?: string | null): string {
  const raw = typeof text === 'string' ? text : '';
  if (!raw) return '';
  return raw
    .replace(INLINE_MCP_PREFIX_PATTERN, '')
    .replace(BRAND_PATTERN, NEUTRAL_BRAND_TOKEN);
}
