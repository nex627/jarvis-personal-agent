// @vitest-environment happy-dom

/**
 * Neo 智能体页「去示例名册」回归。
 *
 * 2026-11-05 改造后口径变了，这里同步更新：
 *   · 分组从「业务数字员工 / 专家角色 / 自建智能体」改为**外贸业务流程 8 个环节**；
 *   · 左侧竖排副导航（.nc-rail）已删除，分组变成一行筛选胶囊（.nc-filter-row）；
 *   · 一级导航固定三项：智能体 / 智能体团队 / 智能场景。
 *
 * 钉住三件事：
 *  1) 卡片数 == team-directory 返回的真实名册总数（含自建智能体）；
 *  2) 分组计数来自真实名册，空环节不渲染；
 *  3) 页面不再出现写死的示例名册与「示例」字样。
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));

import { NeoTeamWorkspace } from '../components/NeoTeamWorkspace';
import {
  DIRECTORY_TABS,
  directoryTabCounts,
  filterDirectoryEntries,
  toDirectoryEntries,
  type DirectoryEntry,
  type DirectoryProcess,
} from '../hooks/useTeamDirectory';
import type { TeamDirectory } from '../services/team-directory';

/**
 * 造一份名册：按业务环节分配人数。
 * 入参形如 { marketing: 4, sales: 3 }，未列出的环节就是 0 人。
 */
const makeDirectory = (
  byProcess: Partial<Record<DirectoryProcess, number>>,
  selfBuilt = 0,
): TeamDirectory => {
  const item = (process: DirectoryProcess, i: number) => ({
    profile_id: `${process}-${i}`,
    role_id: `${process}-${i}`,
    name: `${process}-${i}`,
    title: '岗位',
    blurb: '职责说明',
    tags: 'a,b',
    process,
    can_meet: process !== 'custom',
    is_host: false,
    meeting_label: null,
    meeting_skills: [],
    avatar_emoji: null,
    avatar_color: null,
    avatar_url: null,
  });

  const processGroups = DIRECTORY_TABS.filter(
    (t) => t.key !== 'all' && t.key !== 'custom',
  ).map((t) => {
    const key = t.key as DirectoryProcess;
    const n = byProcess[key] ?? 0;
    return {
      key,
      label: t.label,
      hint: '',
      entries: Array.from({ length: n }, (_, i) => item(key, i)),
    };
  });

  const all = processGroups.flatMap((g) => g.entries);
  const selfItems = Array.from({ length: selfBuilt }, (_, i) => item('custom', i));

  return {
    processGroups,
    all,
    selfBuilt: selfItems,
    merged_experts: [],
    totals: {
      all: all.length + selfItems.length,
      roster: all.length,
      selfBuilt,
      byProcess: Object.fromEntries(
        processGroups.map((g) => [g.key, g.entries.length]),
      ),
    },
  };
};

let root: Root | null = null;
let container: HTMLDivElement | null = null;

beforeEach(() => {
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

function renderNeo(
  entries: DirectoryEntry[],
  tab: (typeof DIRECTORY_TABS)[number]['key'] = 'all',
) {
  act(() => {
    root?.render(
      <MemoryRouter>
        <NeoTeamWorkspace
          busyId={null}
          entries={entries}
          tab={tab}
          onTab={() => {}}
          query=""
          setQuery={() => {}}
          loading={false}
          error={null}
          onRetry={() => {}}
          onInvoke={() => {}}
          onDetail={() => {}}
          teams={[]}
          teamsLoading={false}
          templatePanel={<div />}
        />
      </MemoryRouter>,
    );
  });
}

describe('Neo 智能体页 = 真实名册', () => {
  test('卡片数 == 名册总数（编制 + 自建）', () => {
    const directory = makeDirectory({ marketing: 4, sales: 3, production: 2 }, 1);
    const all = toDirectoryEntries(directory);
    expect(all.length).toBe(directory.totals.all); // 9 编制 + 1 自建

    renderNeo(filterDirectoryEntries(all, 'all', ''));
    expect(container!.querySelectorAll('.nc-employee').length).toBe(10);
  });

  test('筛选胶囊的分组计数来自真实名册，空环节不渲染', () => {
    const directory = makeDirectory({ marketing: 4, sales: 3 }, 2);
    const counts = directoryTabCounts(directory);
    expect(counts.all).toBe(9); // 4 + 3 + 2 自建
    expect(counts.marketing).toBe(4);
    expect(counts.sales).toBe(3);
    expect(counts.custom).toBe(2);
    expect(counts.supply).toBe(0); // 没有人的环节是 0，不硬凑

    renderNeo(filterDirectoryEntries(toDirectoryEntries(directory), 'all', ''));
    const chips = Array.from(container!.querySelectorAll('.nc-filter-row button'));
    const allChip = chips.find((b) => (b.textContent ?? '').includes('全部'));
    expect(allChip?.textContent).toContain('9');
    // 空环节直接 return null，所以渲染出的胶囊数少于全部 tab 数
    expect(chips.length).toBeLessThan(DIRECTORY_TABS.length);
  });

  test('切到某个业务环节只渲染该环节的人', () => {
    const directory = makeDirectory({ marketing: 4, sales: 3 });
    const all = toDirectoryEntries(directory);
    renderNeo(filterDirectoryEntries(all, 'marketing', ''), 'marketing');
    expect(container!.querySelectorAll('.nc-employee').length).toBe(4);
  });

  test('导航只有三个一级视图，且没有左侧副导航', () => {
    const directory = makeDirectory({ marketing: 4 });
    renderNeo(filterDirectoryEntries(toDirectoryEntries(directory), 'all', ''));

    const viewTabs = Array.from(
      container!.querySelectorAll('.nc-view-switch button'),
    ).map((b) => (b.textContent ?? '').trim());
    expect(viewTabs).toEqual(['智能体', '智能体团队', '智能场景']);

    // 2026-11-05：左侧「业务团队」副导航已删除
    expect(container!.querySelectorAll('.nc-rail').length).toBe(0);
  });

  test('页面不出现「示例数据 / 示例模式」字样（数据全部来自名册）', () => {
    const directory = makeDirectory({ marketing: 1 });
    renderNeo(filterDirectoryEntries(toDirectoryEntries(directory), 'all', ''));
    const text = container!.textContent ?? '';
    expect(text).not.toContain('示例数据');
    expect(text).not.toContain('示例模式');
    expect(text).not.toContain('还没有专家团');
  });

  test('搜索无结果走空态（不硬凑条目）', () => {
    const directory = makeDirectory({ marketing: 4 });
    renderNeo(
      filterDirectoryEntries(toDirectoryEntries(directory), 'all', '不存在的关键词'),
    );
    expect(container!.querySelectorAll('.nc-employee').length).toBe(0);
    expect(container!.textContent).toContain('没有匹配的员工');
  });
});
