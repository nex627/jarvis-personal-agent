/**
 * T16⑥ 学堂 3 门平台教程（一次性生成脚本；与 /admin/academy/generate 同逻辑）。
 * 跑法：npx tsx scripts/t16-generate-courses.mts（服务停止时跑，避免 SQLite 写锁）
 */
import crypto from 'node:crypto';
import { getDb, initDatabase } from '../src/db.js';
import { sdkQuery } from '../src/sdk-query.js';

initDatabase();
const db = getDb();
const admin = db.prepare("SELECT id FROM users WHERE role='admin' LIMIT 1").get() as { id: string };
if (!admin) throw new Error('无 admin 用户');

const courses = [
  { topic: '社交平台接入指南：LinkedIn/Facebook/Instagram 账号绑定与授权全流程', audience: '外贸业务员', lessonCount: 4, category: '平台使用' },
  { topic: '多平台内容排期：一次创作如何分发到全平台', audience: '外贸业务员', lessonCount: 3, category: '平台使用' },
  { topic: '平台审核与风控：各社媒平台的红线与申诉', audience: '外贸团队管理者', lessonCount: 3, category: '平台使用' },
];

function parseCourseJson(raw: string) {
  const stripped = raw.replace(/```json\s*/g, '').replace(/```/g, '').trim();
  const start = stripped.indexOf('{');
  const end = stripped.lastIndexOf('}');
  try {
    return JSON.parse(stripped.slice(start, end + 1));
  } catch {
    return null;
  }
}

function insertItem(ownerId: string, type: 'course' | 'lesson', title: string, content: string, tags: string[]): string {
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO knowledge_items (id, owner_user_id, type, title, status, permission_scope, tags, latest_version, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'published', 'public', ?, 1, ?, ?, ?)`,
  ).run(id, ownerId, type, title, JSON.stringify(tags), ownerId, now, now);
  db.prepare(
    `INSERT INTO knowledge_item_versions (id, item_id, version_no, content, created_by, created_at) VALUES (?, ?, 1, ?, ?, ?)`,
  ).run(crypto.randomUUID(), id, content, ownerId, now);
  return id;
}

let generated = 0;
for (const c of courses) {
  const prompt = `你是外贸学习学院的课程设计师。请为主题「${c.topic}」设计一门面向「${c.audience}」的微课。
要求：输出严格 JSON：{"title":"课程标题","lessons":[{"title":"课节标题","content":"Markdown 正文 300-500 字"}]}
恰好 ${c.lessonCount} 节。内容必须具体（结合三施工作台的社媒运营页实际操作）。`;
  let course = null;
  for (let attempt = 0; attempt < 2 && !course; attempt += 1) {
    const raw = await sdkQuery(prompt, { timeout: 180_000 });
    course = raw ? parseCourseJson(raw) : null;
  }
  if (!course) {
    console.error(`生成失败（重试后）：${c.topic}`);
    continue;
  }
  const courseId = insertItem(admin.id, 'course', String(course.title).slice(0, 120), '', ['外贸学院', c.category]);
  (course.lessons as Array<{ title: string; content: string }>).forEach((lesson, i) => {
    insertItem(admin.id, 'lesson', String(lesson.title).slice(0, 120), String(lesson.content ?? ''), ['外贸学院', c.category, `parent:${courseId}`, `order:${i + 1}`]);
  });
  generated += 1;
  console.log(`✓ ${course.title}（${course.lessons.length} 节）`);
}
console.log(`完成：${generated}/3 门`);
process.exit(generated === 3 ? 0 : 1);
