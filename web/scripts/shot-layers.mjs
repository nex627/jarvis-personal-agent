// 验收：三层身份（平台运营 / 组织管理员 / 普通成员）各能看到什么、进不去什么
import { chromium } from 'playwright';

const BASE = 'http://127.0.0.1:8787';
const CHROME = 'C:/Users/NEX/AppData/Local/ms-playwright/chromium-1254/chrome-win64/chrome.exe';
const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });

const navText = (page) =>
  page.evaluate(() => {
    const el = document.querySelector('.neo-navigation') || document.querySelector('aside');
    return (el ? el.innerText : '(无导航)').replace(/\n{2,}/g, '\n');
  });

// ── A) 平台运营：后台登录 ──────────────────────────────────────────────
const ctxC = await browser.newContext({ viewport: { width: 1560, height: 1000 } });
const pc = await ctxC.newPage();
await pc.goto(`${BASE}/console/login`, { waitUntil: 'domcontentloaded' });
await pc.waitForTimeout(1500);
await pc.screenshot({ path: '.shots/console-login.png' });
await pc.locator('#console-username').fill('admin');
await pc.locator('#console-password').fill('Sanshi@2026');
await pc.getByRole('button', { name: /进入管理后台/ }).click();
await pc.waitForTimeout(3000);
console.log('A. 平台运营登录后 URL:', pc.url());
await pc.screenshot({ path: '.shots/console-home.png' });
console.log('A. 后台侧栏:\n' + (await navText(pc)));

// A2) 组织管理员的后台账号必须被拒（已停用）。用独立 context：
// 当前这个 context 已经有后台会话，再开 /console/login 会被直接送回 /console。
const ctxC2 = await browser.newContext({ viewport: { width: 1280, height: 900 } });
const pc2 = await ctxC2.newPage();
await pc2.goto(`${BASE}/console/login`, { waitUntil: 'domcontentloaded' });
await pc2.waitForTimeout(1200);
await pc2.locator('#console-username').fill('sanshi_admin');
await pc2.locator('#console-password').fill('Sanshi@2026');
await pc2.getByRole('button', { name: /进入管理后台/ }).click();
await pc2.waitForTimeout(1800);
console.log(
  'A2. 组织管理员登录后台的提示:',
  (await pc2.evaluate(() => document.body.innerText)).match(/账号或密码不正确|只对平台运营开放|已停用/)?.[0] ||
    '(未捕获)',
);

// ── B) 组织管理员：前台 /org ──────────────────────────────────────────
const ctxA = await browser.newContext({ viewport: { width: 1560, height: 1000 } });
const pa = await ctxA.newPage();
await pa.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded' });
await pa.waitForTimeout(2200);
await pa.locator('input[type="text"], input[name="username"]').first().fill('niuguangzu');
await pa.locator('input[type="password"]').first().fill('Sanshi@2026');
await pa.keyboard.press('Enter');
await pa.waitForTimeout(6000);
console.log('\nB. 组织管理员前台侧栏:\n' + (await navText(pa)));
await pa.goto(`${BASE}/org`, { waitUntil: 'domcontentloaded' });
await pa.waitForTimeout(3000);
await pa.screenshot({ path: '.shots/org-home.png' });
console.log('\nB. /org 页面文字（前 500）:\n' + (await pa.evaluate(() => document.body.innerText)).replace(/\n{2,}/g, '\n').slice(0, 500));
await pa.goto(`${BASE}/org/accounts`, { waitUntil: 'domcontentloaded' });
await pa.waitForTimeout(2500);
await pa.screenshot({ path: '.shots/org-accounts.png' });

// B2) 旧链接 /admin/accounts → /org/accounts
await pa.goto(`${BASE}/admin/accounts`, { waitUntil: 'domcontentloaded' });
await pa.waitForTimeout(1200);
console.log('\nB2. 旧 /admin/accounts 落到:', pa.url());

// B3) 组织管理员直接开后台 URL：应落到后台登录页（那是另一套账号）
await pa.goto(`${BASE}/console`, { waitUntil: 'domcontentloaded' });
await pa.waitForTimeout(2000);
console.log('B3. 组织管理员开 /console 落到:', pa.url());

// ── C) 普通成员：小郭 ────────────────────────────────────────────────
const ctxM = await browser.newContext({ viewport: { width: 1560, height: 1000 } });
const pm = await ctxM.newPage();
await pm.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded' });
await pm.waitForTimeout(2200);
await pm.locator('input[type="text"], input[name="username"]').first().fill('waimao_xiaoguo');
await pm.locator('input[type="password"]').first().fill('Waimao@2026');
await pm.keyboard.press('Enter');
await pm.waitForTimeout(6500);
console.log('\nC. 普通成员侧栏:\n' + (await navText(pm)));
await pm.goto(`${BASE}/org`, { waitUntil: 'domcontentloaded' });
await pm.waitForTimeout(2000);
console.log('C. 成员直接访问 /org 落到:', pm.url());
await pm.screenshot({ path: '.shots/member-chat.png' });

await browser.close();
