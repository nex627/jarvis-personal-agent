// 对话输入选项栏 — 与输入框同水平线的会话上下文选择条。
// - 「工作任务 / 本地任务」合并为一个下拉菜单控件：
//   工作任务 = 普通聊天；本地任务 = 点击自动进入独立的本地任务工作区（操控电脑）
// - 本地任务工作区内额外显示「确认模式」下拉（严格确认/按需确认/完全放开），
//   直接保存到设备设置
// - 下方延续原有功能版块：项目 / 技能 / 连接器 / 添加文件（桌面端也显示）
// - 选中态 Bronze 高亮
// - 项目/技能/连接器状态按会话（groupJid）持久化到 localStorage

import { useEffect, useMemo, useState, useRef } from 'react';
import {
  Briefcase,
  ChevronDown,
  ChevronUp,
  X,
  Laptop,
  Lock,
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { api } from '../../api/client';
import { useBusinessStore, type BizProject } from '../../stores/business';
import { useSkillsStore } from '../../stores/skills';
import { useMcpServersStore } from '../../stores/mcp-servers';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { useAuthStore } from '../../stores/auth';
import { toast } from 'sonner';

/** 本地任务工作区固定 jid 前缀（web:local-task-{userId}） */
const LOCAL_TASK_JID_PREFIX = 'web:local-task-';

/** 绑定设备摘要（在线状态/确认模式，来自 GET /api/devices） */
export interface DeviceSummary {
  id: string;
  name: string;
  online: boolean;
  /** 0=严格确认 1=按需确认 2=完全放开 */
  confirm_mode?: number;
}

/** 本机执行确认三档（与设备中心 DevicesPage 文案一致） */
const CONFIRM_MODES: Record<number, { name: string; hint: string }> = {
  0: { name: '严格确认', hint: '截图自动执行；写文件/点击/命令每次弹窗确认' },
  1: { name: '按需确认', hint: '截图自动；每类任务首次弹窗，5 分钟内同类自动放行' },
  2: { name: '完全放开', hint: '全部任务自动执行，不再弹窗' },
};

export type InputWorkMode = 'work' | 'project' | 'skills' | 'connectors';

export interface InputContextState {
  mode: InputWorkMode;
  projectId: string;
  skillIds: string[];
  connectorIds: string[];
}

const DEFAULT_STATE: InputContextState = {
  mode: 'work',
  projectId: '',
  skillIds: [],
  connectorIds: [],
};

const STORAGE_KEY_PREFIX = 'hc-input-context-';

export function loadInputContext(groupJid: string | undefined): InputContextState {
  if (!groupJid) return DEFAULT_STATE;
  try {
    const raw = localStorage.getItem(STORAGE_KEY_PREFIX + groupJid);
    if (!raw) return DEFAULT_STATE;
    const parsed = JSON.parse(raw) as Partial<InputContextState>;
    return {
      mode: (['work', 'project', 'skills', 'connectors'] as const).includes(
        parsed.mode as InputWorkMode,
      )
        ? (parsed.mode as InputWorkMode)
        : 'work',
      projectId: typeof parsed.projectId === 'string' ? parsed.projectId : '',
      skillIds: Array.isArray(parsed.skillIds)
        ? parsed.skillIds.filter((s) => typeof s === 'string')
        : [],
      connectorIds: Array.isArray(parsed.connectorIds)
        ? parsed.connectorIds.filter((s) => typeof s === 'string')
        : [],
    };
  } catch {
    return DEFAULT_STATE;
  }
}

export function saveInputContext(
  groupJid: string | undefined,
  state: InputContextState,
) {
  if (!groupJid) return;
  try {
    localStorage.setItem(STORAGE_KEY_PREFIX + groupJid, JSON.stringify(state));
  } catch {
    // localStorage 满或禁用 — 静默降级为会话内状态
  }
}

/** 把选项栏状态拼成随消息发送的上下文前缀（发送时注入） */
export function buildContextPrefix(
  state: InputContextState,
  projectName: string,
  skillNames: string[],
  connectorNames: string[],
): string {
  if (state.mode === 'work') return '';
  const lines: string[] = [];
  if (state.mode === 'project' && projectName) {
    lines.push(
      `[已绑定项目：${projectName}] 请自动读取该项目的关联 CRM 客户档案、配套方案与知识库资料后再作答。`,
    );
  }
  if (state.skillIds.length > 0 && skillNames.length > 0) {
    lines.push(`[已勾选技能：${skillNames.join('、')}]`);
  }
  if (state.connectorIds.length > 0 && connectorNames.length > 0) {
    lines.push(`[已选择连接器：${connectorNames.join('、')}]`);
  }
  return lines.length > 0 ? `${lines.join('\n')}\n\n` : '';
}

interface Props {
  groupJid?: string;
  state: InputContextState;
  onChange: (next: InputContextState) => void;
  /** 行首插槽（如「＋」加号，WorkBuddy 布局里它在最左） */
  leadingSlot?: React.ReactNode;
  /** 末尾附加的自定义按钮（如「添加文件」），与选项同一水平线 */
  extraSlot?: React.ReactNode;
  /** 行尾右侧操作区（会话标签块 / 编辑 / 文件 / 发送按钮），与标签行同处一行 */
  rightSlot?: React.ReactNode;
  /** 绑定设备摘要（来自 GET /api/devices），用于本地任务模式描述与状态徽标 */
  device?: DeviceSummary | null;
}

/**
 * 「上下文」下拉：把原来三个并列文字按钮（项目 / 技能 / 连接器）收进一个 popover。
 *
 * 只收 UI，不动数据：点某一行仍然是 `patch({ mode })`，下方原有的选择面板、
 * localStorage 持久化、注入消息的三行前缀文本全部沿用原实现。
 */
/** 「工作任务 / 本地任务」下拉选：一个按钮，点开选当前工作模式。
 *  普通会话：默认「工作任务」；选「本地任务」→ 创建/进入独立本地任务工作区。
 *  本地任务工作区：显示「本地任务」；选「工作任务」→ 跳回主聊天窗口。 */
function WorkModeDropdown({ isLocalTaskGroup }: { isLocalTaskGroup: boolean }) {
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('click', onDoc);
    return () => document.removeEventListener('click', onDoc);
  }, [open]);

  const select = async (mode: 'work' | 'local') => {
    setOpen(false);
    if (busy) return;
    if (mode === 'work') {
      if (!isLocalTaskGroup) return; // 已在普通工作模式
      setBusy(true);
      try {
        const res = await api.get<{
          groups: Record<string, { folder: string; is_my_home?: boolean | number }>;
        }>('/api/groups');
        const homeFolder = Object.values(res.groups).find((g) => !!g.is_my_home)
          ?.folder;
        if (homeFolder) navigate(`/chat/${homeFolder}`);
      } catch {
        // 静默失败
      } finally {
        setBusy(false);
      }
      return;
    }
    if (isLocalTaskGroup) return; // 已在本地任务工作区
    setBusy(true);
    try {
      const res = await api.post<{ success: boolean; folder: string }>(
        '/api/groups/local-task',
      );
      navigate(`/chat/${res.folder}`);
    } catch {
      // 静默失败：不打断输入区操作
    } finally {
      setBusy(false);
    }
  };

  const currentIsWork = !isLocalTaskGroup;
  const Icon = currentIsWork ? Briefcase : Laptop;

  const itemClass = (active: boolean) =>
    `flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[11px] transition-colors cursor-pointer ${
      active ? 'bg-bronze-100/70 text-bronze-700' : 'text-foreground hover:bg-muted'
    } ${busy ? 'opacity-60 pointer-events-none' : ''}`;

  return (
    <span ref={ref} className="relative inline-flex">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="inline-flex min-h-8 items-center gap-1 rounded-md px-2 text-[11px] font-medium text-foreground transition-colors hover:bg-muted cursor-pointer"
        title="工作模式：普通聊天（工作任务）/ 操控电脑（本地任务）"
      >
        <Icon className="size-3" />
        {currentIsWork ? '工作任务' : '本地任务'}
        <ChevronDown className="size-2.5 text-muted-foreground" />
      </button>
      {open && (
        <div className="absolute bottom-full left-0 z-50 mb-1 min-w-48 rounded-lg border border-border bg-popover p-1 shadow-lg">
          <button type="button" onClick={() => select('work')} className={itemClass(currentIsWork)}>
            <Briefcase className="size-3 shrink-0" />
            <span>
              <span className="block font-medium">工作任务</span>
              <span className="block text-[10px] text-muted-foreground">普通聊天，通用助手能力</span>
            </span>
          </button>
          <button type="button" onClick={() => select('local')} className={itemClass(!currentIsWork)}>
            <Laptop className="size-3 shrink-0" />
            <span>
              <span className="block font-medium">本地任务</span>
              <span className="block text-[10px] text-muted-foreground">独立对话，操控你这台电脑</span>
            </span>
          </button>
        </div>
      )}
    </span>
  );
}

