// 建站专家派活通道。
//
// 本页不生产内容：关键词、Brief 撰写、页面正文、结构化数据都由数字员工
// 「建站专家」（roleId: staff-website）在会话里完成，本页只负责把上下文
// 组织清楚并把人送过去。失败时统一提示，不静默失败。
//
// 派活必须带上我们站的真实盘子（buildSiteContext），否则专家要从零追问
// 「你是什么站、做什么市场、现在有多少词」，等于没派活。
import { toast } from 'sonner';

import { invokeDigitalEmployee } from '../../utils/agent-bridge';
import { PLATFORM_LABELS, SITE_STATUS_LABELS, formatInt, parseLanguages } from './shared';
import type { DiagGap, DiagStriking, SiteProfile, WebsiteKpis } from './types';

/** 派活场景。 */
export type SiteExpertScene = 'diagnose' | 'briefs' | 'geo' | 'brief' | 'recheck';

/** buildSiteContext 的入参：画面上已有的真实盘子。 */
export interface SiteContextInput {
  profile: SiteProfile | null;
  kpis: WebsiteKpis | null;
  gaps: DiagGap[];
  striking: DiagStriking[];
  /** 已上线页面数；未知传 null，不写该行。 */
  pageCount: number | null;
}

/** 单个缺口词的描述；缺什么就不写什么，绝不输出 undefined。 */
function describeGap(gap: DiagGap): string {
  const extras: string[] = [];
  if (typeof gap.volume === 'number') {
    extras.push(`月搜索量 ${gap.volume.toLocaleString('zh-CN')}`);
  }
  if (gap.cluster) extras.push(`簇 ${gap.cluster}`);
  return extras.length > 0 ? `${gap.keyword}（${extras.join('，')}）` : gap.keyword;
}

/** 临门一脚词的描述。 */
function describeStriking(item: DiagStriking): string {
  const extras: string[] = [];
  if (typeof item.rank === 'number') extras.push(`当前第 ${item.rank} 名`);
  if (typeof item.clicks === 'number' && item.clicks > 0) {
    extras.push(`28 天 ${item.clicks.toLocaleString('zh-CN')} 次点击`);
  }
  return extras.length > 0 ? `${item.keyword}（${extras.join('，')}）` : item.keyword;
}

/**
 * 把驾驶舱现状拼成一段纯文本，作为建站专家的任务上下文。
 *
 * 只写确实有值的行：没有站点档案就不写「站点：」，指标缺失就跳过，
 * 保证专家读到的每一句都是真实数据。
 */
export function buildSiteContext(input: SiteContextInput): string {
  const lines: string[] = [];

  const site: string[] = [];
  if (input.profile?.domain) site.push(`域名 ${input.profile.domain}`);
  if (input.profile?.platform && input.profile.platform !== 'unknown') {
    site.push(`平台 ${PLATFORM_LABELS[input.profile.platform] ?? input.profile.platform}`);
  }
  if (input.profile?.primary_market) site.push(`主市场 ${input.profile.primary_market}`);
  const languages = parseLanguages(input.profile?.languages);
  if (languages.length > 0) site.push(`语言 ${languages.join('、')}`);
  if (input.profile?.launch_status) {
    site.push(
      `上线状态 ${SITE_STATUS_LABELS[input.profile.launch_status] ?? input.profile.launch_status}`,
    );
  }
  if (site.length > 0) lines.push(`站点：${site.join('，')}`);

  if (input.kpis) {
    const keywordBits: string[] = [`共 ${formatInt(input.kpis.keywords_total)} 个`];
    if (input.kpis.keywords_tracked > 0) {
      keywordBits.push(`${formatInt(input.kpis.keywords_tracked)} 个有排名数据`);
    }
    if (input.kpis.keywords_top10 > 0) {
      keywordBits.push(`Top10 ${formatInt(input.kpis.keywords_top10)} 个`);
    }
    keywordBits.push(`内容缺口 ${formatInt(input.kpis.gaps)} 个`);
    lines.push(`关键词：${keywordBits.join('，')}`);
  }

  const gaps = input.gaps.slice(0, 5);
  if (gaps.length > 0) {
    lines.push(`有量无页（Top ${gaps.length}）：${gaps.map(describeGap).join('；')}`);
  }

  const striking = input.striking.slice(0, 5);
  if (striking.length > 0) {
    lines.push(
      `临门一脚（排名 11–20，Top ${striking.length}）：${striking.map(describeStriking).join('；')}`,
    );
  }

  if (typeof input.pageCount === 'number') {
    lines.push(`已上线页面：${formatInt(input.pageCount)} 页`);
  }

  return lines.join('\n');
}

