/**
 * 219 §9 容器验收：验 8787 真容器 + social-growth 容器服务。
 *
 * 跑法：node scripts/verify-219-container.mjs
 *
 * 与 verify-219-proxy.mjs 的分工：
 *   · proxy 版跑宿主机临时实例，用假上游验反代机制（含 8903 调试入口不被误伤）
 *   · 本版验容器里的真版本：APP_PROXY_TARGETS 走服务名，无对外端口，真实产物全链路
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = process.env.VERIFY_BASE || 'http://127.0.0.1:8787';
const SLUG = 'social-growth';
const APP_ID = 'app_b013e8ab';
const ORG = 'sanshi';
const USERNAME = 'dev_sales';

const results = [];
function check(name, pass, detail) {
  results.push({ name, pass: !!pass, detail: detail || '' });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
}

const cfg = JSON.parse(fs.readFileSync(path.join(root, 'config', 'instance.dev.json'), 'utf8'));
const db = new DatabaseSync(cfg.db.path);
const enableBefore = db.prepare('SELECT status FROM org_app_enables WHERE org_id = ? AND app_id = ?').get(ORG, APP_ID);
if (!enableBefore) { console.error('缺少 sanshi 启用行，先跑 seed-dev.mjs'); process.exit(1); }

let exitCode = 0;
try {
  const home = await fetch(BASE + '/');
  check('平台首页 200', home.status === 200, `status=${home.status}`);

  const lr = await fetch(BASE + '/dev/login', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: USERNAME, org_id: ORG }),
  });
  const cookie = (lr.headers.get('set-cookie') || '').split(';')[0];
  if (!cookie) throw new Error('登录失败（容器不可达？）');
  const H = () => ({ Cookie: cookie });
  check('登录', true, `${USERNAME}@${ORG}`);

  const base = `${BASE}/app/${SLUG}/`;
  const hr = await fetch(base, { headers: H() });
  const html = await hr.text();
  check('应用首页 200（反代到容器服务）', hr.status === 200 && html.includes('<div id="root"'),
    `status=${hr.status}`);

  const js = html.match(/src="([^"]+\.js)"/)?.[1];
  const css = html.match(/href="([^"]+\.css)"/)?.[1];
  check('静态资源 JS 200', !!js && (await fetch(new URL(js, base), { headers: H() })).status === 200, js || '未找到');
  const cssUrl = new URL(css || './', base).href;
  check('静态资源 CSS 200', !!css && (await fetch(cssUrl, { headers: H() })).status === 200, css || '未找到');
  check('字体 200（../fonts 相对路径）',
    (await fetch(new URL('../fonts/DMSans-latin.woff2', cssUrl), { headers: H() })).status === 200);

  // /api/me 需要应用自己的授权会话；只有平台 cookie 时应用应回 401 relogin。
  // 关键是这个 401 必须来自应用（code=relogin），而不是平台 SPA fallback 或平台自己的 401。
  const me = await fetch(new URL('api/me', base), { headers: H() });
  const meBody = await me.json().catch(() => ({}));
  check('/api 打到容器应用', me.status === 401 && meBody.code === 'relogin',
    `status=${me.status}, code=${meBody.code}`);

  // 授权链：redirect_uri 必须带 /app/<slug>/ 前缀，否则回调落平台根 404
  const auth = await fetch(new URL('auth/start', base), { headers: H(), redirect: 'manual' });
  const loc = auth.headers.get('location') || '';
  let redirectUri = '';
  try { redirectUri = new URL(loc).searchParams.get('redirect_uri') || ''; } catch {}
  check('授权 redirect_uri 带应用前缀',
    auth.status === 302 && redirectUri.includes('/app/social-growth/auth/callback'),
    redirectUri.slice(0, 110));

  // §9.10 B1：光「生成了带前缀的 redirect_uri」不够，平台还必须**接受**它。
  const grant = await fetch(new URL(loc, BASE), { headers: H(), redirect: 'manual' });
  const grantLoc = grant.headers.get('location') || '';
  check('授权链被平台接受（302 带 weave_code）',
    grant.status === 302 && grantLoc.includes('/app/social-growth/auth/callback') && grantLoc.includes('weave_code='),
    `status=${grant.status}, ${grantLoc.slice(0, 90) || (await grant.text().catch(() => '')).slice(0, 90)}`);

  // §9.10 B2：普通成员（dev_sales）不靠 admin 接口也能拿到应用入口。
  const myApps = await fetch(BASE + '/base-sdk/v1/my/apps', { headers: H() });
  const myAppsBody = await myApps.json().catch(() => ({}));
  check('普通成员可见已启用应用入口',
    myApps.status === 200 && (myAppsBody.items || []).some((a) => a.slug === SLUG),
    `status=${myApps.status}, items=${(myAppsBody.items || []).map((a) => a.slug).join(',')}`);

  db.prepare('UPDATE org_app_enables SET status = ? WHERE org_id = ? AND app_id = ?').run('revoked', ORG, APP_ID);
  const denied = await fetch(base, { headers: H() });
  db.prepare('UPDATE org_app_enables SET status = ? WHERE org_id = ? AND app_id = ?').run('active', ORG, APP_ID);
  check('未启用应用 403', denied.status === 403, `status=${denied.status}`);
} catch (err) {
  console.error('FAIL  异常：' + err.message);
  results.push({ name: '异常', pass: false, detail: err.message });
} finally {
  try { db.prepare('UPDATE org_app_enables SET status = ? WHERE org_id = ? AND app_id = ?').run(enableBefore.status, ORG, APP_ID); } catch {}
  db.close();
}

const passed = results.filter((x) => x.pass).length;
console.log(`\n${passed}/${results.length} passed`);
if (passed !== results.length) {
  console.error('容器验收未通过：docker compose logs sanshi-base-server / social-growth');
  exitCode = 1;
}
process.exitCode = exitCode;
