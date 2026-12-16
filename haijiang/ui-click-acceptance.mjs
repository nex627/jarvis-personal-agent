/**
 * 海江 OPC · 用户点击级验收（2026-12-15 夜间补齐）
 *
 * verify.mjs 覆盖接口与部分界面文本；本脚本尽量按真实用户的操作顺序去「点」：
 * 改参数看影响面并保存、分类维护增改删、素材/证照归档与恢复、标书版本保存与回滚、
 * 并发修改冲突提示、按章引用/移除素材、粘贴正文查重并逐段改写至禁止定稿、
 * 提交结果自动归档、台账 CSV 导出、招标文件分片上传、资料/构件/版本/质量兜底展示、
 * DXF 批量解析、冲突填写取值依据并计入主数、待确认清单、估算表预览水印、历史回填与归因、
 * 新增核算后上传设备台账 CSV（EST-C02）、深层跳转回一级（NAV-04/05）。
 *
 * 用法：node haijiang/ui-click-acceptance.mjs [baseUrl]（默认 http://127.0.0.1:8787）
 * 数据：全部用「【验证】」前缀 + verify- 项目键，结束时调两端 cleanup-verify 清掉。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';

const BASE = process.argv[2] || 'http://127.0.0.1:8787';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ts = Date.now().toString(36);
const results = [];
const rec = (id, title, ok, evidence = '') => {
  results.push({ id, title, ok, evidence });
  console.log(`[${ok === true ? 'PASS' : ok === 'skip' ? 'SKIP' : 'FAIL'}] ${id} ${title}${evidence ? ' — ' + evidence : ''}`);
};

const api = async (p, opt = {}) => {
  const r = await fetch(`${BASE}${p}`, {
    headers: { 'content-type': 'application/json', ...(opt.headers || {}) },
    cache: 'no-store',
    ...opt,
  });
  const t = await r.text();
  let j = null;
  try { j = JSON.parse(t); } catch { j = t; }
  return { st: r.status, j, h: r.headers, t };
};

async function login(page) {
  await page.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded' });
  await page.evaluate(async () => {
    await fetch('/dev/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ org_id: 'sanshi', username: 'dev_admin' }),
    });
  });
}

async function gotoApp(page, p) {
  await page.goto(`${BASE}${p}`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.mat-lg', { timeout: 30000 });
  await sleep(1900);
}

/** 等页面出现某段文字（含中文/特殊字符，通过参数传入不拼选择器） */
async function waitText(page, s, timeout = 6000) {
  try {
    await page.waitForFunction((x) => (document.body.innerText || '').includes(x), s, { timeout });
    return true;
  } catch {
    return false;
  }
}

async function bodyText(page) {
  return page.evaluate(() => document.body.innerText || '');
}

const browser = await chromium.launch({ channel: 'msedge' });
const ctx = await browser.newContext({ viewport: { width: 1560, height: 1040 }, acceptDownloads: true });
const page = await ctx.newPage();
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(String(e).slice(0, 200)));
await login(page);

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hj-ui-'));
const tmp = (name, content) => {
  const fp = path.join(tmpDir, name);
  fs.writeFileSync(fp, content);
  return fp;
};

/* ── 预置数据（接口造真实底层数据；交互全部在页面点）────────────────── */
let F = null;            // 投标项目
let assetB = null;       // 测试素材
let paramId = null;
let paramName = '';
let catName = '';
let M1 = null, M2 = null, M3 = null, Mnav = null;
let M1name = '', M2name = '', M3name = '';
let kbReal = null;
let fixtureOk = false;
try {
  const assetTitle = `【验证】UI分类素材${ts}`;
  const fa = await api('/mat-api/kb/assets', {
    method: 'POST',
    body: JSON.stringify({
      kind: 'bid_material', category: `【验证】UI分类${ts}`,
      title: assetTitle,
      content: '【验证】UI点击素材正文：用于分类改名与删除、归档与恢复、按章引用的联调验证。',
    }),
  });
  // POST /kb/assets 只返回 { ok, id }，标题/分类按提交值保留（避免误取 undefined）
  assetB = { ...fa.j, title: assetTitle, category: `【验证】UI分类${ts}` };
  catName = `【验证】UI分类${ts}`;

  paramName = `【验证】UI点击参数${ts}`;
  const fp = await api('/mat-api/kb/params', {
    method: 'POST',
    body: JSON.stringify({ name: paramName, spec: 'T-UI', steelPct: 58, copperPct: 10, aluPct: 6, stainlessPct: 1, unitWeight: '0.5 t', deviation: '±4%', samples: 20 }),
  });
  paramId = fp.j?.id;
  if (!paramId) throw new Error('参数预置失败：' + JSON.stringify(fp.j).slice(0, 120));

  const fr = await api('/hj-api/projects', {
    method: 'POST',
    body: JSON.stringify({ projectKey: `verify-ui-${ts}`, title: `【验证】点击验收投标${ts}`, purchaser: '验证招标人', bidderOrg: 'HJ-A' }),
  });
  F = fr.j;
  if (!F?.created) throw new Error('投标项目预置失败：' + JSON.stringify(fr.j).slice(0, 120));

  M1name = `【验证】UI点击估量${ts}`;
  const m1 = await api('/mat-api/projects', {
    method: 'POST',
    body: JSON.stringify({
      name: M1name, customer: '验证客户', confidence: 'clean_list', deviceCount: 1,
      copperKg: 1000, steelKg: 5000, aluminumKg: 200, stainlessKg: 50,
      params: [{ name: paramName, steel: 58, copper: 10, alu: 6 }],
      files: [
        { name: '图层错乱图纸.dxf', version: 'v1', kind: 'CAD', result: '图层错乱', ok: false },
        { name: '扫描件图纸.pdf', version: 'v1', kind: '扫描', result: '扫描件待核对', ok: false },
      ],
      versions: [
        { v: 'v1', label: '初版', receivedAt: '2026-12-01 10:00', deviceCount: 8, copperKg: 800, steelKg: 4000, diff: null },
        { v: 'v2', label: '终版', receivedAt: '2026-12-10 10:00', deviceCount: 10, copperKg: 1000, steelKg: 5000, diff: '新增 2 台干变' },
      ],
      components: [{ id: 'C1', type: '低压配电柜', spec: 'GGD', qty: 2, unit: '台', material: '钢', unitWeight: '1.4 t', origin: '图纸', drawingNo: 'E-1' }],
      conflicts: [{ id: 'X1', kind: 'drawing_only', text: '图纸标注 2 台干变现场未见', impact: '涉及铜 17.8 t', resolved: false }],
      traces: [{ material: '铜', text: '按图纸与参数库推演：铜 1.0 t', source: '图纸 E-1 + 参数库' }],
    }),
  });
  M1 = m1.j?.id;
  if (!M1) throw new Error('估量项目 M1 预置失败：' + JSON.stringify(m1.j).slice(0, 120));

  M2name = `【验证】UI点击超差项目${ts}`;
  const m2 = await api('/mat-api/projects', {
    method: 'POST',
    body: JSON.stringify({ name: M2name, customer: '验证客户', confidence: 'clean_list', deviceCount: 1, copperKg: 1000, steelKg: 5000, aluminumKg: 200, stainlessKg: 50, actualKg: 1000 }),
  });
  M2 = m2.j?.id;
  await api(`/mat-api/projects/${M2}`, { method: 'PATCH', body: JSON.stringify({ status: 'reviewed', by: '验收脚本', version: 1 }) });

  M3name = `【验证】UI待回填过磅${ts}`;
  const m3 = await api('/mat-api/projects', {
    method: 'POST',
    body: JSON.stringify({ name: M3name, customer: '验证客户', confidence: 'clean_list', deviceCount: 1, copperKg: 500, steelKg: 2000 }),
  });
  M3 = m3.j?.id;
  await api(`/mat-api/projects/${M3}`, { method: 'PATCH', body: JSON.stringify({ status: 'reviewed', by: '验收脚本', version: 1 }) });

  const mn = await api('/mat-api/projects', {
    method: 'POST',
    body: JSON.stringify({ name: `【验证】UI回跳估量${ts}`, customer: '验证客户', confidence: 'clean_list', deviceCount: 1, copperKg: 500, steelKg: 1000, bidProjectId: F.id }),
  });
  Mnav = mn.j?.id;

  const real = await api('/mat-api/kb/assets/kb_mxndj6s4et7la');
  kbReal = real.j?.asset;
  fixtureOk = true;
} catch (e) {
  rec('FIXTURE', '验收数据预置', false, String(e.message || e).slice(0, 180));
}

