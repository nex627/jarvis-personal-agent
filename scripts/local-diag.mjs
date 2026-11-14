// 一次性诊断：抓取页面控制台错误
import { chromium } from '../web/node_modules/playwright/index.mjs';

const base = 'http://127.0.0.1:5173';
const browser = await chromium.launch({ channel: 'msedge', headless: true });
const ctx = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
const page = await ctx.newPage();
const logs = [];
page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') logs.push(`[${m.type()}] ${m.text()}`); });
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));

await page.goto(`${base}/login`, { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(1500);
await page.locator('input[type="text"], input[name="username"]').first().fill('admin');
await page.locator('input[type="password"]').first().fill('admin12345');
await page.keyboard.press('Enter');
await page.waitForTimeout(3000);
await page.goto(`${base}/dashboard`, { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(6000);
console.log('URL:', page.url());
console.log('--- console ---');
console.log(logs.slice(0, 30).join('\n') || '(clean)');
const bodyText = await page.locator('body').innerText().catch(() => '');
console.log('--- body text (first 300) ---');
console.log(bodyText.slice(0, 300));
await browser.close();
