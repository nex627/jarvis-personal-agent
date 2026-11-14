/**
 * 验收 P1：/chat 是否变成 v5 式扁平列表。
 * 判据不看后端、不看截图，只数 DOM 里的 [data-flat-conversation]。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const BASE = 'http://127.0.0.1:3100';
const PORT = 9430;
const OUT = 'D:/dev/waimao/.deploy-tmp/shots';
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sess = JSON.parse(fs.readFileSync('D:/dev/waimao/.deploy-tmp/local-cookie.json', 'utf8'));

const chrome = spawn(CHROME, [
  '--headless=new', `--remote-debugging-port=${PORT}`, '--no-sandbox',
  '--disable-gpu', '--window-size=1600,1100',
  '--user-data-dir=D:/dev/waimao/.deploy-tmp/chrome-p1', 'about:blank',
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
let id = 0; const pending = new Map(); const errs = [];
ws.addEventListener('message', (ev) => {
  const m = JSON.parse(ev.data);
  if (m.method === 'Runtime.exceptionThrown') {
    errs.push((m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text || '').slice(0, 200));
  }
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
    errs.push((m.params.args || []).map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 200));
  }
  if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result); }
});
await new Promise((r) => ws.addEventListener('open', r));
const send = (method, params = {}) => new Promise((resolve, reject) => { const mid = ++id; pending.set(mid, { resolve, reject }); ws.send(JSON.stringify({ id: mid, method, params })); });
const evalJs = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) { console.log('  [EVAL ERR]', r.exceptionDetails.text); return {}; }
  return r.result.value;
};

await send('Page.enable'); await send('Runtime.enable');
await send('Page.navigate', { url: `${BASE}/` });
await sleep(2500);
await send('Network.setCookie', { name: sess.name, value: sess.value, domain: '127.0.0.1', path: '/', httpOnly: true });
await send('Page.navigate', { url: `${BASE}/chat` });
await sleep(10000);

const info = await evalJs(`(() => {
  const rows = [...document.querySelectorAll('[data-flat-conversation]')];
  const read = (r) => {
    const t = (r.innerText || '').split('\\n').map(s => s.trim()).filter(Boolean);
    return { title: t[0] || '', preview: (t[1] || '').slice(0, 40), meta: (t[2] || '').slice(0, 40) };
  };
  return {
    path: location.pathname,
    rowCount: rows.length,
    rows: rows.slice(0, 12).map(read),
    hasWorkbenchAttr: !!document.querySelector('[data-workbench-flat]'),
    todoBar: (() => { const el = [...document.querySelectorAll('button')].find(b => (b.innerText||'').includes('待办') && (b.innerText||'').includes('审批')); return el ? el.innerText.replace(/\\s+/g,' ').slice(0,50) : null; })(),
    emptyHint: document.body.innerText.includes('选一个会话开始'),
  };
})()`);

console.log('① 路径:', info.path);
console.log('② 工作台容器:', info.hasWorkbenchAttr);
console.log('③ 扁平会话行数:', info.rowCount);
for (const r of info.rows || []) console.log(`   · ${r.title}  |  ${r.preview}  |  ${r.meta}`);
console.log('④ 待办条:', info.todoBar);
console.log('⑤ 空态提示:', info.emptyHint);
if (errs.length) console.log('\n[控制台错误]', errs.slice(0, 5));

// 点第一条，看能否进对话
const clicked = await evalJs(`(() => {
  const r = document.querySelector('[data-flat-conversation]');
  if (!r) return null;
  r.click();
  return r.getAttribute('data-flat-conversation');
})()`);
await sleep(7000);
const after = await evalJs(`(() => ({
  path: location.pathname + location.search,
  bubbles: document.querySelectorAll('[data-message-id],[data-biz-card],[data-chat-ai-card]').length,
  cards: document.querySelectorAll('[data-biz-card]').length,
  title: (document.querySelector('h1,h2')?.innerText || '').slice(0, 40),
}))()`);
console.log('\n⑥ 点第一条 →', clicked);
console.log('   落地:', after.path, '| 气泡/卡片节点:', after.bubbles, '| 富卡片:', after.cards);

const shot = await send('Page.captureScreenshot', { format: 'png' });
fs.writeFileSync(`${OUT}/p1-flat-list.png`, Buffer.from(shot.data, 'base64'));
console.log('截图:', `${OUT}/p1-flat-list.png`);

ws.close(); chrome.kill();
