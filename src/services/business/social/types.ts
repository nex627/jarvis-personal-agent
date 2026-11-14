/**
 * 社媒平台适配器统一接口（T16③④⑤）。
 *
 *   每平台一个文件实现 SocialAdapter；worker 按 social_accounts.platform
 *   路由到对应适配器。加平台 = 注册表加项 + 本目录加一个实现文件。
 *
 *   publish：account.token 为解密后的凭据（token/refresh/bot token 等按平台语义）；
 *   返回 publishChannel 约定：ok=true 即已发布（postUrl 可选）。
 *   pendingReview=true 表示账号所属平台未过审（队列跳过并提示，不消耗重试）。
 */

export interface SocialPublishAccount {
  id: string;
  owner_user_id: string;
  platform: string;
  display_name: string;
  handle: string | null;
  /** 解密后的凭据（AccessToken / refresh 前缀 / bot token 等） */
  token: string | null;
  /** 平台扩展字段（board、page_id、channel 等，存 handle 或 note 侧栏） */
  extra: Record<string, unknown>;
}

export interface SocialPublishResult {
  ok: boolean;
  postId?: string;
  postUrl?: string;
  error?: string;
  /** 平台未过审（Meta Review 未过等）：队列跳过，置 awaiting_manual 提示 */
  pendingReview?: boolean;
  /** 令牌类失败（401/过期）：worker 可尝试 refresh 或降级 awaiting_manual */
  authFailed?: boolean;
}

export interface SocialVerifyResult {
  ok: boolean;
  name?: string;
  avatarUrl?: string;
  error?: string;
  authFailed?: boolean;
}

export interface SocialAdapter {
  key: string;
  /** 发布（文本/图文按平台能力；调用方保证 content ≤ 平台上限） */
  publish(account: SocialPublishAccount, content: string): Promise<SocialPublishResult>;
  /** 凭据校验（「测试连接」真实调用平台 API） */
  verify(account: SocialPublishAccount): Promise<SocialVerifyResult>;
}
