import { chromium } from 'playwright';

const CHROME = 'C:/Users/NEX/AppData/Local/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-win64/chrome-headless-shell.exe';

async function run(BASE, LABEL, USER) {
  const b = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
  const c = await b.newContext({ viewport: { width: 1440, height: 900 } });
  let crashes = 0;
  try {
    const r = await c.request.post(BASE + '/api/auth/login', { data: { username: USER, password: 'Sanshi@2026' } });
    const sid = /happyclaw_session=([^;]+)/.exec(r.headers()['set-cookie'] || '')?.[1];
    if (sid) await c.addCookies([{ name: 'happyclaw_session', value: sid, path: '/', domain: new URL(BASE).hostname }]);
    const p = await c.newPage();
    p.on('pageerror', () => { crashes++; });
    await p.goto(BASE + '/chat/main', { waitUntil: 'domcontentloaded', timeout: 30000 });
    await p.waitForTimeout(4500);
    const o = await p.evaluate(() => {
      const ai = document.querySelector('[data-chat-ai-card]')?.getBoundingClientRect();
      const ta = document.querySelector('textarea')?.getBoundingClientRect();
      const body = document.querySelector('[data-chat-input-body]');
      const pad = body ? getComputedStyle(body).paddingInline : null;
      return {
        ai: ai ? { x: +ai.x.toFixed(1), w: +ai.width.toFixed(1), right: +(ai.x + ai.width).toFixed(1) } : null,
        ta: ta ? { x: +ta.x.toFixed(1), w: +ta.width.toFixed(1), right: +(ta.x + ta.width).toFixed(1) } : null,
        bodyPadInline: pad,
        hasBody: !!body,
      };
    });
    const ok = (c) => (c ? 'PASS' : 'FAIL');
    console.log('=== ' + LABEL + ' ===');
    console.log('data-chat-input-body 存在: ' + ok(o.hasBody));
    console.log('neo 下水平 padding: ' + o.bodyPadInline + ' ' + ok(o.bodyPadInline === '0px'));
    console.log('AI 卡片: ' + JSON.stringify(o.ai));
    console.log('输入文字: ' + JSON.stringify(o.ta));
    if (o.ai && o.ta) {
      const dx = Math.abs(o.ta.x - o.ai.x);
      const dr = Math.abs(o.ta.right - o.ai.right);
      console.log('左边界差: ' + dx.toFixed(1) + 'px ' + ok(dx <= 2));
      console.log('右边界差: ' + dr.toFixed(1) + 'px ' + ok(dr <= 2));
    }
    console.log('JS 崩溃数: ' + crashes + ' ' + ok(crashes === 0));
    await p.screenshot({ path: 'D:/dev/sanshi-base-dev/.shots/align-' + LABEL + '.png' });
  } finally {
    await b.close();
  }
}

await run('http://127.0.0.1:8787', '本地', 'niuguangzu');
await run('https://erp.sanshiai.com/base-test', '测试服', 'admin');