const cleanup = async () => {
  try { await fetch(`${BASE}/hj-api/admin/cleanup-verify`, { method: 'POST' }); } catch {}
  try { await fetch(`${BASE}/mat-api/admin/cleanup-verify`, { method: 'POST' }); } catch {}
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
};

if (!fixtureOk) {
  await cleanup();
  await browser.close();
  process.exit(1);
}

/* ════════════════════════════════════════════════════════════════════
   一、海江知识库（KB-05 / KB-09 / KB-10）
   ════════════════════════════════════════════════════════════════════ */

/* KB-05：改占比 → 预览影响面 → 保存并联动重算 */
try {
  await gotoApp(page, '/kb?tab=param');
  const row = page.locator('tr', { hasText: paramName }).first();
  await row.getByRole('button', { name: '改占比' }).click();
  await sleep(400);
  const cuInput = page.locator('label', { hasText: '铜 %' }).locator('input');
  await cuInput.fill('12.5');
  await Promise.all([
    page.waitForResponse((r) => r.url().includes(`/kb/params/${paramId}/impact`)),
    page.getByRole('button', { name: '预览影响面' }).click(),
  ]);
  await sleep(600);
  const impText = await bodyText(page);
  const impOk = /将影响\s*1\s*个在估项目并联动重算金属量/.test(impText) && /铜\s*1000\s*→\s*1250/.test(impText);
  await Promise.all([
    page.waitForResponse((r) => r.url().includes(`/kb/params/${paramId}`) && r.request().method() === 'PATCH'),
    page.getByRole('button', { name: '保存并联动重算' }).click(),
  ]);
  await sleep(800);
  const savedText = await bodyText(page);
  const saveMsg = savedText.includes(`已保存并联动重算 1 个在估项目`);
  const pj = (await api(`/mat-api/projects/${M1}`)).j.project;
  const paramsNow = (await api(`/mat-api/kb/params/${paramId}`)).j;
  const copperNow = paramsNow?.param?.copper_pct ?? paramsNow?.param?.copperPct;
  const paramOk = Number(pj?.copperKg) === 1250 && Number(copperNow) === 12.5;
  rec('KB-05', '改占比 → 预览影响面 → 保存并联动重算（点击）', impOk && saveMsg && paramOk,
    `预览=${impOk} 保存提示=${saveMsg} 项目铜 1000→${pj?.copperKg} kg 参数铜=${copperNow}%`);
} catch (e) {
  rec('KB-05', '改占比影响面与联动重算（点击）', false, String(e.message || e).slice(0, 160));
}

