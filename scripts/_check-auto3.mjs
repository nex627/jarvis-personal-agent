// 验收 docs/201 §11：自动化 4 页签 → 3 页签，定时任务能力并进行操作 + 回收站抽屉。
// 会真实创建一条定时任务（cron 每年 1 月 1 日 03:00，不会触发），验完彻底删除。
import { chromium } from 'playwright';
import path from 'node:path';
import fs from 'node:fs';

const EXE = path.join(
  process.env.LOCALAPPDATA,
  'ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-win64/chrome-headless-shell.exe',
);
const B = 'http://127.0.0.1:8787';
const OUT = path.resolve('.shots/auto3');
fs.mkdirSync(OUT, { recursive: true });

const MARK = '验收临时任务-' + Date.now().toString().slice(-6);
const PROMPT = `${MARK}：仅用于页签合并验收，不会真实执行。`;

const br = await chromium.launch({ executablePath: EXE });
const ctx = await br.newContext({ viewport: { width: 1440, height: 1000 } });
const p = await ctx.newPage();
p.on('dialog', (d) => d.accept().catch(() => {}));

await p.goto(B + '/login', { waitUntil: 'domcontentloaded' });
await p.locator('input[type="text"], input[name="username"]').first().fill('niuguangzu');
await p.locator('input[type="password"]').first().fill('admin123');
await p.locator('button[type="submit"]').first().click();
await p.waitForTimeout(2600);

const ok = [];
const bad = [];
const chk = (n, c, extra = '') => {
  (c ? ok : bad).push(n + (extra ? ' :: ' + extra : ''));
};

// ---------- 0. 建一条真实定时任务 ----------
const created = await p.evaluate(async (prompt) => {
  const r = await fetch('/api/tasks', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify({
      prompt,
      schedule_type: 'cron',
      schedule_value: '0 3 1 1 *',
      execution_type: 'agent',
      context_mode: 'isolated',
      notify_channels: null,
    }),
  });
  return { status: r.status, body: (await r.text()).slice(0, 300) };
}, PROMPT);
chk('创建临时定时任务', created.status === 200 || created.status === 201, `${created.status} ${created.body}`);

