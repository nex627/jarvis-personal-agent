/**
 * LinkedIn 浏览器自动化发布（T15 路线 B；人工在环降低风控风险）。
 *
 *   流程：加载用户提供的 li_at 会话 cookie → 打开发帖页 → 填入内容 →
 *   **截图返回给前端，用户在界面上点「确认发布」后才真正点击 Post 按钮**。
 *
 *   风险控制（必须在 UI 显著展示；任务边界）：
 *   - 发布频率限制：默认每天 ≤2 条/账号（LINKEDIN_BROWSER_DAILY_LIMIT 可调）
 *   - 随机延迟 30-120 秒后才执行（拟人节奏；prepare 阶段完成，点击前）
 *   - 每次发布前展示截图预览待确认
 *   - 检测到验证码/登录页/异常 → 立即中止并标记 browser_session_expired
 *
 *   Playwright 依赖：npm i playwright + npx playwright install chromium。
 *   内核未安装时 prepare 会抛 BROWSER_NOT_INSTALLED——前端标注「需安装浏览器内核」。
 */

import crypto from 'node:crypto';
import { getDb } from '../../db.js';
import { logger } from '../../logger.js';
import { decryptSecret, encryptSecret } from './shared.js';

const DAILY_LIMIT = Math.max(1, Number(process.env.LINKEDIN_BROWSER_DAILY_LIMIT ?? 2) || 2);
const RANDOM_DELAY_MS = () => 30_000 + Math.floor(Math.random() * 90_000);

export interface BrowserSessionPrepare {
  ok: boolean;
  sessionId: string;
  screenshotBase64?: string;
  error?: string;
  needsBrowserInstall?: boolean;
  sessionExpired?: boolean;
}

export interface BrowserPublishResult {
  ok: boolean;
  error?: string;
  sessionExpired?: boolean;
}

/** li_at cookie 存库（加密；与 token 同列但 authMode='browser' 区分） */
export function saveBrowserSession(accountId: string, ownerUserId: string, liAt: string): void {
  const enc = encryptSecret(liAt);
  getDb()
    .prepare(
      `UPDATE social_accounts
       SET token_cipher = ?, token_iv = ?, token_tag = ?, status = 'connected',
           auth_mode = 'browser', updated_at = ?
       WHERE id = ? AND owner_user_id = ?`,
    )
    .run(enc.cipher, enc.iv, enc.tag, new Date().toISOString(), accountId, ownerUserId);
}

/** 频率限制：该账号今日 browser 发布数 ≥ 上限 → 拒绝 */
export function browserDailyLimitReached(accountId: string): boolean {
  const today = new Date().toISOString().slice(0, 10);
  const n = (
    getDb()
      .prepare(
        `SELECT COUNT(*) AS n FROM social_posts
         WHERE account_id = ? AND publish_channel = 'browser' AND status = 'published'
           AND published_at >= ?`,
      )
      .get(accountId, `${today}T00:00:00.000Z`) as { n: number }
  ).n;
  return n >= DAILY_LIMIT;
}

/**
 * 阶段一（prepare）：起浏览器、载 cookie、打开发帖框、填内容、截图——不点发布。
 * 返回 sessionId 供 confirm 阶段使用（会话 5 分钟内有效）。
 */