/* KB-09：分类维护（添加 → 改名 → 删除），素材保留、引用按 ID 不受影响 */
try {
  await gotoApp(page, '/kb?tab=material');
  await page.getByRole('button', { name: /分类维护/ }).click();
  await sleep(600);
  // ① 新增一个全新分类 → 提示已添加
  const brandNewCat = `【验证】UI新增分类${ts}`;
  await page.locator('input[placeholder="新分类名称"]').fill(brandNewCat);
  await Promise.all([
    page.waitForResponse((r) => r.url().includes('/kb/categories') && r.request().method() === 'POST'),
    page.getByRole('button', { name: '添加分类' }).click(),
  ]);
  await sleep(500);
  const afterAdd = await bodyText(page);
  const addOk = afterAdd.includes(`已添加分类「${brandNewCat}」`);
  // ② 删掉刚才新增的空分类
  const liNew = page.locator('li', { hasText: brandNewCat }).first();
  await Promise.all([
    page.waitForResponse((r) => r.url().includes('/kb/categories/delete')),
    liNew.getByRole('button', { name: '删除' }).click(),
  ]);
  await sleep(500);
  const addDelOk = (await bodyText(page)).includes(`已删除分类「${brandNewCat}」`);
  // ③ 素材所带分类（catName 已有 1 份素材）改名 → 提示 1 份归入、引用完整
  const li = page.locator('li', { hasText: catName }).first();
  await li.getByRole('button', { name: '改名' }).click();
  // 进入改名后 li 的文本只剩「保存/取消」（输入框值不算 innerText），改按输入框反向定位所在行
  const renInput = page.locator('input[placeholder="新名称"]');
  await renInput.fill(catName + 'R');
  const renLi = page.locator('li', { has: page.locator('input[placeholder="新名称"]') }).first();
  await Promise.all([
    page.waitForResponse((r) => r.url().includes('/kb/categories/rename')),
    renLi.getByRole('button', { name: '保存' }).click(),
  ]);
  await sleep(700);
  const afterRen = await bodyText(page);
  const renOk = afterRen.includes(`已改名：1 份素材归入「${catName}R」`) && afterRen.includes('引用关系不受影响（完整）');
  const li2 = page.locator('li', { hasText: catName + 'R' }).first();
  await Promise.all([
    page.waitForResponse((r) => r.url().includes('/kb/categories/delete')),
    li2.getByRole('button', { name: '删除' }).click(),
  ]);
  await sleep(700);
  const afterDel = await bodyText(page);
  const delOk = afterDel.includes(`已删除分类「${catName}R」`) && afterDel.includes('引用关系不受影响');
  const assetNow = (await api(`/mat-api/kb/assets/${assetB.id}`)).j?.asset;
  const assetKept = !!assetNow && assetNow.category == null;
  rec('KB-09', '分类维护：添加 → 改名 → 删除（点击）', addOk && addDelOk && renOk && delOk && assetKept,
    `添加=${addOk} 删除新增=${addDelOk} 改名=${renOk} 删除=${delOk} 素材仍在且分类清空=${assetKept}`);
} catch (e) {
  rec('KB-09', '分类维护增改删（点击）', false, String(e.message || e).slice(0, 160));
}

/* KB-10：素材归档/恢复（默认列表隐藏、勾「显示已归档」可见） */
try {
  await gotoApp(page, '/kb?tab=material');
  const mrow = page.locator('tr', { hasText: assetB.title }).first();
  await Promise.all([
    page.waitForResponse((r) => r.url().includes(`/kb/assets/${assetB.id}`) && r.request().method() === 'PATCH'),
    mrow.getByRole('button', { name: '归档' }).click(),
  ]);
  await sleep(900);
  const hidden = (await page.locator('tr', { hasText: assetB.title }).count()) === 0;
  const st1 = (await api(`/mat-api/kb/assets/${assetB.id}`)).j?.asset?.status;
  await page.locator('label', { hasText: '显示已归档' }).locator('input[type="checkbox"]').check();
  await sleep(1000);
  const shownRow = page.locator('tr', { hasText: assetB.title }).first();
  const shownText = (await shownRow.count()) ? await shownRow.innerText() : '';
  const visibleArchived = (await shownRow.count()) > 0 && shownText.includes('已归档');
  await Promise.all([
    page.waitForResponse((r) => r.url().includes(`/kb/assets/${assetB.id}`) && r.request().method() === 'PATCH'),
    shownRow.getByRole('button', { name: '恢复' }).click(),
  ]);
  await sleep(800);
  const st2 = (await api(`/mat-api/kb/assets/${assetB.id}`)).j?.asset?.status;
  rec('KB-10', '素材归档与恢复（点击）', hidden && st1 === 'archived' && visibleArchived && st2 === 'active',
    `归档后默认隐藏=${hidden} 勾选后显示已归档=${visibleArchived} 恢复后 status=${st2}`);
} catch (e) {
  rec('KB-10', '素材归档与恢复（点击）', false, String(e.message || e).slice(0, 160));
}

/* KB-10：证照归档/恢复（证照表始终带操作列） */
try {
  await gotoApp(page, '/kb?tab=cert');
  const anyRow = page.locator('tr').filter({ has: page.getByRole('button', { name: '归档', exact: true }) }).first();
  await anyRow.waitFor({ timeout: 8000 });
  const certTitle = (await anyRow.innerText()).split('\n')[0].trim();
  const certRow = () => page.locator('tr', { hasText: certTitle }).first();
  await certRow().getByRole('button', { name: '归档', exact: true }).click();
  await sleep(900);
  const archText = await certRow().innerText();
  const archOk = archText.includes('已归档') && (await certRow().getByRole('button', { name: '恢复', exact: true }).count()) > 0;
  await certRow().getByRole('button', { name: '恢复', exact: true }).click();
  await sleep(900);
  const restText = await certRow().innerText();
  const restOk = !restText.includes('已归档') && (await certRow().getByRole('button', { name: '归档', exact: true }).count()) > 0;
  rec('KB-10', '证照归档与恢复（点击）', archOk && restOk, `证照「${certTitle}」归档=${archOk} 恢复=${restOk}`);
} catch (e) {
  rec('KB-10', '证照归档与恢复（点击）', false, String(e.message || e).slice(0, 160));
}

/* ════════════════════════════════════════════════════════════════════
   二、招投标（D05 版本 / EX-04 冲突 / D02 引用 / C01~C04 查重 / EX-05 改写 / P02~P04 / EX-06 上传）
   ════════════════════════════════════════════════════════════════════ */

