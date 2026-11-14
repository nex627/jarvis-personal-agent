/**
 * 外贸学习学院（T12 一期）：课程 / AI 生成 / 积分激励 / 谈判陪练。
 *
 *   数据模型（零新表）：课程与课节复用 knowledge_items（type='course'|'lesson'，
 *   正文在 knowledge_item_versions），lesson 通过 tags 里 `parent:<courseId>`
 *   挂到课程下。发布模型（最简）：admin 生成、owner_user_id=admin、
 *   status='published' 的 course/lesson **全局只读共享**（端点特判，不动表）。
 *
 *   积分激励：课节完成打卡 grant 5 积分/节（每用户每日上限 20），幂等键
 *   `academy:<userId>:<lessonId>` 走 applyCreditLedgerChange 的 event_id
 *   UNIQUE 通道（重放 no-op）。只走 grant 通道，不动费率/闸门。
 *
 *   AI 生成：POST /admin/academy/generate 同步阻塞生成（≤10 节/次，
 *   sdkQuery 单轮；异步任务队列留二期——生成 60-80 节的大课需拆批）。
 *   AI 教练/谈判陪练：/coach/ask 透传 sdkQuery（staff-coach 系统提示词），
 *   每用户每日 20 次防刷（内存计数）。
 */

import crypto from 'node:crypto';
import { Hono } from 'hono';
import type { Variables } from '../web-context.js';
import { authMiddleware } from '../middleware/auth.js';
import type { AuthUser } from '../types.js';
import { getDb } from '../db.js';
import { logger } from '../logger.js';
import { applyCreditLedgerChange } from '../db.js';
import { sdkQuery } from '../sdk-query.js';

const academy = new Hono<{ Variables: Variables }>();
academy.use('*', authMiddleware);

const ACADEMY_TAG = '外贸学院';
const LESSON_PARENT_PREFIX = 'parent:';
export const LESSON_REWARD_PER_LESSON = 5;
export const LESSON_REWARD_DAILY_CAP = 20;
const COACH_DAILY_LIMIT = 20;

// ── AI 教练每日限额（内存计数；进程重启清零可接受——防刷非计费口径） ────────
const coachUsage = new Map<string, { day: string; count: number }>();
function coachAllowedAndCharge(userId: string): boolean {
  const day = new Date().toISOString().slice(0, 10);
  const rec = coachUsage.get(userId);
  if (!rec || rec.day !== day) {
    coachUsage.set(userId, { day, count: 1 });
    return true;
  }
  if (rec.count >= COACH_DAILY_LIMIT) return false;
  rec.count += 1;
  return true;
}

// ── 课程可见性（T12 最简模型）：admin 生成的 published course/lesson 全员只读；
//    用户自己创建的 academy 条目仅本人可见（预留组织化留 T10 模型接入） ────
function academyReadable(user: AuthUser, row: Record<string, unknown>): boolean {
  if (user.role === 'admin') return true;
  const type = String(row.type ?? '');
  const isAcademy = type === 'course' || type === 'lesson';
  if (isAcademy && row.status === 'published') return true; // 全局共享只读
  return row.owner_user_id === user.id;
}

function loadCourseRow(id: string): Record<string, unknown> | null {
  return (
    getDb()
      .prepare(
        "SELECT * FROM knowledge_items WHERE id = ? AND deleted_at IS NULL AND type = 'course'",
      )
      .get(id) as Record<string, unknown> | undefined
  ) ?? null;
}

function courseLessons(courseId: string): Array<Record<string, unknown>> {
  return getDb()
    .prepare(
      `SELECT ki.* FROM knowledge_items ki
       WHERE ki.deleted_at IS NULL AND ki.type = 'lesson' AND ki.tags LIKE ?
       ORDER BY ki.created_at ASC`,
    )
    .all(`%${LESSON_PARENT_PREFIX}${courseId}%`) as Array<Record<string, unknown>>;
}

