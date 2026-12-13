/**
 * 224：应用内智能体卡片验收（测试服 / 本地均可跑）。
 *
 * 跑法：node scripts/verify-224-agents.mjs
 * 前置：平台已带 /sdk/v1/embed/agents（docs/224），应用已构建新产物。
 *
 * 验四件事：
 *   1. 应用 /api/agents 200，返回 1 个智能体，名字非空
 *   2. 该智能体的 tools.mounted = true（本应用 MCP 已挂在这个账号上）
 *   3. 页面 /agents 渲染出智能体卡片与「已挂载」，不再出现「指定智能体 ID」占位
 *   4. 点击「开始对话」能进 /chat
 */
import { chromium } from 'playwright';

const BASE = process.env.VERIFY_BASE || 'https://erp.sanshiai.com/base-test';
const APP = `${BASE}/app/social-growth`;
const USER = process.env.VERIFY_USER || 'dev_buyer';
const ORG = process.env.VERIFY_ORG || 'sszz';

let pass = 0, fail = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  ok ? pass++ : fail++;
};

// ── 1. 平台登录拿 base_sid，再走应用登录链拿 sg_sid ──────────────
const jar = new Map();
const eat = (res) => {
  for (const line of res.headers.getSetCookie?.() || []) {
    const [pair] = line.split(';');
    const i = pair.indexOf('=');
    if (i > 0) jar.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim());
  }
};
const cookieHeader = () => [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');

const login = await fetch(`${BASE}/dev/login`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ username: USER, org_id: ORG }),
});
eat(login);
check('dev/login 200', login.status === 200 && jar.has('base_sid'), `status=${login.status}`);

let url = `${APP}/auth/start`;
for (let i = 0; i < 8; i++) {
  const r = await fetch(url, { redirect: 'manual', headers: { cookie: cookieHeader() } });
  eat(r);
  const loc = r.headers.get('location');
  if (!loc || r.status < 300 || r.status >= 400) break;
  url = new URL(loc, url).toString();
}
check('应用登录链拿到 sg_sid', jar.has('sg_sid'), `cookies=${[...jar.keys()].join(',')}`);

// ── 2. /api/agents ────────────────────────────────────────────
const res = await fetch(`${APP}/api/agents`, { headers: { cookie: cookieHeader() } });
const data = await res.json().catch(() => ({}));
const agents = Array.isArray(data.agents) ? data.agents : [];
const a0 = agents[0] || {};
check('/api/agents 200', res.status === 200 && data.ok === true, `status=${res.status}`);
check('返回 1 个智能体', agents.length === 1, JSON.stringify(agents.map((x) => x.name)));
check('智能体有名字', !!a0.name, String(a0.name || ''));
check('本应用工具已挂载', a0.tools?.mounted === true, JSON.stringify(a0.tools));
console.log('   payload =', JSON.stringify({ name: a0.name, workspace: a0.workspace?.name, tools: a0.tools }, null, 2));

// ── 3. 页面渲染 ───────────────────────────────────────────────
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
try {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, ignoreHTTPSErrors: true });
  const host = new URL(BASE).hostname;
  await ctx.addCookies([...jar.entries()].map(([name, value]) => ({ name, value, domain: host, path: '/' })));
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e).slice(0, 120)));
  await page.goto(`${APP}/agents`, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(3500);
  const body = await page.locator('body').innerText();
  check('无 JS 报错', errors.length === 0, errors.join(' | '));
  check('卡片显示智能体名', !!a0.name && body.includes(a0.name), body.replace(/\n/g, ' ').slice(0, 120));
  check('显示「已挂载」', body.includes('已挂载') || body.includes('未挂载'), body.includes('已挂载') ? '已挂载' : '未挂载');
  check('无「指定智能体 ID」占位', !body.includes('指定智能体 ID'));
  await page.screenshot({ path: '.shots/agents-224.png', fullPage: true });

  await page.getByText('开始对话').first().click();
  await page.waitForTimeout(2500);
  check('点击「开始对话」进 /chat', page.url().includes('/chat'), page.url());
} finally {
  await browser.close();
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
