/**
 * 主内容区顶部间距检查：确认去掉顶栏后页面内容不贴边。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const BASE = 'http://127.0.0.1:3100';
const PORT = 9462;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sess = JSON.parse(fs.readFileSync('D:/dev/waimao/.deploy-tmp/local-cookie.json', 'utf8'));

const chrome = spawn(CHROME, [
  '--headless=new', `--remote-debugging-port=${PORT}`, '--no-sandbox',
  '--disable-gpu', '--window-size=1600,1000',
  '--user-data-dir=D:/dev/waimao/.deploy-tmp/chrome-pad2', 'about:blank',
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

const expr = `(() => {
  const main = document.querySelector('[data-app-scroll-root]');
  if (!main) return { err: 'no main' };
  const rect = main.getBoundingClientRect();
  const pageRoot = main.firstElementChild;
  const pr = pageRoot ? getComputedStyle(pageRoot) : null;
  const leaves = [...main.querySelectorAll('*')].filter(
    (e) => (e.textContent || '').trim() && e.children.length === 0 && e.getBoundingClientRect().height > 0
  );
  leaves.sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top);
  const top = leaves.slice(0, 3).map((e) => ({
    text: (e.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 24),
    y: Math.round(e.getBoundingClientRect().top),
  }));
  return {
    mainTop: Math.round(rect.top),
    pagePaddingTop: pr ? pr.paddingTop : null,
    pageClass: pageRoot ? String(pageRoot.className).slice(0, 50) : null,
    topTexts: top,
  };
})()`;

for (const route of ['/dashboard', '/crm', '/orders']) {
  await send('Page.navigate', { url: `${BASE}${route}` });
  await sleep(6500);
  const r = await evalJs(expr);
  console.log(`\n=== ${route} ===`);
  console.log(JSON.stringify(r, null, 1));
}

ws.close(); chrome.kill();
