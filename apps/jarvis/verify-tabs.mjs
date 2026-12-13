/**
 * docs/248 · 参赛原型四 tab 复刻验收
 * 静态检查：文件齐全 / 色值收口 / 无假功能 / 导航接线
 * 真浏览器：登录后逐页打开、三表真数据、todo 新建与勾选、导出与二期提示
 * 用法：node apps/jarvis/verify-tabs.mjs
 * 前置：8787 / 3001 / 8904 均在跑。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BASE = process.env.PLATFORM_BASE || 'http://localhost:8787';
const APP = process.env.APP_BASE || 'http://localhost:8904';
const PUB = path.join(HERE, 'public');
const PAGES = ['memory', 'todo', 'tools', 'settings'];

const results = [];
const ck = (name, ok, detail) => {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
};

// ── 静态 ─────────────────────────────────────────────────────
for (const f of ['tabs.css', 'tabs.js', 'memory.html', 'todo.html', 'tools.html', 'settings.html']) {
  ck(`${f} 存在`, fs.existsSync(path.join(PUB, f)));
}
const css = fs.readFileSync(path.join(PUB, 'tabs.css'), 'utf8');
const rootStart = css.indexOf(':root {');
const rootEnd = css.indexOf('\n}', rootStart);
const hexOutside = css.split('\n').map((l, i) => ({ i: i + 1, l }))
  .filter((x) => /#[0-9a-fA-F]{3,8}\b/.test(x.l) && !(x.i > css.slice(0, rootStart).split('\n').length && x.i < css.slice(0, rootEnd).split('\n').length + 1));
ck('共享 CSS 色值只在 :root', hexOutside.length === 0, hexOutside.slice(0, 4).map((x) => x.i).join(','));

for (const p of PAGES) {
  const html = fs.readFileSync(path.join(PUB, `${p}.html`), 'utf8');
  ck(`${p} 引用共享样式与脚本`, html.includes('./tabs.css') && html.includes('./tabs.js'));
  ck(`${p} 内联样式无硬编码 hex`, !/<style>[\s\S]*?#[0-9a-fA-F]{3,8}\b/.test(html));
  ck(`${p} 有页面切换入口`, html.includes('id="nav-btn"') && html.includes('id="nav-menu"'));
  ck(`${p} 未登录时内容隐藏`, /id="wrap"[^>]*class="[^"]*hidden/.test(html) || /class="[^"]*hidden[^"]*"[^>]*id="wrap"/.test(html));
}
const memHtml = fs.readFileSync(path.join(PUB, 'memory.html'), 'utf8');
ck('记忆页有长期画像卡（docs/255）',
  memHtml.includes('id="profile"') && memHtml.includes('id="tagcloud"') && memHtml.includes('id="p-mem"'));
const toolsHtml = fs.readFileSync(path.join(PUB, 'tools.html'), 'utf8');
ck('未照搬「19 个可用工具」', !toolsHtml.includes('19 个可用工具'));
ck('工具页区分可用/二期', toolsHtml.includes("'ready'") && toolsHtml.includes("'later'"));
const settingsHtml = fs.readFileSync(path.join(PUB, 'settings.html'), 'utf8');
ck('设置页无真实可切换开关', !/addEventListener\(['"]change['"]/.test(settingsHtml) && !/\.checked\s*=/.test(settingsHtml));
ck('设置页有真实导出入口', settingsHtml.includes('id="export-btn"'));

const indexHtml = fs.readFileSync(path.join(PUB, 'index.html'), 'utf8');
ck('聊天页抽屉接入四页', PAGES.every((p) => indexHtml.includes(`id="nav-${p}"`)));
ck('查看记忆胶囊指向 memory.html', /id="cap-memory"[^\n]*location\.href\s*=\s*APP_PREFIX\s*\+\s*'\/memory\.html'/.test(indexHtml)
  || /cap-memory'\)\.addEventListener[\s\S]{0,120}\/memory\.html/.test(indexHtml));
ck('挂载前缀推导已通用化', /if \(\/\\\.\?html\$\/\.test/.test(indexHtml) || /\\\.html\$\/\.test\(p\)/.test(indexHtml));

// ── 真浏览器 ─────────────────────────────────────────────────
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, acceptDownloads: true });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e).slice(0, 140)));

try {
  const login = await ctx.request.post(`${BASE}/dev/login`, { data: { username: 'dev_admin', org_id: 'sanshi' } });
  const body = await login.json().catch(() => ({}));
  ck('前台登录', login.ok() && body.ok, `HTTP ${login.status()}`);
  await page.goto(`${APP}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#input', { timeout: 20_000 }).catch(() => {});

  for (const p of PAGES) {
    errors.length = 0;
    await page.goto(`${APP}/${p}.html`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#wrap:not(.hidden)', { timeout: 20_000 }).catch(() => {});
    const visible = await page.locator('#wrap:not(.hidden)').count();
    ck(`${p} 登录后内容可见`, visible === 1, `实测 ${visible}`);
    const menuItems = await page.locator('#nav-menu a').count();
    ck(`${p} 菜单含 7 个入口（docs/255 加概览）`, menuItems === 7, `实测 ${menuItems}`);
    const hasOverview = await page.locator('#nav-menu a[data-page="overview"]').count();
    ck(`${p} 菜单含概览入口`, hasOverview === 1, `实测 ${hasOverview}`);
    ck(`${p} 无脚本异常`, errors.length === 0, errors.slice(0, 2).join(' | ') || '无');
  }

  // memory
  await page.goto(`${APP}/memory.html`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#wrap:not(.hidden)');
  await page.waitForTimeout(800);
  const cats = await page.locator('#chips .chip').count();
  ck('记忆页 7 个分类', cats === 7, `实测 ${cats}`);
  const foot = await page.locator('#foot').textContent().catch(() => '');
  ck('记忆页统计来自三表', /共 \d+ 条/.test(foot || ''), (foot || '').slice(0, 60));

  // todo：新建 → 列表出现 → 勾选完成
  await page.goto(`${APP}/todo.html`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#wrap:not(.hidden)');
  await page.waitForTimeout(600);
  ck('待办页三数字统计', (await page.locator('#stats .stat').count()) === 3);
  const title = `验收任务 ${new Date().toISOString().slice(11, 19)}`;
  await page.click('#add-btn');
  await page.fill('#f-title', title);
  await page.click('#f-save');
  await page.waitForTimeout(800);
  const row = page.locator('.todo-item', { hasText: title });
  ck('新建待办立即上屏', (await row.count()) > 0, `实测 ${await row.count()}`);
  const beforeDone = Number((await page.locator('#stats .stat b').nth(2).textContent()) || 0);
  await row.locator('input[type=checkbox]').first().check();
  await page.waitForTimeout(900);
  const afterDone = Number((await page.locator('#stats .stat b').nth(2).textContent()) || 0);
  ck('勾选后已完成 +1', afterDone === beforeDone + 1, `${beforeDone} → ${afterDone}`);

  // tools
  await page.goto(`${APP}/tools.html`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#wrap:not(.hidden)');
  const readyCount = await page.locator('.tool-item.ready').count();
  const laterCount = await page.locator('.tool-item.disabled').count();
  ck('工具页有真实可用能力', readyCount >= 5, `ready=${readyCount}`);
  ck('工具页二期项明确标注', laterCount >= 5, `later=${laterCount}`);
  await page.locator('.tool-item.disabled').first().click();
  await page.waitForTimeout(200);
  ck('二期工具点击只提示不跳转', /二期/.test((await page.locator('#toast').textContent()) || ''), page.url().split('/').pop());

  // settings：导出真下载 + 假开关只提示
  await page.goto(`${APP}/settings.html`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#wrap:not(.hidden)');
  const dl = page.waitForEvent('download', { timeout: 8000 }).catch(() => null);
  await page.click('#export-btn');
  const download = await dl;
  ck('导出数据真实下载', !!download && /jarvis-data\.json/.test(download.suggestedFilename()),
    download ? download.suggestedFilename() : '无下载');
  await page.locator('[data-soon="深色模式"]').click();
  await page.waitForTimeout(200);
  ck('假开关点击只提示', /二期/.test((await page.locator('#toast').textContent()) || ''));
} catch (e) {
  ck('真浏览器验收未抛异常', false, String(e).slice(0, 200));
} finally {
  await browser.close();
}

console.log('RESULT', results.filter(Boolean).length + '/' + results.length);
process.exit(results.every(Boolean) ? 0 : 1);
