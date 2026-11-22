/**
 * CRM 四页验收截图（docs/137 第三轮）
 *   node scripts/shot-crm3.mjs
 * 产物：.shots/crm3/*.png
 */
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const root = process.cwd();
const LIVE = 'http://127.0.0.1:8787';
const OUT = path.join(root, '.shots', 'crm3');
const CHROME =
  process.env.CHROME ||
  'C:/Users/NEX/AppData/Local/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-win64/chrome-headless-shell.exe';

fs.mkdirSync(OUT, { recursive: true });

const PAGES = [
  { path: '/crm', name: '01-workbench', expect: ['客户阶段分布', '客户来源', '今日待跟进'], actions: ['新建客户', '导入'] },
  { path: '/crm/customers', name: '02-customers', expect: ['我的客户', '团队客户', '回收站'], actions: ['新建客户', '导入', '导出'] },
  { path: '/crm/pool', name: '03-pool', expect: ['公海策略与持有量', '可认领客户'], actions: ['公海规则'] },
  { path: '/crm/opportunities', name: '04-opportunities', expect: ['商机管道'], actions: ['新建商机'] },
];

(async () => {
  const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const login = await ctx.request.post(LIVE + '/api/auth/login', {
    data: { username: 'niuguangzu', password: 'Sanshi@2026' },
  });
  const sid = /happyclaw_session=([^;]+)/.exec(login.headers()['set-cookie'] || '')?.[1];
  if (!sid) {
    console.log('LOGIN FAILED', login.status());
    process.exit(1);
  }
  await ctx.addCookies([{ name: 'happyclaw_session', value: sid, domain: '127.0.0.1', path: '/' }]);

  for (const p of PAGES) {
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text());
    });
    await page.goto(LIVE + p.path, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(3500);
    const text = await page.innerText('body').catch(() => '');
    const navText = await page.locator('nav[aria-label="业务经营板块导航"]').innerText().catch(() => '');
    const missing = p.expect.filter((k) => !text.includes(k));
    const missingActions = p.actions.filter((k) => !navText.includes(k));
    // 顶栏不应出现其它页的专属动作
    const extra = p.actions.includes('公海规则') ? [] : ['公海规则'].filter((k) => navText.includes(k));
    await page.screenshot({ path: path.join(OUT, `${p.name}.png`), fullPage: false });
    console.log(
      `${p.path} | 缺文案: ${missing.join(',') || '无'} | 缺按钮: ${missingActions.join(',') || '无'} | 串页按钮: ${extra.join(',') || '无'} | JS错误: ${errors.length ? errors.slice(0, 2).join(' / ') : '无'}`,
    );
    await page.close();
  }
  await browser.close();
})();
