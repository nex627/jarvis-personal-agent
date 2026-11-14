/**
 * 学习中心（T12 一期，白标中性名）：四 Tab —— 课程中心 / AI 教练 / 实战任务 / 成长档案。
 * 客户文案红线：只用「积分/学习奖励」，不出现 Token/模型名/美元。
 */
import { useCallback, useEffect, useState } from 'react';
import {
  GraduationCap,
  BookOpen,
  MessageCircle,
  Target,
  Trophy,
  RefreshCw,
  Loader2,
  CheckCircle2,
  Send,
} from 'lucide-react';
import { toast } from 'sonner';
import { Link } from 'react-router-dom';
import { PageShell } from '../components/layout/PageShell';
import { MarkdownRenderer } from '../components/chat/MarkdownRenderer';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useAuthStore } from '../stores/auth';

interface CourseItem {
  id: string;
  title: string;
  tags: string[];
  lessons?: Array<{ id: string; title: string; order: number; content?: string }>;
}
interface CoachMsg {
  role: 'user' | 'coach';
  text: string;
}

type Tab = 'courses' | 'coach' | 'practice' | 'growth';

const CATEGORIES = ['平台使用','新人路径', '岗位技能', '产品知识'];

export default function AcademyPage() {
  const user = useAuthStore((s) => s.user);
  const isAdmin = user?.role === 'admin';
  const [tab, setTab] = useState<Tab>('courses');

  // ── 课程中心 ──
  const [courses, setCourses] = useState<CourseItem[]>([]);
  const [category, setCategory] = useState<string>('');
  const [coursesLoading, setCoursesLoading] = useState(true);
  const [openCourse, setOpenCourse] = useState<CourseItem | null>(null);
  const [doneLessons, setDoneLessons] = useState<Set<string>>(new Set());
  const [completing, setCompleting] = useState<string | null>(null);

  const loadCourses = useCallback(async () => {
    setCoursesLoading(true);
    try {
      const q = category ? `?category=${encodeURIComponent(category)}` : '';
      const res = await fetch(`/api/academy/courses${q}`, { headers: { accept: 'application/json' } });
      const body = (await res.json()) as { courses?: CourseItem[] };
      setCourses(body.courses ?? []);
    } catch {
      toast.error('课程加载失败');
    } finally {
      setCoursesLoading(false);
    }
  }, [category]);

  const loadProgress = useCallback(async () => {
    try {
      const res = await fetch('/api/academy/my/progress', { headers: { accept: 'application/json' } });
      const body = (await res.json()) as { completedLessons?: string[] };
      setDoneLessons(new Set(body.completedLessons ?? []));
    } catch { /* 进度加载失败不阻塞 */ }
  }, []);

  useEffect(() => {
    void loadCourses();
    void loadProgress();
  }, [loadCourses, loadProgress]);

  const openCourseDetail = async (id: string) => {
    try {
      const res = await fetch(`/api/academy/courses/${id}`, { headers: { accept: 'application/json' } });
      // 后端返回 { course: serializeCourse(row, false), lessons } —— lessons 是 course 的
      // **兄弟字段**（withLessons=false，course 里压根没有 lessons）。早先这里读
      // body.course.lessons，于是 openCourse.lessons 永远 undefined，页面只剩标题。
      const body = (await res.json()) as {
        course?: CourseItem;
        lessons?: CourseItem['lessons'];
      };
      if (body.course) setOpenCourse({ ...body.course, lessons: body.lessons ?? [] });
    } catch {
      toast.error('课程详情加载失败');
    }
  };

  const completeLesson = async (lessonId: string) => {
    setCompleting(lessonId);
    try {
      const res = await fetch(`/api/academy/lessons/${lessonId}/complete`, { method: 'POST' });
      const body = (await res.json()) as { ok?: boolean; awarded?: number; duplicate?: boolean; error?: string };
      if (res.ok && body.ok) {
        if (body.duplicate) toast.info('该课节奖励已领取过');
        else toast.success(`+${body.awarded} 积分！继续加油`);
        setDoneLessons((prev) => new Set(prev).add(lessonId));
      } else {
        toast.error(body.error ?? '打卡失败');
      }
    } catch {
      toast.error('打卡失败');
    } finally {
      setCompleting(null);
    }
  };

  // ── 两位教练（知识 / 平台导师），共用对话壳 ──
  // 「开发与谈判陪练」已移出学习中心：它本质是一个能反复交互的智能体，
  // 应该以「教练」（数字员工 staff-coach）的身份出现，见下方跳转指引。
  const COACH_MODES = [
    { key: 'coach', label: '专业知识教练', hint: '贸易术语 / 单证 / 报价 / 退税 / 物流 / 产品标准' },
    { key: 'guide', label: '平台使用导师', hint: '教你怎么用工作台的每个功能' },
  ] as const;
  const [coachMode, setCoachMode] = useState<'coach' | 'guide'>('coach');
  const [messages, setMessages] = useState<CoachMsg[]>([]);
  const [question, setQuestion] = useState('');
  const [asking, setAsking] = useState(false);

  const askCoach = async () => {
    const q = question.trim();
    if (!q || asking) return;
    setMessages((prev) => [...prev, { role: 'user', text: q }]);
    setQuestion('');
    setAsking(true);
    try {
      const res = await fetch('/api/academy/coach/ask', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ question: q, mode: coachMode }),
      });
      const body = (await res.json()) as { answer?: string; error?: string };
      setMessages((prev) => [
        ...prev,
        { role: 'coach', text: body.answer ?? body.error ?? '教练没有回应，请重试' },
      ]);
    } catch {
      setMessages((prev) => [...prev, { role: 'coach', text: '网络异常，请重试' }]);
    } finally {
      setAsking(false);
    }
  };

  // ── 成长档案 ──
  const [growth, setGrowth] = useState<{ completedCount: number; totalAwarded: number; recent: Array<{ amount: number; created_at: string }> } | null>(null);
  useEffect(() => {
    if (tab !== 'growth') return;
    void (async () => {
      try {
        const res = await fetch('/api/academy/my/progress', { headers: { accept: 'application/json' } });
        setGrowth(await res.json());
      } catch { /* 静默 */ }
    })();
  }, [tab]);

  const TABS: Array<{ key: Tab; label: string; icon: typeof BookOpen }> = [
    { key: 'courses', label: '课程中心', icon: BookOpen },
    { key: 'coach', label: 'AI 教练', icon: MessageCircle },
    { key: 'practice', label: '实战任务', icon: Target },
    { key: 'growth', label: '成长档案', icon: Trophy },
  ];

  return (
    <PageShell
      title="学习中心"
      subtitle="AI 当教练，拿真业务练手——课程学习 + 积分激励"
      tabs={
        <nav className="flex flex-wrap gap-1" role="tablist" aria-label="学习中心面板">
          {TABS.map(({ key, label, icon: Icon }) => (
            <button
              key={key}
              role="tab"
              aria-selected={tab === key}
              onClick={() => setTab(key)}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm transition-colors ${
                tab === key ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted hover:text-foreground'
              }`}
            >
              <Icon className="h-4 w-4" />
              {label}
            </button>
          ))}
        </nav>
      }
    >
      {/* ── Tab1 课程中心 ── */}
      {tab === 'courses' && (
        <div className="space-y-4">
          {openCourse ? (
            <div className="space-y-3">
              <Button variant="ghost" size="sm" onClick={() => setOpenCourse(null)}>
                ← 返回课程列表
              </Button>
              <h2 className="text-lg font-semibold">{openCourse.title}</h2>
              <div className="space-y-3">
                {(openCourse.lessons ?? []).map((lesson) => (
                  <div key={lesson.id} className="rounded-xl border p-4">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="font-medium">
                        {lesson.order}. {lesson.title}
                      </h3>
                      {doneLessons.has(lesson.id) ? (
                        <span className="inline-flex items-center gap-1 text-sm text-green-600">
                          <CheckCircle2 className="h-4 w-4" /> 已完成
                        </span>
                      ) : (
                        <Button size="sm" disabled={completing === lesson.id} onClick={() => void completeLesson(lesson.id)}>
                          {completing === lesson.id ? <Loader2 className="h-4 w-4 animate-spin" /> : '+5 积分 · 完成打卡'}
                        </Button>
                      )}
                    </div>
                    {lesson.content && (
                      // 正文是 Markdown（要点/清单/表格），用现成的 MarkdownRenderer 渲染，
                      // 别再 whitespace-pre-wrap 吐纯文本（否则 `- ` 和 `|` 会原样露出来）
                      <div className="mt-2 text-sm leading-relaxed text-muted-foreground [&_table]:my-2 [&_table]:w-full [&_table]:border-collapse [&_td]:border [&_td]:border-border [&_td]:px-2 [&_td]:py-1 [&_th]:border [&_th]:border-border [&_th]:bg-muted [&_th]:px-2 [&_th]:py-1 [&_ul]:my-2 [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:my-2 [&_ol]:list-decimal [&_ol]:pl-5 [&_strong]:font-semibold [&_strong]:text-foreground">
                        <MarkdownRenderer content={lesson.content} variant="docs" />
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" variant={category === '' ? 'default' : 'outline'} onClick={() => setCategory('')}>
                  全部
                </Button>
                {CATEGORIES.map((cat) => (
                  <Button key={cat} size="sm" variant={category === cat ? 'default' : 'outline'} onClick={() => setCategory(cat)}>
                    {cat}
                  </Button>
                ))}
                <Button size="sm" variant="ghost" onClick={() => void loadCourses()}>
                  <RefreshCw className="h-4 w-4" />
                </Button>
                {isAdmin && <GenerateCourseButton onDone={() => void loadCourses()} />}
              </div>
              {coursesLoading ? (
                <div className="flex items-center gap-2 text-sm text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" /> 加载中…
                </div>
              ) : courses.length === 0 ? (
                <p className="text-sm text-muted-foreground">还没有课程，管理员可在「生成课程」里创建。</p>
              ) : (
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {courses.map((course) => (
                    <button
                      key={course.id}
                      onClick={() => void openCourseDetail(course.id)}
                      className="rounded-xl border p-4 text-left transition-colors hover:bg-muted/50"
                    >
                      <div className="flex items-center gap-2">
                        <GraduationCap className="h-5 w-5 text-primary" />
                        <h3 className="font-medium">{course.title}</h3>
                      </div>
                      <div className="mt-2 flex flex-wrap gap-1">
                        {course.tags.filter((t) => !['外贸学院','三施学堂'].includes(t)).map((t) => (
                          <span key={t} className="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
                            {t}
                          </span>
                        ))}
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* ── Tab2 AI 教练 / Tab3 实战任务（陪练共用壳） ── */}
      {(tab === 'coach' || tab === 'practice') && (
        <div className="space-y-3">
          {/* 陪练已从学习中心搬走：它是个能长期交互、会出题打分的智能体，落到数字员工里更合适 */}
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-dashed bg-muted/40 px-3 py-2">
            <span className="text-xs text-muted-foreground">
              想实战陪练、被出题考？找数字员工里的「教练」——聊几轮后他会主动出题打分（及格线 80）。
            </span>
            <Link to="/digital-staff" className="ml-auto shrink-0">
              <Button size="sm" variant="outline" className="h-7 text-[11px]">
                <GraduationCap className="mr-1 h-3.5 w-3.5" />
                去数字员工找教练
              </Button>
            </Link>
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            {COACH_MODES.map(({ key, label, hint }) => (
              <button
                key={key}
                onClick={() => { setCoachMode(key); setMessages([]); }}
                className={`rounded-lg border p-2.5 text-left transition-colors ${
                  coachMode === key
                    ? 'border-primary bg-primary/5'
                    : 'border-border hover:border-primary/40'
                }`}
              >
                <div className="text-sm font-medium text-foreground">{label}</div>
                <div className="mt-0.5 text-[11px] text-muted-foreground">{hint}</div>
              </button>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">
            {coachMode === 'coach'
              ? '向教练提问外贸专业知识（术语/单证/退税/物流/产品标准），每天 20 次。'
              : '问平台功能的任何用法：入口在哪、怎么组合、怎么自动化。'}
          </p>
          <div className="min-h-[280px] space-y-2 rounded-xl border p-3">
            {messages.length === 0 && (
              <p className="text-sm text-muted-foreground">
                {coachMode === 'coach'
                  ? '例如：CIF 和 FOB 报价有什么区别？'
                  : '例如：我想每天自动给待跟进的客户发提醒邮件，怎么设置？'}
              </p>
            )}
            {messages.map((m, i) => (
              <div key={i} className={m.role === 'user' ? 'text-right' : ''}>
                <div
                  className={`inline-block max-w-[85%] whitespace-pre-wrap rounded-xl px-3 py-2 text-sm ${
                    m.role === 'user' ? 'bg-primary text-primary-foreground' : 'bg-muted'
                  }`}
                >
                  {m.text}
                </div>
              </div>
            ))}
            {asking && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />}
          </div>
          <div className="flex gap-2">
            <Input
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && void askCoach()}
              placeholder={
                coachMode === 'coach'
                  ? '输入你的问题…'
                  : '描述你的需求…'
              }
            />
            <Button disabled={asking || !question.trim()} onClick={() => void askCoach()}>
              <Send className="h-4 w-4" />
            </Button>
          </div>
        </div>
      )}

      {/* ── Tab4 成长档案 ── */}
      {tab === 'growth' && (
        <div className="space-y-3">
          {!growth ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="rounded-xl border p-4">
                  <p className="text-sm text-muted-foreground">已完成课节</p>
                  <p className="text-2xl font-bold">{growth.completedCount}</p>
                </div>
                <div className="rounded-xl border p-4">
                  <p className="text-sm text-muted-foreground">累计学习奖励</p>
                  <p className="text-2xl font-bold">+{growth.totalAwarded} 积分</p>
                </div>
              </div>
              <div className="rounded-xl border p-4">
                <h3 className="mb-2 font-medium">近期奖励记录</h3>
                {growth.recent.length === 0 ? (
                  <p className="text-sm text-muted-foreground">还没有学习记录，去课程中心开始第一课吧。</p>
                ) : (
                  <ul className="space-y-1 text-sm">
                    {growth.recent.map((r, i) => (
                      <li key={i} className="flex justify-between">
                        <span className="text-muted-foreground">{new Date(r.created_at).toLocaleString('zh-CN')}</span>
                        <span className="font-medium text-green-600">+{r.amount} 积分</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </>
          )}
        </div>
      )}
    </PageShell>
  );
}

/** admin 生成课程入口（内联组件；同步生成 3 节约 30-60 秒） */
function GenerateCourseButton({ onDone }: { onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const gen = async () => {
    setBusy(true);
    try {
      const res = await fetch('/api/academy/admin/academy/generate', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ topic: '外贸新手第一课：认识发票与装箱单', audience: '外贸新人', lessonCount: 3 }),
      });
      const body = (await res.json()) as { title?: string; error?: string };
      if (res.ok) {
        toast.success(`课程已生成：${body.title}`);
        onDone();
      } else {
        toast.error(body.error ?? '生成失败');
      }
    } catch {
      toast.error('生成失败');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Button size="sm" variant="secondary" disabled={busy} onClick={() => void gen()}>
      {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : '生成测试课程（admin）'}
    </Button>
  );
}
