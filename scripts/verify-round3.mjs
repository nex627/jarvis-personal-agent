/**
 * 验收四条：
 *  ① 左栏全局统一（各页 DOM 结构一致，无「子工作区」按钮）
 *  ② 导航「数字员工团队」→「智能体」
 *  ③ digital-staff 页：无「业务团队」副导航、无页头/实时名册、三个一级 tab
 *  ④ 召唤卡不渲染（只显示用户原文）
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const BASE = 'http://127.0.0.1:3100';
const PORT = 9490;
const OUT = 'D:/dev/waimao/.deploy-tmp/shots';
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sess = JSON.parse(fs.readFileSync('D:/dev/waimao/.deploy-tmp/local-cookie.json', 'utf8'));

const chrome = spawn(CHROME, [
  '--headless=new', `--remote-debugging-port=${PORT}`, '--no-sandbox',
  '--disable-gpu', '--window-size=1600,1000',
  '--user-data-dir=D:/dev/waimao/.deploy-tmp/chrome-r3', 'about:blank',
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
  if (r.exceptionDetails) { console.log('  ERR', r.exceptionDetails.text); return {}; }
  return r.result.value;
};

await send('Page.enable'); await send('Runtime.enable');
await send('Page.navigate', { url: `${BASE}/` });
await sleep(2500);
await send('Network.setCookie', { name: sess.name, value: sess.value, domain: '127.0.0.1', path: '/', httpOnly: true });

// ── ① 左栏统一性：比对各页侧栏 DOM 指纹
const sig = `(() => {
  const nav = document.querySelector('nav.sidebar-nav');
  if (!nav) return { err: 'no sidebar' };
  const brand = nav.querySelector('img') ? 'img' : 'text';
  const btns = [...nav.querySelectorAll('button')].map(b => (b.getAttribute('title')||b.getAttribute('aria-label')||'')).filter(Boolean);
  const links = [...nav.querySelectorAll('.neo-nav-link')].map(a => (a.innerText||'').trim().split('\\n')[0]);
  return {
    width: Math.round(nav.getBoundingClientRect().width),
    brandKind: brand,
    topButtons: btns.length,
    topTitles: btns.slice(0, 6),
    links: links,
    hasSubWs: nav.innerText.includes('子工作区'),
  };
})()`;

console.log('=== ① 左栏统一性 ===');
const sigs = {};
for (const route of ['/chat', '/dashboard', '/social', '/digital-staff', '/crm']) {
  await send('Page.navigate', { url: `${BASE}${route}` });
  await sleep(6500);
  const s = await evalJs(sig);
  sigs[route] = s;
  console.log(`${route.padEnd(16)} 宽=${s.width} 顶部按钮=${s.topButtons} 子工作区=${s.hasSubWs ? '有 ✗' : '无 ✔'} 导航第14项=${(s.links || [])[13] || '-'}`);
}
const fp = (s) => JSON.stringify({ w: s.width, b: s.topButtons, t: s.topTitles, l: s.links });
const uniq = new Set(Object.values(sigs).map(fp));
console.log('侧栏指纹种类:', uniq.size, uniq.size === 1 ? '（完全一致 ✔）' : '（不一致 ✗）');

// ── ② 导航名
console.log('\n=== ② 导航名 ===');
console.log('  第 14 项 =', (sigs['/chat'].links || [])[13]);
console.log('  含「智能体」:', (sigs['/chat'].links || []).includes('智能体') ? '✔' : '✗');
console.log('  含「数字员工团队」:', (sigs['/chat'].links || []).includes('数字员工团队') ? '仍存在 ✗' : '已改 ✔');

// ── ③ digital-staff 页
await send('Page.navigate', { url: `${BASE}/digital-staff` });
await sleep(7500);
const ds = await evalJs(`(() => {
  const t = document.body.innerText;
  const tabs = [...document.querySelectorAll('.nc-view-switch > button')].map(b => b.innerText.trim());
  return {
    tabs,
    hasRail: !!document.querySelector('.nc-rail'),
    railText: document.querySelector('.nc-rail') ? document.querySelector('.nc-rail').innerText.replace(/\\s+/g,' ').slice(0,30) : null,
    hasHeader: !!document.querySelector('.nc-header'),
    hasEyebrow: !!document.querySelector('.nc-eyebrow'),
    hasRoster: !!document.querySelector('[data-real-roster]'),
    textHas协同办: t.includes('协同办公室'),
    textHas实时名册: t.includes('实时名册'),
    textHas业务团队: t.includes('业务团队'),
    statsVisible: /全部员工\\s*\\d+/.test(t.replace(/\\n/g, ' ')),
    filterRow: [...document.querySelectorAll('.nc-filter-row > button')].map(b => b.innerText.replace(/\\s+/g,' ').trim()),
  };
})()`);
console.log('\n=== ③ digital-staff ===');
console.log('  一级 tabs      :', JSON.stringify(ds.tabs));
console.log('  左侧副导航     :', ds.hasRail ? `仍存在 ✗ (${ds.railText})` : '无 ✔');
console.log('  页头 nc-header :', ds.hasHeader ? '有 ✗' : '无 ✔');
console.log('  时代/副标题    :', ds.hasEyebrow ? '有 ✗' : '无 ✔');
console.log('  实时名册行     :', ds.hasRoster || ds.textHas实时名册 ? '有 ✗' : '无 ✔');
console.log('  「业务团队」   :', ds.textHas业务团队 ? '仍存在 ✗' : '无 ✔');
console.log('  「协同办公室」 :', ds.textHas协同办 ? '仍存在 ✗' : '无 ✔');
console.log('  筛选行胶囊     :', JSON.stringify(ds.filterRow));

const shot = await send('Page.captureScreenshot', { format: 'png' });
fs.writeFileSync(`${OUT}/r3-digital-staff.png`, Buffer.from(shot.data, 'base64'));

// ── ④ 召唤卡
await send('Page.navigate', { url: `${BASE}/chat` });
await sleep(8000);
await evalJs(`(() => { const b = document.querySelector('[data-flat-conversation]'); b && b.click(); return 1; })()`);
await sleep(7000);
const sum = await evalJs(`(() => {
  const t = document.body.innerText;
  return {
    hasSummonCard: !!document.querySelector('[class*="summon"], [data-summon-card]'),
    textHasSummon: /召唤/.test(t),
    bubbleCount: document.querySelectorAll('[data-chat-message]').length,
  };
})()`);
console.log('\n=== ④ 召唤卡 ===');
console.log('  召唤卡节点 :', sum.hasSummonCard ? '仍存在 ✗' : '无 ✔');
console.log('  消息气泡数 :', sum.bubbleCount);

console.log('\n截图:', `${OUT}/r3-digital-staff.png`);
ws.close(); chrome.kill();
