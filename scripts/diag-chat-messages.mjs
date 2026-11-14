/**
 * 第二层诊断：消息列表到底渲染了几条、接口返回几条、往上滚能不能翻到更早。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const HOST = 'waimao.sanshiai.com';
const PORT = 9367;
const OUT = 'D:/dev/waimao/.deploy-tmp/shots';
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sess = JSON.parse(fs.readFileSync('D:/dev/waimao/.deploy-tmp/sess.json', 'utf8'));

const chrome = spawn(CHROME, [
  '--headless=new', `--remote-debugging-port=${PORT}`, '--no-sandbox',
  '--disable-gpu', '--window-size=1500,1100',
  '--user-data-dir=D:/dev/waimao/.deploy-tmp/chrome-diag2', 'about:blank',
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

// ① 接口层：直接问一次
const api = await evalJs(`(async () => {
  const r = await fetch('/api/groups/web%3Amain/messages?limit=50', { credentials: 'include' });
  const j = await r.json();
  const ms = j.messages || j.items || [];
  return { status: r.status, keys: Object.keys(j), count: ms.length,
    total: j.total ?? null, hasMore: j.hasMore ?? null, nextBefore: j.nextBefore ?? null,
    first: ms[0] && { id: ms[0].id || ms[0].messageId, seq: ms[0].sequence, ts: ms[0].timestamp, me: ms[0].is_from_me, len: (ms[0].content||'').length },
    last: ms[ms.length-1] && { id: ms[ms.length-1].id || ms[ms.length-1].messageId, seq: ms[ms.length-1].sequence, ts: ms[ms.length-1].timestamp, me: ms[ms.length-1].is_from_me },
    tsList: ms.slice(0,3).map(m => m.timestamp), tsTail: ms.slice(-3).map(m => m.timestamp) };
})()`);
console.log('===== /api/groups/web:main/messages?limit=50 =====');
console.log(JSON.stringify(api, null, 1));

// ② DOM 层：找出"上下文已清除"所在容器，数它的兄弟节点
const dom = await evalJs(`(() => {
  const all = [...document.querySelectorAll('*')];
  const hit = all.find(e => (e.textContent||'').includes('上下文已清除') && e.children.length === 0);
  if (!hit) return { found: false };
  // 往上找 8 层，记录每层的子节点数
  let cur = hit, chain = [];
  for (let i = 0; i < 8 && cur; i++) {
    chain.push({ tag: cur.tagName, cls: (cur.className||'').toString().slice(0,60), children: cur.children.length });
    cur = cur.parentElement;
  }
  // 找到子节点数 > 5 的那层当作消息容器
  const container = (() => {
    let c = hit.parentElement;
    for (let i = 0; i < 8 && c; i++) { if (c.children.length >= 4) return c; c = c.parentElement; }
    return null;
  })();
  const texts = container ? [...container.children].map(e => (e.innerText||'').replace(/\\s+/g,' ').slice(0,50)) : [];
  return { found: true, chain, containerChildren: container ? container.children.length : 0, texts };
})()`);
console.log('\n===== DOM 结构 =====');
console.log(JSON.stringify(dom, null, 1));

// ③ 往上滚，看会不会加载更多
const scrollInfo = await evalJs(`(async () => {
  const scrollers = [...document.querySelectorAll('*')].filter(e => e.scrollHeight > e.clientHeight + 100 && getComputedStyle(e).overflowY !== 'visible');
  const s = scrollers.sort((a,b) => b.scrollHeight - a.scrollHeight)[0];
  if (!s) return { none: true };
  const before = { sh: s.scrollHeight, st: s.scrollTop, ch: s.clientHeight };
  s.scrollTop = 0;
  await new Promise(r => setTimeout(r, 3500));
  return { before, after: { sh: s.scrollHeight, st: s.scrollTop }, cls: (s.className||'').toString().slice(0,60) };
})()`);
console.log('\n===== 滚动加载 =====');
console.log(JSON.stringify(scrollInfo, null, 1));

const shot = await send('Page.captureScreenshot', { format: 'png' });
fs.writeFileSync(`${OUT}/chat-diag-top.png`, Buffer.from(shot.data, 'base64'));
console.log('\n截图:', `${OUT}/chat-diag-top.png`);

ws.close(); chrome.kill();
