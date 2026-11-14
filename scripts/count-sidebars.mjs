/**
 * 检查：页面上到底有几个左侧导航栏？实际宽度多少？
 * 之前探测 279px 可能是选错了元素（往外走到了自适应容器）。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const BASE = 'http://127.0.0.1:3100';
const PORT = 9471;
const OUT = 'D:/dev/waimao/.deploy-tmp/shots';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sess = JSON.parse(fs.readFileSync('D:/dev/waimao/.deploy-tmp/local-cookie.json', 'utf8'));

const chrome = spawn(CHROME, [
  '--headless=new', `--remote-debugging-port=${PORT}`, '--no-sandbox',
  '--disable-gpu', '--window-size=1600,1000',
  '--user-data-dir=D:/dev/waimao/.deploy-tmp/chrome-count', 'about:blank',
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

for (const route of ['/social', '/chat']) {
  await send('Page.navigate', { url: `${BASE}${route}` });
  await sleep(7000);
  const r = await evalJs(`(() => {
    const navs = [...document.querySelectorAll('.sidebar-nav')];
    const neoNavs = [...document.querySelectorAll('.neo-navigation')];
    const sidebars = [...document.querySelectorAll('aside')];
    const rect = (e) => { const b = e.getBoundingClientRect(); return { w: Math.round(b.width), x: Math.round(b.x), y: Math.round(b.y) }; };
    return {
      sidebarNavCount: navs.length,
      sidebarNavWidths: navs.map(e => rect(e)),
      neoNavCount: neoNavs.length,
      neoNavParents: neoNavs.map(e => rect(e)),
      asideCount: sidebars.length,
      asides: sidebars.map(e => ({ ...rect(e), text: (e.innerText || '').replace(/\\s+/g, ' ').slice(0, 30) })),
      navLinkCount: document.querySelectorAll('.neo-nav-link').length,
      // 页面上出现在 x<300 且文字含导航词的独立容器
      leftBlocks: [...document.querySelectorAll('div,nav,aside')]
        .filter(e => {
          const b = e.getBoundingClientRect();
          return b.x < 40 && b.width > 150 && b.width < 400 && b.height > 300 && /AI工作台/.test(e.innerText || '');
        })
        .map(e => ({ tag: e.tagName, cls: String(e.className).slice(0, 40), ...rect(e) })),
    };
  })()`);
  console.log(`\n=== ${route} ===`);
  console.log(JSON.stringify(r, null, 1));
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(`${OUT}/count${route.replace(/\//g, '-')}.png`, Buffer.from(shot.data, 'base64'));
}

console.log('\n截图:', `${OUT}/count-social.png`);
ws.close(); chrome.kill();
