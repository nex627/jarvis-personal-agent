// 跨模块智能体联动：把业务数据构造成结构化 prompt，预填到数字员工
// 工作台输入框并自动发送。复用现有 chat store 的 sendMessage 通道，
// 不引入新的执行路径。

import { useChatStore } from '../stores/chat';
import { buildSummonMessage } from './summon-card';

export type AgentTaskKind =
  | 'followup-notes' // 跟进纪要
  | 'solution-draft' // 落地方案初稿
  | 'sales-script' // 沟通话术
  | 'quote-draft' // 报价初稿
  | 'impl-plan' // 项目实施计划
  | 'delivery-doc' // 交付文档
  | 'match-proposal' // 方案库匹配
  | 'customer-research' // 客户工商背调补全
  | 'intent-assess' // 意向等级与成交概率评估
  | 'website-plan'; // 独立站建站 / SEO / GEO 规划与内容生产

const TASK_LABELS: Record<AgentTaskKind, string> = {
  'followup-notes': '跟进纪要',
  'solution-draft': '落地方案初稿',
  'sales-script': '沟通话术',
  'quote-draft': '报价初稿',
  'impl-plan': '项目实施计划',
  'delivery-doc': '交付文档',
  'match-proposal': '方案匹配分析',
  'customer-research': '客户工商背调',
  'intent-assess': '意向评估',
  'website-plan': '建站与 SEO/GEO 规划',
};

/** 任务类型的中文标签；台账里显示"这一条派的是什么活"用的就是它。 */
export function taskKindLabel(kind: AgentTaskKind): string {
  return TASK_LABELS[kind] ?? kind;
}

/**
 * 唤起数字员工：加载群组列表找到用户主工作台，写入草稿并发送。
 * 返回是否成功提交。
 *
 * summon（可选）：提供时在消息头埋召唤协议（web/src/utils/summon-card.ts），
 * 聊天流渲染成「召唤数字员工」卡片；不提供则保持纯文本（向后兼容）。
 */
export async function invokeDigitalEmployee(
  kind: AgentTaskKind,
  context: string,
  summon?: {
    /** 卡片主标题，一般是员工名 */
    title: string;
    /** 副标题，一般是岗位/职责一句话 */
    subtitle?: string;
    /** 头像（roster avatar 路径） */
    avatar?: string;
    /** 角色库 role id（staff-finance 等）：给则自动带上已采纳的沉淀经验 */
    roleId?: string;
  },
): Promise<boolean> {
  const store = useChatStore.getState();
  if (!store.currentGroup) {
    await store.loadGroups();
  }
  const jid = useChatStore.getState().currentGroup;
  if (!jid) return false;

  // 已采纳的沉淀经验 → 附在指令前，让角色"带着经验上岗"（拉取失败静默跳过，不挡召唤）。
  let insightBlock = '';
  if (summon?.roleId) {
    try {
      const { fetchRoleInsights } = await import('../services/team-directory');
      const data = await fetchRoleInsights(summon.roleId, 'adopted');
      if (data.insights.length > 0) {
        insightBlock =
          '\n\n【我在实际任务中沉淀的经验】\n' +
          data.insights.map((it) => `- ${it.content}`).join('\n');
      }
    } catch {
      // 经验加载失败不阻塞召唤
    }
  }

  const prompt =
    `【${TASK_LABELS[kind]}】请基于以下业务信息完成任务，结果可直接用于对外输出：\n\n` +
    context +
    insightBlock;
  const payload = summon
    ? buildSummonMessage(
        {
          kind: 'employee',
          title: summon.title,
          subtitle: summon.subtitle,
          members: [
            {
              name: summon.title,
              title: summon.subtitle || '',
              ...(summon.avatar ? { avatar: summon.avatar } : {}),
            },
          ],
        },
        prompt,
      )
    : prompt;
  const ok = await useChatStore.getState().sendMessage(jid, payload);

  // 统一记账层（docs/190 §6.2）：业务页的 AI 按钮都是「人派活」，按 human 记一条。
  // 投递失败也记（delivered=false 如实落库），否则台账会漏掉失败的派发。
  // 没有 roleId 就不知道记给谁 —— 不猜、不记。
  if (summon?.roleId) {
    try {
      const { recordAgentTask } = await import('../services/team-directory');
      await recordAgentTask({
        roleId: summon.roleId,
        taskKind: kind,
        goal: context.trim().slice(0, 500),
        chatJid: jid,
        delivered: ok,
        source: 'human',
      });
    } catch {
      // 记账失败不挡调用方：活已经派出去了
    }
  }

  return ok;
}

