/**
 * 以 waimaobu 身份打开 /chat，看真实渲染：侧栏几项、首屏几条、有没有锚点。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const HOST = 'waimao.sanshiai.com';
const PORT = 9372;
const OUT = 'D:/dev/waimao/.deploy-tmp/shots';
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sess = JSON.parse(fs.readFileSync('D:/dev/waimao/.deploy-tmp/sess-waimaobu.json', 'utf8'));

const chrome = spawn(CHROME, [
  '--headless=new', `--remote-debugging-port=${PORT}`, '--no-sandbox',
  '--disable-gpu', '--window-size=1500,1000',
  '--user-data-dir=D:/dev/waimao/.deploy-tmp/chrome-bu', 'about:blank',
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
let id = 0; const pending = new Map(); const reqs = [];
ws.addEventListener('message', (ev) => {
  const m = JSON.parse(ev.data);
  if (m.method === 'Network.requestWillBeSent') {
    const u = m.params.request.url;
    if (u.includes('/messages?')) reqs.push(u.replace(`https://${HOST}`, ''));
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
await sleep(11000);

const out = await evalJs(`(() => {
  const VH = innerHeight;
  const inView = (e) => { const r = e.getBoundingClientRect(); return r.bottom > 0 && r.top < VH && r.height > 0; };
  const tsRows = [...document.querySelectorAll('*')].filter(e => /2026-\\d\\d-\\d\\d \\d\\d:\\d\\d:\\d\\d/.test(e.innerText||'') && e.children.length === 0);
  const chip = [...document.querySelectorAll('button')].find(e => (e.innerText||'').includes('共 ') && (e.innerText||'').includes('最早'));
  const anchor = [...document.querySelectorAll('span')].find(e => (e.innerText||'').includes('对话开始于'));
  // 侧栏会话项：找 home 类的项
  const side = [...document.querySelectorAll('button, a, [role=button], li, div')]
    .filter(e => { const r = e.getBoundingClientRect(); return r.left < 300 && r.width > 80 && r.height > 24 && r.top > 60 && r.top < VH; })
    .map(e => (e.innerText||'').replace(/\\s+/g,' ').trim())
    .filter(t => t && t.length < 40);
  return {
    chip: chip ? chip.innerText.trim() : null,
    anchor: anchor ? anchor.innerText.trim() : null,
    tsRows: tsRows.length,
    visible: tsRows.filter(inView).map(e => (e.innerText||'').trim()),
    sidebar: [...new Set(side)].slice(0, 18),
    bodyHead: document.body.innerText.replace(/\\n{2,}/g,'\\n').slice(0, 500),
  };
})()`);

console.log('① 消息请求:', reqs);
console.log('② 顶部胶囊:', out.chip);
console.log('③ 行内锚点:', out.anchor);
console.log('④ DOM 消息行:', out.tsRows, '| 视口内可见:', out.visible.length);
console.log('   可见:', out.visible);
console.log('⑤ 侧栏项:');
for (const s of out.sidebar) console.log('   ·', s);
console.log('\n--- 页面文本 ---\n' + out.bodyHead);

const shot = await send('Page.captureScreenshot', { format: 'png' });
fs.writeFileSync(`${OUT}/waimaobu-chat.png`, Buffer.from(shot.data, 'base64'));
console.log('\n截图:', `${OUT}/waimaobu-chat.png`);

ws.close(); chrome.kill();
