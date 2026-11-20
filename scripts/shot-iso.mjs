/**
 * W3.1 交付截图：组织业务域（73 号）
 *
 *   node scripts/shot-iso.mjs
 *
 * 只做一件事：证明「本组织业务域」在授予页上**看得见**，且名字来自业务系统而不是硬编码。
 * 之前那一屏（角色 chip / 范围条 / 只读详情）在 .shots/w3/ 里，本波没有改动它们的语义。
 *
 * 注意：未绑定态（红色提示 + 409）不在这里截图 —— 截它要临时删掉真库的绑定行，
 * 那种"为了出图而改真环境"的做法不值得。未绑定行为由 verify-org-iso.mjs 的
 * 「组织未绑定 → 409 ORG_SCOPE_UNBOUND / 不返回空列表」两条断言覆盖。
 */
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const root = process.cwd();
const LIVE = 'http://127.0.0.1:8787';
const SHOT_DIR = path.join(root, '.shots', 'w3.1');
const CHROME = process.env.CHROME
  || 'C:/Users/NEX/AppData/Local/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-win64/chrome-headless-shell.exe';

const ORG = 'sanshi';
const ADMIN = 'niuguangzu';
const ADMIN_UID = 'u_8c379be4';

fs.mkdirSync(SHOT_DIR, { recursive: true });

let pass = 0;
let failCount = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { failCount++; console.log('  FAIL ' + name + (extra ? ' — ' + extra : '')); }
};

async function realLogin(username, password) {
  const r = await fetch(LIVE + '/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  const sid = (/happyclaw_session=([^;]+)/.exec(r.headers.get('set-cookie') || '') || [])[1];
  if (!sid) throw new Error('真实登录失败：' + username);
  return sid;
}
async function devLogin(username) {
  const r = await fetch(LIVE + '/dev/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, org_id: ORG }),
  });
  const sid = (/base_sid=([^;]+)/.exec(r.headers.get('set-cookie') || '') || [])[1];
  if (!sid) throw new Error('dev 登录失败：' + username);
  return sid;
}

(async () => {
  let browser = null;
  try {
    const adminSid = await realLogin(ADMIN, 'Sanshi@2026');
    const devSid = await devLogin(ADMIN);

    // 接口先过一遍：页面好看不算数，数据对才算
    const s = await fetch(LIVE + `/base-sdk/v1/app/org-scope?org_id=${ORG}&verify=1`, { headers: { cookie: 'base_sid=' + devSid } });
    const sj = await s.json();
    check('GET /app/org-scope 200 且 bound=true', s.status === 200 && sj.bound === true, JSON.stringify(sj).slice(0, 160));
    check('绑定公司带出了业务系统里的名字（不是硬编码）', (sj.companies || []).some((c) => /三施智造/.test(String(c.name))), JSON.stringify(sj.companies));
    check('verify 核对没有失效绑定（stale 为空）', Array.isArray(sj.stale) && sj.stale.length === 0, JSON.stringify(sj.stale));

    browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await ctx.addCookies([{ name: 'happyclaw_session', value: adminSid, domain: '127.0.0.1', path: '/' }]);
    const page = await ctx.newPage();

    await page.goto(LIVE + '/org/permissions', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(3500);
    const text = await page.innerText('body').catch(() => '');
    check('权限页打开', /应用角色/.test(text), text.slice(0, 100).replace(/\s+/g, ' '));
    check('页面上出现「本组织业务域」', /本组织业务域/.test(text), text.slice(0, 200).replace(/\s+/g, ' '));
    check('业务域名来自业务系统（三施智造）', /三施智造/.test(text));
    check('说明了一句"任何角色都只能看到这些公司的数据"', /任何角色都只能看到这些公司的数据/.test(text));

    await page.screenshot({ path: path.join(SHOT_DIR, '01-biz-scope.png') });
    console.log('  截图：.shots/w3.1/01-biz-scope.png');

    console.log(`\n结果：${pass} PASS / ${failCount} FAIL`);
    if (failCount) process.exitCode = 1;
  } finally {
    if (browser) await browser.close().catch(() => {});
  }
})().catch((e) => {
  console.error('截图异常：', e.message);
  process.exitCode = 1;
});
