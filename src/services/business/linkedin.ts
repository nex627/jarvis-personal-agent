/**
 * LinkedIn 官方 API 对接层（T15 路线 A）。
 *
 *   - publishPost(account, content)：POST /rest/posts（LinkedIn-Version 202401、
 *     X-Restli-Protocol 2.0.0、Bearer AccessToken；作者 URN 从 /v2/userinfo 解析）。
 *   - verifyToken(token)：GET /v2/userinfo 真实校验（「测试连接」用——返回姓名/头像）。
 *   - refreshAccessToken(refreshToken)：OAuth2 刷新（Access Token 60 天，Refresh 365 天）。
 *   - worker 集成：连接 API 凭据的账号排期到点自动真发布；401 自动 refresh 一次，
 *     失败置 awaiting_manual 并通知「令牌过期请重新授权」。
 *
 * 凭据形态（social_accounts，token_cipher 加密列复用）：
 *   ① 简单模式：手动填 AccessToken（token_cipher 存 token）
 *   ② 标准模式：Client ID/Secret + OAuth 授权码流程（回调 /api/business/social/oauth/callback）
 */

import { logger } from '../../logger.js';
import { decryptSecret } from './shared.js';

const API_BASE = 'https://api.linkedin.com';
const LINKEDIN_VERSION = '202401';

export interface LinkedInAccount {
  id: string;
  owner_user_id: string;
  display_name: string;
  handle: string | null;
  token_cipher: string | null;
  token_iv: string | null;
  token_tag: string | null;
}

export interface PublishResult {
  ok: boolean;
  postId?: string;
  postUrl?: string;
  error?: string;
  shouldDowngradeToManual?: boolean; // 401 且 refresh 失败 → worker 置 awaiting_manual
}

function accessTokenOf(account: LinkedInAccount): string | null {
  const token = decryptSecret({
    cipher: account.token_cipher,
    iv: account.token_iv,
    tag: account.token_tag,
  });
  return token && token.trim() ? token : null;
}

/** GET /v2/userinfo —— 真实校验 token（「测试连接」用）。 */
export async function verifyToken(token: string): Promise<{
  ok: boolean;
  name?: string;
  avatarUrl?: string;
  sub?: string;
  error?: string;
}> {
  try {
    const res = await fetch(`${API_BASE}/v2/userinfo`, {
      headers: { Authorization: `Bearer ${token}`, 'LinkedIn-Version': LINKEDIN_VERSION },
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 401) return { ok: false, error: '令牌无效或已过期' };
    if (!res.ok) return { ok: false, error: `LinkedIn 响应异常（HTTP ${res.status}）` };
    const body = (await res.json()) as { name?: string; picture?: string; sub?: string };
    return { ok: true, name: body.name, avatarUrl: body.picture, sub: body.sub };
  } catch (err) {
    return { ok: false, error: `网络异常：${(err as Error).message}` };
  }
}

/** POST /rest/posts —— 纯文本帖子发布。 */
export async function publishPostRaw(
  token: string,
  authorUrn: string,
  content: string,
): Promise<{ ok: boolean; postId?: string; error?: string; unauthorized?: boolean }> {
  try {
    const res = await fetch(`${API_BASE}/rest/posts`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'LinkedIn-Version': LINKEDIN_VERSION,
        'X-Restli-Protocol': '2.0.0',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        author: authorUrn,
        commentary: content,
        visibility: 'PUBLIC',
        distribution: {
          feedDistribution: 'MAIN_FEED',
          targetEntities: [],
          thirdPartyDistributionChannels: [],
        },
        lifecycleState: 'PUBLISHED',
        isReshareDisabledByAuthor: false,
      }),
      signal: AbortSignal.timeout(20_000),
    });
    if (res.status === 401) return { ok: false, unauthorized: true, error: '令牌无效或已过期' };
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      return { ok: false, error: `LinkedIn 发布失败（HTTP ${res.status}）${text.slice(0, 200)}` };
    }
    // 201 → x-restli-id 头带回帖子 id
    const postId = res.headers.get('x-restli-id') ?? res.headers.get('x-linkedin-id') ?? undefined;
    return { ok: true, postId };
  } catch (err) {
    return { ok: false, error: `网络异常：${(err as Error).message}` };
  }
}

