/**
 * 验收：所有页面左侧栏完全一致（无「工作区」pill），且侧栏已收窄。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const BASE = 'http://127.0.0.1:3100';
const PORT = 9470;
const OUT = 'D:/dev/waimao/.deploy-tmp/shots';
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sess = JSON.parse(fs.readFileSync('D:/dev/waimao/.deploy-tmp/local-cookie.json', 'utf8'));

const ROUTES = ['/chat', '/social', '/dashboard', '/crm', '/orders', '/erp', '/finance', '/email-business', '/knowledge', '/automation'];

const chrome = spawn(CHROME, [
  '--headless=new', `--remote-debugging-port=${PORT}`, '--no-sandbox',
  '--disable-gpu', '--window-size=1600,1000',
  '--user-data-dir=D:/dev/waimao/.deploy-tmp/chrome-unify', 'about:blank',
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
  if (r.exceptionDetails) return { __err: r.exceptionDetails.text };
  return r.result.value;
};

await send('Page.enable'); await send('Runtime.enable');
await send('Page.navigate', { url: `${BASE}/` });
await sleep(2500);
await send('Network.setCookie', { name: sess.name, value: sess.value, domain: '127.0.0.1', path: '/', httpOnly: true });

const probe = `(() => {
  const aside = document.querySelector('aside') || document.querySelector('[class*="shrink-0"][style*="width"]');
  const navEl = document.querySelector('.neo-navigation');
  // 侧栏根节点：取包含 .neo-navigation 的最外层固定宽度容器
  let sidebar = navEl;
  while (sidebar && sidebar.parentElement && sidebar.getBoundingClientRect().width < 200) {
    sidebar = sidebar.parentElement;
  }
  const w = sidebar ? Math.round(sidebar.getBoundingClientRect().width) : null;
  const sidebarText = sidebar ? sidebar.innerText.replace(/\\s+/g, ' ') : '';
  const header = document.querySelector('.nb-app-header');
  return {
    sidebarWidth: w,
    hasWorkspacePill: /工作区/.test(sidebarText),
    sidebarHead: sidebarText.slice(0, 60),
    navLinks: document.querySelectorAll('.neo-nav-link').length,
    hasAppHeader: !!header,
  };
})()`;

console.log('页面'.padEnd(18) + '侧栏宽\t工作区pill\t顶部条\t导航项\t侧栏开头');
console.log('─'.repeat(96));
let fail = 0;
for (const route of ROUTES) {
  await send('Page.navigate', { url: `${BASE}${route}` });
  await sleep(6000);
  const r = await evalJs(probe);
  if (r.hasWorkspacePill || r.hasAppHeader) fail += 1;
  console.log(
    `${route.padEnd(18)}${String(r.sidebarWidth).padStart(4)}px\t${r.hasWorkspacePill ? '有 ✗' : '无 ✔'}\t\t${r.hasAppHeader ? '有 ✗' : '无 ✔'}\t${r.navLinks}\t${(r.sidebarHead || '').slice(0, 34)}`,
  );
}
console.log('─'.repeat(96));
console.log(fail === 0 ? '✔ 全部页面左侧栏一致：无工作区 pill、无顶部条' : `✗ ${fail} 个页面仍不一致`);

for (const route of ['/social', '/chat']) {
  await send('Page.navigate', { url: `${BASE}${route}` });
  await sleep(6500);
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(`${OUT}/unified${route.replace(/\//g, '-')}.png`, Buffer.from(shot.data, 'base64'));
}
console.log('\n截图:', `${OUT}/unified-social.png`);

ws.close(); chrome.kill();
