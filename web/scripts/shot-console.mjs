// 验收：前后台分家 —— 后台独立登录页、独立配色、独立外壳；前台侧栏不再有管理入口
import { chromium } from 'playwright';

const BASE = 'http://127.0.0.1:8787';
const CHROME = 'C:/Users/NEX/AppData/Local/ms-playwright/chromium-1254/chrome-win64/chrome.exe';
const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });

// ── 1) 后台登录页（青蓝 / 石墨，与前台完全两套）──
const ctxC = await browser.newContext({ viewport: { width: 1560, height: 1000 } });
const pc = await ctxC.newPage();
await pc.goto(`${BASE}/console/login`, { waitUntil: 'domcontentloaded' });
await pc.waitForTimeout(1800);
await pc.screenshot({ path: '.shots/console-login.png' });
console.log('后台登录页标题:', await pc.evaluate(() => document.querySelector('h1')?.innerText));

// ── 2) 后台账号登录 → 概览 ──
await pc.locator('#console-username').fill('admin');
await pc.locator('#console-password').fill('Sanshi@2026');
await pc.getByRole('button', { name: /进入管理后台/ }).click();
await pc.waitForTimeout(3000);
console.log('登录后 URL:', pc.url());
await pc.screenshot({ path: '.shots/console-home.png' });
console.log('\n=== 后台概览文字（前 900 字）===');
console.log(
  (await pc.evaluate(() => document.body.innerText)).replace(/\n{2,}/g, '\n').slice(0, 900),
);

// ── 3) 组织管理页（原 admin 页搬进后台壳，看配色是否统一）──
await pc.goto(`${BASE}/console/orgs`, { waitUntil: 'domcontentloaded' });
await pc.waitForTimeout(2500);
await pc.screenshot({ path: '.shots/console-orgs.png' });

// ── 4) 旧链接兜底：/admin/orgs → /console/orgs ──
await pc.goto(`${BASE}/admin/orgs`, { waitUntil: 'domcontentloaded' });
await pc.waitForTimeout(1200);
console.log('\n旧 /admin/orgs 落到:', pc.url());

// ── 5) 前台：配色与侧栏对照 ──
const ctxF = await browser.newContext({ viewport: { width: 1560, height: 1000 } });
const pf = await ctxF.newPage();
await pf.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded' });
await pf.waitForTimeout(2200);
await pf.locator('input[type="text"], input[name="username"]').first().fill('niuguangzu');
await pf.locator('input[type="password"]').first().fill('Sanshi@2026');
await pf.keyboard.press('Enter');
await pf.waitForTimeout(6000);
await pf.screenshot({ path: '.shots/front-chat.png' });
console.log('\n=== 前台侧栏（应无「组织管理/账号管理/权限/积分」）===');
console.log(
  await pf.evaluate(() => {
    const el = document.querySelector('.neo-navigation') || document.querySelector('aside');
    return el ? el.innerText : '(无导航)';
  }),
);

// ── 6) 前台账号直接敲 /console：应被踢回后台登录页 ──
await pf.goto(`${BASE}/console`, { waitUntil: 'domcontentloaded' });
await pf.waitForTimeout(2500);
console.log('\n前台账号访问 /console 落到:', pf.url());

await browser.close();
