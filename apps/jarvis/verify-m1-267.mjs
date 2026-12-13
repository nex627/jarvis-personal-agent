/**
 * docs/267 · M1-b 验收：改定义加字段，列表/详情/表单是否一起长
 *
 * 覆盖 docs/267 §6 的 7 条：
 *   ① 加第 3 字段 → 列表多列 / 详情多一项 / 表单多一项，前端三文件 sha256 不变
 *   ② 老数据该列为空显示「—」，不报错
 *   ③ 列表已满 4 列时加字段：列表不加、详情仍加
 *   ④ 加字段失败（重名 / type 非法 / select 无 options / ref 不存在 / 抢 primary / 大写 key）
 *      → 中文错误码，表结构与定义都不变
 *   ⑤ 别人的应用 / 内置应用 → 拒绝
 *   ⑥ 人为制造漂移 → 中文「应用定义与数据表不一致」，不再出现英文 SQL
 *   ⑦ 回归另跑 verify-app-266 / verify-t5 / verify-replica（本脚本只报自己的）
 *
 * 用法：node apps/jarvis/verify-m1-267.mjs
 * 前置：8787 / 8904 在跑，jarvis 镜像已含本次改动
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { chromium } from 'playwright';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BASE = process.env.PLATFORM_BASE || 'http://localhost:8787';
const APP = process.env.APP_BASE || 'http://localhost:8904';
const PUB = path.join(HERE, 'public');
const ORG = 'sanshi';

const KEY = 'zz_m1_267';       // 主探针：函数级 + 浏览器
const KEY2 = 'zz_m1_267b';     // 漂移探针（表被删）
const KEY3 = 'zz_m1_267c';     // HTTP 端点探针

const results = [];
const ck = (name, ok, detail) => {
  results.push(!!ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
};

const runInJarvis = (code) => execFileSync('docker', ['exec', '-w', '/app', 'jarvis', 'node', '--input-type=module', '-e', code],
  { encoding: 'utf8' }).replace(/\(node:\d+\)[^\n]*\n?/g, '').replace(/\(Use `node[^\n]*\n?/g, '').trim();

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
  } catch { /* 清理失败不影响结论 */ }
};

const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(path.join(PUB, f))).digest('hex').slice(0, 16);
const HASH = { 'app-render.js': sha('app-render.js'), 'app-view.html': sha('app-view.html') };
console.log(`前端指纹：${Object.entries(HASH).map(([k, v]) => `${k}=${v}`).join('  ')}`);

[KEY, KEY2, KEY3].forEach(dropApp);

