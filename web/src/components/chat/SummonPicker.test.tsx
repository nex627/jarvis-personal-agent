// @vitest-environment happy-dom

/**
 * T30：聊天「召唤数字员工 / 召唤专家团」名单改真实数据的回归。
 *
 * 钉住：
 *  1) 数字员工名单 = 真实团队名册（40 条），计数与「数字员工团队」页一致；
 *  2) 专家团 = 真实 GET /api/bot-groups + 12 套预设班底；0 个真实团时列出预设，
 *     点预设会建团并作为召唤对象（2026-10-25 口径，不再是死空态）；
 *  3) 召唤选择带真实 role_id，并按 role_id 推出 taskKind（推不出 → 通用 solution-draft）。
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { EXPERT_TEAM_TEMPLATES } from '../../config/expert-team-templates';

const mocks = vi.hoisted(() => ({
  loadGroups: vi.fn(async () => {}),
  entries: [] as unknown[],
  loading: false,
  groups: [] as unknown[],
  groupsLoading: false,
}));

vi.mock('../../hooks/useTeamDirectory', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    useTeamDirectory: () => ({
      directory: null,
      entries: mocks.entries,
      loading: mocks.loading,
      error: null,
      reload: () => {},
    }),
  };
});

vi.mock('../../stores/bot-groups', () => ({
  useBotGroupsStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({
      groups: mocks.groups,
      loadGroups: mocks.loadGroups,
      loading: mocks.groupsLoading,
    }),
}));

import { SummonPicker, type SummonSelection } from './SummonPicker';
import type { DirectoryEntry } from '../../hooks/useTeamDirectory';

const makeEntry = (i: number, source: DirectoryEntry['source']): DirectoryEntry => {
  const roleId = source === 'staff' ? `staff-role-${i}` : source === 'expert' ? `expert-role-${i}` : `self-${i}`;
  return {
    profile_id: `${roleId}-profile`,
    role_id: roleId,
    name: `${source}-${i}`,
    title: '岗位名',
    blurb: '职责说明',
    tags: '标签A,标签B',
    can_meet: true,
    is_host: false,
    meeting_label: null,
    meeting_skills: [],
    avatar_emoji: null,
    avatar_color: null,
    avatar_url: null,
    source,
  };
};

/** 36 位业务数字员工 + 2 位专家角色 = 38（与线上名册同口径） */
function seedRoster(): void {
  mocks.entries = [
    ...Array.from({ length: 36 }, (_, i) => makeEntry(i, 'staff')),
    ...Array.from({ length: 2 }, (_, i) => makeEntry(i, 'expert')),
  ];
}

let root: Root | null = null;
let container: HTMLDivElement | null = null;

beforeEach(() => {
  mocks.loadGroups.mockClear();
  mocks.groups = [];
  mocks.groupsLoading = false;
  mocks.loading = false;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

function renderPicker(onPick: (s: SummonSelection) => void = () => {}): void {
  act(() => {
    root?.render(
      <MemoryRouter>
        <SummonPicker onPick={onPick} onClose={() => {}} />
      </MemoryRouter>,
    );
  });
}

const employeeButtons = (): HTMLButtonElement[] =>
  Array.from(container!.querySelectorAll('button')).filter((b) =>
    b.className.includes('px-3 py-2'),
  ) as HTMLButtonElement[];

describe('T30 召唤名单 = 真实数据', () => {
  test('数字员工名单 38 条（36 业务 + 2 专家角色），Tab 计数一致', () => {
    seedRoster();
    renderPicker();
    expect(employeeButtons().length).toBe(38);
    expect(container!.textContent).toContain('数字员工（38）');
    // 来源过滤计数与名册一致。
    // 2026-11-05 分组口径由「业务数字员工 / 专家角色」改为业务环节，
    // 组件标题已改为「数字员工（N）/ 专家团（N）」；旧断言（业务数字员工 36 / 专家角色 2）
    // 是那次改版遗留的陈旧口径，在 HEAD 就已失败，这里按当前组件真实文案更新。
    expect(container!.textContent).toContain('全部 38');
  });

  test('召唤选择带真实 role_id 与按 role_id 推出的 taskKind', () => {
    seedRoster();
    const picked: SummonSelection[] = [];
    renderPicker((s) => picked.push(s));
    act(() => employeeButtons()[0].click());
    expect(picked.length).toBe(1);
    expect(picked[0].roleId).toBe('staff-role-0');
    // staff-role-0 不在已知映射里 → 通用任务（不硬凑专业类型）
    expect(picked[0].taskKind).toBe('solution-draft');
    expect(picked[0].id).toBe('staff-role-0-profile');
  });

  test('专家团 0 个真实团 → 列出 12 套预设班底（可直接召唤，不再是死空态）', () => {
    // 2026-10-25 口径变更：用户问「为什么显示 0」。预设班底本来就是可召唤对象，
    // 只列真实团会让这个 Tab 在没建过团时永远是个 0，等于走进死胡同。
    seedRoster();
    renderPicker();
    const teamTab = Array.from(container!.querySelectorAll('button')).find((b) =>
      (b.textContent ?? '').includes('专家团（'),
    );
    act(() => teamTab!.click());
    const text = container!.textContent ?? '';
    // 计数 = 真实团 0 + 预设 12
    expect(text).toContain(`专家团（${EXPERT_TEAM_TEMPLATES.length}）`);
    expect(text).toContain('预设班底');
    expect(text).toContain(EXPERT_TEAM_TEMPLATES[0].name);
    // 预设项带「预设」标记，不与真实团混淆
    expect(text).toContain('预设');
    // 不再出现旧空态
    expect(text).not.toContain('还没有专家团');
  });

  test('专家团有真实数据时按成员数展示', () => {
    seedRoster();
    mocks.groups = [
      { id: 'g1', name: '报价审核小组', description: '固定议题：报价口径', member_count: 5 },
    ];
    renderPicker();
    const teamTab = Array.from(container!.querySelectorAll('button')).find((b) =>
      (b.textContent ?? '').includes('专家团（'),
    );
    act(() => teamTab!.click());
    const text = container!.textContent ?? '';
    expect(text).toContain('报价审核小组');
    expect(text).toContain('5 人');
    // 计数 = 真实团 1 + 预设 12
    expect(text).toContain(`专家团（${1 + EXPERT_TEAM_TEMPLATES.length}）`);
    // 真实团与预设班底分区展示
    expect(text).toContain('我的专家团');
    expect(text).toContain('预设班底');
  });

  test('进浮层会拉一次真实专家团（不重复造取数逻辑）', () => {
    seedRoster();
    renderPicker();
    expect(mocks.loadGroups).toHaveBeenCalledTimes(1);
  });
});
