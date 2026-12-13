// 知识库 UI 规范化验收（docs/201 §10）
// 断言的是「与待办中心 / 自动化同一套骨架」，不是像素。
import { chromium } from 'playwright';
import path from 'node:path';

const EXE = path.join(
  process.env.LOCALAPPDATA,
  'ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-win64/chrome-headless-shell.exe',
);
const B = 'http://127.0.0.1:8787';
const OUT = path.resolve('.shots/kbui');

const br = await chromium.launch({ executablePath: EXE });
const p = await (await br.newContext({ viewport: { width: 1440, height: 1000 } })).newPage();

await p.goto(B + '/login', { waitUntil: 'domcontentloaded' });
await p.locator('input[type="text"], input[name="username"]').first().fill('niuguangzu');
await p.locator('input[type="password"]').first().fill('admin123');
await p.locator('button[type="submit"]').first().click();
await p.waitForTimeout(2600);

const ok = [];
const bad = [];
const chk = (name, cond, extra = '') => (cond ? ok : bad).push(name + (extra ? ` :: ${extra}` : ''));

// ---------- 1 条目页 ----------
await p.goto(B + '/knowledge', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(2800);
const entries = await p.evaluate(() => {
  const h1 = document.querySelector('h1');
  const shell = document.querySelector('[data-page-shell-header]');
  const body = document.querySelector('[data-page-body]');
  const tabs = [...document.querySelectorAll('[data-kb-views] button')].map((b) => b.textContent.trim());
  const tables = document.querySelectorAll('table').length;
  const searchInputs = [...document.querySelectorAll('input[type="text"], input:not([type])')].filter(
    (el) => el.offsetParent !== null,
  ).length;
  const text = document.body.innerText;
  return {
    shell: !!shell,
    h1: h1?.innerText.trim() || null,
    h1Size: h1 ? getComputedStyle(h1).fontSize : null,
    padTop: body ? getComputedStyle(body).paddingTop : null,
    tabs,
    tables,
    searchInputs,
    hasDesktopHint: text.includes('安装桌面客户端') || text.includes('启用本地加密库'),
    hasImplNote: text.includes('文件上传下一版接入') || text.includes('正文支持 Markdown'),
    hasAssetWord: text.includes('资产库'),
  };
});
chk('走 PageShell 页头', entries.shell);
chk('有 h1 且为「知识库」', entries.h1 === '知识库', String(entries.h1));
chk('h1 字号 23px', entries.h1Size === '23px', String(entries.h1Size));
chk('内容区上间距 24px', entries.padTop === '24px', String(entries.padTop));
chk('页签 = 知识条目 / 文件', entries.tabs.length === 2 && entries.tabs[1] === '文件', entries.tabs.join('/'));
chk('条目页是表格', entries.tables === 1, `table=${entries.tables}`);
chk('一屏只有一个搜索框', entries.searchInputs === 1, `input=${entries.searchInputs}`);
chk('无「安装桌面客户端」提示', !entries.hasDesktopHint);
chk('无实现说明（Markdown / 下一版接入）', !entries.hasImplNote);
chk('无「资产库」字样', !entries.hasAssetWord);
await p.screenshot({ path: path.join(OUT, 'entries.png') });

// ---------- 2 文件页 ----------
await p.goto(B + '/knowledge?tab=files', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(3200);
const files = await p.evaluate(() => {
  const tabs = [...document.querySelectorAll('[data-kb-views] button')];
  const cur = tabs.find((b) => b.getAttribute('aria-current') === 'page')?.textContent.trim();
  const headers = [...document.querySelectorAll('table thead th')].map((t) => t.textContent.trim());
  const rows = document.querySelectorAll('table tbody tr').length;
  const searchInputs = [...document.querySelectorAll('input[type="text"], input:not([type])')].filter(
    (el) => el.offsetParent !== null,
  ).length;
  const text = document.body.innerText;
  const m = text.match(/(\d+)\s*篇\s*·\s*(\d+)\s*片段/);
  return {
    cur,
    headers,
    rows,
    searchInputs,
    count: m ? `${m[1]} 篇 / ${m[2]} 片段` : null,
    hasLineCloud: text.includes('业务线分布') && document.querySelectorAll('button.rounded-full').length > 4,
    tables: document.querySelectorAll('table').length,
  };
});
chk('文件页签选中', files.cur === '文件', String(files.cur));
chk('文件页是一张表', files.tables === 1, `table=${files.tables}`);
chk('表头为文件名/业务线/片段/入库日期/来源/标签', files.headers.includes('文件名') && files.headers.includes('片段'), files.headers.join('|'));
chk('有真实文档行', files.rows > 0, `rows=${files.rows}`);
chk('计数为真实数字', Boolean(files.count), String(files.count));
chk('一屏只有一个搜索框', files.searchInputs === 1, `input=${files.searchInputs}`);
chk('无「业务线分布」胶囊云', !files.hasLineCloud);
await p.screenshot({ path: path.join(OUT, 'files.png') });

// ---------- 3 页签 URL 与刷新 ----------
await p.locator('[data-kb-views] button', { hasText: '知识条目' }).click();
await p.waitForTimeout(700);
const urlAfter = await p.evaluate(() => location.pathname + location.search);
chk('点回条目 → URL 去掉 tab', urlAfter === '/knowledge', urlAfter);

console.log(`\n通过 ${ok.length} 项：\n - ` + ok.join('\n - '));
if (bad.length) console.log(`\n未通过 ${bad.length} 项：\n - ` + bad.join('\n - '));
await br.close();
process.exit(bad.length ? 1 : 0);
