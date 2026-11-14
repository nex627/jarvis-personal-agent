/**
 * 精确统计：React 树里到底有没有 MessageBubble（props.message）和 BizCardView（props.entry）。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const HOST = 'waimao.sanshiai.com';
const PORT = 9397;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sess = JSON.parse(fs.readFileSync('D:/dev/waimao/.deploy-tmp/sess-waimaobu.json', 'utf8'));

const chrome = spawn(CHROME, [
  '--headless=new', `--remote-debugging-port=${PORT}`, '--no-sandbox',
  '--disable-gpu', '--window-size=1500,1100',
  '--user-data-dir=D:/dev/waimao/.deploy-tmp/chrome-fiber2', 'about:blank',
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
const seen = new Map();
for (let i = 0; i < 14; i++) {
  const found = await evalJs(`(() => {
    const cs = [...document.querySelectorAll('[data-biz-card]')];
    return cs.map(c => [c.getAttribute('data-biz-card'), c.getAttribute('data-biz-card-name')]);
  })()`);
  for (const [k, n] of found) seen.set(n, k);
  const pos = await evalJs(`(() => {
    const s=[...document.querySelectorAll('*')].filter(e=>e.scrollHeight>e.clientHeight+100).sort((a,b)=>b.scrollHeight-a.scrollHeight)[0];
    if(!s) return {top:0,sh:0,ch:0};
    s.scrollTop = Math.max(0, s.scrollTop - Math.floor(s.clientHeight*0.75));
    return {top:s.scrollTop, sh:s.scrollHeight, ch:s.clientHeight};
  })()`);
  await sleep(1400);
  if (pos.top === 0 && i > 1) break;
}
console.log('\n=== 滚动累计出现过的卡片（去重）===');
console.log('总数:', seen.size);
const byKind = {};
for (const [n, k] of seen) { (byKind[k] = byKind[k] || []).push(n); }
for (const [k, list] of Object.entries(byKind)) console.log(`  ${k}: ${list.length} 张  ${list.slice(0,6).join(', ')}`);

const res = await evalJs(`(() => {
  const rootEl = document.getElementById('root') || document.body.firstElementChild;
  const key = Object.keys(rootEl).find(k => k.startsWith('__reactContainer$'));
  const rootFiber = rootEl[key];
  const start = rootFiber.current || rootFiber;
  const bubbles = [];
  const cardViews = [];
  const listComps = [];
  const stack = [start];
  let guard = 0;
  while (stack.length && guard < 40000) {
    guard++;
    const f = stack.pop();
    const p = f.memoizedProps;
    if (p && p.message && typeof p.message === 'object' && 'chat_jid' in p.message) {
      const c = p.message.channel_context;
      const nm = typeof f.type === 'function' ? (f.type.name || f.type.displayName || 'anon') : String(f.type);
      bubbles.push({ comp: nm, me: p.message.is_from_me, ctx: !!c,
                     cards: c && c.bizCard && Array.isArray(c.bizCard.cards) ? c.bizCard.cards.length : 0 });
    }
    if (p && p.entry && typeof p.entry === 'object') {
      cardViews.push({ tool: p.entry.tool, kind: p.entry.data && p.entry.data.kind, name: p.entry.data && p.entry.data.name });
    }
    if (p && Array.isArray(p.cards)) listComps.push(p.cards.length);
    if (f.child) stack.push(f.child);
    if (f.sibling) stack.push(f.sibling);
  }
  return {
    bubbleComps: [...new Set(bubbles.map(b=>b.comp))],
    bubbleCount: bubbles.length,
    bubblesWithCtx: bubbles.filter(b => b.ctx).length,
    bubblesWithCards: bubbles.filter(b => b.cards > 0).length,
    cardViewCount: cardViews.length,
    cardSamples: cardViews.slice(0, 5),
    cardsPropLens: listComps.slice(0, 5),
    domCards: document.querySelectorAll('[data-biz-card]').length,
  };
})()`);
console.log(JSON.stringify(res, null, 1));

ws.close(); chrome.kill();
