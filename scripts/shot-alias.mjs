/**
 * 原型 URL 可达性验收（docs/145 §2.0）
 *
 * 原型是 `file:///D:/Downloads/业务经营工作台.html#/xxx`，每一页都能点进去。
 * 我们这边是单页应用，原型里那些「独立 URL」若没登记，会掉进 `*` 兜底 → /chat，
 * 用户点过来就像"页面没了"。这个脚本逐个开原型 URL，确认落到正确页面：
 *
 *   1. /website/keywords → 独立站增长 · 关键词页签
 *   2. /website/audit    → 独立站增长 · 技术体检页签
 *   3. /orders/receivables → 财务 · 应收台账
 *   4. /email 与 /email/campaigns → 邮件营销页
 *   5. /erp/collabs → 询价协作（本项目新补的页面，别被兜底吃掉）
 *
 * 只看「落到哪」，不校验业务数据 —— 数据由各页自己的脚本管。
 */
import { chromium } from 'playwright';

const LIVE = 'http://127.0.0.1:8787';
const CHROME =
  'C:/Users/NEX/AppData/Local/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-win64/chrome-headless-shell.exe';

const results = [];
const check = (name, ok, note = '') => {
  results.push({ name, ok, note });
  console.log(`${ok ? '✓' : '✗'} ${name}${note ? ` — ${note}` : ''}`);
};

const b = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
const ctx = await b.newContext({ viewport: { width: 1560, height: 1000 } });
const login = await ctx.request.post(LIVE + '/api/auth/login', {
  data: { username: 'niuguangzu', password: 'Sanshi@2026' },
});
const sid = /happyclaw_session=([^;]+)/.exec(login.headers()['set-cookie'] || '')?.[1];
await ctx.addCookies([{ name: 'happyclaw_session', value: sid, domain: '127.0.0.1', path: '/' }]);

const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));

/** 打开 URL，返回最终 pathname 与页签选中项 */
async function open(path) {
  await page.goto(LIVE + path, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2600);
  return page.evaluate(() => {
    // 板块悬浮栏上被标为当前页的那个标签（原型 subnav 的 active 项）
    const navActive =
      document
        .querySelector('nav[aria-label="业务经营板块导航"] a[aria-current="page"]')
        ?.textContent?.trim() || '';
    const pageTab =
      document.querySelector('[role="tab"][aria-selected="true"]')?.textContent?.trim() || '';
    return {
      path: location.pathname,
      nav: navActive,
      pageTab,
      hasBody: (document.body.innerText || '').trim().length > 120,
    };
  });
}

const CASES = [
  { path: '/website/keywords', wantPath: '/website/keywords', want: '关键词', via: 'tab' },
  { path: '/website/audit', wantPath: '/website/audit', want: '技术体检', via: 'tab' },
  { path: '/erp/collabs', wantPath: '/erp/collabs', want: '询价协作', via: 'nav' },
  { path: '/orders/receivables', wantPath: '/finance/receivables', want: '应收台账', via: 'nav' },
  { path: '/email', wantPath: '/email-business', want: '邮件营销', via: 'nav' },
  { path: '/email/campaigns', wantPath: '/email-business', want: '邮件营销', via: 'nav' },
];

for (const c of CASES) {
  const r = await open(c.path);
  check(`${c.path} → ${c.wantPath}`, r.path === c.wantPath, r.path);
  check(`${c.path} 不是空页/兜底`, r.hasBody);
  const got = c.via === 'nav' ? r.nav : r.pageTab;
  check(`${c.path} 落在「${c.want}」`, got.includes(c.want), got || '(无选中项)');
}

const realErrors = errors.filter((e) => !/favicon|net::ERR_|401|403/i.test(e));
check('console 无 JS 错误', realErrors.length === 0, realErrors.slice(0, 2).join(' | '));

/* ---- /crm/customers/new：原型是独立新建页，我们是 Dialog，进来要自动打开 ---- */
await page.goto(LIVE + '/crm/customers/new', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(3000);
check(
  '/crm/customers/new 不是「没有找到该客户」的伪详情',
  !(await page.evaluate(() => document.body.innerText)).includes('没有找到该客户'),
);
check(
  '/crm/customers/new 落到客户列表',
  (await page.evaluate(() => location.pathname)) === '/crm/customers',
  await page.evaluate(() => location.pathname),
);
const dialogOpen = await page.evaluate(() => {
  const d = document.querySelector('[role="dialog"]');
  return Boolean(d && (d.textContent || '').includes('客户'));
});
check('/crm/customers/new 自动打开新建表单', dialogOpen);

/* ---- 权限页两个老入口：我们的权限矩阵在设置页的 org-permissions 页签 ---- */
for (const p of ['/crm/permissions', '/settings/permissions']) {
  await page.goto(LIVE + p, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2400);
  const r = await page.evaluate(() => ({
    path: location.pathname,
    search: location.search,
    len: document.body.innerText.trim().length,
  }));
  check(`${p} → /settings?tab=org-permissions`, r.path === '/settings', `${r.path}${r.search}`);
  check(`${p} 落在权限页签`, r.search.includes('org-permissions'), r.search);
  check(`${p} 不是空页`, r.len > 120, `${r.len} 字符`);
}

await b.close();
const failed = results.filter((x) => !x.ok);
console.log(`\n通过 ${results.length - failed.length}/${results.length}`);
if (failed.length) {
  console.log('失败：' + failed.map((f) => f.name).join(' / '));
  process.exit(1);
}