/** 本机执行确认模式下拉（严格/按需/放开）——仅在本地任务工作区显示。
 *  切换直接保存到设备设置（PATCH /api/devices/:id），立即生效。 */
/**
 * 本机执行确认三档下拉（严格确认 / 按需确认 / 完全放开）。
 *
 * 2026-10-25：从「设备级」提升为「账号级偏好」——
 *   - 永远可点（不再因为未绑设备就 disabled，用户明确要求每个账号能自己选）；
 *   - 取值优先账号偏好，没有则退回设备值；
 *   - 选择后先写账号偏好（PATCH /api/auth/me/confirm-mode，后端会顺带同步该用户
 *     名下所有设备），绑了设备再补一次设备 PATCH 保持双写一致；
 *   - 失败不再静默：toast 报错，否则用户会以为「点了没反应」。
 */
export function ConfirmModeDropdown({
  device,
  accountMode,
  onModeChange,
}: {
  device: DeviceSummary | null;
  /** 账号级偏好（来自 auth store 的 user.confirm_mode）；无则退回设备值 */
  accountMode?: number | null;
  onModeChange?: (mode: number) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState<number | null>(null);
  const ref = useRef<HTMLElement | null>(null);
  const storeMode = useAuthStore((s) => s.user?.confirm_mode);
  const effectiveAccountMode =
    accountMode !== undefined ? accountMode : (storeMode ?? null);
  const mode = pending ?? effectiveAccountMode ?? device?.confirm_mode ?? 0;

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('click', onDoc);
    return () => document.removeEventListener('click', onDoc);
  }, [open]);

  const setMode = async (m: number) => {
    setOpen(false);
    if (m === mode || busy) return;
    setBusy(true);
    // 立即反馈：先乐观更新本地值，失败再回滚
    setPending(m);
    try {
      await api.patch('/api/auth/me/confirm-mode', { confirm_mode: m });
      if (device?.id) {
        await api.patch(`/api/devices/${encodeURIComponent(device.id)}`, {
          confirm_mode: m,
        });
      }
      // 同步 auth store，页面上其它读账号偏好的地方立刻一致
      const current = useAuthStore.getState().user;
      if (current) useAuthStore.setState({ user: { ...current, confirm_mode: m } });
      onModeChange?.(m);
    } catch (err) {
      setPending(null);
      toast.error(
        `确认模式保存失败：${err instanceof Error ? err.message : '请稍后重试'}`,
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <span ref={ref} className="relative inline-flex items-center">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="inline-flex min-h-8 items-center gap-1 rounded-md px-2 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground cursor-pointer"
        title={
          device?.id
            ? `本机执行确认模式：${CONFIRM_MODES[mode]?.name ?? ''}（${CONFIRM_MODES[mode]?.hint ?? ''}）`
            : `当前账号偏好：${CONFIRM_MODES[mode]?.name ?? ''}（绑定设备后生效）`
        }
      >
        <Lock className="size-3" />
        {CONFIRM_MODES[mode]?.name ?? '确认模式'}
        <ChevronDown className="size-2.5 text-muted-foreground" />
      </button>
      {open && (
        <div className="absolute bottom-full left-0 z-50 mb-1 min-w-60 rounded-lg border border-border bg-popover p-1 shadow-lg">
          {[0, 1, 2].map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => void setMode(m)}
              className={`flex w-full items-start gap-1.5 rounded-md px-2 py-1.5 text-left transition-colors cursor-pointer ${
                m === mode
                  ? 'bg-bronze-100/70 text-bronze-700'
                  : 'hover:bg-muted text-foreground'
              } ${busy ? 'opacity-60 pointer-events-none' : ''}`}
            >
              <span className="mt-0.5 text-[11px] leading-none">{m === mode ? '●' : '○'}</span>
              <span>
                <span className="block text-[11px] font-medium">{CONFIRM_MODES[m]?.name}</span>
                <span className="block text-[10px] text-muted-foreground">
                  {CONFIRM_MODES[m]?.hint}
                </span>
              </span>
            </button>
          ))}
        </div>
      )}
    </span>
  );
}

