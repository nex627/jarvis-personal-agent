// 详情页视觉核对：横向标签 + hero 不再显示「部分可用」
// 用法：node scripts/shot-staff-pages.mjs [baseUrl]
import { chromium } from 'playwright';
import path from 'node:path';
import fs from 'node:fs';

const BASE = process.argv[2] || 'http://127.0.0.1:8787';
const OUT = path.resolve('output/staff-pages');
fs.mkdirSync(OUT, { recursive: true });

const PAGES = [
  ['staff-market-intel', 'market-intel'],
  ['staff-pm-chief', 'pm-chief'],
  ['staff-sourcing', 'sourcing'],
];

const browser = await chromium.launch({
  executablePath:
    process.env.CHROME_PATH ||
    path.join(process.env.LOCALAPPDATA || '', 'ms-playwright', 'chromium-1254', 'chrome-win64', 'chrome.exe'),
});
const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
const page = await ctx.newPage();

await page.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded' });
await page.getByPlaceholder('请输入用户名').fill('niuguangzu');
await page.getByPlaceholder('请输入密码').fill('Sanshi@2026');
await page.locator('button[type="submit"]').first().click();
await page.waitForFunction(() => !location.pathname.includes('login'), null, { timeout: 30000 });

for (const [id, name] of PAGES) {
  await page.goto(`${BASE}/digital-staff/${id}`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(1200);
  await page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage: true });
  const hero = await page.locator('h1').first().innerText().catch(() => '');
  const partial = await page.getByText('部分可用', { exact: true }).count();
  console.log(`${id}: h1=${hero} | 「部分可用」出现 ${partial} 次`);
}

await browser.close();
console.log('截图输出：', OUT);
