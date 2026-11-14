/**
 * 完整验证：按 scrollTop 分段跳跃，覆盖整个对话高度，
 * 累计去重统计渲染出来的富卡片，并与数据库里的卡片数对比。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const HOST = 'waimao.sanshiai.com';
const PORT = 9400;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sess = JSON.parse(fs.readFileSync('D:/dev/waimao/.deploy-tmp/sess-waimaobu.json', 'utf8'));

const chrome = spawn(CHROME, [
  '--headless=new', `--remote-debugging-port=${PORT}`, '--no-sandbox',
  '--disable-gpu', '--window-size=1500,1100',
  '--user-data-dir=D:/dev/waimao/.deploy-tmp/chrome-scan', 'about:blank',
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
await sleep(9000);

const total = await evalJs(`(() => {
  const s=[...document.querySelectorAll('*')].filter(e=>e.scrollHeight>e.clientHeight+100).sort((a,b)=>b.scrollHeight-a.scrollHeight)[0];
  return s ? { sh: s.scrollHeight, ch: s.clientHeight } : null;
})()`);
console.log('滚动容器高度:', JSON.stringify(total));

const seen = new Map();   // name -> kind
const steps = Math.ceil(total.sh / Math.max(200, total.ch * 0.7));
console.log('分', steps, '段扫描…');

for (let i = 0; i <= steps; i++) {
  const top = Math.min(total.sh, Math.round((total.sh - total.ch) * (1 - i / steps)));
  await evalJs(`(() => {
    const s=[...document.querySelectorAll('*')].filter(e=>e.scrollHeight>e.clientHeight+100).sort((a,b)=>b.scrollHeight-a.scrollHeight)[0];
    if (s) { s.scrollTop = ${top}; s.dispatchEvent(new Event('scroll',{bubbles:true})); }
    return 1;
  })()`);
  await sleep(900);
  const found = await evalJs(`[...document.querySelectorAll('[data-biz-card]')].map(c => [c.getAttribute('data-biz-card'), c.getAttribute('data-biz-card-name')])`);
  for (const [k, n] of found) seen.set(`${k}|${n}`, { kind: k, name: n });
}

console.log('\n=== 滚动累计渲染出的卡片（去重）===');
const byKind = {};
for (const v of seen.values()) (byKind[v.kind] = byKind[v.kind] || []).push(v.name);
console.log('卡片总数:', seen.size);
for (const [k, list] of Object.entries(byKind)) {
  console.log(`  ${k.padEnd(10)} ${String(list.length).padStart(3)} 张   ${list.slice(0, 8).join(' / ')}`);
}

ws.close(); chrome.kill();
