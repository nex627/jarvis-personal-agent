/**
 * 贾维斯 MVP v2 · 真浏览器验收（自建对话界面，无 iframe）
 * 走完整链路：平台前台登录 → 授权 → 应用回调 → 自建界面载入 → 发消息 → 轮询拿到回复。
 * 用法：node apps/jarvis/verify-mvp.mjs
 * 前置：8787 平台（含 embed.mjs 授权 bug 修复）+ 3001 引擎 + 8904 应用 均在跑。
 */
import { chromium } from 'playwright';

const BASE = process.env.PLATFORM_BASE || 'http://localhost:8787';
const APP = process.env.APP_BASE || 'http://localhost:8904';
const REPLY_TIMEOUT_MS = Number(process.env.REPLY_TIMEOUT_MS || 120_000);

const results = [];
const ck = (name, ok, detail) => {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
};

const browser = await chromium.launch({ headless: true, channel: 'chrome' });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e).slice(0, 160)));

try {
  // 1. 前台用户身份注入（sanshi 组织、dev_admin=u_dev_admin）。
  //    应用授权走前台会话 base_sid，不是后台 base_console_sid——
  //    后台账号按平台设计进不了用户端对话（server.mjs:114），不能拿它验。
  const login = await ctx.request.post(`${BASE}/dev/login`, {
    data: { username: 'dev_admin', org_id: 'sanshi' },
  });
  const loginBody = await login.json().catch(() => ({}));
  ck('前台用户登录', login.ok() && loginBody.ok, `HTTP ${login.status()} org=${loginBody.user?.org_id} uid=${loginBody.user?.user_id}`);

  // 2. 打开应用：无会话自动跳授权并回调
  await page.goto(`${APP}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#input', { timeout: 20_000 }).catch(() => {});
  const who = (await page.locator('#who').textContent().catch(() => '')) || '';
  ck('应用授权回落到首页', page.url().startsWith(APP), page.url());
  ck('页面显示账号归属', !!who.trim(), who || '(空)');

  // 3. 自建界面：不允许 iframe
  const iframeCount = await page.locator('iframe').count();
  ck('页面无 iframe', iframeCount === 0, `iframe 数量 ${iframeCount}`);

  const title = ((await page.locator('#chat-title').textContent().catch(() => '')) || '').trim();
  ck('会话标题已美化（无内部 id）', !/^b_[a-z]+_/.test(title), title || '(空)');

  const input = page.locator('#input');
  const sendBtn = page.locator('#send');
  ck('自建输入框可见', await input.isVisible().catch(() => false));
  ck('发送按钮可点', await sendBtn.isEnabled().catch(() => false));

  const errVisible = await page.locator('#error').isVisible().catch(() => false);
  const errMsg = (await page.locator('#error-msg').textContent().catch(() => '')) || '';
  ck('首屏无错误态', !errVisible, errVisible ? errMsg : '无');

  // 4. 发一条消息
  //    注意：历史消息是异步载入的，必须等首屏渲染稳定后再取基线。
  //    否则基线取到 0，历史渲染出来后数量"增加"，会把旧回复误当成本轮回复。
  const assistantRows = page.locator('.row.assistant:not(#typing-row)');
  let beforeAssistants = await assistantRows.count();
  // 首屏历史经 底座→引擎 桥登录后才返回，实测要 6s 以上；等连续两次采样一致才算稳定
  for (let i = 0, prev = -1; i < 24 && prev !== beforeAssistants; i++) {
    prev = beforeAssistants;
    await page.waitForTimeout(500);
    beforeAssistants = await assistantRows.count();
  }
  const text = `验收 ${new Date().toISOString().slice(11, 19)} 报一下今天的日期`;
  await input.fill(text);
  await sendBtn.click();

  // 5. 自己的气泡立刻上屏（乐观渲染）
  await page.waitForTimeout(600);
  const mine = page.locator('.row.user .bubble', { hasText: '报一下今天的日期' });
  ck('消息已上屏（乐观渲染）', (await mine.count()) > 0, `气泡 ${await mine.count()} 个`);

  // 6. 等本轮生成结束。
  //    typing 行只在本轮轮询期间存在，是"这轮什么时候完"的唯一可靠信号；
  //    不能只靠 assistant 气泡数——首屏历史是异步载入的，早到的历史会被误判成本轮回复。
  const typingRow = page.locator('#typing-row');
  await typingRow.waitFor({ state: 'attached', timeout: 20_000 }).catch(() => {});
  const genStart = Date.now();
  await typingRow.waitFor({ state: 'detached', timeout: REPLY_TIMEOUT_MS }).catch(() => {});
  const genMs = Date.now() - genStart;
  const typing = await typingRow.count();
  ck('生成指示器已收起', typing === 0, typing ? `仍在转圈（>${Math.round(genMs / 1000)}s）` : `用时 ${(genMs / 1000).toFixed(1)}s`);

  // 7. 取本轮新增的 assistant 气泡
  const rows = page.locator('.row.assistant:not(#typing-row) .bubble');
  const afterAssistants = await rows.count();
  const replyText = afterAssistants > beforeAssistants
    ? ((await rows.last().innerText().catch(() => '')) || '')
    : '';
  ck('收到智能体回复', !!replyText.trim(),
    `气泡 ${beforeAssistants}→${afterAssistants}  ${replyText.slice(0, 100).replace(/\n/g, ' ') || '(未新增)'}`);
  // 助手输出普遍带 Markdown，气泡里不应再看到裸露的 ** 或 ``` 围栏
  ck('Markdown 已渲染（无裸露符号）',
    !/\*\*/.test(replyText) && !/```/.test(replyText),
    (replyText.match(/\*\*|```/g) || []).join(',') || '无裸露');

  ck('无前端脚本异常', errors.length === 0, errors.slice(0, 3).join(' | ') || '无');
} catch (e) {
  ck('流程异常', false, String(e?.message || e).slice(0, 200));
} finally {
  await browser.close();
}

console.log('RESULT', results.filter(Boolean).length + '/' + results.length);
process.exit(results.every(Boolean) ? 0 : 1);
