/**
 * 召唤选择浮层：聊天输入框内直接召唤数字员工 / 专家团。
 * 交互对齐 WorkBuddy：点按钮或输入 @ 唤起 → 浮层选人/选团 → 确认后生成召唤 chip。
 *
 * 数据口径（T30 统一）：
 *   - 数字员工 = 真实团队名册（hooks/useTeamDirectory → GET /api/bot-groups/team-directory），
 *     三类来源（业务数字员工 / 专家角色 / 自建智能体）都可召唤，计数与「数字员工团队」页一致；
 *   - 专家团 = 真实团队（GET /api/bot-groups），0 个时给空态，不再展示写死的示例团；
 *   - 任务类型由真实 role_id 推出（taskKindForRole），推不出来时走通用任务
 *     （solution-draft），不硬凑——召唤本身始终可用。
 *
 * 消息协议复用 summon-card（<!--summon:{...}-->），零后端改动。
 */
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Loader2, Search, Users, User, X } from 'lucide-react';

import { toast } from 'sonner';
import { Input } from '@/components/ui/input';
import {
  DIRECTORY_TABS,
  capabilityChips,
  type DirectoryProcess,
  type DirectoryTabKey,
  useTeamDirectory,
} from '../../hooks/useTeamDirectory';
import { useBotGroupsStore } from '../../stores/bot-groups';
import {
  EXPERT_TEAM_TEMPLATES,
  templateCoverRole,
  type ExpertTeamTemplate,
} from '../../config/expert-team-templates';
import { taskKindForRole } from '../../services/team-directory';
import type { AgentTaskKind } from '../../utils/agent-bridge';

export interface SummonSelection {
  kind: 'employee' | 'team';
  /** 数字员工 profile id / 专家团 id */
  id: string;
  /** 真实角色库 id（自建智能体等于 profile id）；用于卡片协议溯源与任务路由 */
  roleId?: string;
  /** 由 role_id 推出的任务类型（推不出 → 通用 solution-draft） */
  taskKind?: AgentTaskKind;
  name: string;
  title: string;
  avatar?: string;
  /** 专家团成员（kind=team 时有值；真实名册取不到成员时为空数组） */
  members?: Array<{ name: string; title: string; avatar?: string }>;
  defaultBrief?: string;
}

// 2026-11-05：分组口径改为业务环节（原「业务数字员工 / 专家角色」已取消）。
// 这里只是兜底文案，实际标签以接口 processGroups 为准。
const SOURCE_LABEL: Record<DirectoryProcess, string> = {
  marketing: '获客营销',
  sales: '销售报价',
  supply: '供应链采购',
  production: '生产品控',
  fulfillment: '履约单证',
  finance: '财务风控',
  service: '客户服务',
  platform: '内部支撑',
  custom: '自建智能体',
};

