import { describe, expect, test } from 'vitest';
import { TEAM_ROLES } from './team-roster.js';
import {
  STAFF_DETAILS,
  aggregateCardStatus,
  detailOf,
} from './staff-detail-content.js';

/** 卡内文案（用户默认视图）——这些词一个都不能出现（docs/190 §5）。 */
const FORBIDDEN = [/T\d-\d\d/, /purchase-split/, /RFQ/, /account_move/, /menu_id/, /mrp_subcontracting/];

describe('详情页内容（docs/191 的机器可读版本）', () => {
  test('38 个角色全部有登记（含 9 个无卡角色，不删不并）', () => {
    expect(Object.keys(STAFF_DETAILS).length).toBe(38);
    for (const role of TEAM_ROLES) {
      expect(STAFF_DETAILS[role.roleId], `${role.roleId} 未登记`).toBeDefined();
    }
  });

  test('合计 58 张卡，其中已可用 6 张（与 docs/191 §3 对得上）', () => {
    const cards = Object.values(STAFF_DETAILS).flatMap((d) => d.cards);
    expect(cards.length).toBe(58);
    expect(cards.filter((c) => c.status === 'ready').length).toBe(6);
    // 每角色不超过 3 张（190 §2.1）
    for (const detail of Object.values(STAFF_DETAILS)) {
      expect(detail.cards.length).toBeLessThanOrEqual(3);
    }
  });

  test('无卡角色恰好是 9 个待排查名单（+ 自建不在本表）', () => {
    const noCard = Object.entries(STAFF_DETAILS)
      .filter(([, d]) => d.cards.length === 0)
      .map(([id]) => id)
      .sort();
    expect(noCard).toEqual(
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

  test('卡内文案不出现能力编号与实现名（实现名只在折叠区 internal）', () => {
    for (const [roleId, detail] of Object.entries(STAFF_DETAILS)) {
      for (const card of detail.cards) {
        const copy = [
          card.label,
          card.give,
          card.back,
          ...card.tools.map((t) => t.display),
        ].join(' ');
        for (const pattern of FORBIDDEN) {
          expect(pattern.test(copy), `${roleId} / ${card.label} 命中 ${pattern}`).toBe(false);
        }
      }
    }
  });

  test('每张卡至少一个工具或如实占位（不硬塞、不空着）', () => {
    for (const detail of Object.values(STAFF_DETAILS)) {
      for (const card of detail.cards) {
        expect(card.tools.length).toBeGreaterThan(0);
        expect(card.give.trim().length).toBeGreaterThan(0);
        expect(card.back.trim().length).toBeGreaterThan(0);
      }
    }
  });

  test('状态聚合：含补充中 → 补充中；全可用 → 可用；全暂缓 → 暂缓；无卡 → null', () => {
    expect(aggregateCardStatus([])).toBeNull();
    expect(
      aggregateCardStatus([
        { label: 'a', status: 'ready', give: '', back: '', tools: [] },
        { label: 'b', status: 'partial', give: '', back: '', tools: [] },
      ]),
    ).toBe('partial');
    expect(
      aggregateCardStatus([{ label: 'a', status: 'ready', give: '', back: '', tools: [] }]),
    ).toBe('ready');
    expect(
      aggregateCardStatus([{ label: 'a', status: 'hold', give: '', back: '', tools: [] }]),
    ).toBe('hold');
  });

  test('未登记角色返回空卡，不抛错、不编造', () => {
    expect(detailOf('not-a-role')).toEqual({ cards: [] });
  });
});