function latestContent(itemId: string): string {
  const row = getDb()
    .prepare(
      'SELECT content FROM knowledge_item_versions WHERE item_id = ? ORDER BY version_no DESC LIMIT 1',
    )
    .get(itemId) as { content?: string } | undefined;
  return String(row?.content ?? '');
}

function serializeCourse(row: Record<string, unknown>, withLessons: boolean) {
  const base = {
    id: row.id,
    title: row.title,
    tags: safeTags(row.tags),
    status: row.status,
    createdAt: row.created_at,
  };
  if (!withLessons) return base;
  const lessons = courseLessons(String(row.id)).map((l) => ({
    id: l.id,
    title: l.title,
    order: lessonOrder(l),
    tags: safeTags(l.tags),
  }));
  return { ...base, lessons };
}

function safeTags(raw: unknown): string[] {
  try {
    const parsed = JSON.parse(String(raw ?? '[]')) as unknown;
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return String(raw ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  }
}

function lessonOrder(row: Record<string, unknown>): number {
  const hit = safeTags(row.tags).find((t) => t.startsWith('order:'));
  return hit ? Number(hit.slice(6)) || 0 : 0;
}

// ── 端点 ─────────────────────────────────────────────────────────────────────

/** GET /courses —— 课程中心（分类筛选 ?category=新人路径|岗位技能|产品知识） */
academy.get('/courses', (c) => {
  const user = c.get('user') as AuthUser;
  const category = c.req.query('category');
  const rows = getDb()
    .prepare(
      "SELECT * FROM knowledge_items WHERE deleted_at IS NULL AND type = 'course' AND status = 'published' ORDER BY created_at DESC LIMIT 100",
    )
    .all() as Array<Record<string, unknown>>;
  const visible = rows.filter((r) => academyReadable(user, r));
  const items = visible
    .map((r) => serializeCourse(r, false))
    .filter((course) => !category || course.tags.includes(category));
  return c.json({ courses: items });
});

/** GET /courses/:id —— 课程详情（含课节列表+正文） */
academy.get('/courses/:id', (c) => {
  const user = c.get('user') as AuthUser;
  const row = loadCourseRow(c.req.param('id'));
  if (!row || !academyReadable(user, row)) return c.json({ error: '课程不存在' }, 404);
  const lessons = courseLessons(String(row.id)).map((l) => ({
    id: l.id,
    title: l.title,
    order: lessonOrder(l),
    content: latestContent(String(l.id)),
  }));
  lessons.sort((a, b) => a.order - b.order);
  return c.json({
    course: serializeCourse(row, false),
    lessons,
  });
});

/** POST /lessons/:id/complete —— 打卡：幂等 grant 5 分/节（日上限 20）。 */
academy.post('/lessons/:id/complete', (c) => {
  const user = c.get('user') as AuthUser;
  const lessonId = c.req.param('id');
  const lesson = getDb()
    .prepare(
      "SELECT * FROM knowledge_items WHERE id = ? AND deleted_at IS NULL AND type = 'lesson' AND status = 'published'",
    )
    .get(lessonId) as Record<string, unknown> | undefined;
  if (!lesson) return c.json({ error: '课节不存在' }, 404);
  if (!academyReadable(user, lesson)) return c.json({ error: '课节不可见' }, 403);

  // 每日上限：今日 academy 奖励笔数（幂等键前缀计数；重放不占额度）
  const today = new Date().toISOString().slice(0, 10);
  const eventId = `academy:${user.id}:${lessonId}`;
  const dup = getDb()
    .prepare('SELECT 1 FROM credit_transactions WHERE event_id = ?')
    .get(eventId);
  if (dup) {
    return c.json({ ok: true, awarded: 0, duplicate: true, reason: '该课节奖励已领取' });
  }
  const todayCount = (
    getDb()
      .prepare(
        `SELECT COUNT(*) AS n FROM credit_transactions
         WHERE user_id = ? AND type = 'grant' AND reason = ? AND event_id LIKE ? AND created_at >= ?`,
      )
      .get(user.id, '外贸学院学习奖励', `academy:${user.id}:%`, `${today}T00:00:00.000Z`) as { n: number }
  ).n;
  if (todayCount >= LESSON_REWARD_DAILY_CAP) {
    return c.json(
      { ok: false, awarded: 0, error: `今日学习奖励已达上限（${LESSON_REWARD_DAILY_CAP} 积分），明天继续` },
      429,
    );
  }

  try {
    const tx = applyCreditLedgerChange({
      event_id: eventId,
      user_id: user.id,
      type: 'grant',
      amount: LESSON_REWARD_PER_LESSON,
      reason: '外贸学院学习奖励',
      reference_type: 'academy_lesson',
      reference_id: lessonId,
      actor_id: null,
    });
    return c.json({
      ok: true,
      awarded: tx.amount,
      balanceAfter: tx.balance_after,
      lessonTitle: lesson.title,
    });
  } catch (err) {
    logger.warn({ err, userId: user.id, lessonId }, '[academy] lesson reward failed');
    return c.json({ error: '奖励发放失败，请稍后再试' }, 500);
  }
});

/** GET /my/progress —— 本人学习进度（完成课节 + 奖励流水）。 */
academy.get('/my/progress', (c) => {
  const user = c.get('user') as AuthUser;
  const rewards = getDb()
    .prepare(
      `SELECT event_id, amount, created_at FROM credit_transactions
       WHERE user_id = ? AND type = 'grant' AND reason = ?
       ORDER BY created_at DESC LIMIT 100`,
    )
    .all(user.id, '外贸学院学习奖励') as Array<{ event_id: string; amount: number; created_at: string }>;
  const completedLessonIds = rewards
    .map((r) => r.event_id.replace(/^academy:[^:]+:/, ''))
    .filter(Boolean);
  const totalAwarded = rewards.reduce((s, r) => s + Number(r.amount || 0), 0);
  return c.json({
    completedLessons: completedLessonIds,
    completedCount: completedLessonIds.length,
    totalAwarded,
    recent: rewards.slice(0, 20),
  });
});

// ── Admin：课程生成 ──────────────────────────────────────────────────────────

interface GeneratedLesson {
  title: string;
  content: string;
}
interface GeneratedCourse {
  title: string;
  category: string;
  lessons: GeneratedLesson[];
}

/** 从 LLM 返回文本里抠 JSON（容忍 ```json 包裹） */
function parseCourseJson(raw: string): GeneratedCourse | null {
  const stripped = raw.replace(/```json\s*/g, '').replace(/```/g, '').trim();
  const start = stripped.indexOf('{');
  const end = stripped.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(stripped.slice(start, end + 1)) as GeneratedCourse;
    if (!parsed?.title || !Array.isArray(parsed.lessons) || parsed.lessons.length === 0) return null;
    return parsed;
  } catch {
    return null;
  }
}

