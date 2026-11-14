/**
 * 诊断：线上 /chat 到底渲染了什么（会话列表项数 + 消息条数 + 首末内容）。
 *
 * 为什么不用 API 判断：API 已证明有 80 条，但用户看到的是"两条"，
 * 所以问题只能在**界面层**（分页、过滤、渲染）。必须看真实 DOM。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const HOST = 'waimao.sanshiai.com';
const PORT = 9366;
const OUT = 'D:/dev/waimao/.deploy-tmp/shots';
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const sess = JSON.parse(fs.readFileSync('D:/dev/waimao/.deploy-tmp/sess.json', 'utf8'));

const chrome = spawn(CHROME, [
  '--headless=new', `--remote-debugging-port=${PORT}`, '--no-sandbox',
  '--disable-gpu', '--window-size=1500,1100',
  '--user-data-dir=D:/dev/waimao/.deploy-tmp/chrome-diag', 'about:blank',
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
if (!wsUrl) { console.log('❌ Chrome 没起来'); process.exit(1); }

const ws = new WebSocket(wsUrl);
let id = 0;
const pending = new Map();
ws.addEventListener('message', (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) {
    const p = pending.get(m.id); pending.delete(m.id);
    m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result);
  }
});
await new Promise((r) => ws.addEventListener('open', r));
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const mid = ++id; pending.set(mid, { resolve, reject });
  ws.send(JSON.stringify({ id: mid, method, params }));
});
const evalJs = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' ' + (r.exceptionDetails.exception?.description || ''));
  return r.result.value;
};

await send('Page.enable');
await send('Runtime.enable');
await send('Network.enable');

// 注入 cookie（先访问一次以便设置域名 cookie）
await send('Page.navigate', { url: `https://${HOST}/` });
await sleep(2500);
for (const domain of [`.${HOST}`, HOST]) {
  await send('Network.setCookie', {
    name: sess.name, value: sess.value, domain, path: '/', secure: true, httpOnly: true,
  });
}

// 记录 XHR，看前端到底请求了什么
const reqs = [];
ws.addEventListener('message', (ev) => {
  const m = JSON.parse(ev.data);
  if (m.method === 'Network.requestWillBeSent') {
    const u = m.params.request.url;
    if (u.includes('/api/')) reqs.push(u);
  }
});

await send('Page.navigate', { url: `https://${HOST}/chat` });
await sleep(9000);

const dump = await evalJs(`(() => {
  const pick = (sel) => Array.from(document.querySelectorAll(sel));
  // 侧栏会话项：找带 data-jid 或 role=button 的列表项
  const sideItems = pick('[data-jid]').map(e => ({ jid: e.getAttribute('data-jid'), text: (e.innerText||'').replace(/\\s+/g,' ').slice(0,70) }));
  // 消息气泡：常见类名
  const bubbles = pick('[data-message-id], [data-msg-id], .message, [class*="message"]').filter(e => (e.innerText||'').trim().length > 0);
  const texts = bubbles.map(e => (e.innerText||'').replace(/\\s+/g,' ').slice(0,60));
  return {
    url: location.href,
    title: document.title,
    bodyLen: document.body.innerText.length,
    bodyHead: document.body.innerText.replace(/\\s+/g,' ').slice(0, 700),
    sideCount: sideItems.length,
    sideItems: sideItems.slice(0, 20),
    bubbleCount: bubbles.length,
    firstTexts: texts.slice(0, 4),
    lastTexts: texts.slice(-4),
    hasLoginForm: !!document.querySelector('input[type=password]'),
    cards: pick('[class*="card"]').length,
  };
})()`);

console.log('\n===== 页面诊断 =====');
console.log('URL      :', dump.url);
console.log('标题     :', dump.title);
console.log('登录表单 :', dump.hasLoginForm);
console.log('正文字数 :', dump.bodyLen);
console.log('侧栏项数 :', dump.sideCount);
for (const s of dump.sideItems) console.log('   ·', s.jid, '|', s.text);
console.log('消息气泡 :', dump.bubbleCount);
console.log('  首条:', dump.firstTexts);
console.log('  末条:', dump.lastTexts);
console.log('\n--- 页面文本前 700 字 ---');
console.log(dump.bodyHead);

console.log('\n===== 前端发出的 API 请求 =====');
for (const u of [...new Set(reqs)]) console.log('  ', u.replace(`https://${HOST}`, ''));

const shot = await send('Page.captureScreenshot', { format: 'png' });
fs.writeFileSync(`${OUT}/chat-diag.png`, Buffer.from(shot.data, 'base64'));
console.log(`\n截图: ${OUT}/chat-diag.png`);

ws.close();
chrome.kill();
