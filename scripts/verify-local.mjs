/**
 * 本地版验收：以 waimaobu 打开 http://127.0.0.1:3100/chat，
 * 点进「Odoo 验收记录（11-04）」，全表分段扫描，统计富卡片。
 *
 * 与线上脚本的区别：http 明文 ⇒ setCookie 不能带 secure。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const BASE = 'http://127.0.0.1:3100';
const HOST = '127.0.0.1';
const PORT = 9410;
const OUT = 'D:/dev/waimao/.deploy-tmp/shots';
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sess = JSON.parse(fs.readFileSync('D:/dev/waimao/.deploy-tmp/local-cookie.json', 'utf8'));

const chrome = spawn(CHROME, [
  '--headless=new', `--remote-debugging-port=${PORT}`, '--no-sandbox',
  '--disable-gpu', '--window-size=1500,1100',
  '--user-data-dir=D:/dev/waimao/.deploy-tmp/chrome-local', 'about:blank',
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
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' ' + (r.exceptionDetails.exception?.description || ''));
  return r.result.value;
};

await send('Page.enable'); await send('Runtime.enable');
await send('Page.navigate', { url: `${BASE}/` });
await sleep(2500);
await send('Network.setCookie', { name: sess.name, value: sess.value, domain: HOST, path: '/', httpOnly: true });

await send('Page.navigate', { url: `${BASE}/chat` });
await sleep(9000);

const who = await evalJs(`document.body.innerText.slice(0, 200).replace(/\\s+/g,' ')`);
console.log('① 页面标识：', who.slice(0, 90));

const clicked = await evalJs(`(() => {
  const el = [...document.querySelectorAll('*')].filter(e => (e.innerText||'').trim() === 'Odoo 验收记录（11-04）' && e.children.length === 0)[0];
  if (!el) return false;
  let t = el;
  for (let i = 0; i < 6 && t; i++) { if (t.tagName === 'BUTTON' || t.getAttribute('role') === 'button') { t.click(); return true; } t = t.parentElement; }
  el.click(); return true;
})()`);
console.log('② 点中回放会话：', clicked);
await sleep(9000);

const head = await evalJs(`(() => {
  const chip = [...document.querySelectorAll('button')].find(e => (e.innerText||'').includes('共 ') && (e.innerText||'').includes('最早'));
  const anchor = [...document.querySelectorAll('span')].find(e => (e.innerText||'').includes('对话开始于'));
  return { chip: chip ? chip.innerText.trim() : null, anchor: anchor ? anchor.innerText.trim() : null };
})()`);
console.log('③ 顶部胶囊：', head.chip);
console.log('④ 行内锚点：', head.anchor);

const box = await evalJs(`(() => {
  const s=[...document.querySelectorAll('*')].filter(e=>e.scrollHeight>e.clientHeight+100).sort((a,b)=>b.scrollHeight-a.scrollHeight)[0];
  return s ? { sh: s.scrollHeight, ch: s.clientHeight } : null;
})()`);
console.log('⑤ 滚动容器：', JSON.stringify(box));

// 分段扫描全表
const seen = new Map();
const steps = Math.ceil((box.sh - box.ch) / Math.max(200, box.ch * 0.7));
for (let i = 0; i <= steps; i++) {
  const top = Math.round((box.sh - box.ch) * (1 - i / steps));
  await evalJs(`(() => {
    const s=[...document.querySelectorAll('*')].filter(e=>e.scrollHeight>e.clientHeight+100).sort((a,b)=>b.scrollHeight-a.scrollHeight)[0];
    if (s) { s.scrollTop = ${top}; s.dispatchEvent(new Event('scroll',{bubbles:true})); }
    return 1;
  })()`);
  await sleep(700);
  const found = await evalJs(`[...document.querySelectorAll('[data-biz-card]')].map(c => [c.getAttribute('data-biz-card'), c.getAttribute('data-biz-card-name')])`);
  for (const [k, n] of found) seen.set(`${k}|${n}`, { kind: k, name: n });
}

const byKind = {};
for (const v of seen.values()) (byKind[v.kind] = byKind[v.kind] || []).push(v.name);
console.log(`\n⑥ 全表扫描（${steps + 1} 段）卡片去重统计：共 ${seen.size} 张`);
for (const [k, list] of Object.entries(byKind).sort()) {
  console.log(`   ${k.padEnd(10)} ${String(list.length).padStart(3)} 张   ${list.slice(0, 6).join(' / ')}`);
}

const shot = await send('Page.captureScreenshot', { format: 'png' });
fs.writeFileSync(`${OUT}/local-chat.png`, Buffer.from(shot.data, 'base64'));
console.log('\n截图：', `${OUT}/local-chat.png`);

ws.close(); chrome.kill();
