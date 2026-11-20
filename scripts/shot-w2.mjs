/**
 * W2 交付截图：接入基线在前端看得见的四件事。
 *
 *   node scripts/shot-w2.mjs
 *
 * 分两段，各有理由：
 *   · /apps 与 CRM 列表/详情 → 打在**已部署的 8787**（真实登录，因为 AppLayout 子页
 *     用 mock 鉴权会回落 /chat）。只读，不改数据。
 *   · 409 冲突 / 429 限流 → 打在**副本实例**上：这两张图必须人为制造「别人先保存了」
 *     和「保存太频繁」，只有在受控实例上做才不碰真库。
 *
 * 产物：.shots/w2/*.png
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const root = process.cwd();
const LIVE = 'http://127.0.0.1:8787';
const SHOT_DIR = path.join(root, '.shots', 'w2');
const CHROME = process.env.CHROME
  || 'C:/Users/NEX/AppData/Local/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-win64/chrome-headless-shell.exe';

const cfgPath = path.join(root, 'config/instance.dev.json');
const origText = fs.readFileSync(cfgPath, 'utf8');
const cfg = JSON.parse(origText);
const testDbRel = 'data/mock/_test-shot-w2.db';
const testDb = path.join(root, testDbRel);
const PORT = Number(process.env.VERIFY_PORT || (8960 + Math.floor(Math.random() * 30)));
const TMP = `http://127.0.0.1:${PORT}`;
const PORT_RATE = PORT + 31;
const TMP_RATE = `http://127.0.0.1:${PORT_RATE}`;

fs.mkdirSync(SHOT_DIR, { recursive: true });

let pass = 0, failCount = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { failCount++; console.log('  FAIL ' + name + (extra ? ' — ' + extra : '')); }
};

const children = [];
function spawnServer(port, env = {}) {
  const rec = { child: null, log: '' };
  rec.child = spawn(process.execPath, ['base-server/server.mjs'], {
    cwd: root,
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  rec.child.stdout.on('data', (d) => { rec.log += d; });
  rec.child.stderr.on('data', (d) => { rec.log += d; });
  children.push(rec);
  return rec;
}
async function waitUp(base, rec) {
  for (let i = 0; i < 100; i++) {
    try { const r = await fetch(base + '/dev/whoami'); if (r.status) return true; } catch { /* wait */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`实例 ${base} 没起来：\n` + rec.log.slice(-1200));
}