/** 高层发布：token 失效自动 refresh 一次后重试。 */
export async function publishPost(
  account: LinkedInAccount,
  content: string,
): Promise<PublishResult> {
  const token = accessTokenOf(account);
  if (!token) return { ok: false, error: '账号未配置 AccessToken', shouldDowngradeToManual: true };

  // 作者 URN：userinfo.sub → urn:li:person:{sub}
  const me = await verifyToken(token);
  if (!me.ok || !me.sub) {
    // token 失效：尝试 refresh（refresh token 与 access 同列存储时用 "refresh:<token>" 约定）
    const refreshed = await tryRefresh(account);
    if (!refreshed.ok) {
      return {
        ok: false,
        error: me.error ?? '令牌校验失败',
        shouldDowngradeToManual: true,
      };
    }
    return publishWithToken(refreshed.token as string, content);
  }
  return publishWithToken(token, content);
}

async function publishWithToken(token: string, content: string): Promise<PublishResult> {
  const me = await verifyToken(token);
  if (!me.ok || !me.sub) return { ok: false, error: me.error, shouldDowngradeToManual: true };
  const urn = `urn:li:person:${me.sub}`;
  const result = await publishPostRaw(token, urn, content);
  if (!result.ok) {
    return {
      ok: false,
      error: result.error,
      shouldDowngradeToManual: result.unauthorized === true,
    };
  }
  const postId = result.postId;
  return {
    ok: true,
    postId,
    postUrl: postId ? `https://www.linkedin.com/feed/update/${postId}` : undefined,
  };
}

/** OAuth2 刷新（refresh token 以 "refresh:<token>" 前缀与 access 同列存储）。 */
export async function refreshAccessToken(
  clientId: string,
  clientSecret: string,
  refreshToken: string,
): Promise<{ ok: boolean; accessToken?: string; expiresIn?: number; error?: string }> {
  try {
    const res = await fetch('https://www.linkedin.com/oauth/v2/accessToken', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
        client_id: clientId,
        client_secret: clientSecret,
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return { ok: false, error: `刷新失败（HTTP ${res.status}）` };
    const body = (await res.json()) as { access_token?: string; expires_in?: number };
    if (!body.access_token) return { ok: false, error: '刷新响应缺少 access_token' };
    return { ok: true, accessToken: body.access_token, expiresIn: body.expires_in };
  } catch (err) {
    return { ok: false, error: `网络异常：${(err as Error).message}` };
  }
}

async function tryRefresh(
  account: LinkedInAccount,
): Promise<{ ok: boolean; token?: string }> {
  const stored = accessTokenOf(account);
  if (!stored || !stored.startsWith('refresh:')) return { ok: false };
  const refreshToken = stored.slice('refresh:'.length);
  // client 凭据存组织级系统设置（部署方配置；账号级不做双列存储）
  const clientId = process.env.LINKEDIN_CLIENT_ID ?? '';
  const clientSecret = process.env.LINKEDIN_CLIENT_SECRET ?? '';
  if (!clientId || !clientSecret) {
    logger.warn({ accountId: account.id }, '[linkedin] refresh skipped: client credentials missing');
    return { ok: false };
  }
  const result = await refreshAccessToken(clientId, clientSecret, refreshToken);
  if (!result.ok || !result.accessToken) return { ok: false };
  // 回写新 access（access 短效不落库——本次会话内存使用；refresh 长效已在库）
  // 说明：access token 60 天有效，刷新后仅本次发布使用；下次失效会再走 refresh。
  logger.info({ accountId: account.id }, '[linkedin] token refreshed');
  return { ok: true, token: result.accessToken };
}
