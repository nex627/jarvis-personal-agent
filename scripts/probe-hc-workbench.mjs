/**
 * 判断本地 hc-local-engine（:3000）的 /chat 是否被重定向到 /workbench-v5。
 * 直接看落地 URL 和页面特征，不靠猜。
 */
import { spawn } from 'node:child_process';

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 9420;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const chrome = spawn(CHROME, [
  '--headless=new', `--remote-debugging-port=${PORT}`, '--no-sandbox',
  '--disable-gpu', '--window-size=1500,1100',
  '--user-data-dir=D:/dev/waimao/.deploy-tmp/chrome-hc', 'about:blank',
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
if (!wsUrl) { console.log('Chrome 未就绪'); process.exit(1); }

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
  if (r.exceptionDetails) {
    console.log('    [EVAL ERR]', r.exceptionDetails.text, r.exceptionDetails.exception?.description?.slice(0, 120) || '');
    return {};
  }
  return r.result.value;
};

await send('Page.enable'); await send('Runtime.enable');

for (const path of ['/chat', '/workbench-v5']) {
  await send('Page.navigate', { url: `http://127.0.0.1:3000${path}` });
  await sleep(6000);
  const info = await evalJs(`(() => ({
    url: location.pathname + location.search,
    title: document.title,
    bodyHead: document.body.innerText.replace(/\\s+/g,' ').slice(0, 220),
    hasLogin: !!document.querySelector('input[type=password]'),
    hasWorkbenchAttr: !!document.querySelector('[data-neo-workbench]'),
    hasWorkbenchV5: !!document.querySelector('[data-workbench-v5]'),
    domKinds: [...new Set([...document.querySelectorAll('div,section,main')].flatMap(e => [...e.attributes].map(a => a.name).filter(n => n.startsWith('data-'))))].slice(0, 14),
  }))()`);
  console.log(`\n=== ${path} ===`);
  console.log('  落地 URL :', info.url);
  console.log('  标题     :', info.title);
  console.log('  登录页   :', info.hasLogin);
  console.log('  data-* 属性:', JSON.stringify(info.domKinds));
  console.log('  正文     :', info.bodyHead?.slice(0, 160));
}

ws.close(); chrome.kill();
