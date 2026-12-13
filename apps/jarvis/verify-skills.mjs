/**
 * docs/262 · 技能中心与晨报验收
 *
 * 静态：晨报卡/角标/信息不裁/无假新闻/内联无硬编码色值
 * 真浏览器：登录 → 读三表真 count → 技能页数字逐项一致 → 文案分支 → 可装卡只 toast → 失败降级
 * 用法：node apps/jarvis/verify-skills.mjs
 * 前置：8787 / 8904 在跑。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BASE = process.env.PLATFORM_BASE || 'http://localhost:8787';
const APP = process.env.APP_BASE || 'http://localhost:8904';
const PUB = path.join(HERE, 'public');

const results = [];
const ck = (name, ok, detail) => {
  results.push(!!ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
};
const rows = (d) => (Array.isArray(d && d.rows) ? d.rows : Array.isArray(d) ? d : []);

// ── 静态 ─────────────────────────────────────────────────────
const sk = fs.readFileSync(path.join(PUB, 'skills.html'), 'utf8');
ck('skills.html 存在且引用共享资源', sk.includes('./tabs.css') && sk.includes('./tabs.js'));
ck('内联样式无硬编码 hex', !/<style>[\s\S]*?#[0-9a-fA-F]{3,8}\b/.test(sk));
ck('① 晨报卡存在', sk.includes('id="brief-card"') && sk.includes('data-block="brief"'));
ck('① 三数字容器齐全', ['br-tasks', 'br-records', 'br-goals'].every((id) => sk.includes(`id="${id}"`)));
ck('③ 角标诚实', sk.includes('打开时生成') && sk.includes('非推送') &&
  !/推送已开启|每日自动|定时推送/.test(sk));
ck('② 三分支文案规则在码', sk.includes('还有 ${openTasks} 项待办没动') &&
  sk.includes('这周记了 ${weekRecords} 条') && sk.includes('还没有记录'));
ck('④ 信息不裁：四域 tile', (sk.match(/class="sk-tile" href="\.\/app\.html/g) || []).length === 4);
ck('④ 信息不裁：养花 hero', sk.includes('id="skill-garden"') && sk.includes('skill-garden'));
ck('④ 信息不裁：主对话卡', sk.includes('id="skill-main"'));
ck('④ 信息不裁：能力说明 4 行', (sk.match(/<div><i>·<\/i>/g) || []).length === 4);
ck('④ 信息不裁：两个二期按钮', sk.includes('id="create-skill"') && sk.includes('id="skill-store"'));
ck('④ 分组归位', sk.includes('已装技能') && sk.includes('可装技能'));
ck('⑤ 可装卡有 data-skill', (sk.match(/data-skill="/g) || []).length >= 2);
ck('⑦ 无假新闻', !/苹果|油价|商汤|新闻/.test(sk));

// ── 真浏览器 ────────────────────────────────────────────────
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e).slice(0, 160)));

try {
  const login = await ctx.request.post(`${BASE}/dev/login`, { data: { username: 'dev_admin', org_id: 'sanshi' } });
  const body = await login.json().catch(() => ({}));
  ck('前台登录', login.ok() && body.ok, `HTTP ${login.status()}`);

  // 先走一次应用自有授权（/ → auth/start → 换票 → callback），建立 jarvis_sid。
  // 只登录平台不够：/api/* 认的是应用自己的 cookie（docs/255 同款做法）。
  await page.goto(`${APP}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#input', { timeout: 25_000 });
  ck('应用会话建立', true);

  // 直接读三表真 count（与页面同一套接口）
  const [recD, taskD, goalD] = await Promise.all([
    ctx.request.get(`${APP}/api/records?limit=200`),
    ctx.request.get(`${APP}/api/tasks?limit=200`),
    ctx.request.get(`${APP}/api/goals?limit=200`),
  ]);
  const recs = rows(await recD.json()), tasks = rows(await taskD.json()), goals = rows(await goalD.json());
  const openTasks = tasks.filter((t) => t.status !== 'done').length;
  const weekAgo = Date.now() - 7 * 24 * 3600 * 1000;
  const weekRecords = recs.filter((r) => (Date.parse(r.created_at || '') || 0) >= weekAgo).length;
  const activeGoals = goals.filter((g) => g.status === 'active').length;

  await page.goto(`${APP}/skills.html`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#wrap:not(.hidden) #brief-card', { timeout: 20_000 });
  await page.waitForFunction(() => {
    const a = document.getElementById('br-tasks');
    return a && a.textContent !== '—';
  }, { timeout: 15_000 });
  await page.waitForTimeout(400);

  const shown = {
    tasks: (await page.locator('#br-tasks').textContent() || '').trim(),
    records: (await page.locator('#br-records').textContent() || '').trim(),
    goals: (await page.locator('#br-goals').textContent() || '').trim(),
  };
  ck('① 晨报三数字与真 count 一致',
    shown.tasks === String(openTasks) && shown.records === String(weekRecords) && shown.goals === String(activeGoals),
    `页面 ${JSON.stringify(shown)} / 真值 ${openTasks}/${weekRecords}/${activeGoals}`);

  const line = (await page.locator('#br-line').textContent() || '').trim();
  const href = await page.locator('#br-cta').getAttribute('href');
  const expected = openTasks > 0
    ? { re: /还有 \d+ 项待办没动/, href: './todo.html' }
    : weekRecords > 0
      ? { re: /这周记了 \d+ 条/, href: './memory.html' }
      : { re: /还没有记录/, href: './app.html?domain=wealth&form=record' };
  ck('② 文案与 CTA 按优先级', expected.re.test(line) && href === expected.href,
    `${line} | ${href}`);

  // ⑤ 可装卡只 toast，不跳转、不改状态
  const urlBefore = page.url();
  await page.locator('.sk-tile[data-skill]').first().click();
  await page.waitForTimeout(300);
  const toastText = await page.locator('#toast').textContent().catch(() => '');
  ck('⑤ 可装卡只 toast', /二期/.test(toastText || ''), toastText || '');
  ck('⑤ 不跳转', page.url() === urlBefore);

  // ④ DOM 里信息全在
  const counts = {
    tiles: await page.locator('.sk-tile[href^="./app.html"]').count(),
    garden: await page.locator('#skill-garden').count(),
    main: await page.locator('#skill-main').count(),
    noteLines: await page.locator('.sk-note > div').count(),
    footButtons: await page.locator('.sk-foot button').count(),
  };
  ck('④ 浏览器实测信息不裁', counts.tiles === 4 && counts.garden === 1 && counts.main === 1 &&
    counts.noteLines === 4 && counts.footButtons === 2, JSON.stringify(counts));

  // ⑥ 失败降级：注入拦截让 records 接口失败，重载页面不应白屏
  await page.route('**/api/records*', (route) => route.abort());
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#wrap:not(.hidden) #brief-card', { timeout: 20_000 });
  await page.waitForFunction(() => document.getElementById('br-tasks').textContent !== '—', { timeout: 15_000 });
  const degraded = {
    tasks: (await page.locator('#br-tasks').textContent() || '').trim(),
    records: (await page.locator('#br-records').textContent() || '').trim(),
    goals: (await page.locator('#br-goals').textContent() || '').trim(),
  };
  ck('⑥ 失败降级不白屏', degraded.tasks !== '—' && degraded.goals !== '—' && degraded.records === '—',
    JSON.stringify(degraded));
  await page.unroute('**/api/records*');

  ck('全程无脚本异常', errors.length === 0, errors.slice(0, 2).join(' | ') || '无');
} catch (e) {
  ck('浏览器链路执行', false, String(e && e.message || e).slice(0, 240));
} finally {
  await browser.close();
}

const pass = results.filter(Boolean).length;
console.log(`\n=== docs/262: ${pass}/${results.length} PASS ===`);
process.exit(pass === results.length ? 0 : 1);
