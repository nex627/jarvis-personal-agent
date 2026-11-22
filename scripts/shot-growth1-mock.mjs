/**
 * 增长总览的**有数据布局**验收（docs/140）
 *   node scripts/shot-growth1-mock.mjs
 *
 * 本地库没有邮件活动 / 社媒账号 / GSC 数据，真实页面只能验证空态；
 * 漏斗五步、待办列表、渠道卡数值、健康环必须有数据才看得出来。
 *
 * 做法：playwright 请求拦截**只在浏览器里**返回样例 JSON，
 * 不写数据库、不改产品代码、不影响 8787 上的真实页面。
 * 产物：.shots/growth1-mock/*.png
 */
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const LIVE = 'http://127.0.0.1:8787';
const OUT = path.join(process.cwd(), '.shots', 'growth1-mock');
const CHROME =
  process.env.CHROME ||
  'C:/Users/NEX/AppData/Local/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-win64/chrome-headless-shell.exe';

fs.mkdirSync(OUT, { recursive: true });

const campaigns = [
  {
    id: 'c1',
    name: '德国工业阀门 2026 春季开发信',
    status: 'pending_approval',
    total_recipients: 128,
    sent_count: 0,
    opened_count: 0,
    scheduled_at: '2026-11-24T02:00:00Z',
    created_by: '王琳',
  },
  {
    id: 'c2',
    name: '俄罗斯经销商复购提醒',
    status: 'queued',
    total_recipients: 64,
    sent_count: 64,
    opened_count: 41,
    scheduled_at: '2026-11-23T01:30:00Z',
    created_by: '陈昊',
  },
  {
    id: 'c3',
    name: '北欧新客首轮触达',
    status: 'completed',
    total_recipients: 210,
    sent_count: 205,
    opened_count: 132,
    scheduled_at: '2026-11-12T02:00:00Z',
    created_by: '王琳',
  },
  {
    id: 'c4',
    name: '中东 EPC 项目跟进（第 2 轮）',
    status: 'paused',
    total_recipients: 40,
    sent_count: 38,
    opened_count: 22,
    scheduled_at: '2026-11-18T03:00:00Z',
    created_by: '李哲',
  },
];

const msg = (id, status, opened) => ({
  id,
  status,
  campaign_id: 'c3',
  sent_at: '2026-11-12T02:10:00Z',
  first_opened_at: opened ? '2026-11-12T05:20:00Z' : null,
  to_addr: `buyer${id}@example.de`,
  subject: 'Industrial valve solutions',
});
const messages = [
  msg('m1', 'replied', true),
  msg('m2', 'replied', true),
  msg('m3', 'replied', true),
  msg('m4', 'failed', false),
  msg('m5', 'bounced', false),
  msg('m6', 'sent', true),
  msg('m7', 'sent', false),
  msg('m8', 'sent', true),
];

const socialDashboard = {
  totals: { draft: 3, pending: 2, queued: 1, published: 26, failed: 1 },
};
const socialAccounts = [
  { id: 's1', platform: 'LinkedIn', display_name: 'Sanshi Valves', handle: '@sanshi-valves', status: 'connected', follower_count: 4820 },
  { id: 's2', platform: 'YouTube', display_name: 'Sanshi Industrial', handle: '@sanshi', status: 'connected', follower_count: 1260 },
];

const websiteOverview = {
  profile: {
    domain: 'sanshivalve.com',
    brand_name: 'Sanshi Valve',
    launch_status: 'live',
    gsc_status: 'connected',
    ga4_status: 'imported',
  },
  kpis: {
    keywords_total: 86,
    keywords_tracked: 61,
    keywords_top10: 14,
    clicks_28d: 3620,
    impressions_28d: 128400,
    avg_ctr: 2.8,
    geo_prompts: 24,
    geo_checks: 31,
    geo_citation_rate: 19.4,
    gaps: 5,
    pipeline_active: 4,
    published_pages: 23,
    health_score: 78,
  },
  pipeline: { backlog: 6, assigned: 2, drafting: 3, review: 2, approved: 1, published: 23 },
  alerts: [
    { level: 'warn', text: '3 个关键词有搜索量但没有对应落地页' },
    { level: 'info', text: '站点档案已 30 天未更新' },
  ],
  recent_citations: [],
};

(async () => {
  const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1100 } });

  const login = await ctx.request.post(LIVE + '/api/auth/login', {
    data: { username: 'niuguangzu', password: 'Sanshi@2026' },
  });
  const sid = /happyclaw_session=([^;]+)/.exec(login.headers()['set-cookie'] || '')?.[1];
  await ctx.addCookies([{ name: 'happyclaw_session', value: sid, domain: '127.0.0.1', path: '/' }]);

  await ctx.route('**/api/business/mail/campaigns', (r) => r.fulfill({ json: { campaigns } }));
  await ctx.route('**/api/business/mail/messages*', (r) => r.fulfill({ json: { messages } }));
  await ctx.route('**/api/business/mail/config/track-base-url', (r) =>
    r.fulfill({ json: { base_url: 'https://track.sanshivalve.com', verify: { ok: true, reason: 'ok' } } }),
  );
  await ctx.route('**/api/business/social/dashboard', (r) => r.fulfill({ json: socialDashboard }));
  await ctx.route('**/api/business/social/accounts', (r) => r.fulfill({ json: { accounts: socialAccounts } }));
  await ctx.route('**/api/business/website/overview', (r) => r.fulfill({ json: websiteOverview }));

  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(LIVE + '/growth', { waitUntil: 'domcontentloaded' });
  // 首次进入会弹「已恢复连接」toast，等它消失再截图，否则挡住顶栏两个按钮
  await page.waitForTimeout(5500);

  const body = await page.locator('main').innerText();
  const steps = ['搜索曝光', '搜索点击', '邮件触达', '邮件打开', '邮件回复'].filter((s) => body.includes(s));
  const expects = [
    '128,400',
    '3,620',
    '307',
    '195',
    '63.5%',
    '6,080',
    '德国工业阀门 2026 春季开发信',
    '2 条社媒内容待审批',
    '2 封邮件发送失败',
    '78',
  ];
  console.log(
    `/growth(mock) | 漏斗步骤: ${steps.length}/5 | 缺文案: ${
      expects.filter((e) => !body.includes(e)).join(',') || '无'
    } | JS错误: ${errors.length ? errors[0] : '无'}`,
  );

  await page.screenshot({ path: path.join(OUT, '01-growth-top.png') });
  await page.evaluate(() => {
    const el = [...document.querySelectorAll('*')].find(
      (e) => e.scrollHeight > e.clientHeight + 50 && ['auto', 'scroll'].includes(getComputedStyle(e).overflowY),
    );
    if (el) el.scrollTop = el.scrollHeight;
  });
  await page.waitForTimeout(600);
  await page.screenshot({ path: path.join(OUT, '02-growth-bottom.png') });

  await browser.close();
})();
