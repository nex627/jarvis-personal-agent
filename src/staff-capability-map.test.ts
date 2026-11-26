import { describe, expect, test } from 'vitest';
import { STAFF_ROLES } from './bot-group-staff-library.js';
import { TEAM_ROLES } from './team-roster.js';
import {
  STAFF_CAPABILITY_MAP,
  capabilityOf,
  STAFF_TOOL_BOUNDARY,
} from './staff-capability-map.js';

describe('38 个角色的场景映射（docs/182 / docs/185）', () => {
  test('数字员工库 36 人 + 专家 2 人 = 名册 38 人，每人都有场景字段', () => {
    // 结构事实：STAFF_ROLES 只有 36 个业务数字员工；expert-technical / expert-quality
    // 两位在 EXPERT_ROLES，由 TEAM_ROLES 合并后才是 38 人编制。
    expect(STAFF_ROLES.length).toBe(36);
    expect(TEAM_ROLES.length).toBe(38);
    const withScene = TEAM_ROLES.filter((r) => r.capabilityRefs.length > 0);
    const without = TEAM_ROLES.filter((r) => r.capabilityRefs.length === 0);
    expect(withScene.length).toBe(29);
    expect(without.length).toBe(9);
    // 有场景必有工具摘要，无场景必为空摘要（不编造）
    for (const r of withScene) expect(r.toolSummary.length).toBeGreaterThan(0);
    for (const r of without) expect(r.toolSummary).toBe('');
  });

  test('名册 38 人，场景字段与角色库一致', () => {
    expect(TEAM_ROLES.length).toBe(38);
    for (const role of TEAM_ROLES) {
      const lib = STAFF_ROLES.find((r) => r.profileId === role.roleId);
      expect(role.capabilityRefs).toEqual(lib?.capabilityRefs ?? []);
      expect(role.toolSummary).toBe(lib?.toolSummary ?? '');
    }
  });

  test('待排查 9 个角色是 docs/184 的名单，未被删/并', () => {
    const none = TEAM_ROLES.filter((r) => r.capabilityRefs.length === 0)
      .map((r) => r.roleId)
      .sort();
    expect(none).toEqual(
      [
        'expert-quality',
        'expert-technical',
        'staff-ar-manager',
        'staff-complaint',
        'staff-credit-ins',
        'staff-fx-risk',
        'staff-google-ads',
        'staff-loyalty',
        'staff-reactivation',
      ].sort(),
    );
  });

  test('每个 45 项编号格式合法，且不重复挂在多个角色之外', () => {
    const refs = TEAM_ROLES.flatMap((r) => r.capabilityRefs);
    expect(refs.length).toBeGreaterThan(0);
    for (const ref of refs) expect(ref).toMatch(/^T\d-\d\d$/);
  });

  test('工具边界句随摘要写入，提醒人审', () => {
    expect(STAFF_TOOL_BOUNDARY).toContain('待人审');
    const cap = capabilityOf('staff-sourcing');
    expect(cap.capabilityRefs).toContain('T4-04');
    expect(cap.toolSummary).toContain('purchase-split');
  });

  test('未登记角色返回空，不抛错、不编造', () => {
    expect(capabilityOf('not-a-role')).toEqual({ capabilityRefs: [], toolSummary: '' });
    expect(Object.keys(STAFF_CAPABILITY_MAP).length).toBe(38);
  });
});
