/**
 * 前端社媒平台元数据与发布指南（T16②B1）。
 *   与后端 src/config/social-platforms.ts 同源语义（前端静态副本：
 *   含 UI 文案——前置条件/申请步骤/凭据获取/注意事项/封号红线）。
 *   加平台时两处同步（或后续由 /api/config/social-platforms 下发）。
 */

export type PlatformFeasibility = 'auto' | 'review';

export interface PlatformGuide {
  key: string;
  name: string;
  feasibility: PlatformFeasibility;
  /** 前置条件清单（板块 B 逐项+官方链接） */
  prerequisite: string[];
  /** 申请步骤 */
  steps: string[];
  /** 凭据获取 */
  credential: string;
  /** 注意事项 */
  notes: string;
  /** 封号红线 */
  redlines: string;
  reviewCycle: string;
  docsUrl: string;
  enabled: boolean;
}

export const PLATFORM_GUIDES: PlatformGuide[] = [
  {
    key: 'linkedin',
    name: 'LinkedIn',
    feasibility: 'auto',
    prerequisite: ['developer.linkedin.com 账号', 'Company Page（发公司内容需）'],
    steps: [
      'developer.linkedin.com → Create App → 关联 Company Page',
      '申请 Community Management API 权限（Dev Tier 起步即可用）',
      '审核通过后 Generate Token（60 天）',
    ],
    credential: 'AccessToken 直接粘贴进系统（简单模式）；或配 Client ID/Secret 走标准 OAuth（系统自动跳转授权）',
    notes: 'token 60 天过期，系统提前 7 天提醒；发布频率建议每天 ≤2 条',
    redlines: '浏览器自动化（系统路线 B 已内置风控但仍有风险）/自动点赞/批量同内容多账号——被封难申诉',
    reviewCycle: 'Dev Tier 即时；Standard 录屏审核 5-10 工作日',
    docsUrl: 'https://developer.linkedin.com/',
    enabled: true,
  },
  {
    key: 'youtube',
    name: 'YouTube',
    feasibility: 'auto',
    prerequisite: ['Google Cloud Console 项目', '启用 YouTube Data API v3', 'OAuth consent screen 配置'],
    steps: [
      'console.cloud.google.com 建项目 → 启用 YouTube Data API v3',
      'OAuth consent screen（External）+ 创建 OAuth Client ID',
      '把 Client ID/Secret 配到部署环境（YOUTUBE_CLIENT_ID/SECRET）',
    ],
    credential: 'Google OAuth Token（系统回调落库，60 天自动刷新）',
    notes: '日配额 10,000 units——上传 1 视频=1600 units（日约 6 个）；仅视频内容',
    redlines: '重复上传相同视频/标题党堆关键词会被限流',
    reviewCycle: '免审核',
    docsUrl: 'https://developers.google.com/youtube/v3',
    enabled: true,
  },
  {
    key: 'pinterest',
    name: 'Pinterest',
    feasibility: 'auto',
    prerequisite: ['Pinterest 开发者 App（审核快）', '至少一个看板（board）', '图片公网 URL'],
    steps: [
      'developers.pinterest.com 建_app → 拿 Client ID/Secret',
      '配置到部署环境（PINTEREST_CLIENT_ID/SECRET）',
      '系统内 OAuth 授权 → 选默认看板',
    ],
    credential: 'Pinterest OAuth Token（系统管理）',
    notes: '发 Pin 必须指定 board；产品图钉板（家居/建材类效果好）',
    redlines: '批量重复 Pin/误导性标签会被限流',
    reviewCycle: '审核快（通常 1-3 工作日）',
    docsUrl: 'https://developers.pinterest.com/',
    enabled: true,
  },
  {
    key: 'telegram',
    name: 'Telegram',
    feasibility: 'auto',
    prerequisite: ['Telegram 账号（@BotFather）', '目标频道管理员权限'],
    steps: [
      'Telegram 搜 @BotFather → /newbot → 拿 Bot Token（秒级）',
      '把 Bot 拉进目标频道 → 设为管理员（发帖权限）',
      '系统账号表单填 Bot Token + 频道 username（@mychannel）',
    ],
    credential: 'Bot Token（表单直接粘贴）',
    notes: '零审核即开即用；频道广播适合俄语区/中东市场客户运营',
    redlines: '批量加群/滥发广告会被用户举报封 Bot',
    reviewCycle: '零审核',
    docsUrl: 'https://core.telegram.org/bots/api',
    enabled: true,
  },
  {
    key: 'facebook',
    name: 'Facebook Page',
    feasibility: 'review',
    prerequisite: [
      'Meta 开发者账号 + 商业验证',
      '企业 Facebook Page（不能发个人）',
      'App Review 通过 pages_manage_posts 权限',
      '部署环境配 FACEBOOK_CLIENT_ID/SECRET',
    ],
    steps: [
      'developers.facebook.com 建 App（Business 类型）',
      '完成商业验证（营业执照）',
      '提交 App Review：申请 pages_manage_posts + pages_read_engagement（附使用示例视频）',
      '过审后系统内 OAuth 授权绑定 Page',
    ],
    credential: 'Page Access Token（OAuth 授权后系统自动换取）',
    notes: '200 calls/小时/token；只能发 Page；图文/视频',
    redlines: '未过审强行发帖会被拒；买粉/诱导分享违反社区标准',
    reviewCycle: 'App Review 5-10 工作日（常被拒多次，视频示例要真实）',
    docsUrl: 'https://developers.facebook.com/docs/pages-api',
    enabled: true,
  },
  {
    key: 'instagram',
    name: 'Instagram',
    feasibility: 'review',
    prerequisite: [
      '与 Facebook 共用 Meta App（同一次 Review）',
      'IG 账号必须 Business/Creator 类型',
      '图片公网 URL（不支持直传，仅 JPEG）',
    ],
    steps: [
      'IG 账号转 Business 并关联 Facebook Page',
      '与 FB 同一 App 提交 instagram_content_publish 权限 Review',
      '过审后系统内填 IG Business User ID 并授权',
    ],
    credential: '与 FB 共用 Page Token + IG Business User ID',
    notes: '50 帖/24h；两步发布（container→publish）；仅 JPEG 公网 URL',
    redlines: '自动化评论/关注（系统不发）；高频发帖会被临时封 API',
    reviewCycle: '同 Meta 审核（5-10 工作日）',
    docsUrl: 'https://developers.facebook.com/docs/instagram-api',
    enabled: true,
  },
  {
    key: 'x',
    name: 'X (Twitter)',
    feasibility: 'review',
    prerequisite: [
      'developer.x.com 账号 + API 档位选择',
      '预算：按条付费（$0.015/普通帖、$0.20/含链接帖）或 Free 档（1500 条/月仅写）',
    ],
    steps: [
      'developer.x.com 申请开发者账号',
      '选择档位（Free/Basic/Pro——按发布量拍板）',
      '配 OAuth 2.0 Client → 部署 env 填凭据',
    ],
    credential: 'OAuth 2.0 User Token（系统管理）',
    notes: '10,000 帖/24h 上限；行业动态/快速触达场景',
    redlines: '自动化互动（点赞/转推机器人）明确违反规则',
    reviewCycle: '付费档即时；Free 档功能受限',
    docsUrl: 'https://developer.x.com/',
    enabled: false, // B5 期按客户预算拍板
  },
];

/** 明确不支持区（内容创作里可生成文案，但发布需人工） */
export const UNSUPPORTED_NOTE: Array<{ name: string; reason: string }> = [
  { name: 'TikTok', reason: '未审计应用强制私密发布（≤5人可见），审计周期不公开——官方 API 暂不可用于公开营销' },
  { name: '小红书', reason: '无国际开放 API——内容创作生成后人工发布' },
  { name: '微信视频号', reason: '无国际开放 API——内容创作生成后人工发布' },
];
