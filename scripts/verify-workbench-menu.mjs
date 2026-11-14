import { spawn } from 'node:child_process';
import fs from 'node:fs';
const CHROME = 'C://Program Files\\Google\\Chrome\\Application\\chrome.exe';
const BASE = 'http://127.0.0.1:3100';
const PORT = 9452;
const OUT = 'D:/dev/waimao/.deploy-tmp/shots';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sess = JSON.parse(fs.readFileSync('D:/dev/waimao/.deploy-tmp/local-cookie.json', 'utf8'));
const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${PORT}`, '--no-sandbox', '--disable-gpu', '--window-size=1600,1000', '--user-data-dir=D:/dev/waimao/.deploy-tmp/chrome-vwm', 'about:blank'], { stdio: 'ignore' });
let wsUrl = null;
for (let i = 0; i < 40; i++) { await sleep(500); try { const l = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json(); const p = l.find(t => t.type === 'page'); if (p?.webSocketDebuggerUrl) { wsUrl = p.webSocketDebuggerUrl; break; } } catch {} }
const ws = new WebSocket(wsUrl); let id = 0; const pending = new Map();
ws.addEventListener('message', e => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result); } });
await new Promise(r => ws.addEventListener('open', r));
const send = (m, p = {}) => new Promise((res, rej) => { const mid = ++id; pending.set(mid, { resolve: res, reject: rej }); ws.send(JSON.stringify({ id: mid, method: m, params: p })); });
const ev = async (e) => { const r = await send('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) { console.log('ERR', r.exceptionDetails.text); return {}; } return r.result.value; };
const realClick = async (sel, textMatch) => {
  const box = await ev(`(() => {
    const list = [...document.querySelectorAll(${JSON.stringify(sel)})];
    const el = ${textMatch ? `list.find(e => (e.innerText||'').includes(${JSON.stringify(textMatch)}))` : 'list[0]'};
    if (!el) return null;
    const r = el.getBoundingClientRect();
    if (r.width === 0) return null;
    return { x: r.x + r.width/2, y: r.y + r.height/2 };
  })()`);
  if (!box) return false;
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y });
  await sleep(200);
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x, y: box.y, button: 'left', clickCount: 1 });
  return true;
};
await send('Page.enable'); await send('Runtime.enable');
await send('Page.navigate', { url: `${BASE}/` }); await sleep(2500);
await send('Network.setCookie', { name: sess.name, value: sess.value, domain: '127.0.0.1', path: '/', httpOnly: true });
await send('Page.navigate', { url: `${BASE}/chat` }); await sleep(10000);

// 主对话菜单（第 1 个按钮对应主对话？取 key 不含 #agent: 的行）
const mainBtn = await ev(`(() => {
  const rows = [...document.querySelectorAll('[data-flat-conversation]')];
  const main = rows.find(r => !r.getAttribute('data-flat-conversation').includes('#agent:'));
  const b = main?.querySelector('[data-conversation-menu-btn]');
  if (!b) return null;
  const r = b.getBoundingClientRect();
  return { x: r.x + r.width/2, y: r.y + r.height/2 };
})()`);
if (mainBtn) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: mainBtn.x, y: mainBtn.y });
  await sleep(200);
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: mainBtn.x, y: mainBtn.y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: mainBtn.x, y: mainBtn.y, button: 'left', clickCount: 1 });
  await sleep(1800);
}
const mainMenu = await ev(`[...document.querySelectorAll('[role="menuitem"]')].map(e => (e.innerText||'').replace(/\\s+/g,' ').trim())`);
console.log('=== 主对话菜单 ===');
console.log('  ', JSON.stringify(mainMenu));

// 点「置顶」
const order0 = await ev(`[...document.querySelectorAll('[data-flat-conversation]')].map(e => e.getAttribute('data-flat-conversation').slice(-22))`);
const pinClicked = await realClick('[role="menuitem"]', '置顶');
await sleep(3000);
const order1 = await ev(`[...document.querySelectorAll('[data-flat-conversation]')].map(e => e.getAttribute('data-flat-conversation').slice(-22))`);
console.log('\n=== 置顶（主对话）===');
console.log('  点中:', pinClicked);
console.log('  前:', JSON.stringify(order0));
console.log('  后:', JSON.stringify(order1));
console.log('  localStorage:', await ev(`localStorage.getItem('hc-flat-pinned')`));

// 子会话菜单 + 置顶
await sleep(1500);
const subBtn = await ev(`(() => {
  const rows = [...document.querySelectorAll('[data-flat-conversation]')];
  const sub = rows.find(r => r.getAttribute('data-flat-conversation').includes('#agent:'));
  const b = sub?.querySelector('[data-conversation-menu-btn]');
  if (!b) return null;
  const r = b.getBoundingClientRect();
  return { x: r.x + r.width/2, y: r.y + r.height/2 };
})()`);
if (subBtn) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: subBtn.x, y: subBtn.y });
  await sleep(200);
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: subBtn.x, y: subBtn.y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: subBtn.x, y: subBtn.y, button: 'left', clickCount: 1 });
  await sleep(1800);
}
const subMenu = await ev(`[...document.querySelectorAll('[role="menuitem"]')].map(e => (e.innerText||'').replace(/\\s+/g,' ').trim())`);
console.log('\n=== 子会话菜单 ===');
console.log('  ', JSON.stringify(subMenu));
const subPin = await realClick('[role="menuitem"]', '置顶');
await sleep(2500);
console.log('  点子会话置顶:', subPin, '| localStorage:', await ev(`localStorage.getItem('hc-flat-pinned')`));
const shot = await send('Page.captureScreenshot', { format: 'png' });
fs.writeFileSync(`${OUT}/r2-menu.png`, Buffer.from(shot.data, 'base64'));
console.log('\n截图:', `${OUT}/r2-menu.png`);
ws.close(); chrome.kill();
