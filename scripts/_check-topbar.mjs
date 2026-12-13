// 验收 docs/201 §15：自动化 / 运行记录 从页内页签搬到顶栏。
import { chromium } from 'playwright';
import path from 'node:path';

const EXE = path.join(
  process.env.LOCALAPPDATA,
  'ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-win64/chrome-headless-shell.exe',
);
const OUT = path.join(process.cwd(), '.shots', 'topbar');

const pass = [];
const fail = [];
const chk = (label, ok, extra = '') => {
  (ok ? pass : fail).push(label + (ok || !extra ? '' : `（${extra}）`));
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${ok || !extra ? '' : ` — ${extra}`}`);
};

const browser = await chromium.launch({ executablePath: EXE });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });

try {
  await page.goto('http://127.0.0.1:8787/login', { waitUntil: 'domcontentloaded' });
  await page.locator('input[type="text"], input[name="username"]').first().fill('niuguangzu');
  await page.locator('input[type="password"]').first().fill('admin123');
  await page.locator('button[type="submit"]').first().click();
  await page.waitForTimeout(2600);

  // ---------- 1. 顶栏出现两个 tab ----------
  await page.goto('http://127.0.0.1:8787/automation', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2600);

  const nav = page.locator('nav[aria-label="自动化板块导航"]');
  chk('顶栏出现「自动化板块导航」', (await nav.count()) === 1);

  const navTabs = await nav.locator('a').allInnerTexts();
  chk('顶栏 tab 为 自动化 / 运行记录', navTabs.join('|') === '自动化|运行记录', navTabs.join(' / '));

  // 顶栏 sticky 位置在页面内容之前
  const navTop = await nav.evaluate((el) => el.getBoundingClientRect().top);
  chk('顶栏贴在滚动区顶部（top≈0）', Math.abs(navTop) < 4, String(Math.round(navTop)));

  // ---------- 2. 页内页签条已删 ----------
  const innerViews = await page.locator('[data-auto-views]').count();
  chk('页内无页签条（data-auto-views 不存在）', innerViews === 0, String(innerViews));

  // ---------- 3. 当前项高亮 ----------
  const active1 = await nav
    .locator('a[aria-current="page"]')
    .innerText()
    .catch(() => '');
  chk('/automation 高亮「自动化」', active1 === '自动化', active1);

  // ---------- 4. 点「运行记录」切页 ----------
  await nav.getByRole('link', { name: '运行记录' }).click();
  await page.waitForTimeout(1800);
  chk('URL 变为 /automation/runs', page.url().endsWith('/automation/runs'), page.url());

  const active2 = await page
    .locator('nav[aria-label="自动化板块导航"] a[aria-current="page"]')
    .innerText()
    .catch(() => '');
  chk('「运行记录」高亮', active2 === '运行记录', active2);

  const hasRunsTable = await page.evaluate(() =>
    document.body.innerText.includes('运行历史'),
  );
  chk('内容切到运行记录（出现「运行历史」）', hasRunsTable);

  await page.screenshot({ path: path.join(OUT, 'runs.png') });

  // ---------- 5. 旧链接兼容 ----------
  await page.goto('http://127.0.0.1:8787/automation?tab=runs', {
    waitUntil: 'domcontentloaded',
  });
  await page.waitForTimeout(2000);
  chk(
    '?tab=runs 跳到 /automation/runs',
    page.url().endsWith('/automation/runs'),
    page.url(),
  );

  await page.goto('http://127.0.0.1:8787/automation?tab=approvals', {
    waitUntil: 'domcontentloaded',
  });
  await page.waitForTimeout(2000);
  chk('?tab=approvals 落到 /automation', page.url().endsWith('/automation'), page.url());

  await page.goto('http://127.0.0.1:8787/tasks', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2000);
  chk('/tasks 落到 /automation', page.url().endsWith('/automation'), page.url());

  // ---------- 6. 回到列表截图 ----------
  await page.goto('http://127.0.0.1:8787/automation', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2200);
  await page.screenshot({ path: path.join(OUT, 'list.png') });
} finally {
  await browser.close();
  console.log(`\n通过 ${pass.length} / ${pass.length + fail.length}`);
  if (fail.length) {
    console.log('FAIL:');
    fail.forEach((f) => console.log('  - ' + f));
    process.exitCode = 1;
  }
}
