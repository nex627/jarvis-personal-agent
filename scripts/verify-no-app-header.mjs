/**
 * 验收：所有页面是否已经没有全局顶部条（`Sanshi AI / xxx + 日期`）。
 * 逐页检查 .nb-app-header 是否存在，并记录页面顶部起点的 y 坐标。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const BASE = 'http://127.0.0.1:3100';
const PORT = 9460;
const OUT = 'D:/dev/waimao/.deploy-tmp/shots';
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sess = JSON.parse(fs.readFileSync('D:/dev/waimao/.deploy-tmp/local-cookie.json', 'utf8'));

const ROUTES = [
  '/chat',
  '/dashboard',
  '/crm',
  '/orders',
  '/erp',
  '/finance',
  '/automation',
  '/knowledge',
  '/todo-center',
  '/chat-classic',
];

const chrome = spawn(CHROME, [
  '--headless=new', `--remote-debugging-port=${PORT}`, '--no-sandbox',
  '--disable-gpu', '--window-size=1600,1000',
  '--user-data-dir=D:/dev/waimao/.deploy-tmp/chrome-noheader', 'about:blank',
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
  if (r.exceptionDetails) { console.log('  [EVAL ERR]', r.exceptionDetails.text); return {}; }
  return r.result.value;
};

await send('Page.enable'); await send('Runtime.enable');
await send('Page.navigate', { url: `${BASE}/` });
await sleep(2500);
await send('Network.setCookie', { name: sess.name, value: sess.value, domain: '127.0.0.1', path: '/', httpOnly: true });

console.log('页面\t\t顶部条\t面包屑文字\t内容起点Y\t侧栏导航项');
console.log('─'.repeat(84));

let fail = 0;
for (const route of ROUTES) {
  await send('Page.navigate', { url: `${BASE}${route}` });
  await sleep(6000);
  const r = await evalJs(`(() => {
    const header = document.querySelector('.nb-app-header');
    const main = document.querySelector('[data-app-scroll-root]');
    const firstContent = main?.firstElementChild;
    return {
      hasHeader: !!header,
      headerText: header ? header.innerText.replace(/\\s+/g,' ').slice(0, 45) : '',
      mainTop: main ? Math.round(main.getBoundingClientRect().top) : null,
      contentTop: firstContent ? Math.round(firstContent.getBoundingClientRect().top) : null,
      navLinks: document.querySelectorAll('.neo-nav-link').length,
      hasWorkbenchHeader: !!document.querySelector('[data-workbench-header]'),
      bodyHead: document.body.innerText.replace(/\\s+/g,' ').slice(0, 60),
    };
  })()`);
  const bad = r.hasHeader;
  if (bad) fail += 1;
  console.log(
    `${route.padEnd(16)} ${bad ? '有 ✗' : '无 ✔'} \t${(r.headerText || '—').padEnd(24)} ${String(r.contentTop).padStart(6)} \t${r.navLinks}${r.hasWorkbenchHeader ? ' +WorkspaceHeader' : ''}`,
  );
}

console.log('─'.repeat(84));
console.log(fail === 0 ? `✔ 全部 ${ROUTES.length} 个页面均无全局顶部条` : `✗ ${fail} 个页面仍有顶部条`);

// 截图两个代表页面
for (const route of ['/dashboard', '/chat']) {
  await send('Page.navigate', { url: `${BASE}${route}` });
  await sleep(6500);
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(`${OUT}/noheader${route.replace(/\//g, '-')}.png`, Buffer.from(shot.data, 'base64'));
}
console.log('\n截图:', `${OUT}/noheader-dashboard.png`);

ws.close(); chrome.kill();
