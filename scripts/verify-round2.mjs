/**
 * 二轮改造验收：左栏去重 / 更多菜单 / 置顶 / 新建页专家选择。
 * 全部基于真实 DOM，不看后端。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const BASE = 'http://127.0.0.1:3100';
const PORT = 9450;
const OUT = 'D:/dev/waimao/.deploy-tmp/shots';
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sess = JSON.parse(fs.readFileSync('D:/dev/waimao/.deploy-tmp/local-cookie.json', 'utf8'));

const chrome = spawn(CHROME, [
  '--headless=new', `--remote-debugging-port=${PORT}`, '--no-sandbox',
  '--disable-gpu', '--window-size=1600,1000',
  '--user-data-dir=D:/dev/waimao/.deploy-tmp/chrome-r2', 'about:blank',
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
  if (m.method === 'Runtime.exceptionThrown') errs.push((m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text || '').slice(0, 160));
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

// ① 左栏去重
const nav = await evalJs(`(() => {
  const t = document.body.innerText;
  return {
    navLinks: document.querySelectorAll('.neo-nav-link').length,
    hasWorkspacePill: [...document.querySelectorAll('button')].some(b => /工作区/.test(b.innerText||'') && b.closest('aside') && (b.getAttribute('title')||'').includes('工作区')),
    hasWorkspaceCard: !!document.querySelector('[data-workspace-card]'),
    rows: document.querySelectorAll('[data-flat-conversation]').length,
    menuButtons: document.querySelectorAll('[data-conversation-menu-btn]').length,
  };
})()`);
console.log('=== ① /chat 左栏与列表 ===');
console.log('  业务导航项 :', nav.navLinks, '项');
console.log('  工作区 pill:', nav.hasWorkspacePill ? '仍存在 ✗' : '已移除 ✔');
console.log('  会话行数   :', nav.rows, '| 每行菜单按钮:', nav.menuButtons);

// ② 打开第一个子会话的「更多」菜单
const opened = await evalJs(`(() => {
  const rows = [...document.querySelectorAll('[data-flat-conversation]')];
  const sub = rows.find(r => r.getAttribute('data-flat-conversation').includes('#agent:'));
  const target = sub || rows[0];
  const btn = target?.querySelector('[data-conversation-menu-btn]');
  if (!btn) return { ok: false, key: target?.getAttribute('data-flat-conversation') };
  btn.click();
  return { ok: true, key: target.getAttribute('data-flat-conversation'), isSub: !!sub };
})()`);
await sleep(1800);
const menuItems = await evalJs(`(() => {
  const items = [...document.querySelectorAll('[role="menuitem"]')].map(e => (e.innerText||'').replace(/\\s+/g,' ').trim());
  return items;
})()`);
console.log('\n=== ② 更多菜单 ===');
console.log('  打开的是:', opened.isSub ? '子会话' : '主对话', '→', (opened.key || '').slice(-30));
console.log('  菜单项    :', JSON.stringify(menuItems));

// ③ 点「置顶」，看是否跳到首位
const beforeOrder = await evalJs(`[...document.querySelectorAll('[data-flat-conversation]')].map(e => e.getAttribute('data-flat-conversation').slice(-24))`);
const pinned = await evalJs(`(() => {
  const item = [...document.querySelectorAll('[role="menuitem"]')].find(e => /置顶/.test(e.innerText||''));
  if (!item) return false;
  item.click();
  return true;
})()`);
await sleep(2500);
const afterOrder = await evalJs(`[...document.querySelectorAll('[data-flat-conversation]')].map(e => e.getAttribute('data-flat-conversation').slice(-24))`);
console.log('\n=== ③ 置顶 ===');
console.log('  点了置顶  :', pinned);
console.log('  之前首行  :', beforeOrder[0]);
console.log('  之后首行  :', afterOrder[0]);
console.log('  顺序变化  :', JSON.stringify(beforeOrder) !== JSON.stringify(afterOrder) ? '有 ✔' : '无 ✗');
console.log('  localStorage:', await evalJs(`localStorage.getItem('hc-flat-pinned')`));

// ④ 新建页
await send('Page.navigate', { url: `${BASE}/chat/new` });
await sleep(7000);
const np = await evalJs(`(() => ({
  path: location.pathname,
  hasPage: !!document.querySelector('[data-new-conversation]'),
  wsPicker: !!document.querySelector('[data-workspace-picker]'),
  expertPicker: !!document.querySelector('[data-expert-picker]'),
  wsText: (() => { const b = document.querySelector('[data-workspace-picker]'); return b ? b.innerText.replace(/\\s+/g,' ') : null; })(),
  expertText: (() => { const b = document.querySelector('[data-expert-picker]'); return b ? b.innerText.replace(/\\s+/g,' ') : null; })(),
}))()`);
console.log('\n=== ④ 新建页 ===');
console.log('  路径       :', np.path, '| 新建页:', np.hasPage);
console.log('  工作区 chip:', np.wsText);
console.log('  专家 chip  :', np.expertText);

// 打开专家下拉
await evalJs(`(() => { const b = document.querySelector('[data-expert-picker]'); b && b.click(); return 1; })()`);
await sleep(1500);
const expertOpts = await evalJs(`(() => ({
  options: [...document.querySelectorAll('[data-expert-option]')].map(e => e.innerText.replace(/\\s+/g,' ').trim()),
  rebinds: [...document.querySelectorAll('[data-expert-rebind]')].map(e => e.innerText.replace(/\\s+/g,' ').trim()),
}))()`);
console.log('  专家选项   :', JSON.stringify(expertOpts.options));
console.log('  改绑选项   :', JSON.stringify(expertOpts.rebinds));

const shot = await send('Page.captureScreenshot', { format: 'png' });
fs.writeFileSync(`${OUT}/r2-new-page-expert.png`, Buffer.from(shot.data, 'base64'));
if (errs.length) console.log('\n[异常]', errs.slice(0, 3));
console.log('\n截图:', `${OUT}/r2-new-page-expert.png`);

ws.close(); chrome.kill();
