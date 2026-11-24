/**
 * 两个详情页版式验收（docs/145 §2.1 收尾：socialPostDetailPage / emailCampaignDetailPage）
 *
 * 本地真实库里 posts / campaigns 都是 0 条，所以用 Playwright route 注入最小样例，
 * 只验版式和「不编数」，不写库、不改服务端。
 * 检查点：hero + 4 KPI + 4 页签；无数据源的区块必须明确空态；
 * 原型截图里的样例文案（09:12、张弛、1 笔逾期 2 天）不能出现。
 */
import { chromium } from 'playwright';

const LIVE = 'http://127.0.0.1:8787';
const CHROME =
  'C:/Users/NEX/AppData/Local/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-win64/chrome-headless-shell.exe';

const POST = {
  id: 'post-verify-1',
  account_id: 'acc-verify-1',
  content: '阀门出口报价跟进：请确认规格与交期',
  hashtags: '#valve #rfq',
  language: 'en',
  target_market: '欧洲',
  related_customer_id: null,
  source_kind: 'manual',
  source_note: '',
  status: 'queued',
  fail_reason: null,
  scheduled_at: '2026-11-25T09:00:00.000Z',
  published_at: null,
  post_url: null,
  created_at: '2026-11-24T08:00:00.000Z',
  updated_at: '2026-11-24T08:00:00.000Z',
};
// 必须是**后端原始行**：loadMailBoardFromApi 会把原始字段映射成 MailCampaignCard，
// 直接喂卡片形状会被二次映射，除 name/status 外全部丢失（踩过一次）。
const CAMPAIGN = {
  id: 'CMP-VERIFY-1',
  name: '欧洲阀门客户首轮开发',
  subject: 'A/B 级客户',
  per_minute_limit: 0,
  daily_limit: 10,
  scheduled_at: '2026-11-25T09:00:00.000Z',
  sent_count: 120,
  opened_count: 24,
  total_recipients: 150,
  pending_count: 30,
  suppressed_count: 2,
  status: 'pending_approval',
  created_by: 'niuguangzu',
};

const results = [];
const check = (name, ok, note = '') => {
  results.push({ name, ok, note });
  console.log(`${ok ? '✓' : '✗'} ${name}${note ? ` — ${note}` : ''}`);
};

const b = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
const ctx = await b.newContext({ viewport: { width: 1560, height: 1100 } });
const login = await ctx.request.post(LIVE + '/api/auth/login', {
  data: { username: 'niuguangzu', password: 'Sanshi@2026' },
});
const sid = /happyclaw_session=([^;]+)/.exec(login.headers()['set-cookie'] || '')?.[1];
await ctx.addCookies([{ name: 'happyclaw_session', value: sid, domain: '127.0.0.1', path: '/' }]);

const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));

// 只在本次浏览器里注入，不真建数据
await page.route('**/api/business/social/posts*', async (route) => {
  await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ posts: [POST] }) });
});
await page.route('**/api/business/social/accounts*', async (route) => {
  await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ accounts: [{ id: 'acc-verify-1', platform: 'linkedin', display_name: '公司主页', handle: null, status: 'active', follower_count: null, note: null, created_at: '' }] }) });
});
await page.route('**/api/business/mail/campaigns*', async (route) => {
  await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ campaigns: [CAMPAIGN] }) });
});

async function open(path) {
  await page.goto(LIVE + path, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2800);
  return page.evaluate(() => ({
    path: location.pathname,
    text: document.body.innerText || '',
    tabs: [...document.querySelectorAll('[role="tab"]')].map((t) => t.textContent?.trim()),
  }));
}

/* ---- 社媒内容详情 ---- */
const sp = await open('/social/posts/post-verify-1');
check('社媒详情：路径保持', sp.path === '/social/posts/post-verify-1', sp.path);
check('社媒详情：显示真值文案', sp.text.includes('阀门出口报价跟进'));
check('社媒详情：显示真值账号', sp.text.includes('公司主页'));
check('社媒详情：显示真值市场', sp.text.includes('欧洲'));
for (const t of ['内容概览', '平台版本', '审批与发布', '评论']) {
  check(`社媒详情：页签「${t}」`, sp.tabs.some((x) => x?.includes(t)), sp.tabs.join(' / '));
}
check('社媒详情：4 指标齐', ['状态', '平台账号', '计划发布', '实际发布'].every((k) => sp.text.includes(k)));
check('社媒详情：数据表现说明缺回传', sp.text.includes('没有回传统计'));
check('社媒详情：不出现样例时间线', !/09:30|14:30|16:00/.test(sp.text));
// 评论说明在「评论」页签里，要先切过去
await page.getByRole('tab', { name: '评论' }).click();
await page.waitForTimeout(300);
const spComments = await page.evaluate(() => document.body.innerText || '');
check('社媒详情：评论说明未接入', spComments.includes('没有接入评论回传'));

await page.screenshot({ path: '.shots/details/01-social-post.png' });

/* ---- 邮件活动详情 ---- */
const mc = await open('/email/campaigns/CMP-VERIFY-1');
check('活动详情：路径保持', mc.path === '/email/campaigns/CMP-VERIFY-1', mc.path);
check('活动详情：显示真值活动名', mc.text.includes('欧洲阀门客户首轮开发'));
check('活动详情：显示真值收件人数', mc.text.includes('150 位收件人'));
check('活动详情：显示真值已发送', mc.text.includes('120'));
await page.screenshot({ path: '.shots/details/02-mail-campaign.png' });
for (const t of ['概览', '数据报告', '收件人', '审批与记录']) {
  check(`活动详情：页签「${t}」`, mc.tabs.some((x) => x?.includes(t)), mc.tabs.join(' / '));
}
check('活动详情：4 KPI 齐', ['已发送', '打开数', '回复率', '收件人'].every((k) => mc.text.includes(k)));
check('活动详情：邮件内容说明缺字段', mc.text.includes('没有保存主题与正文'));
check('活动详情：审批轨迹不编造', mc.text.includes('不编造审批时间线'));
// 收件人说明在「收件人」页签里
await page.getByRole('tab', { name: '收件人' }).click();
await page.waitForTimeout(300);
const mcRecipients = await page.evaluate(() => document.body.innerText || '');
check('活动详情：收件人说明缺明细', mcRecipients.includes('没有逐人明细接口'));
check('活动详情：不出现原型样例客户', !/Hansa|09:12/.test(mc.text));

/* ---- 不存在时给明确提示，不是 404/兜底 ---- */
const nf = await open('/social/posts/not-exist-xyz');
check('不存在的帖子：明确说明', nf.text.includes('没有找到这条社媒内容'));
const nf2 = await open('/email/campaigns/not-exist-xyz');
check('不存在的活动：明确说明', nf2.text.includes('没有找到这个邮件活动'));

const realErrors = errors.filter((e) => !/favicon|net::ERR_|401|403/i.test(e));
check('console 无 JS 错误', realErrors.length === 0, realErrors.slice(0, 2).join(' | '));

await b.close();
const failed = results.filter((x) => !x.ok);
console.log(`\n通过 ${results.length - failed.length}/${results.length}`);
if (failed.length) {
  console.log('失败：' + failed.map((f) => f.name).join(' / '));
  process.exit(1);
}
