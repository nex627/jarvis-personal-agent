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
    '管理后台'  // 构建期默认；勿改成自引用（会无限递归爆栈）
  );
}

/** 当前租户子路径 base：运行期注入 > import.meta.env.BASE_URL > '/' */
export function tenantAppBase(): string {
  return injectedGlobal('__APP_BASE__') ?? (import.meta.env.BASE_URL as string) ?? '/';
}
