/**
 * C1 客户阶段口径验收 —— docs/172
 *
 * 验的是「阶段名只有一套」，不是「接口 200」：
 *   - 客户列表接口的 `stages` 来自 Odoo（新建/已评估/提案/赢得），不是引擎 7 档
 *   - `byStage` 的 key 全部属于 `stages.label`（不该混进 线索/已开发/意向/方案/洽谈/落地/续约）
 *   - `byStage` 各阶段之和 == 返回的客户行数（没有客户被漏掉或重复计）
 *   - `/crm/pipeline` 的列头与 `stages.label` 同源，且 `lost_count === 0`（不再全员认不出阶段）
 *   - 页面上：阶段筛选按钮的数字与 byStage 一致；点某阶段后列表行数 == 该阶段数
 *
 * 跑法：node scripts/shot-crm-stage.mjs
 * 依赖：127.0.0.1:8787（容器已按本次改动重建）、本地 Odoo 在线
 */
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const LIVE = 'http://127.0.0.1:8787';
const OUT = path.resolve('.shots/crm-stage');
const CHROME =
  'C:/Users/NEX/AppData/Local/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-win64/chrome-headless-shell.exe';

/** 引擎 7 档：改造前前端写死的那套，任何一处再出现就是没改干净 */
const ENGINE_SEVEN = ['线索', '已开发', '意向', '方案', '洽谈', '落地', '续约'];

const results = [];
const check = (name, ok, note = '') => {
  results.push({ name, ok, note });
  console.log(`${ok ? '✓' : '✗'} ${name}${note ? ` — ${note}` : ''}`);
};

fs.mkdirSync(OUT, { recursive: true });

const b = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
const ctx = await b.newContext({ viewport: { width: 1560, height: 1100 } });

