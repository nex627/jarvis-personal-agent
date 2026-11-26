/**
 * docs/201 §13/§15 验收截图：自动化中心顶栏页签 + 运行记录独立路径。
 * 连 dev server（5173），验证「创建自动化」入口已删、只剩「+ 定时任务」。
 */
import { chromium } from 'playwright';

const LIVE = 'http://127.0.0.1:8787';
const DEV = 'http://127.0.0.1:5173';
const CHROME =
  'C:/Users/NEX/AppData/Local/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-win64/chrome-headless-shell.exe';

const b = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
const ctx = await b.newContext({ viewport: { width: 1560, height: 1000 } });
const login = await ctx.request.post(LIVE + '/api/auth/login', {
  data: { username: 'niuguangzu', password: 'admin123' },
});
const sid = /happyclaw_session=([^;]+)/.exec(login.headers()['set-cookie'] || '')?.[1];
await ctx.addCookies([{ name: 'happyclaw_session', value: sid, domain: '127.0.0.1', path: '/' }]);

const page = await ctx.newPage();
const errs = [];
page.on('pageerror', (e) => errs.push(String(e)));

for (const [path, name] of [
  ['/automation', 'automation'],
  ['/automation/runs', 'automation-runs'],
]) {
  await page.goto(DEV + path, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(6000);
  const t = await page.evaluate(() => document.body.innerText || '');
  console.log(`\n=== ${path} ===`);
  console.log('h1/标题区:', t.split('\n').filter(Boolean).slice(0, 12).join(' | '));
  console.log('含「创建自动化」:', t.includes('创建自动化'));
  console.log('含「定时任务」:', t.includes('定时任务'));
  console.log('含「运行记录」:', t.includes('运行记录'));
  console.log('URL:', page.url());
  await page.screenshot({ path: `.shots/automation-nav/${name}.png`, fullPage: false });
}

console.log('\nJS 错误:', errs.filter((e) => !/favicon/i.test(e)).slice(0, 3));
await b.close();
