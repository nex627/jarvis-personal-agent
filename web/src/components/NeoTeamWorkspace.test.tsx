// @vitest-environment happy-dom

/**
 * Neo 智能体页「列表页重做」回归（docs/194 §4，原型 prototype/staff-list-redesign.html）。
 *
 * 2026-11-26 口径：
 *   · 环节从「筛选」改成「分区 + 锚点条」——39 位一屏滑完，不用点 9 次筛选；
 *   · 卡片只回答「找谁」：不再有状态角标 / 「承接 N 项场景」/ 关键词 chips / 会议标签；
 *   · 一级导航固定两项：智能体 / 智能体团队（「智能场景」已于同日删除）。
 *
 * 钉住四件事：
 *  1) 卡片数 == team-directory 返回的真实名册总数（含自建智能体）；
 *  2) 空环节不渲染分区，锚点计数来自真实名册；
 *  3) 卡片上不出现任何「完成度」字样（那是详情页能力卡的事）；
 *  4) 页面不再出现写死的示例名册与「示例」字样。
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));

import { NeoTeamWorkspace } from '../components/NeoTeamWorkspace';
import {
  DIRECTORY_TABS,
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

function renderNeo(entries: DirectoryEntry[], directory: TeamDirectory, query = '') {
  act(() => {
    root?.render(
      <MemoryRouter>
        <NeoTeamWorkspace
          busyId={null}
          entries={entries}
          processGroups={directory.processGroups}
          query={query}
          setQuery={() => {}}
          loading={false}
          error={null}
          onRetry={() => {}}
          onInvoke={() => {}}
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

    renderNeo(filterDirectoryEntries(all, 'all', ''), directory);
    expect(container!.querySelectorAll('.nc-roster-card').length).toBe(10);
  });

  test('按环节分区：空环节不渲染，分区计数来自真实名册', () => {
    const directory = makeDirectory({ marketing: 4, sales: 3 }, 2);
    renderNeo(filterDirectoryEntries(toDirectoryEntries(directory), 'all', ''), directory);

    const sections = Array.from(container!.querySelectorAll('.nc-roster-section'));
    // marketing / sales / 自建 三段；其余 6 个空环节不渲染
    expect(sections.length).toBe(3);
    expect(sections.map((s) => s.getAttribute('data-section'))).toEqual([
      'marketing',
      'sales',
      'custom',
    ]);

    // 锚点：全部 + 3 段，计数取自名册
    const anchors = Array.from(container!.querySelectorAll('.nc-roster-anchors button'));
    expect(anchors.length).toBe(4);
    expect(anchors[0]?.textContent).toContain('9'); // 4 + 3 + 2 自建
    expect(anchors[1]?.textContent).toContain('获客营销');
    expect(anchors[1]?.textContent).toContain('4');
    expect(anchors[3]?.textContent).toContain('自建');
  });

  test('卡片只回答「找谁」：不出现完成度角标与承接计数', () => {
    const directory = makeDirectory({ marketing: 2, sales: 1 }, 1);
    renderNeo(filterDirectoryEntries(toDirectoryEntries(directory), 'all', ''), directory);

    const text = container!.textContent ?? '';
    for (const banned of ['可演', '备料', '暂缓', '待排查', '承接', '项场景']) {
      expect(text).not.toContain(banned);
    }
    // 关键词 chips 与会议标签也一并删掉了
    expect(container!.querySelectorAll('.nc-tags').length).toBe(0);
    expect(container!.querySelectorAll('.nc-employee-meeting-label').length).toBe(0);
  });

  test('导航只有两个一级视图，且没有左侧副导航', () => {
    const directory = makeDirectory({ marketing: 4 });
    renderNeo(filterDirectoryEntries(toDirectoryEntries(directory), 'all', ''), directory);

    const viewTabs = Array.from(
      container!.querySelectorAll('.nc-view-switch button'),
    ).map((b) => (b.textContent ?? '').trim());
    // 2026-11-26：智能场景删除（docs/194 §5）
    expect(viewTabs).toEqual(['智能体', '智能体团队']);

    // 2026-11-05：左侧「业务团队」副导航已删除
    expect(container!.querySelectorAll('.nc-rail').length).toBe(0);
  });

  test('页面不出现「示例数据 / 示例模式」字样（数据全部来自名册）', () => {
    const directory = makeDirectory({ marketing: 1 });
    renderNeo(filterDirectoryEntries(toDirectoryEntries(directory), 'all', ''), directory);
    const text = container!.textContent ?? '';
    expect(text).not.toContain('示例数据');
    expect(text).not.toContain('示例模式');
    expect(text).not.toContain('还没有专家团');
  });

  test('搜索无结果走空态（不硬凑条目）', () => {
    const directory = makeDirectory({ marketing: 4 });
    const keyword = '不存在的关键词';
    renderNeo(
      filterDirectoryEntries(toDirectoryEntries(directory), 'all', keyword),
      directory,
      keyword,
    );
    expect(container!.querySelectorAll('.nc-roster-card').length).toBe(0);
    expect(container!.textContent).toContain('没有匹配的同事');
  });
});
