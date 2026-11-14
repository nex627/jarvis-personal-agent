// 验收：小郭侧栏（权限分流）+ 协作记录页（派活流水）
import { chromium } from 'playwright';

const BASE = 'http://127.0.0.1:8787';
const CHROME = 'C:/Users/NEX/AppData/Local/ms-playwright/chromium-1254/chrome-win64/chrome.exe';
const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });

async function loginAs(ctx, user, pass) {
  const page = await ctx.newPage();
  await page.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2500);
  await page.locator('input[type="text"], input[name="username"]').first().fill(user);
  await page.locator('input[type="password"]').first().fill(pass);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(6500);
  return page;
}

// ── 1) 平台管理员：看协作记录 ──
const ctxA = await browser.newContext({ viewport: { width: 1560, height: 1000 } });
const pa = await loginAs(ctxA, 'niuguangzu', 'Sanshi@2026');
await pa.goto(`${BASE}/admin/collab`, { waitUntil: 'domcontentloaded' });
await pa.waitForTimeout(7000);
await pa.screenshot({ path: '.shots/collab-admin.png', fullPage: false });
const txt = await pa.evaluate(() => document.body.innerText);
console.log('=== 协作记录页文字（前 700 字）===');
console.log(txt.replace(/\n{2,}/g, '\n').slice(0, 700));
await ctxA.close();

// ── 2) 普通成员小郭：看侧栏 ──
const ctxB = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const pb = await loginAs(ctxB, 'waimao_xiaoguo', 'Waimao@2026');
await pb.goto(`${BASE}/chat`, { waitUntil: 'domcontentloaded' });
await pb.waitForTimeout(5000);
const nav = await pb.evaluate(() => {
  const el = document.querySelector('.neo-navigation') || document.querySelector('aside');
  return el ? el.innerText : '(无导航)';
});
console.log('\n=== 小郭看到的侧栏 ===');
console.log(nav);
const card = await pb.evaluate(() => document.body.innerText.slice(0, 200).replace(/\n+/g, ' | '));
console.log('\n=== 顶部 ===');
console.log(card.slice(0, 200));
await pb.screenshot({ path: '.shots/member-nav-2.png', fullPage: false });
await ctxB.close();

await browser.close();
