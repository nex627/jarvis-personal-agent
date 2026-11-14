import { tenantBrandName } from '@/config/tenant';
import type { GroupInfo } from '../types';
import type { GroupEntry } from './group-utils';

export interface AgentWorkspaceSection {
  id: string;
  name: string;
  version?: number;
  isDefault: boolean;
  items: GroupEntry[];
}

export function getAgentProfileDisplayName(name?: string | null): string {
  return !name || name === 'Default Agent' ? `${tenantBrandName()}` : name;
}

export function getCustomAgentProfiles<T extends { is_default: boolean }>(
  profiles: T[],
): T[] {
  return profiles.filter((profile) => !profile.is_default);
}

export function groupWorkspacesByAgent(
  groups: GroupEntry[],
  defaultAgentId?: string,
): AgentWorkspaceSection[] {
  const byAgent = new Map<string, AgentWorkspaceSection>();
  for (const group of groups) {
    const id = group.agent_profile_id || '__default__';
    const existing = byAgent.get(id) ?? {
      id,
      name: getAgentProfileDisplayName(group.agent_profile_name),
      version: group.agent_profile_version,
      isDefault: id === (defaultAgentId || '__default__'),
      items: [],
    };
    existing.items.push(group);
    if (!existing.version && group.agent_profile_version) {
      existing.version = group.agent_profile_version;
    }
    byAgent.set(id, existing);
  }

  return Array.from(byAgent.values())
    .map((section) => ({
      ...section,
      items: [...section.items].sort(
        (a, b) => Number(!!b.is_my_home) - Number(!!a.is_my_home),
      ),
    }))
    .sort((a, b) => {
      const defaultOrder = Number(b.isDefault) - Number(a.isDefault);
      return defaultOrder || a.name.localeCompare(b.name, 'zh-CN');
    });
}

export function getAgentNavigationTargets(section: AgentWorkspaceSection) {
  return {
    directGroup:
      section.items.find((item) => item.is_my_home) ?? section.items[0] ?? null,
    workspaces: section.items.filter((item) => !item.is_my_home),
  };
}

export function getPrimaryAgentWorkspaceRows(
  section: AgentWorkspaceSection,
): GroupEntry[] {
  const { directGroup, workspaces } = getAgentNavigationTargets(section);
  if (!directGroup) return workspaces;

  return [
    { ...directGroup, name: section.name },
    ...workspaces.filter((workspace) => workspace.jid !== directGroup.jid),
  ];
}

export function partitionAgentWorkspaceSections(
  sections: AgentWorkspaceSection[],
) {
  return {
    primary: sections.find((section) => section.isDefault) ?? null,
    custom: sections.filter((section) => !section.isDefault),
  };
}

export function isAgentSectionCollapsible(
  section: Pick<AgentWorkspaceSection, 'isDefault'>,
): boolean {
  return !section.isDefault;
}

export function buildWorkspaceAgentProfilePatch(agentProfileId: string) {
  return { agent_profile_id: agentProfileId };
}

export function buildAgentCapabilitiesHref(agentProfileId?: string | null) {
  const query = agentProfileId
    ? `?agent=${encodeURIComponent(agentProfileId)}`
    : '';
  return `/agent-profiles${query}#agent-capabilities`;
}

/**
 * 创建工作区的阻断原因。返回 null 表示可以创建。
 *
 * 顺序有意为之：名称 → 名单加载中 → 名单加载失败 → 提交中。
 * 「加载中」必须挡在「提交中」之前——名单还没到时点创建会拿空/首个 Agent
 * 静默默认下去，与「不允许静默默认」的产品红线冲突。
 *
 * profilesLoading / profilesError 做成可选：调用方若确实不涉及 Agent 选择
 * （如纯容器模板入口）可以不传，行为退化为旧版两段判断。
 */
export function workspaceCreationBlockReason(input: {
  name: string;
  submitting: boolean;
  profilesLoading?: boolean;
  profilesError?: string | null;
}): string | null {
  if (!input.name.trim()) return '请输入工作区名称';
  if (input.profilesLoading) return '正在加载智能体列表';
  if (input.profilesError) return '智能体列表加载失败';
  if (input.submitting) return '正在创建工作区';
  return null;
}

export function getWorkspaceExecutionMode(
  groups: Record<string, GroupInfo>,
  jid: string,
): 'host' | 'container' | null {
  const mode = groups[jid]?.execution_mode;
  return mode === 'host' || mode === 'container' ? mode : null;
}
