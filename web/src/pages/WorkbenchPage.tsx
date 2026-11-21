/**
 * 平台工作台（/chat）· 薄壳（docs/87）。
 *
 * 本页只做两件事：
 *   1. 保留 /chat/:groupFolder?agent= 的 URL 语义（深链、前进后退、deep link 不回退）；
 *   2. 把 URL 状态映射成 <AiWorkbench> 的受控 props + 路由回调。
 *
 * 对话 UI 本体已抽到 components/workbench/AiWorkbench.tsx，三端共用同一份实现。
 * 老页面 /chat-classic 不动（出问题一条 URL 切回）。
 */
import { useCallback, useEffect, useMemo } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useFlatConversations } from '../hooks/useFlatConversations';
import { getActiveOrg } from '../api/activeOrg';
import { AiWorkbench } from '../components/workbench/AiWorkbench';

export function WorkbenchPage() {
  const { groupFolder } = useParams<{ groupFolder?: string }>();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { items } = useFlatConversations();

  const isNewConversation = groupFolder === 'new';
  const urlAgentId = searchParams.get('agent');

  /** 老链接兼容：`?sessions=1` 在新工作台无意义，默默去掉而不是报错 */
  const hadLegacy = searchParams.has('sessions');
  useEffect(() => {
    if (!hadLegacy) return;
    const next = new URLSearchParams(searchParams);
    next.delete('sessions');
    setSearchParams(next, { replace: true });
  }, [hadLegacy, searchParams, setSearchParams]);

  /** URL 的 folder + agent 决定当前选中项；选中态由模块接管，这里只解析出 jid */
  const activeJid = useMemo(() => {
    if (!groupFolder || isNewConversation) return null;
    const hit = items.find(
      (i) =>
        i.folder === groupFolder &&
        (urlAgentId ? i.agentId === urlAgentId : i.agentId === null),
    );
    return hit?.groupJid ?? null;
  }, [items, groupFolder, urlAgentId, isNewConversation]);

  /** 直接访问 /chat（无 folder）→ 自动落到前台 Home，replace 避免堆历史 */
  useEffect(() => {
    if (groupFolder || isNewConversation) return;
    const home = items.find((i) => i.isHome && i.agentId === null);
    if (home) navigate(`/chat/${home.folder}`, { replace: true });
  }, [groupFolder, isNewConversation, items, navigate]);

  /** 模块选了会话 → 写回 URL；这是平台保持深链语义的唯一写点 */
  const handleConversationChange = useCallback(
    (jid: string | null, agentId?: string | null) => {
      // docs/113 14:42：按 groupJid + agentId 精确匹配，避免同 groupJid 的
      // 主对话/子会话永远命中第一项（主对话）导致点子会话切不动。
      const hit = jid
        ? items.find(
            (i) => i.groupJid === jid && (i.agentId ?? null) === (agentId ?? null),
          ) ?? items.find((i) => i.groupJid === jid)
        : null;
      if (!hit) { navigate('/chat', { replace: true }); return; }
      const effAgent = agentId ?? hit.agentId;
      const qs = effAgent ? `?agent=${encodeURIComponent(effAgent)}` : '';
      navigate(`/chat/${hit.folder}${qs}`);
    },
    [items, navigate],
  );

  const handleBack = useCallback(() => navigate('/chat'), [navigate]);
  const handleOpenRoom = useCallback(
    (_jid: string, folder: string) => navigate(`/room/${folder}`),
    [navigate],
  );
  const handleNewConversation = useCallback(() => navigate('/chat/new'), [navigate]);

  return (
    <AiWorkbench
      scope={{ source: 'platform', orgId: getActiveOrg() }}
      conversationId={activeJid}
      isNewConversation={isNewConversation}
      onConversationChange={handleConversationChange}
      onBack={handleBack}
      onOpenRoom={handleOpenRoom}
      onNewConversation={handleNewConversation}
    />
  );
}