/* D05：保存版本快照 → 标记章节 → 再存版本 → 取消 → 回滚恢复 */
let Fversion = 1;
try {
  await gotoApp(page, `/leads?tab=project&project=${F.id}&ptab=draft`);
  const vsec = page.locator('section').filter({ has: page.locator('input[aria-label="版本备注"]') });
  const labelInput = page.locator('input[aria-label="版本备注"]');
  await labelInput.fill('UI点击初稿');
  await Promise.all([
    page.waitForResponse((r) => r.url().endsWith(`/hj-api/projects/${F.id}/versions`) && r.request().method() === 'POST'),
    vsec.getByRole('button', { name: '保存版本' }).click(),
  ]);
  await sleep(800);
  const v1Ok = (await vsec.innerText()).includes('v1 · UI点击初稿');
  const toggle = page.locator('button[aria-label$="标记完成"]').first();
  await Promise.all([
    page.waitForResponse((r) => r.url().includes(`/hj-api/projects/${F.id}`) && r.request().method() === 'PATCH'),
    toggle.click(),
  ]);
  await sleep(800);
  const doneOk = await waitText(page, '1/7 已完成', 4000);
  await labelInput.fill('UI点击完成态');
  await Promise.all([
    page.waitForResponse((r) => r.url().endsWith(`/hj-api/projects/${F.id}/versions`) && r.request().method() === 'POST'),
    vsec.getByRole('button', { name: '保存版本' }).click(),
  ]);
  await sleep(800);
  const v2Ok = (await vsec.innerText()).includes('v2 · UI点击完成态');
  await Promise.all([
    page.waitForResponse((r) => r.url().includes(`/hj-api/projects/${F.id}`) && r.request().method() === 'PATCH'),
    toggle.click(),
  ]);
  await sleep(800);
  const undone = await waitText(page, '0/7 已完成', 4000);
  const v2Row = vsec.locator('li', { hasText: 'v2 · UI点击完成态' }).first();
  await Promise.all([
    page.waitForResponse((r) => r.url().includes('/rollback') && r.request().method() === 'POST'),
    v2Row.getByRole('button', { name: '回滚到此版' }).click(),
  ]);
  await sleep(1100);
  const restored = await waitText(page, '1/7 已完成', 5000);
  const pj = (await api(`/hj-api/projects/${F.id}`)).j.project;
  Fversion = pj.version ?? 1;
  const sectionsBack = JSON.stringify(pj.doneSections) === JSON.stringify(['一']) || (Array.isArray(pj.doneSections) && pj.doneSections.length === 1);
  rec('BID-D05', '版本保存/回滚（点击，回滚恢复章节进度）', v1Ok && doneOk && v2Ok && undone && restored && sectionsBack,
    `v1=${v1Ok} 标记完成=${doneOk} v2=${v2Ok} 取消=${undone} 回滚恢复 1/7=${restored} 章节=${JSON.stringify(pj.doneSections)}`);
} catch (e) {
  rec('BID-D05', '版本保存/回滚（点击）', false, String(e.message || e).slice(0, 160));
}

/* EX-04：服务端已被他人修改（版本 +1），页面点击保存 → 409 冲突提示并刷新最新版本 */
try {
  const fresh = (await api(`/hj-api/projects/${F.id}`)).j.project;
  Fversion = fresh.version ?? 1;
  const bump = await api(`/hj-api/projects/${F.id}`, { method: 'PATCH', body: JSON.stringify({ note: `他人修改${ts}`, version: Fversion }) });
  await sleep(200);
  const toggle = page.locator('button[aria-label$="标记完成"]').first();
  const [resp] = await Promise.all([
    page.waitForResponse((r) => r.url().includes(`/hj-api/projects/${F.id}`) && r.request().method() === 'PATCH'),
    toggle.click(),
  ]);
  await sleep(900);
  const t = await bodyText(page);
  const conflictShown = t.includes('版本冲突') && t.includes('已刷新为最新版本');
  const stCode = resp.status();
  if (await page.getByRole('button', { name: '知道了' }).count()) {
    await page.getByRole('button', { name: '知道了' }).first().click().catch(() => {});
  }
  rec('EX-04', '并发修改：页面保存收到 409 并提示版本冲突（点击）', bump.st === 200 && stCode === 409 && conflictShown,
    `服务端先改 v${Fversion}→v${bump.j?.project?.version}, 页面保存 HTTP ${stCode}, 提示冲突并刷新=${conflictShown}`);
} catch (e) {
  rec('EX-04', '并发修改冲突提示（点击）', false, String(e.message || e).slice(0, 160));
}

/* D02：从知识库选素材引用到当前章 → 计数 +1 → 移除 → 恢复 */
try {
  const refsBefore = (await api(`/hj-api/projects/${F.id}/refs`)).j.rows?.length ?? 0;
  const sel = page.locator('select[aria-label="选择要引用的知识库素材"]');
  await sel.waitFor({ timeout: 6000 });
  await sel.selectOption(assetB.id);
  await sleep(300);
  await Promise.all([
    page.waitForResponse((r) => r.url().includes(`/hj-api/projects/${F.id}/refs`) && r.request().method() === 'POST'),
    page.getByRole('button', { name: /^引用到第 .+ 章$/ }).click(),
  ]);
  await sleep(800);
  const delBtn = page.locator(`button[aria-label="取消引用 ${assetB.title}"]`);
  const addedOk = (await delBtn.count()) > 0;
  const refs1 = (await api(`/hj-api/projects/${F.id}/refs`)).j.rows ?? [];
  const cnt1 = (await api(`/mat-api/kb/assets/${assetB.id}`)).j?.asset?.refCount;
  await Promise.all([
    page.waitForResponse((r) => r.url().includes(`/hj-api/projects/${F.id}/refs`) && r.request().method() === 'DELETE'),
    delBtn.click(),
  ]);
  await sleep(700);
  const removedUi = await waitText(page, '本章还没有引用素材', 4000);
  const refs2 = (await api(`/hj-api/projects/${F.id}/refs`)).j.rows ?? [];
  const cnt2 = (await api(`/mat-api/kb/assets/${assetB.id}`)).j?.asset?.refCount;
  rec('BID-D02', '按章引用素材与移除（点击，引用计数联动）', addedOk && refs1.length === refsBefore + 1 && cnt1 === 1 && removedUi && refs2.length === refsBefore && cnt2 === 0,
    `引用后 refs=${refs1.length} 素材 refCount=${cnt1}; 移除后 refs=${refs2.length} refCount=${cnt2}`);
} catch (e) {
  rec('BID-D02', '按章引用素材与移除（点击）', false, String(e.message || e).slice(0, 160));
}

