import { create } from 'zustand';
import { api, apiFetch } from '../api/client';
import { clearBaseSession, exchangeBaseSession } from '../api/base';
import { clearMessageSnapshotCache } from '../utils/messageSnapshotCache';
import { useUsageStore } from './usage';

export type Permission =
  | 'manage_system_config'
  | 'manage_group_env'
  | 'manage_users'
  | 'manage_invites'
  | 'view_audit_log'
  | 'manage_billing';

export interface UserPublic {
  id: string;
  username: string;
  display_name: string;
  role: 'admin' | 'member';
  status: 'active' | 'disabled' | 'deleted';
  permissions: Permission[];
  must_change_password: boolean;
  /** 客户组织（客户账号才有） */
  org_id?: string | null;
  org_name?: string | null;
  org_plan?: 'free' | 'standard' | 'upgrade' | 'flagship' | null;
  org_valid_to?: string | null;
  disable_reason: string | null;
  notes: string | null;
  created_at: string;
  last_login_at: string | null;
  last_active_at: string | null;
  deleted_at: string | null;
  avatar_emoji: string | null;
  avatar_color: string | null;
  avatar_url: string | null;
  ai_name: string | null;
  ai_avatar_emoji: string | null;
  ai_avatar_color: string | null;
  ai_avatar_url: string | null;
  default_require_mention: boolean;
  /** 本机执行确认三档（账号级偏好）：0=严格确认 1=按需确认 2=完全放开 */
  confirm_mode?: number;
  /** 【数据范围】self=仅自己负责的（业务岗）/ all=全公司（采购等职能岗） */
  data_scope?: 'self' | 'all';
  /** 【能力位】有效职能勾选 */
  capabilities?: string[];
}

export interface AppearanceConfig {
  appName: string;
  aiName: string;
  aiAvatarEmoji: string;
  aiAvatarColor: string;
  aiAvatarUrl: string | null;
  aiAvatarMode: 'brand' | 'emoji';
  // 400x400 square mark shown in the collapsed sidebar rail.
  brandIconUrl: string | null;
  // 600x200 left-aligned wordmark shown above the workspace list.
  brandBannerUrl: string | null;
}

export interface SetupStatus {
  needsSetup: boolean;
  claudeConfigured: boolean;
  feishuConfigured: boolean;
}

interface AuthState {
  authenticated: boolean;
  user: UserPublic | null;
  setupStatus: SetupStatus | null;
  appearance: AppearanceConfig | null;
  initialized: boolean | null; // null = not checked yet
  checking: boolean;
  login: (username: string, password: string) => Promise<void>;
  register: (data: {
    username: string;
    password: string;
    display_name?: string;
    invite_code?: string;
  }) => Promise<void>;
  logout: () => Promise<void>;
  checkAuth: () => Promise<void>;
  checkStatus: () => Promise<void>;
  setupAdmin: (username: string, password: string) => Promise<void>;
  changePassword: (
    currentPassword: string,
    newPassword: string,
  ) => Promise<void>;
  updateProfile: (payload: {
    username?: string;
    display_name?: string;
    avatar_emoji?: string | null;
    avatar_color?: string | null;
    avatar_url?: string | null;
    ai_name?: string | null;
    ai_avatar_emoji?: string | null;
    ai_avatar_color?: string | null;
    ai_avatar_url?: string | null;
    default_require_mention?: boolean;
  }) => Promise<void>;
  uploadAvatar: (file: File, target?: 'user' | 'ai') => Promise<string>;
  fetchAppearance: () => Promise<void>;
  hasPermission: (permission: Permission) => boolean;
}

let checkAuthInFlight: Promise<void> | null = null;

