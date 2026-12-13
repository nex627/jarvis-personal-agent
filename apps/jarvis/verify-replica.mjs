/**
 * 贾维斯 docs/245 参赛原型视觉复刻 · 静态 + 真浏览器验收
 * 检查：手机框 / 在线绿点 / 四胶囊 / 用户气泡色 / 麦克风 / :root 外无 hex /
 *       脚本可解析 / 只调用已登记端点 / 胶囊真实行为。
 * 用法：cd apps/jarvis && node verify-replica.mjs
 * 前置：8904 应用 + 8787 平台 + 3001 引擎在跑（真浏览器部分）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP = process.env.APP_BASE || 'http://localhost:8904';
const BASE = process.env.PLATFORM_BASE || 'http://localhost:8787';
const html = fs.readFileSync(path.join(HERE, 'public', 'index.html'), 'utf8');
const results = [];
const ck = (name, ok, detail) => {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
};

// ── 静态检查 ─────────────────────────────────────────────────
const lines = html.split('\n');
const rootStart = lines.findIndex((l) => l.includes(':root {'));
const rootEnd = lines.findIndex((l, i) => i > rootStart && l.includes('}'));
const hexOutside = lines.map((l, i) => ({ n: i + 1, l }))
  .filter((x) => /#[0-9a-fA-F]{3,8}\b/.test(x.l) && !(x.n > rootStart + 1 && x.n <= rootEnd));
ck('hex 只在 :root 内', rootStart >= 0 && hexOutside.length === 0,
  hexOutside.length ? hexOutside.slice(0, 3).map((x) => x.n).join(',') : '合规');

const requiredIds = ['input', 'send', 'list', 'who', 'error', 'error-msg', 'loading', 'empty',
  'chat-title', 'logout-link', 'scroll', 'retry', 'cap-skill', 'cap-create', 'cap-brief',
  'cap-memory', 'toast', 'empty', 'menu-btn', 'more-btn', 'quick-menu', 'drawer',
  'drawer-backdrop', 'drawer-title', 'conv-new', 'nav-settings',
  'nav-memory', 'nav-todo', 'nav-tools', 'nav-skills'];
const missing = requiredIds.filter((id) => !html.includes(`id="${id}"`));
ck('验收 DOM id 齐全', missing.length === 0, missing.join(',') || '全部存在');

const js = html.slice(html.indexOf('<script>') + 8, html.lastIndexOf('</script>'));
let scriptOk = true;
try { new Function(js); } catch (e) { scriptOk = false; console.log('  script error:', e.message); }
ck('脚本可解析', scriptOk);

const caps = [...html.matchAll(/data-cap="([a-z]+)"/g)].map((m) => m[1]);
ck('四个胶囊齐全', ['skill', 'create', 'brief', 'memory'].every((c) => caps.includes(c)), caps.join(','));

// docs/256 C3：气泡色改为原型源码值 rgba(16,185,129,.14)（chat.tsx:1637），
// 白底叠加 ≈ rgb(222,245,237)，对应旧实测 #d4eee9 的「浅一档」。
const userBubble = /--user-bubble:\s*rgba\(16,\s*185,\s*129,\s*\.14\)/.exec(html);
ck('用户气泡用原型源码值 rgba(16,185,129,.14)', !!userBubble, userBubble?.[0] || '未定义');
ck('在线绿点存在', /\.status-dot\s*\{[^}]*background:\s*var\(--primary\)/.test(html));
ck('手机框 390px + 16px 圆角', /\.phone-frame\s*\{[^}]*width:\s*390px[^}]*border-radius:\s*16px/s.test(html));
// docs/256 C4：原型是单个 48 圆按钮，空输入=麦克风、有输入=发送（不接 ASR）
ck('单按钮双态（空输入麦克风 / 有输入发送）',
  /id="send"[^>]*class="voice"/.test(html)
  && /\.ico-send/.test(html) && /#send:not\(\.voice\)/.test(html)
  && /语音输入是二期能力/.test(js) && !/SpeechRecognition|MediaRecorder/.test(js));

const allowedPaths = ['/api/me', '/api/chat/info', '/api/chat/messages', '/api/chat/send',
  '/api/records', '/api/tasks', '/api/goals', '/api/apps', '/auth/start', '/logout',
  '/app.html', '/memory.html', '/todo.html', '/tools.html', '/settings.html', '/skills.html'];
// 去掉 // 行注释再扫，避免注释里的示例路径（/api/xxx）被误判成真实调用
const jsNoComments = js.split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
const called = [...jsNoComments.matchAll(/['"]((?:\/api\/[a-z/]+|\/auth\/start|\/logout|\/(?:app|memory|todo|tools|settings|skills)\.html)[^'"]*)['"]/g)]
  .map((m) => m[1].split('?')[0]);
const notAllowed = [...new Set(called)].filter((p) => !allowedPaths.some((a) => p === a || p.startsWith(a + '/')));
ck('只调用已登记端点', notAllowed.length === 0, notAllowed.join(',') || [...new Set(called)].join(','));

ck('app.html 数据视图保留', fs.existsSync(path.join(HERE, 'public', 'app.html')));
// docs/257：四域页已并入统一色板（旧的「不改 app.html」红线撤回）
ck('四域页已并入统一色板', fs.readFileSync(path.join(HERE, 'public', 'app.html'), 'utf8').includes('./tabs.css'));

// docs/247 + docs/256 C5：署名归一仍在代码层（UI 不再逐条显示署名，原型只显示时间）
ck('助手署名归一映射仍保留', /const ASSISTANT_DISPLAY_NAME\s*=\s*'贾维斯'/.test(js)
  && /LEGACY_ASSISTANT_NAME\s*=\s*'三施智造'/.test(js)
  && /sender === LEGACY_ASSISTANT_NAME \? ASSISTANT_DISPLAY_NAME/.test(js));
ck('今日简报来源署名未被覆盖', /sender_name:\s*'今日简报（本地汇总）'/.test(js));

// docs/256 C2/C4：视觉基准五项（源码 chat.tsx 数值）
ck('头部 logo 28×28 + 圆角 8', /\.brand-logo\s*\{[^}]*width:\s*28px[^}]*height:\s*28px[^}]*border-radius:\s*8px/s.test(html));
ck('头部状态文字为绿色', /\.brand\s+\.status\s*\{[^}]*color:\s*var\(--primary\)/s.test(html));
ck('头部左按钮 40×40 圆角 14 浅灰底', /\.icon-btn\s*\{[^}]*width:\s*40px[^}]*height:\s*40px[^}]*border-radius:\s*14px/s.test(html)
  && /\.icon-btn\s*\{[^}]*background:\s*var\(--border-strong\)/s.test(html));
ck('状态行只有「在线」，无「· 主对话」副标题', /<span class="status"><i class="status-dot"><\/i>在线<\/span>/.test(html));
ck('正文基座 15px', /body\s*\{[^}]*font:\s*15px\/1\.4/s.test(html) && /\.bubble\s*\{[^}]*font-size:\s*15px/s.test(html));
ck('消息间距 10 + 气泡圆角 16/右 4 + padding 12/16',
  /#list\s*\{[^}]*gap:\s*10px/s.test(html)
  && /\.bubble\s*\{[^}]*border-radius:\s*16px/s.test(html)
  && /\.bubble\s*\{[^}]*padding:\s*12px 16px/s.test(html)
  && /\.row\.user \.bubble\s*\{[^}]*border-bottom-right-radius:\s*4px/s.test(html));
ck('输入胶囊圆角 24 + 按钮 48', /\.composer\s*\{[^}]*border-radius:\s*24px/s.test(html)
  && /#send\s*\{[^}]*width:\s*48px[^}]*height:\s*48px/s.test(html));
ck('底部去掉分隔线与桌面脚注', !/\.foot-note/.test(html)
  && /\.dock\s*\{[^}]*background:\s*var\(--bg\)/s.test(html)
  && !/\.dock\s*\{[^}]*border-top/s.test(html));

// docs/252 v2：左上会话抽屉 / 右上快捷入口 / 技能页
const skillsHtml = fs.readFileSync(path.join(HERE, 'public', 'skills.html'), 'utf8');
const appHtml = fs.readFileSync(path.join(HERE, 'public', 'app.html'), 'utf8');
ck('skills.html 存在且引用共享外壳', fs.existsSync(path.join(HERE, 'public', 'skills.html'))
  && skillsHtml.includes('./tabs.css') && skillsHtml.includes('./tabs.js'));
ck('左上抽屉顶部含账号与设置', /id="drawer"[\s\S]*?id="who"[\s\S]*?id="nav-settings"/.test(html)
  && /id="drawer-account"|class="drawer-account"/.test(html));
ck('左上抽屉主体含当前会话与新建', /id="drawer-title"/.test(html) && /id="conv-new"/.test(html));
ck('左上抽屉底部含退出', /class="drawer-foot"[\s\S]*?id="logout-link"/.test(html));
ck('右上四个快捷入口', ['nav-memory', 'nav-todo', 'nav-tools', 'nav-skills']
  .every((id) => new RegExp(`id="quick-menu"[\\s\\S]*?id="${id}"`).test(html)));
ck('左右两个按钮不再打开同一个抽屉',
  /menu-btn'\)\.addEventListener\('click'[\s\S]{0,220}?drawer'\)\.classList\.toggle/.test(js)
  && /more-btn'\)\.addEventListener\('click'[\s\S]{0,260}?quick-menu'\)\.classList\.toggle/.test(js)
  && !/more-btn'\)\.addEventListener\('click',\s*\(\)\s*=>\s*\$\('drawer'\)\.classList\.toggle/.test(js));
ck('技能胶囊改为跳独立技能页', /function openSkills\(\)\s*\{\s*location\.href\s*=\s*APP_PREFIX\s*\+\s*'\/skills\.html';?\s*\}/.test(js)
  && !/id="skill-panel"/.test(html));
ck('技能页四行能力说明未丢', ['对话', 'query / getDateInfo', '记一笔 / 加待办 / 定目标', '创建技能（AnyApp）']
  .every((t) => skillsHtml.includes(t)));
ck('技能页 5 张卡且贾维斯置顶标主对话',
  /id="skill-main"[\s\S]{0,600}?主对话/.test(skillsHtml)
  && ['skill-wealth', 'skill-mind', 'skill-health', 'skill-assistant'].every((id) => skillsHtml.includes(`id="${id}"`))
  && skillsHtml.indexOf('id="skill-main"') < skillsHtml.indexOf('id="skill-wealth"'));
ck('四技能落到对应 domain', ['wealth', 'mind', 'health', 'assistant']
  .every((d) => skillsHtml.includes(`data-domain="${d}"`) && skillsHtml.includes(`app.html?domain=${d}`)));
ck('四域页按 domain 显示技能名', /URLSearchParams\(location\.search\)\.get\('domain'\)/.test(appHtml)
  && /SKILL_NAMES\[/.test(appHtml) && appHtml.includes('id="skill-title"')
  && appHtml.includes('id="skill-badge"'));
ck('二期入口如实标注', /创建技能（二期）/.test(skillsHtml) && /技能商店（二期）/.test(skillsHtml)
  && /本期未做/.test(skillsHtml));
ck('原八行入口全部有归属', ['账号', '会话', '记忆', '待办', '工具', '设置', '数据视图', '退出']
  .every((t) => html.includes(t) || skillsHtml.includes(t)));

// ── 真浏览器检查 ─────────────────────────────────────────────
let browser;
try {
  browser = await chromium.launch({ headless: true, channel: 'chrome' });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push(String(e).slice(0, 140)));

  const login = await ctx.request.post(`${BASE}/dev/login`, {
    data: { username: 'dev_admin', org_id: 'sanshi' },
  });
  ck('平台前台登录', login.ok(), `HTTP ${login.status()}`);

  await page.goto(`${APP}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#input', { timeout: 20_000 });
  await page.waitForSelector('#loading.hidden', { timeout: 20_000 }).catch(() => {});

  const frame = await page.locator('.phone-frame').boundingBox();
  ck('桌面手机框居中', !!frame && Math.round(frame.width) === 390 && frame.x > 300,
    frame ? `x=${Math.round(frame.x)} w=${Math.round(frame.width)} h=${Math.round(frame.height)}` : '无');

  const dot = page.locator('.status-dot');
  ck('在线绿点可见', await dot.isVisible().catch(() => false));
  const capCount = await page.locator('[data-cap]').count();
  ck('四个胶囊可见', capCount === 4, `实测 ${capCount}`);

  const bubbleColor = await page.evaluate(() => {
    const d = document.createElement('div');
    d.className = 'row user';
    const b = document.createElement('div');
    b.className = 'bubble';
    d.appendChild(b);
    document.body.appendChild(d);
    const c = getComputedStyle(b).backgroundColor;
    d.remove();
    return c;
  });
  ck('用户气泡实测为原型 rgba', /rgba\(16,\s*185,\s*129,\s*0?\.14\)/.test(bubbleColor), bubbleColor);

  // docs/256 C2/C3/C4 几何实测（不只读 CSS 文本）
  const headLogo = await page.locator('.brand-logo').boundingBox();
  ck('头部 logo 实测 28×28',
    !!headLogo && Math.round(headLogo.width) === 28 && Math.round(headLogo.height) === 28,
    headLogo ? `${Math.round(headLogo.width)}×${Math.round(headLogo.height)}` : '无');
  const statusColor = await page.locator('.brand .status').evaluate((el) => getComputedStyle(el).color);
  ck('在线状态实测为绿色', /rgb\(16,\s*185,\s*129\)/.test(statusColor), statusColor);
  const menuBox = await page.locator('#menu-btn').boundingBox();
  ck('左上按钮实测 40×40',
    !!menuBox && Math.round(menuBox.width) === 40 && Math.round(menuBox.height) === 40,
    menuBox ? `${Math.round(menuBox.width)}×${Math.round(menuBox.height)}` : '无');
  const capBox = await page.locator('#cap-skill').boundingBox();
  ck('胶囊实测高度 ≥34', !!capBox && capBox.height >= 34, capBox ? capBox.height.toFixed(1) : '无');
  const sendBox = await page.locator('#send').boundingBox();
  ck('发送位实测 48×48',
    !!sendBox && Math.round(sendBox.width) === 48 && Math.round(sendBox.height) === 48,
    sendBox ? `${Math.round(sendBox.width)}×${Math.round(sendBox.height)}` : '无');
  const geo = await page.evaluate(() => {
    const list = getComputedStyle(document.getElementById('list'));
    const input = getComputedStyle(document.getElementById('input'));
    const composer = getComputedStyle(document.querySelector('.composer'));
    return { gap: list.rowGap || list.gap, inputFont: input.fontSize, composerRadius: composer.borderRadius };
  });
  ck('消息间距实测 10px', geo.gap === '10px', geo.gap);
  ck('输入文字实测 15px', geo.inputFont === '15px', geo.inputFont);
  ck('输入胶囊实测圆角 24px', geo.composerRadius === '24px', geo.composerRadius);
  ck('无桌面脚注', (await page.locator('.foot-note').count()) === 0);

  // docs/252 v2：左上会话抽屉 / 右上快捷入口互不干扰
  await page.click('#menu-btn');
  ck('左上按钮打开会话抽屉', await page.locator('#drawer').isVisible()
    && !(await page.locator('#quick-menu').isVisible()));
  ck('抽屉顶部可见账号与设置', await page.locator('#drawer #who').isVisible()
    && await page.locator('#drawer #nav-settings').isVisible());
  ck('抽屉主体可见当前会话与新建', await page.locator('#drawer #drawer-title').isVisible()
    && await page.locator('#drawer #conv-new').isVisible());
  ck('抽屉底部可见退出', await page.locator('#drawer #logout-link').isVisible());
  // 抽屉占左侧 82%，点遮罩右侧空白区（中心点会被抽屉拦截）
  await page.click('#drawer-backdrop', { position: { x: 360, y: 400 } });
  ck('点击遮罩关闭抽屉', !(await page.locator('#drawer').isVisible()));

  await page.click('#more-btn');
  const quickCount = await page.locator('#quick-menu a').count();
  const quickLabels = await page.locator('#quick-menu a').evaluateAll((els) => els.map((e) => e.textContent.trim()));
  ck('右上按钮打开五个快捷入口（docs/255 加概览）', await page.locator('#quick-menu').isVisible()
    && quickCount === 5
    && ['概览', '记忆', '待办', '工具', '技能'].every((t) => quickLabels.some((l) => l.includes(t)))
    && !(await page.locator('#drawer').isVisible()), quickLabels.join('/'));

  // 单按钮双态：空输入时点它是语音提示（不造假）
  await page.fill('#input', '');
  await page.click('#send');
  ck('空输入点发送位提示语音二期', /二期/.test((await page.locator('#toast').innerText()) || ''));
  await page.click('#cap-create');
  ck('创建技能提示 AnyApp 二期', /AnyApp/.test((await page.locator('#toast').innerText()) || ''));

  // 今日简报用真三表数据
  await page.click('#cap-brief');
  await page.waitForFunction(() => /今日简报/.test(document.querySelector('#list')?.innerText || ''),
    { timeout: 10_000 }).catch(() => {});
  const brief = await page.locator('#list').innerText();
  ck('今日简报来自真实三表', /今天记了\s*\d+\s*条/.test(brief) && /待办\s*\d+\s*项/.test(brief),
    brief.slice(-120).replace(/\n/g, ' '));

  // docs/256 C5：时间戳手机语感，页面不挂账号名/署名（原型 chat.tsx 只显示时间）
  const allMeta = await page.locator('.row .meta').allTextContents();
  const clockMeta = allMeta.filter((t) => !/发送中|正在回复/.test(t));
  ck('时间戳不挂账号名/署名',
    clockMeta.length > 0 && clockMeta.every((t) => !/dev_admin|三施智造|贾维斯/.test(t)),
    clockMeta.slice(0, 2).join(' | ') || '无');
  ck('时间戳为手机语感（上午|下午 h:mm）',
    clockMeta.some((t) => /^(上午|下午) \d{1,2}:\d{2}$/.test(t.trim())
      || /^\d{1,2}\/\d{1,2} (上午|下午) \d{1,2}:\d{2}$/.test(t.trim())),
    clockMeta.slice(0, 3).join(' | '));

  // docs/252 v2：技能胶囊 → 技能页 → 四域数据
  await page.click('#cap-skill');
  await page.waitForURL(/\/skills\.html/, { timeout: 10_000 });
  await page.waitForSelector('#wrap:not(.hidden)', { timeout: 20_000 }).catch(() => {});
  ck('技能胶囊跳到技能页', /\/skills\.html/.test(page.url()), page.url());
  // docs/262：技能中心升级，卡片从 6 张变 10 张（主对话 hero + 养花 hero + 4 四域 tile + 4 可装卡）。
  // docs/265 §11：那 4 张「可装技能」其实是 AnyApp，已撤下（可装应为 0）。
  // docs/265 §11 补充：「我的应用」分组下面直接列应用（apps.html 列表页已删），不再放同名 hero。
  await page.waitForSelector('.sk-tile[href*="app-view.html"]', { timeout: 8_000 }).catch(() => {});
  const skHero = await page.locator('.sk-hero').count();
  const skDomain = await page.locator('.sk-tile[href^="./app.html"]').count();
  const skApps = await page.locator('.sk-tile[href*="app-view.html"]').count();
  const skAll = await page.locator('.sk-tile[href="./apps.html"]').count();
  const skStore = await page.locator('.sk-tile[data-skill]').count();
  // 注意：本脚本用 dev_admin 登录，只能看到内置 4 个 app（用户自建的看不到），
  // 所以应用卡数量按 >= 4 断言，不写死 5。
  ck('技能页 2 hero + 4 四域 + 应用列表可见', skHero === 2 && skDomain === 4 && skApps >= 4,
    `hero ${skHero} / 域 ${skDomain} / 应用 ${skApps}`);
  ck('「我的应用」分组不再放同名入口卡', skAll === 0 && skStore === 0,
    `apps.html 入口 ${skAll} / 可装 ${skStore}`);
  ck('技能页贾维斯标主对话', /主对话/.test(await page.locator('#skill-main').innerText()));
  ck('技能页有养花入口', await page.locator('#skill-garden').isVisible().catch(() => false));

  await page.click('#skill-wealth');
  await page.waitForURL(/domain=wealth/, { timeout: 10_000 });
  await page.waitForSelector('#panel-wealth', { timeout: 20_000 }).catch(() => {});
  ck('财富技能跳到四域页并带 domain', /domain=wealth/.test(page.url()), page.url());
  // docs/257：标题=域，徽章=技能
  ck('四域页显示财富标题 + 技能徽章',
    (await page.locator('#skill-title').innerText()).trim() === '财富'
    && (await page.locator('#skill-badge').innerText()).trim() === '技能');

  ck('无前端脚本异常', errs.length === 0, errs.slice(0, 3).join(' | ') || '无');
} catch (e) {
  ck('真浏览器流程异常', false, String(e?.message || e).slice(0, 200));
} finally {
  if (browser) await browser.close();
}

console.log('RESULT', results.filter(Boolean).length + '/' + results.length);
process.exit(results.every(Boolean) ? 0 : 1);
