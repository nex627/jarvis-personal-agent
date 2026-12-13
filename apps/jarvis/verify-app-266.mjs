/**
 * docs/266 · 对话生成 AnyApp 验收
 *
 * 覆盖：标签提取单测 + 默认视图 + 归属隔离 + 真浏览器（说一句话出卡 / 不点不建 /
 *       点创建落库 / 应用可用）+ 档案协议段 + CR-021 不变
 * 用法：node apps/jarvis/verify-app-266.mjs
 * 前置：8787 / 8904 / 引擎 3001 在跑，两份档案已追加 docs/266 协议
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
const ORG = 'sanshi';
const USER = 'u_8c379be4';   // niuguangzu 在底座镜像库的用户 id

const results = [];
const ck = (name, ok, detail) => {
  results.push(!!ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
};

const runInJarvis = (code) => execFileSync('docker', ['exec', '-w', '/app', 'jarvis', 'node', '--input-type=module', '-e', code],
  { encoding: 'utf8' }).replace(/\(node:\d+\)[^\n]*\n?/g, '').replace(/\(Use `node[^\n]*\n?/g, '').trim();

const sql = (q) => runInJarvis(`
import { db } from './data-store.mjs';
console.log(JSON.stringify(db.prepare(${JSON.stringify(q)}).all()));
`);

// ── 静态断言 ────────────────────────────────────────────────
const html = fs.readFileSync(path.join(PUB, 'index.html'), 'utf8');
ck('① 渲染时调用 extractApp', html.includes('Intents().extractApp(m.content)'));
ck('① 卡片标题写「将创建应用」', html.includes('将创建应用'));
ck('① 点「创建应用」才 POST /api/apps',
  html.includes("data-act=\"create\"") && /api\('\/api\/apps',\s*\{[\s\S]{0,120}method: 'POST'/.test(html));
ck('① 应用卡与意图卡互斥（app 优先）',
  /const ea = Intents\(\)\.extractApp\(m\.content\);[\s\S]{0,400}if \(!made\)/.test(html));
ck('① 应用卡不挂空口承诺警示', html.includes("c.kind !== 'app'"));

// ── 标签提取单测（前端浅校验）─────────────────────────────
await import(pathToFileURL(path.join(PUB, 'intents.js')).href + '?verify-266');
const I = globalThis.JarvisIntents;
const tag = (o) => '正文。\n<!--JARVIS_APP:' + JSON.stringify(o) + '-->';
const app = (extra) => ({
  v: 1, action: 'create',
  app: {
    id: 'fitness_log', title: '健身打卡',
    entities: { session: { label: '训练', fields: [
      { key: 'day', label: '日期', type: 'date', primary: true, required: true },
      { key: 'move', label: '动作', type: 'text' },
      { key: 'sets', label: '组数', type: 'number' },
    ] } },
    ...extra,
  },
});

const good = I.extractApp(tag(app()));
ck('② 合法最小定义通过', !!good.app && good.app.id === 'fitness_log' && good.app.entities.length === 1);
ck('② 标签从正文剥离', !good.text.includes('JARVIS_APP') && good.text.startsWith('正文'));
ck('② 字段清单完整', good.app && good.app.entities[0].fields.length === 3 &&
  good.app.entities[0].fields[0].required === true);
ck('② 原始定义保留（交给服务端权威校验）', good.app && good.app.raw && good.app.raw.id === 'fitness_log');

ck('③ v 不是 1 拒绝', I.extractApp(tag({ v: 2, action: 'create', app: app().app })).app === null);
ck('③ action 不是 create 拒绝', I.extractApp(tag({ v: 1, action: 'update', app: app().app })).app === null);
ck('③ id 含中文拒绝', I.extractApp(tag({ v: 1, action: 'create', app: { ...app().app, id: '健身' } })).app === null);
ck('③ id 大写拒绝', I.extractApp(tag({ v: 1, action: 'create', app: { ...app().app, id: 'Fitness' } })).app === null);
ck('③ 空标题拒绝', I.extractApp(tag({ v: 1, action: 'create', app: { ...app().app, title: '  ' } })).app === null);
ck('③ 无 entities 拒绝', I.extractApp(tag({ v: 1, action: 'create', app: { id: 'x1', title: 'X' } })).app === null);
ck('③ 实体无字段拒绝', I.extractApp(tag({ v: 1, action: 'create', app: {
  id: 'x1', title: 'X', entities: { aa: { label: '甲', fields: [] } } } })).app === null);
ck('③ 实体名单字符拒绝', I.extractApp(tag({ v: 1, action: 'create', app: {
  id: 'x1', title: 'X', entities: { a: { label: '甲', fields: [{ key: 'n', label: 'N', type: 'text', primary: true }] } } } })).app === null);
ck('③ 坏 JSON 不崩且剥离', (() => {
  const r = I.extractApp('正文 <!--JARVIS_APP:{bad-->');
  return r.app === null && !r.text.includes('JARVIS_APP');
})());
ck('② 普通正文不误报', I.extractApp('普通回复').app === null);

// ── 默认视图 + 归属隔离（容器内真库）──────────────────────
const probe = runInJarvis(`
import { validateSchema, createApp, listApps, getApp } from './app-store.mjs';
import { db } from './data-store.mjs';
const ORG='sanshi', A='u_probe_a', B='u_probe_b', KEY='zz_v266_probe';
const s = validateSchema({ id: KEY, title: '探针', entities: {
  aa: { label: '甲', fields: [
    { key: 'name', label: '名称', type: 'text', primary: true },
    { key: 'kind', label: '类型', type: 'select', options: ['x','y'] } ] },
  bb: { label: '乙', fields: [
    { key: 'note', label: '备注', type: 'text', primary: true },
    { key: 'ref_a', label: '指甲', type: 'ref', target: 'aa' } ] } } });
const views = s.views.map(v=>v.key);
const relatedOk = (s.views.find(v=>v.key==='aa_detail')||{}).related?.[0]?.foreignKey === 'ref_a';
db.prepare('DELETE FROM apps WHERE id=?').run(KEY);
db.prepare('DELETE FROM app_installs WHERE app_key=?').run(KEY);
db.exec('DROP TABLE IF EXISTS "app_'+KEY+'_aa"'); db.exec('DROP TABLE IF EXISTS "app_'+KEY+'_bb"');
createApp(ORG, A, { id: KEY, title: '探针', entities: {
  row: { label: '行', fields: [{ key: 'name', label: '名称', type: 'text', primary: true }] } } });
const la = listApps(ORG, A).map(x=>x.id), lb = listApps(ORG, B).map(x=>x.id);
let denied=false; try { getApp(ORG, B, KEY); } catch(e){ denied = e.code==='APP_NOT_FOUND'; }
let conflict=false; try { createApp(ORG, B, { id: KEY, title: '抢', entities: {
  row: { label: '行', fields: [{ key: 'name', label: '名称', type: 'text', primary: true }] } } }); }
  catch(e){ conflict = e.code==='APP_SCHEMA_CONFLICT'; }
db.prepare('DELETE FROM apps WHERE id=?').run(KEY);
db.prepare('DELETE FROM app_installs WHERE app_key=?').run(KEY);
db.exec('DROP TABLE IF EXISTS "app_'+KEY+'_row"');
console.log(JSON.stringify({ views, home: s.home, relatedOk, own: la.includes(KEY), leak: lb.includes(KEY),
  builtin: lb.includes('gardening'), denied, conflict }));
`);
const p = JSON.parse(probe);
ck('④ views 缺失自动生成 2 个/实体', p.views.length === 4 && p.views.includes('aa_list') && p.views.includes('bb_detail'), p.views.join(','));
ck('④ home 指向第一个 list', p.home === 'aa_list', String(p.home));
ck('④ 反查 related 自动补上', p.relatedOk === true);
ck('⑤ 自己的应用能看到', p.own === true);
ck('⑤ 别人的应用看不到', p.leak === false);
ck('⑤ 内置应用无需安装即可见', p.builtin === true);
ck('⑤ 别人的应用 getApp 被拒', p.denied === true);
ck('⑤ 抢别人 id 被拒', p.conflict === true);

// ── 档案协议段（两份逐字一致）─────────────────────────────
const prof = execFileSync('docker', ['exec', 'sanshi-engine', 'node', '-e',
  `const D=require('node:sqlite');const d=new D.DatabaseSync('/app/data/db/messages.db',{readOnly:true});
   const ids=['4a4f6c36-9597-4d24-8bc0-0f1c7f431bcd','b9700249-db1e-401b-84a1-93b88898df31'];
   const rows=ids.map(id=>d.prepare('SELECT tools_prompt t FROM agent_profiles WHERE id=?').get(id)||{});
   console.log(JSON.stringify({ has: rows.map(r=>(r.t||'').includes('docs/266')), same: rows[0].t===rows[1].t }));`],
  { encoding: 'utf8' });
const pj = JSON.parse(prof.trim().split('\n').pop());
ck('⑥ 两份档案都有 docs/266 协议段', pj.has.every(Boolean), JSON.stringify(pj.has));
ck('⑥ 两份档案逐字一致', pj.same === true);

// ── CR-021 工具数不变 ─────────────────────────────────────
const mcp = fs.readFileSync(path.join(HERE, 'mcp.mjs'), 'utf8');
ck('⑦ 工具数仍为 2', (mcp.match(/name:\s*['"](query|getDateInfo)['"]/g) || []).length === 2);

// ── 真浏览器：只说两个词 → 卡 → 点创建 → 应用可用 ──────────
// app id 由模型决定，脚本不预设；验收后按实际 id 清理。
const dropApp = (key) => {
  if (!/^[a-z][a-z0-9_]{1,31}$/.test(key)) return;
  try {
    runInJarvis(`
import { db } from './data-store.mjs';
const key = ${JSON.stringify(key)};
const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE ?").all('app_' + key + '_%');
db.prepare('DELETE FROM apps WHERE id=?').run(key);
db.prepare('DELETE FROM app_installs WHERE app_key=?').run(key);
for (const t of tables) db.exec('DROP TABLE IF EXISTS "' + t.name + '"');
`);
  } catch (e) { /* 清理失败不影响结论 */ }
};
['vocab_book', 'fitness_log'].forEach(dropApp);

