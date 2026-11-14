/**
 * DEV 走查脚本：登录底座 → 逐页截图业务层。
 * 仅本地验证用，不参与构建。运行：node scripts/shot-sanshi.mjs
 */
import { chromium } from '@playwright/test';
import fs from 'node:fs';

const BASE = 'http://127.0.0.1:5173';
const EXEC =
  'C:/Users/NEX/AppData/Local/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-win64/chrome-headless-shell.exe';
fs.mkdirSync('.shots', { recursive: true });

const browser = await chromium.launch({
  executablePath: EXEC,
  args: ['--no-sandbox'],
});
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await ctx.newPage();
page.on('console', (m) => {
  if (m.type() === 'error') console.log('[err]', m.text().slice(0, 200));
});
page.on('pageerror', (e) => console.log('[pageerror]', String(e).slice(0, 300)));
page.on('response', (r) => {
  const u = r.url();
  if (u.includes('/api/auth/me') || u.includes('/admin/v1')) {
    console.log('[resp]', r.status(), u.replace(BASE, ''));
  }
});

// 1) 先打开站点，再用页面内真实 fetch 建立底座会话（浏览器保存 Set-Cookie）
try {
  await page.goto(BASE + '/login', {
    waitUntil: 'domcontentloaded',
    timeout: 30000,
  });
} catch {
  /* 重定向可忽略 */
}
const lr = await page
  .evaluate(async () => {
    const r = await fetch('/dev/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ org_id: 'sanshi', username: 'dev_admin' }),
    });
    return { status: r.status, text: await r.text() };
  })
  .catch((e) => ({ status: -1, text: String(e) }));
console.log('dev/login ->', lr.status, String(lr.text).slice(0, 100));

const probe = await page
  .evaluate(async () => {
    const r = await fetch('/admin/v1/overview', { credentials: 'include' });
    return { status: r.status, body: (await r.text()).slice(0, 160) };
  })
  .catch((e) => ({ status: -1, body: String(e) }));
console.log('probe /admin/v1/overview ->', probe.status, probe.body);

const meProbe = await page
  .evaluate(async () => {
    const r = await fetch('/api/auth/me', { credentials: 'include' });
    return { status: r.status, body: (await r.text()).slice(0, 200) };
  })
  .catch((e) => ({ status: -1, body: String(e) }));
console.log('probe /api/auth/me ->', meProbe.status, meProbe.body);

const targets = [
  ['orgs', '/admin/orgs'],
  ['accounts', '/admin/accounts'],
  ['permissions', '/admin/permissions'],
  ['credits', '/admin/credits'],
  ['agents', '/admin/agents'],
];

for (const [name, path] of targets) {
  try {
    await page.goto(BASE + path, {
      waitUntil: 'domcontentloaded',
      timeout: 30000,
    });
  } catch (e) {
    console.log('goto warn', name, String(e).slice(0, 90));
  }
  await page.waitForSelector('h1', { timeout: 20000 }).catch(() => {});
  await page.waitForTimeout(1500);
  await page.screenshot({ path: `.shots/${name}.png`, fullPage: true });
  const h1 = await page
    .locator('h1')
    .first()
    .textContent()
    .catch(() => null);
  console.log('shot', name, '| url:', page.url(), '| h1:', h1);
}

await browser.close();
console.log('done');