export const useAuthStore = create<AuthState>((set, get) => ({
  authenticated: false,
  user: null,
  setupStatus: null,
  appearance: null,
  initialized: null,
  checking: true,

  login: async (username: string, password: string) => {
    // Message snapshots are user-scoped application data. Clear them before
    // switching users on a shared browser.
    useUsageStore.getState().reset();
    await clearMessageSnapshotCache();
    const data = await api.post<{
      success: boolean;
      user: UserPublic;
      setupStatus?: SetupStatus;
      appearance?: AppearanceConfig;
    }>('/api/auth/login', { username, password });
    set({
      authenticated: true,
      user: data.user,
      setupStatus: data.setupStatus ?? null,
      appearance: data.appearance ?? null,
      initialized: true,
    });
    // 兜底：同一页面内登录成功后清掉启动期预发的 /api/auth/me（未登录时
    // 必然 401），避免任何后续 checkAuth() 复用到这条陈旧响应。
    (window as { __authPrewarm?: unknown }).__authPrewarm = undefined;
  },

  register: async (payload) => {
    // Same rationale as login: clear user-scoped message snapshots.
    useUsageStore.getState().reset();
    await clearMessageSnapshotCache();
    const data = await api.post<{ success: boolean; user: UserPublic }>(
      '/api/auth/register',
      payload,
    );
    set({
      authenticated: true,
      user: data.user,
      setupStatus: null,
      initialized: true,
    });
    // Registration responses intentionally contain only user data. Hydrate the
    // public brand immediately so the authenticated shell does not flash or
    // retain the default identity until the next full auth check.
    await get().fetchAppearance();
  },

  logout: async () => {
    await api.post('/api/auth/logout');
    // Clear AFTER server-side session invalidation so the next user on this
    // device cannot see this user's message snapshots.
    useUsageStore.getState().reset();
    await clearMessageSnapshotCache();
    set({
      authenticated: false,
      user: null,
      setupStatus: null,
      appearance: null,
      initialized: true,
    });
  },

  checkStatus: async () => {
    try {
      const data = await api.get<{ initialized: boolean }>('/api/auth/status');
      set({ initialized: data.initialized });
    } catch {
      // If status endpoint fails, assume initialized (safe default)
      set({ initialized: true });
    }
  },

  setupAdmin: async (username: string, password: string) => {
    const data = await api.post<{
      success: boolean;
      user: UserPublic;
      setupStatus?: SetupStatus;
      appearance?: AppearanceConfig;
    }>('/api/auth/setup', { username, password });
    set({
      authenticated: true,
      user: data.user,
      setupStatus: data.setupStatus ?? null,
      appearance: data.appearance ?? null,
      initialized: true,
    });
  },

  checkAuth: async () => {
    if (checkAuthInFlight) return checkAuthInFlight;

    checkAuthInFlight = (async () => {
      set({ checking: true });
      // index.html 在 HTML 解析阶段预发了 /api/auth/me（见 web/index.html），
      // 这里一次性消费，省掉「入口 JS 执行完才发认证请求」的整跳串行。
      // 任何异常都静默回落到下面的常规重试流程。
      //
      // ⚠️ 只在「尚未登录」时消费：prewarm 是页面加载那一刻发出的请求，
      // 未登录打开 /login 时它必然是一个 401。登录成功（login() 已把
      // authenticated 置 true）后 AuthGuard 挂载又会调一次 checkAuth()，
      // 若此时无条件消费这条陈旧 401，就会把刚建立好的会话判成未登录，
      // 于是 AuthGuard 立刻 Navigate 回 /login（登录后被踢回登录页）。
      // 已登录态一律跳过 prewarm，走下面的常规 /api/auth/me 校验。
      const prewarm = (window as { __authPrewarm?: Promise<Response | null> })
        .__authPrewarm;
      if (prewarm && !get().authenticated) {
        (window as { __authPrewarm?: unknown }).__authPrewarm = undefined;
        try {
          const res = await prewarm;
          if (res?.ok) {
            const data = (await res.json()) as {
              user: UserPublic;
              setupStatus?: SetupStatus;
              appearance?: AppearanceConfig;
            };
            set({
              authenticated: true,
              user: data.user,
              setupStatus: data.setupStatus ?? null,
              appearance: data.appearance ?? null,
              initialized: true,
              checking: false,
            });
            return;
          }
          if (res?.status === 401) {
            await get().checkStatus();
            set({
              authenticated: false,
              user: null,
              setupStatus: null,
              checking: false,
            });
            return;
          }
        } catch {
          /* fall through to the regular retry flow */
        }
      }
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const data = await api.get<{
            user: UserPublic;
            setupStatus?: SetupStatus;
            appearance?: AppearanceConfig;
          }>('/api/auth/me');
          set({
            authenticated: true,
            user: data.user,
            setupStatus: data.setupStatus ?? null,
            appearance: data.appearance ?? null,
            initialized: true,
            checking: false,
          });
          return;
        } catch (err) {
          const status =
            typeof err === 'object' && err !== null && 'status' in err
              ? Number((err as { status?: unknown }).status)
              : NaN;
          const retryable = status === 0 || status === 408;
          if (!retryable || attempt === 2) {
            // On auth failure, check if system is initialized
            await get().checkStatus();
            set({
              authenticated: false,
              user: null,
              setupStatus: null,
              checking: false,
            });
            return;
          }
          await new Promise((resolve) => setTimeout(resolve, 1200));
        }
      }
    })().finally(() => {
      checkAuthInFlight = null;
    });

    return checkAuthInFlight;
  },

  changePassword: async (currentPassword: string, newPassword: string) => {
    const data = await api.put<{ success: boolean; user: UserPublic }>(
      '/api/auth/password',
      {
        current_password: currentPassword,
        new_password: newPassword,
      },
    );
    set({ user: data.user });
  },

  updateProfile: async (payload) => {
    const data = await api.put<{ success: boolean; user: UserPublic }>(
      '/api/auth/profile',
      payload,
    );
    set({ user: data.user });
  },

  uploadAvatar: async (file: File, target: 'user' | 'ai' = 'ai') => {
    const formData = new FormData();
    formData.append('avatar', file);
    const url =
      target === 'user' ? '/api/auth/avatar?target=user' : '/api/auth/avatar';
    const data = await apiFetch<{
      success: boolean;
      avatarUrl: string;
      user: UserPublic;
    }>(url, {
      method: 'POST',
      body: formData,
      headers: {},
    });
    set({ user: data.user });
    return data.avatarUrl;
  },

  fetchAppearance: async () => {
    try {
      const data = await api.get<AppearanceConfig>(
        '/api/config/appearance/public',
      );
      set({ appearance: data });
    } catch {
      // API not yet available, keep current state
    }
  },

  hasPermission: (permission: Permission): boolean => {
    const user = get().user;
    if (!user) return false;
    if (user.role === 'admin') return true;
    return user.permissions.includes(permission);
  },
}));