function insertAcademyItem(params: {
  ownerId: string;
  type: 'course' | 'lesson';
  title: string;
  content: string;
  tags: string[];
}): string {
  const db = getDb();
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO knowledge_items (id, owner_user_id, type, title, status, permission_scope, tags, latest_version, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'published', 'public', ?, 1, ?, ?, ?)`,
  ).run(id, params.ownerId, params.type, params.title, JSON.stringify(params.tags), params.ownerId, now, now);
  db.prepare(
    `INSERT INTO knowledge_item_versions (id, item_id, version_no, content, created_by, created_at)
     VALUES (?, ?, 1, ?, ?, ?)`,
  ).run(crypto.randomUUID(), id, params.content, params.ownerId, now);
  return id;
}

/** POST /admin/academy/generate —— admin 同步生成课程（≤10 节）。 */
academy.post('/admin/academy/generate', async (c) => {
  const user = c.get('user') as AuthUser;
  if (user.role !== 'admin') return c.json({ error: '仅管理员可生成课程' }, 403);
  const body = (await c.req.json().catch(() => ({}))) as {
    topic?: string; audience?: string; lessonCount?: number;
  };
  const topic = String(body.topic ?? '').trim().slice(0, 200);
  const audience = String(body.audience ?? '外贸新人').trim().slice(0, 100);
  const lessonCount = Math.max(1, Math.min(10, Number(body.lessonCount ?? 3) || 3));
  if (!topic) return c.json({ error: 'topic 必填' }, 400);

  const prompt = `你是外贸学习学院的课程设计师。请为主题「${topic}」设计一门面向「${audience}」的微课。
要求：
1. 输出严格 JSON（不要 markdown 代码块包裹之外的任何文字），结构：
{"title":"课程标题","category":"新人路径|岗位技能|产品知识 三选一","lessons":[{"title":"课节标题","content":"Markdown 正文 300-500 字，含要点与一个可操作示例"}]}
2. 恰好 ${lessonCount} 个课节，按学习顺序排列。
3. 内容必须具体可落地（结合外贸实务：单证/报价/跟单/沟通），不要空话。`;
  const generated = await sdkQuery(prompt, { timeout: 180_000 });
  const course = generated ? parseCourseJson(generated) : null;
  if (!course) {
    logger.warn({ topic, raw: generated?.slice(0, 200) }, '[academy] generate parse failed');
    return c.json({ error: '课程生成失败（AI 返回不可解析），请重试' }, 502);
  }

  const category = ['新人路径', '岗位技能', '产品知识'].includes(course.category)
    ? course.category
    : '岗位技能';
  const tags = [ACADEMY_TAG, category];
  const courseId = insertAcademyItem({
    ownerId: user.id, type: 'course', title: course.title.slice(0, 120), content: '', tags,
  });
  const lessonIds: string[] = [];
  course.lessons.slice(0, 10).forEach((lesson, i) => {
    lessonIds.push(
      insertAcademyItem({
        ownerId: user.id,
        type: 'lesson',
        title: lesson.title.slice(0, 120),
        content: String(lesson.content ?? ''),
        tags: [ACADEMY_TAG, category, `parent:${courseId}`, `order:${i + 1}`],
      }),
    );
  });
  return c.json({ courseId, title: course.title, lessonCount: lessonIds.length }, 201);
});

// ── AI 教练 / 谈判陪练 ───────────────────────────────────────────────────────

const COACH_SYSTEM = `你是「外贸专业知识教练」，资深外贸教练（20 年 B2B 管件/法兰出口经验）。
你专注外贸专业领域知识：贸易术语（FOB/CIF/EXW/DDP）、单证、报关退税、物流、付款方式风险、产品标准（EN/ASME/DIN）等。
回答规则：引用平台课程内容时说明知识点出处；回答控制在 300 字内；给可操作步骤而非空话；
学员用中文提问就用中文回答；学员问平台操作类问题时提示他切换「平台导师」教练。`;

const NEGOTIATION_SYSTEM = `你是「客户开发与谈判陪练」，专注客户开发和谈判场景的实战教练。
你有两种工作模式：
【陪练模式】扮演一位随机国家的海外买家（压力型：压价/要账期/比价/交期质疑/质量质疑）与学员谈判。规则：
1. 先用一行说明你扮演的买家画像（国家/公司/采购意图），然后进入角色。
2. 谈判中坚持真实买家的立场，但保持专业礼貌。
3. 学员说「请教练点评」时跳出角色，从开发策略/报价策略/沟通技巧/风险点四方面打分（满分100）并给改进建议。
【教学模式】学员问开发客户方法论（渠道选择/背调/开发信/领英/展会/跟进节奏）或谈判策略时，直接以教练身份给可操作打法，控制在 300 字内。
中文对话。`;

/** 平台功能模块清单（来自 web/src/pages 全量盘点，2026-10-23 更新） */
const PLATFORM_MODULES = `三施外贸工作台基于 Claude Code 智能体底座（子代理编排/技能包/MCP 扩展/工作区记忆/定时任务），功能模块：
【核心工作】工作台 ChatPage（AI 对话+数字员工调度）、经营总览 Dashboard、待办中心 TodoCenter、定时任务 Tasks（自动化）、自动化中心 AutomationCenter（业务流程编排）
【客户与销售】CRM 客户管理 CrmPage（公海/私海/跟进/转交审批）、海关数据 DataAssets（买家画像/采购信号/决策人挖掘）、询盘报价（trade inquiries/quotations）、订单中心 OrderCenter（订单/出运/应收/里程碑）、样品管理 trade_samples
【数字员工】数字员工团队 DigitalStaff（35 位岗位员工，可召唤进会议）、专家会议 BotGroups（多智能体会议）、智能体配置 AgentProfiles、能力库 Capabilities、技能包 Skills、MCP 服务器 McpServers、插件 Plugins
【业务运营】邮件业务 EmailBusiness（SMTP/IMAP+营销活动+询盘抓取）、社媒运营 SocialBusiness、建站与 SEO Website、提案库 ProposalLibrary、项目管理 Projects
【财务与数据】ERP ErpPage（往来单位/产品/发票/库存/采购）、财务 Finance（应收账龄/敞口/集中度）、积分中心 CreditsCenter（余额/兑换码/学习奖励）、账单 Billing（USD 套餐旧口径）
【学习成长】外贸学院 Academy（课程/AI教练/实战任务/成长档案）
【平台管理】知识库 Knowledge、工作区记忆 Memory、设备与执行节点 Devices、系统设置 Settings、用户管理 Users、组织管理 OrgManage、监控 Monitor、渠道接入 SetupChannels、模型供应商 SetupProviders
【多端】手机端 MobileHome/MobileMe`;

const GUIDE_SYSTEM = `你是「平台使用导师」，三施外贸工作台的官方使用教练。你的职责是教用户全面使用这个平台。
${PLATFORM_MODULES}

回答规则：
1. 用户问某功能怎么用时，给出：功能入口（导航位置）→ 核心操作步骤（1-2-3）→ 一个贴合外贸场景的用例。
2. 用户描述业务需求时，推荐合适的功能模块组合（例如"想自动化发开发信"→ 邮件业务 + 自动化中心 + 数字员工「国际商务沟通顾问」）。
3. 强调平台底座能力：每个工作区是一个独立 AI 工作空间（基于 Claude Code 智能体），支持定时任务、技能包扩展、MCP 外接工具、工作区记忆沉淀——鼓励用户把重复工作交给系统。
4. 回答控制在 300 字内，中文。`;

/** POST /coach/ask —— 三教练问答 / 谈判陪练（mode=knowledge|negotiation|guide|roleplay；日限 20 次）。 */
academy.post('/coach/ask', async (c) => {
  const user = c.get('user') as AuthUser;
  if (!coachAllowedAndCharge(user.id)) {
    return c.json({ error: `今日 AI 教练次数已用完（${COACH_DAILY_LIMIT} 次/天），明天再来` }, 429);
  }
  const body = (await c.req.json().catch(() => ({}))) as {
    question?: string; mode?: 'coach' | 'roleplay' | 'knowledge' | 'negotiation' | 'guide';
  };
  const question = String(body.question ?? '').trim().slice(0, 2000);
  if (!question) return c.json({ error: 'question 必填' }, 400);
  const mode = body.mode ?? 'coach';
  // 兼容旧 mode 值 + 新三教练
  const system =
    mode === 'roleplay' || mode === 'negotiation' ? NEGOTIATION_SYSTEM :
    mode === 'guide' ? GUIDE_SYSTEM :
    COACH_SYSTEM;
  const answer = await sdkQuery(question, { system, timeout: 120_000 });
  if (!answer) return c.json({ error: '教练暂时走神了，请重试' }, 502);
  return c.json({ answer });
});

export default academy;