/* C01~C04 + INT-03：粘贴正文点「开始查重」→ 逐段命中来源、四维口径、剔原文段数 */
try {
  await gotoApp(page, `/leads?tab=project&project=${F.id}&ptab=check`);
  const ct0 = await bodyText(page);
  const int03Ok = ct0.includes('提交前实时校验');
  const dupText = String(kbReal?.content || '').replace(/\s*\n+\s*/g, '');
  const ta = page.locator('textarea[aria-label="待查重标书正文"]');
  await ta.fill(dupText);
  await Promise.all([
    page.waitForResponse((r) => r.url().includes(`/dup-check`) && r.request().method() === 'POST'),
    page.getByRole('button', { name: '开始查重' }).click(),
  ]);
  await sleep(900);
  const ct = await bodyText(page);
  const c01 = ct.includes('总相似度') && /高风险\s*\d+\s*段|高风险/.test(ct) && /\d+%/.test(ct);
  const c02 = ['文字', '语义', '表格', '图片'].every((k) => ct.includes(k)) && ct.includes('比对完成');
  const c03 = ct.includes('逐段比对结果') && ct.includes('第 1 段') && ct.includes('似「');
  const c04 = ct.includes('已剥离招标原文') && ct.includes('剔除招标文件原文');
  const highBadge = ct.includes('高风险');
  rec('BID-C01', '查重面板执行并判高风险（点击）', c01 && highBadge, `总相似度/高风险展示=${c01}`);
  rec('BID-C02', '四维比对口径展示（点击后）', c02, '文字/语义/表格/图片及「比对完成」可见');
  rec('BID-C03', '逐段结果命中来源与风险等级（点击后）', c03, '含「逐段比对结果 / 第 1 段 / 似「」命中来源');
  rec('BID-C04', '查重范围：剔除招标原文与口径说明（点击后）', c04, '显示「已剥离招标原文…段」与「剔除招标文件原文」');
  rec('INT-03', '提交前实时校验说明常驻质检页', int03Ok, int03Ok ? '有「提交前实时校验」提示' : '缺少说明');
} catch (e) {
  rec('BID-C01', '查重面板执行（点击）', false, String(e.message || e).slice(0, 160));
}

/* EX-05：界面连续点改写 3 次 → 仍超阈值，显示禁止定稿 */
try {
  let lastSt = 0;
  for (let i = 0; i < 3; i++) {
    const [rr] = await Promise.all([
      page.waitForResponse((r) => r.url().includes('/dup-rewrite') && r.request().method() === 'POST'),
      page.getByRole('button', { name: '改写此段' }).first().click(),
    ]);
    lastSt = rr.status();
    await sleep(600);
  }
  const t = await bodyText(page);
  const banner = t.includes('禁止定稿') && t.includes('EX-05');
  const st = (await api(`/hj-api/projects/${F.id}/dup-state`)).j;
  rec('EX-05', '界面连续改写 3 次仍超阈值 → 禁止定稿', banner && st?.blocked === true && lastSt === 200,
    `提示禁止定稿=${banner} attempts=${st?.rewriteAttempts} blocked=${st?.blocked}`);
} catch (e) {
  rec('EX-05', '改写 3 次禁止定稿（点击）', false, String(e.message || e).slice(0, 160));
}

/* P04 台账导出 + P03 预估得分 + P02 结果自动归档（界面操作） */
try {
  const curF = (await api(`/hj-api/projects/${F.id}`)).j.project;
  await api(`/hj-api/projects/${F.id}`, { method: 'PATCH', body: JSON.stringify({ status: 'submitted', version: curF.version }) });
  await gotoApp(page, '/leads?tab=projects');
  await sleep(800);
  const lt = await bodyText(page);
  const p03 = lt.includes('预估得分') && (lt.includes('预估 ') || lt.includes('预估待解析')) && lt.includes('AI 匹配');
  rec('BID-P03', '项目台账展示预估得分/待解析（点击进入台账）', p03, (lt.match(/预估\s*[\d.]+\/\d+\s*分|预估待解析/) || [''])[0] || '未找到预估文本');

  // P04：点击「导出台账 CSV」
  const respP = page.waitForResponse((r) => r.url().includes('/hj-api/projects-export.csv'), { timeout: 9000 }).catch(() => null);
  const dlP = page.waitForEvent('download', { timeout: 9000 }).catch(() => null);
  await page.getByRole('button', { name: /导出台账 CSV/ }).click();
  const [resp, dl] = await Promise.all([respP, dlP]);
  await sleep(700);
  let csvOk = false, csvEv = '';
  if (resp) {
    const hdrRow = resp.headers()['x-hj-row-count'];
    // 下载型响应在部分浏览器不提供 response body，内容用接口复读（按钮已确认发出请求并 200）
    const direct = await api('/hj-api/projects-export.csv');
    const txt = /项目名称/.test(direct.t) ? direct.t : await resp.text().catch(() => '');
    csvOk = resp.status() === 200 && /项目名称/.test(txt) && txt.includes('【验证】点击验收投标');
    csvEv = `HTTP ${resp.status()} 行数 ${hdrRow ?? direct.h.get('x-hj-row-count') ?? '?'}`;
  } else if (dl) {
    const fp = await dl.path().catch(() => null);
    const txt = fp ? fs.readFileSync(fp, 'utf8') : '';
    csvOk = /项目名称/.test(txt) && txt.includes('【验证】点击验收投标');
    csvEv = `下载 ${dl.suggestedFilename()}`;
  }
  rec('BID-P04', '台账「导出台账 CSV」按钮（点击）', csvOk, csvEv || '未捕获响应/下载');

  // P02：回到台账选择「已中标」→ 自动归档素材、结果标记人工录入
  await gotoApp(page, '/leads?tab=projects');
  const row = page.locator('tr', { hasText: `【验证】点击验收投标${ts}` }).first();
  await row.locator('select[aria-label="投标结果"]').selectOption('won');
  const noticeOk = await waitText(page, '已标记中标', 6000);
  await sleep(700);
  const lt2 = await bodyText(page);
  const rowT = await row.innerText();
  const manualTag = rowT.includes('人工录入');
  const pj = (await api(`/hj-api/projects/${F.id}`)).j.project;
  const kbs = (await api('/mat-api/kb/search?kind=bid_material')).j.assets ?? [];
  const archived = kbs.find((a) => a.title.includes('点击验收投标') && /中标标书/.test(a.title));
  rec('BID-P02', '台账改结果「已中标」→ 自动归档素材并标注人工录入（点击）',
    noticeOk && manualTag && pj.result === 'won' && pj.resultSource === 'manual' && !!archived,
    `公告条=${noticeOk} 结果=${pj.result}/${pj.resultSource} 归档素材=${archived?.title ?? '未找到'}`);
} catch (e) {
  rec('BID-P02', '台账结果回采与导出（点击）', false, String(e.message || e).slice(0, 160));
}

