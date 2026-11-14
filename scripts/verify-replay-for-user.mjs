/**
 * 以 waimaobu 身份点进「Odoo 验收记录（11-04）」会话，确认 80 条 + 卡片渲染。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const HOST = 'waimao.sanshiai.com';
const PORT = 9375;
const OUT = 'D:/dev/waimao/.deploy-tmp/shots';
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sess = JSON.parse(fs.readFileSync('D:/dev/waimao/.deploy-tmp/sess-waimaobu.json', 'utf8'));

const chrome = spawn(CHROME, [
  '--headless=new', `--remote-debugging-port=${PORT}`, '--no-sandbox',
  '--disable-gpu', '--window-size=1500,1100',
  '--user-data-dir=D:/dev/waimao/.deploy-tmp/chrome-bu2', 'about:blank',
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
await sleep(9000);

// 点侧栏里的回放会话
const clicked = await evalJs(`(() => {
  const el = [...document.querySelectorAll('*')].filter(e => (e.innerText||'').trim() === 'Odoo 验收记录（11-04）' && e.children.length === 0)[0];
  if (!el) return false;
  let t = el;
  for (let i = 0; i < 6 && t; i++) { if (t.tagName === 'BUTTON' || t.getAttribute('role') === 'button') { t.click(); return true; } t = t.parentElement; }
  el.click(); return true;
})()`);
console.log('① 点中回放会话:', clicked);
await sleep(8000);

const out = await evalJs(`(() => {
  const t = document.body.innerText;
  const ts = t.match(/2026-\\d{2}-\\d{2} \\d{2}:\\d{2}:\\d{2}/g) || [];
  const chip = [...document.querySelectorAll('button')].find(e => (e.innerText||'').includes('共 ') && (e.innerText||'').includes('最早'));
  const anchor = [...document.querySelectorAll('span')].find(e => (e.innerText||'').includes('对话开始于'));
  return {
    chip: chip ? chip.innerText.trim() : null,
    anchor: anchor ? anchor.innerText.trim() : null,
    tsCount: ts.length,
    earliest: ts[ts.length - 1] || ts[0],
    cards: [...document.querySelectorAll('[class*="border"]')].filter(e => /查看详情|待确认|已创建|已下单|已入库|已完工/.test(e.innerText||'')).length,
    hasCardWord: /查看详情/.test(t),
    bodyHead: t.replace(/\\n{2,}/g, '\\n').slice(0, 400),
  };
})()`);

console.log('② 消息请求:', reqs.filter(u => u.includes('agent')));
console.log('③ 顶部胶囊:', out.chip);
console.log('④ 行内锚点:', out.anchor);
console.log('⑤ 时间戳数:', out.tsCount, '| 最早:', out.earliest);
console.log('⑥ 有卡片按钮:', out.hasCardWord, '| 卡片块数:', out.cards);
console.log('\n--- 页面文本 ---\n' + out.bodyHead);

const shot = await send('Page.captureScreenshot', { format: 'png' });
fs.writeFileSync(`${OUT}/waimaobu-replay.png`, Buffer.from(shot.data, 'base64'));
console.log('\n截图:', `${OUT}/waimaobu-replay.png`);
ws.close(); chrome.kill();