const SCENE_TITLES: Record<SiteExpertScene, string> = {
  diagnose: '站点诊断与规划',
  briefs: '批量出 Brief',
  geo: 'GEO 问题库优化',
  brief: '单条 Brief 撰写',
  recheck: '上线页复查',
};

const SCENE_TASKS: Record<SiteExpertScene, string> = {
  diagnose:
    '【独立站诊断与规划】请对本独立站做一轮体检与规划：\n' +
    '1. 信息架构：现有页面覆盖了哪些搜索意图，缺哪几类页（产品/解决方案/FAQ/工厂实力/对比）；\n' +
    '2. SEO：给出优先级最高的 10 个商业意图关键词，标注目标市场、预估月搜索量与难度判断；\n' +
    '3. GEO：给出 10 个 AI 引擎（ChatGPT / Perplexity / Google AI Overview）会被问到的问题，并指明该由哪一页回答；\n' +
    '4. 技术 SEO：title/meta/H1/内链/schema 的现状问题清单；\n' +
    '5. 输出未来 4 周的建站排期（先建哪 5 页、为什么）。\n' +
    '产出我直接落进驾驶舱的 Brief 与关键词台账。',
  briefs:
    '【批量出 Brief】请基于驾驶舱里的内容缺口，批量产出可直接派给写手的 Brief：\n' +
    '- 每个 Brief 包含：主关键词、建议标题、搜索意图、H2 大纲（4–7 条）、FAQ 问题（3–5 条）、\n' +
    '  建议 schema 类型、内链建议、目标词数、优先级；\n' +
    '- 优先覆盖「有量无页」与「临门一脚（排名 11–20）」两类机会；\n' +
    '- 一次给 5 条，标注理由。',
  geo:
    '【GEO 问题库优化】请优化本独立站的 AI 引擎引用表现：\n' +
    '1. 补齐买家真实会问的问题（选型、认证、交期、MOQ、验厂、对比、故障排查）；\n' +
    '2. 每个问题指明应由哪一页回答、需要哪些结构化数据（FAQPage / Product / HowTo）；\n' +
    '3. 指出当前页面最容易被 AI 引用的三个改进点；\n' +
    '4. 给出下周可抽查的问题清单。',
  brief:
    '【单条 Brief 撰写】请按下面这条 Brief 完成页面撰写，产出可直接发布的成品：\n' +
    '要求：英文正文（目标市场语言）、H1/H2 结构清晰、自然嵌入主关键词、含 3–5 组 FAQ、\n' +
    '给出对应 schema 的 JSON-LD，以及 3 条内链建议。',
  recheck:
    '【上线页复查】这页已上线满 28 天，请做一次复查：\n' +
    '1. 目标关键词当前排名变化与原因判断；\n' +
    '2. 是否已进入 AI 引擎引用，缺什么；\n' +
    '3. 下一步动作：改标题/补内链/加 FAQ/扩内容，给出具体改法。',
};

/**
 * 唤起建站专家。
 *
 * @param scene 场景，决定任务指令模板
 * @param extra 追加的上下文（站点信息、具体 Brief、页面 URL 等）
 * @returns 是否成功送达工作台
 */
export async function dispatchToSiteExpert(
  scene: SiteExpertScene,
  extra?: string,
): Promise<boolean> {
  const context = extra?.trim()
    ? `${SCENE_TASKS[scene]}\n\n【本次上下文】\n${extra.trim()}`
    : SCENE_TASKS[scene];

  const ok = await invokeDigitalEmployee('website-plan', context, {
    title: '建站专家',
    subtitle: '独立站信息架构 · SEO 文案 · 技术 SEO · GEO 结构化数据',
    roleId: 'staff-website',
  });
  if (!ok) {
    toast.error('未找到可用工作台');
    return false;
  }
  toast.success(`已把「${SCENE_TITLES[scene]}」派给建站专家`);
  return true;
}
