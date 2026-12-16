import {
  useState,
  useRef,
  useEffect,
  useLayoutEffect,
  useCallback,
} from 'react';
import { useKeyboardHeight } from '@/hooks/useKeyboardHeight';
import { successTap } from '../../hooks/useHaptic';
import { SummonPicker, type SummonSelection } from './SummonPicker';
import type { AgentTaskKind } from '../../utils/agent-bridge';
import { buildSummonMessage } from '../../utils/summon-card';
import {
  ArrowUp,
  PenLine,
  FileUp,
  FolderUp,
  FolderKanban,
  Database,
  Sparkles as SparklesIcon,
  Plug,
  X,
  Paperclip,
  UserPlus,
  Image as ImageIcon,
  Loader2,
  Upload,
  Clock3,
  CornerUpLeft,
  Square,
  Pencil,
  ChevronUp,
  ChevronDown,
  Check,
  Trash2,
  PanelRight,
  Plus,
} from 'lucide-react';
import { formatUploadRetryStatus, useFileStore } from '../../stores/files';
import { useResourcePanelStore } from '../../stores/resource-panel';
import { api } from '../../api/client';
import {
  InputContextBar,
  ConfirmModeDropdown,
  buildContextPrefix,
  loadInputContext,
  type InputContextState,
  type DeviceSummary,
} from './InputContextBar';
import { useSummonIntentStore } from '../../stores/summon-intent';
import { toast } from 'sonner';
import { useBusinessStore } from '../../stores/business';
import { useSkillsStore } from '../../stores/skills';
import {
  useChatStore,
  type FollowUpMode,
  type FollowUpQueueAction,
  type QueuedFollowUp,
} from '../../stores/chat';
import { useDisplayMode } from '../../hooks/useDisplayMode';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import {
  alternateFollowUpMode,
  FOLLOW_UP_MODE_KEY,
  FOLLOW_UP_MODE_CHANGED_EVENT,
  getDefaultFollowUpMode,
} from '../../lib/follow-up-preferences';
import { planImageClipboardPaste } from '../../lib/mixed-paste';

interface PendingFile {
  /** Display name: relative path for folder uploads, file name otherwise */
  label: string;
}

interface PendingImage {
  name: string;
  data: string; // base64 data
  mimeType: string;
  preview: string; // object URL for preview
}

/** 单张图片大小上限 5MB */
const MAX_IMAGE_SIZE_BYTES = 5 * 1024 * 1024;

interface MessageInputProps {
  /**
   * 发送回调。返回 boolean 表示发送是否成功：
   * - true：MessageInput 清空输入框和附件
   * - false：保留输入框内容和附件，用户可重试（弱网/断网场景）
   */
  onSend: (
    content: string,
    attachments?: Array<{ data: string; mimeType: string }>,
    followUpBehavior?: FollowUpMode,
  ) => Promise<boolean> | boolean;
  groupJid?: string;
  disabled?: boolean;
  contextLabel?: string;
  onResetSession?: () => void;
  /** Stop the active run when the composer has no follow-up to send. */
  onStop?: () => Promise<boolean> | boolean;
  isRunning?: boolean;
  queuedFollowUps?: QueuedFollowUp[];
  onFollowUpAction?: (
    item: QueuedFollowUp,
    action: FollowUpQueueAction,
    content?: string,
  ) => Promise<boolean> | boolean;
  /** 入口带入的预填提示词（从列表页「写标书/查重」跳转来，用户可改再发送） */
  initialContent?: string;
}

/**
 * 召唤时的默认指令模板：按真实 role_id 推出的 taskKind 取一句中性口径。
 * 只描述"要什么"，不预设专业结论；没有对应模板的 taskKind 由调用方回落到
 * 「请 XX 处理当前任务」。
 */
const DEFAULT_SUMMON_INSTRUCTION: Partial<Record<AgentTaskKind, string>> = {
  'followup-notes': '请整理本次沟通要点，给出跟进纪要与下一步动作建议。',
  'solution-draft': '请给出可落地的处理方案初稿，标注需要我确认的关键点。',
  'sales-script': '请给出面向客户的沟通话术草稿，我先审后发。',
  'quote-draft': '请按当前询盘条件给出报价草稿（含口径与假设），我先审后发。',
  'impl-plan': '请拆解执行步骤与责任分工，给出实施计划草稿。',
  'delivery-doc': '请核对本单的单证与交付节点，列出缺口与补件清单。',
};

