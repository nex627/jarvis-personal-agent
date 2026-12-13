/**
 * 新建对话页（参考 hc-base v5 的 DraftChat）。
 *
 * 关键设计：**不预建会话**。
 *   进入本页只是"准备开一句新话"，只有点发送、第一句真的发出去了，
 *   才 `createConversation` 建子会话并跳转到它。
 *   所以在发出第一句之前，这条对话不会出现在左侧列表里 —— 避免反复
 *   点「新建」在列表里堆一串空会话（实测过：一次性点了 5 次就 5 个空壳）。
 *
 * 输入框上方两个 chip（与 v5 一致）：
 *   ① 工作区 —— 决定文件目录与执行环境；
 *   ② 专家   —— 主操作是「切到该专家自己的工作区」（v5 原逻辑），
 *              另有次级操作「把当前工作区改绑到这个专家」（会改工作区全局配置）。
 */
import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft, Bot, Check, ChevronDown, Folder, Plus, Settings2 } from 'lucide-react';
import { toast } from 'sonner';
import { useChatStore } from '../stores/chat';
import { useAgentProfilesStore } from '../stores/agent-profiles';
import { MessageInput } from '../components/chat/MessageInput';
import { CreateContainerDialog } from '../components/chat/CreateContainerDialog';
import { ResourcePanel } from '../components/chat/ResourcePanel';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '../components/ui/popover';
import { useFlatConversations } from '../hooks/useFlatConversations';
import { cn } from '@/lib/utils';

interface WorkspaceOption {
  jid: string;
  folder: string;
  name: string;
  isHome: boolean;
  executionMode?: 'container' | 'host';
  /** 该工作区绑的专家档案 id（来自 groups 的 agent_profile_id） */
  profileId?: string | null;
  /** 该工作区绑的专家显示名 */
  expertName?: string | null;
}

