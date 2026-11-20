/**
 * W1 验收：应用外壳与基础状态（docs/weave/70 号 · 69 号 W1）
 *
 * 两段：
 *   A. 静态门禁 R8 —— 外壳归工厂，应用不得自绘顶栏、不得自己撑全屏、不得硬编码颜色
 *   B. 浏览器实测 —— 侧栏顶(返回)/底(账户)在不在、无右侧顶栏、六状态、窄屏响应式
 *   2026-11-19 布局调整：右侧固定顶栏拆除；返回工作台移到侧栏顶，账户移到侧栏底。
 *   2026-11-19 补充：通知铃铛去掉（无独立通知界面，原指向 /handoff 派活页会跳离应用）。
 *
 *   node scripts/verify-shell.mjs
 *
 * 副本演练：复制库 → 临时端口实例 → 全部在副本上跑 → finally 恢复配置/删副本/关进程。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { bootstrapPerm } from './lib/perm-bootstrap.mjs';
import { chromium } from 'playwright';

const root = process.cwd();
const cfgPath = path.join(root, 'config/instance.dev.json');
const origText = fs.readFileSync(cfgPath, 'utf8');
const cfg = JSON.parse(origText);
const testDbRel = 'data/mock/_test-verify-shell.db';
const testDb = path.join(root, testDbRel);
const PORT = Number(process.env.VERIFY_PORT || (9000 + Math.floor(Math.random() * 60)));
const BASE = `http://127.0.0.1:${PORT}`;
const SHOT_DIR = path.join(root, '.shots');
const CHROME = process.env.CHROME
  || 'C:/Users/NEX/AppData/Local/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-win64/chrome-headless-shell.exe';

if (!fs.existsSync(SHOT_DIR)) fs.mkdirSync(SHOT_DIR, { recursive: true });

let pass = 0, failCount = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('  ok  ' + name); }
  else { failCount++; console.log('  FAIL ' + name + (extra ? ' — ' + extra : '')); }
};
const skip = (name, why) => { console.log('  --  ' + name + '（跳过：' + why + '）'); };

/* ── A. 静态门禁 R8 ─────────────────────────────────────────────────── */
function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(tsx?|jsx?)$/.test(e.name)) out.push(p);
  }
  return out;
}

const factoryDir = path.join(root, 'web/src/factory');
const files = walk(factoryDir).map((f) => ({
  rel: path.relative(root, f).replaceAll('\\', '/'),
  text: fs.readFileSync(f, 'utf8'),
}));
const SHELL = 'web/src/factory/shell/AppShell.tsx';
const appFiles = files.filter((f) => !f.rel.startsWith('web/src/factory/shell/'));

/**
 * 扫源码前先剥注释：规范文档式的注释里会举例写 `#216554`、`text-[14.5px]`，
 * 那是「不许这样写」的说明，不是违规本身。注释剥掉后，R8-3/R8-6 只判真实代码。
 */
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(?<!:)\/\/[^\n]*/g, '');

console.log('[A] 静态门禁 R8');
const hScreenApp = appFiles.filter((f) => /h-screen/.test(f.text)).map((f) => f.rel);
check('R8-1 h-screen 只出现在外壳', hScreenApp.length === 0, hScreenApp.join(', '));

const topbarApp = appFiles.filter((f) => /返回工作台|aria-label="应用外壳顶栏"/.test(f.text)).map((f) => f.rel);
check('R8-2 应用页不自绘顶栏/返回', topbarApp.length === 0, topbarApp.join(', '));

