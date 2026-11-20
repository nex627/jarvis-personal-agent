/**
 * 浏览器实测：应用「调用智能层」演示页（58 §4.1.1）。
 * 副本演练：复制库 → config 指向副本 → 临时实例 :8801 → Playwright 打开 demo、
 * 切到「调用智能层」、真点一次 → 断言组件渲染与返回 → finally 恢复。
 *   node scripts/shot-app-invoke.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const root = process.cwd();
const cfgPath = path.join(root, 'config/instance.dev.json');
const origText = fs.readFileSync(cfgPath, 'utf8');
const cfg = JSON.parse(origText);
const testDbRel = 'data/mock/_test-shot-invoke.db';
const testDb = path.join(root, testDbRel);
const PORT = 8801;
const BASE = `http://127.0.0.1:${PORT}`;
const CHROME = process.env.CHROME
  || 'C:/Users/NEX/AppData/Local/ms-playwright/chromium-1254/chrome-win64/chrome.exe';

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

(async () => {
  try {
    let up = false;
    for (let i = 0; i < 60; i++) {
      try { if ((await fetch(BASE + '/dev/whoami')).ok) { up = true; break; } } catch { /* wait */ }
      await new Promise((r) => setTimeout(r, 250));
    }
    if (!up) throw new Error('临时实例没起来：\n' + log.slice(-1500));

    const login = await fetch(BASE + '/dev/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'dev_admin', org_id: 'sanshi' }),
    });
    const sid = (login.headers.get('set-cookie') || '').split(';')[0].split('=')[1];
    if (!sid) throw new Error('登录失败');

    browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await ctx.addCookies([{ name: 'base_sid', value: sid, domain: '127.0.0.1', path: '/' }]);
    const page = await ctx.newPage();
    const errors = [];
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));

    await page.goto(BASE + '/sdk/v1/demo', { waitUntil: 'networkidle' });
    await page.waitForTimeout(1200);

    // 切到「调用智能层」tab
    await page.click('button[data-pane="invoke"]');
    await page.waitForTimeout(400);
    const defined = await page.evaluate(() => !!customElements.get('weave-invoke'));
    console.log('weave-invoke 组件已注册:', defined);

    const inv = page.locator('weave-invoke');
    const tokenSet = await inv.getAttribute('data-token');
    const agentSet = await inv.getAttribute('data-agent');
    console.log('组件 token 已注入:', !!tokenSet, '| data-agent:', agentSet);

    // 真点一次调用
    await inv.locator('input').fill('给新品做一条 30 秒介绍视频');
    await inv.locator('button[type="submit"]').click();
    await page.waitForFunction(() => {
      const el = document.querySelector('weave-invoke');
      return el && el.shadowRoot && el.shadowRoot.querySelector('.out');
    }, { timeout: 15000 });
    const out = await page.evaluate(() => {
      const el = document.querySelector('weave-invoke');
      return {
        result: el.shadowRoot.querySelector('.out pre')?.textContent || '',
        meta: el.shadowRoot.querySelector('.meta')?.textContent || '',
      };
    });
    console.log('调用返回（前 200 字）:', out.result.slice(0, 200));
    console.log('返回元信息:', out.meta);

    fs.mkdirSync(path.join(root, '.shots'), { recursive: true });
    await page.screenshot({ path: path.join(root, '.shots', 'app-invoke.png') });
    console.log('截图: .shots/app-invoke.png');

    if (errors.length) {
      console.log('控制台错误:'); errors.slice(0, 6).forEach((e) => console.log('  ' + e));
    } else {
      console.log('无控制台错误');
    }

    const okAll = defined && !!tokenSet && agentSet === 'agent_video'
      && out.result.length > 0 && errors.length === 0;
    console.log('\n浏览器实测:', okAll ? 'PASS' : 'FAIL');
    if (!okAll) process.exitCode = 1;
  } catch (e) {
    console.error('实测异常:', e.stack || e.message);
    process.exitCode = 1;
  } finally {
    if (browser) await browser.close();
    try { child.kill('SIGTERM'); } catch { /* ignore */ }
    fs.writeFileSync(cfgPath, origText);
    fs.rmSync(testDb, { force: true });
    try { fs.rmSync(testDb + '-wal', { force: true }); fs.rmSync(testDb + '-shm', { force: true }); } catch { /* ignore */ }
  }
})();
