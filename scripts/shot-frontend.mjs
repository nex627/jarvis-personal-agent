/**
 * 用真实 Chrome 打开前台，截图看「测试记录到底显示成什么样」。
 *
 * 为什么必须真跑浏览器：用户报「前台看不到完整测试记录」，
 * 这是渲染/交互问题，API 证明数据在、但界面可能没渲染出来。
 *
 * 登录方式：直接在本机造一个 admin 会话，把 cookie 注入浏览器。
 * 目标机是线上（waimao.sanshiai.com），所以要在服务器上跑。
 */
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';

const CHROME = process.env.CHROME_BIN || '/usr/bin/chromium';
const PORT = 9444;
const BASE = process.env.BASE_URL || 'http://127.0.0.1:3010';
const OUT = '/tmp/shots';
fs.mkdirSync(OUT, { recursive: true });

const { initDatabase, getDb } = await import('/opt/sanshi-waimao/dist/db.js');
const { signSessionToken } = await import('/opt/sanshi-waimao/dist/auth.js');
const { SESSION_COOKIE_NAME_PLAIN } = await import('/opt/sanshi-waimao/dist/config.js');

await initDatabase();
const db = getDb();
const admin = db.prepare("SELECT id FROM users WHERE username='waimaoadmin'").get();
const sid = 'shot-' + crypto.randomBytes(8).toString('hex');
const n = new Date();
db.prepare(`INSERT INTO user_sessions (id,user_id,ip_address,user_agent,created_at,expires_at,last_active_at) VALUES (?,?,?,?,?,?,?)`)
  .run(sid, admin.id, '127.0.0.1', 'shot', n.toISOString(),
    new Date(Date.now() + 3e6).toISOString(), n.toISOString());
const cookieVal = signSessionToken(sid);

// ── 起 Chrome
const chrome = spawn(CHROME, [
  '--headless=new', `--remote-debugging-port=${PORT}`, '--no-sandbox',
  '--disable-gpu', '--disable-dev-shm-usage', '--window-size=1440,1000',
  '--user-data-dir=/tmp/chrome-shot-profile', 'about:blank',
], { stdio: 'ignore' });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 等 CDP 起来
let wsUrl = null;
for (let i = 0; i < 40; i += 1) {
  await sleep(500);
  try {
    const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
    const page = list.find((t) => t.type === 'page');
    if (page?.webSocketDebuggerUrl) { wsUrl = page.webSocketDebuggerUrl; break; }
  } catch { /* 还没起来 */ }
}
if (!wsUrl) { console.log('✗ Chrome CDP 未就绪'); chrome.kill(); process.exit(1); }

// ── 极简 CDP 客户端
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

// ── 注入登录 cookie（.sanshiai.com 域名 + 127.0.0.1 都试）
for (const domain of ['.sanshiai.com', 'waimao.sanshiai.com', '127.0.0.1']) {
  await send('Network.setCookie', {
    name: SESSION_COOKIE_NAME_PLAIN, value: cookieVal, domain, path: '/',
    secure: domain !== '127.0.0.1', httpOnly: true,
  });
}

async function shot(name) {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  if (r.result?.data) {
    fs.writeFileSync(`${OUT}/${name}.png`, Buffer.from(r.result.data, 'base64'));
    console.log(`  📷 ${OUT}/${name}.png`);
  }
}

async function evalJs(expr) {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  return r.result?.result?.value;
}

console.log('① 打开前台');
await send('Page.navigate', { url: `${BASE}/` });
await sleep(9000);
await shot('01-home');

console.log('② 读界面状态');
const info = await evalJs(`(() => {
  const txt = document.body.innerText || '';
  return {
    url: location.href,
    title: document.title,
    len: txt.length,
    head: txt.slice(0, 400),
    // 找会话列表项
    items: Array.from(document.querySelectorAll('[data-jid], aside a, aside div[role="button"]'))
      .slice(0, 20).map(e => (e.getAttribute('data-jid') || e.innerText || '').slice(0, 40)),
    sidebar: !!document.querySelector('aside'),
  };
})()`);
console.log(JSON.stringify(info, null, 1).slice(0, 1200));

console.log('③ 直接进会话页 /chat/web%3Amain');
for (const path of ['/chat/web%3Amain', '/chat/web:main', '/#/chat/web%3Amain']) {
  await send('Page.navigate', { url: `${BASE}${path}` });
  await sleep(7000);
  const st = await evalJs(`({url: location.href, len: (document.body.innerText||'').length})`);
  console.log(`   ${path} → ${JSON.stringify(st)}`);
  if (st.len > 500) { await shot('02-chat'); break; }
}

await sleep(2000);
await shot('03-final');

const final = await evalJs(`(() => {
  const t = document.body.innerText || '';
  return { url: location.href, len: t.length, sample: t.slice(0, 1500) };
})()`);
console.log('\n④ 页面文本（前 1500 字）');
console.log(final.sample);

ws.close();
chrome.kill();
db.prepare('DELETE FROM user_sessions WHERE id=?').run(sid);