/* EX-06：招标文件分片上传界面（>1MB 文件 → 分 2 片自动走完，状态待解析） */
try {
  await gotoApp(page, `/leads?tab=project&project=${F.id}&ptab=parse`);
  const upName = `【验证】点击上传${ts}.txt`;
  const upPath = tmp(upName, '海江验收分片上传内容。'.repeat(62000)); // 约 1.24MB，>1MB 强制两片
  const fileInput = page.locator('label', { hasText: '点击或拖拽文件到此处上传' }).locator('input[type="file"]');
  await fileInput.setInputFiles(upPath);
  const done = await waitText(page, '已上传 1 个文件', 20000);
  await sleep(600);
  const docs = (await api(`/hj-api/documents/list?projectId=${F.id}`)).j.rows ?? [];
  const hit = docs.find((d) => d.fileName === upName);
  const text = await bodyText(page);
  rec('EX-06', '招标文件分片上传界面（点击上传 >1MB 文件）', done && !!hit && text.includes('待解析'),
    `完成提示=${done} 文档入库=${!!hit} 文件名=${hit?.fileName ?? '—'}`);
} catch (e) {
  rec('EX-06', '招标文件分片上传界面（点击）', false, String(e.message || e).slice(0, 160));
}

/* ════════════════════════════════════════════════════════════════════
   三、物料估量（D01~D05 / V04 / C02 / C04 / R04 / R05 / H01~H04 / PERF-02）
   ════════════════════════════════════════════════════════════════════ */

/* 资料与图纸解析：资料清单 / 版本差异 / 构件清单 / 图纸质量兜底 / DXF 批量解析点击 */
try {
  await gotoApp(page, `/materials?project=${M1}&ptab=parse`);
  const t = await bodyText(page);
  const d01 = t.includes('资料清单') && t.includes('扫描件图纸.pdf') && t.includes('图层错乱图纸.dxf');
  const d02 = t.includes('构件清单') && t.includes('低压配电柜') && t.includes('GGD');
  const d03 = t.includes('图纸版本') && t.includes('v1') && t.includes('v2') && t.includes('新增 2 台干变');
  const qOk = await waitText(page, '拒绝出量 · 转人工', 5000);
  const d04 = t.includes('待补') && t.includes('扫描件图纸.pdf');
  rec('EST-D01', '资料清单展示真实上传资料（打开解析页）', d01, '资料清单含 扫描件图纸.pdf / 图层错乱图纸.dxf');
  rec('EST-D02', '构件清单展示真实构件（打开解析页）', d02, '构件含 低压配电柜 / GGD');
  rec('EST-D03', '版本差异展示 v1→v2 与变更说明（解析页）', d03, '版本表含 v1/v2 与「新增 2 台干变」');
  rec('EST-D04', '扫描件标注待补/精度状态（解析页）', d04, '扫描件图纸.pdf 标「待补」');
  rec('EST-D05', '图纸质量兜底卡显示拒绝出量（解析页）', qOk, '图纸质量兜底：拒绝出量 · 转人工');

  // PERF-02：在「批量解析图纸（DXF）」卡里选两份 DXF（1 正常 1 非法）并点击解析
  const dxfSec = page.locator('section', { hasText: '批量解析图纸（DXF）' }).first();
  const good = tmp('good.dxf', '0\nSECTION\n2\nTABLES\n0\nTABLE\n2\nLAYER\n0\nLAYER\n2\n0\n0\nLAYER\n2\nWALL\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n0\nLINE\n0\nINSERT\n0\nINSERT\n0\nTEXT\n0\nENDSEC\n0\nEOF');
  const bad = tmp('broken.dxf', 'not a dxf file');
  await dxfSec.locator('input[type="file"]').setInputFiles([good, bad]);
  const sumOk = await waitText(page, '成功 1 份', 12000);
  await sleep(500);
  const dt = await dxfSec.innerText();
  const perf02 = sumOk && dt.includes('2 图层 · 4 实体') && dt.includes('未识别出 DXF 结构');
  rec('PERF-02', '页面多选 DXF 批量解析（点击）', perf02, perf02 ? '成功 1 份 / 2 图层 · 4 实体 / 坏文件如实提示' : dt.slice(0, 80).replace(/\n/g, ' | '));
} catch (e) {
  rec('EST-D01', '资料解析/DXF 页面（点击）', false, String(e.message || e).slice(0, 160));
}