// ---------- 1. 页签结构 ----------
await p.goto(B + '/automation', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(3200);

const a = await p.evaluate(() => {
  const heads = [...document.querySelectorAll('table thead th')].map((th) => th.textContent.trim());
  const row = [...document.querySelectorAll('table tbody tr')].find((tr) =>
    tr.innerText.includes('验收临时任务'),
  );
  return {
    tabs: [...document.querySelectorAll('[data-auto-views] button')].map((b) => b.textContent.trim()),
    heads,
    hasRow: !!row,
    rowBtns: row
      ? [...row.querySelectorAll('button')].map((b) => b.getAttribute('title') || b.getAttribute('aria-label') || '')
      : [],
    trashBtn: document.querySelector('[data-auto-trash]')?.textContent.trim() ?? null,
    body: document.body.innerText.slice(0, 4000),
  };
});
chk('页签 = 3 个', a.tabs.length === 3, a.tabs.join('/'));
chk('页签 = 自动化/运行记录/待确认', a.tabs.join('/') === '自动化/运行记录/待确认', a.tabs.join('/'));
chk('无「定时任务」页签', !a.tabs.includes('定时任务'));
chk('表头有「操作」列', a.heads.includes('操作'), a.heads.join('/'));
chk('表头无「风险」列', !a.heads.includes('风险'), a.heads.join('/'));
chk('表头 9 列', a.heads.length === 9, String(a.heads.length));
chk('正文无「定时任务加载中」', !a.body.includes('定时任务加载中'));
chk('临时任务出现在清单', a.hasRow);
chk('行内 3 个操作按钮', a.rowBtns.length === 3, a.rowBtns.join(' | '));
chk('操作含 立即执行', a.rowBtns.some((t) => t.includes('立即执行')), a.rowBtns.join(' | '));
chk('操作含 暂停', a.rowBtns.some((t) => t.includes('暂停')), a.rowBtns.join(' | '));
chk('操作含 移到回收站', a.rowBtns.some((t) => t.includes('移到回收站')), a.rowBtns.join(' | '));
await p.screenshot({ path: path.join(OUT, 'list-with-actions.png') });

// ---------- 1.5 免审批直建入口（审核回避死锁的补救） ----------
const newBtn = p.locator('[data-auto-new-task]');
chk('工具行有「定时任务」直建按钮', await newBtn.count() > 0);
await newBtn.first().click();
await p.waitForTimeout(1400);
const formOpen = await p.evaluate(() => document.body.innerText.includes('创建定时任务'));
chk('点开出现「创建定时任务」表单', formOpen);
// CreateTaskForm 是自绘 fixed 层，不响应 Escape，点它 header 的 X（DOM click 绕过遮罩拦截）
await p.evaluate(() => {
  const layer = [...document.querySelectorAll('div')].find((d) =>
    typeof d.className === 'string' && d.className.includes('z-[11000]'),
  );
  layer?.querySelector('button')?.click();
});
await p.waitForTimeout(700);
const formClosed = await p.evaluate(() => !document.body.innerText.includes('创建定时任务'));
chk('表单能关闭', formClosed);

// ---------- 2. 移到回收站 ----------
const rowLoc = p.locator('table tbody tr', { hasText: MARK }).first();
await rowLoc.locator('button[title="移到回收站（可恢复）"]').click();
await p.waitForTimeout(3600);

const afterTrash = await p.evaluate((mark) => ({
  hasRow: [...document.querySelectorAll('table tbody tr')].some((tr) =>
    tr.innerText.includes(mark),
  ),
  trashBtn: document.querySelector('[data-auto-trash]')?.textContent.trim() ?? null,
}), MARK);
chk('回收站里的任务不在主清单（§11.3 修 bug）', !afterTrash.hasRow);
chk('工具行出现「回收站 N」', !!afterTrash.trashBtn, String(afterTrash.trashBtn));
await p.screenshot({ path: path.join(OUT, 'after-trash.png') });

// ---------- 3. 回收站抽屉 ----------
if (afterTrash.trashBtn) {
  await p.locator('[data-auto-trash]').click();
  await p.waitForTimeout(900);
  const drawer = await p.evaluate(() => {
    const dlg = document.querySelector('[role="dialog"]');
    return {
      open: !!dlg,
      text: dlg?.innerText.replace(/\n/g, ' | ').slice(0, 400) ?? '',
      hasItem: dlg?.innerText.includes('验收临时任务') ?? false,
      btns: dlg ? [...dlg.querySelectorAll('button')].map((b) => b.textContent.trim()) : [],
    };
  });
  chk('回收站抽屉能打开', drawer.open);
  chk('抽屉里能看到被删任务', drawer.hasItem, drawer.text.slice(0, 120));
  chk('抽屉有「恢复」「永久删除」', drawer.btns.includes('恢复') && drawer.btns.some((t) => t.includes('永久删除')), drawer.btns.join('/'));
  await p.screenshot({ path: path.join(OUT, 'recycle-drawer.png') });

  // ---------- 4. 彻底删除，把库还原 ----------
  await p.locator('[role="dialog"] button', { hasText: '永久删除' }).first().click();
  await p.waitForTimeout(3200);
  const afterPurge = await p.evaluate(() => ({
    drawerText: document.querySelector('[role="dialog"]')?.innerText ?? '',
    trashBtn: document.querySelector('[data-auto-trash]')?.textContent.trim() ?? null,
  }));
  chk('彻底删除后抽屉无该任务', !afterPurge.drawerText.includes('验收临时任务'));
  chk('清空后「回收站」按钮消失', !afterPurge.trashBtn, String(afterPurge.trashBtn));
}

// ---------- 5. 旧链接兜底 ----------
await p.goto(B + '/automation?tab=tasks', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(2200);
const legacy = await p.evaluate(
  () => document.querySelector('[data-auto-views] button[aria-current="page"]')?.textContent.trim() ?? '',
);
chk('?tab=tasks 落「自动化」', legacy === '自动化', legacy);

await p.goto(B + '/tasks', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(2200);
const redirected = await p.evaluate(() => ({
  url: location.pathname + location.search,
  tab: document.querySelector('[data-auto-views] button[aria-current="page"]')?.textContent.trim() ?? '',
}));
chk('/tasks 重定向到自动化页签', redirected.url.includes('/automation') && redirected.tab === '自动化', redirected.url + ' → ' + redirected.tab);

// ---------- 6. 用户菜单入口改名 ----------
// 注意：不能在整个 body 里搜「定时任务」—— 表格「来源」列的值是「AI定时任务」，
// 合理存在。只查按钮文案。
await p.locator('button', { hasText: '平台运营' }).first().click().catch(() => {});
await p.waitForTimeout(800);
// 只在用户菜单容器里查（页面里还有个「+ 定时任务」动作按钮，那是合理的）
const menuBtns = await p.evaluate(() => {
  const all = [...document.querySelectorAll('button')];
  const profile = all.find((b) => b.textContent.trim() === '个人资料');
  const box = profile?.parentElement;
  return box ? [...box.querySelectorAll('button')].map((b) => b.textContent.trim()) : null;
});
chk('用户菜单已展开', Array.isArray(menuBtns) && menuBtns.length > 3, menuBtns ? menuBtns.join('/') : 'null');
chk(
  '用户菜单有「自动化」入口',
  !!menuBtns && menuBtns.includes('自动化'),
  menuBtns ? menuBtns.join('/') : 'null',
);
chk(
  '用户菜单无「定时任务」入口',
  !!menuBtns && !menuBtns.includes('定时任务'),
  menuBtns ? menuBtns.join('/') : 'null',
);

console.log('\n通过 ' + ok.length + ' / ' + (ok.length + bad.length));
ok.forEach((n) => console.log('  OK   ' + n));
if (bad.length) {
  console.log('\n失败：');
  bad.forEach((n) => console.log('  FAIL ' + n));
}
await br.close();
process.exit(bad.length ? 1 : 0);
