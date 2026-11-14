import { chromium } from 'playwright';
const CHROME = 'C:/Users/NEX/AppData/Local/ms-playwright/chromium-1254/chrome-win64/chrome.exe';
const BASE = 'http://127.0.0.1:8787';
const ASK = process.env.ASK || '你好，用两句话介绍你自己，并说明你背后用的是哪个模型。';

const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
const page = await ctx.newPage();
page.on('console', (m) => { if (m.type() === 'error') console.log('[err]', m.text().slice(0, 120)); });

await page.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded' });
await page.evaluate(() => fetch('/api/auth/login', {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ username: 'niuguangzu', password: 'Sanshi@2026' }),
}));

await page.goto(`${BASE}${process.env.CHAT_PATH || '/chat'}`, { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(5000);

const ta = page.locator('textarea').first();
await ta.waitFor({ state: 'visible', timeout: 20000 });
await ta.fill(ASK);
await page.waitForTimeout(300);
await ta.press('Enter');
console.log('已发送:', ASK);

let last = '';
for (let i = 0; i < 45; i++) {
  await page.waitForTimeout(2000);
  const t = await page.evaluate(() => document.body.innerText);
  if (t === last) continue;
  last = t;
  // 出现明显错误关键词就早退
  if (/error|失败|错误|401|403|429|invalid|not allowed/i.test(t) && /模型|provider|通道/.test(t)) {
    console.log('[可能报错] 第', i * 2, '秒');
  }
  if (i % 5 === 0) console.log(`  ...${i * 2}s`);
  // 生成结束信号：文本里出现助手回复且不再变化
  if (i > 2 && /产品老牛|管理助手/.test(t) && t.length > last.length) { /* 继续等 */ }
}

const txt = await page.evaluate(() => document.body.innerText);
const lines = txt.split('\n').map((s) => s.trim()).filter(Boolean);
console.log('\n--- 页面末尾 25 行 ---');
lines.slice(-25).forEach((l) => console.log(' ', l.slice(0, 200)));

await page.screenshot({ path: '.shots/chat-reply.png', fullPage: false });
await browser.close();
