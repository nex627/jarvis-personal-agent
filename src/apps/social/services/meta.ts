/**
 * Meta 系适配器（T16⑤）：Facebook Page + Instagram。
 *
 *   前置：Meta App Review 通过（pages_manage_posts / instagram_content_publish）+
 *   商业验证——**由客户自行申请**（账号管理板块 B 有官方链接与分步）；
 *   未过审账号 connect 后标记 pending_review（worker 队列跳过并提示）。
 *
 *   FB：POST /{page-id}/feed（Page Access Token）。
 *   IG：两步——POST /{ig-user-id}/media（image_url 公网必须）→
 *       POST /{ig-user-id}/media_publish（container_id）。
 *       图片公网 URL 要求在 UI 前置说明（IG 不能直传二进制，仅 JPEG）。
 *
 *   部署 env：FACEBOOK_CLIENT_ID / FACEBOOK_CLIENT_SECRET（FB/IG 共用 App）。
 */

import type { SocialAdapter, SocialPublishAccount, SocialPublishResult, SocialVerifyResult } from './types.js';

const GRAPH = 'https://graph.facebook.com/v21.0';

async function graphGet(token: string, path: string, params: Record<string, string> = {}): Promise<{
  ok: boolean;
  data?: unknown;
  error?: string;
  authFailed?: boolean;
}> {
  try {
    const url = new URL(`${GRAPH}${path}`);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(20_000),
    });
    const body = (await res.json().catch(() => ({}))) as {
      error?: { message?: string; code?: number };
    };
    if (!res.ok) {
      const message = body.error?.message ?? `HTTP ${res.status}`;
      return {
        ok: false,
        error: message,
        authFailed: res.status === 401 || body.error?.code === 190,
      };
    }
    return { ok: true, data: body };
  } catch (err) {
    return { ok: false, error: `网络异常：${(err as Error).message}` };
  }
}

async function graphPost(token: string, path: string, body: Record<string, unknown>): Promise<{
  ok: boolean;
  data?: { id?: string };
  error?: string;
  authFailed?: boolean;
  code?: number;
}> {
  try {
    const res = await fetch(`${GRAPH}${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    const json = (await res.json().catch(() => ({}))) as {
      id?: string;
      error?: { message?: string; code?: number };
    };
    if (!res.ok) {
      return {
        ok: false,
        error: json.error?.message ?? `HTTP ${res.status}`,
        authFailed: res.status === 401 || json.error?.code === 190,
        code: json.error?.code,
      };
    }
    return { ok: true, data: json };
  } catch (err) {
    return { ok: false, error: `网络异常：${(err as Error).message}` };
  }
}

/** 账号是否已过审（extra.app_review_passed=1 由 OAuth 回调后用户在表单勾选/系统检测） */
function reviewPassed(account: SocialPublishAccount): boolean {
  return Number(account.extra.app_review_passed ?? 0) === 1;
}

export const facebookAdapter: SocialAdapter = {
  key: 'facebook',

  async verify(account): Promise<SocialVerifyResult> {
    if (!account.token) return { ok: false, error: '尚未配置 Page Access Token' };
    const me = await graphGet(account.token, '/me', { fields: 'name,picture' });
    if (!me.ok) return { ok: false, error: me.error, authFailed: me.authFailed };
    const data = me.data as { name?: string; picture?: { data?: { url?: string } } };
    return { ok: true, name: data.name, avatarUrl: data.picture?.data?.url };
  },

  async publish(account, content): Promise<SocialPublishResult> {
    if (!account.token) return { ok: false, error: '账号未配置 Page Access Token', authFailed: true };
    if (!reviewPassed(account)) {
      return {
        ok: false,
        pendingReview: true,
        error: 'Meta App Review 未通过：帖子已转待手动发布，过审后自动恢复 API 发布',
      };
    }
    const pageId = String(account.extra.page_id ?? account.handle ?? '').trim();
    if (!pageId) return { ok: false, error: '账号未填 Page ID' };
    const imageUrl = String(account.extra.image_url ?? '').trim();
    const result = imageUrl
      ? await graphPost(account.token, `/${pageId}/photos`, {
          url: imageUrl,
          caption: content.slice(0, 5000),
        })
      : await graphPost(account.token, `/${pageId}/feed`, { message: content.slice(0, 5000) });
    if (!result.ok) {
      return { ok: false, error: result.error, authFailed: result.authFailed };
    }
    return {
      ok: true,
      postId: result.data?.id,
      postUrl: result.data?.id ? `https://www.facebook.com/${result.data.id}` : undefined,
    };
  },
};

export const instagramAdapter: SocialAdapter = {
  key: 'instagram',

  async verify(account): Promise<SocialVerifyResult> {
    if (!account.token) return { ok: false, error: '尚未配置 Instagram Token' };
    const igUserId = String(account.extra.ig_user_id ?? '').trim();
    if (!igUserId) return { ok: false, error: '账号未填 IG Business User ID' };
    const me = await graphGet(account.token, `/${igUserId}`, { fields: 'username,profile_picture_url' });
    if (!me.ok) return { ok: false, error: me.error, authFailed: me.authFailed };
    const data = me.data as { username?: string; profile_picture_url?: string };
    return { ok: true, name: data.username ? `@${data.username}` : undefined, avatarUrl: data.profile_picture_url };
  },

  async publish(account, content): Promise<SocialPublishResult> {
    if (!account.token) return { ok: false, error: '账号未配置 Instagram Token', authFailed: true };
    if (!reviewPassed(account)) {
      return {
        ok: false,
        pendingReview: true,
        error: 'Meta App Review 未通过：帖子已转待手动发布，过审后自动恢复 API 发布',
      };
    }
    const igUserId = String(account.extra.ig_user_id ?? '').trim();
    if (!igUserId) return { ok: false, error: '账号未填 IG Business User ID' };
    const imageUrl = String(account.extra.image_url ?? '').trim();
    if (!imageUrl) {
      return { ok: false, error: 'IG 发帖必须图片公网 URL（不支持直传二进制，仅 JPEG）——请在帖上配 image_url' };
    }
    // 两步：media container → publish
    const container = await graphPost(account.token, `/${igUserId}/media`, {
      image_url: imageUrl,
      caption: content.slice(0, 2200),
    });
    if (!container.ok) return { ok: false, error: container.error, authFailed: container.authFailed };
    const containerId = container.data?.id;
    if (!containerId) return { ok: false, error: 'media container 未返回 id' };
    const published = await graphPost(account.token, `/${igUserId}/media_publish`, {
      creation_id: containerId,
    });
    if (!published.ok) return { ok: false, error: published.error, authFailed: published.authFailed };
    return { ok: true, postId: published.data?.id };
  },
};
