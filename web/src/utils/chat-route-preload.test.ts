import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';
import { shouldPreloadChatRoute } from './chat-route-preload';

/**
 * 用本文件位置反推仓库根（web/ 目录），不再依赖 process.cwd()。
 * 历史问题：从 `web/` 目录跑测试时 cwd 已经是 web，再拼 'web/src/App.tsx'
 * 会变成 web/web/src/App.tsx → ENOENT，测试在本地绿、在 CI/父目录红。
 */
const WEB_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

describe('chat route preload policy', () => {
  test.each([
    ['/', '', '/', true],
    ['/chat', '', '/', true],
    ['/chat/workspace', '', '/', true],
    ['/happyclaw/', '', '/happyclaw/', true],
    ['/happyclaw/chat/workspace', '', '/happyclaw/', true],
    ['/happyclaw/', '#/chat/workspace?agent=one', '/happyclaw/', true],
    ['/login', '', '/', false],
    ['/register', '', '/', false],
    ['/setup/providers', '', '/', false],
    ['/tasks', '', '/', false],
    ['/memory', '', '/', false],
    ['/happyclaw/tasks', '', '/happyclaw/', false],
    ['/happyclaw/', '#/memory', '/happyclaw/', false],
    ['/chatty', '', '/', false],
  ])('pathname=%s hash=%s base=%s => %s', (pathname, hash, base, expected) => {
    expect(shouldPreloadChatRoute(pathname, hash, base)).toBe(expected);
  });

  test('keeps production HTML route-neutral and starts the chat split from the route policy', () => {
    const app = fs.readFileSync(
      path.join(WEB_ROOT, 'src/App.tsx'),
      'utf8',
    );
    const viteConfig = fs.readFileSync(
      path.join(WEB_ROOT, 'vite.config.ts'),
      'utf8',
    );

    expect(viteConfig).not.toContain('modulepreload');
    expect(viteConfig).not.toContain('preloadChatChunks');
    expect(app).toContain('shouldPreloadChatRoute(');
    expect(app).toContain('void loadChatPage();');
  });
});