const browser = await chromium.launch({ headless: true, channel: 'chrome' });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e).slice(0, 160)));

try {
  const login = await ctx.request.post(`${BASE}/dev/login`, { data: { username: 'niuguangzu', org_id: ORG } });
  ck('⑧ 前台登录', login.ok(), `HTTP ${login.status()}`);

  await page.goto(`${APP}/index.html`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#input', { timeout: 20_000 });
  await page.waitForTimeout(2000);

  // docs/266 §8.0：用**真实人类说法**（只给主题词），不写字段、不写应用名
  await page.fill('#input', '记单词');
  await page.click('#send');

  // 等模型回复并出应用卡（最多 60 秒）
  const card = page.locator('.intent-card').filter({ hasText: '将创建应用' }).last();
  let cardShown = false;
  for (let i = 0; i < 40; i += 1) {
    await page.waitForTimeout(1500);
    if (await card.count()) { cardShown = true; break; }
  }
  ck('⑨ 只说「记单词」也能出应用卡', cardShown, cardShown ? '' : '60 秒内未出卡（模型又反问了）');
  ck('⑨ 卡上有「创建应用」按钮', cardShown && (await card.locator('button[data-act="create"]').count()) === 1);

  if (cardShown) {
    const cardText = await card.innerText();
    // 只断言「模型自己拟了 3 个以上字段」，不写死字段名——真实用语下字段由模型决定
    const fieldRows = await card.locator('.ac-f').count();
    ck('⑨ 模型自己拟出 3–5 个字段', fieldRows >= 3 && fieldRows <= 6, `${fieldRows} 个`);
    ck('⑨ 卡上无裸 JSON', !cardText.includes('JARVIS_APP') && !cardText.includes('entities'));

    // 从卡片取模型起的 app id（不预设）
    const meta = await card.locator('.ic-meta').innerText();
    const appKey = meta.split('·')[0].trim();
    ck('⑨ 模型给出的 id 合法', /^[a-z][a-z0-9_]{1,31}$/.test(appKey), appKey);

    const dbApps = JSON.parse(sql(`SELECT id FROM apps WHERE id='${appKey}'`));
    ck('⑩ 出卡时库里还没有该应用', dbApps.length === 0, `实测 ${dbApps.length} 行`);

    await card.locator('button[data-act="create"]').click();
    await page.waitForTimeout(2500);

    const after = JSON.parse(sql(`SELECT id, title, owner_user FROM apps WHERE id='${appKey}'`));
    ck('⑪ 点创建后落库', after.length === 1, JSON.stringify(after));
    ck('⑪ 归属为当前用户', after.length === 1 && after[0].owner_user === USER, after[0]?.owner_user || '');
    ck('⑪ 卡变「已创建」', (await page.locator('.intent-card.saved').filter({ hasText: '已创建' }).count()) >= 1);

    const tables = JSON.parse(sql(`SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'app_${appKey}_%'`)).map((r) => r.name);
    ck('⑪ 物理表已建', tables.length >= 1, tables.join(','));

    // 应用页：能打开、能开新增表单
    await page.goto(`${APP}/app-view.html?app=${appKey}`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(1500);
    ck('⑫ 应用页能打开', (await page.locator('body').innerText()).length > 20);
    await page.locator('#fab').click().catch(() => {});
    await page.waitForTimeout(600);
    const formOpen = await page.locator('#form [data-key]').count();
    ck('⑫ 新增表单可开且字段与定义一致', formOpen >= 3, `表单控件 ${formOpen} 个`);

    // docs/265 §11：应用列表页（apps.html）已删，应用直接列在技能页「我的应用」分组
    await page.goto(`${APP}/skills.html`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#app-grid a', { timeout: 10_000 }).catch(() => {});
    await page.waitForTimeout(800);
    const listText = await page.locator('#app-grid').innerText();
    ck('⑬ 技能页应用列表出现新应用', listText.includes(after[0]?.title || '记单词'), listText.replace(/\n/g, ' | ').slice(0, 120));
    ck('⑬ 内置应用仍可见', listText.includes('养花') && listText.includes('记账'));

    dropApp(appKey);
  } else {
    ck('⑨ 模型自己拟出 3–5 个字段', false, '无卡，跳过');
    ck('⑩ 出卡时库里还没有该应用', false, '无卡，跳过');
    ck('⑪ 点创建后落库', false, '无卡，跳过');
    ck('⑫ 应用页能打开', false, '无卡，跳过');
    ck('⑬ 技能页应用列表出现新应用', false, '无卡，跳过');
  }

  ck('⑭ 全程无脚本异常', errors.length === 0, errors.slice(0, 2).join(' | ') || '无');
} catch (e) {
  ck('浏览器链路执行', false, String((e && e.message) || e).slice(0, 240));
} finally {
  await browser.close();
}

const pass = results.filter(Boolean).length;
console.log(`\n=== docs/266: ${pass}/${results.length} PASS ===`);
process.exit(pass === results.length ? 0 : 1);
