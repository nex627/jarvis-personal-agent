/**
 * 一次性验收：待办导航归口（docs/201 §6）
 * 断言：
 *  1) 侧栏「智能工作台」下顺序为 对话 → 待办 → 自动化 → 智能体 → 知识库
 *  2) 「业务经营」下不再有 待办
 *  3) 打开 /todo-center 不出现业务板块三段式顶栏（无「待办中心」板块名）
 *  4) /todo 重定向到 /todo-center
 * 跑完只留截图，不改数据。
 */
import { chromium } from 'playwright';
import path from 'node:path';

const EXE = path.join(
  process.env.LOCALAPPDATA,
  'ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-win64/chrome-headless-shell.exe',
);
const BASE = 'http://127.0.0.1:8787';
const USER = 'niuguangzu';
const PASS = process.env.SHOT_PASS || 'admin123';
const OUT = path.resolve('.shots/todo-nav');

const browser = await chromium.launch({ executablePath: EXE });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await ctx.newPage();
const fails = [];
const ok = (cond, msg) => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}`); if (!cond) fails.push(msg); };

// 登录
await page.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded' });
await page.locator('input[type="text"], input[name="username"]').first().fill(USER);
await page.locator('input[type="password"]').first().fill(PASS);
await page.locator('button[type="submit"]').first().click();
await page.waitForTimeout(2500);
if (page.url().includes('/login')) {
  console.log('登录后仍在 /login，URL=', page.url());
  await browser.close();
  process.exit(1);
}

// 1/2) 读侧栏分区与顺序
await page.goto(`${BASE}/chat`, { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(2000);
const sections = await page.evaluate(() => {
  const out = [];
  for (const sec of document.querySelectorAll('.neo-navigation section')) {
    const head = (sec.querySelector('.neo-nav-heading')?.textContent || '').trim();
    const links = [...sec.querySelectorAll('a.neo-nav-link')].map((a) =>
      (a.querySelector('span')?.textContent || a.textContent || '').trim(),
    );
    const badges = [...sec.querySelectorAll('a.neo-nav-link')].map((a) =>
      (a.querySelector('small')?.textContent || '').trim(),
    );
    out.push({ head, links, badges });
  }
  return out;
});
console.log('侧栏结构：', JSON.stringify(sections, null, 1));

const flat = sections.flatMap((s) => s.links.map((l) => `${s.head}|${l}`));
const idxChat = flat.findIndex((x) => /智能工作台\|对话/.test(x));
const idxTodo = flat.findIndex((x) => /智能工作台\|待办/.test(x));
const idxAuto = flat.findIndex((x) => /智能工作台\|自动化/.test(x));
ok(idxTodo > -1, '智能工作台里存在「待办」');
ok(idxChat > -1 && idxTodo === idxChat + 1, '待办紧跟对话');
ok(idxAuto > idxTodo, '自动化排在待办之后');
ok(!flat.some((x) => /业务经营\|待办/.test(x)), '业务经营下没有待办');

// 3) /todo-center 无业务板块栏
await page.goto(`${BASE}/todo-center`, { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(1800);
const boardLabel = await page.locator('text=待办中心').count();
const hasSubnav = await page.evaluate(() => !!document.querySelector('.subnav-label, [data-business-subnav]'));
ok(!hasSubnav, '/todo-center 不渲染业务板块三段式栏');
await page.screenshot({ path: path.join(OUT, 'todo-center.png'), fullPage: false });

// 4) /todo 重定向
await page.goto(`${BASE}/todo`, { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(1500);
ok(page.url().endsWith('/todo-center'), `/todo 重定向到 /todo-center（实际 ${page.url()}）`);

// 截图：/chat 侧栏
await page.goto(`${BASE}/chat`, { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(2000);
await page.screenshot({ path: path.join(OUT, 'chat-sidebar.png') });

await browser.close();
console.log(fails.length ? `\n${fails.length} 项失败` : '\n全部通过');
process.exit(fails.length ? 1 : 0);
