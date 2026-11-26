/** /apps 现状取景（讨论「本机自带」分组是否该存在时用） */
import { chromium } from 'playwright';
import fs from 'node:fs';

const LIVE = 'http://127.0.0.1:8787';
const OUT = '.shots/apps-page';
const CHROME =
  'C:/Users/NEX/AppData/Local/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-win64/chrome-headless-shell.exe';
fs.mkdirSync(OUT, { recursive: true });

const b = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
const ctx = await b.newContext({ viewport: { width: 1680, height: 1200 } });
const login = await ctx.request.post(LIVE + '/api/auth/login', {
  data: { username: 'niuguangzu', password: 'Sanshi@2026' },
});
const sid = /happyclaw_session=([^;]+)/.exec(login.headers()['set-cookie'] || '')?.[1];
await ctx.addCookies([{ name: 'happyclaw_session', value: sid, domain: '127.0.0.1', path: '/' }]);

const page = await ctx.newPage();
await page.goto(LIVE + '/apps', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(3000);
await page.screenshot({ path: `${OUT}/apps.png`, fullPage: true });
const t = await page.evaluate(() => (document.body.innerText || '').split('\n').map((s) => s.trim()).filter(Boolean));
fs.writeFileSync(`${OUT}/text.txt`, t.join('\n'));
console.log(t.slice(0, 40).join('\n'));
await b.close();