const hexApp = files.filter((f) => /#[0-9a-fA-F]{6}\b/.test(stripComments(f.text))).map((f) => f.rel);
check('R8-3 无硬编码十六进制颜色', hexApp.length === 0, hexApp.join(', '));

check('R8-4 外壳文件存在且导出 AppShell', fs.readFileSync(path.join(root, SHELL), 'utf8').includes('export function AppShell'));
check('R8-5 六状态组件齐全',
  ['AppLoading', 'AppEmpty', 'AppNoPermission', 'AppDegraded', 'AppPartialHint', 'AppReadonlyNote']
    .every((n) => fs.readFileSync(path.join(root, 'web/src/factory/shell/states.tsx'), 'utf8').includes(`export function ${n}`)));

// R8-6：字号只许 Semi 阶（70 号 §三：20/16/14/13/12）。允许自造的中间值，第二个应用就会写 14.5。
// 数值出处：console/tokens.css（Semi Design 2.80.0 真实 token）。
const TIERS = new Set(['36', '28', '20', '16', '14', '13', '12']);
const offTier = [];
for (const f of files) {
  for (const m of stripComments(f.text).matchAll(/\btext-\[(\d+(?:\.\d+)?)px\]/g)) {
    if (!TIERS.has(m[1])) offTier.push(`${f.rel} → text-[${m[1]}px]`);
  }
}
check('R8-6 字号只在 Semi 阶（20/16/14/13/12）', offTier.length === 0, offTier.join('; '));

// R8-7：失败必须按 code 分类渲染。403 落进「底座异常」= 让用户重试一件永远不会成功的事。
const gpSrc = (files.find((f) => f.rel === 'web/src/factory/GenericAppPage.tsx') || {}).text || '';
check('R8-7 失败按 code 分类（权限→无权限页，配置→不给重试）',
  gpSrc.includes('AppNoPermission') && /failKind/.test(gpSrc)
    && /NO_ROLE/.test(gpSrc) && /ORG_SCOPE_UNBOUND/.test(gpSrc) && /retryable=\{false\}/.test(gpSrc));

// R8-8：尺度必须来自 Semi（console/tokens.css）并对齐主站实测值，不许自行长出一套。
const tokensSrc = fs.readFileSync(path.join(root, 'web/src/factory/shell/tokens.ts'), 'utf8');
check('R8-8 尺度对齐 Semi + 主站（54px 顶栏 / 200px 侧栏 / 侧栏用 --sidebar）',
  /Semi Design/.test(tokensSrc) && /h-\[54px\]/.test(tokensSrc)
    && /w-\[200px\]/.test(tokensSrc) && /bg-sidebar/.test(tokensSrc));

/* ── B. 浏览器实测 ──────────────────────────────────────────────────── */
fs.copyFileSync(path.join(root, cfg.db.path), testDb);
cfg.db.path = testDbRel;
fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + '\n');

const child = spawn(process.execPath, ['base-server/server.mjs'], {
  cwd: root, env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let log = '';
child.stdout.on('data', (d) => { log += d; });
child.stderr.on('data', (d) => { log += d; });
let browser = null;

async function getSid() {
  const r = await fetch(BASE + '/dev/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', org_id: 'sszz' }),
  });
  return (r.headers.get('set-cookie') || '').split(';')[0].split('=')[1];
}

async function openPage(sid, viewport = { width: 1440, height: 900 }) {
  const ctx = await browser.newContext({ viewport });
  await ctx.addCookies([{ name: 'base_sid', value: sid, domain: '127.0.0.1', path: '/' }]);
  const page = await ctx.newPage();
  const fakeUser = { user_id: 'u_admin', username: 'admin', org_id: 'sszz', role: 'admin', setupStatus: { needsSetup: false }, initialized: true };
  await page.route('**/api/auth/**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, user: fakeUser, setupStatus: { needsSetup: false } }) }));
  await page.route('**/api/appearance**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({}) }));
  await page.route('**/admin/v1/session*', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) }));
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  return { ctx, page, errors };
}

