// 召唤意图 store：request 写入、consume 取走并清空、后写入覆盖先写入
import { beforeEach, describe, expect, test } from 'vitest';
import { useSummonIntentStore } from './summon-intent';

const employee = {
  kind: 'employee' as const,
  id: 'p-tech',
  roleId: 'expert-technical',
  taskKind: 'solution-draft' as const,
  name: '工艺/技术',
  title: '专家角色',
};

beforeEach(() => {
  useSummonIntentStore.setState({ intent: null });
});

describe('summon-intent store', () => {
  test('request 后 consume 能取到，第二次 consume 为 null', () => {
    useSummonIntentStore.getState().request(employee);
    expect(useSummonIntentStore.getState().intent).toEqual(employee);

    const first = useSummonIntentStore.getState().consume();
    expect(first).toEqual(employee);
    // 取走即清空：避免用户回退再进聊天又被老意图劫持
    expect(useSummonIntentStore.getState().intent).toBeNull();
    expect(useSummonIntentStore.getState().consume()).toBeNull();
  });

  test('后召唤的覆盖前面的（长度 1 的意图队列）', () => {
    const team = {
      kind: 'team' as const,
      id: 'g-1',
      name: '获客突击团',
      title: '从线索到首单的完整获客链路',
      members: [{ name: '运营中枢', title: '经营协调专员（内部调度）' }],
    };
    useSummonIntentStore.getState().request(employee);
    useSummonIntentStore.getState().request(team);
    expect(useSummonIntentStore.getState().consume()).toEqual(team);
  });
});
