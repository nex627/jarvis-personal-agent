// 多租户品牌 / 基础路径适配（前端 · 路线B）
// 运行期网关会注入：
//   window.__BRAND_NAME__ —— 当前租户显示名（优先于构建期默认）
//   window.__APP_BASE__   —— 子路径 base（如 /saas/t/<tenant>/hc/）
// 前端优先读运行期注入，回退到构建期默认。

function injectedGlobal(name: string): string | undefined {
  if (typeof window === 'undefined') return undefined;
  const value = (window as unknown as Record<string, unknown>)[name];
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

/** 当前租户品牌名：运行期注入 > VITE_BRAND_NAME > '管理后台'（构建期默认） */
export function tenantBrandName(): string {
  return (
    injectedGlobal('__BRAND_NAME__') ??
    (import.meta.env.VITE_BRAND_NAME as string | undefined) ??
    '三施智造'  // 构建期默认（2026-11-20 由「管理后台」改名）；勿改成自引用（会无限递归爆栈）
  );
}

/** 当前租户子路径 base：运行期注入 > import.meta.env.BASE_URL > '/' */
export function tenantAppBase(): string {
  return injectedGlobal('__APP_BASE__') ?? (import.meta.env.BASE_URL as string) ?? '/';
}

/**
 * 三层产品命名（docs/89）：品牌名按场域分流。
 *   智能平台 = /console/*（独立 ConsoleLayout，标题写死，不走这里）
 *   智能组织 = /chat/*    → 固定显示「三施智能组织」
 *   智能应用 = /app/f/*   → 侧栏头是配方应用名，与品牌名无关
 *
 * 为什么按场域覆盖而不改 appearance.appName：那是全站单值（登录页/侧栏/标题共用），
 * 一刀切会让所有场域叫同一个名字。这里只在「智能组织」场域覆盖，其余回退原品牌名。
 */
export const ORG_SCENE_NAME = '三施智能组织';
export function sceneBrandName(pathname: string, fallback?: string): string {
  if (pathname.startsWith('/chat')) return ORG_SCENE_NAME;
  return fallback || tenantBrandName();
}
