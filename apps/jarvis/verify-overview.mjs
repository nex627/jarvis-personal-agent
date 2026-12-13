/**
 * docs/255 · P0 概览页 + 记忆画像 验收
 * 静态：文件/入口/色值/文案/区块
 * 真浏览器：登录 → 造真数据（走 API）→ 概览六区块 → 数字与接口一致 → 四卡与快捷跳转 → 画像聚合
 * 用法：node apps/jarvis/verify-overview.mjs
 * 前置：8787 / 3001 / 8904 均在跑。
 *
 * 注意：三表 append-only，本脚本写入的记录带「验收概览」前缀且不删除（docs/255 §6.1）。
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
const rows = (d) => (Array.isArray(d && d.rows) ? d.rows : []);

// ── 静态 ─────────────────────────────────────────────────────
const ovFile = path.join(PUB, 'overview.html');
ck('overview.html 存在', fs.existsSync(ovFile));
const ov = fs.existsSync(ovFile) ? fs.readFileSync(ovFile, 'utf8') : '';
ck('概览引用共享样式与脚本', ov.includes('./tabs.css') && ov.includes('./tabs.js'));
ck('概览内联样式无硬编码 hex', !/<style>[\s\S]*?#[0-9a-fA-F]{3,8}\b/.test(ov));
ck('主动说话标注「打开时生成 · 非推送」', ov.includes('打开时生成 · 非推送'));
const blockCount = (ov.match(/data-block="/g) || []).length;
ck('区块数 ≥ 5', blockCount >= 5, `实测 ${blockCount}`);
ck('无假推送承诺', !/定时推送|消息通知|后台推送|每天推送/.test(ov) && ov.includes('非推送'));

const indexHtml = fs.readFileSync(path.join(PUB, 'index.html'), 'utf8');
ck('快捷菜单有概览入口', indexHtml.includes('id="nav-overview"') && indexHtml.includes('overview.html'));
ck('原四入口全部保留',
  ['nav-memory', 'nav-todo', 'nav-tools', 'nav-skills'].every((id) => indexHtml.includes(`id="${id}"`)));

const tabsJs = fs.readFileSync(path.join(PUB, 'tabs.js'), 'utf8');
ck('页面切换菜单含概览', /'overview',\s*'概览',\s*'◉',\s*'overview\.html'/.test(tabsJs));

const memHtml = fs.readFileSync(path.join(PUB, 'memory.html'), 'utf8');
ck('记忆页有长期画像卡', memHtml.includes('id="profile"') && memHtml.includes('data-block="profile"'));
ck('画像三统计齐全', ['p-mem', 'p-dom', 'p-goal'].every((id) => memHtml.includes(`id="${id}"`)));
ck('画像标签云容器存在', memHtml.includes('id="tagcloud"'));
ck('画像内联样式无硬编码 hex', !/<style>[\s\S]*?#[0-9a-fA-F]{3,8}\b/.test(memHtml));

const appHtml = fs.readFileSync(path.join(PUB, 'app.html'), 'utf8');
ck('四域页支持 ?form= 直达', /FORM_MAP\s*=\s*\{\s*record:\s*'record-form'/.test(appHtml)
  && /queryForm/.test(appHtml));

// ── 真浏览器 ─────────────────────────────────────────────────
let browser;
try {
  browser = await chromium.launch({ headless: true, channel: 'chrome' });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push(String(e).slice(0, 140)));

  const login = await ctx.request.post(`${BASE}/dev/login`, {
    data: { username: 'dev_admin', org_id: 'sanshi' },
  });
  ck('平台前台登录', login.ok(), `HTTP ${login.status()}`);

  // 先走一次应用自有授权（/ → auth/start → 平台换票 → callback），建立应用侧会话。
  // 只登录平台不够：/api/* 认的是应用自己的 cookie。
  await page.goto(`${APP}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#input', { timeout: 25_000 });
  await page.waitForSelector('#loading.hidden', { timeout: 20_000 }).catch(() => {});
  ck('应用会话建立', true);

  // 造真数据：全部走应用 API（同源 cookie），不碰 SQLite 文件（docs/251 红线）
  const stamp = Date.now().toString().slice(-6);
  const mkRecord = (body) => ctx.request.post(`${APP}/api/records`, { data: body });
  const r1 = await mkRecord({ content: `验收概览 咖啡 18元 ${stamp}`, kind: 'expense', domain: 'wealth', amount: 18 });
  const r2 = await mkRecord({ content: `验收概览 读完一章书 ${stamp}`, kind: '事实', domain: 'mind' });
  const r3 = await ctx.request.post(`${APP}/api/tasks`, { data: { title: `验收概览 交周报 ${stamp}`, domain: 'assistant' } });
  const r4 = await ctx.request.post(`${APP}/api/goals`, { data: { title: `验收概览 年底存 5 万 ${stamp}`, domain: 'wealth' } });
  ck('造数据通过应用 API', [r1, r2, r3, r4].every((r) => r.ok()),
    [r1, r2, r3, r4].map((r) => r.status()).join('/'));

  // 打开概览
  await page.goto(`${APP}/overview.html`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#p-text', { timeout: 20_000 });
  await page.waitForSelector('#wrap:not(.hidden)', { timeout: 20_000 });

  ck('概览页无脚本异常', errs.length === 0, errs.slice(0, 2).join(' | ') || '无');

  const hello = (await page.locator('#hello').innerText()).trim();
  ck('问候语命中五时段之一',
    ['早上好', '中午好', '下午好', '晚上好', '夜深了'].includes(hello), hello);
  ck('问候副句非空', (await page.locator('#hello-line').innerText()).trim().length > 0);
  ck('日期显示月日', /^\d{1,2}月\d{1,2}日$/.test((await page.locator('#today').innerText()).trim()));

  ck('主动说话文案非空', (await page.locator('#p-text').innerText()).trim().length > 6);
  ck('主动说话标注可见「非推送」', (await page.locator('.ptag').innerText()).includes('非推送'));
  const ctaHref = await page.locator('#p-cta').getAttribute('href');
  ck('主动说话有真实 CTA', !!ctaHref && ctaHref.length > 1, ctaHref || '无');

  // 数字与接口一致
  const rec = rows(await (await ctx.request.get(`${APP}/api/records?limit=200`)).json());
  const tsk = rows(await (await ctx.request.get(`${APP}/api/tasks?limit=200`)).json());
  const gol = rows(await (await ctx.request.get(`${APP}/api/goals?limit=200`)).json());
  const todayStr = new Date().toDateString();
  const todayN = rec.filter((r) => Number(r.created_at) && new Date(Number(r.created_at)).toDateString() === todayStr).length;
  const pendN = tsk.filter((t) => t.status !== 'done').length;
  const activeN = gol.filter((g) => g.status === 'active').length;

  const shown = {
    rec: Number(await page.locator('#n-rec').innerText()),
    task: Number(await page.locator('#n-task').innerText()),
    goal: Number(await page.locator('#n-goal').innerText()),
  };
  ck('今日记录数与接口一致', shown.rec === todayN, `页面 ${shown.rec} / 接口 ${todayN}`);
  ck('未完成待办与接口一致', shown.task === pendN, `页面 ${shown.task} / 接口 ${pendN}`);
  ck('进行中目标与接口一致', shown.goal === activeN, `页面 ${shown.goal} / 接口 ${activeN}`);
  ck('今日记录已包含刚造的两条', todayN >= 2, String(todayN));

  // 3+1 四卡
  const cards = page.locator('#sys-grid .sys-card');
  ck('3+1 系统四张卡', (await cards.count()) === 4, String(await cards.count()));
  const domains = await cards.evaluateAll((els) => els.map((e) => e.dataset.domain));
  ck('四卡覆盖财富/心智/健康/助理',
    ['wealth', 'mind', 'health', 'assistant'].every((d) => domains.includes(d)), domains.join(','));
  const cardHrefs = await cards.evaluateAll((els) => els.map((e) => e.getAttribute('href')));
  ck('四卡跳四域数据视图（带 domain）',
    cardHrefs.every((h) => /app\.html\?domain=(wealth|mind|health|assistant)/.test(h || '')), cardHrefs[0] || '无');
  const wealthNum = Number(await cards.nth(0).locator('.num').innerText());
  ck('财富卡计数与接口一致',
    wealthNum === rec.filter((r) => (r.domain || 'wealth') === 'wealth').length, String(wealthNum));

  // 快捷操作
  const q = {
    record: await page.locator('#q-record').getAttribute('href'),
    task: await page.locator('#q-task').getAttribute('href'),
    goal: await page.locator('#q-goal').getAttribute('href'),
    chat: await page.locator('#q-chat').getAttribute('href'),
  };
  ck('快捷操作四项齐全', Object.values(q).every(Boolean));
  ck('记一笔/加待办/定目标带 form 参数',
    /form=record/.test(q.record) && /form=task/.test(q.task) && /form=goal/.test(q.goal),
    JSON.stringify(q));

  // 最近记忆 / 进行中提醒
  const recentText = await page.locator('#recent').innerText();
  ck('最近记忆出现刚造的内容', recentText.includes(stamp), recentText.slice(0, 60));
  const remN = await page.locator('#reminders .rem-row').count();
  ck('进行中提醒有真实待办', remN >= 1, String(remN));

  // 点四卡 → 四域页
  await cards.nth(1).click();
  await page.waitForURL(/app\.html\?domain=/, { timeout: 15_000 });
  ck('点心智卡落到四域页', /domain=mind/.test(page.url()), page.url());
  ck('四域页标题显示技能名', (await page.locator('#skill-title').innerText()).includes('心智'));

  // 表单直达
  await page.goto(`${APP}/app.html?domain=wealth&form=record`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#skill-title', { timeout: 15_000 });
  ck('?form=record 自动展开记一笔', await page.locator('#record-form.open').isVisible().catch(() => false));

  // 记忆画像
  await page.goto(`${APP}/memory.html`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#profile', { timeout: 20_000 });
  await page.waitForSelector('#wrap:not(.hidden)', { timeout: 20_000 });
  const pMem = Number(await page.locator('#p-mem').innerText());
  ck('画像记忆数与接口一致', pMem === rec.length, `页面 ${pMem} / 接口 ${rec.length}`);
  const pGoal = Number(await page.locator('#p-goal').innerText());
  ck('画像目标数与接口一致', pGoal === gol.length, `页面 ${pGoal} / 接口 ${gol.length}`);
  const pDom = Number(await page.locator('#p-dom').innerText());
  ck('画像覆盖领域数 > 0', pDom >= 1, String(pDom));
  const tagN = await page.locator('#tagcloud span').count();
  ck('标签云有真实标签', tagN >= 1, String(tagN));
  const tagText = await page.locator('#tagcloud').innerText();
  ck('标签云含刚造的分类', /事实|expense/.test(tagText), tagText.replace(/\s+/g, ' ').slice(0, 60));
  ck('画像页无脚本异常', errs.length === 0, errs.slice(0, 2).join(' | ') || '无');

  console.log(`\n本次写入带「验收概览 ${stamp}」前缀的数据共 4 条（append-only，未删除）。`);
} catch (e) {
  ck('真浏览器流程完成', false, String(e && e.message).slice(0, 160));
} finally {
  if (browser) await browser.close();
}

const pass = results.filter(Boolean).length;
console.log(`\nRESULT ${pass}/${results.length}`);
process.exit(pass === results.length ? 0 : 1);