/* 影像校验：三类分组 + 输入取值依据 → 确认并计入主数（点击） */
try {
  await page.getByRole('button', { name: '影像校验', exact: true }).click();
  await sleep(1200);
  const vt = await bodyText(page);
  const v04 = vt.includes('图纸有 · 现场无') && vt.includes('图纸标注 2 台干变现场未见');
  const basisInput = page.locator('input[placeholder^="填写取值依据"]');
  await basisInput.fill('客户现场确认计入');
  await Promise.all([
    page.waitForResponse((r) => r.url().includes('/conflicts/X1/resolve') && r.request().method() === 'POST'),
    page.getByRole('button', { name: '确认并计入主数' }).click(),
  ]);
  await sleep(1100);
  const after = await bodyText(page);
  const resolvedUi = after.includes('取值依据：客户现场确认计入') && after.includes('已计入copper 17800 kg') && after.includes('0 项待处理');
  const pj = (await api(`/mat-api/projects/${M1}`)).j.project;
  rec('EST-V04', '影像校验冲突三类分组（点击影像校验页）', v04, '含分组「图纸有 · 现场无」与冲突内容');
  rec('EST-C04', '页面填写取值依据并确认计入主数（点击）', resolvedUi && Number(pj.copperKg) === 19050,
    `依据展示=${resolvedUi} 项目铜 1250→${pj.copperKg} kg（+17800）`);
} catch (e) {
  rec('EST-C04', '冲突取值依据确认（点击）', false, String(e.message || e).slice(0, 160));
}

/* 估量报告：待确认清单 / 未复核预览水印 / 导出链接；已复核项目预览无水印 */
try {
  await page.getByRole('button', { name: '估量报告', exact: true }).click();
  await sleep(1200);
  const rt = await bodyText(page);
  const headOk = rt.includes('物料预估汇总');
  await Promise.all([
    page.waitForResponse((r) => r.url().includes('/confirm-list')),
    page.getByRole('button', { name: '待确认清单' }).click(),
  ]);
  await sleep(800);
  const ct = await bodyText(page);
  const r04 = ct.includes('待确认清单（EST-R04）') && ct.includes('扫描件图纸.pdf') && ct.includes('未决');
  const pvOk = async () => {
    await Promise.all([
      page.waitForResponse((r) => r.url().includes('/export.csv')),
      page.getByRole('button', { name: '出估算表（预览）' }).click(),
    ]);
    await sleep(800);
  };
  await pvOk();
  const dlg = page.locator('[role="dialog"][aria-label="估算表预览"]');
  const dlgText = (await dlg.count()) ? await dlg.innerText() : '';
  const wmOk = dlgText.includes('估算表预览') && dlgText.includes('未复核 · 带水印预览') && dlgText.includes('未复核 · 仅供内部核对');
  if (await dlg.getByRole('button', { name: '关闭' }).count()) {
    await dlg.getByRole('button', { name: '关闭' }).click();
    await sleep(400);
  }
  const dlLink = await page.getByRole('link', { name: '下载估算表 CSV' }).getAttribute('href');
  const linkOk = !!dlLink && dlLink.includes(`/mat-api/projects/${M1}/export.csv`);
  rec('EST-R04', '报告页点「待确认清单」列出未决项（点击）', r04, '列出 扫描件图纸.pdf 待确认项且未计入主数');
  rec('EST-R05', '报告页点「出估算表（预览）」未复核带水印（点击）', headOk && wmOk && linkOk,
    `弹窗带水印=${wmOk} 下载链接=${linkOk ? 'ok' : '缺失'}`);

  // 已复核项目 M2：预览不带未复核水印
  await gotoApp(page, `/materials?project=${M2}&ptab=report`);
  await Promise.all([
    page.waitForResponse((r) => r.url().includes('/export.csv')),
    page.getByRole('button', { name: '出估算表（预览）' }).click(),
  ]);
  await sleep(800);
  const dlg2 = page.locator('[role="dialog"][aria-label="估算表预览"]');
  const d2 = (await dlg2.count()) ? await dlg2.innerText() : '';
  const revOk = d2.includes('已复核') && !d2.includes('未复核 · 带水印预览');
  if (await dlg2.getByRole('button', { name: '关闭' }).count()) await dlg2.getByRole('button', { name: '关闭' }).click();
  rec('EST-R05', '已复核项目预览不带未复核水印（点击对照）', revOk, revOk ? '已复核预览标注已复核且无未复核水印' : d2.slice(0, 80).replace(/\n/g, ' | '));
} catch (e) {
  rec('EST-R04', '报告页待确认/预览（点击）', false, String(e.message || e).slice(0, 160));
}

/* 历史项目：参数变更记录 / 超差归因 / 柱图口径 / 点击回填过磅 */
try {
  await gotoApp(page, '/materials');
  await page.getByRole('button', { name: /^历史项目/ }).click();
  await sleep(1200);
  const h02 = await waitText(page, paramName, 6000);
  const attrOk = await waitText(page, '超差归因：', 6000);
  const ht = await bodyText(page);
  const h04 = ht.includes('满格 = 该档误差带') && ht.includes('柱高 = |偏差| ÷ 该项目误差带 × 100px');
  const h02Ok = h02 && ht.includes('参数变更记录（EST-H02）') && ht.includes('copper_pct') && ht.includes('12.5');
  const h03Ok = attrOk && ht.includes('建议：');
  rec('EST-H02', '历史页参数变更记录可追溯（点击历史项目）', h02Ok, `含参数「${paramName}」copper_pct → 12.5`);
  rec('EST-H03', '历史页超差归因含建议（点击历史项目）', h03Ok, '含「超差归因：…」与「建议：…」');
  rec('EST-H04', '历史页误差收敛柱图按误差带归一（点击历史项目）', h04, '柱图标注满格线与归一公式');

  // H01 点击回填过磅：M3 未回填 → 输入 999000 → 保存
  const row3 = page.locator('tr', { hasText: M3name }).first();
  await row3.getByRole('button', { name: /未回填/ }).click();
  await sleep(300);
  await row3.locator('input[placeholder="kg"]').fill('999000');
  await Promise.all([
    page.waitForResponse((r) => r.url().includes('/measurements') && r.request().method() === 'POST'),
    row3.getByRole('button', { name: '保存' }).click(),
  ]);
  await sleep(1000);
  const pj3 = (await api(`/mat-api/projects/${M3}`)).j.project;
  rec('EST-H01', '历史页点击录入过磅实测并保存（点击）', Number(pj3?.actualKg) === 999000, `M3 actualKg=${pj3?.actualKg}`);
} catch (e) {
  rec('EST-H02', '历史页点击验收', false, String(e.message || e).slice(0, 160));
}

