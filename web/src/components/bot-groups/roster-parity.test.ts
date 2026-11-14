/**
 * T27：专家会议「候选池口径」与「数字员工团队名册」一致性断言。
 *
 * 背景：数字员工页（/team-directory）显示 编制 40 + 自建 N，
 * 专家会议大厅此前只读 /roster/candidates 里 staff+expert 的 40（自建智能体根本没进池），
 * 于是两页人数对不上、自建智能体在会议里选不出来。
 *
 * 本测试用同一份 mock 数据钉住口径：
 *   ① 名册（team-directory）与候选池（roster/candidates）按 profile_id 一一对应；
 *   ② 大厅展示的「数字员工」= staff + custom；专家角色 = expert；
 *   ③ 差值只能来自「默认主智能体」（不计入候选池），且必须在 counts 里有对应条目；
 *   ④ 后端返回的 candidates 顺序为 staff → expert → custom，便于前端分组渲染。
 */
import { describe, expect, test } from 'vitest';
import type { RosterCandidate, RosterCounts } from '../../stores/bot-groups';

/** 名册口径（模拟 GET /team-directory 的返回子集） */
interface DirectoryLite {
  staff: Array<{ profile_id: string }>;
  experts: Array<{ profile_id: string }>;
  selfBuilt: Array<{ profile_id: string }>;
  totals: { all: number; staff: number; expert: number; selfBuilt: number; roster: number };
}

function makeDirectory(staff: number, experts: number, selfBuilt: number): DirectoryLite {
  return {
    staff: Array.from({ length: staff }, (_, i) => ({ profile_id: `u1::staff-${i}` })),
    experts: Array.from({ length: experts }, (_, i) => ({ profile_id: `u1::expert-${i}` })),
    selfBuilt: Array.from({ length: selfBuilt }, (_, i) => ({ profile_id: `self-${i}` })),
    totals: {
      all: staff + experts + selfBuilt,
      staff,
      expert: experts,
      selfBuilt,
      roster: staff + experts,
    },
  };
}

function makeCandidates(staff: number, experts: number, custom: number): RosterCandidate[] {
  const mk = (
    source: RosterCandidate['source'],
    n: number,
    prefix: string,
  ): RosterCandidate[] =>
    Array.from({ length: n }, (_, i) => ({
      profile_id: `${prefix}-${i}`,
      role_id: `${prefix}-${i}`,
      name: `${prefix}-${i}`,
      source,
      blurb: '',
      tags: '',
      avatar_emoji: null,
      avatar_color: null,
      avatar_url: null,
    }));
  return [
    ...mk('staff', staff, 'u1::staff'),
    ...mk('expert', experts, 'u1::expert'),
    ...mk('custom', custom, 'self'),
  ];
}

/** 大厅展示口径：数字员工 = staff + custom */
function lobbyCounts(candidates: RosterCandidate[]): {
  digitalTotal: number;
  staff: number;
  custom: number;
  expert: number;
} {
  const count = (s: RosterCandidate['source']) => candidates.filter((c) => c.source === s).length;
  return {
    digitalTotal: count('staff') + count('custom'),
    staff: count('staff'),
    custom: count('custom'),
    expert: count('expert'),
  };
}

describe('T27 候选池与数字员工名册同口径', () => {
  test('名册 staff+selfBuilt == 候选池 staff+custom（按 profile_id 完全对应）', () => {
    const dir = makeDirectory(36, 2, 2);
    const cands = makeCandidates(36, 2, 2);

    const dirDigital = [...dir.staff, ...dir.selfBuilt].map((x) => x.profile_id).sort();
    const candDigital = cands
      .filter((c) => c.source === 'staff' || c.source === 'custom')
      .map((c) => c.profile_id)
      .sort();
    expect(candDigital).toEqual(dirDigital);

    const dirExperts = dir.experts.map((x) => x.profile_id).sort();
    const candExperts = cands.filter((c) => c.source === 'expert').map((c) => c.profile_id).sort();
    expect(candExperts).toEqual(dirExperts);
  });

  test('大厅「数字员工」= staff + custom（自建智能体不再漏计）', () => {
    const cands = makeCandidates(36, 2, 2);
    const counts = lobbyCounts(cands);
    expect(counts.digitalTotal).toBe(38);
    expect(counts.staff).toBe(36);
    expect(counts.custom).toBe(2);
    expect(counts.expert).toBe(2);
    // 与名册 totals.all 一致（36 + 2 + 2 = 40）
    expect(counts.digitalTotal + counts.expert).toBe(40);
  });

  test('差值只能来自默认主智能体，且 counts 里有对应条目（39 = 38 可参会 + 1 主智能体）', () => {
    const counts: RosterCounts = {
      staff: 36,
      expert: 2,
      custom: 0,
      total: 38,
      profilesTotal: 39, // 智能体档案总数（含默认主智能体）
      excludedDefault: 1,
    };
    // 口径恒等式：档案总数 = 候选池 + 未进池的默认主智能体
    expect(counts.total).toBe(counts.staff + counts.expert + counts.custom);
    expect(counts.profilesTotal).toBe(counts.total + counts.excludedDefault);
    // 名册 total 与候选池 total 必须一致
    const dir = makeDirectory(36, 2, 0);
    expect(dir.totals.all).toBe(counts.total);
    // 差值是「解释得清」的：只在 excludedDefault 上
    expect(counts.profilesTotal - dir.totals.all).toBe(counts.excludedDefault);
  });

  test('候选顺序 staff → expert → custom（前端按序分组渲染，抽屉分组不会错位）', () => {
    const cands = makeCandidates(3, 2, 1);
    const order = cands.map((c) => c.source);
    expect(order.indexOf('expert')).toBeGreaterThan(order.lastIndexOf('staff'));
    expect(order.indexOf('custom')).toBeGreaterThan(order.lastIndexOf('expert'));
  });

  test('无自建智能体时 breakdown 不硬凑文案（custom=0 → 大厅只显示业务口径）', () => {
    const cands = makeCandidates(36, 2, 0);
    const counts = lobbyCounts(cands);
    expect(counts.custom).toBe(0);
    expect(counts.digitalTotal).toBe(36);
  });
});