export function MessageInput({
  onSend,
  groupJid,
  disabled = false,
  contextLabel,
  onResetSession,
  onStop,
  isRunning = false,
  queuedFollowUps = [],
  onFollowUpAction,
  initialContent,
}: MessageInputProps) {
  const [content, setContent] = useState(initialContent || '');
  /** 入口预填只应用一次（发送/清空或切换会话后不再回填） */
  const appliedInitialRef = useRef<string | undefined>(undefined);
  /** 「+」菜单（图片/文件/文件夹/项目资源）开关 */
  const [plusOpen, setPlusOpen] = useState(false);
  const plusRef = useRef<HTMLDivElement>(null);
  const [pendingFiles, setPendingFiles] = useState<PendingFile[]>([]);
  const [pendingImages, setPendingImages] = useState<PendingImage[]>([]);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [stopping, setStopping] = useState(false);
  /** 停止按钮兜底定时器（docs/106 §十一 A）：WS 不通时避免永久转圈 */
  const stopTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [isDragOver, setIsDragOver] = useState(false);
  const [summon, setSummon] = useState<SummonSelection | null>(null);
  const [showSummon, setShowSummon] = useState(false);
  const [followUpMode, setFollowUpMode] = useState<FollowUpMode>(() =>
    getDefaultFollowUpMode(),
  );
  const [actingOn, setActingOn] = useState<Set<string>>(() => new Set());
  const [editingFollowUpId, setEditingFollowUpId] = useState<string | null>(
    null,
  );
  const [editingFollowUpContent, setEditingFollowUpContent] = useState('');
  const [savingFollowUpId, setSavingFollowUpId] = useState<string | null>(null);
  const editingFollowUpInitialContentRef = useRef('');
  const editingFollowUpContentRef = useRef('');
  const dragCounterRef = useRef(0);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const draftTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const prevGroupJidRef = useRef<string | undefined>(groupJid);
  const groupJidRef = useRef(groupJid);
  groupJidRef.current = groupJid;

  // 窄 selector：这是 1200+ 行常驻组件，无 selector 的整 store 订阅会让它在
  // 流式输出的每一帧（rAF 级 set()）都重渲染一次。actions 引用稳定。
  const uploadFiles = useFileStore((s) => s.uploadFiles);
  const cancelUpload = useFileStore((s) => s.cancelUpload);
  const uploading = useFileStore((s) => s.uploading);
  const uploadProgress = useFileStore((s) => s.uploadProgress);
  const drafts = useChatStore((s) => s.drafts);
  const saveDraft = useChatStore((s) => s.saveDraft);
  const clearDraft = useChatStore((s) => s.clearDraft);
  // ── 输入选项栏（任务5）：工作任务 / 本地任务 / 项目 / 技能 / 连接器 ──
  const [inputCtx, setInputCtx] = useState<InputContextState>(() =>
    loadInputContext(groupJid),
  );
  // 本机绑定设备摘要（本地任务模式描述 / 上下文前缀注入），拉取一次
  const [device, setDevice] = useState<DeviceSummary | null>(null);
  useEffect(() => {
    let cancelled = false;
    api
      .get<{
        ok: boolean;
        devices?: Array<{
          id: string;
          name: string;
          status: string;
          confirm_mode?: number | null;
          last_seen_at?: string | number | null;
        }>;
      }>('/api/devices')
      .then((res) => {
        if (cancelled) return;
        const list = res.devices ?? [];
        const latest =
          list.length > 0
            ? [...list].sort((a, b) =>
                String(b.last_seen_at ?? '').localeCompare(
                  String(a.last_seen_at ?? ''),
                ),
              )[0]
            : null;
        setDevice(
          latest
            ? {
                id: latest.id,
                name: latest.name,
                online: latest.status === 'online',
                confirm_mode: Number(latest.confirm_mode ?? 0),
              }
            : null,
        );
      })
      .catch(() => {
        if (!cancelled) setDevice(null);
      });
    return () => {
      cancelled = true;
    };
  }, []);
  const { projects } = useBusinessStore();
  const { skills } = useSkillsStore();
  const { mode: displayMode } = useDisplayMode();
  const isCompact = displayMode === 'compact';
  const isMobile = useMediaQuery('(max-width: 767px)');

  // iOS keyboard adaptation
  useKeyboardHeight();

  useEffect(() => {
    const handlePreferenceChange = (event: Event) => {
      const mode = (event as CustomEvent<FollowUpMode>).detail;
      setFollowUpMode(mode === 'steer' ? 'steer' : 'queue');
    };
    const handleStorage = (event: StorageEvent) => {
      if (event.key === FOLLOW_UP_MODE_KEY) {
        setFollowUpMode(event.newValue === 'steer' ? 'steer' : 'queue');
      }
    };
    window.addEventListener(
      FOLLOW_UP_MODE_CHANGED_EVENT,
      handlePreferenceChange,
    );
    window.addEventListener('storage', handleStorage);
    return () => {
      window.removeEventListener(
        FOLLOW_UP_MODE_CHANGED_EVENT,
        handlePreferenceChange,
      );
      window.removeEventListener('storage', handleStorage);
    };
  }, []);

  // Restore draft when groupJid changes (including initial mount)
  useEffect(() => {
    // Save current draft before switching
    if (prevGroupJidRef.current && prevGroupJidRef.current !== groupJid) {
      const currentText = content.trim();
      if (currentText) {
        saveDraft(prevGroupJidRef.current, currentText);
      } else {
        clearDraft(prevGroupJidRef.current);
      }
    }
    prevGroupJidRef.current = groupJid;

    // Load draft for new group（从列表页跳转带入的预填提示词只应用一次，优先于本地草稿）
    const pendingInitial =
      initialContent && appliedInitialRef.current !== initialContent
        ? initialContent
        : '';
    if (pendingInitial) appliedInitialRef.current = pendingInitial;
    const draft = pendingInitial || (groupJid ? drafts[groupJid] || '' : '');
    setContent(draft);
    // Drop pending attachments staged for the previous group — they must not
    // leak into the newly-selected conversation (会话隔离). Release image
    // preview object URLs to avoid a memory leak.
    setPendingImages((prev) => {
      prev.forEach((img) => URL.revokeObjectURL(img.preview));
      return [];
    });
    setPendingFiles([]);
    // Clear any pending debounce timer
    if (draftTimerRef.current) {
      clearTimeout(draftTimerRef.current);
      draftTimerRef.current = undefined;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groupJid]);

  // Cleanup debounce timer on unmount, save current draft
  useEffect(() => {
    return () => {
      if (draftTimerRef.current) {
        clearTimeout(draftTimerRef.current);
      }
    };
  }, []);

  // Debounced draft save
  const debouncedSaveDraft = useCallback(
    (text: string) => {
      if (draftTimerRef.current) {
        clearTimeout(draftTimerRef.current);
      }
      draftTimerRef.current = setTimeout(() => {
        if (groupJid) {
          saveDraft(groupJid, text.trim());
        }
      }, 300);
    },
    [groupJid, saveDraft],
  );

  // 消费「召唤意图」：数字员工页点召唤 → 把人放进输入框（挂载时取一次）
  // 只取一次（[]），取走即清空；不碰用户已输入的草稿，只把焦点打到输入框。
  useEffect(() => {
    const intent = useSummonIntentStore.getState().consume();
    if (!intent) return;
    setSummon((prev) => {
      if (prev) toast.message(`已切换到 ${intent.name}`);
      return intent;
    });
    // 等一帧再抢焦点，避免和路由切换的默认聚焦打架
    window.setTimeout(() => textareaRef.current?.focus(), 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 「+」菜单：点外部关闭（与其它下拉一致的手感）
  useEffect(() => {
    if (!plusOpen) return;
    const onDoc = (e: MouseEvent) => {
      if (plusRef.current && !plusRef.current.contains(e.target as Node)) setPlusOpen(false);
    };
    document.addEventListener('click', onDoc);
    return () => document.removeEventListener('click', onDoc);
  }, [plusOpen]);

  // Auto-resize textarea (1-6 lines)
  // useLayoutEffect runs BEFORE paint → height update is invisible to the user (no jitter)
  useLayoutEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;

    // Temporarily hide overflow to prevent scrollbar flash during measurement
    const prevOverflow = textarea.style.overflow;
    textarea.style.overflow = 'hidden';
    textarea.style.height = '0px';
    const scrollHeight = textarea.scrollHeight;
    const lineHeight = 24;
    const maxHeight = lineHeight * 6;
    const newHeight = Math.max(lineHeight, Math.min(scrollHeight, maxHeight));
    textarea.style.height = `${newHeight}px`;
    textarea.style.overflow =
      newHeight >= maxHeight ? 'auto' : prevOverflow || '';
  }, [content]);

  // IME composition state — prevent Enter from sending while composing (e.g. Chinese input)
  // On Chrome macOS, compositionEnd fires before the Enter keyDown, so we track
  // the timestamp and ignore Enter within 100ms after composition ends.
  const composingRef = useRef(false);
  const compositionEndTimeRef = useRef(0);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (composingRef.current || e.nativeEvent.isComposing) return;
    // @ 唤起召唤浮层（WorkBuddy 逻辑）：仅当 @ 是新输入且位于词首
    if (e.key === '@' && !showSummon) {
      setShowSummon(true);
      return;
    }
    if (e.key === 'Escape' && showSummon) {
      setShowSummon(false);
      return;
    }
    if (
      e.key === 'Enter' &&
      e.shiftKey &&
      (e.metaKey || e.ctrlKey) &&
      !isMobile
    ) {
      if (Date.now() - compositionEndTimeRef.current < 100) return;
      e.preventDefault();
      void handleSend(
        isRunning ? alternateFollowUpMode(followUpMode) : undefined,
      );
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey && !isMobile) {
      if (Date.now() - compositionEndTimeRef.current < 100) return;
      e.preventDefault();
      handleSend();
    }
  };

  const handleSend = async (modeOverride?: FollowUpMode) => {
    let trimmed = content.trim();
    const hasPending = pendingFiles.length > 0;
    const hasImages = pendingImages.length > 0;

    // 召唤记账（docs/190 §6.2）：带 roleId 的召唤，用户在对话里真的发出第一条时记一条
    // human；只召唤不说话不记，后台账不会虚高。
    let summonedRoleId: string | undefined;
    let summonedGoal = '';

    if (!trimmed && !hasPending && !hasImages) return;

    // 召唤包装（WorkBuddy 逻辑）：选中数字员工/专家团时按卡片协议包装消息
    if (summon) {
      // 没写具体诉求时，按真实 role_id 推出的任务类型给一句默认口径
      // （推不出 → 通用任务，仍可正常召唤；绝不硬凑专业术语）
      const kindDefault =
        summon.kind === 'employee' && summon.taskKind
          ? DEFAULT_SUMMON_INSTRUCTION[summon.taskKind]
          : undefined;
      const instruction =
        trimmed || summon.defaultBrief || kindDefault || `请${summon.name}处理当前任务`;
      summonedRoleId = summon.roleId;
      summonedGoal = instruction;
      trimmed = buildSummonMessage(
        {
          kind: summon.kind,
          title: summon.name,
          subtitle: summon.title,
          members:
            summon.kind === 'team'
              ? summon.members
              : [
                  {
                    name: summon.name,
                    title: summon.title,
                    avatar: summon.avatar,
                  },
                ],
          ...(summon.roleId ? { roleId: summon.roleId } : {}),
        },
        instruction,
      );
    }
    if (disabled || sending) return;

    setSending(true);
    setSendError(null);

    // 先组装 message 但不立刻清空 pendingFiles/pendingImages，
    // 让 onSend 失败时用户的附件也能保留、可以重试。
    let message = trimmed;
    if (hasPending) {
      const list = pendingFiles.map((f) => `- ${f.label}`).join('\n');
      const prefix = `[我上传了以下文件到工作区，请查看并使用]\n${list}`;
      message = message ? `${prefix}\n\n${message}` : prefix;
    }
    // 注入输入选项栏上下文（项目绑定 / 技能 / 连接器）
    const ctxPrefix = buildContextPrefix(
      inputCtx,
      projects.find((p) => p.id === inputCtx.projectId)?.name || '',
      inputCtx.skillIds
        .map((id) => skills.find((s) => s.id === id)?.name)
        .filter(Boolean) as string[],
      inputCtx.connectorIds,
    );
    if (ctxPrefix) message = `${ctxPrefix}${message}`;
    const attachments = hasImages
      ? pendingImages.map((img) => ({ data: img.data, mimeType: img.mimeType }))
      : undefined;

    let ok = false;
    try {
      ok = await onSend(
        message,
        attachments,
        modeOverride ?? (isRunning ? followUpMode : undefined),
      );
    } catch {
      ok = false;
    }

    if (ok) {
      successTap();
      // 召唤记账：发出去了就记（失败时也记一条 delivered=false，不吞掉失败的派活）
      if (summonedRoleId) {
        void (async () => {
          try {
            const { recordAgentTask, taskKindForRole } = await import(
              '../../services/team-directory'
            );
            await recordAgentTask({
              roleId: summonedRoleId!,
              taskKind: summon?.taskKind ?? taskKindForRole(summonedRoleId!),
              goal: summonedGoal || '（未填写具体诉求）',
              chatJid: groupJid,
              delivered: true,
              source: 'human',
            });
          } catch {
            // 台账写失败不影响对话
          }
        })();
      }
      setContent('');
      setSummon(null);
      if (groupJid) clearDraft(groupJid);
      if (draftTimerRef.current) {
        clearTimeout(draftTimerRef.current);
        draftTimerRef.current = undefined;
      }
      if (hasPending) setPendingFiles([]);
      if (hasImages) {
        pendingImages.forEach((img) => URL.revokeObjectURL(img.preview));
        setPendingImages([]);
      }
    } else {
      // 失败：保留输入、保留附件；同步保存草稿，刷新/崩溃也能恢复。
      if (groupJid && trimmed) saveDraft(groupJid, trimmed);
      setSendError('发送失败，输入已保留，请重试');
      setTimeout(() => setSendError(null), 4000);
    }
    setSending(false);
  };

  const handleFollowUpAction = async (
    item: QueuedFollowUp,
    action: FollowUpQueueAction,
    nextContent?: string,
  ): Promise<boolean> => {
    if (!onFollowUpAction || actingOn.has(item.id)) return false;
    setActingOn((current) => new Set(current).add(item.id));
    try {
      return await onFollowUpAction(item, action, nextContent);
    } finally {
      setActingOn((current) => {
        const next = new Set(current);
        next.delete(item.id);
        return next;
      });
    }
  };

  const beginEditingFollowUp = (item: QueuedFollowUp) => {
    setEditingFollowUpId(item.id);
    setEditingFollowUpContent(item.content);
    editingFollowUpInitialContentRef.current = item.content;
    editingFollowUpContentRef.current = item.content;
  };

  const saveFollowUpEdit = async (item: QueuedFollowUp) => {
    const nextContent = editingFollowUpContentRef.current.trim();
    if (!nextContent) return;
    setSavingFollowUpId(item.id);
    const saved = await handleFollowUpAction(item, 'edit', nextContent);
    setSavingFollowUpId(null);
    if (saved) {
      setEditingFollowUpId(null);
      setEditingFollowUpContent('');
      editingFollowUpInitialContentRef.current = '';
      editingFollowUpContentRef.current = '';
    }
  };

  // A run can finish while the user is editing the next queued message. The
  // dispatcher is then allowed to claim that item, so it disappears from the
  // queue before Save can be clicked. Never silently discard what the user
  // typed: move an unsaved edit back into the main composer and explain why.
  useEffect(() => {
    if (!editingFollowUpId || savingFollowUpId === editingFollowUpId) return;
    if (queuedFollowUps.some((item) => item.id === editingFollowUpId)) return;

    const recovered = editingFollowUpContentRef.current.trim();
    const initial = editingFollowUpInitialContentRef.current.trim();
    setEditingFollowUpId(null);
    setEditingFollowUpContent('');
    editingFollowUpInitialContentRef.current = '';
    editingFollowUpContentRef.current = '';

    if (!recovered || recovered === initial) return;
    const nextContent = content.trim()
      ? `${content.trimEnd()}\n\n${recovered}`
      : recovered;
    setContent(nextContent);
    debouncedSaveDraft(nextContent);
    setSendError('这条消息已开始处理，未保存的修改已移到输入框');
    const timer = window.setTimeout(() => setSendError(null), 5000);
    return () => window.clearTimeout(timer);
  }, [
    content,
    debouncedSaveDraft,
    editingFollowUpId,
    queuedFollowUps,
    savingFollowUpId,
  ]);

  const handleStop = async () => {
    if (!onStop || stopping || disabled) return;
    setStopping(true);
    try {
      const stopped = await onStop();
      if (!stopped) {
        setStopping(false);
        return;
      }
      // 兜底（docs/106 §十一 A）：中断请求已发出，但按钮复位依赖 WS 推的
      // run_finished / status:interrupted。通道死掉时就永远转圈 —— 那正是
      // 「点停止没反应」的症状。8 秒仍未复位就松开按钮（只是松开，不假装已停止；
      // 接口幂等，用户可再点一次）。
      if (stopTimerRef.current) clearTimeout(stopTimerRef.current);
      stopTimerRef.current = setTimeout(() => {
        stopTimerRef.current = null;
        setStopping(false);
      }, 8000);
    } catch {
      setStopping(false);
    }
  };

  useEffect(() => {
    if (!isRunning) {
      setStopping(false);
      if (stopTimerRef.current) {
        clearTimeout(stopTimerRef.current);
        stopTimerRef.current = null;
      }
    }
  }, [isRunning]);

  useEffect(
    () => () => {
      if (stopTimerRef.current) clearTimeout(stopTimerRef.current);
    },
    [],
  );

  const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!groupJid) return;
    const fileList = e.target.files;
    if (fileList && fileList.length > 0) {
      const files = Array.from(fileList);

      // Separate image files from regular files
      const imageFiles: File[] = [];
      const regularFiles: File[] = [];
      files.forEach((file) => {
        if (file.type.startsWith('image/')) {
          imageFiles.push(file);
        } else {
          regularFiles.push(file);
        }
      });

      // Process image files
      if (imageFiles.length > 0) {
        const newImages: PendingImage[] = [];
        for (const file of imageFiles) {
          try {
            const base64 = await readFileAsBase64(file);
            newImages.push({
              name: file.name,
              data: base64,
              mimeType: file.type,
              preview: URL.createObjectURL(file),
            });
          } catch {
            // Skip failed images
          }
        }
        setPendingImages((prev) => [...prev, ...newImages]);
      }

      // Upload regular files to workspace
      if (regularFiles.length > 0) {
        const ok = await uploadFiles(groupJid, regularFiles);
        if (ok) {
          const newPending = regularFiles.map((f) => ({
            label: f.webkitRelativePath || f.name,
          }));
          setPendingFiles((prev) => [...prev, ...newPending]);
        } else {
          setSendError('文件上传失败，请重试');
          setTimeout(() => setSendError(null), 4000);
        }
      }

      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleImageSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = e.target.files;
    if (fileList && fileList.length > 0) {
      const files = Array.from(fileList);

      const newImages: PendingImage[] = [];
      for (const file of files) {
        if (file.type.startsWith('image/')) {
          try {
            const base64 = await readFileAsBase64(file);
            newImages.push({
              name: file.name,
              data: base64,
              mimeType: file.type,
              preview: URL.createObjectURL(file),
            });
          } catch {
            // Skip failed images
          }
        }
      }
      setPendingImages((prev) => [...prev, ...newImages]);

      if (imageInputRef.current) imageInputRef.current.value = '';
    }
  };

  const readFileAsBase64 = (file: File): Promise<string> => {
    if (file.size > MAX_IMAGE_SIZE_BYTES) {
      return Promise.reject(
        new Error(
          `图片 ${file.name} 超过 5MB 限制 (${(file.size / 1024 / 1024).toFixed(1)}MB)`,
        ),
      );
    }
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = reader.result as string;
        // Remove data URL prefix (e.g., "data:image/png;base64,")
        const base64 = result.split(',')[1];
        resolve(base64);
      };
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  };

  const handlePaste = async (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = e.clipboardData?.items;
    if (!items) return;

    const imageItems: DataTransferItem[] = [];
    for (let i = 0; i < items.length; i++) {
      if (items[i].type.startsWith('image/')) {
        imageItems.push(items[i]);
      }
    }

    if (imageItems.length === 0) return;

    const textarea = e.currentTarget;
    const pastePlan = planImageClipboardPaste({
      value: textarea.value,
      selectionStart: textarea.selectionStart,
      selectionEnd: textarea.selectionEnd,
      text: e.clipboardData.getData('text/plain'),
      imageItemCount: imageItems.length,
    });
    e.preventDefault();

    if (pastePlan.value !== textarea.value) {
      setContent(pastePlan.value);
      debouncedSaveDraft(pastePlan.value);
    }
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.setSelectionRange(pastePlan.selectionStart, pastePlan.selectionEnd);
    });

    const newImages: PendingImage[] = [];
    for (const item of imageItems) {
      const file = item.getAsFile();
      if (!file) continue;
      try {
        const base64 = await readFileAsBase64(file);
        newImages.push({
          name: file.name || `pasted-${Date.now()}.png`,
          data: base64,
          mimeType: file.type,
          preview: URL.createObjectURL(file),
        });
      } catch {
        // Skip failed images
      }
    }

    if (newImages.length > 0) {
      setPendingImages((prev) => [...prev, ...newImages]);
    }
  };

  // --- Drag and drop helpers ---

  /** Recursively traverse a dropped directory entry and collect all files */
  const readEntriesRecursively = (
    entry: FileSystemDirectoryEntry,
  ): Promise<File[]> => {
    return new Promise((resolve, reject) => {
      const reader = entry.createReader();
      const allFiles: File[] = [];

      const readBatch = () => {
        reader.readEntries(
          async (entries) => {
            if (entries.length === 0) {
              resolve(allFiles);
              return;
            }
            for (const e of entries) {
              if (e.isFile) {
                const file = await new Promise<File>((res, rej) =>
                  (e as FileSystemFileEntry).file(res, (err) => rej(err)),
                );
                // Attach relative path for display
                Object.defineProperty(file, 'webkitRelativePath', {
                  value: e.fullPath.slice(1), // remove leading "/"
                  writable: false,
                });
                allFiles.push(file);
              } else if (e.isDirectory) {
                const subFiles = await readEntriesRecursively(
                  e as FileSystemDirectoryEntry,
                );
                allFiles.push(...subFiles);
              }
            }
            // readEntries may return partial results; keep reading until empty
            readBatch();
          },
          (err) => reject(err),
        );
      };
      readBatch();
    });
  };

  // --- Drag and drop handlers ---
  const handleDragEnter = useCallback((e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    e.stopPropagation();
    dragCounterRef.current += 1;
    setIsDragOver(true);
  }, []);

  const handleDragOver = useCallback((e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    e.stopPropagation();
  }, []);

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    e.stopPropagation();
    dragCounterRef.current -= 1;
    if (dragCounterRef.current === 0) {
      setIsDragOver(false);
    }
  }, []);

  const handleDrop = useCallback(
    async (e: React.DragEvent) => {
      // Only handle file drops; let text/URL drops through to the textarea
      if (!e.dataTransfer.types.includes('Files')) return;

      e.preventDefault();
      e.stopPropagation();
      dragCounterRef.current = 0;
      setIsDragOver(false);

      // Guard: respect disabled/sending/uploading state
      if (!groupJid || disabled || sending || uploading) return;

      // Capture groupJid at drop time to prevent stale-chat attachment
      const targetGroupJid = groupJid;

      // Collect files, expanding directories via webkitGetAsEntry.
      // 同步提取所有 item 的 entry/file，避免 drop 事件结束后 DataTransferItemList
      // 被浏览器清理（Firefox/Safari）导致后续 item 返回 null 而静默丢失。
      const items = Array.from(e.dataTransfer.items);
      const collected: Array<{
        entry: FileSystemEntry | null;
        file: File | null;
      }> = [];
      for (const item of items) {
        collected.push({
          entry: item.webkitGetAsEntry?.() ?? null,
          file: item.getAsFile(),
        });
      }

      const allFiles: File[] = [];
      let hasDirectory = false;

      for (const { entry, file } of collected) {
        if (entry?.isDirectory) {
          hasDirectory = true;
          try {
            const dirFiles = await readEntriesRecursively(
              entry as FileSystemDirectoryEntry,
            );
            allFiles.push(...dirFiles);
          } catch (err) {
            setSendError('读取文件夹失败');
            setTimeout(() => setSendError(null), 4000);
            console.warn('读取文件夹失败:', err);
            return;
          }
        } else if (file) {
          allFiles.push(file);
        }
      }

      if (allFiles.length === 0) return;

      // If a directory was dropped, upload ALL files to workspace (including images)
      // to match the button-based folder upload behavior.
      if (hasDirectory) {
        const ok = await uploadFiles(targetGroupJid, allFiles);
        if (ok && targetGroupJid === groupJidRef.current) {
          const newPending = allFiles.map((f) => ({
            label:
              (f as unknown as { webkitRelativePath?: string })
                .webkitRelativePath || f.name,
          }));
          setPendingFiles((prev) => [...prev, ...newPending]);
        }
        return;
      }

      // For individual files: split images (inline) from regular files (workspace)
      const imageFiles: File[] = [];
      const regularFiles: File[] = [];
      allFiles.forEach((file) => {
        if (file.type.startsWith('image/')) {
          imageFiles.push(file);
        } else {
          regularFiles.push(file);
        }
      });

      // Process images inline (same as handleImageSelect)
      if (imageFiles.length > 0) {
        const newImages: PendingImage[] = [];
        for (const file of imageFiles) {
          try {
            const base64 = await readFileAsBase64(file);
            newImages.push({
              name: file.name,
              data: base64,
              mimeType: file.type,
              preview: URL.createObjectURL(file),
            });
          } catch (err) {
            console.warn('跳过图片:', err instanceof Error ? err.message : err);
          }
        }
        // Verify groupJid hasn't changed during async processing (use ref for live value)
        if (targetGroupJid === groupJidRef.current) {
          setPendingImages((prev) => [...prev, ...newImages]);
        } else {
          // Conversation switched — revoke preview URLs to avoid memory leak
          newImages.forEach((img) => URL.revokeObjectURL(img.preview));
        }
      }

      // Upload non-image files to workspace (same as handleFileSelect)
      if (regularFiles.length > 0) {
        const ok = await uploadFiles(targetGroupJid, regularFiles);
        if (ok && targetGroupJid === groupJidRef.current) {
          const newPending = regularFiles.map((f) => ({ label: f.name }));
          setPendingFiles((prev) => [...prev, ...newPending]);
        } else if (!ok) {
          setSendError('文件上传失败，请重试');
          setTimeout(() => setSendError(null), 4000);
        }
      }
    },
    [groupJid, disabled, sending, uploading, uploadFiles],
  );

  const handleFolderSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!groupJid) return;
    const fileList = e.target.files;
    if (fileList && fileList.length > 0) {
      const files = Array.from(fileList);
      const ok = await uploadFiles(groupJid, files);
      if (ok) {
        const newPending = files.map((f) => ({
          label: f.webkitRelativePath || f.name,
        }));
        setPendingFiles((prev) => [...prev, ...newPending]);
      } else {
        setSendError('文件夹上传失败，请重试');
        setTimeout(() => setSendError(null), 4000);
      }
      if (folderInputRef.current) folderInputRef.current.value = '';
    }
  };

  const removePendingFile = (index: number) => {
    setPendingFiles((prev) => prev.filter((_, i) => i !== index));
  };

  const removePendingImage = (index: number) => {
    setPendingImages((prev) => {
      const img = prev[index];
      if (img) URL.revokeObjectURL(img.preview);
      return prev.filter((_, i) => i !== index);
    });
  };

  const clearPendingFiles = () => {
    setPendingFiles([]);
  };

  const clearPendingImages = () => {
    pendingImages.forEach((img) => URL.revokeObjectURL(img.preview));
    setPendingImages([]);
  };

  const hasContent = content.trim().length > 0;
  const hasPayload =
    hasContent || pendingFiles.length > 0 || pendingImages.length > 0;
  const canSend = hasPayload && !sending;
  // 「真在跑」= 有活跃 run（或仍有流式内容）。只看 waiting 标志会在残留时误判成停止态：
  // 用户看到黑底方块、其实没有任何回合在跑（turn_runs 为空）。
  const runActiveForJid = useChatStore((s) => {
    if (!groupJid) return false;
    // 取不到就按"没在跑"处理：宁可显示可发送的浅灰圆钮，也不要残留成黑底停止态
    const runs: Record<string, unknown> = s.activeRuns ?? {};
    if (runs[groupJid]) return true;
    const agentPrefix = `${groupJid}#agent:`;
    if (Object.keys(runs).some((k) => k.startsWith(agentPrefix))) return true;
    return !!(s.streaming && s.streaming[groupJid]);
  });
  const showStop = isRunning && runActiveForJid && !hasPayload && !sending && !!onStop;

  const progressPercent =
    uploadProgress && uploadProgress.totalBytes > 0
      ? Math.round(
          (uploadProgress.uploadedBytes / uploadProgress.totalBytes) * 100,
        )
      : 0;
  const uploadRetryStatus = uploadProgress
    ? formatUploadRetryStatus(uploadProgress)
    : null;

  return (
    <div
      data-chat-input
      className="pt-1 pb-3 bg-surface dark:bg-background max-md:bg-background/60 max-md:backdrop-blur-xl max-md:saturate-[1.8] max-md:border-t max-md:border-border/40 relative"
      style={{
        paddingBottom: `max(0.75rem, env(safe-area-inset-bottom, 0px), var(--keyboard-height, 0px))`,
      }}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {/* Drag overlay */}
      {isDragOver && (
        <div className="absolute inset-0 z-50 flex items-center justify-center bg-primary/5 dark:bg-primary/10 backdrop-blur-[2px] border-2 border-dashed border-primary rounded-xl pointer-events-none">
          <div className="flex flex-col items-center gap-2 text-primary">
            <Upload className="w-8 h-8" />
            <span className="text-sm font-medium">松开上传文件</span>
          </div>
        </div>
      )}
      {/*
        左右内边距必须与消息列**同源**，所以打上 data-chat-column。
        neo 版由 neo-business.css 的 `padding-inline: clamp(18px, 3vw, 44px)` 统一控制
        （属性选择器 0,2,0 胜过 md:pl-[60px] 的 0,1,0，无需 !important）。

        `md:pl-[60px]` 保留不动——它是**经典版**的算法（头像 32 + gap 12 + 平衡 16），
        classic 下 data-chat-column 不命中，仍然走它，行为与改动前完全一致。

        2026-11-11 实测（1600 宽）：改前消息卡 369~1131、输入框 385~1159（左差 16 / 右差 28）；
        改后两侧同为 369~1131，1920/1600/1280/1024/900 五个宽度均 0 偏差。
        */}
      <div
        data-chat-column
        className={
          isCompact ? 'mx-auto px-4' : 'max-w-4xl mx-auto px-4 md:pl-[60px]'
        }
      >
        {/* Upload progress bar */}
        {uploading && uploadProgress && (
          <div
            className={`mb-2 px-4 py-2.5 ${isCompact ? 'bg-surface border border-border' : 'bg-surface rounded-xl border border-border shadow-sm'}`}
          >
            <div className="flex items-center justify-between mb-1.5">
              <span className="text-xs text-foreground/70 truncate max-w-[65%]">
                {uploadProgress.currentFile || '完成'}
                {uploadRetryStatus ? (
                  <span data-upload-retry-status>（{uploadRetryStatus}）</span>
                ) : null}
              </span>
              <span className="flex items-center gap-2 text-xs text-muted-foreground">
                {uploadProgress.completed}/{uploadProgress.total} ·{' '}
                {progressPercent}%
                <button
                  type="button"
                  data-upload-cancel
                  onClick={cancelUpload}
                  className="inline-flex items-center gap-0.5 hover:text-foreground"
                >
                  <X className="h-3 w-3" />
                  取消
                </button>
              </span>
            </div>
            <div className="w-full h-1.5 bg-muted rounded-full overflow-hidden">
              <div
                className="h-full bg-primary rounded-full transition-all duration-300 ease-out"
                style={{ width: `${progressPercent}%` }}
              />
            </div>
          </div>
        )}

        {queuedFollowUps.length > 0 && (
          <div className="mb-2 overflow-hidden rounded-xl border border-border bg-muted/30">
            <div className="flex items-center gap-2 border-b border-border/70 px-3 py-2 text-xs text-muted-foreground">
              <Clock3 className="h-3.5 w-3.5" />
              <span>
                {queuedFollowUps.some((item) => item.delivery_mode === 'steer')
                  ? '正在停止当前回复，随后发送引导消息'
                  : queuedFollowUps.length > 1
                    ? `${queuedFollowUps.length} 条消息已排队，将合并为下一轮`
                    : '1 条消息已排队'}
              </span>
            </div>
            <div className="max-h-56 divide-y divide-border/70 overflow-y-auto">
              {queuedFollowUps.map((item, index) => {
                const busy = actingOn.has(item.id);
                const steering = item.delivery_mode === 'steer';
                const locked = steering || item.delivery_status === 'promoting';
                const editing = editingFollowUpId === item.id;
                return (
                  <div
                    key={item.id}
                    className="flex min-w-0 items-start gap-2 px-3 py-2"
                  >
                    <span className="mt-1.5 shrink-0 text-[11px] font-medium tabular-nums text-muted-foreground">
                      {index + 1}
                    </span>
                    {editing ? (
                      <div className="min-w-0 flex-1 space-y-2">
                        <textarea
                          value={editingFollowUpContent}
                          onChange={(event) => {
                            editingFollowUpContentRef.current =
                              event.target.value;
                            setEditingFollowUpContent(event.target.value);
                          }}
                          rows={2}
                          autoFocus
                          className="w-full resize-none rounded-lg border border-border bg-surface px-2.5 py-2 text-xs leading-5 text-foreground outline-none focus-visible:ring-2 focus-visible:ring-primary"
                          aria-label="编辑排队消息"
                        />
                        <div className="flex justify-end gap-1">
                          <button
                            type="button"
                            onClick={() => {
                              setEditingFollowUpId(null);
                              setEditingFollowUpContent('');
                              editingFollowUpInitialContentRef.current = '';
                              editingFollowUpContentRef.current = '';
                            }}
                            className="inline-flex min-h-8 items-center gap-1 rounded-md px-2 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground"
                          >
                            <X className="h-3.5 w-3.5" />
                            取消
                          </button>
                          <button
                            type="button"
                            disabled={busy || !editingFollowUpContent.trim()}
                            onClick={() => void saveFollowUpEdit(item)}
                            className="inline-flex min-h-8 items-center gap-1 rounded-md bg-primary px-2 text-[11px] font-medium text-white hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            {busy ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Check className="h-3.5 w-3.5" />
                            )}
                            保存
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="min-w-0 flex-1">
                        <span
                          className="block whitespace-pre-wrap break-words pt-1 text-xs leading-5 text-foreground/80"
                          title={item.content}
                        >
                          {item.content}
                        </span>
                        <div className="mt-1 flex flex-wrap items-center justify-end gap-0.5">
                          <button
                            type="button"
                            disabled={busy || locked || index === 0}
                            onClick={() =>
                              void handleFollowUpAction(item, 'move_up')
                            }
                            className="flex size-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-35"
                            aria-label={`上移：${item.content}`}
                            title="上移"
                          >
                            <ChevronUp className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={
                              busy ||
                              locked ||
                              index === queuedFollowUps.length - 1
                            }
                            onClick={() =>
                              void handleFollowUpAction(item, 'move_down')
                            }
                            className="flex size-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-35"
                            aria-label={`下移：${item.content}`}
                            title="下移"
                          >
                            <ChevronDown className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={busy || locked}
                            onClick={() => beginEditingFollowUp(item)}
                            className="flex size-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-35"
                            aria-label={`编辑：${item.content}`}
                            title="编辑"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={busy || locked}
                            onClick={() =>
                              void handleFollowUpAction(item, 'steer')
                            }
                            className="inline-flex min-h-8 shrink-0 items-center gap-1 rounded-md px-2 text-[11px] font-medium text-primary transition-colors hover:bg-brand-50 disabled:cursor-not-allowed disabled:opacity-50"
                            aria-label={`立即发送：${item.content}`}
                          >
                            {busy || locked ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <CornerUpLeft className="h-3.5 w-3.5" />
                            )}
                            {locked ? '发送中' : '发送'}
                          </button>
                          <button
                            type="button"
                            disabled={busy || locked}
                            onClick={() =>
                              void handleFollowUpAction(item, 'cancel')
                            }
                            className="flex size-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive disabled:cursor-not-allowed disabled:opacity-50"
                            aria-label={`删除排队消息：${item.content}`}
                            title="删除"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Main input card */}
        <div
          className={
            isCompact
              ? 'bg-surface border border-border rounded-lg'
              : 'bg-surface rounded-2xl border border-border shadow-sm'
          }
        >
          {/* Send error banner */}
          {sendError && (
            <div
              className={`px-4 py-2 bg-red-50 dark:bg-red-950/40 text-red-600 dark:text-red-400 text-xs font-medium border-b border-red-100 dark:border-red-800 flex items-center gap-2 ${isCompact ? 'rounded-t-lg' : 'rounded-t-2xl'}`}
            >
              <span>{sendError}</span>
            </div>
          )}

          {/* Pending images preview */}
          {pendingImages.length > 0 && (
            <div className="px-3 pt-2.5 pb-1 border-b border-border">
              <div className="flex items-center gap-1 mb-1.5">
                <ImageIcon className="w-3 h-3 text-muted-foreground" />
                <span className="text-[11px] text-muted-foreground">
                  已添加 {pendingImages.length} 张图片
                </span>
                <button
                  onClick={clearPendingImages}
                  className="ml-auto text-[11px] text-muted-foreground hover:text-foreground/70 cursor-pointer"
                >
                  清空
                </button>
              </div>
              <div className="flex flex-wrap gap-2 pb-1.5">
                {pendingImages.map((img, i) => (
                  <div key={i} className="relative group">
                    <img
                      src={img.preview}
                      alt={img.name}
                      className="w-16 h-16 object-cover rounded-lg border border-border"
                    />
                    <button
                      onClick={() => removePendingImage(i)}
                      className="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-foreground/70 text-white flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer hover:bg-foreground/90"
                      aria-label="移除图片"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Pending files chips */}
          {pendingFiles.length > 0 && (
            <div className="px-3 pt-2.5 pb-1 border-b border-border">
              <div className="flex items-center gap-1 mb-1">
                <Paperclip className="w-3 h-3 text-muted-foreground" />
                <span className="text-[11px] text-muted-foreground">
                  已上传 {pendingFiles.length} 个文件，发送时将告知 AI
                </span>
                <button
                  onClick={clearPendingFiles}
                  className="ml-auto text-[11px] text-muted-foreground hover:text-foreground/70 cursor-pointer"
                >
                  清空
                </button>
              </div>
              <div className="flex flex-wrap gap-1 pb-1">
                {pendingFiles.map((file, i) => (
                  <span
                    key={i}
                    className="inline-flex items-center gap-1 max-w-[200px] px-2 py-0.5 bg-brand-50 text-primary text-[11px] rounded-md"
                  >
                    <span className="truncate">{file.label}</span>
                    <button
                      onClick={() => removePendingFile(i)}
                      className="flex-shrink-0 hover:text-primary cursor-pointer p-1 min-w-[28px] min-h-[28px] flex items-center justify-center"
                      aria-label="移除文件"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </span>
                ))}
              </div>
            </div>
          )}

          {/* Textarea — 第1行（容器最上方）
              docs/113 变更记录 15:25：撤销 14:58 对其清零水平 padding 的做法
              （那版让提示文字贴卡片边框、失去留白）。这里恢复 px-4 的 16px 留白；
              与消息文字的对齐改由 neo-business.css 给消息列加 16px 左间隔实现。
              data-chat-input-body 标记保留，供后续精确定位输入区。
              classic 无 neo 祖先，行为不变。 */}
          <div data-chat-input-body className="relative px-4 pt-4 pb-2">
            {/* 召唤浮层 */}
            {showSummon && (
              <SummonPicker
                onPick={(sel) => {
                  setSummon(sel);
                  setShowSummon(false);
                }}
                onClose={() => setShowSummon(false)}
              />
            )}
            <textarea
              ref={textareaRef}
              value={content}
              onChange={(e) => {
                setContent(e.target.value);
                debouncedSaveDraft(e.target.value);
              }}
              onKeyDown={handleKeyDown}
              onCompositionStart={() => {
                composingRef.current = true;
              }}
              onCompositionEnd={() => {
                composingRef.current = false;
                compositionEndTimeRef.current = Date.now();
              }}
              onPaste={handlePaste}
              placeholder="今天帮你做些什么？@ 添加上下文，/调用技能与指令"
              disabled={disabled}
              className="w-full text-base leading-6 resize-none focus:outline-none placeholder:text-muted-foreground disabled:opacity-50 disabled:cursor-not-allowed bg-transparent"
              rows={1}
              style={{ minHeight: '84px', maxHeight: '200px' }}
            />
          </div>

          {/* 第2行：标签行 + 右侧操作区 — 同一行（InputContextBar 内 padding:8px 12px） */}
          {groupJid && (
            <InputContextBar
              groupJid={groupJid}
              state={inputCtx}
              onChange={setInputCtx}
              device={device}
              /* ＋：图片/文件/文件夹/项目资源收进菜单；它必须是这一行最左的控件（对齐 WorkBuddy） */
              leadingSlot={
                <div ref={plusRef} className="relative mr-1">
                  <button
                    type="button"
                    onClick={() => setPlusOpen((o) => !o)}
                    title="添加图片 / 文件 / 文件夹 / 项目资源"
                    aria-label="添加"
                    aria-expanded={plusOpen}
                    className={`inline-flex size-7 items-center justify-center rounded-full border border-border text-muted-foreground transition-colors hover:bg-muted hover:text-foreground ${
                      plusOpen ? 'bg-muted text-foreground' : ''
                    }`}
                  >
                    <Plus className="size-4" />
                  </button>
                  {plusOpen && (
                    <div className="absolute bottom-full left-0 z-50 mb-1 w-40 overflow-hidden rounded-lg border border-border bg-popover p-1 shadow-lg">
                      <button
                        type="button"
                        onClick={() => {
                          setPlusOpen(false);
                          imageInputRef.current?.click();
                        }}
                        className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[11px] text-foreground hover:bg-muted"
                      >
                        <ImageIcon className="size-3.5" /> 添加图片
                      </button>
                      <button
                        type="button"
                        disabled={uploading}
                        onClick={() => {
                          setPlusOpen(false);
                          fileInputRef.current?.click();
                        }}
                        className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[11px] text-foreground hover:bg-muted disabled:opacity-40"
                      >
                        <FileUp className="size-3.5" /> 上传文件
                      </button>
                      <button
                        type="button"
                        disabled={uploading}
                        onClick={() => {
                          setPlusOpen(false);
                          folderInputRef.current?.click();
                        }}
                        className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[11px] text-foreground hover:bg-muted disabled:opacity-40"
                      >
                        <FolderUp className="size-3.5" /> 上传文件夹
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setPlusOpen(false);
                          useResourcePanelStore.getState().openPanel('files');
                        }}
                        className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[11px] text-foreground hover:bg-muted"
                      >
                        <PanelRight className="size-3.5" /> 项目资源
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setPlusOpen(false);
                          useResourcePanelStore.getState().openPanel('kb');
                        }}
                        className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[11px] text-foreground hover:bg-muted"
                      >
                        <Database className="size-3.5" /> 企业知识
                      </button>

                      {/* 上下文（项目 / 技能 / 连接器）：原来是独立按钮，用户要求并进 ＋ */}
                      <div className="my-1 border-t border-border" />
                      {(
                        [
                          { key: 'project', label: '项目', icon: FolderKanban,
                            desc: inputCtx.projectId ? '已绑定' : '未绑定' },
                          { key: 'skills', label: '技能', icon: SparklesIcon,
                            desc: inputCtx.skillIds.length ? `已选 ${inputCtx.skillIds.length} 项` : '未选' },
                          { key: 'connectors', label: '连接器', icon: Plug,
                            desc: inputCtx.connectorIds.length ? `已选 ${inputCtx.connectorIds.length} 个` : '未选' },
                        ] as const
                      ).map(({ key, label, icon: Icon, desc }) => (
                        <button
                          key={key}
                          type="button"
                          onClick={() => {
                            setPlusOpen(false);
                            setInputCtx((prev) => ({
                              ...prev,
                              mode: prev.mode === key ? 'work' : key,
                            }));
                          }}
                          className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[11px] transition-colors hover:bg-muted ${
                            inputCtx.mode === key ? 'text-bronze-700' : 'text-foreground'
                          }`}
                        >
                          <Icon className="size-3.5" />
                          {label}
                          <span className="ml-auto text-[10px] text-muted-foreground">{desc}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              }
              extraSlot={
                <>
                  {/* 召唤入口与已召唤对象是同一个位置：没召唤显示按钮，召唤后显示对象 chip */}
                  {summon ? (
                    <span
                      data-summon-chip
                      className="ml-1 inline-flex max-w-[220px] items-center gap-1.5 rounded-full border border-primary/40 bg-primary/5 px-2 py-0.5 text-[11px]"
                    >
                      {summon.avatar ? (
                        <img src={summon.avatar} alt="" className="size-4 rounded-full object-cover" />
                      ) : (
                        <UserPlus className="size-3.5 text-primary" />
                      )}
                      <span className="truncate font-medium text-foreground">{summon.name}</span>
                      <button
                        type="button"
                        onClick={() => setSummon(null)}
                        className="ml-0.5 rounded-full p-0.5 hover:bg-muted"
                        title="移除召唤"
                        aria-label="移除召唤"
                      >
                        <X className="size-3" />
                      </button>
                    </span>
                  ) : (
                    <button
                      type="button"
                      title="召唤数字员工 / 专家团"
                      aria-label="召唤数字员工或专家团"
                      onClick={() => setShowSummon(!showSummon)}
                      className={`inline-flex h-7 w-7 items-center justify-center rounded-md hover:bg-muted ${
                        showSummon ? 'text-primary' : 'text-muted-foreground'
                      }`}
                    >
                      <UserPlus className="h-4 w-4" />
                    </button>
                  )}
                  {/* 本机执行确认三档（账号级偏好，未绑设备也可选） */}
                  <ConfirmModeDropdown device={device} onModeChange={() => {}} />
                </>
              }
              rightSlot={
                <>
                  {/* 会话上下文文字标签块 — 必须保留 */}
                  {contextLabel && (
                    <span
                      className="inline-flex min-w-0 max-w-[min(30vw,160px)] items-center rounded-md bg-brand-50 px-2 py-1 text-[10px] font-medium text-primary dark:bg-brand-700/15 dark:text-brand-300"
                      title={`发送到：${contextLabel}`}
                    >
                      <span className="truncate">{contextLabel}</span>
                    </span>
                  )}
                  {/* 编辑图标按钮 */}
                  {onResetSession && (
                    <button
                      type="button"
                      onClick={onResetSession}
                      className="w-9 h-9 rounded-lg flex items-center justify-center hover:bg-amber-50 dark:hover:bg-amber-950/40 text-muted-foreground hover:text-amber-600 dark:hover:text-amber-400 transition-all cursor-pointer"
                      title="编辑（清除上下文重新开始）"
                      aria-label="编辑：清除当前会话上下文"
                    >
                      <PenLine className="w-4 h-4" />
                    </button>
                  )}
                  {/* 文件资源面板入口已按用户要求移除：输入区右侧只留 新对话 / 编辑 / 发送，
                      文件仍可从「＋」菜单的「项目资源」进入，功能未丢 */}
                  {/* 发送按钮 */}
                  <button
                    type="button"
                    onClick={() => (showStop ? void handleStop() : void handleSend())}
                    disabled={
                      showStop
                        ? disabled || stopping
                        : !canSend || disabled || sending
                    }
                    title={showStop ? '停止当前运行' : '发送消息'}
                    aria-label={showStop ? '停止当前运行' : '发送消息'}
                    className={`w-9 h-9 rounded-full flex items-center justify-center transition-all cursor-pointer active:scale-90 ${
                      showStop && !disabled && !stopping
                        ? 'bg-foreground text-background hover:bg-foreground/90'
                        : canSend && !disabled && !sending
                          ? 'bg-primary text-white hover:bg-primary/90'
                          : 'bg-muted text-muted-foreground'
                    } focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2`}
                  >
                    {sending || stopping ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : showStop ? (
                      <Square className="w-3.5 h-3.5 fill-current" />
                    ) : (
                      <ArrowUp className="w-4 h-4" />
                    )}
                  </button>
                </>
              }
            />
          )}
        </div>
        {/* 框外提示：对齐 WorkBuddy 输入区 */}
        {!isCompact && (
          <p className="mt-1.5 text-center text-[11px] text-muted-foreground/80">
            内容由 AI 生成，请核实重要信息
          </p>
        )}
      </div>

      {/* Hidden file inputs */}
      <input
        ref={imageInputRef}
        type="file"
        accept="image/*"
        multiple
        onChange={handleImageSelect}
        className="hidden"
      />
      <input
        ref={fileInputRef}
        type="file"
        multiple
        onChange={handleFileSelect}
        className="hidden"
        disabled={uploading}
      />
      <input
        ref={folderInputRef}
        type="file"
        // @ts-expect-error webkitdirectory is non-standard but widely supported
        webkitdirectory=""
        onChange={handleFolderSelect}
        className="hidden"
        disabled={uploading}
      />
    </div>
  );
}