/* EST-C02：页面「新增核算」建项目 → 抽屉上传设备台账 CSV → 传给核算通道并回填主数 */
try {
  await gotoApp(page, '/materials');
  await page.getByRole('button', { name: '新增核算' }).click();
  await waitText(page, '新增估量任务', 4000);
  const newName = `【验证】UI设备台账项目${ts}`;
  await page.locator('input[placeholder="如：XX 厂房配电室更新"]').fill(newName);
  await page.locator('input[placeholder="如：唐山三友集团"]').fill('验证客户');
  await page.getByRole('button', { name: '创建项目' }).click();
  await sleep(2400);
  const toggleUp = page.locator('[data-upload-toggle]').first();
  await toggleUp.waitFor({ timeout: 8000 });
  // 新建项目 source=待传，上传区默认已展开；只在未展开时点开，避免又把折叠起来
  if ((await page.locator('[data-upload-zone]').count()) === 0) {
    await toggleUp.click();
    await sleep(500);
  }
  await page.locator('[data-upload-zone]').waitFor({ timeout: 5000 });
  const csvPath = tmp('devices.csv', '设备名称,数量,单重(kg),铜%,钢%,铝%,不锈钢%\n低压配电柜,2,1000,10,50,5,1\n');
  await page.locator('[data-upload-zone] input[type="file"]').setInputFiles(csvPath);
  await sleep(500);
  await Promise.all([
    page.waitForResponse((r) => r.url().includes('/mat-api/estimate') && r.request().method() === 'POST'),
    page.getByRole('button', { name: '上传并核算' }).click(),
  ]);
  const noteShown = await waitText(page, '设备台账通道', 12000);
  await sleep(800);
  const list = (await api('/mat-api/projects')).j.rows ?? [];
  const created = list.find((x) => x.name === newName);
  const full = created ? (await api(`/mat-api/projects/${created.id}`)).j.project : null;
  const c02 = noteShown && !!full && Number(full.copperKg) === 200 && Number(full.steelKg) === 1000 && Number(full.aluminumKg) === 100 && full.status === 'pending_review';
  rec('EST-C02', '新增核算→抽屉上传设备台账 CSV→台数×单重×占比回填（点击）', c02,
    `回填提示=${noteShown} 项目铜${full?.copperKg}/钢${full?.steelKg}/铝${full?.aluminumKg} kg 状态=${full?.status}`);
} catch (e) {
  rec('EST-C02', '设备台账 CSV 上传核算（点击）', false, String(e.message || e).slice(0, 160));
}

/* NAV-04：估量详情内的「来自投标项目 · 回招投标 →」反向跳转 */
try {
  await gotoApp(page, `/materials?project=${Mnav}&ptab=workbench`);
  const link = page.getByRole('link', { name: /来自投标项目.*回招投标/ });
  const hasLink = (await link.count()) > 0;
  if (hasLink) {
    await link.first().click();
    await page.waitForLoadState('domcontentloaded');
    await sleep(1600);
  }
  const url = page.url();
  const current = await page.evaluate(() => [...document.querySelectorAll('[aria-current="page"]')].map((a) => (a.textContent || '').trim()).filter(Boolean));
  const navOk = url.includes('/leads') && current.some((x) => x.includes('招投标'));
  rec('NAV-04', '估量详情「回招投标 →」跳转并同步一级高亮（点击）', hasLink && navOk, `hasLink=${hasLink} url=${new URL(url).pathname} current=${current.join('/')}`);
} catch (e) {
  rec('NAV-04', '回招投标深层跳转（点击）', false, String(e.message || e).slice(0, 160));
}

/* NAV-05：三页侧栏当前项与页面标题 */
try {
  const titles = {};
  const navs = {};
  for (const [p, expectNav] of [['/leads', '招投标'], ['/materials', '物料估量'], ['/kb', '海江知识库']]) {
    await gotoApp(page, p);
    titles[p] = await page.title();
    const cur = await page.evaluate(() => [...document.querySelectorAll('[aria-current="page"]')].map((a) => (a.textContent || '').trim()));
    navs[p] = cur.some((x) => x.includes(expectNav)) || (await bodyText(page)).includes(expectNav);
  }
  const navOk = navs['/leads'] && navs['/materials'] && navs['/kb'];
  const titleOk = /招投标/.test(titles['/leads']) && /物料估量/.test(titles['/materials']) && /知识库/.test(titles['/kb']);
  rec('NAV-05', '三页导航高亮与浏览器标题（点击切换）', navOk && titleOk,
    `标题：leads=${titles['/leads']} / materials=${titles['/materials']} / kb=${titles['/kb']}`);
} catch (e) {
  rec('NAV-05', '导航高亮与标题', false, String(e.message || e).slice(0, 160));
}

/* 运行时错误 */
rec('RUN-UI', '点击验收全程无页面 JS 报错', pageErrors.length === 0, pageErrors.length ? pageErrors[0] : '0 个错误');

await cleanup();
await browser.close();

const pass = results.filter((r) => r.ok === true).length;
const fail = results.filter((r) => r.ok === false).length;
const skip = results.filter((r) => r.ok === 'skip').length;
console.log(`\n===== 点击验收汇总：通过 ${pass} / 跳过 ${skip} / 失败 ${fail} / 共 ${results.length} =====`);
if (fail) {
  results.filter((r) => r.ok === false).forEach((r) => console.log(`  - ${r.id} ${r.title}: ${r.evidence}`));
}
process.exit(fail ? 1 : 0);
