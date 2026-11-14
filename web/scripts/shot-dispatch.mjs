/**
 * 跨组织派活页面验收：分别以「派单方」和「承接方」身份打开 /admin/dispatch。
 * 用法：node scripts/shot-dispatch.mjs
 */
import { chromium } from 'playwright';

const CHROME =
  process.env.E2E_CHROME ||
  'C:/Users/NEX/AppData/Local/ms-playwright/chromium-1254/chrome-win64/chrome.exe';
const BASE = process.env.SHOT_BASE || 'http://127.0.0.1:8787';

const CASES = [
  { tag: 'sender', user: 'niuguangzu', pass: 'Sanshi@2026', label: '派单方（三施智造 / 平台）' },
  { tag: 'receiver', user: 'odoo_owner', pass: 'Odoo@2026', label: '承接方（Odoo 事业部）' },
];

const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });

for (const c of CASES) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push(String(e).slice(0, 160)));

  await page.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded' });
  const st = await page.evaluate(
    ([u, p]) =>
      fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: u, password: p }),
      }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) })),
    [c.user, c.pass],
  );
  console.log(`\n=== ${c.label} ===`);
  console.log('login:', st.status, '| org_id:', st.body?.user?.org_id ?? '(none)', '| role:', st.body?.user?.role);

  await page.goto(`${BASE}/admin/dispatch`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(4500);

  const txt = await page.evaluate(() => document.body.innerText);
  const lines = txt.split('\n').map((s) => s.trim()).filter(Boolean);
  console.log('页面标题区:', lines.slice(0, 6).join(' | '));
  console.log('含「派给我的」:', txt.includes('派给我的'));
  console.log('含「我派出去的」:', txt.includes('我派出去的'));
  console.log('含「跨组织派活」:', txt.includes('跨组织派活'));
  console.log('关键数据行:', lines.filter((l) => /Odoo|询价|待承接|已交付|进行中/.test(l)).slice(0, 6).join(' ‖ ') || '(无)');
  if (errs.length) console.log('页面报错:', errs.slice(0, 3));

  await page.screenshot({ path: `.shots/dispatch-${c.tag}.png`, fullPage: true });
  await ctx.close();
}

await browser.close();
console.log('\n截图: .shots/dispatch-sender.png / dispatch-receiver.png');
