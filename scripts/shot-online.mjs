/**
 * 本地 Chrome 打开线上前台，用 SSO 票据登录，截图看「测试记录显示成什么样」。
 *
 * 为什么必须真跑浏览器：用户报「前台看不到完整测试记录」——
 * 数据在库里、API 也能翻到，所以要确认的是**界面渲染**。
 *
 * 用法：SSO_SECRET=xxx node shot-online.mjs
 */
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const HOST = 'waimao.sanshiai.com';
const SECRET = process.env.SSO_SECRET;
const PORT = 9355;
const OUT = 'D:/dev/waimao/.deploy-tmp/shots';
fs.mkdirSync(OUT, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── 注入引擎会话（由 /tmp/sess.json 提供，服务器上 exec 生成）
const sess = JSON.parse(fs.readFileSync(process.env.SESS_FILE || '/tmp/sess.json', 'utf8'));
console.log(`① 引擎会话 ${sess.name}=${String(sess.value).slice(0, 18)}…`);

// ── 起 Chrome
const chrome = spawn(CHROME, [
  '--headless=new', `--remote-debugging-port=${PORT}`, '--no-sandbox',
  '--disable-gpu', '--window-size=1500,1100',
  '--user-data-dir=D:/dev/waimao/.deploy-tmp/chrome-shot', 'about:blank',
], { stdio: 'ignore', detached: false });

let wsUrl = null;
for (let i = 0; i < 40; i += 1) {
  await sleep(500);
  try {
    const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
    const page = list.find((t) => t.type === 'page');
    if (page?.webSocketDebuggerUrl) { wsUrl = page.webSocketDebuggerUrl; break; }
  } catch { /* 等 */ }
}
if (!wsUrl) { console.log('✗ CDP 未就绪'); chrome.kill(); process.exit(1); }

const ws = new WebSocket(wsUrl);
let msgId = 0;
const pending = new Map();
ws.addEventListener('message', (ev) => {
  const d = JSON.parse(ev.data);
  if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); }
});
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
const send = (method, params = {}) => new Promise((resolve) => {
  const id = ++msgId;
  pending.set(id, resolve);
  ws.send(JSON.stringify({ id, method, params }));
});

await send('Page.enable');
await send('Network.enable');
await send('Runtime.enable');

{
  for (const domain of ['.${HOST}', HOST]) {
    await send('Network.setCookie', { name: sess.name, value: sess.value, domain, path: '/', secure: true });
  }
  console.log(`② 已注入 cookie ${sess.name}（域名 .${HOST}）`);
}

const shot = async (name) => {
  const r = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  if (r.result?.data) {
    fs.writeFileSync(`${OUT}/${name}.png`, Buffer.from(r.result.data, 'base64'));
    console.log(`   📷 ${OUT}/${name}.png`);
  }
};
const evalJs = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.result?.exceptionDetails) return { error: r.result.exceptionDetails.text };
  return r.result?.result?.value;
};

console.log('③ 打开首页');
await send('Page.navigate', { url: `https://${HOST}/` });
await sleep(9000);
await shot('01-home');

const home = await evalJs(`(() => {
  const t = document.body.innerText || '';
  return {
    url: location.href, len: t.length,
    head: t.slice(0, 600),
    scrollH: document.documentElement.scrollHeight,
    hasAside: !!document.querySelector('aside'),
  };
})()`);
console.log('   首页:', JSON.stringify(home).slice(0, 700));

console.log('④ 点左侧会话列表第一项（应该是 waimaoadmin Home）');
const clicked = await evalJs(`(async () => {
  const cands = Array.from(document.querySelectorAll('aside *'))
    .filter(e => (e.innerText || '').includes('Home') && e.children.length <= 3);
  if (!cands.length) return { found: false, asideText: (document.querySelector('aside')?.innerText || '').slice(0, 300) };
  const el = cands[cands.length - 1];
  el.click();
  await new Promise(r => setTimeout(r, 4000));
  return { found: true, clicked: (el.innerText || '').slice(0, 40), url: location.href };
})()`);
console.log('   ', JSON.stringify(clicked).slice(0, 400));
await sleep(3000);
await shot('02-after-click');

console.log('⑤ 直接访问会话路由');
for (const path of ['/chat/web%3Amain', '/chat/web:main']) {
  await send('Page.navigate', { url: `https://${HOST}${path}` });
  await sleep(7000);
  const st = await evalJs(`({ url: location.href, len: (document.body.innerText||'').length })`);
  console.log(`   ${path} → ${JSON.stringify(st)}`);
  if ((st.len || 0) > 600) { await shot('03-chat'); break; }
}

const body = await evalJs(`(() => {
  const t = document.body.innerText || '';
  return { url: location.href, len: t.length, tail: t.slice(-2200) };
})()`);
console.log('\n⑥ 页面文本尾部（能看出有没有测试记录）');
console.log(body.tail);

ws.close();
chrome.kill();
console.log('\n完成');