export function InputContextBar({ groupJid, state, onChange, leadingSlot, extraSlot, rightSlot, device }: Props) {
  const { projects, loadProjects } = useBusinessStore();
  const { skills, loadSkills } = useSkillsStore();
  const { servers, loadServers } = useMcpServersStore();
  const [projectPickerOpen, setProjectPickerOpen] = useState(false);
  const [skillPickerOpen, setSkillPickerOpen] = useState(false);
  // 桌面端与移动端同样显示完整功能版块（项目/技能/连接器/添加文件）；
  // 「工作任务|本地任务」并入上方分段控件。模式描述文字仅移动端展示。
  const isMobile = useMediaQuery('(max-width: 767px)');
  const isLocalTaskGroup = !!groupJid && groupJid.startsWith(LOCAL_TASK_JID_PREFIX);

  // 懒加载选项数据（首次挂载拉一次；样板数据已由各页面 seed）
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    if (loaded) return;
    setLoaded(true);
    loadProjects();
    loadSkills();
    loadServers();
  }, [loaded, loadProjects, loadSkills, loadServers]);

  // 会话切换时重载持久化状态
  useEffect(() => {
    onChange(loadInputContext(groupJid));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groupJid]);

  const boundProject: BizProject | undefined = projects.find(
    (p) => p.id === state.projectId,
  );
  const availableSkills = useMemo(
    () => skills.filter((s) => s.enabled && s.userInvocable),
    [skills],
  );
  const availableConnectors = useMemo(
    () => servers.filter((s) => s.enabled),
    [servers],
  );

  const patch = (partial: Partial<InputContextState>) => {
    const next = { ...state, ...partial };
    saveInputContext(groupJid, next);
    onChange(next);
  };

  const activeDesc = (() => {
    switch (state.mode) {
      case 'work':
        return '标准工作助手模式';
      case 'project':
        return boundProject ? `已绑定「${boundProject.name}」` : '未绑定项目';
      case 'skills':
        return state.skillIds.length
          ? `已选 ${state.skillIds.length} 项技能`
          : '未选技能';
      case 'connectors':
        return state.connectorIds.length
          ? `已选 ${state.connectorIds.length} 个连接器`
          : '未选连接器';
    }
  })();

  return (
    <div>
      {/* 第2行：标签行（左，移动端显示） + 右侧操作区（会话标签块/编辑/文件/发送）— 同一行 */}
      <div
        className="flex items-center flex-wrap gap-1"
        style={{ padding: '8px 12px' }}
      >
        {/* 行首插槽（＋加号）：WorkBuddy 布局里它是最左第一个控件 */}
        {leadingSlot}
        {/* 工作模式下拉：一个控件里的两个选项（工作任务 / 本地任务） */}
        <WorkModeDropdown isLocalTaskGroup={isLocalTaskGroup} />
        {/* 本地任务工作区内：本机执行确认模式下拉 */}
        {/* 确认模式已提升为账号级、由输入区底部统一渲染（MessageInput），这里不再重复放一个 */}
        {/* 项目 / 技能 / 连接器已并入「＋」菜单（用户口径：不许再多一个上下文按钮） */}
        {/* 位于本地任务独立工作区时，显示本机节点在线状态徽标 */}
        {isLocalTaskGroup && (
          <span
            className="inline-flex min-h-8 items-center gap-1 rounded-md px-2 text-[11px] font-medium"
            title={
              device
                ? `已绑定设备「${device.name}」${device.online ? '在线' : '离线'}`
                : '尚未绑定本机节点，请确保电脑端已启动'
            }
          >
            <span
              className={`inline-block size-1.5 rounded-full ${
                device?.online ? 'bg-emerald-500' : 'bg-muted-foreground/40'
              }`}
            />
            <span className={device?.online ? 'text-emerald-600' : 'text-muted-foreground'}>
              本地节点{device?.online ? '在线' : '离线'}
            </span>
          </span>
        )}
        {/* 附加槽位（添加文件）— 桌面与移动端均显示 */}
        {extraSlot}
        {/* 模式描述 — 仅移动端显示 */}
        {isMobile && (
          <span className="hidden text-[10px] text-muted-foreground/80 sm:inline">
            {activeDesc}
          </span>
        )}
        {/* 右侧操作区：会话上下文标签块 → 编辑 → 文件 → 发送（桌面与移动均保留） */}
        <span className="ml-auto flex items-center gap-0.5">{rightSlot}</span>
      </div>

      {/* 项目选择面板 */}
      {state.mode === 'project' && (
        <div className="mt-1.5 rounded-lg border border-border bg-muted/30 p-2">
          <div className="mb-1 flex items-center justify-between">
            <span className="text-[10px] font-medium text-muted-foreground">
              绑定项目：AI 自动读取关联 CRM/方案/知识库
            </span>
            <button
              type="button"
              onClick={() => patch({ mode: 'work' })}
              className="inline-flex items-center gap-0.5 text-[10px] text-muted-foreground hover:text-foreground cursor-pointer"
              aria-label="关闭项目面板"
            >
              <X className="size-2.5" />
              关闭
            </button>
          </div>
          <button
            type="button"
            onClick={() => setProjectPickerOpen((o) => !o)}
            className="flex min-h-8 w-full items-center justify-between rounded-md px-2 text-[11px] text-foreground/80 hover:bg-muted cursor-pointer"
          >
            <span className="truncate">
              {boundProject
                ? `📦 ${boundProject.name}（${boundProject.stage}）`
                : '选择要绑定的项目…'}
            </span>
            {projectPickerOpen ? (
              <ChevronUp className="size-3 shrink-0 text-muted-foreground" />
            ) : (
              <ChevronDown className="size-3 shrink-0 text-muted-foreground" />
            )}
          </button>
          {projectPickerOpen && (
            <div className="max-h-36 space-y-0.5 overflow-y-auto">
              {projects.length === 0 && (
                <p className="px-2 py-1 text-[11px] text-muted-foreground">
                  暂无项目，请先在「项目管理」创建
                </p>
              )}
              {projects.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => {
                    patch({ projectId: p.id });
                    setProjectPickerOpen(false);
                  }}
                  className={`flex w-full min-h-8 items-center justify-between rounded-md px-2 text-left text-[11px] transition-colors cursor-pointer ${
                    state.projectId === p.id
                      ? 'bg-primary/10 text-primary'
                      : 'hover:bg-muted'
                  }`}
                >
                  <span className="truncate">{p.name}</span>
                  <span className="ml-2 shrink-0 text-[10px] text-muted-foreground">
                    {p.status}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* 技能选择面板 */}
      {state.mode === 'skills' && (
        <div className="mt-1.5 rounded-lg border border-border bg-muted/30 p-2">
          <div className="mb-1 flex items-center justify-between">
            <span className="text-[10px] font-medium text-muted-foreground">
              勾选本次对话启用的技能（可多选）
            </span>
            {state.skillIds.length > 0 && (
              <button
                type="button"
                onClick={() => patch({ skillIds: [] })}
                className="inline-flex items-center gap-0.5 text-[10px] text-muted-foreground hover:text-foreground cursor-pointer"
              >
                <X className="size-2.5" />
                清空
              </button>
            )}
          </div>
          {skillPickerOpen || state.skillIds.length === 0 ? (
            <div className="max-h-32 space-y-0.5 overflow-y-auto">
              {availableSkills.length === 0 && (
                <p className="px-2 py-1 text-[11px] text-muted-foreground">
                  暂无可用技能，请到「能力库 / 连接器」安装
                </p>
              )}
              {availableSkills.map((s) => {
                const checked = state.skillIds.includes(s.id);
                return (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() =>
                      patch({
                        skillIds: checked
                          ? state.skillIds.filter((x) => x !== s.id)
                          : [...state.skillIds, s.id],
                      })
                    }
                    className={`flex min-h-8 w-full items-center gap-2 rounded-md px-2 text-left text-[11px] transition-colors cursor-pointer ${
                      checked
                        ? 'bg-primary/10 text-primary'
                        : 'hover:bg-muted text-foreground/80'
                    }`}
                  >
                    <span
                      className={`flex size-3.5 shrink-0 items-center justify-center rounded border ${
                        checked
                          ? 'border-primary bg-primary text-primary-foreground'
                          : 'border-border'
                      }`}
                    >
                      {checked && (
                        <svg viewBox="0 0 12 12" className="size-2.5">
                          <path
                            d="M2.5 6.5l2.5 2.5 4.5-5"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2"
                            strokeLinecap="round"
                          />
                        </svg>
                      )}
                    </span>
                    <span className="truncate font-medium">{s.name}</span>
                    <span className="ml-auto shrink-0 truncate text-[10px] text-muted-foreground">
                      {s.description?.slice(0, 20)}
                    </span>
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="flex flex-wrap gap-1">
              {state.skillIds.map((id) => {
                const s = availableSkills.find((x) => x.id === id);
                return (
                  <span
                    key={id}
                    className="inline-flex items-center gap-1 rounded-md bg-brand-50 px-1.5 py-0.5 text-[10px] text-primary"
                  >
                    {s?.name || id}
                    <button
                      type="button"
                      onClick={() =>
                        patch({ skillIds: state.skillIds.filter((x) => x !== id) })
                      }
                      className="cursor-pointer"
                      aria-label={`移除技能 ${s?.name || id}`}
                    >
                      <X className="size-2.5" />
                    </button>
                  </span>
                );
              })}
              <button
                type="button"
                onClick={() => setSkillPickerOpen(true)}
                className="inline-flex items-center rounded-md px-1.5 py-0.5 text-[10px] text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer"
              >
                + 添加
              </button>
            </div>
          )}
        </div>
      )}

      {/* 连接器选择面板 */}
      {state.mode === 'connectors' && (
        <div className="mt-1.5 rounded-lg border border-border bg-muted/30 p-2">
          <div className="mb-1 flex items-center justify-between">
            <span className="text-[10px] font-medium text-muted-foreground">
              选择本次对话使用的连接器（MCP，可多选）
            </span>
            {state.connectorIds.length > 0 && (
              <button
                type="button"
                onClick={() => patch({ connectorIds: [] })}
                className="inline-flex items-center gap-0.5 text-[10px] text-muted-foreground hover:text-foreground cursor-pointer">
                <X className="size-2.5" />
                清空
              </button>
            )}
          </div>
          <div className="max-h-32 space-y-0.5 overflow-y-auto">
            {availableConnectors.length === 0 && (
              <p className="px-2 py-1 text-[11px] text-muted-foreground">
                暂无可用连接器，请到「能力库 / 连接器」添加 MCP Server
              </p>
            )}
            {availableConnectors.map((c) => {
              const checked = state.connectorIds.includes(c.id);
              return (
                <button
                  key={c.id}
                  type="button"
                  onClick={() =>
                    patch({
                      connectorIds: checked
                        ? state.connectorIds.filter((x) => x !== c.id)
                        : [...state.connectorIds, c.id],
                    })
                  }
                  className={`flex min-h-8 w-full items-center gap-2 rounded-md px-2 text-left text-[11px] transition-colors cursor-pointer ${
                    checked
                      ? 'bg-primary/10 text-primary'
                      : 'hover:bg-muted text-foreground/80'
                  }`}
                >
                  <span
                    className={`flex size-3.5 shrink-0 items-center justify-center rounded border ${
                      checked
                        ? 'border-primary bg-primary text-primary-foreground'
                        : 'border-border'
                    }`}
                  >
                    {checked && (
                      <svg viewBox="0 0 12 12" className="size-2.5">
                        <path
                          d="M2.5 6.5l2.5 2.5 4.5-5"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2"
                          strokeLinecap="round"
                        />
                      </svg>
                    )}
                  </span>
                  <span className="truncate font-medium">{c.id}</span>
                  <span className="ml-auto shrink-0 text-[10px] text-muted-foreground">
                    {c.type ? c.type.toUpperCase() : 'stdio'}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
