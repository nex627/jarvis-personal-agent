/**
 * docs/255 §7 · P1 养花样板验收
 * 静态：页面/入口/色值/只调已登记端点
 * 真浏览器：登录 → 添加植物 → 浇水 → 养护记录 → 加提醒 → 待办页可见
 * 用法：node apps/jarvis/verify-garden.mjs
 * 前置：8787 / 3001 / 8904 均在跑。
 *
 * 注意：三表 append-only，本脚本写入带「验收」前缀的数据且不删除（docs/255 §6.1）。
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
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
};

// ── 静态 ─────────────────────────────────────────────────────
const gFile = path.join(PUB, 'garden.html');
ck('garden.html 存在', fs.existsSync(gFile));
const g = fs.existsSync(gFile) ? fs.readFileSync(gFile, 'utf8') : '';
ck('养花页引用共享样式与脚本', g.includes('./tabs.css') && g.includes('./tabs.js'));
ck('养花页内联样式无硬编码 hex', !/<style>[\s\S]*?#[0-9a-fA-F]{3,8}\b/.test(g));

const called = [...g.matchAll(/['"](\/api\/[a-z]+)[^'"]*['"]/g)].map((m) => m[1]);
ck('只调用已登记数据端点',
  called.length > 0 && called.every((p) => ['/api/records', '/api/tasks', '/api/goals', '/api/me'].includes(p)),
  [...new Set(called)].join(','));

ck('不新建表（仅用 records/tasks）', !/\/api\/(plants|gardens|logs)\b/.test(g));
ck('养花记录落在健康域', /domain:\s*'health'/.test(g));
ck('养护区分浇水与施肥', g.includes("'plant_water'") && g.includes("'plant_fertilize'"));
ck('提醒是真实待办', /api\/tasks'[\s\S]{0,120}method:\s*'POST'/.test(g));

const sk = fs.readFileSync(path.join(PUB, 'skills.html'), 'utf8');
ck('技能页有养花入口', sk.includes('id="skill-garden"') && sk.includes('garden.html'));

// ── 真浏览器 ─────────────────────────────────────────────────
let browser;
try {
  browser = await chromium.launch({ headless: true, channel: 'chrome' });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push(String(e).slice(0, 140)));

  await ctx.request.post(`${BASE}/dev/login`, { data: { username: 'dev_admin', org_id: 'sanshi' } });
  await page.goto(`${APP}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#input', { timeout: 25_000 });
  ck('应用会话建立', true);

  const stamp = Date.now().toString().slice(-6);
  const plant = `验收绿萝${stamp}`;

  await page.goto(`${APP}/garden.html`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#wrap:not(.hidden)', { timeout: 20_000 });
  ck('养花页打开且无脚本异常', errs.length === 0, errs.slice(0, 2).join(' | ') || '无');

  await page.fill('#plant-name', plant);
  await page.click('#add-btn');
  await page.waitForFunction(
    (n) => [...document.querySelectorAll('#plants .p-name')].some((e) => e.textContent.includes(n)),
    plant, { timeout: 15_000 });
  ck('添加植物后出现在列表', true, plant);
  ck('新植物显示「还没浇过水」',
    (await page.locator('#plants').innerText()).includes('还没浇过水'));

  // 精确定位刚加的这株（列表顺序随接口返回，不能靠 .last()）
  const card = () => page.locator('#plants .plant').filter({ hasText: plant });

  await card().first().locator('[data-water]').click();
  // 库里已有旧的浇水记录，不能只等「有行」——要等本次这株出现
  await page.waitForFunction((n) => document.getElementById('logs').innerText.includes(n), plant, { timeout: 15_000 });
  await page.waitForFunction(() => document.getElementById('plants').innerText.includes('今天浇过'), null, { timeout: 15_000 });
  const logRows = await page.locator('#logs .log-row').count();
  ck('浇水写入养护记录', logRows >= 1, `养护记录 ${logRows} 条`);
  ck('浇水后状态变为今天浇过',
    (await page.locator('#plants').innerText()).includes('今天浇过'));

  await card().first().locator('[data-remind]').click();
  await page.waitForFunction((n) => document.getElementById('reminders').innerText.includes(n), plant, { timeout: 15_000 });
  ck('加提醒生成真实待办',
    (await page.locator('#reminders').innerText()).includes(plant));

  await card().first().locator('[data-fert]').click();
  await page.waitForFunction(() => document.getElementById('logs').innerText.includes('施肥'), null, { timeout: 15_000 });
  ck('施肥写入养护记录', (await page.locator('#logs').innerText()).includes('施肥'));

  // 数据真落在健康域
  const all = (await (await ctx.request.get(`${APP}/api/records?limit=200`)).json()).rows || [];
  const mine = all.filter((r) => String(r.content || '').includes(stamp));
  ck('数据落在健康域',
    mine.length >= 3 && mine.every((r) => r.domain === 'health'),
    mine.map((r) => r.kind).join(','));
  ck('kind 区分植物/浇水/施肥',
    ['plant', 'plant_water', 'plant_fertilize'].every((k) => mine.some((r) => r.kind === k)));

  // 待办页能看到这条提醒
  await page.goto(`${APP}/todo.html`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#wrap:not(.hidden)', { timeout: 20_000 });
  ck('待办页能看到浇水提醒', (await page.locator('body').innerText()).includes(`给${plant}浇水`));

  ck('全流程无脚本异常', errs.length === 0, errs.slice(0, 2).join(' | ') || '无');
  console.log(`\n本次写入带「${stamp}」标记的数据：1 株植物 + 浇水 + 施肥 + 1 条待办（append-only，未删除）。`);
} catch (e) {
  ck('真浏览器流程完成', false, String(e && e.message).slice(0, 160));
} finally {
  if (browser) await browser.close();
}

const pass = results.filter(Boolean).length;
console.log(`\nRESULT ${pass}/${results.length}`);
process.exit(pass === results.length ? 0 : 1);
