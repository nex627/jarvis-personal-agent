/**
 * docs/264 · 意图标签驱动确认卡验收
 *
 * 覆盖：标签提取单测（校验/降级）+ 真浏览器（不秒出/模型出卡/左对齐/正文干净/
 *       不点不写/点确认写库/忽略/警示/历史不追溯）+ 引擎档案协议段 + CR-021 工具数
 * 用法：node apps/jarvis/verify-intent-264.mjs
 * 前置：8787 / 8904 / 引擎 3001 在跑，两个档案 prompt 已追加 docs/264 协议
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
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

// ── 静态断言 ────────────────────────────────────────────────
const html = fs.readFileSync(path.join(PUB, 'index.html'), 'utf8');
ck('① 发送时不再本地出卡', !html.includes('state.cards.set(content'));
// docs/266 起 bubble() 先剥应用标签（extractApp），再对剩余正文解析意图（extractIntent(body)）
ck('④ 卡在助手消息渲染时生成', html.includes('Intents().extractIntent(body)') && html.includes('cardNode(m.id)'));
ck('④ 卡挂在 bubble-wrap 内（左对齐）',
  html.includes('const node = cardNode(m.id)') && html.includes('wrap.appendChild(node)') &&
  !html.includes('margin: 4px 0 0 auto'));
ck('⑤ 正文剥离标签', /b\.innerHTML = mdToHtml\(body\)/.test(html));
ck('⑤ 警示按 m.id 取卡', html.includes('state.cards.get(m.id)'));

// ── 标签提取单测 ────────────────────────────────────────────
await import(pathToFileURL(path.join(PUB, 'intents.js')).href + '?verify-264');
const I = globalThis.JarvisIntents;
const tag = (o) => '正文。\n<!--JARVIS_INTENT:' + JSON.stringify(o) + '-->';
const good = I.extractIntent(tag({ v: 1, type: 'task', title: '喝药', due_at: '2026-12-07 08:00', label: '待办' }));
ck('③ 正常标签提取', good.card && good.card.type === 'task' && good.card.title === '喝药' && good.card.due_at === '2026-12-07 08:00');
ck('⑤ 标签从正文剥离', !good.text.includes('JARVIS_INTENT'));
ck('⑧ 非法 type 整条忽略', I.extractIntent(tag({ v: 1, type: 'hack', title: 'x' })).card === null);
ck('⑧ 非法 version 整条忽略', I.extractIntent(tag({ v: 2, type: 'task', title: 'x' })).card === null);
ck('⑧ 空标题整条忽略', I.extractIntent(tag({ v: 1, type: 'task', title: '  ' })).card === null);
const badTime = I.extractIntent(tag({ v: 1, type: 'task', title: '喝药', due_at: '明天八点' }));
ck('⑧ 非法时间降级', badTime.card && badTime.card.due_at === null && badTime.card.time_unconfirmed === true && badTime.card.title === '喝药');
ck('⑧ 坏 JSON 不崩', I.extractIntent('正文 <!--JARVIS_INTENT:{bad-->').card === null);
ck('⑧ 普通正文不误报', I.extractIntent('普通回复').card === null);
ck('⑧ 模型对象不直接写库', JSON.stringify(I.payload(good.card)) === JSON.stringify({ title: '喝药', domain: 'assistant', status: 'pending', due_at: '2026-12-07 08:00' }));

// ── 引擎档案协议段（容器内只读）────────────────────────────
const profiles = execFileSync('docker', ['exec', 'sanshi-engine', 'node', '-e',
  `const D=require('node:sqlite');const d=new D.DatabaseSync('/app/data/db/messages.db',{readonly:true});
   const ids=['4a4f6c36-9597-4d24-8bc0-0f1c7f431bcd','b9700249-db1e-401b-84a1-93b88898df31'];
   for(const id of ids){const r=d.prepare('SELECT tools_prompt t FROM agent_profiles WHERE id=?').get(id);console.log(id, r && r.t && r.t.includes('docs/264') ? 'yes':'no');}`],
  { encoding: 'utf8' });
ck('① 两个档案都有协议段', (profiles.match(/\byes\b/g) || []).length === 2, profiles.trim().replace(/\n/g, ' | '));

// ── CR-021 工具数不变 ──────────────────────────────────────
const mcp = fs.readFileSync(path.join(HERE, 'mcp.mjs'), 'utf8');
ck('⑪ 工具数仍为 2', (mcp.match(/name:\s*['"](query|getDateInfo)['"]/g) || []).length === 2);

// ── 真浏览器 ────────────────────────────────────────────────
const UNIQUE = 'W264' + Date.now().toString().slice(-6);
const TEXT = `帮我记下，明天8点${UNIQUE}`;
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e).slice(0, 160)));

const sqlCount = (title, user) => {
  const q = `SELECT count(*) n FROM tasks WHERE title='${title}' AND user_id='${user}'`;
  const out = execFileSync('docker', ['exec', 'jarvis', 'node', '-e',
    `const D=require('node:sqlite');const d=new D.DatabaseSync('/app/data/jarvis.db',{readonly:true});console.log(d.prepare(${JSON.stringify(q)}).get().n)`],
    { encoding: 'utf8' });
  return Number(out.trim());
};

try {
  const login = await ctx.request.post(`${BASE}/dev/login`, { data: { username: 'niuguangzu', org_id: 'sanshi' } });
  const body = await login.json().catch(() => ({}));
  ck('前台登录 niuguangzu', login.ok() && body.ok, `HTTP ${login.status()}`);

  await page.goto(`${APP}/index.html`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#input', { timeout: 20_000 });
  await page.waitForTimeout(2500);
  ck('对话页加载无脚本异常', errors.length === 0, errors.slice(0, 2).join(' | ') || '无');

  const cardsBefore = await page.locator('.intent-card').count();

  // ② 发送后 1.2 秒内不应出卡（不再秒出）
  await page.fill('#input', TEXT);
  await page.click('#send');
  await page.waitForTimeout(1200);
  const cardsEarly = await page.locator('.intent-card').count();
  ck('② 发送后 1.2 秒内不出卡', cardsEarly === cardsBefore, `发前 ${cardsBefore} / 1.2 秒 ${cardsEarly}`);

  // ③ 等模型回复，卡应随回复出现
  await page.waitForTimeout(15000);
  const cardsAfter = await page.locator('.intent-card').count();
  ck('③ 模型回复后出卡', cardsAfter === cardsBefore + 1, `回复后 ${cardsAfter}（发前 ${cardsBefore}）`);

  // ③ 模型必须给出标签并生成卡（不是前端本地解析的标题——模型用自己的措辞）
  const cardTitle = await page.locator('.intent-card .ic-title').last().textContent().catch(() => '');
  ck('③ 卡由模型标签生成', (cardTitle || '').length > 0 && (cardTitle || '').includes(UNIQUE), cardTitle || '');

  // ④ 卡挂在助手列（左对齐）
  const inAssistant = await page.locator('.intent-card').last().evaluate((el) => !!el.closest('.row.assistant')).catch(() => false);
  ck('④ 卡在助手消息内（左对齐）', inAssistant);

  // ⑤ 正文不露标签字样
  const bodyText = await page.locator('body').innerText();
  ck('⑤ 页面不显示裸标签', !bodyText.includes('JARVIS_INTENT'));

  // ⑥ 不点确认库里没有（niuguangzu 引擎 uuid → 底座 u_8c379be4）
  const before = sqlCount(UNIQUE, 'u_8c379be4');
  ck('⑥ 不点确认库里没有', before === 0, `实测 ${before} 条`);

  // ⑨ 模型应说「待确认」话术，不应说「设好了」；若说了完成话术，警示必须挂出
  const lastText = await page.locator('.row.assistant .bubble').last().textContent().catch(() => '');
  const warned = await page.locator('.intent-warn').count();
  if (I.hasPromise(lastText || '')) {
    ck('⑨ 空口承诺挂警示', warned >= 1, `警示 ${warned} 条`);
  } else {
    ck('⑨ 模型不空口承诺（协议生效）', /确认/.test(lastText || ''), (lastText || '').slice(0, 60));
  }

  // ⑦ 点确认 → 真写库
  await page.locator('.intent-card button[data-act="confirm"]').last().click();
  await page.waitForTimeout(1500);
  const after = sqlCount(UNIQUE, 'u_8c379be4');
  ck('⑦ 点确认真写库', after === 1, `实测 ${after} 条`);
  const saved = await page.locator('.intent-card.saved').count();
  ck('⑦ 卡变「已写入」', saved >= 1, `实测 ${saved}`);

  // 清理测试数据
  execFileSync('docker', ['exec', 'jarvis', 'node', '-e',
    `const D=require('node:sqlite');const d=new D.DatabaseSync('/app/data/jarvis.db');d.prepare("DELETE FROM tasks WHERE title LIKE 'W264%'").run();console.log('cleaned')`],
    { encoding: 'utf8' });

  // ⑩ 忽略分支：发第二条，等模型出卡，点忽略后卡消失、库里无
  await page.waitForFunction(() => !document.querySelector('#typing-row'), { timeout: 30_000 }).catch(() => {});
  const T2 = 'W264' + Date.now().toString().slice(-6);
  const MSG2 = `帮我记下，明天9点${T2}`;
  await page.fill('#input', MSG2);
  await page.click('#send');
  await page.waitForTimeout(16000);
  const newCard = page.locator(`.intent-card[data-card-key="${T2}"]`);
  const newCardByTitle = page.locator('.intent-card').filter({ hasText: T2 });
  const target = (await newCard.count()) ? newCard : newCardByTitle;
  ck('⑩ 第二条卡出现', (await target.count()) >= 1);
  if (await target.count()) {
    await target.last().locator('button[data-act="dismiss"]').click();
    await page.waitForTimeout(300);
    ck('⑩ 忽略生效', (await target.count()) === 0);
    ck('⑩ 忽略后库里没有', sqlCount(T2, 'u_8c379be4') === 0);
  } else {
    ck('⑩ 忽略生效', false, '第二条卡未出现，无法测忽略');
    ck('⑩ 忽略后库里没有', false, '跳过');
  }

  ck('全程无脚本异常', errors.length === 0, errors.slice(0, 2).join(' | ') || '无');
} catch (e) {
  ck('浏览器链路执行', false, String(e && e.message || e).slice(0, 240));
} finally {
  await browser.close();
}

const pass = results.filter(Boolean).length;
console.log(`\n=== docs/264: ${pass}/${results.length} PASS ===`);
process.exit(pass === results.length ? 0 : 1);
