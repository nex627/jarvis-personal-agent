/**
 * Pinterest API v5 适配器（T16③；全矩阵最容易——审核快端点简单）。
 *
 *   前置：Pinterest 开发者 App（PINTEREST_CLIENT_ID/SECRET 走部署 env）；
 *   发 Pin 必须指定 board（账号 extra.board_id，表单填）与图片公网 URL
 *   （extra.image_url 或帖内首图）。
 */

import type { SocialAdapter, SocialPublishResult, SocialVerifyResult } from './types.js';

const API_BASE = 'https://api.pinterest.com/v5';

async function userinfo(token: string): Promise<SocialVerifyResult> {
  try {
    const res = await fetch(`${API_BASE}/user_account`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 401) return { ok: false, error: 'Pinterest 令牌无效或已过期', authFailed: true };
    if (!res.ok) return { ok: false, error: `Pinterest 响应异常（HTTP ${res.status}）` };
    const body = (await res.json()) as { username?: string; profile_image?: string };
    return { ok: true, name: body.username, avatarUrl: body.profile_image };
  } catch (err) {
    return { ok: false, error: `网络异常：${(err as Error).message}` };
  }
}

export const pinterestAdapter: SocialAdapter = {
  key: 'pinterest',

  async verify(account): Promise<SocialVerifyResult> {
    if (!account.token) return { ok: false, error: '尚未配置 Pinterest Token' };
    return userinfo(account.token);
  },

  async publish(account, content): Promise<SocialPublishResult> {
    if (!account.token) return { ok: false, error: '账号未配置 Pinterest Token', authFailed: true };
    const boardId = String(account.extra.board_id ?? '').trim();
    const imageUrl = String(account.extra.image_url ?? '').trim();
    if (!boardId) return { ok: false, error: '账号未配置看板（board）——Pinterest 发 Pin 必填' };
    if (!imageUrl) return { ok: false, error: 'Pinterest 发 Pin 必须图片公网 URL（在帖上配 image_url）' };

    const title = content.split('\n')[0]?.slice(0, 100) ?? 'Pin';
    const description = content.slice(0, 480);
    try {
      const res = await fetch(`${API_BASE}/pins`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${account.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          board_id: boardId,
          title,
          description,
          media_source: {
            source_type: 'image_url',
            url: imageUrl,
          },
        }),
        signal: AbortSignal.timeout(30_000),
      });
      if (res.status === 401) return { ok: false, error: 'Pinterest 令牌过期', authFailed: true };
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        return { ok: false, error: `Pinterest 发 Pin 失败（HTTP ${res.status}）${text.slice(0, 160)}` };
      }
      const body = (await res.json()) as { id?: string };
      return {
        ok: true,
        postId: body.id,
        postUrl: body.id ? `https://www.pinterest.com/pin/${body.id}/` : undefined,
      };
    } catch (err) {
      return { ok: false, error: `网络异常：${(err as Error).message}` };
    }
  },
};
