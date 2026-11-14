/**
 * 验收 P2：/chat 全屏化（无左侧栏、无全局顶部条、有对话区顶部条）。
 * 对照：/chat-classic 应保持老样子（有左右栏和全局条）。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const BASE = 'http://127.0.0.1:3100';
const PORT = 9431;
const OUT = 'D:/dev/waimao/.deploy-tmp/shots';
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sess = JSON.parse(fs.readFileSync('D:/dev/waimao/.deploy-tmp/local-cookie.json', 'utf8'));

const chrome = spawn(CHROME, [
  '--headless=new', `--remote-debugging-port=${PORT}`, '--no-sandbox',
  '--disable-gpu', '--window-size=1600,1000',
  '--user-data-dir=D:/dev/waimao/.deploy-tmp/chrome-p2', 'about:blank',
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
  const rows = document.querySelectorAll('[data-flat-conversation]').length;
  const appHeader = document.querySelector('.nb-app-header');
  const flat = document.querySelector('[data-workbench-flat]');
  // 左侧全局栏：里面一定有 NeoNavigation 的业务项文字
  const hasSideNav = !!document.querySelector('.neo-navigation');
  return {
    path: location.pathname + location.search,
    flatRows: rows,
    hasFlatRoot: !!flat,
    appHeaderText: appHeader ? appHeader.innerText.replace(/\\s+/g,' ').slice(0, 70) : null,
    hasSideNav,
    mentionsCRM: t.includes('CRM系统'),
    bodyHead: t.replace(/\\s+/g,' ').slice(0, 160),
  };
})()`;

for (const path of ['/chat', '/chat-classic']) {
  await send('Page.navigate', { url: `${BASE}${path}` });
  await sleep(9000);
  const r = await evalJs(probe);
  console.log(`\n=== ${path} ===`);
  console.log('  落地路径   :', r.path);
  console.log('  扁平行数   :', r.flatRows, '| 工作台根节点:', r.hasFlatRoot);
  console.log('  全局顶部条 :', r.appHeaderText ?? '（无）');
  console.log('  左侧业务栏 :', r.hasSideNav ? '有' : '无');
  console.log('  正文含CRM :', r.mentionsCRM);
  console.log('  正文首段   :', r.bodyHead?.slice(0, 110));

  // 点第一条会话，看顶部条是否变成会话标题
  if (r.hasFlatRoot) {
    await evalJs(`(() => { const b = document.querySelector('[data-flat-conversation]'); b && b.click(); return 1; })()`);
    await sleep(6000);
    const r2 = await evalJs(probe);
    console.log('  → 点会话后:', r2.path);
    console.log('     顶部条 :', r2.appHeaderText ?? '（无）');
    const shot = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(`${OUT}/p2${path.replace(/\//g, '-')}.png`, Buffer.from(shot.data, 'base64'));
  }
}

console.log(`\n截图目录: ${OUT}`);
ws.close(); chrome.kill();
