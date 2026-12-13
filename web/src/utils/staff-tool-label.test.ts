import { describe, expect, it } from 'vitest';
import { staffToolStrip } from './staff-tool-label';
import type { DirectoryEntry } from '../hooks/useTeamDirectory';

function makeEntry(
  tools: Array<{ display: string; status: string; kind?: string }>,
): DirectoryEntry {
  return {
    capability_cards: [
      {
        label: '能力卡',
        status: 'ready',
        status_label: '已接',
        give: '',
        back: '',
        tools: tools.map((t) => ({
          display: t.display,
          status: t.status as 'ready' | 'partial' | 'hold',
          status_label: '',
          kind: (t.kind ?? 'module') as 'kb' | 'odoo' | 'module',
        })),
      },
    ],
  } as unknown as DirectoryEntry;
}

describe('staffToolStrip (docs/229)', () => {
  it('把 ERP 采购页映射成「智能ERP · 采购管理」', () => {
    const r = staffToolStrip(
      makeEntry([{ display: 'ERP 采购页 · 询价比价', status: 'ready', kind: 'odoo' }]),
    );
    expect(r.labels).toEqual(['智能ERP · 采购管理']);
    expect(r.fallback).toBe(false);
  });

  it('库名保留具体名字，不写成笼统的「知识库」', () => {
    const r = staffToolStrip(
      makeEntry([{ display: '管理文库', status: 'ready', kind: 'kb' }]),
    );
    expect(r.labels).toEqual(['知识库 · 管理文库']);
  });

  it('有几个列几个：按模块去重后全部返回，不写 +N', () => {
    const r = staffToolStrip(
      makeEntry([
        { display: '订单中心报价页 · 生成报价初稿', status: 'ready', kind: 'odoo' },
        { display: '产品库 · 2936 个产品', status: 'ready', kind: 'odoo' },
        { display: '产品库 · 2936 个产品', status: 'ready', kind: 'odoo' },
      ]),
    );
    expect(r.labels).toEqual(['智能ERP · 订单管理', '智能ERP · 产品管理']);
    expect(r.labels.join(' ')).not.toContain('+');
  });

  it('四个不同模块全部列出，不省略', () => {
    const r = staffToolStrip(
      makeEntry([
        { display: 'CRM 客户档案页', status: 'ready' },
        { display: '待办中心', status: 'ready' },
        { display: '经营看板', status: 'ready' },
        { display: 'ERP 人事/考勤/假期', status: 'ready' },
      ]),
    );
    expect(r.labels).toHaveLength(4);
    expect(r.labels[0]).toBe('智能ERP · 客户管理');
    expect(r.labels[3]).toBe('智能ERP · 人事/考勤/假期');
  });

  it('只认 ready，partial 不算', () => {
    const r = staffToolStrip(
      makeEntry([{ display: '市场资料包', status: 'partial', kind: 'kb' }]),
    );
    expect(r.labels).toEqual(['方案与话术']);
    expect(r.fallback).toBe(true);
  });

  it('三施影创相关的 hold 项不进卡片，统一落到「方案与话术」', () => {
    const r = staffToolStrip(
      makeEntry([
        { display: '—（图像生成未绑，PPTX 导出未齐）', status: 'hold', kind: 'module' },
        { display: '—（社媒内容已冻结）', status: 'hold', kind: 'module' },
      ]),
    );
    expect(r.labels).toEqual(['方案与话术']);
    expect(r.labels.join(' ')).not.toContain('三施影创');
  });

  it('无能力卡的自建智能体也是「方案与话术」', () => {
    const r = staffToolStrip({ capability_cards: [] } as unknown as DirectoryEntry);
    expect(r.labels).toEqual(['方案与话术']);
    expect(r.fallback).toBe(true);
  });

  it('按显示名判断归属，不信错误的 kind', () => {
    const r = staffToolStrip(
      makeEntry([{ display: '待办中心', status: 'ready', kind: 'odoo' }]),
    );
    expect(r.labels).toEqual(['平台 · 待办中心']);
  });

  it('未命中的 display 保留原文，不编造模块名', () => {
    const r = staffToolStrip(
      makeEntry([{ display: '某新接的系统页', status: 'ready', kind: 'module' }]),
    );
    expect(r.labels).toEqual(['某新接的系统页']);
  });
});
