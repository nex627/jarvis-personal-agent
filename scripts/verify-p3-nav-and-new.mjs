/**
 * 验收：左侧导航固定 + 顶部条无抽屉 + 新建进独立页面可选工作区。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const BASE = 'http://127.0.0.1:3100';
const PORT = 9440;
const OUT = 'D:/dev/waimao/.deploy-tmp/shots';
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sess = JSON.parse(fs.readFileSync('D:/dev/waimao/.deploy-tmp/local-cookie.json', 'utf8'));

const chrome = spawn(CHROME, [
  '--headless=new', `--remote-debugging-port=${PORT}`, '--no-sandbox',
  '--disable-gpu', '--window-size=1600,1000',
  '--user-data-dir=D:/dev/waimao/.deploy-tmp/chrome-p3', 'about:blank',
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

const probe = `(() => {
  const t = document.body.innerText;
  const navLinks = document.querySelectorAll('.neo-nav-link').length;
  const drawerBtn = [...document.querySelectorAll('button')].some(b => (b.getAttribute('aria-label')||'') === '业务导航');
  const header = document.querySelector('[data-workbench-header]');
  return {
    path: location.pathname + location.search,
    sidebarLinks: navLinks,
    drawerButton: drawerBtn,
    headerText: header ? header.innerText.replace(/\\s+/g,' ').slice(0, 60) : null,
    mentionsCRM: t.includes('CRM系统'),
    flatRows: document.querySelectorAll('[data-flat-conversation]').length,
    hasNewPage: !!document.querySelector('[data-new-conversation]'),
    wsPicker: !!document.querySelector('[data-workspace-picker]'),
    wsPickerText: (() => { const b = document.querySelector('[data-workspace-picker]'); return b ? b.innerText.replace(/\\s+/g,' ') : null; })(),
  };
})()`;

// ① /chat：左栏固定 + 无抽屉
await send('Page.navigate', { url: `${BASE}/chat` });
await sleep(9000);
let r = await evalJs(probe);
console.log('=== /chat ===');
console.log('  左侧导航项 :', r.sidebarLinks, '个', r.sidebarLinks > 0 ? '（固定）' : '');
console.log('  抽屉按钮   :', r.drawerButton ? '存在（应删除）' : '无 ✔');
console.log('  顶部条     :', r.headerText ?? '（无）');
console.log('  正文含CRM  :', r.mentionsCRM);
console.log('  扁平行数   :', r.flatRows);

// ② 点「+」→ 应进 /chat/new
await evalJs(`(() => { const b = [...document.querySelectorAll('button')].find(x => (x.getAttribute('aria-label')||'') === '新建对话'); b && b.click(); return 1; })()`);
await sleep(6000);
r = await evalJs(probe);
console.log('\n=== 点 + 之后 ===');
console.log('  落地路径   :', r.path);
console.log('  新建页     :', r.hasNewPage);
console.log('  工作区选择 :', r.wsPicker, '|', r.wsPickerText);
console.log('  左侧导航项 :', r.sidebarLinks, '个');

// ③ 打开工作区下拉，看有几个选项
const opts = await evalJs(`(() => {
  const b = document.querySelector('[data-workspace-picker]');
  if (!b) return [];
  b.click();
  return 1;
})()`);
await sleep(1500);
const optionList = await evalJs(`(() => [...document.querySelectorAll('[data-workspace-option]')].map(e => e.innerText.replace(/\\s+/g,' ').trim()))()`);
console.log('  可选工作区 :', JSON.stringify(optionList));

const shot = await send('Page.captureScreenshot', { format: 'png' });
fs.writeFileSync(`${OUT}/p3-new-page.png`, Buffer.from(shot.data, 'base64'));
console.log('\n截图:', `${OUT}/p3-new-page.png`);

ws.close(); chrome.kill();
