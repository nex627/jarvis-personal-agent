/**
 * 219 §9：同一份产物跑在两个地址下 —— 运行时算前缀，业务代码不自己拼路径。
 *
 *   · 调试入口（AI / 开发者）：http://localhost:8903/              → 前缀 '/'
 *   · 集成入口（本地根路径）：  http://<平台>/app/<slug>/           → 前缀 '/app/<slug>/'
 *   · 集成入口（子路径部署）：  http://<平台>/base-test/app/<slug>/ → 前缀 '/base-test/app/<slug>/'
 *
 * 222：外层前缀（如 /base-test/）正则通用捕获，不写死具体值。
 * 不要改成编译期常量：写死前缀会让 8903 直连 404，等于把调试入口砍掉。
 */
const m = window.location.pathname.match(/^(.*?)\/app\/([^/]+)\//);
export const APP_SLUG = m ? m[2] : '';
export const APP_BASE = m ? `${m[1]}/app/${APP_SLUG}/` : '/';

/** 把应用内的绝对路径（/api/...、/auth/start、/logout）挂到当前入口前缀下。 */
export function appPath(p: string): string {
  return APP_BASE + p.replace(/^\/+/, '');
}

/**
 * 平台根前缀（应用所在部署的外层前缀，如 `/base-test/`）。
 * 用途：平台侧的静态资源（岗位智能体头像 `/experts/xxx.jpg`）不在应用目录下，
 * 直接用绝对路径会打到 `/experts/...`（子路径部署下必然 404）。
 */
export const PLATFORM_BASE = APP_BASE === '/' ? '/' : APP_BASE.replace(/app\/[^/]+\/$/, '');

/** 平台侧绝对路径 → 当前部署下真正能取到的地址。 */
export function platformPath(p: string): string {
  const s = String(p || '');
  if (/^https?:\/\//i.test(s) || s.startsWith('data:')) return s;
  return PLATFORM_BASE + s.replace(/^\/+/, '');
}

/** BrowserRouter 的 basename 不带尾斜。 */
export const ROUTER_BASE = APP_BASE === '/' ? '/' : APP_BASE.slice(0, -1);
