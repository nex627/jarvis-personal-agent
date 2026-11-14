/**
 * 验收：一行代码接入的效果。
 *
 * 打开 /sdk/v1/demo —— 这个页面扮演「接入方的产品」，有自己的顶栏、编辑器、
 * 时间轴、配色；右侧那两块待办与概览来自 WEAVE，靠 <weave-todo> / <weave-stat>
 * 两个自定义元素渲染，样式关在 Shadow DOM 里。
 *
 * 跑法：node scripts/shot-embed.mjs   （需要先起服务：PORT=8799 node base-server/server.mjs）
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE || 'http://127.0.0.1:8799';
const CHROME = process.env.CHROME
  || 'C:/Users/NEX/AppData/Local/ms-playwright/chromium-1254/chrome-win64/chrome.exe';

const login = await fetch(BASE + '/dev/login', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: process.env.WHO || 'dev_admin', org_id: 'sanshi' }),
});
if (!login.ok) {
  console.error('登录失败，先跑 seed-dev.mjs');
  process.exit(1);
}
const sid = (login.headers.get('set-cookie') || '').split(';')[0].split('=')[1];

const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
await ctx.addCookies([{ name: 'base_sid', value: sid, domain: '127.0.0.1', path: '/' }]);
const page = await ctx.newPage();

const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));

await page.goto(BASE + '/sdk/v1/demo', { waitUntil: 'networkidle' });
await page.waitForTimeout(2000);

// 1) 两块组件是否真的渲染进 Shadow DOM
const probe = await page.evaluate(() => {
  const todo = document.querySelector('weave-todo');
  const stat = document.querySelector('weave-stat');
  return {
    todoDefined: !!customElements.get('weave-todo'),
    statDefined: !!customElements.get('weave-stat'),
    todoRows: todo?.shadowRoot?.querySelectorAll('.row').length ?? -1,
    todoText: todo?.shadowRoot?.querySelector('.hd')?.innerText ?? '',
    statNums: Array.from(stat?.shadowRoot?.querySelectorAll('.n') || []).map((n) => n.textContent),
    who: document.getElementById('who')?.textContent,
  };
});
console.log('自定义元素已注册:', probe.todoDefined, probe.statDefined);
console.log('待办行数:', probe.todoRows, '| 标题栏:', probe.todoText.replace(/\n/g, ' '));
console.log('概览数字:', probe.statNums.join(' / '));
console.log('页面识别到的身份:', probe.who);

// 2) 样式隔离：宿主页面的 body 背景不该被组件改掉；组件里的字体也不吃宿主的
const isolate = await page.evaluate(() => {
  const todo = document.querySelector('weave-todo');
  const inner = todo.shadowRoot.querySelector('.wrap');
  return {
    hostBg: getComputedStyle(document.body).backgroundColor,
    innerBorder: getComputedStyle(inner).borderColor,
    // Shadow DOM 外看不到 .row，说明选择器没有外泄
    leaked: document.querySelectorAll('.row').length,
  };
});
console.log('宿主背景:', isolate.hostBg, '| 组件边框:', isolate.innerBorder,
  '| 样式外泄节点数:', isolate.leaked);

await page.screenshot({ path: '.shots/embed-demo.png' });
console.log('截图: .shots/embed-demo.png');

// 3) 只截右侧能力区，看细节
const side = await page.locator('.side').boundingBox();
if (side) {
  await page.screenshot({
    path: '.shots/embed-demo-side.png',
    clip: { x: side.x, y: side.y, width: side.width, height: Math.min(side.height, 520) },
  });
}

if (errors.length) {
  console.log('\n控制台错误:');
  errors.slice(0, 6).forEach((e) => console.log('  ' + e));
} else {
  console.log('\n无控制台错误');
}

await browser.close();
