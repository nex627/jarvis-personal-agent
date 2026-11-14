/**
 * 对照实验：同样浏览器、同样前端，分别打开
 *   ① waimaoadmin 的 web:main（原始记录）
 *   ② waimaobu 的回放会话（复制的记录）
 * 数 [data-biz-card] 的数量。用来区分"数据问题"还是"渲染问题"。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const HOST = 'waimao.sanshiai.com';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function openAs(sessFile, port, clickName) {
  const sess = JSON.parse(fs.readFileSync(sessFile, 'utf8'));
  const chrome = spawn(CHROME, [
    '--headless=new', `--remote-debugging-port=${port}`, '--no-sandbox',
    '--disable-gpu', '--window-size=1500,1100',
    `--user-data-dir=D:/dev/waimao/.deploy-tmp/chrome-cmp-${port}`, 'about:blank',
  ], { stdio: 'ignore' });

  let wsUrl = null;
  for (let i = 0; i < 40; i += 1) {
    await sleep(500);
    try {
      const l = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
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

  if (clickName) {
    await evalJs(`(() => {
      const el = [...document.querySelectorAll('*')].filter(e => (e.innerText||'').trim() === ${JSON.stringify(clickName)} && e.children.length === 0)[0];
      if (!el) return false;
      let t = el;
      for (let i = 0; i < 6 && t; i++) { if (t.tagName === 'BUTTON' || t.getAttribute('role') === 'button') { t.click(); return true; } t = t.parentElement; }
      el.click(); return true;
    })()`);
    await sleep(8000);
  }

  const count = await evalJs(`(() => {
    const cards = [...document.querySelectorAll('[data-biz-card]')];
    return { n: cards.length, kinds: [...new Set(cards.map(c=>c.getAttribute('data-biz-card')))],
             pending: cards.filter(c=>c.getAttribute('data-biz-card-pending')==='1').length };
  })()`);

  // 滚一遍全表，累计出现过的卡片（虚拟列表需要滚动才渲染）
  let maxSeen = 0;
  for (let i = 0; i < 10; i++) {
    const r = await evalJs(`(() => {
      const s = [...document.querySelectorAll('*')].filter(e => e.scrollHeight > e.clientHeight + 100).sort((a,b)=>b.scrollHeight-a.scrollHeight)[0];
      if (!s) return { scrollTop: 0, sh: 0 };
      s.scrollTop = Math.max(0, s.scrollTop - Math.floor(s.clientHeight * 0.8));
      s.dispatchEvent(new Event('scroll', {bubbles:true}));
      return { scrollTop: s.scrollTop, sh: s.scrollHeight, cards: document.querySelectorAll('[data-biz-card]').length };
    })()`);
    await sleep(1500);
    maxSeen = Math.max(maxSeen, r.cards || 0);
    if (r.scrollTop === 0 && i > 2) break;
  }

  ws.close(); chrome.kill();
  return { firstView: count, maxSeenWhileScrolling: maxSeen };
}

const r1 = await openAs('D:/dev/waimao/.deploy-tmp/sess.json', 9390, null);
console.log('① waimaoadmin / web:main  →', JSON.stringify(r1));

const r2 = await openAs('D:/dev/waimao/.deploy-tmp/sess-waimaobu.json', 9391, 'Odoo 验收记录（11-04）');
console.log('② waimaobu / 回放会话    →', JSON.stringify(r2));
