/**
 * docs/196 验收：本地 `/chat` 必须是测试服定稿形态（三栏：导航｜扁平对话列表｜对话区）。
 *
 * 断言的是「形态」，不是像素：
 *   1. /api/config/features 返回 roomV2=true（默认开）；
 *   2. /chat 有 [data-flat-conversation-rail]，且没有 [data-room-board]；
 *   3. /chat 第二栏里没有「我的 / 全部 / 其他员工」分段（那是旧工作区栏的东西）；
 *   4. 顶栏按钮集合 = 主题 / 文件区 / 执行详情 / 更多；
 *   5. /chat-classic 仍保留工作区栏（回滚路径没被删）。
 */
import { chromium } from 'playwright';
import fs from 'node:fs';

const LIVE = 'http://127.0.0.1:8787';
const OUT = '.shots/chat-align-check';
const CHROME =
  'C:/Users/NEX/AppData/Local/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-win64/chrome-headless-shell.exe';
fs.mkdirSync(OUT, { recursive: true });

const results = [];
const check = (name, ok, note = '') => {
  results.push({ name, ok, note });
  console.log(`${ok ? '✓' : '✗'} ${name}${note ? ` — ${note}` : ''}`);
};

const b = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
const ctx = await b.newContext({ viewport: { width: 1680, height: 1050 } });
const login = await ctx.request.post(LIVE + '/api/auth/login', {
  data: { username: 'niuguangzu', password: 'Sanshi@2026' },
});
const sid = /happyclaw_session=([^;]+)/.exec(login.headers()['set-cookie'] || '')?.[1];
await ctx.addCookies([{ name: 'happyclaw_session', value: sid, domain: '127.0.0.1', path: '/' }]);

const flags = await (await ctx.request.get(LIVE + '/api/config/features')).json();
check('features.roomV2 默认开', flags.roomV2 === true, JSON.stringify(flags));

const page = await ctx.newPage();
await page.goto(LIVE + '/chat', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(3500);

const s = await page.evaluate(() => {
  const rail = document.querySelector('[data-flat-conversation-rail]');
  const header = document.querySelector('[data-workbench-header]');
  return {
    hasRail: !!rail,
    railWidth: rail ? Math.round(rail.getBoundingClientRect().width) : 0,
    hasRoomBoard: !!document.querySelector('[data-room-board]'),
    headerButtons: header
      ? Array.from(header.querySelectorAll('button'))
          .map((b) => b.getAttribute('aria-label') || b.getAttribute('title') || '')
          .filter(Boolean)
      : [],
    bodyHasSegments: /我的\s*全部|其他员工/.test((rail?.innerText || '') + ' ' + (document.body.innerText || '')),
    railHasSearch: !!rail?.querySelector('input[placeholder*="搜索对话"]'),
  };
});
check('/chat 是扁平对话列表栏', s.hasRail, `宽 ${s.railWidth}`);
check('/chat 第 2 栏宽 268', s.railWidth === 268, String(s.railWidth));
check('/chat 不再渲染旧房间看板', !s.hasRoomBoard);
check('第 2 栏顶部有搜索框', s.railHasSearch);
check('没有「我的/全部/其他员工」分段', !s.bodyHasSegments);
const expectBtns = ['切换到暗色模式', '展开文件区', '执行详情', '更多操作'];
check(
  '顶栏按钮 = 主题/文件区/执行详情/更多',
  expectBtns.every((x) => s.headerButtons.includes(x)) && s.headerButtons.length === expectBtns.length,
  s.headerButtons.join(' / '),
);
await page.screenshot({ path: `${OUT}/chat.png` });

await page.goto(LIVE + '/chat-classic', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(2500);
const classic = await page.evaluate(() => ({
  hasWorkspaceRail: !!document.querySelector('[aria-label="工作区列表"]'),
  text: (document.body.innerText || '').slice(0, 400),
}));
check('/chat-classic 回滚四栏仍在', classic.hasWorkspaceRail, '工作区栏');
await page.screenshot({ path: `${OUT}/chat-classic.png` });

const pass = results.filter((r) => r.ok).length;
console.log(`\n${pass}/${results.length}`);
fs.writeFileSync(`${OUT}/result.json`, JSON.stringify(results, null, 2));
await b.close();
process.exit(pass === results.length ? 0 : 1);
