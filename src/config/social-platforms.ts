/**
 * 社媒平台注册表（T16① 单一事实源）。
 *
 *   页面渲染（板块划分/前置条件/指南）与 worker 路由都从这里读——
 *   加平台 = 加一个注册项 + 一个适配器文件。
 *
 *   feasibility：
 *     auto   = 官方 API 零/低门槛，可全自动（板块 A）
 *     review = 需 App Review / 付费 / 商业验证（板块 B）
 *
 *   enabled=false 的平台在 UI 展示但不可连接（适配器未实现的预告位）。
 */

export type SocialPlatformKey =
  | 'linkedin'
  | 'youtube'
  | 'pinterest'
  | 'telegram'
  | 'facebook'
  | 'instagram'
  | 'x';

export type PlatformFeasibility = 'auto' | 'review';

export interface SocialPlatformMeta {
  key: SocialPlatformKey;
  name: string;
  /** auto=官方API可直接自动发布；review=需审核/付费/商业验证 */
  feasibility: PlatformFeasibility;
  /** 前置条件清单（账号管理板块 B 逐项展示；板块 A 为「无」或简单项） */
  prerequisite: string[];
  /** 审核周期描述（板块 B 展示） */
  reviewCycle: string;
  docsUrl: string;
  /** 对应适配器（services/business/social/<key>.ts） */
  adapter: SocialPlatformKey;
  /** 适配器是否已实现（未实现=预告位，enabled=false） */
  enabled: boolean;
  /** 连接后默认通道（auto→api；review→api 但队列在过审前跳过） */
  defaultChannel: 'api' | 'browser' | 'manual';
  /** 关键限制一句话（指南卡与账号卡提示） */
  limits: string;
}

export const SOCIAL_PLATFORMS: SocialPlatformMeta[] = [
  {
    key: 'linkedin',
    name: 'LinkedIn',
    feasibility: 'auto',
    prerequisite: [
      'developer.linkedin.com 创建 App 并申请 Community Management API',
      'Generate Token（60 天有效，系统提前 7 天提醒刷新）',
    ],
    reviewCycle: 'Dev Tier 起步即可用；Standard 需录屏审核（5-10 工作日）',
    docsUrl: 'https://developer.linkedin.com/',
    adapter: 'linkedin',
    enabled: true,
    defaultChannel: 'api',
    limits: '频率建议每天 ≤2 条；token 60 天过期自动提醒',
  },
  {
    key: 'youtube',
    name: 'YouTube',
    feasibility: 'auto',
    prerequisite: [
      'Google Cloud Console 建项目并启用 YouTube Data API v3',
      'OAuth consent screen 配置（External）+ 创建 OAuth Client',
      '部署环境配置 YOUTUBE_CLIENT_ID / YOUTUBE_CLIENT_SECRET',
    ],
    reviewCycle: '免审核；日配额 10,000 units（上传 1 视频=1600 units → 日约 6 个）',
    docsUrl: 'https://developers.google.com/youtube/v3',
    adapter: 'youtube',
    enabled: true,
    defaultChannel: 'api',
    limits: '日配额限制约 6 视频上传；仅视频内容',
  },
  {
    key: 'pinterest',
    name: 'Pinterest',
    feasibility: 'auto',
    prerequisite: [
      'Pinterest 开发者平台建 App（审核快）',
      '部署环境配置 PINTEREST_CLIENT_ID / PINTEREST_CLIENT_SECRET',
      '账号需至少一个看板（board，发 Pin 必填）',
    ],
    reviewCycle: '最容易：文档清晰、审核快、端点简单',
    docsUrl: 'https://developers.pinterest.com/',
    adapter: 'pinterest',
    enabled: true,
    defaultChannel: 'api',
    limits: '发 Pin 必须指定 board；图片需公网 URL',
  },
  {
    key: 'telegram',
    name: 'Telegram',
    feasibility: 'auto',
    prerequisite: [
      '@BotFather 秒建 Bot（零审核）拿 Bot Token',
      '把 Bot 拉进目标频道并授发帖权限',
      '账号表单填频道 username（如 @mychannel）',
    ],
    reviewCycle: '零审核（Bot API 即开即用）',
    docsUrl: 'https://core.telegram.org/bots/api',
    adapter: 'telegram',
    enabled: true,
    defaultChannel: 'api',
    limits: '向频道广播文本/图片；俄语区/中东市场常用',
  },
  {
    key: 'facebook',
    name: 'Facebook Page',
    feasibility: 'review',
    prerequisite: [
      'Meta 开发者平台建 App + 商业验证',
      'App Review 通过 pages_manage_posts 权限（5-10 工作日，需视频演示用例，常被拒多次）',
      '只能发 Page 不能发个人主页',
      '部署环境配置 FACEBOOK_CLIENT_ID / FACEBOOK_CLIENT_SECRET',
    ],
    reviewCycle: 'App Review 5-10 工作日 + 商业验证（常需多次提交）',
    docsUrl: 'https://developers.facebook.com/docs/pages-api',
    adapter: 'facebook',
    enabled: true,
    defaultChannel: 'api',
    limits: '200 calls/小时/token；仅 Page',
  },
  {
    key: 'instagram',
    name: 'Instagram',
    feasibility: 'review',
    prerequisite: [
      '同 Meta App Review 流程（与 Facebook 共用 App）',
      '账号必须 Business/Creator 类型',
      '图片必须公网 URL（不能直传二进制，仅 JPEG）',
      '部署环境配置 FACEBOOK_CLIENT_ID / FACEBOOK_CLIENT_SECRET（与 FB 共用）',
    ],
    reviewCycle: '同 Meta 审核（5-10 工作日）',
    docsUrl: 'https://developers.facebook.com/docs/instagram-api',
    adapter: 'instagram',
    enabled: true,
    defaultChannel: 'api',
    limits: '50 帖/24h；图片公网 URL 必须；两步发布（container→publish）',
  },
  {
    key: 'x',
    name: 'X (Twitter)',
    feasibility: 'review',
    prerequisite: [
      'developer.x.com 申请 API 访问（Free 档仅写 1500 条/月）',
      '按条付费：$0.015/普通帖、$0.20/含链接帖（视预算拍板）',
      '部署环境配置 X_CLIENT_ID / X_CLIENT_SECRET',
    ],
    reviewCycle: '付费档即时生效；Free 档功能受限',
    docsUrl: 'https://developer.x.com/',
    adapter: 'x',
    enabled: false, // B5 期：付费接入按客户预算拍板
    defaultChannel: 'api',
    limits: '按条付费（$0.015-0.20/条）；10,000 帖/24h 上限',
  },
];

export function getSocialPlatform(key: string): SocialPlatformMeta | null {
  return SOCIAL_PLATFORMS.find((p) => p.key === key) ?? null;
}

/** 板块 A：可全自动（UI 展示 + worker 可路由） */
export function autoPlatforms(): SocialPlatformMeta[] {
  return SOCIAL_PLATFORMS.filter((p) => p.feasibility === 'auto');
}

/** 板块 B：需审核/付费 */
export function reviewPlatforms(): SocialPlatformMeta[] {
  return SOCIAL_PLATFORMS.filter((p) => p.feasibility === 'review');
}

/** 明确不支持区（UI 说明；内容生成后人工发布） */
export const UNSUPPORTED_PLATFORMS: Array<{ name: string; reason: string }> = [
  { name: 'TikTok', reason: '未审计应用强制私密发布（≤5人可见），审计周期不公开' },
  { name: '小红书', reason: '无国际开放 API' },
  { name: '微信视频号', reason: '无国际开放 API' },
];
