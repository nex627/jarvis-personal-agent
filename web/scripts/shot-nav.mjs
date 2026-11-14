/**
 * 侧栏导航 / 品牌 快速视觉验收（本地 dev）。
 * 只做三件事：登录一次 → 建底座会话 → 逐页截图。
 */
import { chromium } from 'playwright';

const CHROME =
  process.env.E2E_CHROME ||
  'C:/Users/NEX/AppData/Local/ms-playwright/chromium-1254/chrome-win64/chrome.exe';
const BASE = process.env.SHOT_BASE || 'http://127.0.0.1:5173';
const USER = process.env.SHOT_USER || 'niuguangzu';
const PASS = process.env.SHOT_PASS || 'Sanshi@2026';

const browser = await chromium.launch({
  executablePath: CHROME,
  args: ['--no-sandbox'],
});
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await ctx.newPage();

await page.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded' });
const loginStatus = await page.evaluate(
  ([u, p]) =>
    fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: u, password: p }),
    }).then((r) => r.status),
  [USER, PASS],
);
const sesStatus = await page.evaluate(
  (u) =>
    fetch('/admin/v1/session', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ org_id: 'sanshi', username: u, role: 'admin' }),
    }).then((r) => r.status),
  USER,
);
console.log(`login=${loginStatus} session=${sesStatus}`);

const pages = [
  ['chat', '/chat'],
  ['orgs', '/admin/orgs'],
  ['agents', '/admin/agents'],
  ['settings', '/settings'],
];

for (const [name, path] of pages) {
  await page.goto(`${BASE}${path}`, { waitUntil: 'domcontentloaded' });

  // 先等侧栏分区标题出现（layout 起来的最可靠信号），再给主区域留出渲染时间。
  // 顺序很重要：先截图后取文本会截到骨架屏（首屏懒加载 chunk 较大）。
  await page
    .locator('.neo-navigation, nav.sidebar-nav')
    .first()
    .waitFor({ timeout: 45000 })
    .catch(() => {});
  await page.waitForTimeout(8000);

  await page.screenshot({ path: `.shots/nav-${name}.png` });

  const navText = await page
    .locator('nav.sidebar-nav, [data-ui-style="neo"] nav')
    .first()
    .innerText()
    .catch(() => '');
  console.log(`--- ${path} ---`);
  console.log(navText.replace(/\n+/g, ' | ').slice(0, 400));
}

await browser.close();
