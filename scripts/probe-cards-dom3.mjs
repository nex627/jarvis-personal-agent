/**
 * 从 React fiber 里读真实 props，确认 MessageBubble 到底收到了什么。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const HOST = 'waimao.sanshiai.com';
const PORT = 9381;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sess = JSON.parse(fs.readFileSync('D:/dev/waimao/.deploy-tmp/sess-waimaobu.json', 'utf8'));

const chrome = spawn(CHROME, [
  '--headless=new', `--remote-debugging-port=${PORT}`, '--no-sandbox',
  '--disable-gpu', '--window-size=1500,1100',
  '--user-data-dir=D:/dev/waimao/.deploy-tmp/chrome-fiber', 'about:blank',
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

// 1) 页面上下文的 API 返回值
const api = await evalJs(`(async () => {
  const H='web:home-14274396-ec35-4809-b2c7-64ea9ddf137d';
  const A='57dcd3cf-f81f-4fb2-a777-fd6d5cb0adb9';
  const r = await fetch('/api/groups/' + encodeURIComponent(H) + '/messages?limit=200&agentId=' + A, { credentials:'include' });
  const j = await r.json();
  const ms = j.messages || [];
  const withCtx = ms.filter(m => m.channel_context);
  return { total: ms.length, withCtx: withCtx.length,
           sample: withCtx[0] ? JSON.stringify(withCtx[0].channel_context).slice(0,200) : null,
           sampleIsFromMe: withCtx[0] ? withCtx[0].is_from_me : null };
})()`);
console.log('① 页面内 API:', JSON.stringify(api, null, 1));

// 2) 从 React fiber 里找 MessageBubble 的 props
const fiber = await evalJs(`(() => {
  const root = document.querySelector('[data-chat-transcript]') || document.body;
  const found = [];
  const seen = new Set();
  const walk = (el, depth) => {
    if (!el || depth > 60 || seen.has(el)) return;
    seen.add(el);
    const k = Object.keys(el).find(k => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'));
    if (k) {
      let f = el[k];
      let hops = 0;
      while (f && hops < 30) {
        const p = f.memoizedProps;
        if (p && p.message && typeof p.message === 'object' && 'chat_jid' in p.message) {
          found.push({
            is_from_me: p.message.is_from_me,
            hasCtx: !!p.message.channel_context,
            ctxType: typeof p.message.channel_context,
            cards: p.message.channel_context?.bizCard?.cards?.length ?? null,
            content: String(p.message.content||'').slice(0,30),
          });
          break;
        }
        f = f.return; hops++;
      }
    }
    for (const c of el.children || []) walk(c, depth+1);
  };
  walk(root, 0);
  return { count: found.length, samples: found.slice(0, 6) };
})()`);
console.log('\n② React fiber 里的消息 props:', JSON.stringify(fiber, null, 1));


const bubble = await evalJs(`(() => {
  const all = [...document.querySelectorAll('*')];
  const hits = all.filter(e => (e.innerText||'').includes('欧洲区共命中') && e.children.length === 0);
  const hit = hits[hits.length-1];
  if (!hit) return { found:false, count: 0 };
  let node = hit;
  for (let i=0;i<8 && node && node.parentElement;i++) node = node.parentElement;
  const html = node ? node.outerHTML : '';
  return {
    found: true,
    ancestorsCls: (()=>{let n=hit,c=[];for(let i=0;i<8&&n;i++){c.push((n.className||'').toString().slice(0,40));n=n.parentElement;}return c;})(),
    htmlLen: html.length,
    hasCardsAttr: html.includes('data-biz-card'),
    detailCount: (html.match(/查看详情/g)||[]).length,
    tail: html.replace(/\s+/g,' ').slice(-700),
  };
})()`);
console.log('\n③ 最后一条 AI 气泡:', JSON.stringify(bubble, null, 1));

ws.close(); chrome.kill();
