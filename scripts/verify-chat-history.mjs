/**
 * 验收前端修复：首屏请求是否 200 条、顶部锚点胶囊是否出现、滚到顶是否显示"对话开始于"。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const HOST = 'waimao.sanshiai.com';
const PORT = 9371;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sess = JSON.parse(fs.readFileSync('D:/dev/waimao/.deploy-tmp/sess.json', 'utf8'));

const chrome = spawn(CHROME, [
  '--headless=new', `--remote-debugging-port=${PORT}`, '--no-sandbox',
  '--disable-gpu', '--window-size=1500,1000',
  '--user-data-dir=D:/dev/waimao/.deploy-tmp/chrome-verify', 'about:blank',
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
const msgReqs = [];
ws.addEventListener('message', (ev) => {
  const m = JSON.parse(ev.data);
  if (m.method === 'Network.requestWillBeSent') {
    const u = m.params.request.url;
    if (u.includes('/messages?')) msgReqs.push(u.replace(`https://${HOST}`, ''));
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

await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
await send('Page.navigate', { url: `https://${HOST}/` });
await sleep(2000);
for (const domain of [`.${HOST}`, HOST]) {
  await send('Network.setCookie', { name: sess.name, value: sess.value, domain, path: '/', secure: true, httpOnly: true });
}
await send('Page.navigate', { url: `https://${HOST}/chat` });
await sleep(10000);

console.log('① 消息请求:', msgReqs);

const chip = await evalJs(`(() => {
  const b = [...document.querySelectorAll('button')].find(e => (e.innerText||'').includes('共 ') && (e.innerText||'').includes('最早'));
  if (!b) return null;
  const r = b.getBoundingClientRect();
  return { text: b.innerText.trim(), top: Math.round(r.top), visible: r.top > 0 && r.bottom < innerHeight };
})()`);
console.log('② 顶部锚点胶囊:', chip);

// 点它，看看会不会跳到最早
if (chip) {
  await evalJs(`(() => {
    const b = [...document.querySelectorAll('button')].find(e => (e.innerText||'').includes('共 ') && (e.innerText||'').includes('最早'));
    b && b.click(); return true;
  })()`);
  await sleep(2500);
}

const inline = await evalJs(`(() => {
  const s = [...document.querySelectorAll('span')].find(e => (e.innerText||'').includes('对话开始于'));
  const t = document.body.innerText;
  const m = t.match(/2026-\\d{2}-\\d{2} \\d{2}:\\d{2}:\\d{2}/g) || [];
  return { anchor: s ? s.innerText.trim() : null, earliestTsOnPage: m[0] || null, tsCount: m.length };
})()`);
console.log('③ 顶部行内锚点:', inline);

ws.close(); chrome.kill();
