// @vitest-environment happy-dom

/**
 * 数字员工页「召唤」= 只把意图投进 store + 跳 /chat，**不再直接调 agent-bridge 开对话**。
 *
 * 这是产品口径变化（用户明确要求「落到输入框」），用 mock 钉住：
 *   ① invokeDigitalEmployee 未被调用；
 *   ② summon 意图被写入，内容是 employee + 真实 roleId/name/title；
 *   ③ navigate('/chat')。
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  invokeDigitalEmployee: vi.fn(async () => true),
  entries: [
    {
      profile_id: 'u1::expert-technical',
      role_id: 'expert-technical',
      name: '工艺/技术',
      title: '专家角色',
      blurb: '制造工艺与可行性',
      tags: '工艺,技术',
      source: 'expert' as const,
      process: 'production' as const,
      avatar_url: '/experts/expert_technical.jpg',
      avatar_emoji: '🔧',
      avatar_color: '#f97316',
      capability_chips: [],
    },
  ],
}));

vi.mock('react-router-dom', () => ({
  useNavigate: () => mocks.navigate,
  Link: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
  useSearchParams: () => [new URLSearchParams(), vi.fn()],
}));

vi.mock('sonner', () => ({
  toast: Object.assign(vi.fn(), {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    message: vi.fn(),
  }),
}));

vi.mock('../utils/agent-bridge', () => ({
  invokeDigitalEmployee: mocks.invokeDigitalEmployee,
}));

vi.mock('../hooks/useTeamDirectory', async () => {
  const actual = await vi.importActual<typeof import('../hooks/useTeamDirectory')>(
    '../hooks/useTeamDirectory',
  );
  return {
    ...actual,
    useTeamDirectory: () => ({
      directory: { totals: { all: 1, staff: 0, expert: 1, selfBuilt: 0, roster: 1 } },
      entries: mocks.entries,
      // 列表页按环节分区（docs/194 §4）：没有这个字段就切不出分区，卡片不会渲染
      processGroups: [
        {
          key: 'production',
          label: '生产品控',
          hint: '做得出来吗、做得好吗',
          entries: mocks.entries,
        },
      ],
      loading: false,
      error: null,
      reload: () => {},
    }),
  };
});

vi.mock('../stores/auth', () => ({
  useAuthStore: (selector: (s: { user: { role: string } }) => unknown) =>
    selector({ user: { role: 'member' } }),
}));

vi.mock('../stores/bot-groups', () => ({
  useBotGroupsStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({
      groups: [],
      loading: false,
      loadGroups: vi.fn(async () => {}),
      createGroup: vi.fn(),
      addMembersBatch: vi.fn(),
      renameGroup: vi.fn(),
      deleteGroup: vi.fn(),
    }),
}));

vi.mock('../hooks/useUiStyle', () => ({
  useUiStyle: () => ({ uiStyle: 'neo' }),
}));

const { DigitalStaffPage } = await import('./DigitalStaffPage');
const { useSummonIntentStore } = await import('../stores/summon-intent');

let root: Root | null = null;
let container: HTMLDivElement | null = null;

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeEach(() => {
  useSummonIntentStore.setState({ intent: null });
  mocks.navigate.mockClear();
  mocks.invokeDigitalEmployee.mockClear();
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

describe('数字员工页召唤 → 输入框', () => {
  test('点员工卡「召唤」：写意图 + 跳 /chat，不调用 invokeDigitalEmployee', async () => {
    await act(async () => {
      root?.render(<DigitalStaffPage />);
    });
    await act(async () => {
      await Promise.resolve();
    });

    const summonBtn = Array.from(document.querySelectorAll('button')).find((b) =>
      (b.getAttribute('aria-label') ?? '').startsWith('召唤'),
    );
    expect(summonBtn).toBeTruthy();

    await act(async () => {
      (summonBtn as HTMLButtonElement).click();
    });

    const intent = useSummonIntentStore.getState().intent;
    expect(intent).toMatchObject({
      kind: 'employee',
      id: 'u1::expert-technical',
      roleId: 'expert-technical',
      name: '工艺/技术',
      title: '专家角色',
      avatar: '/experts/expert_technical.jpg',
    });
    expect(mocks.invokeDigitalEmployee).not.toHaveBeenCalled();
    expect(mocks.navigate).toHaveBeenCalledWith('/chat');
  });
});
