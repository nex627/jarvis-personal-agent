/**
 * 抓页面控制台报错：卡片渲染如果抛异常被 ErrorBoundary 吞掉，这里能看到。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const HOST = 'waimao.sanshiai.com';
const PORT = 9396;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sess = JSON.parse(fs.readFileSync('D:/dev/waimao/.deploy-tmp/sess-waimaobu.json', 'utf8'));

const chrome = spawn(CHROME, [
  '--headless=new', `--remote-debugging-port=${PORT}`, '--no-sandbox',
  '--disable-gpu', '--window-size=1500,1100',
  '--user-data-dir=D:/dev/waimao/.deploy-tmp/chrome-err', 'about:blank',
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
let id = 0; const pending = new Map(); const logs = [];
ws.addEventListener('message', (ev) => {
  const m = JSON.parse(ev.data);
  if (m.method === 'Runtime.consoleAPICalled') {
    const t = m.params.type;
    const txt = (m.params.args || []).map(a => a.value ?? a.description ?? a.type).join(' ');
    if (t === 'error' || t === 'warning') logs.push(`[${t}] ${String(txt).slice(0, 300)}`);
  }
  if (m.method === 'Runtime.exceptionThrown') {
    const d = m.params.exceptionDetails;
    logs.push(`[exception] ${(d.exception?.description || d.text || '').slice(0, 400)}`);
  }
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
await evalJs(`(() => {
  const el = [...document.querySelectorAll('*')].filter(e => (e.innerText||'').trim() === 'Odoo 验收记录（11-04）' && e.children.length === 0)[0];
  if (!el) return false;
  let t = el;
  for (let i = 0; i < 6 && t; i++) { if (t.tagName === 'BUTTON' || t.getAttribute('role') === 'button') { t.click(); return true; } t = t.parentElement; }
  el.click(); return true;
})()`);
await sleep(8000);

// 滚到最底（最后一屏有 3 张 buyer 卡）
for (let i = 0; i < 3; i++) {
  await evalJs(`(() => { const s=[...document.querySelectorAll('*')].filter(e=>e.scrollHeight>e.clientHeight+100).sort((a,b)=>b.scrollHeight-a.scrollHeight)[0]; if(s){s.scrollTop=s.scrollHeight;} return 1; })()`);
  await sleep(1200);
}
const n = await evalJs(`document.querySelectorAll('[data-biz-card]').length`);
console.log('卡片数:', n);
console.log('\n=== 控制台 error/warn ===');
console.log(logs.length ? logs.slice(-25).join('\n') : '（无）');

ws.close(); chrome.kill();
