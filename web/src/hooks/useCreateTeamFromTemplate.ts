// 用预设模板建团（原「专家会议大厅」→ 弹窗 → 现在直接内联在数字员工页）
//
// 抽成 hook 是为了让经典版与 Neo 版共用同一份逻辑，页面只负责摆放模板卡。
// 语义（从 BotGroupsPage.handleCreateFromTemplate 原样继承，别改）：
//   1) role_id → 真实 profile（拿不到 profile 的角色跳过，不阻塞建团）
//   2) 首套含主持人角色时带上 host_profile_id（templateHostRole 解析）
//   3) 任何一步失败都明确 toast，不静默；成员 0 个时只提示不建团
import { useCallback, useState } from 'react';
import { toast } from 'sonner';
import { useBotGroupsStore } from '@/stores/bot-groups';
import { useTeamDirectory } from '@/hooks/useTeamDirectory';
import type { TemplateRoleView } from '@/components/digital-staff/ExpertTeamTemplates';
import {
  templateHostRole,
  type ExpertTeamTemplate,
} from '@/config/expert-team-templates';

export interface CreateTeamFromTemplateState {
  /** role_id → 名册里的真实角色展示信息；解析不到返回 null（卡片退回展示 role_id） */
  resolveRole: (roleId: string) => TemplateRoleView | null;
  /** 用模板建团；成功后调用方通过 onCreated 拿到新团 id */
  createFromTemplate: (tpl: ExpertTeamTemplate) => Promise<void>;
  /** 正在创建的模板 key（该卡显示 loading 并禁用，避免重复提交） */
  creatingKey: string | null;
}

export function useCreateTeamFromTemplate(
  onCreated?: (groupId: string) => void,
): CreateTeamFromTemplateState {
  const createGroup = useBotGroupsStore((s) => s.createGroup);
  const addMembersBatch = useBotGroupsStore((s) => s.addMembersBatch);
  const loadGroups = useBotGroupsStore((s) => s.loadGroups);
  const { entries } = useTeamDirectory();
  const [creatingKey, setCreatingKey] = useState<string | null>(null);

  const resolveRole = useCallback(
    (roleId: string): TemplateRoleView | null => {
      const hit = entries.find((c) => c.role_id === roleId);
      if (!hit) return null;
      return {
        roleId,
        name: hit.name,
        title: hit.blurb,
        profileId: hit.profile_id,
        avatarUrl: hit.avatar_url,
        avatarEmoji: hit.avatar_emoji,
        avatarColor: hit.avatar_color,
      };
    },
    [entries],
  );

  const createFromTemplate = useCallback(
    async (tpl: ExpertTeamTemplate) => {
      if (creatingKey) return;
      const members = tpl.roles
        .map((roleId) => entries.find((c) => c.role_id === roleId))
        .filter((c): c is NonNullable<typeof c> => Boolean(c))
        .map((c) => ({ profile_id: c.profile_id, role: c.name }));
      if (members.length === 0) {
        toast.error('模板成员还没就绪，请稍后重试（名册加载中）');
        return;
      }
      const hostRoleId = templateHostRole(tpl);
      const host = hostRoleId ? entries.find((c) => c.role_id === hostRoleId) : undefined;
      const hostProfileId = host?.profile_id;

      setCreatingKey(tpl.key);
      try {
        const group = await createGroup({ name: tpl.name, description: tpl.tagline });
        if (!group) {
          toast.error('建团失败：请稍后重试');
          return;
        }
        const res = await addMembersBatch({
          group_id: group.id,
          members,
          ...(hostProfileId ? { host_profile_id: hostProfileId } : {}),
        });
        const added = res?.added?.length ?? 0;
        if (added === 0) {
          toast.error('团队已建，但成员没加进去：请到团队里手动添加成员');
        } else {
          toast.success(
            `已按「${tpl.name}」建团（${added} 位成员${hostProfileId ? ' · 含主持人' : ''}）`,
          );
        }
        await loadGroups();
        onCreated?.(group.id);
      } catch (err) {
        toast.error(`建团失败：${err instanceof Error ? err.message : '未知错误'}`);
      } finally {
        setCreatingKey(null);
      }
    },
    [addMembersBatch, createGroup, creatingKey, entries, loadGroups, onCreated],
  );

  return { resolveRole, createFromTemplate, creatingKey };
}
