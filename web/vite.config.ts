import path from 'path';
import fs from 'node:fs';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// 智能层 → happyclaw 引擎。
// 注意端口别指错：本机 3000 被 hc-local-engine（另一套工程）占着，
// 三施这套引擎（sanshi-base 的 src/index.ts，WEB_PORT）默认跑在 3001。
const API_PROXY_TARGET =
  process.env.VITE_API_PROXY_TARGET || 'http://127.0.0.1:3001';
const WS_PROXY_TARGET =
  process.env.VITE_WS_PROXY_TARGET || 'ws://127.0.0.1:3001';
// 三施智能底座（业务层）：/admin/v1 + /base-sdk/v1 由 base-server 提供，
// 与智能层（happyclaw 引擎 /api）分属两套后端，按路径分流、互不侵入。
const BASE_API_PROXY_TARGET =
  process.env.VITE_BASE_API_TARGET || 'http://127.0.0.1:8787';

const APP_BASE = (() => {
  const raw = (process.env.VITE_BASE_PATH || '/').trim();
  if (!raw) return '/';
  let base = raw;
  // 支持相对 base（子路径部署，如 VITE_BASE_PATH='./' 或 '../'）
  if (!base.startsWith('/') && !base.startsWith('.')) base = `/${base}`;
  if (base !== './' && base !== '../' && !base.endsWith('/')) base = `${base}/`;
  return base;
})();

function katexWoff2Only(): Plugin {
  return {
    name: 'happyclaw-katex-woff2-only',
    enforce: 'pre',
    transform(source, id) {
      if (!id.includes('/katex/dist/katex.min.css')) return null;
      return source.replace(
        /,url\([^)]*\.woff\) format\("woff"\),url\([^)]*\.ttf\) format\("truetype"\)/g,
        '',
      );
    },
  };
}

function lucideDirectImports(): Plugin {
  const iconIndex = fs.readFileSync(
    path.resolve(
      __dirname,
      'node_modules/lucide-react/dist/esm/lucide-react.js',
    ),
    'utf8',
  );
  const iconPaths = new Map<string, string>();
  for (const match of iconIndex.matchAll(
    /export \{([^}]+)\} from '\.\/icons\/([^']+)'/g,
  )) {
    for (const alias of match[1].matchAll(/default as (\w+)/g)) {
      iconPaths.set(alias[1], match[2]);
    }
  }

  return {
    name: 'happyclaw-lucide-direct-imports',
    enforce: 'pre',
    transform(source, id) {
      if (!id.includes('/src/') || !/\.[jt]sx?(?:\?|$)/.test(id)) return null;
      const rewritten = source.replace(
        /import\s*\{([^}]*)\}\s*from\s*['"]lucide-react['"]\s*;?/g,
        (_statement, rawSpecifiers: string) =>
          rawSpecifiers
            .split(',')
            .map((specifier) => specifier.trim())
            .filter(Boolean)
            .map((specifier) => {
              const [imported, local = imported] = specifier.split(/\s+as\s+/);
              const iconPath = iconPaths.get(imported);
              if (!iconPath) {
                throw new Error(
                  `Unknown lucide-react icon export: ${imported}`,
                );
              }
              return `import ${local} from 'lucide-react/dist/esm/icons/${iconPath}';`;
            })
            .join('\n'),
      );
      return rewritten === source ? null : rewritten;
    },
  };
}

// ─── DEV 专用：本地 mock 认证（默认关闭）─────────────────────────────────
// 引擎接入后（/api → 3001）就用真实登录，这个 mock 必须**默认不生效**，
// 否则它会在 proxy 之前把 /api/* 全吃掉，真实引擎永远调不到。
// 只有显式 `VITE_DEV_MOCK_AUTH=on` 才启用 —— 用于「引擎还没跑起来，只想看
// 管理后台长什么样」的场景。仅 apply:'serve'，生产构建不受影响，也不改原版源码。
const USE_DEV_MOCK_AUTH = process.env.VITE_DEV_MOCK_AUTH === 'on';
const DEV_ME = {
  user: {
    id: 'dev_admin',
    username: 'dev_admin',
    display_name: '老牛',
    role: 'admin',
    status: 'active',
    permissions: [
      'manage_system_config',
      'manage_group_env',
      'manage_users',
      'manage_invites',
      'view_audit_log',
      'manage_billing',
    ],
    must_change_password: false,
    org_id: 'sanshi',
    org_name: '三施智造',
    org_plan: 'flagship',
    org_valid_to: null,
    disable_reason: null,
    notes: null,
    created_at: '2026-11-01T00:00:00.000Z',
    last_login_at: null,
    last_active_at: null,
    deleted_at: null,
    avatar_emoji: null,
    avatar_color: null,
    avatar_url: null,
    ai_name: null,
    ai_avatar_emoji: null,
    ai_avatar_color: null,
    ai_avatar_url: null,
    default_require_mention: false,
  },
  setupStatus: {
    needsSetup: false,
    claudeConfigured: true,
    feishuConfigured: false,
  },
  appearance: null,
};

function devMockAuth(): Plugin {
  return {
    name: 'sanshi-dev-mock-auth',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = (req.url || '').split('?')[0];
        if (url === '/api/auth/me') {
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify(DEV_ME));
          return;
        }
        if (url === '/api/auth/status') {
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ initialized: true }));
          return;
        }
        // 兜底：只在显式开启 mock 时启用。引擎未接入时空壳返回，
        // 避免 401 触发 apiFetch 的全局登录重定向（会把业务层页面踢回 /login）。
        if (url.startsWith('/api/')) {
          res.setHeader('Content-Type', 'application/json');
          res.end('{}');
          return;
        }
        next();
      });
    },
  };
}

export default defineConfig({
  base: APP_BASE,
  plugins: [
    ...(USE_DEV_MOCK_AUTH ? [devMockAuth()] : []),
    katexWoff2Only(),
    lucideDirectImports(),
    react(),
    tailwindcss(),
  ],
  server: {
    port: 5173,
    host: '0.0.0.0',
    strictPort: true,
    allowedHosts: true,
    hmr: {
      // VS Code Remote port forwarding requires explicit HMR client config
      clientPort: 5173,
    },
    proxy: {
      '/api': API_PROXY_TARGET,
      '/ws': {
        target: WS_PROXY_TARGET,
        ws: true,
      },
      // 业务层 → 三施底座（base-server）
      '/admin/v1': BASE_API_PROXY_TARGET,
      '/base-sdk/v1': BASE_API_PROXY_TARGET,
      // 后台（平台管理端）独立身份域：/console/v1/auth/* 登录登出、/console/v1/overview
      '/console/v1': BASE_API_PROXY_TARGET,
      // DEV 登录端点（仅本地联调用；生产由统一登录态接管）
      '/dev/': BASE_API_PROXY_TARGET,
      // 海江两应用后端（2026-12-14）：本地默认 9207/9208，线上由 nginx 反代同路径
      '/hj-api': {
        target: process.env.HJ_API_TARGET || 'http://127.0.0.1:9207',
        changeOrigin: true,
        rewrite: (p) => p.replace(/^\/hj-api/, ''),
      },
      '/mat-api': {
        target: process.env.MAT_API_TARGET || 'http://127.0.0.1:9208',
        changeOrigin: true,
        rewrite: (p) => p.replace(/^\/mat-api/, ''),
      },
    },
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  build: {
    outDir: 'dist',
  },
});
