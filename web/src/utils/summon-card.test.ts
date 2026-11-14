// 召唤消息协议（web/src/utils/summon-card.ts）单测。
// 覆盖：构造→解析往返、员工/专家团两种形态、非召唤消息/损坏头降级、
// 指令原文剥离。
import { describe, expect, it } from 'vitest';
import {
  buildSummonMessage,
  parseSummonHeader,
  stripSummonHeader,
} from '../utils/summon-card';

describe('summon-card protocol', () => {
  it('employee round-trip: build → parse 还原 header，原文可剥离', () => {
    const msg = buildSummonMessage(
      {
        kind: 'employee',
        title: '询盘与报价顾问',
        subtitle: '询盘解析与贸易报价',
        members: [
          { name: '询盘与报价顾问', title: '询盘解析与贸易报价', avatar: '/experts/expert_inquiry_quote.jpg' },
        ],
      },
      '【报价初稿】请基于以下业务信息完成任务…',
    );
    const header = parseSummonHeader(msg);
    expect(header).not.toBeNull();
    expect(header!.kind).toBe('employee');
    expect(header!.title).toBe('询盘与报价顾问');
    expect(header!.members).toHaveLength(1);
    expect(header!.members![0].avatar).toBe('/experts/expert_inquiry_quote.jpg');
    expect(stripSummonHeader(msg)).toBe(
      '【报价初稿】请基于以下业务信息完成任务…',
    );
    // 协议头必须单行、位于正文开头
    expect(msg.startsWith('<!--summon:{')).toBe(true);
    expect(msg.slice(0, msg.indexOf('-->'))).not.toContain('\n');
  });

  it('team round-trip: 多成员 + 目标副标题', () => {
    const msg = buildSummonMessage(
      {
        kind: 'team',
        title: '获客突击团',
        subtitle: '客户背调 → 市场定位 → 开发信序列',
        members: [
          { name: '全球客户开发顾问', title: '销售增长' },
          { name: '市场情报与增长顾问', title: '销售增长' },
        ],
      },
      '【专家团会议：获客突击团】\n目标：…',
    );
    const header = parseSummonHeader(msg)!;
    expect(header.kind).toBe('team');
    expect(header.members).toHaveLength(2);
    expect(header.subtitle).toContain('开发信');
  });

  it('普通消息不误判：null', () => {
    expect(parseSummonHeader('你好，帮我做一份报价')).toBeNull();
    expect(parseSummonHeader('')).toBeNull();
    // 注释不在开头 → 不算召唤消息
    expect(
      parseSummonHeader('前言\n<!--summon:{"kind":"team","title":"x"}-->'),
    ).toBeNull();
  });

  it('损坏头安全降级：null，不抛异常', () => {
    expect(parseSummonHeader('<!--summon:not-json-->')).toBeNull();
    expect(parseSummonHeader('<!--summon:{"kind":"weird","title":""}-->')).toBeNull();
    expect(parseSummonHeader('<!--summon:{"kind":"team"}-->')).toBeNull();
    expect(parseSummonHeader('<!--summon:未闭合')).toBeNull();
  });

  it('stripSummonHeader 对普通消息原样返回', () => {
    expect(stripSummonHeader('普通消息')).toBe('普通消息');
  });

  it('可选字段省略时 JSON 里不出现空值键', () => {
    const msg = buildSummonMessage(
      { kind: 'employee', title: '员工' },
      '指令',
    );
    expect(msg).not.toContain('"subtitle"');
    expect(msg).not.toContain('"members"');
  });
});