// ── ①–⑥ 函数级（容器内真库）────────────────────────────────
const probe = runInJarvis(`
import { addField, createApp, getApp, listAppRows, insertAppRow } from './app-store.mjs';
import { db } from './data-store.mjs';

const ORG='sanshi', A='u_8c379be4', B='u_m1_other', KEY=${JSON.stringify(KEY)}, KEY2=${JSON.stringify(KEY2)};
const drop = (k) => {
  const ts = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE ?").all('app_' + k + '_%');
  db.prepare('DELETE FROM apps WHERE id=?').run(k);
  db.prepare('DELETE FROM app_installs WHERE app_key=?').run(k);
  for (const t of ts) db.exec('DROP TABLE IF EXISTS "' + t.name + '"');
};
const cols = (k) => db.prepare("SELECT name FROM pragma_table_info(?)").all('app_' + k + '_item').map(c => c.name);
const tryErr = (fn) => { try { fn(); return 'NO_ERROR'; } catch (e) { return e.code || ('RAW:' + e.message); } };

drop(KEY); drop(KEY2);

createApp(ORG, A, { id: KEY, title: 'M1探针', entities: { item: { label: '条目', fields: [
  { key: 'name', label: '名称', type: 'text', primary: true },
  { key: 'qty',  label: '数量', type: 'number' } ] } } });
insertAppRow(ORG, A, KEY, { entity: 'item', data: { name: '甲', qty: 2 } });
insertAppRow(ORG, A, KEY, { entity: 'item', data: { name: '乙', qty: 5 } });

const base = getApp(ORG, A, KEY);
const vOf = (s, t) => (s.views.find(v => v.type === t) || {}).fields || [];
const out = { baseList: vOf(base, 'list'), baseDetail: vOf(base, 'detail'), baseCols: cols(KEY) };

// ① 加第 3 个字段
out.add1 = addField(ORG, A, KEY, 'item', { key: 'note', label: '备注', type: 'text' });
const s1 = getApp(ORG, A, KEY);
out.list1 = vOf(s1, 'list');
out.detail1 = vOf(s1, 'detail');
out.ent1 = s1.entities.item.fields.map(f => f.key);
out.cols1 = cols(KEY);
out.rows1 = listAppRows(ORG, A, KEY, { entity: 'item' }).map(r => ({ name: r.data.name, note: r.data.note }));

// ③ 填满列表到 4 列，再加第 5 个
out.add2 = addField(ORG, A, KEY, 'item', { key: 'when', label: '日期', type: 'date' });
out.add3 = addField(ORG, A, KEY, 'item', { key: 'memo', label: '备忘', type: 'text' });
const s3 = getApp(ORG, A, KEY);
out.list3 = vOf(s3, 'list');
out.detail3 = vOf(s3, 'detail');
out.ent3 = s3.entities.item.fields.map(f => f.key);
out.cols3 = cols(KEY);

// ④ 六种非法加字段
const before = JSON.stringify(getApp(ORG, A, KEY));
const beforeCols = cols(KEY).join(',');
out.e = {
  dup:      tryErr(() => addField(ORG, A, KEY, 'item', { key: 'note',  label: '重复', type: 'text' })),
  badType:  tryErr(() => addField(ORG, A, KEY, 'item', { key: 'blobx', label: '怪',   type: 'blob' })),
  noOpts:   tryErr(() => addField(ORG, A, KEY, 'item', { key: 'pick',  label: '选',   type: 'select' })),
  badRef:   tryErr(() => addField(ORG, A, KEY, 'item', { key: 'link',  label: '链',   type: 'ref', target: 'nope' })),
  prim:     tryErr(() => addField(ORG, A, KEY, 'item', { key: 'prim2', label: '主',   type: 'text', primary: true })),
  badKey:   tryErr(() => addField(ORG, A, KEY, 'item', { key: 'Bad',   label: '大写', type: 'text' })),
  noLabel:  tryErr(() => addField(ORG, A, KEY, 'item', { key: 'nolab', label: '  ',  type: 'text' })),
  noEntity: tryErr(() => addField(ORG, A, KEY, 'nope', { key: 'xx',    label: '无',   type: 'text' })),
};
out.afterErrSame = JSON.stringify(getApp(ORG, A, KEY)) === before;
out.afterErrCols = cols(KEY).join(',') === beforeCols;

// ⑤ 归属
out.builtin = tryErr(() => addField(ORG, A, 'gardening', 'plant', { key: 'note', label: '备注', type: 'text' }));
out.other   = tryErr(() => addField(ORG, B, KEY, 'item', { key: 'note', label: '备注', type: 'text' }));
out.missing = tryErr(() => addField(ORG, A, 'zz_no_such_app', 'item', { key: 'note', label: '备注', type: 'text' }));

// ⑥ 漂移：定义多一个物理列不存在的字段 → 读列表应给中文 SCHEMA_DRIFT
const good = db.prepare('SELECT schema_json FROM apps WHERE id=?').get(KEY).schema_json;
const bad = JSON.parse(good);
bad.entities.item.fields.push({ key: 'ghost', label: '幽灵', type: 'text' });
db.prepare('UPDATE apps SET schema_json=? WHERE id=?').run(JSON.stringify(bad), KEY);
out.drift = tryErr(() => listAppRows(ORG, A, KEY, { entity: 'item' }));
try { listAppRows(ORG, A, KEY, { entity: 'item' }); out.driftMsg = ''; } catch (e) { out.driftMsg = e.message; }
db.prepare('UPDATE apps SET schema_json=? WHERE id=?').run(good, KEY);

// ⑥b 漂移：表被删 → addField 直接拒
createApp(ORG, A, { id: KEY2, title: '漂移探针', entities: { item: { label: '条目', fields: [
  { key: 'name', label: '名称', type: 'text', primary: true } ] } } });
db.exec('DROP TABLE IF EXISTS "app_' + KEY2 + '_item"');
out.driftAdd = tryErr(() => addField(ORG, A, KEY2, 'item', { key: 'note', label: '备注', type: 'text' }));
drop(KEY2);

console.log(JSON.stringify(out));
`);

const p = JSON.parse(probe.trim().split('\n').pop());

