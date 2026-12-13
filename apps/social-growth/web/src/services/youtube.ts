/**
 * YouTube Data API v3 适配器（T16③）。
 *
 *   前置：Google Cloud 项目启用 YouTube Data API v3 + OAuth Client
 *   （部署 env：YOUTUBE_CLIENT_ID/SECRET；token 由 OAuth 流程取得后
 *   存 social_accounts.token，refresh 前缀约定同 LinkedIn）。
 *
 *   发视频：videos.insert（multipart：snippet+status + 二进制），
 *   每条 1600 units（日配额 10,000 → 日约 6 条）。
 *   本期文本类帖子不适合 YouTube——worker 路由时 content 需为视频任务
 *   （fileRef 指向已上传视频文件；纯文本帖子降级 awaiting_manual 提示）。
 */

import type { SocialAdapter, SocialPublishAccount, SocialPublishResult, SocialVerifyResult } from './types.js';

const API_BASE = 'https://www.googleapis.com/youtube/v3';

async function userinfo(token: string): Promise<SocialVerifyResult> {
  try {
    const res = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 401) return { ok: false, error: 'Google 令牌无效或已过期', authFailed: true };
    if (!res.ok) return { ok: false, error: `Google 响应异常（HTTP ${res.status}）` };
    const body = (await res.json()) as { name?: string; picture?: string };
    return { ok: true, name: body.name, avatarUrl: body.picture };
  } catch (err) {
    return { ok: false, error: `网络异常：${(err as Error).message}` };
  }
}

export const youtubeAdapter: SocialAdapter = {
  key: 'youtube',

  async verify(account): Promise<SocialVerifyResult> {
    if (!account.token) return { ok: false, error: '尚未配置 Google OAuth Token' };
    return userinfo(account.token);
  },

  async publish(account: SocialPublishAccount, content: string): Promise<SocialPublishResult> {
    if (!account.token) {
      return { ok: false, error: '账号未配置 Google OAuth Token', authFailed: true };
    }
    // YouTube 仅视频：content 需含视频文件引用（extra.fileRef，由任务管道生成）；
    // 纯文本帖无法发 YouTube → 提示人工处理
    const fileRef = String(account.extra.fileRef ?? '').trim();
    if (!fileRef) {
      return {
        ok: false,
        error: 'YouTube 仅支持视频发布：请先在内容创作里生成视频文件并挂到该帖（fileRef），纯文本请改投其他平台',
      };
    }
    const title = content.split('\n')[0]?.slice(0, 100) ?? 'Untitled';
    const description = content.slice(0, 4900);
    try {
      const metadata = {
        snippet: { title, description, categoryId: '28' }, // 28 = Science & Technology
        status: { privacyStatus: 'public', selfDeclaredMadeForKids: false },
      };
      // 视频二进制由文件服务读出（fileRef → 本地文件）；此处仅传引用路径
      const videoBuffer = await readVideoFile(fileRef);
      const form = new FormData();
      form.append(
        'part',
        new Blob([JSON.stringify(metadata)], { type: 'application/json' }),
      );
      form.append(
        'media',
        new Blob([new Uint8Array(videoBuffer)], { type: 'video/mp4' }),
        'video.mp4',
      );
      const res = await fetch(`${API_BASE}/videos?uploadType=multipart&part=snippet,status`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${account.token}` },
        body: form,
        signal: AbortSignal.timeout(600_000), // 上传可能很慢
      });
      if (res.status === 401 || res.status === 403) {
        return { ok: false, error: 'Google 令牌无效或配额耗尽', authFailed: true };
      }
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        return { ok: false, error: `YouTube 上传失败（HTTP ${res.status}）${text.slice(0, 160)}` };
      }
      const body = (await res.json()) as { id?: string };
      return {
        ok: true,
        postId: body.id,
        postUrl: body.id ? `https://www.youtube.com/watch?v=${body.id}` : undefined,
      };
    } catch (err) {
      return { ok: false, error: `网络异常：${(err as Error).message}` };
    }
  },
};

async function readVideoFile(fileRef: string): Promise<Buffer> {
  const { readFile } = await import('node:fs/promises');
  // fileRef 为受控引用（data/uploads 下的相对路径；与 files 服务同源）
  const safe = fileRef.replace(/\.\./g, '').replace(/^\/+/, '');
  return readFile(`data/uploads/${safe}`);
}
