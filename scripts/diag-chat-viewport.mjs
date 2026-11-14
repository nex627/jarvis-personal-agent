/**
 * 第五层诊断：不看整页文本，只量"首屏视口里到底有几条消息"和"侧栏到底有几个会话项"。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const HOST = 'waimao.sanshiai.com';
const PORT = 9370;
const OUT = 'D:/dev/waimao/.deploy-tmp/shots';
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sess = JSON.parse(fs.readFileSync('D:/dev/waimao/.deploy-tmp/sess.json', 'utf8'));

const chrome = spawn(CHROME, [
  '--headless=new', `--remote-debugging-port=${PORT}`, '--no-sandbox',
  '--disable-gpu', '--window-size=1500,1000',
  '--user-data-dir=D:/dev/waimao/.deploy-tmp/chrome-diag5', 'about:blank',
], { stdio: 'ignore' });

let wsUrl = null;
for (let i = 0; i < 40; i += 1) {
  await sleep(500);
  try {
    const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
    const page = list.find((t) => t.type === 'page');
    if (page?.webSocketDebuggerUrl) { wsUrl = page.webSocketDebuggerUrl; break; }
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
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' ' + (r.exceptionDetails.exception?.description || ''));
  return r.result.value;
};

await send('Page.enable'); await send('Runtime.enable');
await send('Page.navigate', { url: `https://${HOST}/` });
await sleep(2000);
for (const domain of [`.${HOST}`, HOST]) {
  await send('Network.setCookie', { name: sess.name, value: sess.value, domain, path: '/', secure: true, httpOnly: true });
}
await send('Page.navigate', { url: `https://${HOST}/chat` });
await sleep(10000);

const out = await evalJs(`(() => {
  const VW = innerWidth, VH = innerHeight;
  const inView = (e) => { const r = e.getBoundingClientRect(); return r.bottom > 0 && r.top < VH && r.height > 0; };
  // 消息行：含时间戳的块
  const rows = [...document.querySelectorAll('*')].filter(e => {
    const t = (e.innerText || '');
    return /2026-\\d\\d-\\d\\d \\d\\d:\\d\\d:\\d\\d/.test(t) && e.children.length === 0;
  });
  const visibleRows = rows.filter(inView).map(e => (e.innerText||'').trim());
  // 侧栏：取页面最左侧 300px 内的可点击文本块
  const side = [...document.querySelectorAll('button, a, [role=button], li')]
    .filter(e => { const r = e.getBoundingClientRect(); return r.left < 300 && r.width > 30 && r.height > 10 && r.top > 60; })
    .map(e => (e.innerText || '').replace(/\\s+/g, ' ').trim())
    .filter((t, i, a) => t && a.indexOf(t) === i);
  return {
    vw: VW, vh: VH,
    totalTimestampRows: rows.length,
    visibleCount: visibleRows.length,
    visibleMessages: visibleRows,
    sidebar: side.slice(0, 25),
  };
})()`);

console.log('===== 首屏 =====');
console.log('视口:', out.vw, 'x', out.vh);
console.log('DOM 中带时间戳的消息行:', out.totalTimestampRows);
console.log('视口内可见消息:', out.visibleCount);
for (const m of out.visibleMessages) console.log('   ·', m.replace(/\n/g, ' ').slice(0, 80));
console.log('\n===== 左侧可点项 =====');
for (const s of out.sidebar) console.log('   ·', s.slice(0, 60));

ws.close(); chrome.kill();