export function SummonPicker({
  onPick,
  onClose,
}: {
  onPick: (selection: SummonSelection) => void;
  onClose: () => void;
}) {
  const { entries, loading } = useTeamDirectory();
  const storeGroups = useBotGroupsStore((s) => s.groups);
  const loadGroups = useBotGroupsStore((s) => s.loadGroups);
  const groupsLoading = useBotGroupsStore((s) => s.loading);
  const createGroup = useBotGroupsStore((s) => s.createGroup);
  const addMembersBatch = useBotGroupsStore((s) => s.addMembersBatch);

  const [tab, setTab] = useState<'employee' | 'team'>('employee');
  const [query, setQuery] = useState('');
  const [sourceFilter, setSourceFilter] = useState<DirectoryTabKey>('all');
  // 预设班底在建团中（一次只允许一个，避免连点建出多个同名团）
  const [creatingKey, setCreatingKey] = useState<string | null>(null);

  // 专家团名单：进浮层就拉一次真实团队（与专家会议同一接口）
  useEffect(() => {
    void loadGroups();
  }, [loadGroups]);

  const employees = useMemo(() => {
    const q = query.trim().toLowerCase();
    return entries.filter((e) => {
      if (sourceFilter !== 'all' && e.process !== sourceFilter) return false;
      if (!q) return true;
      return (
        e.name.toLowerCase().includes(q) ||
        e.title.toLowerCase().includes(q) ||
        e.blurb.toLowerCase().includes(q) ||
        e.tags.toLowerCase().includes(q)
      );
    });
  }, [entries, query, sourceFilter]);

  const teams = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return storeGroups;
    return storeGroups.filter(
      (g) =>
        g.name.toLowerCase().includes(q) ||
        (g.description ?? '').toLowerCase().includes(q),
    );
  }, [storeGroups, query]);

  /** 预设班底：卡面走「第二个人」，与数字员工页一致 */
  const presetTeams = useMemo(() => {
    const q = query.trim().toLowerCase();
    return EXPERT_TEAM_TEMPLATES.filter(
      (t) =>
        !q ||
        t.name.toLowerCase().includes(q) ||
        t.tagline.toLowerCase().includes(q) ||
        t.category.includes(q),
    ).map((tpl) => ({
      tpl,
      cover: entries.find((e) => e.role_id === templateCoverRole(tpl)),
    }));
  }, [entries, query]);

  /** 召唤预设班底：先建团（拿 groupId 与成员），再把团队作为召唤对象回传 */
  const summonPreset = async (tpl: ExpertTeamTemplate) => {
    if (creatingKey) return;
    const members = tpl.roles
      .map((rid) => entries.find((e) => e.role_id === rid))
      .filter((x): x is NonNullable<typeof x> => Boolean(x))
      .map((c) => ({ profile_id: c.profile_id, role: c.name }));
    if (members.length === 0) {
      toast.error('名册还没加载好，稍后再试');
      return;
    }
    // 同名团已存在就复用：同一套班底反复召唤不该堆出多个「全面体检团」
    const existing = storeGroups.find((g) => g.name === tpl.name);
    if (existing) {
      const cover = entries.find((e) => e.role_id === templateCoverRole(tpl));
      onPick({
        kind: 'team',
        id: existing.id,
        name: existing.name,
        title: existing.description || tpl.tagline,
        ...(cover?.avatar_url ? { avatar: cover.avatar_url } : {}),
        members: members.map((m) => ({ name: m.role, title: '' })),
        defaultBrief: existing.description || tpl.tagline,
      });
      onClose();
      return;
    }
    setCreatingKey(tpl.key);
    try {
      const group = await createGroup({ name: tpl.name, description: tpl.tagline });
      if (!group) {
        toast.error('建团失败，请稍后再试');
        return;
      }
      const cover = entries.find((e) => e.role_id === templateCoverRole(tpl));
      await addMembersBatch({
        group_id: group.id,
        members,
        ...(cover ? { host_profile_id: cover.profile_id } : {}),
      });
      await loadGroups();
      onPick({
        kind: 'team',
        id: group.id,
        name: tpl.name,
        title: tpl.tagline,
        // 团队 chip 也要有头像：用封面人物（班子第二位），与卡片一致
        ...(cover?.avatar_url ? { avatar: cover.avatar_url } : {}),
        members: members.map((m) => ({ name: m.role, title: '' })),
        defaultBrief: tpl.tagline,
      });
      onClose();
    } catch {
      toast.error('建团失败，请稍后再试');
    } finally {
      setCreatingKey(null);
    }
  };

  const countOf = (key: DirectoryTabKey): number =>
    key === 'all' ? entries.length : entries.filter((e) => e.process === key).length;

  return (
    <div className="absolute bottom-full left-0 z-50 mb-2 w-[440px] max-w-[92vw] overflow-hidden rounded-xl border border-border bg-popover shadow-xl">
      {/* Tab + 搜索 */}
      <div className="flex items-center gap-2 border-b border-border px-3 py-2">
        <button
          onClick={() => setTab('employee')}
          className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs ${
            tab === 'employee'
              ? 'bg-primary text-primary-foreground'
              : 'text-muted-foreground hover:bg-muted'
          }`}
        >
          <User className="size-3" />
          数字员工（{entries.length}）
        </button>
        <button
          onClick={() => setTab('team')}
          className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs ${
            tab === 'team'
              ? 'bg-primary text-primary-foreground'
              : 'text-muted-foreground hover:bg-muted'
          }`}
        >
          <Users className="size-3" />
          专家团（{storeGroups.length + EXPERT_TEAM_TEMPLATES.length}）
        </button>
        <div className="relative ml-auto w-36">
          <Search className="absolute left-2 top-1/2 size-3 -translate-y-1/2 text-muted-foreground" />
          <Input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索"
            className="h-7 pl-7 text-xs"
          />
        </div>
        <button
          onClick={onClose}
          className="rounded p-1 text-muted-foreground hover:bg-muted"
          aria-label="关闭召唤浮层"
        >
          <X className="size-3.5" />
        </button>
      </div>

      <div className="max-h-[340px] overflow-y-auto">
        {tab === 'employee' && (
          <>
            {/* 来源过滤：与「数字员工团队」页同一口径 */}
            <div className="flex flex-wrap gap-1 border-b border-border/60 px-3 py-2">
              {DIRECTORY_TABS.map((t) => (
                <FilterChip
                  key={t.key}
                  label={`${t.key === 'all' ? '全部' : t.label} ${countOf(t.key)}`}
                  active={sourceFilter === t.key}
                  onClick={() => setSourceFilter(t.key)}
                />
              ))}
            </div>
            {loading && (
              <div className="flex items-center justify-center gap-1.5 p-6 text-xs text-muted-foreground">
                <Loader2 className="size-3.5 animate-spin" /> 正在读取团队名册…
              </div>
            )}
            {!loading && employees.length === 0 && (
              <div className="p-6 text-center text-xs text-muted-foreground">
                没有匹配的数字员工
              </div>
            )}
            {employees.map((e) => {
              const caps = capabilityChips(e.tags, 2);
              return (
                <button
                  key={e.profile_id}
                  onClick={() =>
                    onPick({
                      kind: 'employee',
                      id: e.profile_id,
                      roleId: e.role_id,
                      // 真实 role_id → 任务类型；自建智能体等推不出的走通用任务
                      taskKind: taskKindForRole(e.role_id),
                      name: e.name,
                      title: e.title,
                      ...(e.avatar_url ? { avatar: e.avatar_url } : {}),
                    })
                  }
                  className="flex w-full items-center gap-2.5 px-3 py-2 text-left hover:bg-muted"
                >
                  {e.avatar_url ? (
                    <img
                      src={e.avatar_url}
                      alt=""
                      className="size-8 shrink-0 rounded-full border border-border/50 object-cover"
                      loading="lazy"
                    />
                  ) : (
                    <span
                      className="grid size-8 shrink-0 place-items-center rounded-full border border-border/50 text-sm"
                      style={{ backgroundColor: `${e.avatar_color ?? '#9a7a4d'}1f` }}
                      aria-hidden
                    >
                      {e.avatar_emoji || '🤖'}
                    </span>
                  )}
                  <div className="min-w-0">
                    <div className="truncate text-xs font-medium text-foreground">
                      {e.name}
                      <span className="ml-1.5 text-[10px] font-normal text-muted-foreground">
                        {SOURCE_LABEL[e.process]}
                      </span>
                    </div>
                    <div className="truncate text-[11px] text-muted-foreground">
                      {e.title}
                      {caps.length ? ` · ${caps.join('/')}` : ''}
                    </div>
                  </div>
                </button>
              );
            })}
          </>
        )}

        {tab === 'team' && (
          <>
            {groupsLoading && (
              <div className="flex items-center justify-center gap-1.5 p-6 text-xs text-muted-foreground">
                <Loader2 className="size-3.5 animate-spin" /> 正在读取专家团…
              </div>
            )}
            {!groupsLoading && teams.length > 0 && (
              <div className="px-3 py-1.5 text-[10px] font-medium text-muted-foreground">
                我的专家团
              </div>
            )}
            {teams.map((g) => (
              <button
                key={g.id}
                onClick={() =>
                  onPick({
                    kind: 'team',
                    id: g.id,
                    name: g.name,
                    title: g.description || '专家团',
                    members: [],
                    defaultBrief: g.description ?? '',
                  })
                }
                className="flex w-full items-center gap-2.5 border-b border-border/40 px-3 py-2 text-left last:border-0 hover:bg-muted"
              >
                <span className="grid size-8 shrink-0 place-items-center rounded-full bg-muted text-muted-foreground">
                  <Users className="size-4" />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-medium text-foreground">
                    {g.name}
                    <span className="ml-1.5 text-[11px] font-normal text-muted-foreground">
                      {g.member_count ?? g.bot_count ?? 0} 人
                    </span>
                  </div>
                  <div className="truncate text-[11px] text-muted-foreground">
                    {g.description || '未填写目标'}
                  </div>
                </div>
              </button>
            ))}

            {/* 预设班底：0 个真实团时也能直接召唤（点一下即建团并选中） */}
            <div className="flex items-center justify-between border-t border-border/60 px-3 py-1.5">
              <span className="text-[10px] font-medium text-muted-foreground">
                预设班底 · 点一下即建成并召唤
              </span>
              <Link
                to="/digital-staff"
                onClick={onClose}
                className="text-[10px] text-primary hover:underline"
              >
                管理
              </Link>
            </div>
            {presetTeams.length === 0 && (
              <div className="p-4 text-center text-[11px] text-muted-foreground">
                没有匹配的班底
              </div>
            )}
            {presetTeams.map(({ tpl, cover }) => (
              <button
                key={tpl.key}
                onClick={() => void summonPreset(tpl)}
                disabled={creatingKey === tpl.key}
                className="flex w-full items-center gap-2.5 border-b border-border/40 px-3 py-2 text-left last:border-0 hover:bg-muted disabled:opacity-60"
              >
                {cover?.avatar_url ? (
                  <img
                    src={cover.avatar_url}
                    alt=""
                    loading="lazy"
                    className="size-7 shrink-0 rounded-full object-cover"
                  />
                ) : (
                  <span className="grid size-7 shrink-0 place-items-center rounded-full bg-muted text-muted-foreground">
                    <Users className="size-3.5" />
                  </span>
                )}
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                    <span className="truncate">{tpl.name}</span>
                    <span className="shrink-0 rounded bg-muted px-1 text-[9px] font-normal text-muted-foreground">
                      预设
                    </span>
                  </div>
                  <div className="truncate text-[11px] text-muted-foreground">{tpl.tagline}</div>
                </div>
                {creatingKey === tpl.key && (
                  <Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground" />
                )}
              </button>
            ))}
          </>
        )}
      </div>
    </div>
  );
}

function FilterChip({
  label,
  active,
  onClick,
}: {
  label: string;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className={`rounded-full px-2 py-0.5 text-[11px] ${
        active
          ? 'bg-primary text-primary-foreground'
          : 'bg-muted text-muted-foreground hover:text-foreground'
      }`}
    >
      {label}
    </button>
  );
}
