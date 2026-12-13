import { chromium } from 'playwright';

const TARGET = process.env.TARGET || 'https://erp.sanshiai.com/social';

const browser = await chromium.launch({ headless: true, channel: 'chrome' });
const ctx = await browser.newContext({ ignoreHTTPSErrors: true });
const page = await ctx.newPage();

const log = [];
page.on('request', (r) => {
  const u = r.url();
  if (/embed\/chat|api\/|\.js$|auth/.test(u)) log.push(`REQ ${r.method()} ${u}`);
});
page.on('response', async (r) => {
  const u = r.url();
  if (/embed\/chat|api\/|auth/.test(u)) log.push(`RES ${r.status()} ${u}`);
});
page.on('console', (m) => {
  if (m.type() === 'error') log.push(`CONSOLE_ERR ${m.text().slice(0, 200)}`);
});
page.on('pageerror', (e) => log.push(`PAGE_ERR ${String(e).slice(0, 200)}`));

await page.goto(TARGET, { waitUntil: 'domcontentloaded', timeout: 45000 });
await page.waitForTimeout(6000);

console.log('=== FINAL URL ===');
console.log(page.url());
console.log('=== TITLE ===');
console.log(await page.title());
console.log('=== BODY TEXT (前 600) ===');
const txt = (await page.evaluate(() => document.body?.innerText || '')).slice(0, 600);
console.log(txt);
console.log('=== 关键请求 ===');
console.log(log.slice(-40).join('\n'));
console.log('=== 页面内 iframe ===');
console.log(JSON.stringify(await page.evaluate(() => Array.from(document.querySelectorAll('iframe')).map((f) => f.src))));
console.log('=== 加载的脚本 ===');
console.log(JSON.stringify(await page.evaluate(() => Array.from(document.querySelectorAll('script[src]')).map((s) => s.src))));

await page.screenshot({ path: 'D:/dev/sanshi-base-dev/.shots/social-live.png', fullPage: false });
await browser.close();
