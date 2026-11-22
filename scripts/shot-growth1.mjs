/**
 * 增长总览验收（docs/140）
 *   node scripts/shot-growth1.mjs
 * 产物：.shots/growth1/*.png
 *
 * 本地库的增长数据为空（无邮件活动、无社媒账号、GSC 未接），
 * 所以断言的重点是：**空态是否诚实**（EmptyHint 而不是一排 0）+ 结构是否齐全。
 */
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const root = process.cwd();
const LIVE = 'http://127.0.0.1:8787';
const OUT = path.join(root, '.shots', 'growth1');
const CHROME =
  process.env.CHROME ||
  'C:/Users/NEX/AppData/Local/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-win64/chrome-headless-shell.exe';

fs.mkdirSync(OUT, { recursive: true });

const TABS = ['增长总览', '邮件营销', '社媒运营', '独立站增长'];
const ACTIONS = ['网站体检', '新建邮件活动'];
const KPIS = ['邮件触达', '社媒粉丝', '搜索曝光（28 天）', '待跟进回复'];
const CHANNELS = ['邮件营销', '社媒运营', '独立站增长'];
const PANELS = ['增长漏斗', '今天要推进', '数据接入', '本周重点', '网站健康'];
const FUNNEL = ['搜索曝光', '搜索点击', '邮件打开', '邮件回复'];
const ACCESS = ['邮件追踪域名', '社媒账号', '官网 Search Console', '官网 GA4'];
const EMPTY_COPY = ['本月还没有触达数据', '今天没有待办'];

const report = [];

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

  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));

  await page.goto(LIVE + '/growth', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(3000);

  const navText = await page
    .locator('nav[aria-label="业务经营板块导航"]')
    .innerText()
    .catch(() => '');
  const body = await page.locator('main').innerText().catch(() => '');
  const activeTab = await page
    .locator('nav[aria-label="业务经营板块导航"] a[aria-current="page"]')
    .innerText()
    .catch(() => '');

  const miss = (keys) => keys.filter((k) => !body.includes(k)).join(',') || '无';
  /** 取某段文案之后 N 个字符，用来判断「值」是不是 0（而不是 —） */
  const after = (label, n = 24) => {
    const i = body.indexOf(label);
    return i < 0 ? '' : body.slice(i + label.length, i + label.length + n).replace(/\s+/g, ' ').trim();
  };

  // 本地库为空：漏斗按设计走空态，步骤卡不渲染（docs/140 §3.3）
  const funnelEmpty = body.includes('本月还没有触达数据');
  const impressionValue = after('搜索曝光（28 天）', 12);

  report.push(`/growth | 选中: ${activeTab}`);
  report.push(`  缺标签: ${TABS.filter((t) => !navText.includes(t)).join(',') || '无'}`);
  report.push(`  缺动作: ${ACTIONS.filter((a) => !navText.includes(a)).join(',') || '无'}`);
  report.push(`  缺 KPI: ${miss(KPIS)}`);
  report.push(`  缺渠道卡: ${miss(CHANNELS)}`);
  report.push(`  缺面板: ${miss(PANELS)}`);
  report.push(
    funnelEmpty
      ? '  漏斗: 空态（本地无邮件/GSC 数据，预期）'
      : `  缺漏斗步骤: ${miss(FUNNEL)}`,
  );
  report.push(`  缺接入行: ${miss(ACCESS)}`);
  report.push(`  缺空态文案: ${miss(EMPTY_COPY)}`);
  report.push(
    `  曝光值: 「${impressionValue}」${impressionValue.startsWith('—') ? '（正确：缺失不显示 0）' : '（异常：应为 —）'}`,
  );
  report.push(`  JS 错误: ${errors.length ? errors[0] : '无'}`);

  await page.screenshot({ path: path.join(OUT, '01-growth.png'), fullPage: true });

  // 渠道卡跳转：独立站增长 → /website
  await page.getByRole('button', { name: /独立站增长/ }).first().click();
  await page.waitForTimeout(1200);
  report.push(`  渠道卡跳转: ${new URL(page.url()).pathname}`);
  await page.goBack();
  await page.waitForTimeout(800);

  // 顶栏「网站体检」跳转
  await page.getByRole('button', { name: '网站体检' }).first().click();
  await page.waitForTimeout(1200);
  report.push(`  顶栏体检跳转: ${new URL(page.url()).pathname}`);

  await page.close();
  await browser.close();

  console.log(report.join('\n'));
})();