export function NewConversationPage({
  embedded = false,
  onBack,
}: {
  /** 嵌入工作台右侧详情区：左侧会话列表仍可见，返回动作交给外层 */
  embedded?: boolean;
  onBack?: () => void;
}) {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const groups = useChatStore((s) => s.groups);
  const loadGroups = useChatStore((s) => s.loadGroups);
  const createConversation = useChatStore((s) => s.createConversation);
  const sendAgentMessage = useChatStore((s) => s.sendAgentMessage);
  const profiles = useAgentProfilesStore((s) => s.profiles);
  const loadProfiles = useAgentProfilesStore((s) => s.loadProfiles);
  const setWorkspaceAgentProfile = useAgentProfilesStore(
    (s) => s.setWorkspaceAgentProfile,
  );
  const { items } = useFlatConversations();

  const [createOpen, setCreateOpen] = useState(false);
  const [sending, setSending] = useState(false);

  useEffect(() => {
    void loadGroups();
  }, [loadGroups]);
  useEffect(() => {
    if (profiles.length === 0) void loadProfiles();
  }, [profiles.length, loadProfiles]);

  /** 工作区选项：每个 web 工作区一条（不含子会话） */
  const workspaces = useMemo<WorkspaceOption[]>(() => {
    const out: WorkspaceOption[] = [];
    for (const [jid, g] of Object.entries(groups)) {
      if (!jid.startsWith('web:') || !g.folder) continue;
      out.push({
        jid,
        folder: g.folder,
        name: g.is_my_home ? '对话' : g.name,
        isHome: !!g.is_my_home,
        executionMode: g.execution_mode,
        profileId: g.agent_profile_id ?? null,
        expertName: g.agent_profile_name ?? null,
      });
    }
    // home 排最前：默认落点
    out.sort((a, b) => Number(b.isHome) - Number(a.isHome));
    return out;
  }, [groups]);

  /** 从 URL `?ws=<folder>` 预选工作区（列表页点某工作区「新建」时带过来） */
  const presetFolder = searchParams.get('ws');
  /**
   * 从 URL `?profile=<profile_id>` 预选专家（docs/228）：
   * 数字员工页「叫它来帮忙」带过来，让「专家」chip 显示这位员工。
   * 只影响标签显示；不改工作区绑定、不建会话（纯前端）。
   */
  const presetProfileId = searchParams.get('profile');
  const home = workspaces.find((w) => w.isHome) ?? workspaces[0] ?? null;
  const [pickedJid, setPickedJid] = useState<string | null>(null);

  useEffect(() => {
    if (pickedJid) return;
    if (presetFolder) {
      const hit = workspaces.find((w) => w.folder === presetFolder);
      if (hit) {
        setPickedJid(hit.jid);
        return;
      }
    }
    if (home) setPickedJid(home.jid);
  }, [presetFolder, workspaces, home, pickedJid]);

  const picked = workspaces.find((w) => w.jid === pickedJid) ?? null;

  /**
   * chip 上显示的专家：URL 预选优先，其次工作区绑定。
   * 用户点下拉手动选过后，manualProfileId 覆盖 URL 预选。
   */
  const [manualProfileId, setManualProfileId] = useState<string | null>(null);
  const shownProfileId = manualProfileId ?? presetProfileId;
  const presetExpert = profiles.find((p) => p.id === shownProfileId);
  /** 当前工作区绑的专家（URL 未预选时显示在 chip 上） */
  const pickedExpert = profiles.find((p) => p.id === picked?.profileId);
  const shownExpert = presetExpert ?? pickedExpert;

  /**
   * 选专家（主操作）：切到该专家自己的工位。
   *
   * 与 v5 一致 —— 专家是**工作区的属性**，切工位比"把当前工作区改指给他"安全，
   * 不会动到别人工作区的上下文。
   */
  const handlePickProfile = (profileId: string) => {
    setManualProfileId(profileId);
    const own = workspaces.find((w) => w.profileId === profileId);
    if (own) {
      setPickedJid(own.jid);
      toast.success(`已切到「${own.name}」（该专家自己的工作区）`);
      return;
    }
    toast.info('该专家还没有自己的工作区，可用下方「改绑到当前工作区」');
  };

  /** 改绑（次级操作）：把当前选中的工作区改指给这个专家 */
  const handleRebind = async (profileId: string) => {
    if (!picked) return;
    try {
      await setWorkspaceAgentProfile(picked.jid, profileId);
      toast.success(`「${picked.name}」的专家已切换，影响该工作区所有对话`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '改绑失败');
    }
  };

  const handleSend = async (
    content: string,
    attachments?: Array<{ data: string; mimeType: string }>,
  ): Promise<boolean> => {
    if (!pickedJid) {
      toast.error('先选一个对话');
      return false;
    }
    setSending(true);
    try {
      // 用首句前 20 字当会话名，失败也不影响发送
      const title = content.replace(/\s+/g, ' ').trim().slice(0, 20) || '新对话';
      const created = await createConversation(pickedJid, title);
      if (!created) {
        toast.error('创建会话失败，请重试');
        return false;
      }
      const ok = await sendAgentMessage(pickedJid, created.id, content, attachments);
      if (!ok) {
        // 发送失败就把刚建的会话删掉，别在列表里留一个空壳 ——
        // 用户会以为"建成了但话没发出去"，下次看到还会点进去，很困惑。
        void useChatStore.getState().deleteAgentAction(pickedJid, created.id);
        toast.error('发送失败，内容已保留，可重试');
        return false;
      }
      // 跳进刚建的会话；用 replace 让"后退"不会回到新建页
      const folder = picked?.folder ?? '';
      navigate(
        `/chat/${folder}?agent=${encodeURIComponent(created.id)}`,
        { replace: true },
      );
      return true;
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '发送失败');
      return false;
    } finally {
      setSending(false);
    }
  };

  return (
    /* 外层改成行布局：右侧要挂「项目资源」侧栏（ResourcePanel 是 flex 行里的 aside），
       左列才是新对话本体。原来整页 flex-col，嵌进详情区后左侧列表会被挤掉。 */
    <div data-new-conversation className="flex h-full min-h-0">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <header className="flex h-14 shrink-0 items-center gap-2 border-b border-border/70 px-3">
        <button
          type="button"
          onClick={() => (onBack ? onBack() : navigate('/chat'))}
          className="inline-flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          title={embedded ? '返回对话列表' : '返回'}
          aria-label={embedded ? '返回对话列表' : '返回'}
        >
          <ArrowLeft className="h-4 w-4" />
        </button>
        <span className="text-[14px] font-medium text-foreground">新对话</span>
        <span className="text-[11.5px] text-muted-foreground">
          {embedded
            ? '左侧对话列表仍可用，发出第一句才会保存'
            : '还没创建，发出第一句才会保存'}
        </span>
      </header>

      {/* 中间留白：与 v5 一致，不堆表单，让人直接开始说 */}
      <div className="flex min-h-0 flex-1 items-center justify-center px-8">
        <div className="max-w-sm text-center">
          <p className="text-[15px] font-medium text-foreground">说点什么</p>
          <p className="mt-1.5 text-[13px] leading-relaxed text-muted-foreground">
            第一句话发出去之后，这条对话才会出现在左边列表里。
          </p>
        </div>
      </div>

      {/* 输入区上方的 chip（docs/113 定稿）：
          ① 工作区 —— 默认当前，可切已有，最后一项就地新建；
          ② 专家   —— 找谁聊。两者都不弹独立对话框，就地完成。 */}
      <div className="mx-auto flex w-full max-w-4xl flex-wrap items-center gap-1.5 px-4 pb-1.5">
        {/* 工作区 chip：决定这条对话建到哪儿 */}
        <Popover>
          <PopoverTrigger asChild>
            <button
              type="button"
              disabled={sending}
              data-workspace-picker
              className="inline-flex h-7 max-w-[16rem] items-center gap-1.5 rounded-full border border-border bg-background px-2.5 text-[12px] text-muted-foreground transition-colors hover:border-foreground/25 hover:text-foreground disabled:opacity-50"
            >
              <Folder className="h-3 w-3 shrink-0 opacity-70" />
              <span className="opacity-60">工作区</span>
              <span className="min-w-0 truncate font-medium text-foreground/90">
                {picked?.name ?? '未选择'}
              </span>
              <ChevronDown className="h-3 w-3 shrink-0 opacity-60" />
            </button>
          </PopoverTrigger>
          <PopoverContent side="top" align="start" className="w-72 p-1">
            <div className="max-h-64 overflow-y-auto">
              {workspaces.map((w) => (
                <button
                  key={w.jid}
                  type="button"
                  onClick={() => setPickedJid(w.jid)}
                  className={`flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-[12.5px] transition-colors hover:bg-accent ${
                    w.jid === pickedJid ? 'text-foreground' : 'text-muted-foreground'
                  }`}
                >
                  <span className="min-w-0 flex-1 truncate">{w.name}</span>
                  {w.jid === pickedJid && <Check className="h-3.5 w-3.5 shrink-0 text-primary" />}
                </button>
              ))}
            </div>
            <div className="mt-1 border-t border-border pt-1">
              <button
                type="button"
                onClick={() => setCreateOpen(true)}
                className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-[12.5px] text-primary transition-colors hover:bg-accent"
              >
                <Plus className="h-3.5 w-3.5 shrink-0" />
                <span>新建工作区…</span>
              </button>
            </div>
          </PopoverContent>
        </Popover>

        {/* 专家：主操作 = 切到该专家自己的工作区（v5 原逻辑）；
            次级操作 = 把当前工作区改绑到该专家（会改工作区全局配置，文案写明） */}
        <Popover>
          <PopoverTrigger asChild>
            <button
              type="button"
              disabled={sending}
              data-expert-picker
              className="inline-flex h-7 max-w-[16rem] items-center gap-1.5 rounded-full border border-border bg-background px-2.5 text-[12px] text-muted-foreground transition-colors hover:border-foreground/25 hover:text-foreground disabled:opacity-50"
            >
              <Bot className="h-3 w-3 shrink-0 opacity-70" />
              <span className="opacity-60">专家</span>
              <span className="min-w-0 truncate font-medium text-foreground/90">
                {shownExpert?.name ?? picked?.expertName ?? '未绑定'}
              </span>
              <ChevronDown className="h-3 w-3 shrink-0 opacity-60" />
            </button>
          </PopoverTrigger>
          <PopoverContent side="top" align="start" className="w-80 p-1">
            <div className="max-h-64 overflow-y-auto">
              {profiles.map((p) => {
                const own = workspaces.find((w) => w.profileId === p.id);
                const isCurrent = (shownProfileId ?? picked?.profileId) === p.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => handlePickProfile(p.id)}
                    data-expert-option={p.id}
                    className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[12.5px] hover:bg-accent"
                  >
                    <Check
                      className={cn(
                        'h-3.5 w-3.5 shrink-0',
                        isCurrent ? 'text-primary' : 'text-transparent',
                      )}
                    />
                    <span className="min-w-0 flex-1 truncate">{p.name}</span>
                    <span className="shrink-0 text-[10px] text-muted-foreground">
                      {own ? own.name : '无工位'}
                    </span>
                  </button>
                );
              })}
              {profiles.length === 0 && (
                <p className="px-2 py-3 text-center text-[11.5px] text-muted-foreground">
                  还没有专家
                </p>
              )}
            </div>
            {/* 改绑：明确写影响范围。这一项改的是工作区配置，不是这条对话 */}
            {picked && (
              <div className="mt-1 border-t border-border/60 pt-1">
                <p className="px-2 pb-1 pt-1 text-[10.5px] leading-relaxed text-muted-foreground/80">
                  下面这些会改「{picked.name}」的专家绑定，<b>影响这条对话的全部内容</b>（含历史）
                </p>
                {profiles
                  .filter((p) => p.id !== picked.profileId)
                  .slice(0, 6)
                  .map((p) => (
                    <button
                      key={`rebind-${p.id}`}
                      type="button"
                      onClick={() => void handleRebind(p.id)}
                      data-expert-rebind={p.id}
                      className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[12px] text-muted-foreground hover:bg-accent hover:text-foreground"
                    >
                      <Settings2 className="h-3.5 w-3.5 shrink-0" />
                      改绑到「{p.name}」
                    </button>
                  ))}
              </div>
            )}
          </PopoverContent>
        </Popover>

        {/* 已选工作区里现有会话数：让人知道点进去会不会看到历史 */}
        {picked && (
          <span className="text-[11px] text-muted-foreground/70">
            {items.filter((i) => i.groupJid === picked.jid).length} 条已有对话
          </span>
        )}
      </div>

      {/* 🔴 必须传 groupJid（= 当前选中的工作区）：
          MessageInput 的整行工具栏 —— ＋菜单里的「添加图片 / 上传文件 /
          上传文件夹 / 项目资源」、项目技能连接器、发送按钮 —— 全包在
          `{groupJid && <InputContextBar/>}` 里；不传就只剩一个光输入框，
          而且 uploadFiles(groupJid, files) 也没有上传目标。
          文件属于**工作区**而不是会话，所以首句发出前上传完全成立。 */}
      <MessageInput
        onSend={handleSend}
        groupJid={picked?.jid}
        disabled={sending || !pickedJid}
        isRunning={sending}
      />

      <CreateContainerDialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={(jid) => {
          setCreateOpen(false);
          setPickedJid(jid);
        }}
      />
      </div>

      {/* 「＋ → 项目资源」打开的就是这一栏。没有它，菜单项点了 openPanel()
          却没有任何组件渲染，看起来像坏按钮。
          canUseTerminal=false：新建对话页没有终端面板可挂，别给死按钮。 */}
      {picked?.jid && (
        <ResourcePanel
          groupJid={picked.jid}
          canUseTerminal={false}
          terminalOpen={false}
          onToggleTerminal={() => {}}
        />
      )}
    </div>
  );
}