(async () => {
  try {
    let up = false;
    for (let i = 0; i < 80; i++) {
      try { if ((await fetch(BASE + '/')).ok) { up = true; break; } } catch { /* wait */ }
      await new Promise((r) => setTimeout(r, 250));
    }
    if (!up) throw new Error(`临时实例 :${PORT} 没起来：\n` + log.slice(-1200));
    browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
    const sid = await getSid();
    // W3 起数据接口要角色，否则页面 403（不是外壳的问题，是权限默认关闭）
    await bootstrapPerm(BASE, `base_sid=${sid}`);

    console.log('\n[B1] 桌面 1440：五部件 + 状态条');
    const { ctx, page, errors } = await openPage(sid);
    await page.goto(BASE + '/app/f/crm', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(2300);
    const body = await page.locator('body').innerText();

    check('右侧固定顶栏已移除', await page.locator('header[aria-label="应用外壳顶栏"]').count() === 0);
    check('返回工作台固定在侧栏顶部', await page.locator('aside a[aria-label="返回工作台"]').count() === 1);
    check('返回工作台入口在', body.includes('工作台'));
    check('账户菜单在', await page.locator('button[aria-label="账户菜单"]:visible').count() === 1);
    check('账户卡片固定在侧栏底部', await page.locator('aside button[aria-label="账户菜单"]').count() === 1);
    check('无通知入口（无独立通知界面，避免误跳 /handoff）', await page.locator('a[aria-label^="通知"], a[href="/handoff"]').count() === 0);
    check('状态条存在', await page.locator('footer[aria-label="应用状态条"]').count() === 1);
    check('状态条显示数据来源', body.includes('Odoo 真实数据'));
    check('状态条显示可写', body.includes('可编辑写回'));
    check('状态条显示配方驱动', body.includes('配方驱动 · 通用渲染'));
    check('业务内容仍正常（读到【测试】）', body.includes('【测试】'));
    check('无 console 错误', errors.length === 0, errors.slice(0, 2).join(' | '));
    await page.screenshot({ path: path.join(SHOT_DIR, 'shell-desktop.png') });

    console.log('\n[B2] 返回工作台（落点 /workbench → /chat）');
    await page.locator('aside a[aria-label="返回工作台"]').click();
    await page.waitForTimeout(1200);
    const url = page.url();
    check('点返回后离开应用页', !url.includes('/app/f/'), url);
    check('/workbench 落到工作台', /\/chat(\/|\?|$)/.test(url), url);
    await ctx.close();

    console.log('\n[B3] 窄屏 375：无横向滚动 + 导航降级为下拉');
    const { ctx: c2, page: p2, errors: e2 } = await openPage(sid, { width: 375, height: 812 });
    await p2.goto(BASE + '/app/f/crm', { waitUntil: 'domcontentloaded' });
    await p2.waitForTimeout(2300);
    const scroll = await p2.evaluate(() => {
      const el = document.scrollingElement || document.documentElement;
      return { sw: el.scrollWidth, cw: el.clientWidth };
    });
    check('375 无横向滚动', scroll.sw <= scroll.cw + 1, `scrollWidth=${scroll.sw} clientWidth=${scroll.cw}`);
    const asideCount = await p2.locator('aside').count();
    const asideVisible = asideCount > 0 ? await p2.locator('aside').first().isVisible() : false;
    check('375 侧栏不可见（DOM 可留，display:none）', asideVisible === false, `count=${asideCount} visible=${asideVisible}`);
    check('375 有视图下拉', await p2.locator('select[aria-label="切换视图"]').count() === 1);
    check('375 返回工作台入口仍在（窄屏顶部条）', await p2.locator('a[aria-label="返回工作台"]:visible').count() === 1);
    check('375 账户入口仍在（窄屏顶部条）', await p2.locator('button[aria-label="账户菜单"]:visible').count() === 1);
    await p2.screenshot({ path: path.join(SHOT_DIR, 'shell-narrow.png') });
    check('375 无 console 错误', e2.length === 0, e2.slice(0, 2).join(' | '));
    await c2.close();

    console.log('\n[B4] 768：侧栏回归 + 仍无横向滚动');
    const { ctx: c3, page: p3 } = await openPage(sid, { width: 768, height: 900 });
    await p3.goto(BASE + '/app/f/crm', { waitUntil: 'domcontentloaded' });
    await p3.waitForTimeout(2200);
    const s768 = await p3.evaluate(() => {
      const el = document.scrollingElement || document.documentElement;
      return { sw: el.scrollWidth, cw: el.clientWidth };
    });
    check('768 无横向滚动', s768.sw <= s768.cw + 1, `scrollWidth=${s768.sw}`);
    check('768 侧栏回归（md 断点）', await p3.locator('aside').first().isVisible());
    await p3.screenshot({ path: path.join(SHOT_DIR, 'shell-768.png') });
    await c3.close();

    console.log('\n[B5] 加载态：慢接口应显示骨架，不是空白/转圈');
    const { ctx: c4, page: p4, errors: e4 } = await openPage(sid);
    await p4.route('**/base-sdk/v1/app/factory/data/**', async (route) => {
      await new Promise((r) => setTimeout(r, 2500));
      await route.continue();
    });
    await p4.goto(BASE + '/app/f/crm', { waitUntil: 'domcontentloaded' });
    await p4.waitForTimeout(700);
    const loadingText = await p4.locator('body').innerText();
    check('加载中显示骨架提示', loadingText.includes('正在读取'), loadingText.slice(0, 80));
    check('加载中侧栏返回入口已可用（外壳不被数据阻塞）',
      await p4.locator('aside a[aria-label="返回工作台"]').count() === 1);
    await p4.screenshot({ path: path.join(SHOT_DIR, 'shell-loading.png') });
    await p4.waitForTimeout(2600);
    check('加载完无 console 错误', e4.length === 0, e4.slice(0, 2).join(' | '));
    await c4.close();

    console.log('\n[B6] 降级态：底座 500 应显示"底座连接异常 + 重新加载"');
    const { ctx: c5, page: p5 } = await openPage(sid);
    let failOnce = true;
    await p5.route('**/base-sdk/v1/app/factory/data/**', async (route) => {
      if (failOnce) { failOnce = false; await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'odoo_down' }) }); }
      else await route.continue();
    });
    await p5.goto(BASE + '/app/f/crm', { waitUntil: 'domcontentloaded' });
    await p5.waitForTimeout(2000);
    const degraded = await p5.locator('body').innerText();
    check('降级态显示异常标题', degraded.includes('业务底座连接异常'), degraded.slice(0, 100));
    check('降级态有重新加载', degraded.includes('重新加载'));
    await p5.screenshot({ path: path.join(SHOT_DIR, 'shell-degraded.png') });
    await p5.getByRole('button', { name: '重新加载' }).click();
    await p5.waitForTimeout(2200);
    check('重试后恢复出数据', (await p5.locator('body').innerText()).includes('【测试】'));
    await c5.close();

    console.log('\n[B7] 无权限态：403 NO_ROLE 走无权限页，不给假重试');
    const { ctx: c7, page: p7 } = await openPage(sid);
    await p7.route('**/base-sdk/v1/app/factory/data/**', (route) => route.fulfill({
      status: 403,
      contentType: 'application/json',
      body: JSON.stringify({ error: { code: 'NO_ROLE', message: '你在当前组织没有该应用的角色', retryable: false, trace_id: 'tr_verify' } }),
    }));
    await p7.goto(BASE + '/app/f/crm', { waitUntil: 'domcontentloaded' });
    await p7.waitForTimeout(1800);
    const noperm = await p7.locator('body').innerText();
    check('无权限用专用页（不是"读取异常"）', noperm.includes('没有该应用的角色'), noperm.slice(0, 120));
    check('无权限页给出去处', noperm.includes('联系组织管理员'));
    check('无权限不给重试按钮（重试不会成功）', !noperm.includes('重新加载'));
    check('无权限不误报底座异常/不谎报已连接',
      !noperm.includes('底座异常') && !noperm.includes('数据已连接'));
    await p7.screenshot({ path: path.join(SHOT_DIR, 'shell-no-permission.png') });
    await c7.close();

    console.log('\n[B8] 配置未完成：409 ORG_SCOPE_UNBOUND 说明谁该介入，不给假重试');
    const { ctx: c8, page: p8 } = await openPage(sid);
    await p8.route('**/base-sdk/v1/app/factory/data/**', (route) => route.fulfill({
      status: 409,
      contentType: 'application/json',
      body: JSON.stringify({ error: { code: 'ORG_SCOPE_UNBOUND', message: '这个组织还没有绑定业务系统公司，请联系平台运营', retryable: false, trace_id: 'tr_verify' } }),
    }));
    await p8.goto(BASE + '/app/f/crm', { waitUntil: 'domcontentloaded' });
    await p8.waitForTimeout(1800);
    const unbound = await p8.locator('body').innerText();
    check('配置未完成有专属标题', unbound.includes('应用还没配置完成'), unbound.slice(0, 120));
    check('说清这一步谁处理（不甩给用户）', unbound.includes('管理端先处理'));
    check('配置未完成不给重试按钮', !unbound.includes('重新加载'));
    await p8.screenshot({ path: path.join(SHOT_DIR, 'shell-unbound.png') });
    await c8.close();

    console.log('\n[B9] 暗色主题：仍可读、无报错');
    const { ctx: c6, page: p6, errors: e6 } = await openPage(sid);
    await p6.addInitScript(() => { try { localStorage.setItem('happyclaw-theme', 'dark'); } catch { /* noop */ } });
    await p6.goto(BASE + '/app/f/crm', { waitUntil: 'domcontentloaded' });
    await p6.waitForTimeout(2300);
    const darkOn = await p6.evaluate(() => document.documentElement.classList.contains('dark'));
    if (darkOn) {
      check('暗色下侧栏返回入口可读', await p6.locator('aside a[aria-label="返回工作台"]').isVisible());
      await p6.screenshot({ path: path.join(SHOT_DIR, 'shell-dark.png') });
      check('暗色下无 console 错误', e6.length === 0, e6.slice(0, 2).join(' | '));
    } else {
      skip('暗色主题', '当前主题非 class 切换，localStorage theme 未生效');
    }
    await c6.close();

    console.log('\n[B10] 与主站同一套规范：neo 主题 / 200px 侧栏 / 无右侧顶栏 / 20px 标题');
    const { ctx: c9, page: p9 } = await openPage(sid);
    await p9.goto(BASE + '/app/f/crm', { waitUntil: 'domcontentloaded' });
    await p9.waitForTimeout(2400);
    const skin = await p9.evaluate(() => {
      const aside = document.querySelector('aside');
      const hdr = document.querySelector('header[aria-label="应用外壳顶栏"]');
      const h1 = document.querySelector('h1');
      const root = getComputedStyle(document.documentElement);
      const back = aside?.querySelector('a[aria-label="返回工作台"]');
      const acct = aside?.querySelector('button[aria-label="账户菜单"]');
      const asideBox = aside?.getBoundingClientRect();
      return {
        uiStyle: document.documentElement.getAttribute('data-ui-style'),
        primary: root.getPropertyValue('--primary').trim(),
        bg: getComputedStyle(document.body).backgroundColor,
        asideW: asideBox ? Math.round(asideBox.width) : -1,
        topbarCount: hdr ? 1 : 0,
        backAtTop: !!(back && asideBox && back.getBoundingClientRect().top - asideBox.top < 60),
        acctAtBottom: !!(acct && asideBox && asideBox.bottom - acct.getBoundingClientRect().bottom < 80),
        h1: h1 ? getComputedStyle(h1).fontSize : '',
      };
    });
    check('应用页进入 neo 主题（刷新也不掉回 classic）', skin.uiStyle === 'neo', String(skin.uiStyle));
    check('主色与主站一致（#216554 墨绿）', skin.primary.toLowerCase() === '#216554', skin.primary);
    check('底色与主站一致（纯白）', skin.bg === 'rgb(255, 255, 255)', skin.bg);
    check('侧栏 200px（对齐主站）', skin.asideW === 200, String(skin.asideW));
    check('无右侧固定顶栏（已拆入侧栏）', skin.topbarCount === 0, String(skin.topbarCount));
    check('返回工作台固定在侧栏顶部', skin.backAtTop, JSON.stringify(skin));
    check('账户卡片固定在侧栏底部', skin.acctAtBottom, JSON.stringify(skin));
    check('页面标题 20px（Semi --text-xl）', skin.h1 === '20px', skin.h1);
    await p9.screenshot({ path: path.join(SHOT_DIR, 'shell-aligned.png') });
    await c9.close();

    console.log(`\n结果：${pass} PASS / ${failCount} FAIL`);
    if (failCount) process.exitCode = 1;
  } finally {
    if (browser) await browser.close();
    child.kill('SIGTERM');
    fs.writeFileSync(cfgPath, origText);
    try { fs.unlinkSync(testDb); } catch { /* noop */ }
  }
})().catch((e) => {
  console.error('实测异常：', e);
  fs.writeFileSync(cfgPath, origText);
  try { fs.unlinkSync(testDb); } catch { /* noop */ }
  process.exitCode = 1;
});
