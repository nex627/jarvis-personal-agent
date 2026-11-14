// 多宽度截图：判断桌面端 / 移动端布局切换点
import { chromium } from '../web/node_modules/playwright/index.mjs';

const base = 'http://127.0.0.1:5173';
const route = process.argv[2] || 'chat';
const widths = (process.argv[3] || '1440,1024,900,768,480').split(',').map(Number);
const prefix = process.argv[4] || '/tmp/w';

const browser = await chromium.launch({ channel: 'msedge', headless: true });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await ctx.newPage();
await page.goto(`${base}/login`, { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(1200);
await page.locator('input[type="text"], input[name="username"]').first().fill('admin');
await page.locator('input[type="password"]').first().fill('admin12345');
await page.keyboard.press('Enter');
await page.waitForTimeout(2500);

for (const w of widths) {
  await page.setViewportSize({ width: w, height: 900 });
  await page.goto(`${base}/${route}`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2500);
  const file = `${prefix}-${route}-${w}.png`;
  await page.screenshot({ path: file });
  const hasBottomTab = await page.locator('.bottom-tab-bar, [class*="bottom-tab"], nav[class*="bottom"]').count();
  const hasSidebar = await page.locator('.neo-navigation, aside, [class*="sidebar"]').count();
  console.log(`${w}px -> ${file} | 侧栏:${hasSidebar} 底部Tab:${hasBottomTab} | url:${page.url()}`);
}
await browser.close();
