/**
 * Telegram Bot API 适配器（T16③；零审核即开即用）。
 *
 *   前置：@BotFather 建 Bot 拿 token（存 social_accounts.token）；
 *   Bot 拉进目标频道授发帖权限；账号 handle = 频道 username（@mychannel）。
 *   sendMessage 发文本；图片走 photo URL（可选 extra.image_url）。
 */

import type { SocialAdapter, SocialPublishResult, SocialVerifyResult } from './types.js';

async function botCall(token: string, method: string, body: Record<string, unknown>): Promise<{
  ok: boolean;
  result?: unknown;
  error?: string;
  authFailed?: boolean;
}> {
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
    const data = (await res.json()) as { ok: boolean; result?: unknown; description?: string };
    if (!res.ok || !data.ok) {
      const desc = data.description ?? `HTTP ${res.status}`;
      return {
        ok: false,
        error: desc,
        authFailed: /401|unauthorized|token/i.test(desc),
      };
    }
    return { ok: true, result: data.result };
  } catch (err) {
    return { ok: false, error: `网络异常：${(err as Error).message}` };
  }
}

export const telegramAdapter: SocialAdapter = {
  key: 'telegram',

  async verify(account): Promise<SocialVerifyResult> {
    if (!account.token) return { ok: false, error: '尚未配置 Bot Token（@BotFather 获取）' };
    const me = await botCall(account.token, 'getMe', {});
    if (!me.ok) return { ok: false, error: me.error, authFailed: me.authFailed };
    const bot = me.result as { username?: string };
    return { ok: true, name: `@${bot.username ?? 'bot'}` };
  },

  async publish(account, content): Promise<SocialPublishResult> {
    if (!account.token) return { ok: false, error: '账号未配置 Bot Token', authFailed: true };
    const channel = (account.handle ?? '').trim();
    if (!channel) return { ok: false, error: '账号未填频道 username（如 @mychannel）' };

    const imageUrl = String(account.extra.image_url ?? '').trim();
    const method = imageUrl ? 'sendPhoto' : 'sendMessage';
    const body: Record<string, unknown> = imageUrl
      ? {
          chat_id: channel,
          photo: imageUrl,
          caption: content.slice(0, 1024), // sendPhoto caption 上限 1024
          parse_mode: 'HTML',
        }
      : {
          chat_id: channel,
          text: content.slice(0, 4096),
          parse_mode: 'HTML',
          disable_web_page_preview: false,
        };
    const sent = await botCall(account.token, method, body);
    if (!sent.ok) {
      return {
        ok: false,
        error: `Telegram 发送失败：${sent.error}`,
        authFailed: sent.authFailed,
      };
    }
    const result = sent.result as { message_id?: number };
    return {
      ok: true,
      postId: result.message_id ? String(result.message_id) : undefined,
      // Telegram 频道帖子无固定公开 URL 结构（私有频道不可枚举）——不回 postUrl
    };
  },
};
