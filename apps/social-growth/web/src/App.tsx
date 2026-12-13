import AppShell from '@/components/AppShell';
import ChatPage from '@/chat/ChatPage';
import ChatEmbed from '@/chat/ChatEmbed';
import AgentsPage from '@/chat/AgentsPage';
import { Navigate, Route, Routes, useSearchParams } from 'react-router-dom';
import { Toaster } from 'sonner';
import SocialPage from '@/social/SocialPage';
import { SocialPostDetailPage } from '@/social/SocialPostDetailPage';
import ExpensePage from '@/modules/ExpensePage';
import HrPage from '@/modules/HrPage';
import PartnerPage from '@/modules/PartnerPage';

/**
 * 对话入口（docs/214）：默认嵌平台工作台的对话区，`?mode=simple` 回落到自研简易版。
 * 留这个开关是为了嵌入出问题时有条能用的退路，不是为了长期并存两套。
 */
function ChatRoute() {
  const [params] = useSearchParams();
  return params.get('mode') === 'simple' ? <ChatPage /> : <ChatEmbed />;
}

export default function App() {
  return (
    <AppShell>
      <Routes>
        <Route path="/" element={<Navigate to="/social" replace />} />
        <Route path="/chat" element={<ChatRoute />} />
        <Route path="/chat/:id" element={<ChatRoute />} />
        <Route path="/agents" element={<AgentsPage />} />
        <Route path="/expense" element={<ExpensePage />} />
        <Route path="/hr" element={<HrPage />} />
        <Route path="/partners" element={<PartnerPage />} />
        <Route path="/social" element={<SocialPage />} />
        <Route path="/social/posts/new" element={<SocialPage />} />
        <Route path="/social/analytics" element={<SocialPage />} />
        <Route path="/social/posts/:id" element={<SocialPostDetailPage />} />
        <Route path="*" element={<Navigate to="/social" replace />} />
      </Routes>
      <Toaster richColors position="top-right" />
    </AppShell>
  );
}
