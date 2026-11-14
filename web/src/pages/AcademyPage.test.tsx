// @vitest-environment happy-dom

/**
 * 学习中心：课程详情必须渲染出正文 + 陪练已移出。
 *
 * 这里钉的是 2026-10-25 那次线上 bug 的根因：
 *   后端 `GET /api/academy/courses/:id` 返回的是 `{ course, lessons }` —— lessons 是
 *   **course 的兄弟字段**（course 由 serializeCourse(row, false) 产出，压根没有 lessons）。
 *   页面早先读 `body.course.lessons`，于是永远 undefined，用户看到「只有标题没有内容」。
 *
 * 用 mock 数据把「兄弟字段」这个结构写死，谁再改回去就红。
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
  toastInfo: vi.fn(),
}));

vi.mock('sonner', () => ({
  toast: {
    error: mocks.toastError,
    success: mocks.toastSuccess,
    info: mocks.toastInfo,
    message: vi.fn(),
  },
}));

// 页面壳与 Markdown 渲染都简化为纯文本直出，断言只关心「正文有没有出现在 DOM 里」
vi.mock('../components/layout/PageShell', () => ({
  PageShell: ({
    title,
    subtitle,
    tabs,
    children,
  }: {
    title: string;
    subtitle?: string;
    tabs?: React.ReactNode;
    children: React.ReactNode;
  }) => (
    <div>
      <h1>{title}</h1>
      {subtitle ? <p>{subtitle}</p> : null}
      {tabs}
      {children}
    </div>
  ),
}));

vi.mock('../components/chat/MarkdownRenderer', () => ({
  MarkdownRenderer: ({ content }: { content: string }) => <div data-markdown>{content}</div>,
}));

vi.mock('../stores/auth', () => ({
  useAuthStore: (selector: (s: { user: { role: string } }) => unknown) =>
    selector({ user: { role: 'member' } }),
}));

const LIST_BODY = {
  courses: [
    {
      id: 'course-1',
      title: '法兰四维速成',
      category: '产品标准',
      summary: '材质/标准/压力/密封面四个维度讲清法兰',
      lessonCount: 3,
      reward: 5,
      tags: ['外贸学院', '产品标准', '法兰'],
    },
  ],
};

/** 真实后端的形状：lessons 在 course **外面** */
const DETAIL_BODY = {
  course: {
    id: 'course-1',
    title: '法兰四维速成',
    category: '产品标准',
    summary: '材质/标准/压力/密封面四个维度讲清法兰',
    lessonCount: 3,
    reward: 5,
    tags: ['外贸学院', '产品标准', '法兰'],
  },
  lessons: [
    { id: 'l1', title: '材质怎么选', order: 1, content: '## 材质\n- 碳钢 A105\n- 不锈钢 304/316L\n**要点**：介质决定材质。' },
    { id: 'l2', title: '标准与压力等级', order: 2, content: 'ASME B16.5 与 EN 1092-1 的对应关系，PN16 与 Class150 不等价。' },
    { id: 'l3', title: '密封面形式', order: 3, content: 'RF / FF / RTJ 三种密封面的适用工况与粗糙度要求。' },
  ],
};

function mockFetch(): void {
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    let body: unknown = { ok: true };
    if (url.includes('/api/academy/courses/course-1')) body = DETAIL_BODY;
    else if (url.includes('/api/academy/courses')) body = LIST_BODY;
    else if (url.includes('/api/academy/my/progress')) body = { completedLessons: [] };
    return {
      ok: true,
      json: async () => body,
    } as unknown as Response;
  }) as unknown as typeof fetch;
}

let root: Root | null = null;
let container: HTMLDivElement | null = null;

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeEach(() => {
  mockFetch();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  container = null;
  root = null;
});

async function flush(times = 8): Promise<void> {
  for (let i = 0; i < times; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    await act(async () => {
      await Promise.resolve();
    });
  }
}

async function renderPage(): Promise<void> {
  const { default: AcademyPage } = await import('./AcademyPage');
  await act(async () => {
    root?.render(
      <MemoryRouter>
        <AcademyPage />
      </MemoryRouter>,
    );
  });
  await flush();
}

function clickByText(text: string): void {
  const btn = Array.from(document.querySelectorAll('button')).find((b) =>
    (b.textContent ?? '').includes(text),
  );
  if (!btn) throw new Error(`没找到按钮：${text}`);
  act(() => {
    btn.click();
  });
}

describe('课程详情 = { course, lessons } 兄弟字段', () => {
  test('点开课程后渲染出 3 节课 + 正文（不是只剩标题）', async () => {
    await renderPage();
    clickByText('法兰四维速成');
    await flush();

    const text = document.body.textContent ?? '';
    expect(text).toContain('材质怎么选');
    expect(text).toContain('标准与压力等级');
    expect(text).toContain('密封面形式');
    // 正文真的渲染出来了（Markdown 组件被喂了 content）
    expect(document.querySelectorAll('[data-markdown]').length).toBe(3);
    expect(text).toContain('介质决定材质');
    expect(text).toContain('Class150 不等价');
    expect(text).toContain('RTJ');
  });

  test('正文里带 Markdown 记号（列表/加粗）时不会当纯文本整块吐出来', async () => {
    await renderPage();
    clickByText('法兰四维速成');
    await flush();
    const first = document.querySelector('[data-markdown]');
    expect(first?.textContent ?? '').toContain('- 碳钢 A105');
  });
});

describe('陪练已移出学习中心', () => {
  test('页面不再出现「谈判陪练」，改为指引去数字员工找教练', async () => {
    await renderPage();
    const text = document.body.textContent ?? '';
    expect(text).not.toContain('谈判陪练');
    expect(text).not.toContain('开发与谈判陪练');
    // 指引与跳转按钮在（教练 Tab 内）
    clickByText('AI 教练');
    await flush();
    const coachTab = document.body.textContent ?? '';
    expect(coachTab).toContain('想实战陪练、被出题考？找数字员工里的「教练」');
    expect(coachTab).toContain('去数字员工找教练');
    // 只剩两种教练模式
    expect(coachTab).toContain('专业知识教练');
    expect(coachTab).toContain('平台使用导师');
  });
});