export async function browserPrepare(
  accountId: string,
  ownerUserId: string,
  content: string,
): Promise<BrowserSessionPrepare> {
  if (browserDailyLimitReached(accountId)) {
    return {
      ok: false,
      sessionId: '',
      error: `已达每日浏览器发布上限（${DAILY_LIMIT} 条/天），明天再试或改用官方 API`,
    };
  }
  const row = getDb()
    .prepare('SELECT token_cipher, token_iv, token_tag FROM social_accounts WHERE id = ? AND owner_user_id = ?')
    .get(accountId, ownerUserId) as
    | { token_cipher: string; token_iv: string; token_tag: string }
    | undefined;
  if (!row) return { ok: false, sessionId: '', error: '账号不存在' };
  const liAt = decryptCookie(row);
  if (!liAt) return { ok: false, sessionId: '', error: '浏览器会话未配置（请上传 li_at cookie）' };

  let chromium: typeof import('playwright').chromium;
  try {
    ({ chromium } = await import('playwright'));
  } catch {
    return { ok: false, sessionId: '', error: '需要安装浏览器内核（npx playwright install chromium）', needsBrowserInstall: true };
  }

  let browser: import('playwright').Browser | null = null;
  try {
    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({
      extraHTTPHeaders: { 'accept-language': 'en-US,en;q=0.9' },
    });
    await context.addCookies([
      {
        name: 'li_at',
        value: liAt,
        domain: '.linkedin.com',
        path: '/',
        httpOnly: true,
        secure: true,
        sameSite: 'Lax',
      },
    ]);
    const page = await context.newPage();
    await page.goto('https://www.linkedin.com/feed/?shareActive=true', {
      waitUntil: 'domcontentloaded',
      timeout: 45_000,
    });
    // 会话有效性：登录墙/验证码检测
    if (page.url().includes('/login') || page.url().includes('checkpoint')) {
      await markSessionExpired(accountId);
      return { ok: false, sessionId: '', error: '会话已过期（被重定向到登录页），请重新上传 cookie', sessionExpired: true };
    }
    // 填入内容（发帖框）
    const editor = page.locator('div[contenteditable="true"]').first();
    await editor.click({ timeout: 15_000 });
    await page.keyboard.type(content.slice(0, 3000), { delay: 8 });
    await page.waitForTimeout(800);
    const screenshot = await page.screenshot({ type: 'png' });

    // 会话暂存（5 分钟 TTL；confirm 阶段复用已填页面）
    const sessionId = crypto.randomUUID();
    pendingSessions.set(sessionId, { accountId, ownerUserId, browser, page, createdAt: Date.now() });
    scheduleSessionCleanup(sessionId);
    return { ok: true, sessionId, screenshotBase64: screenshot.toString('base64') };
  } catch (err) {
    const message = (err as Error).message ?? '';
    if (browser) await browser.close().catch(() => undefined);
    if (/captcha|challenge|checkpoint/i.test(message)) {
      await markSessionExpired(accountId);
      return { ok: false, sessionId: '', error: '检测到验证码/安全校验，已暂停（请稍后重试或重新登录获取 cookie）', sessionExpired: true };
    }
    logger.warn({ accountId, err: message }, '[linkedin-browser] prepare failed');
    return { ok: false, sessionId: '', error: `浏览器流程失败：${message.slice(0, 160)}` };
  }
}

/** 阶段二（confirm）：用户在前端点「确认发布」→ 随机延迟后点击 Post。 */
export async function browserConfirm(sessionId: string): Promise<BrowserPublishResult> {
  const session = pendingSessions.get(sessionId);
  if (!session) return { ok: false, error: '预览会话已过期（5 分钟），请重新发起' };
  pendingSessions.delete(sessionId);
  const { browser, page, accountId } = session;
  try {
    // 拟人随机延迟（30-120s）；确认动作已在 UI 完成，此处延迟后落点
    const delay = RANDOM_DELAY_MS();
    logger.info({ accountId, delayMs: delay }, '[linkedin-browser] random delay before post');
    await page.waitForTimeout(delay);
    const postButton = page.getByRole('button', { name: /^Post$/ }).first();
    await postButton.click({ timeout: 15_000 });
    await page.waitForTimeout(2500);
    void accountId;
    return { ok: true };
  } catch (err) {
    return { ok: false, error: `发布点击失败：${(err as Error).message.slice(0, 160)}` };
  } finally {
    await browser.close().catch(() => undefined);
  }
}

/** 用户放弃预览（前端「取消」）——释放浏览器。 */
export async function browserCancel(sessionId: string): Promise<void> {
  const session = pendingSessions.get(sessionId);
  if (!session) return;
  pendingSessions.delete(sessionId);
  await session.browser.close().catch(() => undefined);
}

// ── 内部 ──

interface PendingSession {
  accountId: string;
  ownerUserId: string;
  browser: import('playwright').Browser;
  page: import('playwright').Page;
  createdAt: number;
}
const pendingSessions = new Map<string, PendingSession>();
const SESSION_TTL_MS = 5 * 60_000;

function scheduleSessionCleanup(sessionId: string): void {
  setTimeout(() => {
    const s = pendingSessions.get(sessionId);
    if (s) {
      pendingSessions.delete(sessionId);
      void s.browser.close().catch(() => undefined);
    }
  }, SESSION_TTL_MS).unref?.();
}

function decryptCookie(row: { token_cipher: string; token_iv: string; token_tag: string }): string | null {
  try {
    return decryptSecret({ cipher: row.token_cipher, iv: row.token_iv, tag: row.token_tag });
  } catch {
    return null;
  }
}

function markSessionExpired(accountId: string): void {
  getDb()
    .prepare("UPDATE social_accounts SET status = 'browser_session_expired', updated_at = ? WHERE id = ?")
    .run(new Date().toISOString(), accountId);
}