/** mock 鉴权（配方页不需要引擎身份，且引擎未登录时 /api 会 401） */
async function pageWithMockAuth(browser, base) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const fakeUser = {
    user_id: 'u_admin', username: 'admin', org_id: 'sszz', role: 'admin',
    setupStatus: { needsSetup: false }, initialized: true,
  };
  await ctx.route('**/api/auth/**', (route) => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({ success: true, user: fakeUser, setupStatus: { needsSetup: false } }),
  }));
  await ctx.route('**/api/appearance**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '{}' }));
  await ctx.route('**/admin/v1/session*', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' }));
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  return { ctx, page, errors, base };
}

(async () => {
  let browser = null;
  try {
    fs.copyFileSync(path.join(root, cfg.db.path), testDb);
    cfg.db.path = testDbRel;
    fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + '\n');

    browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });

    // ── 第一段：已部署的 8787，真实登录，只读 ──────────────────────────
    console.log('\n[1] 8787 真实登录 → /apps 配方应用区');
    const lctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const loginRes = await lctx.request.post(LIVE + '/api/auth/login', {
      data: { username: 'niuguangzu', password: 'Sanshi@2026' },
    });
    const setCookie = loginRes.headers()['set-cookie'] || '';
    const sid = /happyclaw_session=([^;]+)/.exec(setCookie)?.[1];
    check('真实登录拿到 happyclaw_session', Boolean(sid));
    if (sid) await lctx.addCookies([{ name: 'happyclaw_session', value: sid, domain: '127.0.0.1', path: '/' }]);
    const lp = await lctx.newPage();
    await lp.goto(LIVE + '/apps', { waitUntil: 'domcontentloaded' });
    await lp.waitForTimeout(2500);
    const appsText = await lp.innerText('body').catch(() => '');
    check('/apps 渲染出配方应用（客户管理/订单管理）', /客户管理|订单管理/.test(appsText),
      appsText.slice(0, 120).replace(/\s+/g, ' '));
    await lp.screenshot({ path: path.join(SHOT_DIR, '01-apps.png'), fullPage: false });

    console.log('\n[2] 8787 → /app/f/crm 列表（搜索框 + 共 N 条 + 分页）');
    await lp.goto(LIVE + '/app/f/crm', { waitUntil: 'domcontentloaded' });
    await lp.waitForTimeout(2500);
    const listText = await lp.innerText('body').catch(() => '');
    check('列表渲染出测试商机', /【测试】/.test(listText), listText.slice(0, 120).replace(/\s+/g, ' '));
    check('工具栏有「共 N 条」与翻页按钮', /共\s*\d+\s*条/.test(listText) && /下一页/.test(listText));
    check('工具栏有搜索框', await lp.locator('input[aria-label="搜索"]').count() === 1);
    await lp.screenshot({ path: path.join(SHOT_DIR, '02-crm-list.png') });

    console.log('\n[3] 8787 → 商机详情（可改字段）');
    await lp.locator('text=【测试】').first().click();
    await lp.waitForTimeout(1200);
    const detailText = await lp.innerText('body').catch(() => '');
    check('详情页出现「可改」标记', /可改/.test(detailText));
    check('详情页有保存按钮', /保存/.test(detailText));
    await lp.screenshot({ path: path.join(SHOT_DIR, '03-crm-detail.png') });
    await lctx.close();

    // ── 第二段：副本实例，人为制造 409 / 429 ────────────────────────────
    console.log('\n[4] 副本实例 → 409「已被他人修改」');
    const inst = spawnServer(PORT);
    await waitUp(TMP, inst);

    const tmpSid = await (async () => {
      const r = await fetch(TMP + '/dev/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'admin', org_id: 'sszz' }),
      });
      return (r.headers.get('set-cookie') || '').split(';')[0];
    })();

    const { ctx, page } = await pageWithMockAuth(browser, TMP);
    await ctx.addCookies([{ name: 'base_sid', value: tmpSid.split('=')[1], domain: '127.0.0.1', path: '/' }]);
    await page.goto(TMP + '/app/f/crm', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(2000);
    await page.locator('text=【测试】').first().click();
    await page.waitForTimeout(800);

    // 记下原值，最后还原（底座是同一个 Odoo，不能留脏数据）
    const listRes = await fetch(TMP + '/base-sdk/v1/app/factory/data/crm', { headers: { cookie: tmpSid } });
    const listJson = await listRes.json();
    const row = listJson.items[0];
    const ORIG = { amount: row.amount, stage: row.stage.key, deadline: row.deadline };

    // 页面里先改一个金额（此时页面持有的 rev 已是旧的）
    const amountInput = page.locator('#f-amount');
    await amountInput.fill(String(Number(ORIG.amount || 0) + 500));
    await page.waitForTimeout(300);

    // 模拟「别人先保存了」：用接口把它改掉，rev 因此前进
    await fetch(`${TMP}/base-sdk/v1/app/factory/data/crm/${encodeURIComponent(row.id)}`, {
      method: 'POST',
      headers: { cookie: tmpSid, 'Content-Type': 'application/json' },
      body: JSON.stringify({ patch: { amount: Number(ORIG.amount || 0) + 900 }, rev: row.rev }),
    });

    await page.locator('button:has-text("保存")').first().click();
    await page.waitForTimeout(1500);
    const conflictText = await page.innerText('body').catch(() => '');
    check('409 时页面提示「已被他人修改」', /已被他人修改/.test(conflictText),
      conflictText.slice(0, 200).replace(/\s+/g, ' '));
    check('409 时给出「用我的值覆盖」与「载入最新值」', /用我的值覆盖/.test(conflictText) && /载入最新值/.test(conflictText));
    await page.screenshot({ path: path.join(SHOT_DIR, '04-conflict-409.png') });

    // 还原 Odoo 真值
    const cur = await (await fetch(TMP + '/base-sdk/v1/app/factory/data/crm', { headers: { cookie: tmpSid } })).json();
    const curRow = cur.items.find((i) => i.id === row.id);
    const restored = await fetch(`${TMP}/base-sdk/v1/app/factory/data/crm/${encodeURIComponent(row.id)}`, {
      method: 'POST',
      headers: { cookie: tmpSid, 'Content-Type': 'application/json' },
      body: JSON.stringify({ patch: { amount: ORIG.amount, stage: ORIG.stage, deadline: ORIG.deadline }, rev: curRow.rev }),
    });
    check('截图后已还原测试数据', restored.status === 200, String(restored.status));
    await ctx.close();
    inst.child.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 400));

    console.log('\n[5] 低限流实例 → 429 冷却提示');
    const rate = spawnServer(PORT_RATE, { RATE_ORG_WRITE: '0' });
    await waitUp(TMP_RATE, rate);
    const rateSid = await (async () => {
      const r = await fetch(TMP_RATE + '/dev/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'admin', org_id: 'sszz' }),
      });
      return (r.headers.get('set-cookie') || '').split(';')[0];
    })();
    const r2 = await pageWithMockAuth(browser, TMP_RATE);
    await r2.ctx.addCookies([{ name: 'base_sid', value: rateSid.split('=')[1], domain: '127.0.0.1', path: '/' }]);
    await r2.page.goto(TMP_RATE + '/app/f/crm', { waitUntil: 'domcontentloaded' });
    await r2.page.waitForTimeout(2000);
    await r2.page.locator('text=【测试】').first().click();
    await r2.page.waitForTimeout(800);
    await r2.page.locator('#f-amount').fill('999');
    await r2.page.waitForTimeout(200);
    await r2.page.locator('button:has-text("保存")').first().click();
    await r2.page.waitForTimeout(1200);
    const rateText = await r2.page.innerText('body').catch(() => '');
    check('429 时提示「操作太频繁」并带秒数', /操作太频繁/.test(rateText) && /\d+\s*秒/.test(rateText),
      rateText.slice(0, 200).replace(/\s+/g, ' '));
    await r2.page.screenshot({ path: path.join(SHOT_DIR, '05-rate-429.png') });
    await r2.ctx.close();

    console.log(`\n结果：${pass} PASS / ${failCount} FAIL　截图目录：${path.relative(root, SHOT_DIR)}`);
    if (failCount) process.exitCode = 1;
  } catch (e) {
    failCount++;
    console.log('  FAIL 异常中断：' + (e && e.message));
    process.exitCode = 1;
  } finally {
    for (const c of children) { try { c.child.kill('SIGTERM'); } catch { /* 已退出 */ } }
    if (browser) await browser.close().catch(() => {});
    fs.writeFileSync(cfgPath, origText);
    try { fs.unlinkSync(testDb); } catch { /* 已删 */ }
  }
})();
