// 本地开发辅助：用系统 Edge 截取页面，便于 UI 改动前后对比
// 用法: node scripts/local-shot.mjs <path> <输出文件> [等待毫秒]
import { chromium } from '../web/node_modules/playwright/index.mjs';

const rawPath = process.argv[2] || '/';
const path = rawPath.startsWith('/') ? rawPath : `/${rawPath}`;
const out = process.argv[3] || 'shot.png';
const waitMs = Number(process.argv[4] || 2500);
const base = process.env.SHOT_BASE || 'http://127.0.0.1:5173';
const user = process.env.SHOT_USER || 'admin';
const pass = process.env.SHOT_PASS || 'admin12345';

const browser = await chromium.launch({ channel: 'msedge', headless: true });
const ctx = await browser.newContext({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 });
const page = await ctx.newPage();

// 登录一次，后续复用 cookie
await page.goto(`${base}/login`, { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(1200);
const hasLogin = await page.locator('input[type="text"], input[name="username"], input[autocomplete="username"]').count();
if (hasLogin > 0) {
  await page.locator('input[type="text"], input[name="username"], input[autocomplete="username"]').first().fill(user);
  await page.locator('input[type="password"]').first().fill(pass);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(2500);
}

await page.goto(`${base}${path}`, { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(waitMs);
await page.screenshot({ path: out, fullPage: false });
console.log('saved', out, page.url());
await browser.close();
