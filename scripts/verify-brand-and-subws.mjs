/**
 * 验收：品牌名已改为「三施智造」+ 侧栏「子工作区」按钮已移除。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const BASE = 'http://127.0.0.1:3100';
const PORT = 9480;
const OUT = 'D:/dev/waimao/.deploy-tmp/shots';
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sess = JSON.parse(fs.readFileSync('D:/dev/waimao/.deploy-tmp/local-cookie.json', 'utf8'));

const chrome = spawn(CHROME, [
  '--headless=new', `--remote-debugging-port=${PORT}`, '--no-sandbox',
  '--disable-gpu', '--window-size=1600,1000',
  '--user-data-dir=D:/dev/waimao/.deploy-tmp/chrome-brand', 'about:blank',
], { stdio: 'ignore' });

let wsUrl = null;
for (let i = 0; i < 40; i += 1) {
  await sleep(500);
  try {
    const l = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
    const p = l.find((t) => t.type === 'page');
    if (p?.webSocketDebuggerUrl) { wsUrl = p.webSocketDebuggerUrl; break; }
  } catch { /* 等 */ }
}
const ws = new WebSocket(wsUrl);
let id = 0; const pending = new Map();
ws.addEventListener('message', (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result); }
});
await new Promise((r) => ws.addEventListener('open', r));
const send = (method, params = {}) => new Promise((resolve, reject) => { const mid = ++id; pending.set(mid, { resolve, reject }); ws.send(JSON.stringify({ id: mid, method, params })); });
const evalJs = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) return { __err: r.exceptionDetails.text };
  return r.result.value;
};

await send('Page.enable'); await send('Runtime.enable');
await send('Page.navigate', { url: `${BASE}/` });
await sleep(2500);
await send('Network.setCookie', { name: sess.name, value: sess.value, domain: '127.0.0.1', path: '/', httpOnly: true });

const probe = `(() => {
  const nav = document.querySelector('.sidebar-nav');
  const brand = nav ? nav.querySelector('span.text-\\[15px\\]') || nav.querySelector('img')?.getAttribute('alt') : null;
  const sidebarText = nav ? nav.innerText.replace(/\\s+/g, ' ') : '';
  const subWsBtn = [...(nav ? nav.querySelectorAll('button') : [])].filter(b => /子工作区/.test(b.getAttribute('title') || ''));
  return {
    title: document.title,
    brandText: nav ? (nav.querySelector('span[class*="text-[15px]"]')?.innerText || '').trim() : null,
    hasSanshi: sidebarText.includes('Sanshi'),
    hasNewBrand: sidebarText.includes('三施智造'),
    subWorkspaceButtons: subWsBtn.length,
    sidebarHead: sidebarText.slice(0, 40),
  };
})()`;

for (const route of ['/chat', '/dashboard', '/social']) {
  await send('Page.navigate', { url: `${BASE}${route}` });
  await sleep(7000);
  const r = await evalJs(probe);
  console.log(`\n=== ${route} ===`);
  console.log('  页面标题    :', r.title);
  console.log('  侧栏品牌名  :', r.brandText || '（图形 logo）');
  console.log('  含「三施智造」:', r.hasNewBrand ? '是 ✔' : '否 ✗');
  console.log('  残留 Sanshi :', r.hasSanshi ? '仍有 ✗' : '无 ✔');
  console.log('  子工作区按钮:', r.subWorkspaceButtons, r.subWorkspaceButtons === 0 ? '✔' : '✗');
}

// /chat-classic 应保留子工作区按钮
await send('Page.navigate', { url: `${BASE}/chat-classic` });
await sleep(7000);
const classic = await evalJs(probe);
console.log('\n=== /chat-classic（老页应保留该按钮）===');
console.log('  子工作区按钮:', classic.subWorkspaceButtons);

const shot = await send('Page.captureScreenshot', { format: 'png' });
fs.writeFileSync(`${OUT}/brand-renamed.png`, Buffer.from(shot.data, 'base64'));
console.log('\n截图:', `${OUT}/brand-renamed.png`);

ws.close(); chrome.kill();
