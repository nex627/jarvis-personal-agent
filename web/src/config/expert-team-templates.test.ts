/**
 * T33：预设专家团模板完整性。
 *
 * 模板是「建团起点」，一旦写错 role_id，用户点建团就会少人（甚至建出空团），
 * 所以在测试里把三件事钉死：
 *   1) 12 套模板齐全、key 唯一、文案达标（tagline 非空 / intro ≥ 40 字）；
 *   2) 每个 roles 里的 id 都在真实名册白名单内（与 team-directory 一致）；
 *   3) 每团恰好含至少 1 个主持类角色（staff-ops-chief 或 expert-host）。
 */
import { describe, expect, test } from 'vitest';
import {
  EXPERT_TEAM_TEMPLATES,
  EXPERT_TEAM_TEMPLATE_ROLE_IDS,
  TEMPLATE_HOST_ROLE_IDS,
  templateHostRole,
  templateKeys,
} from './expert-team-templates';

describe('预设专家团模板', () => {
  test('12 套模板齐全且 key 唯一', () => {
    expect(EXPERT_TEAM_TEMPLATES).toHaveLength(12);
    const keys = templateKeys();
    expect(new Set(keys).size).toBe(keys.length);
  });

  test('每套模板文案达标（tagline 非空 / intro ≥ 40 字 / 典型议题非空）', () => {
    for (const tpl of EXPERT_TEAM_TEMPLATES) {
      expect(tpl.name.trim().length, `${tpl.key} 缺团名`).toBeGreaterThan(0);
      expect(tpl.tagline.trim().length, `${tpl.key} 缺一句话定位`).toBeGreaterThan(6);
      expect(tpl.intro.trim().length, `${tpl.key} 介绍过短`).toBeGreaterThanOrEqual(40);
      expect(tpl.scenarioExample.trim().length, `${tpl.key} 缺典型议题`).toBeGreaterThan(6);
    }
  });

  test('roles 只能取真实名册 role_id（与 team-directory 白名单一致）', () => {
    const allowed = new Set(EXPERT_TEAM_TEMPLATE_ROLE_IDS);
    for (const tpl of EXPERT_TEAM_TEMPLATES) {
      expect(tpl.roles.length, `${tpl.key} 角色数过少`).toBeGreaterThanOrEqual(3);
      expect(tpl.roles.length, `${tpl.key} 角色数过多`).toBeLessThanOrEqual(5);
      for (const roleId of tpl.roles) {
        expect(allowed.has(roleId), `${tpl.key} 用了不存在的 role_id: ${roleId}`).toBe(true);
      }
      // 同一团不重复点同一个人
      expect(new Set(tpl.roles).size, `${tpl.key} 角色重复`).toBe(tpl.roles.length);
    }
  });

  test('每套模板至少 1 个主持类角色，且 templateHostRole 能取到', () => {
    for (const tpl of EXPERT_TEAM_TEMPLATES) {
      const hosts = tpl.roles.filter((r) =>
        (TEMPLATE_HOST_ROLE_IDS as readonly string[]).includes(r),
      );
      expect(hosts.length, `${tpl.key} 没有主持类角色`).toBeGreaterThanOrEqual(1);
      expect(templateHostRole(tpl), `${tpl.key} 取不到主持人`).toBeTruthy();
    }
  });

  test('白名单覆盖 36 位业务数字员工 + 2 位专家角色', () => {
    const staff = EXPERT_TEAM_TEMPLATE_ROLE_IDS.filter((id) => id.startsWith('staff-'));
    const expert = EXPERT_TEAM_TEMPLATE_ROLE_IDS.filter((id) => id.startsWith('expert-'));
    expect(staff).toHaveLength(36);
    expect(expert).toHaveLength(2);
    expect(EXPERT_TEAM_TEMPLATE_ROLE_IDS).toHaveLength(38);
  });
});
