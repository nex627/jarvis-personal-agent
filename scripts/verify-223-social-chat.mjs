import { chromium } from 'playwright';

const BASE = process.env.VERIFY_BASE || 'https://erp.sanshiai.com/base-test';
const APP = `${BASE}/app/social-growth`;
const USER = process.env.VERIFY_USER || 'dev_buyer';
const ORG = process.env.VERIFY_ORG || 'sszz';

const results = [];
const check = (name, ok, detail = '') => {
  results.push(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`);
};

const login = await fetch(`${BASE}/dev/login`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ username: USER, org_id: ORG }),
});
const cookie = (login.headers.getSetCookie?.() || [])
  .map((c) => c.split(';')[0])
  .find((c) => c.startsWith('base_sid='));
check('dev/login 200', login.status === 200 && !!cookie, `status=${login.status}`);
if (!cookie) {
  console.log(results.join('\n'));
  process.exit(1);
}

const browser = await chromium.launch({ headless: true, channel: 'chrome' });
const ctx = await browser.newContext({ ignoreHTTPSErrors: true });
const url = new URL(BASE);
await ctx.addCookies([{ name: 'base_sid', value: cookie.split('=')[1], domain: url.hostname, path: '/' }]);
const page = await ctx.newPage();

const net = [];
page.on('response', (r) => {
  const u = r.url();
  if (/embed\/chat|api\//.test(u)) net.push(`${r.status()} ${u}`);
});
page.on('pageerror', (e) => net.push(`PAGE_ERR ${String(e).slice(0, 160)}`));

await page.goto(`${APP}/auth/start`, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
await page.waitForTimeout(3000);

await page.goto(`${APP}/chat`, { waitUntil: 'domcontentloaded', timeout: 45000 });
await page.waitForTimeout(8000);

const safe = async (fn, fallback) => {
  try {
    return await page.evaluate(fn);
  } catch (e) {
    net.push(`EVAL_ERR ${String(e).slice(0, 120)}`);
    return fallback;
  }
};

const bodyText = await safe(() => document.body?.innerText || '', '');
const iframes = await safe(
  () => Array.from(document.querySelectorAll('iframe')).map((f) => f.src),
  [],
);
const scripts = await safe(
  () => Array.from(document.querySelectorAll('script[src]')).map((s) => s.src),
  [],
);

check('未出现「拿不到对话地址」', !bodyText.includes('拿不到对话地址'), bodyText.includes('对话没能打开') ? '页面显示对话没能打开' : '');
check('页面有 iframe（对话区）', iframes.length > 0, `count=${iframes.length}`);
check('iframe 指向平台 /chat', iframes.some((s) => /\/chat\?embed=1/.test(s)), iframes.join(',') || 'none');
const EXPECT_IFRAME = `${BASE}/chat?embed=1`;
check('iframe 指向平台公网地址（无内网端口）', iframes.every((s) => s === EXPECT_IFRAME), iframes.join(',') || 'none');
check(
  '加载的是新产物',
  scripts.some((s) => /assets\/index-[A-Za-z0-9_-]+\.js/.test(s) && !s.includes('HLUTtPIL')),
  scripts.filter((s) => s.includes('index-')).join(','),
);
check(
  'embed/chat 返回 200',
  net.some((l) => l.startsWith('200') && l.includes('embed/chat')),
  net.filter((l) => l.includes('embed/chat')).join(' | ') || 'no call',
);

console.log('=== FINAL URL ===\n' + page.url());
console.log('=== 页面文本（前 300）===\n' + bodyText.slice(0, 300));
console.log('=== 关键网络 ===\n' + net.slice(-25).join('\n'));
console.log('=== 结果 ===\n' + results.join('\n'));

await page.screenshot({ path: 'D:/dev/sanshi-base-dev/.shots/social-fixed.png', fullPage: false });
await browser.close();
