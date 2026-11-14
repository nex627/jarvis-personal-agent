/**
 * 数真实 DOM 里的富卡片数量（[data-biz-card]），并看卡片是什么 kind。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const HOST = 'waimao.sanshiai.com';
const PORT = 9380;
const OUT = 'D:/dev/waimao/.deploy-tmp/shots';
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sess = JSON.parse(fs.readFileSync('D:/dev/waimao/.deploy-tmp/sess-waimaobu.json', 'utf8'));

const chrome = spawn(CHROME, [
  '--headless=new', `--remote-debugging-port=${PORT}`, '--no-sandbox',
  '--disable-gpu', '--window-size=1500,1100',
  '--user-data-dir=D:/dev/waimao/.deploy-tmp/chrome-card', 'about:blank',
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

const count = () => evalJs(`(() => {
  const cards = [...document.querySelectorAll('[data-biz-card]')];
  return {
    n: cards.length,
    kinds: cards.map(c => c.getAttribute('data-biz-card')),
    names: cards.map(c => c.getAttribute('data-biz-card-name')).slice(0, 8),
    firstCardText: cards[0] ? cards[0].innerText.replace(/\\s+/g,' ').slice(0, 160) : null,
  };
})()`);

console.log('① 视口内卡片:', JSON.stringify(await count()));

// 滚到顶，再数一次（虚拟列表只渲染视口附近，需要滚动才能看到全部）
await evalJs(`(() => {
  const s = [...document.querySelectorAll('*')].filter(e => e.scrollHeight > e.clientHeight + 100).sort((a,b)=>b.scrollHeight-a.scrollHeight)[0];
  if (s) { s.scrollTop = 0; s.dispatchEvent(new Event('scroll', {bubbles:true})); }
  return true;
})()`);
await sleep(3500);
console.log('② 滚到顶后:', JSON.stringify(await count()));

// React 数据层直接看：从 store 里读这条会话的 message，确认 channel_context 到了前端
const store = await evalJs(`(() => {
  const t = document.body.innerText;
  return {
    hasCardBadge: /待确认|已下单|已入库|已完工|已在 CRM|潜在客户/.test(t),
    hasDetailBtn: /查看详情/.test(t),
    bodySnippet: t.replace(/\\s+/g,' ').slice(0, 300),
  };
})()`);
console.log('③ 页面文本里:', JSON.stringify(store));

const shot = await send('Page.captureScreenshot', { format: 'png' });
fs.writeFileSync(`${OUT}/cards-check.png`, Buffer.from(shot.data, 'base64'));
console.log('截图:', `${OUT}/cards-check.png`);
ws.close(); chrome.kill();
