// @vitest-environment happy-dom

/**
 * 专家团模板区渲染契约（2026-10-25 卡面定稿）。
 *
 * 定稿口径：
 *   - 卡面极简：主管头像 + 团名 + 分类 + 一句定位 + 「召唤」「查看专家团」两个按钮；
 *     具体介绍（intro / 能给你什么 / 产出 / 班子构成 / 典型议题）一律不进卡面，
 *     放点开后的详情弹窗——卡面信息太密反而看不清。
 *   - 召唤 = 建团并直接与主管开对话；查看 = 打开详情弹窗。
 *   - 已有真实团时默认折叠成「更多预设班底」。
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { ExpertTeamTemplates, type TemplateRoleView } from './ExpertTeamTemplates';
import { EXPERT_TEAM_TEMPLATES } from '@/config/expert-team-templates';

/** 假的名册解析：把 role_id 映射成"角色名" */
const resolveRole = (roleId: string): TemplateRoleView => ({
  roleId,
  name: `角色-${roleId}`,
  title: '岗位说明',
});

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

function render(props: Partial<React.ComponentProps<typeof ExpertTeamTemplates>> = {}) {
  act(() => {
    root?.render(
      <ExpertTeamTemplates
        hasExistingTeams={false}
        resolveRole={resolveRole}
        {...props}
      />,
    );
  });
}

const cardCount = () => container!.querySelectorAll('[data-template-card]').length;

/** 在卡片内按文字找按钮 */
function buttonIn(el: Element, text: string): HTMLButtonElement | undefined {
  return Array.from(el.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
    (b.textContent ?? '').includes(text),
  );
}

/** 打开第一张卡的详情弹窗（Dialog 走 portal，内容挂在 document.body） */
function openDetailOfFirstCard() {
  const firstCard = container!.querySelector('[data-template-card]')!;
  act(() => buttonIn(firstCard, '查看专家团')!.click());
}

describe('专家团模板区', () => {
  test('0 个真实专家团时：12 张模板卡全部渲染', () => {
    render({ hasExistingTeams: false });
    expect(cardCount()).toBe(EXPERT_TEAM_TEMPLATES.length);
    expect(cardCount()).toBe(12);
  });

  test('卡面放主管头像 + 团名 + 一句定位 + 两行简介 + 两个按钮（详细内容在弹窗）', () => {
    render({ hasExistingTeams: false });
    const first = container!.querySelector('[data-template-card]')!;
    const text = first.textContent ?? '';
    const tpl = EXPERT_TEAM_TEMPLATES[0];

    expect(text).toContain(tpl.name);
    expect(text).toContain(tpl.tagline);
    expect(text).toContain(tpl.category);
    expect(text).toContain('召唤');
    expect(text).toContain('查看专家团');

    // 卡面留两行简介（与员工卡的职责两行等量，保证两卡同高），
    // 但能力清单 / 产出 / 议题这些长内容仍然只在详情弹窗里
    expect(text).toContain(tpl.intro.slice(0, 12));
    expect(text).not.toContain(tpl.deliverable);
    expect(text).not.toContain('典型议题');
    expect(first.querySelector('.line-clamp-2')).toBeTruthy();

    // 左上角是主管头像（宿主角色 staff-ops-chief）
    // 封面人物 = 班子的第二位（用户口径），不是总管
    const avatar = first.querySelector('img, span[title]');
    expect(avatar?.getAttribute('title')).toBe(`角色-${tpl.roles[1]}`);
  });

  test('分类筛选：点某个分类只剩该分类的卡，点回「全部」恢复 12 张', () => {
    render({ hasExistingTeams: false });
    const total = EXPERT_TEAM_TEMPLATES.length;
    expect(cardCount()).toBe(total);

    const wanted = EXPERT_TEAM_TEMPLATES[0].category;
    const expected = EXPERT_TEAM_TEMPLATES.filter((t) => t.category === wanted).length;
    const chip = Array.from(
      container!.querySelectorAll<HTMLButtonElement>('button[role="tab"]'),
    ).find((b) => (b.textContent ?? '').startsWith(wanted));
    expect(chip).toBeTruthy();
    act(() => chip!.click());
    expect(cardCount()).toBe(expected);

    const all = Array.from(
      container!.querySelectorAll<HTMLButtonElement>('button[role="tab"]'),
    ).find((b) => (b.textContent ?? '').startsWith('全部'));
    act(() => all!.click());
    expect(cardCount()).toBe(total);
  });

  test('已有真实团时默认折叠，点「更多预设班底」后出现 12 张卡', () => {
    render({ hasExistingTeams: true });
    expect(cardCount()).toBe(0);
    expect(container!.textContent).toContain('更多预设班底');

    const toggle = Array.from(container!.querySelectorAll('button')).find((b) =>
      (b.textContent ?? '').includes('更多预设班底'),
    );
    expect(toggle).toBeTruthy();
    act(() => toggle!.click());
    expect(cardCount()).toBe(EXPERT_TEAM_TEMPLATES.length);
  });

  test('「查看专家团」打开详情：介绍 / 能给你什么 / 产出 / 班子构成 / 典型议题 都在', () => {
    render({ hasExistingTeams: false });
    openDetailOfFirstCard();

    const tpl = EXPERT_TEAM_TEMPLATES[0];
    const dialog = document.body.textContent ?? '';
    expect(dialog).toContain(tpl.intro);
    for (const h of tpl.highlights) expect(dialog).toContain(h);
    expect(dialog).toContain(tpl.deliverable);
    expect(dialog).toContain(tpl.scenarioExample);
    expect(dialog).toContain(`班子构成（${tpl.roles.length} 人）`);
    // 底部主按钮已改为「召唤」（点完直接进对话）
    expect(dialog).toContain('召唤');
  });

  test('详情弹窗底部按钮是「召唤」，点完把模板交给 onSummon（随后进对话）', () => {
    const summoned: string[] = [];
    render({ hasExistingTeams: false, onSummon: (tpl) => summoned.push(tpl.key) });
    openDetailOfFirstCard();

    expect(document.body.textContent).not.toContain('用这个班底建团');
    const btn = Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
      (b.textContent ?? '').includes('召唤'),
    );
    expect(btn).toBeTruthy();
    act(() => btn!.click());
    expect(summoned).toEqual([EXPERT_TEAM_TEMPLATES[0].key]);
  });

  test('「召唤」把模板交给 onSummon（页面负责建团并与主管开对话）', () => {
    const summoned: string[] = [];
    render({ hasExistingTeams: false, onSummon: (tpl) => summoned.push(tpl.key) });
    const firstCard = container!.querySelector('[data-template-card]')!;
    act(() => buttonIn(firstCard, '召唤')!.click());
    expect(summoned).toEqual([EXPERT_TEAM_TEMPLATES[0].key]);
  });

  test('正在建团的那张：召唤按钮禁用（避免重复提交）', () => {
    render({ hasExistingTeams: false, creatingKey: EXPERT_TEAM_TEMPLATES[0].key });
    const firstCard = container!.querySelector('[data-template-card]')!;
    const summon = buttonIn(firstCard, '召唤')!;
    expect(summon.disabled).toBe(true);
  });

  test('名册解析不到的角色退回 role_id（详情里不显空白）', () => {
    render({ hasExistingTeams: false, resolveRole: () => null });
    openDetailOfFirstCard();
    expect(document.body.textContent).toContain(EXPERT_TEAM_TEMPLATES[0].roles[0]);
  });
});