// ─────────────────────────────────────────────────────────────────────────
// 三施业务层 · 底座会话同步（方案 A：登录一次，两边都活）
//
// 认证只发生在 happyclaw 引擎（/api/auth/login）。业务层 /admin/v1 需要
// 底座自己的会话票据，所以在「登录态建立」这一刻换一张回来。
//
// 为什么挂在 subscribe 上而不是改 login/checkAuth：
//   1. 不改 happyclaw 原版任何函数体（登录、注册、prewarm、checkAuth 全零改动）；
//   2. 登录 / 注册 / prewarm / 刷新后 checkAuth 四条路径都会把 authenticated
//      置 true，这里一处覆盖全部；
//   3. 刷新场景顺带自愈：底座 sessions 是进程内存，重启后旧 cookie 失效，
//      刷新页面即重新兑换，不需要人手动再登录。
//
// 失败不抛错、不登出：兑换失败只影响业务层（管理页会提示未授权），
// 智能层照常可用 —— 这正是降级要求。
// ─────────────────────────────────────────────────────────────────────────
let lastBaseSessionKey: string | null = null;

useAuthStore.subscribe((state, prev) => {
  const user = state.user;

  if (state.authenticated && user) {
    const key = `${user.org_id || ''}/${user.username}`;
    if (key === lastBaseSessionKey) return;
    lastBaseSessionKey = key;
    void exchangeBaseSession({ username: user.username, org_id: user.org_id, role: user.role }).then(
      (result) => {
        if (!result.ok) {
          lastBaseSessionKey = null; // 下次状态变化允许重试
          console.warn(
            '[sanshi-base] 底座会话兑换失败，业务层管理页将不可用（智能层不受影响）：',
            result.error?.code,
            result.error?.message,
          );
        }
      },
    );
    return;
  }

  if (!state.authenticated && prev?.authenticated) {
    lastBaseSessionKey = null;
    void clearBaseSession();
  }
});
