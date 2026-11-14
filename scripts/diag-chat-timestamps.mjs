/**
 * 第四层诊断：滚到顶后，把页面上所有时间戳抓出来，直接看"能看到的对话从哪天开始"。
 * 这是最不容易被 DOM 结构变化骗到的判断方式。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const HOST = 'waimao.sanshiai.com';
const PORT = 9369;
const OUT = 'D:/dev/waimao/.deploy-tmp/shots';
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sess = JSON.parse(fs.readFileSync('D:/dev/waimao/.deploy-tmp/sess.json', 'utf8'));

const chrome = spawn(CHROME, [
  '--headless=new', `--remote-debugging-port=${PORT}`, '--no-sandbox',
  '--disable-gpu', '--window-size=1500,1400',
  '--user-data-dir=D:/dev/waimao/.deploy-tmp/chrome-diag4', 'about:blank',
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

const grab = `(() => {
  const t = document.body.innerText;
  const m = t.match(/2026-\\d{2}-\\d{2} \\d{2}:\\d{2}:\\d{2}/g) || [];
  return { count: m.length, first: m[0], last: m[m.length-1], uniq: [...new Set(m)].length };
})()`;
console.log('滚动前:', JSON.stringify(await evalJs(grab)));

for (let i = 0; i < 6; i++) {
  await evalJs(`(() => {
    const s = [...document.querySelectorAll('*')].filter(e => e.scrollHeight > e.clientHeight + 100).sort((a,b)=>b.scrollHeight-a.scrollHeight)[0];
    if (s) { s.scrollTop = 0; s.dispatchEvent(new Event('scroll', {bubbles:true})); }
    return true;
  })()`);
  await sleep(2800);
  console.log(`上滚 ${i+1}:`, JSON.stringify(await evalJs(grab)));
}

// 页面顶部 1200 字，看最上面到底是什么
const head = await evalJs(`document.body.innerText.replace(/\\n{2,}/g,'\\n').slice(0, 1200)`);
console.log('\n--- 滚到顶后页面文本开头 ---\n' + head);

const shot = await send('Page.captureScreenshot', { format: 'png' });
fs.writeFileSync(`${OUT}/chat-top-final.png`, Buffer.from(shot.data, 'base64'));
console.log('\n截图:', `${OUT}/chat-top-final.png`);
ws.close(); chrome.kill();
