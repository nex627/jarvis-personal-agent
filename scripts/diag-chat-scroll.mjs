/**
 * 第三层诊断：一路往上滚，看能不能翻到 11-04（昨天晚上）的两轮 ERP 验收。
 * 统计每次滚动后的条目数、最上面一条的时间，判断是分页正常还是被 /clear 截断。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const HOST = 'waimao.sanshiai.com';
const PORT = 9368;
const OUT = 'D:/dev/waimao/.deploy-tmp/shots';
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sess = JSON.parse(fs.readFileSync('D:/dev/waimao/.deploy-tmp/sess.json', 'utf8'));

const chrome = spawn(CHROME, [
  '--headless=new', `--remote-debugging-port=${PORT}`, '--no-sandbox',
  '--disable-gpu', '--window-size=1500,1100',
  '--user-data-dir=D:/dev/waimao/.deploy-tmp/chrome-diag3', 'about:blank',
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
await sleep(9000);

const probe = `(() => {
  const all = [...document.querySelectorAll('*')];
  const hit = all.find(e => (e.textContent||'').includes('上下文已清除') && e.children.length === 0);
  let container = null;
  if (hit) { let c = hit.parentElement; for (let i = 0; i < 8 && c; i++) { if (c.children.length >= 2) { container = c; break; } c = c.parentElement; } }
  const scroller = [...document.querySelectorAll('*')].filter(e => e.scrollHeight > e.clientHeight + 100).sort((a,b)=>b.scrollHeight-a.scrollHeight)[0];
  const items = container ? [...container.children].map(e => (e.innerText||'').replace(/\\s+/g,' ').slice(0,48)) : [];
  return { n: items.length, sh: scroller ? scroller.scrollHeight : 0, st: scroller ? scroller.scrollTop : 0, top3: items.slice(0,3) };
})()`;

console.log('初始:', JSON.stringify(await evalJs(probe)));
for (let round = 1; round <= 8; round++) {
  await evalJs(`(() => {
    const s = [...document.querySelectorAll('*')].filter(e => e.scrollHeight > e.clientHeight + 100).sort((a,b)=>b.scrollHeight-a.scrollHeight)[0];
    if (s) { s.scrollTop = 0; s.dispatchEvent(new Event('scroll', {bubbles:true})); }
    return true;
  })()`);
  await sleep(3000);
  const p = await evalJs(probe);
  console.log(`第 ${round} 次上滚: 条目=${p.n} 高=${p.sh} 位置=${p.st}`);
  console.log('   顶部3条:', JSON.stringify(p.top3));
  if (p.n > 60) break;
}

const shot = await send('Page.captureScreenshot', { format: 'png' });
fs.writeFileSync(`${OUT}/chat-diag-verytop.png`, Buffer.from(shot.data, 'base64'));
console.log('截图:', `${OUT}/chat-diag-verytop.png`);
ws.close(); chrome.kill();
