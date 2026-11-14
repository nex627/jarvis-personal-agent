import { beforeEach, describe, expect, test, vi } from 'vitest';

const apiPost = vi.hoisted(() => vi.fn());
const apiGet = vi.hoisted(() => vi.fn());

vi.mock('../api/client', () => ({
  api: { post: apiPost, get: apiGet },
}));

import {
  APPROVAL_ITEMS,
  createAutomationFromDraft,
  cronFromScheduleHint,
  isValidCronExpression,
  loadAutomationBoardFromApi,
  submitAutomation,
  type BackendAutomationDraft,
} from './automation-demo';

const DRAFT: BackendAutomationDraft = {
  name: '回款提醒',
  goal: '检查逾期应收并提醒跟进催收',
  trigger_type: 'schedule',
  schedule_hint: '工作日 09:30',
  timezone: 'Asia/Shanghai',
  risk_level: '低',
  definition: {
    steps: [
      {
        key: 'query_receivables',
        tool: 'order.remind_receivable',
        description: '查询逾期未收款项',
      },
      { key: 'notify', tool: 'todo.create', description: '创建催收待办' },
    ],
    limits: { daily_max: 100 },
    stop_conditions: { max_failures: 3 },
  },
};

describe('cron 草案换算与校验', () => {
  test('把「工作日 HH:MM」换算为周一到周五 cron', () => {
    expect(cronFromScheduleHint('工作日 09:30')).toBe('30 9 * * 1-5');
  });

  test('把「每天 HH:MM」换算为每天 cron', () => {
    expect(cronFromScheduleHint('每天 18:30')).toBe('30 18 * * *');
  });

  test('无法识别的自然语言或越界时间不伪造 cron', () => {
    expect(cronFromScheduleHint('每周一 09:00')).toBe('');
    expect(cronFromScheduleHint('每天 25:00')).toBe('');
  });

  test('cron 校验与后端同口径：5 段且只含合法字符', () => {
    expect(isValidCronExpression('0 9 * * 1-5')).toBe(true);
    expect(isValidCronExpression('*/15 * * * *')).toBe(true);
    expect(isValidCronExpression('0 9 * *')).toBe(false);
    expect(isValidCronExpression('0 9 * * MON')).toBe(false);
  });
});

describe('createAutomationFromDraft', () => {
  beforeEach(() => {
    apiPost.mockReset();
  });

  test('创建成功后提交审批，返回自动化 ID', async () => {
    apiPost
      .mockResolvedValueOnce({ automation: { id: 'auto-1' } })
      .mockResolvedValueOnce({});

    const result = await createAutomationFromDraft({
      draft: DRAFT,
      scheduleExpr: '30 9 * * 1-5',
    });

    expect(result).toEqual({ ok: true, automationId: 'auto-1' });
    expect(apiPost).toHaveBeenNthCalledWith(
      1,
      '/api/business/automations',
      expect.objectContaining({
        name: '回款提醒',
        trigger_type: 'schedule',
        schedule_expr: '30 9 * * 1-5',
        timezone: 'Asia/Shanghai',
      }),
    );
    expect(apiPost).toHaveBeenNthCalledWith(
      2,
      '/api/business/automations/auto-1/submit',
    );
  });

  test('定时表达式留空时创建手动触发，不发送 schedule_expr', async () => {
    apiPost
      .mockResolvedValueOnce({ automation: { id: 'auto-2' } })
      .mockResolvedValueOnce({});

    await createAutomationFromDraft({ draft: DRAFT, scheduleExpr: '   ' });

    expect(apiPost).toHaveBeenNthCalledWith(
      1,
      '/api/business/automations',
      expect.objectContaining({ trigger_type: 'manual' }),
    );
    const body = apiPost.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(body.schedule_expr).toBeUndefined();
  });

  test('非法 cron 在发请求前被拒绝', async () => {
    const result = await createAutomationFromDraft({
      draft: DRAFT,
      scheduleExpr: '0 9 * * MON',
    });

    expect(result.ok).toBe(false);
    expect(apiPost).not.toHaveBeenCalled();
  });

  test('创建成功但提交失败时返回 automationId，避免用户重复创建', async () => {
    apiPost
      .mockResolvedValueOnce({ automation: { id: 'auto-3' } })
      .mockRejectedValueOnce(new Error('该自动化不在草稿状态'));

    const result = await createAutomationFromDraft({
      draft: DRAFT,
      scheduleExpr: '30 9 * * 1-5',
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.automationId).toBe('auto-3');
    expect(result.error).toContain('已创建为草稿');
    expect(result.error).toContain('该自动化不在草稿状态');
  });

  test('创建接口失败时不返回 automationId', async () => {
    apiPost.mockRejectedValueOnce(new Error('name 与 goal 必填'));

    const result = await createAutomationFromDraft({
      draft: DRAFT,
      scheduleExpr: '',
    });

    expect(result).toEqual({ ok: false, error: 'name 与 goal 必填' });
  });
});

describe('审批队列映射', () => {
  beforeEach(() => {
    apiGet.mockReset();
  });

  test('待审批记录的提交人 id 映射到 requesterId（据此做审批回避）', async () => {
    apiGet.mockImplementation(async (url: string) => {
      if (url === '/api/tasks') return { tasks: [], groupNames: {} };
      if (url === '/api/business/automations') {
        return {
          automations: [
            {
              id: 'auto-9',
              name: '回款提醒',
              goal: '检查逾期应收并提醒跟进催收',
              status: 'pending_approval',
              owner_user_id: 'u1',
              created_by: 'u1',
              pending_requester_id: 'u2',
              trigger_type: 'schedule',
              schedule_expr: '30 9 * * 1-5',
              timezone: 'Asia/Shanghai',
              risk_level: '低',
              updated_at: '2026-10-20T01:00:00.000Z',
              current_version: 1,
            },
          ],
        };
      }
      if (url === '/api/business/automations/auto-9')
        return { versions: [] };
      throw new Error(`unexpected url: ${url}`);
    });

    const result = await loadAutomationBoardFromApi('admin-1');

    expect(result.source).toBe('real');
    expect(APPROVAL_ITEMS).toHaveLength(1);
    expect(APPROVAL_ITEMS[0]).toMatchObject({
      automationId: 'auto-9',
      requesterId: 'u2',
      state: '待确认',
    });
  });
});

describe('submitAutomation', () => {
  beforeEach(() => {
    apiPost.mockReset();
  });

  test('提交已有草稿走 submit 接口', async () => {
    apiPost.mockResolvedValueOnce({});

    const result = await submitAutomation('auto-1');

    expect(result).toEqual({ ok: true });
    expect(apiPost).toHaveBeenCalledWith(
      '/api/business/automations/auto-1/submit',
    );
  });

  test('提交失败返回后端错误', async () => {
    apiPost.mockRejectedValueOnce(new Error('仅草稿可提交'));

    const result = await submitAutomation('auto-1');

    expect(result).toEqual({ ok: false, error: '仅草稿可提交' });
  });
});
