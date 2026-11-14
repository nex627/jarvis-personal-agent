/**
 * 适配器注册与路由（T16③④⑤ worker 桥）。
 *   worker 按 social_accounts.platform 从这里取适配器；未实现平台返回 null（跳过）。
 */

import type { SocialAdapter } from './types.js';
import { youtubeAdapter } from './youtube.js';
import { pinterestAdapter } from './pinterest.js';
import { telegramAdapter } from './telegram.js';
import { facebookAdapter, instagramAdapter } from './meta.js';

const ADAPTERS: Record<string, SocialAdapter> = {
  youtube: youtubeAdapter,
  pinterest: pinterestAdapter,
  telegram: telegramAdapter,
  facebook: facebookAdapter,
  instagram: instagramAdapter,
};

export function getSocialAdapter(platform: string): SocialAdapter | null {
  return ADAPTERS[platform] ?? null;
}

export type { SocialAdapter } from './types.js';
