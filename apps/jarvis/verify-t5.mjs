/**
 * 贾维斯 T5 页面验收（docs/243 §6）
 *
 * 前置：8904 应用在跑（start-jarvis.cmd 托管）。
 * 用法：node apps/jarvis/verify-t5.mjs
 *
 * 覆盖：页面可达 / 四 tab 齐备 / 213 视觉红线 / 一屏一个实底主按钮 /
 *       脚本可解析 / 前端只调用服务端真实存在的端点 / 空态文案合规。
 * 说明：登录态下的交互（记一笔、勾选待办）需要真浏览器 + 平台票据，
 *       由 verify-mvp.mjs / verify-t3t4.mjs 覆盖接口语义后人工点检，本脚本不伪造会话。
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP = process.env.APP_BASE || 'http://127.0.0.1:8904';

const results = [];
const ck = (name, ok, detail) => {
  results.push(Boolean(ok));
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
};

const appFile = path.join(HERE, 'public', 'app.html');
const indexFile = path.join(HERE, 'public', 'index.html');
const skillsFile = path.join(HERE, 'public', 'skills.html');
const appHtml = fs.readFileSync(appFile, 'utf8');
const indexHtml = fs.readFileSync(indexFile, 'utf8');
// docs/252 v2：四域入口从对话页降为二级——对话页 → 技能页 → 四域页。
const skillsHtml = fs.readFileSync(skillsFile, 'utf8');

// ── 1. 页面可达 ────────────────────────────────────────────────
const page = await fetch(`${APP}/app.html`).catch(() => null);
const pageText = page ? await page.text() : '';
ck('GET /app.html 返回 200', page?.status === 200, `HTTP ${page?.status ?? 0}`);
ck('/app.html 由服务端返回同一份文件', pageText === appHtml, `${Buffer.byteLength(pageText)} bytes`);
const home = await fetch(`${APP}/`).catch(() => null);
ck('对话页仍可达（未被替换）', home?.status === 200 && /class="row|id="list"/.test(await home.text?.() ?? ''), `HTTP ${home?.status ?? 0}`);

// ── 2. 四 tab + 入口互链 ───────────────────────────────────────
const tabs = [...appHtml.matchAll(/data-tab="([a-z]+)"/g)].map((m) => m[1]);
ck('四 tab 齐备且不重复', new Set(tabs).size === 4 && ['wealth', 'mind', 'health', 'assistant'].every((t) => tabs.includes(t)), tabs.join(','));
ck('四 panel 齐备', ['wealth', 'mind', 'health', 'assistant'].every((t) => appHtml.includes(`data-panel="${t}"`)));
ck('对话页有「四域」二级入口（经技能页）',
  /href="\.\/skills\.html"/.test(indexHtml)
  && /href="\.\/app\.html\?domain=(?:wealth|mind|health|assistant)"/.test(skillsHtml));
// docs/257：四域页是技能页的下一级，返回键回技能页；对话入口在技能页首卡。
ck('四域页有回技能页入口', /href="\.\/skills\.html"[^>]*id="back-skill"|id="back-skill"[^>]*href="\.\/skills\.html"/.test(appHtml)
  && /href="\.\/index\.html"[^>]*id="skill-main"/.test(skillsHtml));

// ── 3. 统一视觉红线（docs/257：四域页并入 tabs.css 色板） ────
const styleBlock = /<style>([\s\S]*?)<\/style>/.exec(appHtml)?.[1] || '';
ck('四域页共用 tabs.css 外壳', /<link rel="stylesheet" href="\.\/tabs\.css">/.test(appHtml)
  && /class="phone-frame"/.test(appHtml));

const hexInStyle = [...styleBlock.matchAll(/#[0-9a-fA-F]{3,8}\b/g)].map((m) => m[0]);
ck('内联样式零硬编码色值（色源只在 tabs.css :root）', hexInStyle.length === 0, hexInStyle.join(',') || '0 处');

const legacyHex = ['#faf8f2', '#1e3a5f', '#a1743a', '#f5efe2', '#e3ddcf'];
const legacyHit = legacyHex.filter((c) => appHtml.toLowerCase().includes(c));
ck('不残留 docs/213 旧色板', legacyHit.length === 0, legacyHit.join(',') || '0 处');

ck('不定义第二套强调色（--primary 只在 tabs.css）', !/--primary\s*:/.test(styleBlock));
ck('不使用紫色（用户 2026-12-06 已否决）', !/--violet/.test(styleBlock));

const ALLOWED_PX = new Set(['10', '11', '12', '13', '14', '16', '19', '20', '22']);
const sizes = [...new Set([...styleBlock.matchAll(/font-size:\s*([0-9.]+)px/g)].map((m) => m[1]))];
const badSizes = sizes.filter((s) => !ALLOWED_PX.has(s));
ck('字号只用统一样式档位', badSizes.length === 0, `用 ${sizes.sort((a, b) => a - b).join(',')}` + (badSizes.length ? ` 越界:${badSizes.join(',')}` : ''));

const ALLOWED_R = new Set(['4px', '9px', '999px', '50%', '4px 4px 0 0']);
const radii = [...new Set([...styleBlock.matchAll(/border-radius:\s*([^;]+);/g)].map((m) => m[1].trim()))];
const badR = radii.filter((r) => !ALLOWED_R.has(r) && !r.includes('var('));
ck('圆角只来自 tokens / 4·9·999·50%', badR.length === 0, `用 ${radii.join(' / ')}` + (badR.length ? ` 越界:${badR.join(',')}` : ''));

// info 零删减（docs/257 §3）：13 张实数据卡 + 6 张「这一期不做」全部在
const MUST_TEXT = ['本月收支', '近 6 个月净流入', '最近记录', '在追的目标', '近 7 天记录节奏', '用药与健康提醒',
  '待办', '有日期的待办', '目标', '已完成', '快速动作',
  '资产总览', '预警信号', '学习进度', '偏差检测', '睡眠与体能', '情绪状态'];
const missingCard = MUST_TEXT.filter((t) => !appHtml.includes(`'${t}'`));
ck('docs/257 §3 的 17 块内容全在（零删减）', missingCard.length === 0, missingCard.join(',') || '17/17');

// ── 4. 一屏一个实底主按钮 ─────────────────────────────────────
// 页头 1 个实底主按钮；表单内的保存按钮都在 .form（默认 display:none）里，
// 且打开表单时隐藏页头那个 —— 任一时刻可见的实底按钮恒为 1。
const bodyHtml = appHtml.slice(appHtml.indexOf('<body>'), appHtml.indexOf('<script>'));
const formBlocks = [...bodyHtml.matchAll(/<form[\s\S]*?<\/form>/g)].map((m) => m[0]);
const PRIMARY_ATTR = /class="[^"]*\bprimary\b[^"]*"/g;
const filledInForms = formBlocks.reduce((n, f) => n + (f.match(PRIMARY_ATTR) || []).length, 0);
const filledOutside = (bodyHtml.match(PRIMARY_ATTR) || []).length - filledInForms;
ck('表单之外的实底主按钮恰好 1 个（页头 ＋）', filledOutside === 1, `实测 ${filledOutside}`);
const addBtn = /<button[^>]*id="btn-add"[^>]*>/.exec(bodyHtml)?.[0] || '';
ck('页头 ＋ 是实底主按钮', /class="[^"]*\bprimary\b[^"]*"/.test(addBtn)
  && styleBlock.includes(".icon-btn.add.primary") && /background:[ ]*var[(]--primary[)]/.test(styleBlock), addBtn.slice(0, 80));
ck('表单内实底按钮都在 form 内（默认隐藏）', filledInForms >= 1 && formBlocks.length >= 3, `form 内 ${filledInForms} 个 / form ${formBlocks.length} 个`);
ck('表单默认隐藏', /\.form\s*\{[^}]*display:\s*none/.test(styleBlock));
ck('打开表单时隐藏页头主按钮', /btn-add'\)\.style\.visibility\s*=\s*'hidden'/.test(appHtml));
ck('关闭表单时恢复页头主按钮', /btn-add'\)\.style\.visibility\s*=\s*''|btn-add'\)\.style\.visibility\s*=\s*""/.test(appHtml));

// ── 5. 脚本语法 ───────────────────────────────────────────────
const scriptBlocks = [...appHtml.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
ck('页面脚本块存在', scriptBlocks.length > 0, `${scriptBlocks.length} 块`);
let parseErr = '';
for (const code of scriptBlocks) {
  try { new vm.Script(code); } catch (e) { parseErr = String(e.message || e); }
}
ck('页面脚本可解析（无语法错误）', !parseErr, parseErr.slice(0, 120));

// ── 6. 前端只调用真实存在的端点 ───────────────────────────────
const serverSrc = fs.readFileSync(path.join(HERE, 'server.mjs'), 'utf8');
const usedPaths = [...new Set([...appHtml.matchAll(/api\('(\/api\/[a-z/]+)/g)].map((m) => m[1]))];
const declared = new Set([...serverSrc.matchAll(/p === '(\/api\/[a-z/]+)'/g)].map((m) => m[1]));
const tableRoute = /\/api\\\/\(records\|goals\|tasks\)/.test(serverSrc);
const missing = usedPaths.filter((p) => !declared.has(p) && !(tableRoute && /^\/api\/(records|goals|tasks)$/.test(p)));
ck('前端调用的端点均在服务端登记', missing.length === 0, `用 ${usedPaths.join(',')}` + (missing.length ? ` 缺:${missing.join(',')}` : ''));

// ── 7. 空态文案合规（禁「暂无数据 / 待接入」） ─────────────────
const banned = ['暂无数据', '待接入', '敬请期待', 'coming soon'];
const hit = banned.filter((w) => appHtml.includes(w));
ck('空态不使用敷衍文案', hit.length === 0, hit.join(',') || '0 处');
ck('空态说清「为什么没有」和「下一步」', /class: 'why'/.test(appHtml) && /class: 'next'/.test(appHtml));

// ── 8. 数据隔离提示与只增不改口径 ─────────────────────────────
ck('页脚标明数据归属', /数据只属于当前账号|的数据/.test(appHtml));
ck('没有任何 PUT/DELETE 调用（一期只增不改）', !/method:\s*'(PUT|DELETE)'/.test(appHtml));

console.log('RESULT', results.filter(Boolean).length + '/' + results.length);
// 用 exitCode 而不是 process.exit：Windows 下 fetch 的 keep-alive 句柄未释放时
// 强制退出会触发 libuv 断言（UV_HANDLE_CLOSING），退出码被改成 127。
process.exitCode = results.every(Boolean) ? 0 : 1;