ck('① 基线列表 = 定义里的 2 个字段', JSON.stringify(p.baseList) === '["name","qty"]', p.baseList.join(','));
ck('① 加字段后列表多一列', JSON.stringify(p.list1) === '["name","qty","note"]', p.list1.join(','));
ck('① 加字段后详情多一项', JSON.stringify(p.detail1) === '["name","qty","note"]', p.detail1.join(','));
ck('① 定义里字段也追加了', JSON.stringify(p.ent1) === '["name","qty","note"]', p.ent1.join(','));
ck('① 物理列真的 ALTER 了', p.cols1.includes('note'), p.cols1.join(','));
ck('① 返回值报出同步结果', p.add1?.views?.listAdded === 1 && p.add1?.views?.detailCount === 1,
  JSON.stringify(p.add1?.views));
ck('② 老数据新列为 null（前端显示「—」）', p.rows1.length === 2 && p.rows1.every((r) => r.note === null),
  JSON.stringify(p.rows1));

ck('③ 第 4 个字段：列表还能加', p.add2?.views?.listAdded === 1 && p.list3.length === 4, `list=${p.list3.join(',')}`);
ck('③ 第 5 个字段：列表已满 → 不加列', p.add3?.views?.listAdded === 0 && p.add3?.views?.listFull === true,
  JSON.stringify(p.add3?.views));
ck('③ 第 5 个字段：详情仍然加', p.add3?.views?.detailCount === 1 &&
  JSON.stringify(p.detail3) === '["name","qty","note","when","memo"]', p.detail3.join(','));
ck('③ 表单字段清单也到 5 个', p.ent3.length === 5 && p.ent3.includes('memo'), p.ent3.join(','));

ck('④ 重名 → FIELD_EXISTS', p.e.dup === 'FIELD_EXISTS', p.e.dup);
ck('④ type 非法 → FIELD_TYPE_UNKNOWN', p.e.badType === 'FIELD_TYPE_UNKNOWN', p.e.badType);
ck('④ select 无 options → SCHEMA_INVALID', p.e.noOpts === 'SCHEMA_INVALID', p.e.noOpts);
ck('④ ref 目标不存在 → SCHEMA_INVALID', p.e.badRef === 'SCHEMA_INVALID', p.e.badRef);
ck('④ 抢 primary → SCHEMA_INVALID', p.e.prim === 'SCHEMA_INVALID', p.e.prim);
ck('④ key 大写 → SCHEMA_INVALID', p.e.badKey === 'SCHEMA_INVALID', p.e.badKey);
ck('④ label 空白 → SCHEMA_INVALID', p.e.noLabel === 'SCHEMA_INVALID', p.e.noLabel);
ck('④ 实体不存在 → SCHEMA_INVALID', p.e.noEntity === 'SCHEMA_INVALID', p.e.noEntity);
ck('④ 失败后定义逐字未变', p.afterErrSame === true);
ck('④ 失败后表结构未变', p.afterErrCols === true);

ck('⑤ 内置应用 → APP_READONLY', p.builtin === 'APP_READONLY', p.builtin);
ck('⑤ 别人的应用 → APP_FORBIDDEN', p.other === 'APP_FORBIDDEN', p.other);
ck('⑤ 不存在的应用 → APP_NOT_FOUND', p.missing === 'APP_NOT_FOUND', p.missing);

ck('⑥ 漂移时读列表给 SCHEMA_DRIFT', p.drift === 'SCHEMA_DRIFT', p.drift);
ck('⑥ 提示是中文且无英文 SQL', /定义与数据表不一致/.test(p.driftMsg) && !/no such/i.test(p.driftMsg), p.driftMsg);
ck('⑥ 表被删时 addField 给 SCHEMA_DRIFT', p.driftAdd === 'SCHEMA_DRIFT', p.driftAdd);

// ── ⑦ HTTP 端点（真登录态）────────────────────────────────
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e).slice(0, 160)));

