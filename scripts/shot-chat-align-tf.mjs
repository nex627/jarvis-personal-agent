/**
 * 测试服对话页取景（只读，不改数据）
 * 目的：把线上测试服 `/base-test/chat` 的实际形态截下来，作为本地对齐的基准。
 * cookie 由 data/config/session-secret.key 对 user_sessions.id 做 HMAC 得到，见 .shots/_auth/。
 */
import { chromium } from 'playwright';
import fs from 'node:fs';

const BASE = 'https://erp.sanshiai.com/base-test';
const OUT = '.shots/chat-align-tf';
const CHROME =
  'C:/Users/NEX/AppData/Local/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-win64/chrome-headless-shell.exe';
fs.mkdirSync(OUT, { recursive: true });

const cookie = fs.readFileSync('.shots/_auth/cookie', 'utf8').trim();

const b = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
const ctx = await b.newContext({ viewport: { width: 1680, height: 1050 } });
await ctx.addCookies([
  { name: 'happyclaw_session', value: cookie, domain: 'erp.sanshiai.com', path: '/' },
]);
const page = await ctx.newPage();
const errors = [];
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
page.on('pageerror', (e) => errors.push(String(e)));

const shots = [
  ['chat-home', `${BASE}/chat`],
  ['chat-flow', `${BASE}/chat/flow-mwq7kstv-14h3?agent=06d14b53-71f6-41f1-9c5f-7594a604e9cb`],
  ['chat-classic', `${BASE}/chat-classic`],
];

for (const [name, url] of shots) {
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(3500);
  await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: false });
  const structure = await page.evaluate(() => {
    const main = document.querySelector('main');
    const cols = main
      ? Array.from(main.children).map((el) => {
          const r = el.getBoundingClientRect();
          return {
            tag: el.tagName.toLowerCase(),
            cls: (el.className || '').toString().slice(0, 120),
            w: Math.round(r.width),
            h: Math.round(r.height),
          };
        })
      : [];
    const text = (document.body.innerText || '').split('\n').map((s) => s.trim()).filter(Boolean);
    return { cols, text: text.slice(0, 90) };
  });
  fs.writeFileSync(`${OUT}/${name}.json`, JSON.stringify(structure, null, 2));
  console.log(`✓ ${name} — ${url}`);
}

if (errors.length) console.log('console errors:', errors.slice(0, 5));
await b.close();
