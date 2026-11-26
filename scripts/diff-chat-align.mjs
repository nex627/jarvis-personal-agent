/**
 * 对话页「顶栏 / 第二栏列表项 / 右侧文件区」结构对比（测试服 vs 本地 roomV2）
 * 只读页面，把关键节点的 outerHTML 落到 .shots/chat-align-diff/ 下人工比对。
 */
import { chromium } from 'playwright';
import fs from 'node:fs';

const OUT = '.shots/chat-align-diff';
const CHROME =
  'C:/Users/NEX/AppData/Local/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-win64/chrome-headless-shell.exe';
fs.mkdirSync(OUT, { recursive: true });

const probe = async (page) => {
  const header = document.querySelector('[data-workbench-header]');
  const flatRail = document.querySelector('[data-flat-conversation-rail]');
  const rows = flatRail ? Array.from(flatRail.querySelectorAll('button,[role="button"],li')).slice(0, 3) : [];
  const iconBtns = header
    ? Array.from(header.querySelectorAll('button')).map((b) => ({
        label: b.getAttribute('aria-label') || b.getAttribute('title') || b.textContent?.trim(),
        cls: (b.className || '').toString().slice(0, 60),
      }))
    : [];
  return {
    headerHTML: header ? header.outerHTML : null,
    headerText: header ? (header.innerText || '').replace(/\n/g, ' | ') : null,
    iconBtns,
    railHTML: flatRail ? flatRail.outerHTML.slice(0, 6000) : null,
    rowCount: rows.length,
    asideHTML: (() => {
      const asides = Array.from(document.querySelectorAll('aside'));
      return asides.map((a) => ({ cls: (a.className || '').toString().slice(0, 60), w: Math.round(a.getBoundingClientRect().width), text: (a.innerText || '').slice(0, 200) }));
    })(),
  };
};

const b = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });

// --- 测试服 ---
const tfCtx = await b.newContext({ viewport: { width: 1680, height: 1050 } });
const cookie = fs.readFileSync('.shots/_auth/cookie', 'utf8').trim();
await tfCtx.addCookies([{ name: 'happyclaw_session', value: cookie, domain: 'erp.sanshiai.com', path: '/' }]);
const tf = await tfCtx.newPage();
await tf.goto('https://erp.sanshiai.com/base-test/chat/flow-mwq7kstv-14h3?agent=06d14b53-71f6-41f1-9c5f-7594a604e9cb', { waitUntil: 'domcontentloaded' });
await tf.waitForTimeout(4000);
fs.writeFileSync(`${OUT}/tf.json`, JSON.stringify(await tf.evaluate(probe), null, 2));

// --- 本地 ---
const lc = await b.newContext({ viewport: { width: 1680, height: 1050 } });
await lc.addInitScript(() => localStorage.setItem('room-v2-override', 'on'));
const login = await lc.request.post('http://127.0.0.1:8787/api/auth/login', {
  data: { username: 'niuguangzu', password: 'Sanshi@2026' },
});
const sid = /happyclaw_session=([^;]+)/.exec(login.headers()['set-cookie'] || '')?.[1];
await lc.addCookies([{ name: 'happyclaw_session', value: sid, domain: '127.0.0.1', path: '/' }]);
const lo = await lc.newPage();
await lo.goto('http://127.0.0.1:8787/chat', { waitUntil: 'domcontentloaded' });
await lo.waitForTimeout(3500);
fs.writeFileSync(`${OUT}/local.json`, JSON.stringify(await lo.evaluate(probe), null, 2));

const t = JSON.parse(fs.readFileSync(`${OUT}/tf.json`, 'utf8'));
const l = JSON.parse(fs.readFileSync(`${OUT}/local.json`, 'utf8'));
console.log('TF header  :', t.headerText);
console.log('LOC header :', l.headerText);
console.log('TF icons   :', t.iconBtns.map((x) => x.label).join(' / '));
console.log('LOC icons  :', l.iconBtns.map((x) => x.label).join(' / '));
console.log('TF asides  :', JSON.stringify(t.asideHTML));
console.log('LOC asides :', JSON.stringify(l.asideHTML));
await b.close();