/** 客户信息 → 结构化上下文块 */
export function customerContext(customer: {
  name: string;
  company_type?: string;
  industry?: string;
  region?: string;
  contact_name?: string;
  contact_title?: string;
  contact_phone?: string;
  source?: string;
  stage?: string;
  intent_product?: string;
  budget_estimate?: string;
  key_requirements?: string;
  follow_up_records?: string;
  next_follow_up_at?: string;
  tags?: string[];
  business_profile?: string;
  risk_notes_360?: string;
  competitor_info?: string;
  intent_level?: string;
  deal_probability?: number;
  lifecycle_stage?: string;
}): string {
  const lines = [
    `客户名称：${customer.name}`,
    customer.company_type && `企业类型：${customer.company_type}`,
    customer.industry && `所属行业：${customer.industry}`,
    customer.region && `所在地：${customer.region}`,
    customer.contact_name &&
      `联系人：${customer.contact_name}（${customer.contact_title || '职务未知'}，${customer.contact_phone || '电话未知'}）`,
    customer.source && `客户来源：${customer.source}`,
    customer.stage && `跟进阶段：${customer.stage}`,
    customer.intent_product && `意向产品：${customer.intent_product}`,
    customer.budget_estimate && `预算预估：${customer.budget_estimate}`,
    customer.key_requirements && `关键需求：\n${customer.key_requirements}`,
    customer.follow_up_records && `历史跟进记录：\n${customer.follow_up_records}`,
    customer.next_follow_up_at && `下次跟进时间：${customer.next_follow_up_at}`,
    customer.tags?.length && `标签：${customer.tags.join('、')}`,
    customer.lifecycle_stage && `生命周期阶段：${customer.lifecycle_stage}`,
    customer.business_profile && `工商背调：${customer.business_profile}`,
    customer.risk_notes_360 && `需求卡点：${customer.risk_notes_360}`,
    customer.competitor_info && `竞品信息：${customer.competitor_info}`,
    customer.intent_level && `当前意向等级：${customer.intent_level}`,
    typeof customer.deal_probability === 'number' &&
      `当前成交概率评估：${customer.deal_probability}%`,
  ].filter(Boolean);
  return lines.join('\n');
}

/** 项目信息 → 结构化上下文块 */
export function projectContext(project: {
  name: string;
  customer_name?: string | null;
  stage?: string;
  owner_person?: string;
  plan_start?: string;
  plan_end?: string;
  deliverables?: string;
  status?: string;
  acceptance_milestones?: string;
  risk_notes?: string;
  task_list?: string[];
}): string {
  const lines = [
    `项目名称：${project.name}`,
    project.customer_name && `关联客户：${project.customer_name}`,
    project.stage && `项目阶段：${project.stage}`,
    project.owner_person && `负责人：${project.owner_person}`,
    (project.plan_start || project.plan_end) &&
      `计划周期：${project.plan_start || '?'} ~ ${project.plan_end || '?'}`,
    project.status && `项目状态：${project.status}`,
    project.deliverables && `交付内容：\n${project.deliverables}`,
    project.acceptance_milestones &&
      `验收节点：\n${project.acceptance_milestones}`,
    project.risk_notes && `风险备注：${project.risk_notes}`,
    project.task_list?.length &&
      `任务清单：\n${project.task_list.map((t) => `- ${t}`).join('\n')}`,
  ].filter(Boolean);
  return lines.join('\n');
}

/** 方案信息 → 结构化上下文块 */
export function proposalContext(proposal: {
  name: string;
  industry?: string;
  customer_type?: string;
  version?: string;
  content?: string;
  quote?: string;
  tags?: string[];
}): string {
  const lines = [
    `方案名称：${proposal.name}`,
    proposal.industry && `适用行业：${proposal.industry}`,
    proposal.customer_type && `客户类型：${proposal.customer_type}`,
    proposal.version && `方案版本：${proposal.version}`,
    proposal.quote && `配套报价：${proposal.quote}`,
    proposal.tags?.length && `标签：${proposal.tags.join('、')}`,
    proposal.content && `方案内容：\n${proposal.content}`,
  ].filter(Boolean);
  return lines.join('\n');
}
