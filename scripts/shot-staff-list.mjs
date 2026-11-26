// 列表页 / 智能应用页 冒烟（Playwright）
//
// 用法：node scripts/shot-staff-list.mjs
// 断言口径见 docs/194 §4（列表页）与 §2（/apps 本机自带）。
import { chromium } from 'playwright';

const BASE = process.env.BASE_URL || 'http://127.0.0.1:8787';
const CHROME =
  process.env.CHROME_PATH ||
  `${process.env.LOCALAPPDATA}/ms-playwright/chromium-1254/chrome-win64/chrome.exe`;

const results = [];
const check = (ok, label) => {
  results.push({ ok, label });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`);
};

const browser = await chromium.launch({ executablePath: CHROME });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const jsErrors = [];
page.on('pageerror', (e) => jsErrors.push(e.message));

await page.goto(`${BASE}/login`);
await page.getByPlaceholder('请输入用户名').fill('niuguangzu');
await page.getByPlaceholder('请输入密码').fill('Sanshi@2026');
await page.locator('button[type="submit"]').first().click();
await page.waitForFunction(() => !location.pathname.includes('login'), null, {
  timeout: 30000,
});

/* ── 列表页 ── */
await page.goto(`${BASE}/digital-staff`, { waitUntil: 'networkidle' });
await page.waitForTimeout(1200);

const cardCount = await page.locator('.nc-roster-card').count();
check(cardCount > 0, `列表页渲染出卡片（${cardCount} 张）`);

const sectionCount = await page.locator('.nc-roster-section').count();
const anchorCount = await page.locator('.nc-roster-anchors button').count();
check(sectionCount > 0, `按环节分区（${sectionCount} 个分区）`);
check(anchorCount === sectionCount + 1, `锚点 = 分区数 + 全部（${anchorCount}）`);

// 卡片上不该再有完成度角标。「备料」单独不查：它是供应链采购环节的正常业务词
// （分区提示「备料、比价、算运费」），原角标是「备料/暂缓」这个拼接形态。
const cardText = await page.locator('.nc-roster-body').innerText();
const banned = ['可演', '承接', '待排查', '暂缓', '备料/'];
const hit = banned.filter((w) => cardText.includes(w));
check(hit.length === 0, `卡片上无完成度角标（命中：${hit.join('/') || '无'}）`);

await page.screenshot({ path: 'output/staff-pages/list-v2-top.png' });

// 锚点跳转：点最后一个环节，看它是否进入视口
const lastAnchor = page.locator('.nc-roster-anchors button').last();
const lastLabel = (await lastAnchor.innerText()).split('\n')[0];
await lastAnchor.click();
await page.waitForTimeout(900);
const inView = await page
  .locator('.nc-roster-section')
  .last()
  .evaluate((el) => {
    const r = el.getBoundingClientRect();
    return r.top < window.innerHeight && r.bottom > 0;
  });
check(inView, `点锚点「${lastLabel}」滚到对应分区`);
await page.screenshot({ path: 'output/staff-pages/list-v2-bottom.png' });

// 点「全部」应回到顶部（页面主体滚在 main 里，不是 window）
await page.locator('.nc-roster-anchors button').first().click();
await page.waitForTimeout(900);
const backToTop = await page
  .locator('.nc-roster-section')
  .first()
  .evaluate((el) => {
    const r = el.getBoundingClientRect();
    return r.top > 0 && r.top < 420;
  });
check(backToTop, '点「全部」回到顶部');

// 搜索收窄
const search = page.locator('.nc-roster-tools input');
await search.fill('报价');
await page.waitForTimeout(700);
const filtered = await page.locator('.nc-roster-card').count();
check(filtered > 0 && filtered < cardCount, `搜索「报价」收窄到 ${filtered} 张（原 ${cardCount}）`);
await page.screenshot({ path: 'output/staff-pages/list-v2-search.png' });
await search.fill('');

/* ── 智能应用页 ── */
await page.goto(`${BASE}/apps`, { waitUntil: 'networkidle' });
await page.waitForTimeout(1200);
const appsText = await page.locator('body').innerText();
for (const word of ['本机自带', '平台接入', '邮件营销', '社媒运营', '独立站增长', '智能ERP']) {
  check(appsText.includes(word), `/apps 含「${word}」`);
}
await page.screenshot({ path: 'output/staff-pages/apps-v2.png', fullPage: true });

// 本机自带三张卡能点进对应页
const builtinLinks = await page
  .locator('a[href="/email-business"], a[href="/social"], a[href="/website"]')
  .count();
check(builtinLinks >= 3, `/apps 三个本机应用都有入口（${builtinLinks} 个）`);

check(jsErrors.length === 0, `无 JS 报错（${jsErrors.slice(0, 2).join(' | ') || '无'}）`);

await browser.close();

const failed = results.filter((r) => !r.ok).length;
console.log(`\n${failed === 0 ? '全部通过' : `${failed} 项失败`}（${results.length} 项）`);
process.exit(failed === 0 ? 0 : 1);
