/**
 * Lightweight Claude Agent SDK wrapper for simple text-in → text-out queries.
 * Replaces all `claude --print` CLI calls so authentication uses the
 * provider configured in the settings page (ANTHROPIC_API_KEY / OAuth / Base URL).
 */

import { query, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import {
  buildClaudeEnvLines,
  clearInheritedClaudeProviderEnv,
  getClaudeProviderConfig,
} from './runtime-config.js';
import { logger } from './logger.js';

/** 随 prompt 一起送去的图片（base64，不含 data: 前缀）。 */
export interface SdkQueryImage {
  data: string;
  /** image/png、image/jpeg、image/gif、image/webp */
  mimeType: string;
}

/**
 * 把「几张图 + 一段文字」包成 SDK 的流式输入。
 *
 * sdkQuery 的 prompt 除了 string 还接受 AsyncIterable<SDKUserMessage>，后者才
 * 能带 content block——这是文本-only 的封装里唯一能送图进去的口子。
 * 图片排在文字前面：Anthropic 建议的顺序，模型看图时对上下文定位更准。
 */
function buildImagePrompt(
  prompt: string,
  images: SdkQueryImage[],
): AsyncIterable<SDKUserMessage> {
  const content = [
    ...images.map((img) => ({
      type: 'image' as const,
      source: {
        type: 'base64' as const,
        media_type: img.mimeType,
        data: img.data,
      },
    })),
    { type: 'text' as const, text: prompt },
  ];
  // SDK 的 SDKUserMessage 还带 session_id / uuid 等可选字段，这里只提供必需的三项，
  // 其余交给 SDK 自己补，故用断言而不是硬凑一个可能过时的完整对象。
  const message = {
    type: 'user',
    message: { role: 'user', content },
    parent_tool_use_id: null,
  } as unknown as SDKUserMessage;
  return (async function* generate() {
    yield message;
  })();
}

/**
 * Send a prompt to Claude and return the plain-text response.
 * Uses the provider configured in the web settings (not a separate CLI install).
 *
 * @param prompt  The user prompt text
 * @param opts.model   Override model (defaults to provider config)
 * @param opts.timeout Timeout in ms (default 60 000)
 * @param opts.system  Optional system prompt (bot 群聊的人设/编排指令依赖它)
 * @param opts.claudeConfigDir Optional CLAUDE_CONFIG_DIR override for the child process
 * @param opts.images 随 prompt 一起送去的图片（多模态）。给了就切到流式输入模式。
 * @returns The assistant's text response, or null on failure
 */
export async function sdkQuery(
  prompt: string,
  opts?: {
    model?: string;
    timeout?: number;
    system?: string;
    claudeConfigDir?: string;
    images?: SdkQueryImage[];
  },
): Promise<string | null> {
  const timeout = opts?.timeout ?? 60_000;

  // 构造隔离的 env 副本传给 SDK（options.env 是子进程 env 的权威来源）。
  // 不再突变全局 process.env、也无需 mutex 串行化，因此多个 sdkQuery（/recall、
  // 自动标题、bug 上报、task 解析等）可并发执行、凭据互不串扰。
  const config = getClaudeProviderConfig();
  const envLines = buildClaudeEnvLines(config);
  const env: Record<string, string | undefined> = { ...process.env };
  clearInheritedClaudeProviderEnv(env);
  for (const line of envLines) {
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    env[line.slice(0, eq)] = line.slice(eq + 1);
  }
  if (opts?.claudeConfigDir) env.CLAUDE_CONFIG_DIR = opts.claudeConfigDir;

  const abortController = new AbortController();
  const timer = setTimeout(() => abortController.abort(), timeout);

  try {
    const model = opts?.model || config.anthropicModel || undefined;

    let result = '';
    const images = opts?.images ?? [];
    const conversation = query({
      prompt: images.length > 0 ? buildImagePrompt(prompt, images) : prompt,
      options: {
        ...(model && { model }),
        ...(opts?.system && { systemPrompt: opts.system }),
        env,
        maxTurns: 2,
        // sdkQuery is intentionally text-only. allowedTools controls permission
        // prompts, not tool visibility, so isolate both tools and settings/skills.
        tools: [],
        skills: [],
        settingSources: [],
        allowedTools: [],
        permissionMode: 'bypassPermissions' as const,
        allowDangerouslySkipPermissions: true,
        abortController,
      },
    });

    for await (const event of conversation) {
      if (event.type === 'result' && event.subtype === 'success') {
        result = event.result;
      }
    }

    return result.trim() || null;
  } catch (err) {
    logger.warn(
      { err: (err as Error).message?.slice(0, 200) },
      'sdkQuery failed',
    );
    return null;
  } finally {
    clearTimeout(timer);
  }
}
