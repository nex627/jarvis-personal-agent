// 实测：执行详情常驻入口（docs/113 变更记录 11:38）
// 用法：node scripts/verify-roomstrip.mjs <baseUrl> <label>
// 例：node scripts/verify-roomstrip.mjs https://erp.sanshiai.com/base-test 测试服
import { chromium } from 'playwright';

const BASE = process.argv[2] || 'http://127.0.0.1:8787';
const LABEL = process.argv[3] || '本地';
const CHROME = 'C:/Users/NEX/AppData/Local/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-win64/chrome-headless-shell.exe';
const USER = process.env.VERIFY_USER || 'niuguangzu';
const PASS = process.env.VERIFY_PASS || 'Sanshi@2026';

const results = [];
function check(name, ok, extra = '') {
  results.push({ name, ok, extra });
  console.log(`${ok ? '✓' : '✗'} ${name}${extra ? ' — ' + extra : ''}`);
}

const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const crashes = [];
ctx.on('weberror', (e) => crashes.push(String(e.error?.message || e.error || e)));

try {
  // 1) 引擎登录拿 happyclaw_session（走 BASE 前缀，兼容 /base-test 子路径）
  const loginRes = await ctx.request.post(BASE + '/api/auth/login', {
    data: { username: USER, password: PASS },
  });
  const setCookie = loginRes.headers()['set-cookie'] || '';
  const sid = /happyclaw_session=([^;]+)/.exec(setCookie)?.[1];
  check(`${LABEL}: 真实登录拿到 session`, Boolean(sid), `status=${loginRes.status()}`);
  if (sid) {
    await ctx.addCookies([{ name: 'happyclaw_session', value: sid, path: '/', domain: new URL(BASE).hostname }]);
  }

  // 2) features 接口（同样走 BASE 前缀）
  const featRes = await ctx.request.get(BASE + '/api/config/features');
  const feat = await featRes.json().catch(() => ({}));
  check(`${LABEL}: features.roomV2=true`, feat?.roomV2 === true, JSON.stringify(feat));

  // 3) 打开聊天页（子路径部署要带 BASE 前缀）
  const page = await ctx.newPage();
  page.on('pageerror', (e) => crashes.push('pageerror: ' + e.message));
  await page.goto(BASE + '/chat/main', { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(3500);

  // 4) 常驻入口：data-room-strip 存在且含「执行详情」字样（无子任务时应正是纯"执行详情"）
  const strip = page.locator('[data-room-strip]');
  const stripCount = await strip.count();
  check(`${LABEL}: 对话内存在房间渲染层`, stripCount > 0, `count=${stripCount}`);
  const stripText = stripCount > 0 ? (await strip.first().innerText()) : '';
  check(`${LABEL}: 无子任务时常驻显示「执行详情」`, /执行详情/.test(stripText), JSON.stringify(stripText.trim()));

  // 5) 点开抽屉 → 空状态文案
  if (stripCount > 0) {
    const trigger = strip.first().locator('button[title="查看执行详情"]');
    const btnCount = await trigger.count();
    check(`${LABEL}: 执行详情入口可点击`, btnCount > 0, `btn=${btnCount}`);
    if (btnCount > 0) {
      await trigger.first().click();
      await page.waitForTimeout(800);
      const bodyText = await page.locator('body').innerText();
      check(`${LABEL}: 抽屉「执行详情」标题`, /执行详情/.test(bodyText));
      check(`${LABEL}: 空状态文案可见`, /当前对话没有并行执行的子任务|调度者在处理任务时/.test(bodyText));
    }
  }

  check(`${LABEL}: 无 JS 崩溃`, crashes.length === 0, crashes.slice(0, 2).join(' | '));
  await page.screenshot({ path: `D:/dev/sanshi-base-dev/.shots/roomstrip-${LABEL}.png`, fullPage: false });
} catch (e) {
  check(`${LABEL}: 脚本执行`, false, String(e.message || e));
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n=== ${LABEL} 结果: ${results.length - failed.length}/${results.length} 通过 ===`);
process.exit(failed.length ? 1 : 0);
