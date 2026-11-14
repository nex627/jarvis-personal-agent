// 本地开发辅助：未登录状态截取页面（登录/注册页视觉核查）
// 用法: node scripts/local-shot-anon.mjs <path> <输出文件> [等待毫秒]
import { chromium } from '../web/node_modules/playwright/index.mjs';

const rawPath = process.argv[2] || '/login';
const path = rawPath.startsWith('/') ? rawPath : `/${rawPath}`;
const out = process.argv[3] || 'shot-anon.png';
const waitMs = Number(process.argv[4] || 2500);
const base = process.env.SHOT_BASE || 'http://127.0.0.1:5173';

const browser = await chromium.launch({ channel: 'msedge', headless: true });
const ctx = await browser.newContext({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));

await page.goto(`${base}${path}`, { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(waitMs);
await page.screenshot({ path: out, fullPage: false });
console.log('saved', out, page.url(), 'pageerrors:', errors.length ? errors.join(' | ') : 'none');
await browser.close();
