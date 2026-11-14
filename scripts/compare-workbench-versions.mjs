/**
 * 对比本地 hc-base（:3000）的两条工作台路由：
 *   /chat          → 原版工作台（ChatPage）
 *   /workbench-v5  → v5 工作台
 *
 * 判断依据不看 URL 回显（SPA 都会 200），而是看：
 *   1) 最终 location.pathname 有没有被改（说明被 <Navigate> 重定向）
 *   2) 页面 DOM 挂载了哪些特征节点
 *   3) 会话列表里能看到的对话记录
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const BASE = 'http://127.0.0.1:3000';
const PORT = 9421;
const OUT = 'D:/dev/waimao/.deploy-tmp/shots';
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const chrome = spawn(CHROME, [
  '--headless=new', `--remote-debugging-port=${PORT}`, '--no-sandbox',
  '--disable-gpu', '--window-size=1600,1100',
  '--user-data-dir=D:/dev/waimao/.deploy-tmp/chrome-hc2', 'about:blank',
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
if (!wsUrl) { console.log('Chrome 未就绪'); process.exit(1); }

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
  if (r.exceptionDetails) { console.log('  [EVAL ERR]', r.exceptionDetails.text); return {}; }
  return r.result.value;
};

await send('Page.enable'); await send('Runtime.enable');

// 1) 先用接口登录拿 cookie（比填表单稳）
await send('Page.navigate', { url: `${BASE}/login` });
await sleep(3000);
const login = await evalJs(`(async () => {
  const r = await fetch('/api/auth/login', {
    method:'POST', headers:{'Content-Type':'application/json'},
    body: JSON.stringify({ username:'admin', password:'admin123' }),
  });
  return { status: r.status, body: (await r.text()).slice(0, 120) };
})()`);
console.log('① 登录：', JSON.stringify(login));

for (const path of ['/chat', '/workbench-v5']) {
  await send('Page.navigate', { url: `${BASE}${path}` });
  await sleep(9000);
  const info = await evalJs(`(() => {
    const attrs = [...document.querySelectorAll('main,section,[class]')]
      .flatMap(e => [...e.attributes].map(a => a.name).filter(n => n.startsWith('data-')));
    const uniq = [...new Set(attrs)].filter(n =>
      /workbench|chat|session|conversation|thread|bubble|composer/i.test(n)).slice(0, 12);
    return {
      finalPath: location.pathname,
      loggedIn: !location.pathname.startsWith('/login'),
      uniqDataAttrs: uniq,
      bodyLen: document.body.innerText.length,
      bodyHead: document.body.innerText.replace(/\\s+/g,' ').slice(0, 180),
      conversationItems: [...document.querySelectorAll('[class*="conversation"],[class*="session"],[class*="thread"]')]
        .filter(e => (e.innerText||'').trim().length > 2 && e.children.length < 12)
        .map(e => (e.innerText||'').replace(/\\s+/g,' ').trim().slice(0, 40)).slice(0, 8),
      bubbles: document.querySelectorAll('[data-message-id],[class*="message-bubble"],[class*="MessageBubble"]').length,
    };
  })()`);
  console.log(`\n=== ${path} ===`);
  console.log('  最终路径 :', info.finalPath, info.finalPath === path ? '（未被重定向）' : '（被重定向了）');
  console.log('  data-*   :', JSON.stringify(info.uniqDataAttrs));
  console.log('  气泡数   :', info.bubbles);
  console.log('  会话条目 :', JSON.stringify(info.conversationItems));
  console.log('  正文首段 :', info.bodyHead?.slice(0, 150));

  const shot = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(`${OUT}/hc-${path.replace(/\//g, '')}.png`, Buffer.from(shot.data, 'base64'));
}

console.log(`\n截图：${OUT}/hc-chat.png 与 ${OUT}/hc-workbench-v5.png`);
ws.close(); chrome.kill();
