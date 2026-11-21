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

  // 4) 右上角入口（桌面）：WorkbenchHeader 内 title=执行详情 的图标按钮
  const header = page.locator('[data-workbench-header]');
  const topBtn = header.locator('button[title="执行详情"]');
  const topCount = await topBtn.count();
  check(`${LABEL}: 右上角有执行详情按钮`, topCount > 0, `count=${topCount}`);
  const topVisible = topCount > 0 && await topBtn.first().isVisible();
  check(`${LABEL}: 桌面顶栏按钮可见`, topVisible);
  if (topVisible) {
    const box = await topBtn.first().boundingBox();
    const vp = page.viewportSize();
    // 右上角 = 横向位于视口右半、纵向位于顶部 100px 内
    const isTopRight = box && vp && box.x > vp.width / 2 && box.y < 100;
    check(`${LABEL}: 按钮位于右上角`, Boolean(isTopRight),
      box ? `x=${Math.round(box.x)} y=${Math.round(box.y)} (视口 ${vp.width}×${vp.height})` : 'no box');
  }

  // 5) 底部行在桌面应隐藏（仅窄屏保留）
  const bottomRow = page.locator('[data-room-strip] button[title="查看执行详情"]');
  const bottomVisible = (await bottomRow.count()) > 0 && await bottomRow.first().isVisible();
  check(`${LABEL}: 桌面底部行已隐藏`, !bottomVisible, `bottomVisible=${bottomVisible}`);

  // 6a) 抽屉关闭态截图（看清右上角按钮与底部行隐藏）
  await page.screenshot({ path: `D:/dev/sanshi-base-dev/.shots/roomstrip-${LABEL}-closed.png`, fullPage: false });

  // 6) 点右上角按钮 → 抽屉空状态
  if (topVisible) {
    await topBtn.first().click();
    await page.waitForTimeout(800);
    const bodyText = await page.locator('body').innerText();
    check(`${LABEL}: 抽屉「执行详情」标题`, /执行详情/.test(bodyText));
    check(`${LABEL}: 空状态文案可见`, /当前对话没有并行执行的子任务|调度者在处理任务时/.test(bodyText));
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