try {
  // ── 0. 登录 ───────────────────────────────────────────────────────────
  const login = await ctx.request.post(`${LIVE}/api/auth/login`, {
    data: { username: 'niuguangzu', password: 'Sanshi@2026' },
  });
  const cookie = /happyclaw_session=([^;]+)/.exec(
    login.headers()['set-cookie'] || '',
  )?.[1];
  if (!cookie) throw new Error('登录失败，拿不到 session cookie');
  await ctx.addCookies([
    { name: 'happyclaw_session', value: cookie, domain: '127.0.0.1', path: '/' },
  ]);
  const getJson = async (url) => {
    const r = await ctx.request.get(`${LIVE}${url}`);
    const body = await r.json().catch(() => null);
    return { status: r.status(), body };
  };

  // ── 1. 客户列表：阶段清单与计数 ───────────────────────────────────────
  const list = await getJson('/api/business/crm/customers');
  check('客户列表接口 200', list.status === 200, `status=${list.status}`);
  const stages = list.body?.stages ?? [];
  const byStage = list.body?.byStage ?? {};
  const customers = list.body?.customers ?? [];
  const labels = stages.map((s) => s.label);

  check('阶段清单非空', stages.length > 0, `stages=${JSON.stringify(labels)}`);
  check(
    '阶段名来自 Odoo（不含引擎 7 档）',
    labels.length > 0 && !labels.some((l) => ENGINE_SEVEN.includes(l)),
    `labels=${JSON.stringify(labels)}`,
  );
  check(
    '每个阶段有 label 与 name',
    stages.every((s) => typeof s.label === 'string' && s.label && typeof s.name === 'string'),
    JSON.stringify(stages.map((s) => ({ name: s.name, label: s.label }))),
  );

  const byStageKeys = Object.keys(byStage);
  const strayKeys = byStageKeys.filter((k) => !labels.includes(k));
  check(
    'byStage 的 key 全部属于阶段清单',
    strayKeys.length === 0,
    strayKeys.length ? `多出 ${JSON.stringify(strayKeys)}` : `${byStageKeys.length} 个 key`,
  );

  const byStageSum = Object.values(byStage).reduce((n, v) => n + Number(v || 0), 0);
  check(
    'byStage 合计 == 客户行数',
    byStageSum === customers.length,
    `byStage ${byStageSum} / customers ${customers.length}`,
  );
  check(
    '有客户落在非零阶段',
    customers.length === 0 || byStageKeys.some((k) => Number(byStage[k]) > 0),
    JSON.stringify(byStage),
  );

  // ── 2. 管道看板：列头同源 + 没人掉进 lost_count ───────────────────────
  const pipe = await getJson('/api/business/crm/pipeline');
  check('管道看板接口 200', pipe.status === 200, `status=${pipe.status}`);
  const pipeStages = (pipe.body?.stages ?? []).map((s) => s.stage);
  check(
    '看板列头 == 客户列表阶段名（同源）',
    pipeStages.length === labels.length &&
      pipeStages.every((s, i) => s === labels[i]),
    `看板 ${JSON.stringify(pipeStages)} / 列表 ${JSON.stringify(labels)}`,
  );

  const pipeCards = (pipe.body?.stages ?? []).reduce(
    (n, s) => n + (s.customers?.length ?? 0),
    0,
  );
  const lostCount = Number(pipe.body?.lost_count ?? -1);
  check(
    '没有客户因「认不出阶段」被丢进 lost_count',
    lostCount === 0,
    `lost_count=${lostCount}（改造前恒等于全部在跟客户）`,
  );
  check(
    '看板卡片总数 == 被归档以外的客户数',
    pipeCards === customers.length - Number(pipe.body?.archived_count ?? 0),
    `卡片 ${pipeCards} / 客户 ${customers.length} / 归档 ${pipe.body?.archived_count}`,
  );

  // ── 3. 经典皮肤：分布条 + 筛选 chips（本次改的就是这段）──────────────
  // neo 已是唯一界面（useUiStyle 注释：切换入口已从 UI 移除），但 localStorage
  // 里显式存过 'classic' 的账号仍会走这段代码，所以改了就要验。
  // 改造前：分布条 n===0 全 return null ⇒ 只剩一条空白底色；chips 数字恒 0。
  // localStorage 是按 context 隔离的：classic 必须放在独立 context，
  // 否则 addInitScript 会连带把后面的 neo 页面也锁成 classic（踩过）。
  const classicCtx = await b.newContext({ viewport: { width: 1560, height: 1100 } });
  await classicCtx.addCookies([
    { name: 'happyclaw_session', value: cookie, domain: '127.0.0.1', path: '/' },
  ]);
  const classic = await classicCtx.newPage();
  await classic.addInitScript(() => localStorage.setItem('happyclaw-ui-style', 'classic'));
  await classic.goto(`${LIVE}/crm/customers`, { waitUntil: 'domcontentloaded' });
  await classic.waitForSelector('button[title*="筛选「"]', { timeout: 25000 });
  await classic.waitForTimeout(1500);

  const chipNums = {};
  for (const label of labels) {
    const btn = classic.locator(`button[title="筛选「${label}」阶段客户"]`).first();
    if ((await btn.count()) === 0) {
      chipNums[label] = null;
      continue;
    }
    const text = (await btn.innerText()).replace(/\s+/g, ' ').trim();
    const m = /(\d+)\s*$/.exec(text);
    chipNums[label] = m ? Number(m[1]) : null;
  }
  check(
    '经典皮肤：渲染出阶段筛选 chips',
    labels.length > 0 && Object.values(chipNums).every((v) => v !== null),
    JSON.stringify(chipNums),
  );
  check(
    '经典皮肤：chips 数字 == 接口 byStage',
    labels.every((l) => chipNums[l] === Number(byStage[l] ?? 0)),
    `页面 ${JSON.stringify(chipNums)} / 接口 ${JSON.stringify(byStage)}`,
  );

  const bars = classic.locator('div.rounded-full > button[title*="个客户"]');
  const barCount = await bars.count();
  const barTitles = [];
  for (let i = 0; i < barCount; i++) barTitles.push((await bars.nth(i).getAttribute('title')) || '');
  const nonZero = labels.filter((l) => Number(byStage[l] ?? 0) > 0).length;
  check(
    '经典皮肤：分布条按非零阶段铺开（不再是一条空白）',
    barCount === nonZero,
    `色块 ${barCount} / 非零阶段 ${nonZero}`,
  );
  check(
    '经典皮肤：分布条文案与 byStage 一致',
    labels.every(
      (l) =>
        Number(byStage[l] ?? 0) === 0 ||
        barTitles.some((t) => t.startsWith(`${l}：${byStage[l]} 个客户`)),
    ),
    JSON.stringify(barTitles),
  );

  await classic.screenshot({ path: path.join(OUT, '03-classic-stage.png') });
  await classic.close();
  await classicCtx.close();

  // ── 4. neo 客户列表（当前唯一界面）：阶段下拉真能筛出行 ───────────────
  const page = await ctx.newPage();
  await page.goto(`${LIVE}/crm/customers`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#crm-stage-filter', { timeout: 25000 });
  await page.waitForTimeout(1200);

  const stageOptions = await page
    .locator('#crm-stage-filter option')
    .evaluateAll((els) => els.map((e) => e.getAttribute('value')));
  check(
    'neo：阶段下拉 = Odoo 阶段（首项「全部阶段」+ 4 档，无引擎 7 档）',
    stageOptions.length === labels.length + 1 &&
      stageOptions[0] === 'all' &&
      stageOptions.slice(1).every((v, i) => v === labels[i]),
    JSON.stringify(stageOptions),
  );

  const countRows = () => page.locator('tbody tr:has(td)').count();

  // 账号名下若无客户，页面默认落「团队客户」；统一点一次，避免依赖默认值
  const teamTab = page.locator('button:has-text("团队客户")').last();
  if ((await teamTab.count()) > 0) {
    await teamTab.click();
    await page.waitForTimeout(1200);
  }
  const rowsAll = await countRows();
  check(
    'neo：团队客户列表行数 == 接口客户数',
    rowsAll === customers.length,
    `行数 ${rowsAll} / 客户 ${customers.length}`,
  );

  const pick = labels.find((l) => Number(byStage[l] ?? 0) > 0);
  if (pick) {
    await page.selectOption('#crm-stage-filter', pick);
    await page.waitForTimeout(1200);
    const rows = await countRows();
    check(
      `neo：选「${pick}」后行数 == 该阶段客户数`,
      rows === Number(byStage[pick]),
      `行数 ${rows} / byStage ${byStage[pick]}`,
    );
    await page.screenshot({ path: path.join(OUT, `04-neo-filter-${pick}.png`) });
    await page.selectOption('#crm-stage-filter', 'all');
    await page.waitForTimeout(600);
  } else {
    check('neo：阶段筛选（库内无客户，跳过）', true, 'byStage 全 0');
  }

  // ── 5. neo 商机管道：列头就是 Odoo 4 档，卡片不丢 ────────────────────
  await page.goto(`${LIVE}/crm/opportunities`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(3000);
  const boardText = await page.evaluate(() => document.body.innerText);
  check(
    'neo 商机管道：列头出现全部 Odoo 阶段名',
    labels.every((l) => boardText.includes(l)),
    JSON.stringify(labels),
  );
  check(
    'neo 商机管道：显示商机总数 == 客户数',
    boardText.includes(`共 ${customers.length} 个商机`),
    `期望「共 ${customers.length} 个商机」`,
  );
  await page.screenshot({ path: path.join(OUT, '05-opportunities.png'), fullPage: false });

  await page.goto(`${LIVE}/crm`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2500);
  await page.screenshot({ path: path.join(OUT, '02-crm-workbench.png') });
} finally {
  await b.close();
}

const passed = results.filter((r) => r.ok).length;
console.log(`\n${passed}/${results.length} 通过`);
const failed = results.filter((r) => !r.ok);
if (failed.length) {
  console.log('失败项：');
  for (const f of failed) console.log(`  - ${f.name}${f.note ? ` (${f.note})` : ''}`);
  process.exitCode = 1;
}
