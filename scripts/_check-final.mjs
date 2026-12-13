// 验收 docs/201 §13（去掉「创建自动化」入口）+ §14（cron 按任务时区算）
// 会真实创建一条定时任务（cron 0 3 1 1 *，2027-01-01，不会触发），验完彻底删除。
import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';
import path from 'node:path';

const EXE = path.join(
  process.env.LOCALAPPDATA,
  'ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-win64/chrome-headless-shell.exe',
);
const OUT = path.join(process.cwd(), '.shots', 'final');
const NAME = `验收时区任务-${String(Date.now()).slice(-6)}`;

const pass = [];
const fail = [];
const chk = (label, ok, extra = '') => {
  (ok ? pass : fail).push(label + (ok || !extra ? '' : `（${extra}）`));
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${ok || !extra ? '' : ` — ${extra}`}`);
};

const sql = (code) =>
  execFileSync('docker', ['exec', 'sanshi-engine', 'node', '-e', code], {
    encoding: 'utf8',
  }).trim();

// ---------- 0. API 建任务（前端表单结构复杂，创建走真实接口） ----------
const login = await fetch('http://127.0.0.1:8787/api/auth/login', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ username: 'niuguangzu', password: 'admin123' }),
});
const cookie = (login.headers.getSetCookie?.() ?? [])
  .map((c) => c.split(';')[0])
  .join('; ');
chk('登录成功', login.status === 200 && !!cookie);

const created = await fetch('http://127.0.0.1:8787/api/tasks', {
  method: 'POST',
  headers: { 'content-type': 'application/json', cookie },
  body: JSON.stringify({
    prompt: `${NAME}：每天早上九点把昨天的新询盘汇总一条发我`,
    schedule_type: 'cron',
    schedule_value: '0 3 1 1 *',
  }),
});
const createdBody = await created.json().catch(() => ({}));
const taskId = createdBody.taskId;
chk('创建定时任务成功', created.status === 200 && !!taskId, `${created.status}`);

// ---------- 1. 库里 next_run 必须是北京时间 03:00 ----------
const row1 = JSON.parse(
  sql(`const D=require('better-sqlite3');const db=new D('/app/data/db/messages.db',{readonly:true});
console.log(JSON.stringify(db.prepare("select id,next_run,timezone,schedule_value from scheduled_tasks where id='${taskId}'").get()));`),
);
chk(
  'timezone 落库为 Asia/Shanghai',
  row1?.timezone === 'Asia/Shanghai',
  String(row1?.timezone),
);
chk(
  'next_run = 2026-12-31T19:00:00.000Z（=北京 2027-01-01 03:00）',
  row1?.next_run === '2026-12-31T19:00:00.000Z',
  String(row1?.next_run),
);

const browser = await chromium.launch({ executablePath: EXE });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });

try {
  // ---------- 2. 页面：入口与列 ----------
  await page.goto('http://127.0.0.1:8787/login', { waitUntil: 'domcontentloaded' });
  await page.locator('input[type="text"], input[name="username"]').first().fill('niuguangzu');
  await page.locator('input[type="password"]').first().fill('admin123');
  await page.locator('button[type="submit"]').first().click();
  await page.waitForTimeout(2600);

  await page.goto('http://127.0.0.1:8787/automation?tab=running', {
    waitUntil: 'domcontentloaded',
  });
  // §15 之后页签在顶栏（BusinessSubNav），页内不再有 data-auto-views
  await page.waitForSelector('nav[aria-label="自动化板块导航"]', { timeout: 20000 });
  await page.waitForTimeout(2000);

  const tabs = await page
    .locator('nav[aria-label="自动化板块导航"] a')
    .allInnerTexts();
  chk('顶栏页签 2 个（自动化 / 运行记录）', tabs.join('|') === '自动化|运行记录', tabs.join(' / '));

  const noCreate = await page.getByRole('button', { name: '创建自动化' }).count();
  chk('页面无「创建自动化」按钮', noCreate === 0, String(noCreate));

  const newTaskBtn = page.locator('[data-auto-new-task]');
  chk('页头有唯一的「定时任务」主按钮', (await newTaskBtn.count()) === 1);

  const headers = await page.locator('table thead th').allInnerTexts();
  chk('表头无「来源」列', !headers.includes('来源'), headers.join(' / '));
  chk('表头 8 列', headers.length === 8, `${headers.length}: ${headers.join(' / ')}`);

  const bodyText = await page.evaluate(() => document.body.innerText);
  chk('页面不再出现「模板只是预填」', !bodyText.includes('模板只是预填'));

  // ---------- 3. 页面显示的下次执行是本地 03:00 ----------
  const nextCell = await page.evaluate((name) => {
    const tr = [...document.querySelectorAll('table tbody tr')].find((r) =>
      r.innerText.includes(name),
    );
    if (!tr) return null;
    return [...tr.querySelectorAll('td')].map((td) => td.innerText.trim());
  }, NAME);
  chk('清单出现该任务', !!nextCell, JSON.stringify(nextCell));
  chk(
    '「下次执行」显示 2027-01-01 03:00',
    !!nextCell && nextCell.some((c) => c.includes('2027-01-01 03:00')),
    nextCell ? nextCell.join(' | ') : '',
  );

  // ---------- 4. PATCH 改频率后仍按任务时区算 ----------
  // PATCH 有乐观锁：必须带上当前 revision（否则 428）
  const revRow = JSON.parse(
    sql(`const D=require('better-sqlite3');const db=new D('/app/data/db/messages.db',{readonly:true});
console.log(JSON.stringify(db.prepare("select revision from scheduled_tasks where id='${taskId}'").get()));`),
  );
  const patched = await fetch(`http://127.0.0.1:8787/api/tasks/${taskId}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({
      schedule_value: '0 9 * * *',
      expected_revision: revRow.revision,
    }),
  });
  chk('PATCH 改 cron 成功', patched.status === 200, String(patched.status));
  const row2 = JSON.parse(
    sql(`const D=require('better-sqlite3');const db=new D('/app/data/db/messages.db',{readonly:true});
console.log(JSON.stringify(db.prepare("select next_run,schedule_value,timezone from scheduled_tasks where id='${taskId}'").get()));`),
  );
  // 北京 09:00 = 01:00Z（次日的 09:00 → 当天 01:00Z）
  const tzOffsetOk =
    row2?.next_run && new Date(row2.next_run).getUTCHours() === 1;
  chk(
    'PATCH 后 next_run 的 UTC 小时为 01（=北京 09:00）',
    !!tzOffsetOk,
    `${row2?.next_run}（${row2?.schedule_value}）`,
  );

  await page.screenshot({ path: path.join(OUT, 'list.png') });
} finally {
  await browser.close();
  const cleaned = sql(`
const D=require('better-sqlite3');const db=new D('/app/data/db/messages.db');
db.prepare("delete from scheduled_tasks where id='${taskId}'").run();
db.prepare("delete from scheduled_tasks where prompt like '验收时区任务-%'").run();
console.log('automations', db.prepare('select count(*) c from business_automations').get().c,
  '| tasks', db.prepare('select count(*) c from scheduled_tasks').get().c);
`);
  console.log('\n清理:', cleaned);
  console.log(`\n通过 ${pass.length} / ${pass.length + fail.length}`);
  if (fail.length) {
    console.log('FAIL:');
    fail.forEach((f) => console.log('  - ' + f));
    process.exitCode = 1;
  }
}
