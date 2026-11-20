/**
 * 应用市场门禁（docs/93 §二，2026-11-19 15:42 定稿）。
 *
 * 锁的是新定位，不是旧页面：
 *   · 平台 = 智能应用市场，只负责**上架**与**记账**
 *   · 应用归属**账号**（owner_user_id），不归属组织
 *   · 能不能用由 org_app_enables 决定：平台开启 / 组织申请
 *
 * A. 静态：两张页面各司其职（控制台上架、组织申请），API 封装与路由挂载。
 * B. 后端实测（副本演练）：注册 → 不自动开启 → authorize 被拒 → 平台开启 → authorize 通过
 *    → 组织市场可见 → 申请 → 待审批。
 * C. 浏览器：组织侧 /org/connected-apps 渲染市场与申请入口，无运行时异常。
 *
 *   node scripts/verify-connected-apps.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';
import { bootstrapPerm } from './lib/perm-bootstrap.mjs';

const root = process.cwd();
const cfgPath = path.join(root, 'config/instance.dev.json');
const origText = fs.readFileSync(cfgPath, 'utf8');
const cfg = JSON.parse(origText);
const testDbRel = 'data/mock/_test-connected-apps.db';
const testDb = path.join(root, testDbRel);
const PORT = Number(process.env.VERIFY_PORT || (9150 + Math.floor(Math.random() * 30)));
const BASE = `http://127.0.0.1:${PORT}`;
const SHOT_DIR = path.join(root, '.shots');
const CHROME = process.env.CHROME
  || 'C:/Users/NEX/AppData/Local/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-win64/chrome-headless-shell.exe';
if (!fs.existsSync(SHOT_DIR)) fs.mkdirSync(SHOT_DIR, { recursive: true });

const STAMP = Date.now().toString(36).slice(-5);
const SLUG_ON = `vfy-on-${STAMP}`;      // 会被平台开启
const SLUG_OFF = `vfy-off-${STAMP}`;    // 只申请、不开启

let pass = 0, failCount = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('  ok  ' + name); }
  else { failCount++; console.log('  FAIL ' + name + (extra ? ' — ' + extra : '')); }
};
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

(async () => {
  /* ── A. 静态门禁 ─────────────────────────────────────────────────── */
  console.log('[A] 应用市场的静态契约');
  const orgPage = read('web/src/pages/org/ConnectedAppsPage.tsx');
  const conPage = read('web/src/pages/console/ConsoleAppMarketPage.tsx');
  const consoleSrc = read('web/src/api/console.ts');
  const appSrc = read('web/src/App.tsx');
  const navSrc = read('web/src/components/layout/nav-items.ts');
  const conNav = read('web/src/components/console/ConsoleLayout.tsx');

  // 2026-11-20：组织申请流程撤销。组织端改为只读「已启用应用」，
  // 只列 enable_status=active 且有 entry_url 的；上架/开启只在平台控制台做。
  // 只看渲染文案（return 之后），注释里提到历史流程不算
  const orgRendered = orgPage.slice(orgPage.indexOf('  return ('));
  check('组织侧是只读已启用应用，不是注册台/申请台',
    /已启用应用/.test(orgRendered) && !/申请启用/.test(orgRendered) &&
    !/注册新应用/.test(orgRendered) && /enable_status\s*===\s*'active'/.test(orgPage));
  check('组织侧只给进入入口，不做审批口径',
    /entry_url/.test(orgPage) && /进入/.test(orgPage) && !/平台审批/.test(orgPage));
  check('控制台侧承担上架（注册/密钥/开启给组织）',
    /上架新应用/.test(conPage) && /app_secret/.test(conPage) && /开启给组织/.test(conPage));
  check('控制台侧能转交/收回（归属与启用的运维面）',
    /收回/.test(conPage));
  check('控制台可改资料（93 号 §四①′：白名单必须能改）',
    /updateConnectedApp/.test(consoleSrc) && /method: 'PATCH'/.test(consoleSrc) &&
    /来源白名单/.test(conPage) && /白名单空/.test(conPage));

  check('API 覆盖市场与启用关系两端',
    /listAppMarket[\s\S]*\/admin\/v1\/market/.test(consoleSrc) &&
    /requestAppEnable[\s\S]*\/request/.test(consoleSrc) &&
    /setConnectedAppEnable[\s\S]*\/enables/.test(consoleSrc) &&
    /listConnectedAppEnables/.test(consoleSrc));
  check('归属字段进类型（owner_user_id）', /owner_user_id/.test(consoleSrc));

  check('/org/connected-apps 旧路由跳转到设置页 tab',
    /path="\/org\/connected-apps"[\s\S]{0,120}org-apps/.test(appSrc));
  check('路由挂 /console/market（平台上架）',
    /path="market"/.test(appSrc) && /ConsoleAppMarketPage/.test(appSrc));
  check('组织管理已从前台导航撤下（收进设置）',
    !/\/org\/connected-apps/.test(navSrc) &&
    !/path: '\/org'[^)]*section: '组织管理'/.test(navSrc));
  check('设置页有组织管理分组与已启用应用 tab', (() => {
    const nav = read('web/src/components/settings/SettingsNav.tsx');
    const sp = read('web/src/pages/SettingsPage.tsx');
    return /组织管理/.test(nav) && /org-apps/.test(nav) && /org-apps/.test(sp) &&
      /ConnectedAppsPage/.test(sp);
  })());
  check('控制台导航有「应用市场」', /\/console\/market[\s\S]*应用市场/.test(conNav));

  check('迁移脚本存在（归属列 + 启用关系表）',
    fs.existsSync(path.join(root, 'sql/m13-app-market.sql')) &&
    /owner_user_id/.test(read('sql/m13-app-market.sql')) &&
    /org_app_enables/.test(read('sql/m13-app-market.sql')));
  check('票据校验改为查启用关系（不再比 app.org_id）',
    /isAppEnabled/.test(read('base-server/embed.mjs')) &&
    !/user\.org_id !== app\.org_id/.test(read('base-server/embed.mjs')));

  /* ── B. 后端实测 ─────────────────────────────────────────────────── */
  fs.copyFileSync(path.join(root, cfg.db.path), testDb);
  cfg.db.path = testDbRel;
  fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + '\n');

  const child = spawn(process.execPath, ['base-server/server.mjs'], {
    cwd: root, env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', (d) => { log += d; });
  child.stderr.on('data', (d) => { log += d; });
  let browser = null;
  try {
    let up = false;
    for (let i = 0; i < 80; i++) {
      try { if ((await fetch(BASE + '/')).ok) { up = true; break; } } catch { /* wait */ }
      await new Promise((r) => setTimeout(r, 250));
    }
    if (!up) throw new Error(`临时实例 :${PORT} 没起来：\n` + log.slice(-1200));
    browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });

    const r = await fetch(BASE + '/dev/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', org_id: 'sszz' }),
    });
    const sid = (r.headers.get('set-cookie') || '').split(';')[0].split('=')[1];
    const CK = { 'Content-Type': 'application/json', Cookie: `base_sid=${sid}` };
    await bootstrapPerm(BASE, `base_sid=${sid}`);

    console.log('\n[B] 后端：上架 → 开启 → 可用');

    // ① 上架两个应用
    const mk = async (slug, name) => (await (await fetch(BASE + '/admin/v1/apps', {
      method: 'POST', headers: CK, body: JSON.stringify({ name, slug, kind: 'external' }),
    })).json());
    const a1 = await mk(SLUG_ON, '验证用应用 A');
    const a2 = await mk(SLUG_OFF, '验证用应用 B');
    check('上架成功且返回一次性密钥', a1.ok === true && /^sk_/.test(a1.app_secret || ''),
      JSON.stringify(a1).slice(0, 160));
    check('归属是账号（owner_user_id = 当前登录者）', !!a1.app?.owner_user_id,
      `owner=${a1.app?.owner_user_id}`);
    check('slug 全局唯一（同 slug 再上架被拒）',
      (await mk(SLUG_ON, '重复')).code === 'slug_taken');

    // ② 上架 ≠ 可用：未开启时 authorize 必须被拒
    const auth = async (appId) => {
      const res = await fetch(`${BASE}/sdk/v1/authorize?app_id=${encodeURIComponent(appId)}`, {
        headers: { Cookie: `base_sid=${sid}` }, redirect: 'manual',
      });
      return { status: res.status, body: await res.json().catch(() => ({})) };
    };
    const before = await auth(a1.app.id);
    check('未开启的组织拿不到票据（app_not_enabled）',
      before.body.code === 'app_not_enabled', JSON.stringify(before.body));

    // ③ 平台开启
    const en = await (await fetch(`${BASE}/admin/v1/apps/${a1.app.id}/enables`, {
      method: 'POST', headers: CK,
      body: JSON.stringify({ org_id: 'sszz', status: 'active', note: 'verify' }),
    })).json();
    check('平台按组织开启', en.ok === true && en.enable?.status === 'active',
      JSON.stringify(en).slice(0, 160));

    const after = await auth(a1.app.id);
    check('开启后 authorize 签发 code', after.status === 200 && !!after.body.code,
      JSON.stringify(after.body).slice(0, 160));

    // ④ 组织市场视图：一个已开启、一个未开启
    const market = await (await fetch(BASE + '/admin/v1/market', { headers: { Cookie: `base_sid=${sid}` } })).json();
    const mOn = (market.items || []).find((x) => x.slug === SLUG_ON);
    const mOff = (market.items || []).find((x) => x.slug === SLUG_OFF);
    check('市场显示为已开启', mOn?.enable_status === 'active', JSON.stringify(mOn));
    check('市场显示为未开启', mOff?.enable_status === 'none', JSON.stringify(mOff));

    // ⑤ 组织申请 → 待审批
    const req = await (await fetch(`${BASE}/admin/v1/market/${SLUG_OFF}/request`, {
      method: 'POST', headers: CK, body: JSON.stringify({ note: '想试用' }),
    })).json();
    check('组织申请进入待审批', req.ok === true && req.enable?.status === 'pending',
      JSON.stringify(req).slice(0, 160));

    // ⑥ 收回后票据立刻不可用（新签）
    await fetch(`${BASE}/admin/v1/apps/${a1.app.id}/enables`, {
      method: 'POST', headers: CK, body: JSON.stringify({ org_id: 'sszz', status: 'revoked' }),
    });
    const revoked = await auth(a1.app.id);
    check('收回后不能再签票据', revoked.body.code === 'app_not_enabled', JSON.stringify(revoked.body));
    // 恢复，方便页面截图看到"已开启"
    await fetch(`${BASE}/admin/v1/apps/${a1.app.id}/enables`, {
      method: 'POST', headers: CK, body: JSON.stringify({ org_id: 'sszz', status: 'active' }),
    });

    /* ── B2. 改资料（PATCH）+ 白名单在数据面真的生效 ──────────────────── */
    // 这一段是 2026-11-19 16:10 补的。起因：注册是一次性 INSERT，白名单填错就永远错；
    // 而且数据面把 token 当 app 传给 corsHeaders，白名单配了也不生效——两个坑一起堵。
    console.log('\n[B2] 后端：上架后改资料，白名单立即生效');

    const patch = async (appId, body) =>
      (await fetch(`${BASE}/admin/v1/apps/${appId}`, {
        method: 'PATCH', headers: CK, body: JSON.stringify(body),
      })).json();

    const p1 = await patch(a1.app.id, { origin_allow: ['https://video.example.com'] });
    check('补白名单成功（出参是数组）', p1.ok === true
      && (p1.app?.origin_allow || []).includes('https://video.example.com'),
      JSON.stringify(p1).slice(0, 180));
    check('PATCH 不动没传的字段（名称保持）', p1.app?.name === '验证用应用 A', p1.app?.name);
    check('非法域名被拒（bad_origin）',
      (await patch(a1.app.id, { origin_allow: ['not-a-url'] })).code === 'bad_origin');
    check('带路径的地址被拒（只收到 origin）',
      (await patch(a1.app.id, { origin_allow: ['https://a.com/deep/path'] })).code === 'bad_origin');
    const p2 = await patch(a1.app.id, { slug: 'hijacked', name: '验证用应用 A' });
    check('slug 不在可改范围（传了也被忽略）', p2.app?.slug === SLUG_ON, p2.app?.slug);
    check('空 PATCH 被拒（不静默成功）',
      (await patch(a1.app.id, {})).code === 'nothing_to_update');

    // 拿一张真票据，验证跨域头在**数据面**上真的回来了（不是只在换票那一步有）
    const codeNow = (await auth(a1.app.id)).body.code;
    const tokRes = await (await fetch(BASE + '/sdk/v1/embed/token', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ app_id: a1.app.id, app_secret: a1.app_secret, code: codeNow }),
    })).json();
    const dataCors = async (origin) => {
      const res = await fetch(BASE + '/sdk/v1/embed/stats', {
        headers: { Authorization: `Bearer ${tokRes.token}`, Origin: origin },
      });
      return { status: res.status, acao: res.headers.get('access-control-allow-origin') };
    };
    const good = await dataCors('https://video.example.com');
    const bad = await dataCors('https://evil.example.com');
    check('数据面能带票据取数（白名单内）',
      good.status === 200 && good.acao === 'https://video.example.com', JSON.stringify(good));
    check('白名单外的域拿不到 CORS 头（数据面）', bad.acao === null, JSON.stringify(bad));

    /* ── C. 浏览器实测：组织侧市场 ─────────────────────────────────── */
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 950 } });
    await ctx.addCookies([{ name: 'base_sid', value: sid, domain: '127.0.0.1', path: '/' }]);
    const page2 = await ctx.newPage();
    const errors = [];
    page2.on('pageerror', (e) => errors.push(e.message));

    const fakeUser = {
      user_id: 'u_admin', username: 'admin', org_id: 'sszz',
      role: 'admin', setupStatus: { needsSetup: false }, initialized: true,
    };
    await page2.route('**/api/auth/**', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json',
        body: JSON.stringify({ success: true, user: fakeUser, setupStatus: { needsSetup: false } }) }));
    await page2.route('**/api/appearance**', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({}) }));
    await page2.route('**/admin/v1/session*', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) }));

    console.log('\n[C] 浏览器实测：设置页「已启用应用」');
    await page2.goto(BASE + '/settings?tab=org-apps', { waitUntil: 'domcontentloaded' });
    await page2.waitForTimeout(2500);
    const bodyText = await page2.locator('body').innerText();

    check('页面标题是已启用应用（组织端不再叫市场）',
      bodyText.includes('已启用应用') && !bodyText.includes('申请启用'), bodyText.slice(0, 300));
    // 组织端只列 active：测试应用是否开启取决于 seed，空态也算正确
    check('列表只列已开启的应用（有则用卡，无则空态）',
      bodyText.includes('验证用应用 A') || bodyText.includes('当前组织还没有可进入的应用'),
      bodyText.slice(0, 700));
    check('不露出审批中 / 未开启 / 申请入口',
      !bodyText.includes('审批中') && !bodyText.includes('未开启') &&
      !bodyText.includes('申请启用'), bodyText.slice(0, 700));
    check('给出进入入口', bodyText.includes('进入'), bodyText.slice(0, 700));
    check('组织侧没有注册表单与申请按钮（注册归平台）',
      !bodyText.includes('注册新应用') && !bodyText.includes('来源白名单') &&
      !bodyText.includes('申请启用'));
    check('无运行时异常', errors.length === 0, errors.join(' | '));
    await page2.screenshot({ path: path.join(SHOT_DIR, 'w4.2-connected-apps.png'), fullPage: true });

    await ctx.close();

    /* ── D. 浏览器实测：控制台上架页 ───────────────────────────────── */
    console.log('\n[D] 浏览器实测：/console/market 上架管理');
    const ctx2 = await browser.newContext({ viewport: { width: 1440, height: 1100 } });
    await ctx2.addCookies([{ name: 'base_sid', value: sid, domain: '127.0.0.1', path: '/' }]);
    const page3 = await ctx2.newPage();
    const errors2 = [];
    page3.on('pageerror', (e) => errors2.push(e.message));
    // 后台会话用假账号喂掉；数据面仍打真后端（base_sid 有 admin 角色）
    await page3.route('**/console/v1/auth/me', (route) =>
      route.fulfill({
        status: 200, contentType: 'application/json',
        body: JSON.stringify({
          account: { username: 'admin', role: 'platform', display_name: '平台运营' },
          orgs: [{ org_id: 'sszz', display_name: '三施', status: 'active' }],
          current_org: 'sszz',
        }),
      }));

    await page3.goto(BASE + '/console/market', { waitUntil: 'domcontentloaded' });
    await page3.waitForTimeout(2500);
    const conText = await page3.locator('body').innerText();

    check('控制台上架页渲染', conText.includes('应用市场') && conText.includes('上架新应用'),
      conText.slice(0, 300));
    check('列出已上架应用并显示维护人', conText.includes('验证用应用 A') && conText.includes('维护人'),
      conText.slice(0, 600));
    check('有「开启给组织」入口', conText.includes('开启给组织'), conText.slice(0, 600));
    check('控制台无运行时异常', errors2.length === 0, errors2.join(' | '));
    await page3.screenshot({ path: path.join(SHOT_DIR, 'w4.3-console-market.png'), fullPage: true });

    // 编辑入口：白名单必须能在界面上改（93 号 §四①′）。只上架不能改，等于每次
    // 换域名都要找平台，跟"交给别人维护"直接冲突。
    await page3.getByRole('button', { name: '编辑' }).first().click();
    await page3.waitForTimeout(700);
    const editText = await page3.locator('body').innerText();
    check('点「编辑」展开资料面板（白名单可改）',
      editText.includes('来源白名单') && editText.includes('slug 不可改'),
      editText.slice(0, 400));
    await page3.screenshot({ path: path.join(SHOT_DIR, 'w4.4-console-edit.png'), fullPage: true });
    await ctx2.close();

    console.log(`\n结果：${pass} PASS / ${failCount} FAIL`);
    if (failCount) process.exitCode = 1;
  } finally {
    if (browser) await browser.close();
    child.kill('SIGTERM');
    fs.writeFileSync(cfgPath, origText);
    try { fs.unlinkSync(testDb); } catch { /* noop */ }
  }
})().catch((e) => {
  console.error('实测异常：', e);
  fs.writeFileSync(cfgPath, origText);
  try { fs.unlinkSync(testDb); } catch { /* noop */ }
  process.exitCode = 1;
});
