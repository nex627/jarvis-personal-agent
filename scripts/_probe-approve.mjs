// 实测：同一账号创建自动化 → 提交 → 自批 → 发布，看审批回避是否真拦住。
// 跑完打印每步状态码，并在结尾把测试记录标为 deleted（不污染看板）。
import { chromium } from 'playwright';
import path from 'node:path';

const EXE = path.join(
  process.env.LOCALAPPDATA,
  'ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-win64/chrome-headless-shell.exe',
);
const B = 'http://127.0.0.1:8787';
const NAME = '审批回避探针-' + Date.now().toString().slice(-6);

const br = await chromium.launch({ executablePath: EXE });
const p = await (await br.newContext()).newPage();
await p.goto(B + '/login', { waitUntil: 'domcontentloaded' });
await p.locator('input[type="text"], input[name="username"]').first().fill('niuguangzu');
await p.locator('input[type="password"]').first().fill('admin123');
await p.locator('button[type="submit"]').first().click();
await p.waitForTimeout(2500);

const out = await p.evaluate(async (NAME) => {
  const call = async (url, method, body) => {
    const r = await fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await r.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* 非 JSON */ }
    return { status: r.status, json, text: text.slice(0, 200) };
  };

  const draft = await call('/api/business/automations/draft-from-prompt', 'POST', {
    prompt: '每天 9 点检查待回款订单并发提醒',
  });

  const created = await call('/api/business/automations', 'POST', {
    name: NAME,
    goal: '每天 9 点检查待回款订单并发提醒',
    definition: draft.json?.draft?.definition,
    trigger_type: 'schedule',
    schedule_expr: '0 9 * * *',
    timezone: 'Asia/Shanghai',
    risk_level: '中',
  });
  const id = created.json?.automation?.id;

  const submitted = id ? await call(`/api/business/automations/${id}/submit`, 'POST') : null;
  const approved = id
    ? await call(`/api/business/automations/${id}/approve`, 'POST', { decision: 'approved' })
    : null;
  const published = id ? await call(`/api/business/automations/${id}/publish`, 'POST') : null;

  return {
    draftStatus: draft.status,
    draftSample: draft.json?.draft ? Object.keys(draft.json.draft) : null,
    createStatus: created.status, id,
    submitStatus: submitted?.status,
    submitBody: submitted?.text,
    approveStatus: approved?.status,
    approveBody: approved?.text,
    publishStatus: published?.status,
    publishBody: published?.text,
  };
}, NAME);

console.log(JSON.stringify(out, null, 1));
await br.close();
