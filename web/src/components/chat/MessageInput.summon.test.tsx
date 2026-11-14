// @vitest-environment happy-dom

/**
 * MessageInput 消费「召唤意图」：数字员工页点召唤 → 落到输入框 chip。
 *
 * 钉三件事：
 *   ① 挂载时 store 里有意图 → 渲染出召唤 chip（名字可见），且 store 被清空；
 *   ② 不覆盖用户已输入的草稿（draft 保存在 store，这里只验 content 不被清空的行为面：
 *      挂载时不会触发 onSend、也不会自动发消息）；
 *   ③ 点 chip 的 × → chip 消失。
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  toast: Object.assign(vi.fn(), {
    success: vi.fn(),
    error: vi.fn(),
    message: vi.fn(),
    info: vi.fn(),
  }),
}));

vi.mock('sonner', () => ({ toast: mocks.toast }));

// 输入框会间接调用这些接口（文件/技能/项目/设备），全部空实现，避免真实网络
vi.mock('../../api/client', () => ({
  api: {
    get: vi.fn(async () => []),
    post: vi.fn(async () => ({})),
    patch: vi.fn(async () => ({})),
    delete: vi.fn(async () => ({})),
  },
  apiFetch: vi.fn(async () => ({})),
}));

// 输入区里的三个选择器状态（项目/技能/连接器）用最小桩，测试只关心 chip
vi.mock('../../stores/business', () => ({
  useBusinessStore: () => ({ projects: [], loadProjects: vi.fn() }),
}));
vi.mock('../../stores/skills', () => ({
  useSkillsStore: () => ({ skills: [], loadSkills: vi.fn() }),
}));
vi.mock('../../stores/mcp-servers', () => ({
  useMcpServersStore: () => ({ servers: [], loadServers: vi.fn() }),
}));

const { MessageInput } = await import('./MessageInput');
const { useSummonIntentStore } = await import('../../stores/summon-intent');

let root: Root | null = null;
let container: HTMLDivElement | null = null;

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeEach(() => {
  useSummonIntentStore.setState({ intent: null });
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

async function flush(times = 6): Promise<void> {
  for (let i = 0; i < times; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    await act(async () => {
      await Promise.resolve();
    });
  }
}

const onSend = vi.fn(async () => true);

async function renderInput(): Promise<void> {
  await act(async () => {
    root?.render(
      <MemoryRouter>
        <MessageInput onSend={onSend} groupJid="web:test-group" />
      </MemoryRouter>,
    );
  });
  await flush();
}

describe('召唤意图落到输入框', () => {
  test('挂载时消费 store 里的意图，渲染出带名字的 chip，且 store 被清空', async () => {
    useSummonIntentStore.getState().request({
      kind: 'employee',
      id: 'p-tech',
      roleId: 'expert-technical',
      name: '工艺/技术',
      title: '专家角色',
      avatar: '/experts/expert_technical.jpg',
    });

    await renderInput();

    const chip = document.querySelector('[data-summon-chip]');
    expect(chip).toBeTruthy();
    expect(chip?.textContent).toContain('工艺/技术');
    // 头像走 summon.avatar
    expect(chip?.querySelector('img')?.getAttribute('src')).toBe('/experts/expert_technical.jpg');
    // 已经消费掉，不会二次触发
    expect(useSummonIntentStore.getState().intent).toBeNull();
    // 只是放进输入框，不替用户发消息
    expect(onSend).not.toHaveBeenCalled();
  });

  test('点 chip 上的 × 后 chip 消失', async () => {
    useSummonIntentStore.getState().request({
      kind: 'team',
      id: 'g-1',
      name: '获客突击团',
      title: '从线索到首单的完整获客链路',
    });
    await renderInput();
    expect(document.querySelector('[data-summon-chip]')?.textContent).toContain('获客突击团');

    const removeBtn = Array.from(
      document.querySelectorAll('[data-summon-chip] button'),
    ).find((b) => (b.getAttribute('aria-label') ?? '') === '移除召唤');
    expect(removeBtn).toBeTruthy();
    await act(async () => {
      (removeBtn as HTMLButtonElement).click();
    });
    await flush(2);
    expect(document.querySelector('[data-summon-chip]')).toBeNull();
  });

  test('没有意图时不会凭空出现 chip', async () => {
    await renderInput();
    expect(document.querySelector('[data-summon-chip]')).toBeNull();
  });
});
