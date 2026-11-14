/**
 * 从 React fiber 根节点往下走，找到 MessageList 的 props.messages，
 * 统计这些「真正传给渲染层」的消息里有多少带 channel_context。
 * —— 用来区分：是接口没给，还是 store 合并时把卡片丢了。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const HOST = 'waimao.sanshiai.com';
const PORT = 9395;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sess = JSON.parse(fs.readFileSync('D:/dev/waimao/.deploy-tmp/sess-waimaobu.json', 'utf8'));

const chrome = spawn(CHROME, [
  '--headless=new', `--remote-debugging-port=${PORT}`, '--no-sandbox',
  '--disable-gpu', '--window-size=1500,1100',
  '--user-data-dir=D:/dev/waimao/.deploy-tmp/chrome-store', 'about:blank',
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

const res = await evalJs(`(() => {
  // 找到 React 容器
  const rootEl = document.getElementById('root') || document.body.firstElementChild;
  const key = Object.keys(rootEl).find(k => k.startsWith('__reactContainer$'));
  if (!key) return { err: 'no react container', keys: Object.keys(rootEl).slice(0,6) };
  let rootFiber = rootEl[key];
  // 从容器 fiber 找到当前树
  let start = rootFiber.current || rootFiber;
  const out = [];
  const stack = [start];
  let guard = 0;
  while (stack.length && guard < 20000) {
    guard++;
    const f = stack.pop();
    const p = f.memoizedProps;
    if (p && Array.isArray(p.messages) && p.messages.length && p.messages[0] && 'chat_jid' in p.messages[0]) {
      const ms = p.messages;
      const withCtx = ms.filter(m => m && m.channel_context);
      out.push({
        component: (typeof f.type === 'function' && (f.type.name || f.type.displayName)) || String(f.type),
        total: ms.length,
        withCtx: withCtx.length,
        ctxTypes: [...new Set(withCtx.map(m => typeof m.channel_context))],
        sampleCtx: withCtx[0] ? JSON.stringify(withCtx[0].channel_context).slice(0, 120) : null,
      });
    }
    if (f.child) stack.push(f.child);
    if (f.sibling) stack.push(f.sibling);
  }
  return { found: out.length, list: out.slice(0, 6) };
})()`);
console.log('MessageList props.messages:', JSON.stringify(res, null, 1));

ws.close(); chrome.kill();
