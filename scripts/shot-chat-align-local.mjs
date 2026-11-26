/**
 * 本地 8787 对话页取景 —— 与测试服截图逐项对比用。
 */
import { chromium } from 'playwright';
import fs from 'node:fs';

const BASE = process.env.BASE || 'http://127.0.0.1:8787';
const OUT = process.env.OUT || '.shots/chat-align-local';
const CHROME =
  'C:/Users/NEX/AppData/Local/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-win64/chrome-headless-shell.exe';
fs.mkdirSync(OUT, { recursive: true });

const b = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
const ctx = await b.newContext({ viewport: { width: 1680, height: 1050 } });
// 本地服务端 ROOM_V2 未开，用前端 override 强制成测试服形态再对比
if (process.env.ROOM_V2 === 'on') {
  await ctx.addInitScript(() => localStorage.setItem('room-v2-override', 'on'));
}
const login = await ctx.request.post(BASE + '/api/auth/login', {
  data: { username: 'niuguangzu', password: 'Sanshi@2026' },
});
if (!login.ok()) {
  console.error('login failed', login.status(), await login.text());
  process.exit(1);
}
const sid = /happyclaw_session=([^;]+)/.exec(login.headers()['set-cookie'] || '')?.[1];
await ctx.addCookies([{ name: 'happyclaw_session', value: sid, domain: '127.0.0.1', path: '/' }]);

const page = await ctx.newPage();
const errors = [];
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
page.on('pageerror', (e) => errors.push(String(e)));

const shots = [
  ['chat-home', `${BASE}/chat`],
  ['chat-classic', `${BASE}/chat-classic`],
];

for (const [name, url] of shots) {
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(3000);
  await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: false });
  const structure = await page.evaluate(() => {
    const main = document.querySelector('main');
    const cols = main
      ? Array.from(main.children).map((el) => {
          const r = el.getBoundingClientRect();
          return {
            tag: el.tagName.toLowerCase(),
            cls: (el.className || '').toString().slice(0, 140),
            w: Math.round(r.width),
          };
        })
      : [];
    const heads = Array.from(document.querySelectorAll('h1,h2,h3,[role="tab"]')).map((e) =>
      (e.textContent || '').trim().slice(0, 30),
    );
    return { cols, heads: heads.slice(0, 30) };
  });
  fs.writeFileSync(`${OUT}/${name}.json`, JSON.stringify(structure, null, 2));
  console.log(`✓ ${name}`, JSON.stringify(structure.cols));
}
if (errors.length) console.log('errors', errors.slice(0, 4));
await b.close();