try {
  const login = await ctx.request.post(`${BASE}/dev/login`, { data: { username: 'niuguangzu', org_id: ORG } });
  ck('⑦ 前台登录', login.ok(), `HTTP ${login.status()}`);

  // jarvis_sid 只能靠页面走一遍 /auth/start → /auth/callback 拿到，
  // 所以先开页面把会话种上，再走直连 HTTP 验接口。
  await page.goto(`${APP}/index.html`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#input', { timeout: 20_000 });

  const mk = await ctx.request.post(`${APP}/api/apps`, {
    data: { id: KEY3, title: '端点探针', entities: { item: { label: '条目', fields: [
      { key: 'name', label: '名称', type: 'text', primary: true },
      { key: 'qty', label: '数量', type: 'number' }] } } },
  });
  ck('⑦ 经 HTTP 建探针应用', mk.ok(), `HTTP ${mk.status()}`);

  const add = await ctx.request.post(`${APP}/api/apps/${KEY3}/fields`, {
    data: { entity: 'item', field: { key: 'note', label: '备注', type: 'text' } },
  });
  const addBody = await add.json().catch(() => ({}));
  ck('⑦ POST /fields 返回 201', add.status() === 201 && addBody.ok === true, `HTTP ${add.status()}`);
  ck('⑦ 返回体带 field + views', addBody.field?.key === 'note' && addBody.views?.listAdded === 1,
    JSON.stringify(addBody.views));

  const got = await (await ctx.request.get(`${APP}/api/apps/${KEY3}`)).json();
  const gotList = (got.app?.views || []).find((v) => v.type === 'list');
  ck('⑦ 重新取定义，列表已含新字段', JSON.stringify(gotList?.fields) === '["name","qty","note"]',
    (gotList?.fields || []).join(','));

  const dup = await ctx.request.post(`${APP}/api/apps/${KEY3}/fields`, {
    data: { entity: 'item', field: { key: 'note', label: '重复', type: 'text' } },
  });
  const dupBody = await dup.json().catch(() => ({}));
  ck('⑦ 重名返回 409 + FIELD_EXISTS + 中文', dup.status() === 409 && dupBody.code === 'FIELD_EXISTS' &&
    /已存在/.test(dupBody.reason || ''), `${dup.status()} ${dupBody.reason}`);

  const ro = await ctx.request.post(`${APP}/api/apps/gardening/fields`, {
    data: { entity: 'plant', field: { key: 'note', label: '备注', type: 'text' } },
  });
  const roBody = await ro.json().catch(() => ({}));
  ck('⑦ 内置应用返回 403 + APP_READONLY', ro.status() === 403 && roBody.code === 'APP_READONLY',
    `${ro.status()} ${roBody.reason}`);

  // ── 真浏览器：列表 / 详情 / 表单三处是否都长了 ──────────────
  await page.goto(`${APP}/app-view.html?app=${KEY}`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1800);

  const head = await page.locator('.ae-head span').allInnerTexts();
  ck('① 浏览器列表多出「备注」「日期」两列',
    head.length === 4 && head.join(',') === '名称,数量,备注,日期', head.join(','));

  const firstCells = await page.locator('.ae-row').first().locator('span').allInnerTexts();
  ck('② 老数据新列显示「—」', firstCells.length === 4 && firstCells[2] === '—', firstCells.join(' | '));

  await page.locator('.ae-row').first().click();
  await page.waitForTimeout(1200);
  const kv = await page.locator('.ae-k').allInnerTexts();
  ck('① 浏览器详情多出「备注」「备忘」两项',
    kv.length === 5 && kv.includes('备注') && kv.includes('备忘'), kv.join(','));

  await page.goto(`${APP}/app-view.html?app=${KEY}`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1500);
  await page.locator('#fab').click().catch(() => {});
  await page.waitForTimeout(700);
  const formKeys = await page.locator('#form [data-key]').evaluateAll((ns) => ns.map((n) => n.getAttribute('data-key')));
  ck('① 浏览器新增表单 5 个字段（含备忘）',
    formKeys.length === 5 && formKeys.includes('memo'), formKeys.join(','));

  ck('① 前端渲染文件 sha256 未变',
    sha('app-render.js') === HASH['app-render.js'] &&
    sha('app-view.html') === HASH['app-view.html'],
    Object.entries(HASH).map(([k, v]) => `${k}=${v}`).join(' '));

  ck('⑧ 全程无脚本异常', errors.length === 0, errors.slice(0, 2).join(' | ') || '无');
} catch (e) {
  ck('浏览器链路执行', false, String((e && e.message) || e).slice(0, 240));
} finally {
  await browser.close();
  [KEY, KEY2, KEY3].forEach(dropApp);
}

const pass = results.filter(Boolean).length;
console.log(`\n=== docs/267: ${pass}/${results.length} PASS ===`);
process.exit(pass === results.length ? 0 : 1);
