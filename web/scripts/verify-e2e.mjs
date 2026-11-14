/**
 * 端到端验收脚本（真实环境，无任何 mock）。
 *
 * 验证的核心命题是「登录一次，两边都活」：
 *   1. 只用引擎的 /api/auth/login 登录一次（不碰底座 /dev/login）；
 *   2. 前端 auth store 的 subscribe 应自动兑换底座会话；
 *   3. 于是业务层 /admin/v1 页面直接有数据，智能层也不受影响。
 *
 * 运行（容器已起）：node scripts/verify-e2e.mjs
 * 产物：.shots/e2e-*.png
 */
import { chromium } from '@playwright/test';
import fs from 'node:fs';

const BASE = process.env.E2E_BASE || 'http://127.0.0.1:8787';
const USER = process.env.E2E_USER || 'niuguangzu';
const PASS = process.env.E2E_PASS || 'Sanshi@2026';
const EXEC =
  process.env.E2E_CHROME ||
  'C:/Users/NEX/AppData/Local/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-win64/chrome-headless-shell.exe';

fs.mkdirSync('.shots', { recursive: true });

const PAGES = [
  ['chat', '/chat', '工作台'],
  ['automation', '/automation', '自动化'],
  ['digital-staff', '/digital-staff', '智能体'],
  ['orgs', '/admin/orgs', '组织管理'],
  ['accounts', '/admin/accounts', '账号管理'],
  ['permissions', '/admin/permissions', '权限'],
  ['credits', '/admin/credits', '积分管理'],
  ['agents', '/admin/agents', '智能体管理'],
];

const browser = await chromium.launch({ executablePath: EXEC, args: ['--no-sandbox'] });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await ctx.newPage();

const problems = [];
page.on('pageerror', (e) => problems.push(`[pageerror] ${String(e).slice(0, 200)}`));
page.on('response', async (r) => {
  const u = r.url().replace(BASE, '');
  // 只盯我们关心的两类：业务层接口与底座会话兑换
  if (u.startsWith('/admin/v1')) {
    const tag = r.status() >= 400 ? 'FAIL' : 'ok';
    console.log(`[admin] ${tag} ${r.status()} ${u}`);
    if (r.status() >= 400) problems.push(`[admin ${r.status()}] ${u}`);
  }
  if (u.startsWith('/admin/v1/session')) console.log(`[exchange] ${r.status()} ${u}`);
});

// ── 1) 只登录一次（引擎的登录接口，与用户手输账号密码完全同一条路径）──────
const loginRes = await ctx.request.post(`${BASE}/api/auth/login`, {
  data: { username: USER, password: PASS },
});
console.log('login ->', loginRes.status());
if (!loginRes.ok()) {
  console.error('登录失败，后续断言无意义：', (await loginRes.text()).slice(0, 200));
  await browser.close();
  process.exit(1);
}

// ── 2) 逐页访问 ────────────────────────────────────────────────────────────
for (const [name, path, expectTitle] of PAGES) {
  await page.goto(`${BASE}${path}`, { waitUntil: 'domcontentloaded' });
  // 首屏要等懒加载 chunk + 数据请求，等 h1 出现最可靠。
  // 但 /chat、/digital-staff 本来就没有 h1，所以拿不到不算失败，由下面的正文长度兜底判。
  let h1 = '';
  try {
    await page.waitForSelector('h1', { timeout: 25000 });
    h1 = (await page.locator('h1').first().innerText()).trim();
  } catch {
    h1 = '';
  }
  await page.waitForTimeout(1200);
  await page.screenshot({ path: `.shots/e2e-${name}.png`, fullPage: false });
  // /chat、/digital-staff 这类页面本来就没有 h1（聊天流 / 卡片流布局），
  // 所以判据放宽为「有可见正文」，避免把布局差异误报成失败。
  const textLen = (await page.evaluate(() => document.body.innerText.length)) || 0;
  const ok = h1.length > 0 || textLen > 200;
  console.log(`${ok ? '✅' : '⚠️ '} ${path.padEnd(20)} h1="${h1}" text=${textLen}`);
  if (!ok) problems.push(`[blank page] ${path}`);
}

// ── 3) 顺带断言：底座会话已建立（浏览器视角）──────────────────────────────
const ov = await ctx.request.get(`${BASE}/admin/v1/overview`);
console.log('overview ->', ov.status());
if (ov.ok()) {
  const d = await ov.json();
  console.log('  计数:', JSON.stringify(d.counts));
} else {
  problems.push(`[overview ${ov.status()}] 底座会话未建立`);
}

await browser.close();

console.log('\n──── 结论 ────');
if (problems.length === 0) console.log('全部通过：登录一次，智能层与业务层都有身份。');
else console.log('存在问题：\n' + problems.join('\n'));
process.exit(problems.length === 0 ? 0 : 1);
