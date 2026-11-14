// 社媒运营前端 service：账号 / 内容日历 / 建议 / 驾驶舱。对应后端 /api/business/social。

import { api } from '../api/client';

export interface SocialAccount {
  id: string;
  platform: string;
  display_name: string;
  handle: string | null;
  status: string;
  follower_count: number | null;
  note: string | null;
  created_at: string;
}

export type PostStatus =
  | 'draft'
  | 'pending_approval'
  | 'approved'
  | 'queued'
  | 'published'
  | 'failed'
  | 'canceled'
  | 'awaiting_manual'
  | 'browser_session_expired';

export interface SocialPost {
  id: string;
  account_id: string | null;
  content: string;
  hashtags: string | null;
  language: string;
  target_market: string | null;
  related_customer_id: string | null;
  source_kind: string;
  source_note: string | null;
  status: PostStatus;
  fail_reason: string | null;
  scheduled_at: string | null;
  published_at: string | null;
  post_url: string | null;
  created_at: string;
  updated_at: string;
}

export interface PostSuggestion {
  kind: string;
  title: string;
  reason: string;
  target_market: string;
}

export interface SocialDashboard {
  totals: {
    draft: number;
    pending: number;
    queued: number;
    published: number;
    failed: number;
  };
}

export async function fetchSocialAccounts(): Promise<SocialAccount[]> {
  const data = await api.get<{ accounts: SocialAccount[] }>('/api/business/social/accounts');
  return data.accounts ?? [];
}

export async function createSocialAccount(input: {
  platform?: string;
  display_name: string;
  handle?: string;
  access_token?: string;
  note?: string;
}): Promise<SocialAccount> {
  const data = await api.post<{ account: SocialAccount }>('/api/business/social/accounts', input);
  return data.account;
}

export async function testSocialAccount(id: string): Promise<{ ok: boolean; message: string }> {
  return api.post(`/api/business/social/accounts/${id}/test`, {});
}

export async function deleteSocialAccount(id: string): Promise<void> {
  await api.delete(`/api/business/social/accounts/${id}`);
}

export async function fetchSocialPosts(status?: PostStatus): Promise<SocialPost[]> {
  const q = status ? `?status=${status}` : '';
  const data = await api.get<{ posts: SocialPost[] }>(`/api/business/social/posts${q}`);
  return data.posts ?? [];
}

export async function createSocialPost(input: {
  content: string;
  hashtags?: string;
  language?: string;
  target_market?: string;
  related_customer_id?: string;
  account_id?: string;
  scheduled_at?: string;
  source_kind?: string;
  source_note?: string;
}): Promise<SocialPost> {
  const data = await api.post<{ post: SocialPost }>('/api/business/social/posts', input);
  return data.post;
}

export async function transitionPost(
  id: string,
  action: 'submit' | 'approve' | 'queue' | 'cancel',
): Promise<void> {
  await api.post(`/api/business/social/posts/${id}/${action}`, {});
}

export async function deleteSocialPost(id: string): Promise<void> {
  await api.delete(`/api/business/social/posts/${id}`);
}

export async function fetchPostSuggestions(): Promise<PostSuggestion[]> {
  const data = await api.get<{ suggestions: PostSuggestion[] }>(
    '/api/business/social/suggestions',
  );
  return data.suggestions ?? [];
}

export async function fetchSocialDashboard(): Promise<SocialDashboard> {
  return api.get<SocialDashboard>('/api/business/social/dashboard');
}

// ── 【T15】三路线发布 API ────────────────────────────────────────────────────

/** 路线 C：一键发布素材（复制全文+跳转 LinkedIn；返回后调 confirmPublished 收口） */
export async function publishNow(postId: string): Promise<{
  content: string;
  shareUrl: string;
  instructions: string;
}> {
  return api.post(`/api/business/social/posts/${postId}/publish-now`, {});
}

/** 路线 C 收口：人工发布完成回执 */
export async function confirmPublished(postId: string, postUrl?: string): Promise<void> {
  await api.post(`/api/business/social/posts/${postId}/confirm-published`, { postUrl: postUrl ?? '' });
}

/** 「测试连接」真实校验：LinkedIn /v2/userinfo，返回账号名 */
export async function verifySocialAccount(id: string): Promise<{ ok: boolean; name?: string; error?: string }> {
  return api.post(`/api/business/social/accounts/${id}/verify`, {});
}

/** 简单模式：更新 AccessToken（expiresInDays 默认 60） */
export async function updateAccountToken(id: string, accessToken: string, expiresInDays = 60): Promise<{ ok: boolean; expiresAt?: string }> {
  return api.post(`/api/business/social/accounts/${id}/token`, { accessToken, expiresInDays });
}

/** 标准模式：获取 LinkedIn OAuth 授权跳转地址 */
export async function startOAuth(id: string): Promise<{ authorizeUrl: string }> {
  return api.get(`/api/business/social/accounts/${id}/oauth/start`);
}

/** 路线 B：上传 li_at 会话 */
export async function uploadBrowserSession(id: string, liAt: string): Promise<{ ok: boolean; riskNotice: string }> {
  return api.post(`/api/business/social/accounts/${id}/browser-session`, { liAt });
}

/** 路线 B：截图预览（不发布） */
export async function browserPrepare(postId: string): Promise<{
  ok: boolean; sessionId: string; screenshotBase64?: string; error?: string; needsBrowserInstall?: boolean; sessionExpired?: boolean;
}> {
  return api.post(`/api/business/social/posts/${postId}/browser-prepare`, {});
}

/** 路线 B：确认发布（随机延迟 30-120s 后真点） */
export async function browserConfirm(postId: string, sessionId: string): Promise<{ ok: boolean; error?: string }> {
  return api.post(`/api/business/social/posts/${postId}/browser-confirm`, { sessionId });
}

/** 路线 B：取消预览 */
export async function browserCancel(postId: string, sessionId: string): Promise<void> {
  await api.post(`/api/business/social/posts/${postId}/browser-cancel`, { sessionId });
}
