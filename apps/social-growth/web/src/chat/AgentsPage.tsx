import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Bot, MessageCircle, ArrowRight, Loader2, Wrench, AlertTriangle, RefreshCw } from 'lucide-react';
import { appPath, platformPath } from '@/lib/appBase';

/**
 * 智能体（docs/224）：显示的不是一张写死的卡片，而是平台告诉我们的
 * 「当前账号在应用里用的那个智能体」——它就是应用内对话真正落到的地方。
 * 工具挂没挂由平台判定（MCP 服务器按应用 slug 匹配），这里只如实呈现，不猜。
 */
const api = async (p: string, init?: RequestInit) => {
  const r = await fetch(appPath(p), { credentials: 'same-origin', ...init, headers: { 'content-type': 'application/json', ...(init?.headers || {}) } });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) { if (r.status === 401) { window.location.href = appPath('/auth/start'); throw new Error('relogin'); } throw new Error(d.error || d.reason || '请求失败'); }
  return d;
};

/** 岗位头像：平台给的是 /experts/xxx.jpg 这类平台绝对路径，子路径部署下要补外部前缀。 */
function AgentAvatar({ avatar }: { avatar?: Agent['avatar'] }) {
  const [broken, setBroken] = useState(false);
  const url = avatar?.url ? platformPath(avatar.url) : '';
  return (
    <div
      className="flex h-10 w-10 flex-shrink-0 items-center justify-center overflow-hidden rounded-lg bg-bronze-100 text-lg"
      style={avatar?.color ? { backgroundColor: `${avatar.color}1f` } : undefined}
    >
      {url && !broken
        ? <img src={url} alt="" className="h-10 w-10 object-cover" onError={() => setBroken(true)} />
        : (avatar?.emoji || <Bot className="w-5 h-5 text-bronze-600" />)}
    </div>
  );
}

type Agent = {
  id: string;
  name: string;
  source?: 'app' | 'workspace';
  workspace?: { jid?: string; folder?: string | null; name?: string | null };
  avatar?: { emoji?: string | null; color?: string | null; url?: string | null };
  tools?: { mounted: boolean; server_id?: string; description?: string | null; enabled?: boolean; total_servers?: number | null; known?: boolean };
};

export default function AgentsPage() {
  const nav = useNavigate();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [agents, setAgents] = useState<Agent[]>([]);

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const d = await api('/api/agents');
      setAgents(Array.isArray(d.agents) ? d.agents : []);
    } catch (e) {
      if ((e as Error).message !== 'relogin') setError((e as Error).message);
    } finally { setLoading(false); }
  }, []);

  useEffect(() => { void load(); }, [load]);

  return (
    <div className="h-full overflow-y-auto px-8 py-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-navy-900">智能体</h1>
          <p className="mt-1 text-sm text-muted-foreground">平台统一提供，能力与工具在平台配置。应用内对话直达同一个智能体，调用与记账也由平台完成。</p>
        </div>
        <button onClick={load} disabled={loading} className="mt-1 flex items-center gap-1.5 rounded-md border border-navy-900/[0.10] bg-white px-3 py-1.5 text-xs font-medium text-navy-900 hover:bg-accent/50 disabled:opacity-50">
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> 刷新
        </button>
      </div>

      {loading && (
        <div className="mt-6 flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="w-4 h-4 animate-spin" /> 正在读取智能体…</div>
      )}

      {!loading && error && (
        <div className="mt-6 max-w-xl rounded-lg border border-amber-500/30 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <div className="flex items-center gap-2 font-medium"><AlertTriangle className="w-4 h-4" /> 读取失败</div>
          <p className="mt-1 text-amber-900/80">{error}</p>
        </div>
      )}

      {!loading && !error && agents.length === 0 && (
        <div className="mt-6 max-w-xl rounded-lg border border-navy-900/[0.08] bg-white px-4 py-6 text-sm text-muted-foreground">
          这个账号在平台还没有工作台智能体，暂时无法对话。
        </div>
      )}

      <div className="mt-6 grid max-w-3xl gap-4">
        {agents.map((a) => {
          const mounted = !!a.tools?.mounted;
          const unknown = a.tools && a.tools.known === false;
          // 引擎工作区名是 b_<org>_<user> Home 这类内部命名，不给客户看（与 chatTitle 同口径）
          const wsName = a.workspace?.name && !/^b_.+\sHome$/i.test(a.workspace.name) ? a.workspace.name : '';
          const caption = a.source === 'app' ? '岗位智能体 · 由平台提供' : `平台工作台智能体${wsName ? ` · ${wsName}` : ''}`;
          return (
            <div key={a.id} className="rounded-lg border border-navy-900/[0.08] bg-white p-5">
              <div className="flex items-start gap-3">
                <AgentAvatar avatar={a.avatar} />
                <div className="min-w-0">
                  <div className="font-semibold text-navy-900">{a.name}</div>
                  <div className="mt-0.5 text-xs text-muted-foreground">{caption}</div>
                </div>
              </div>

              <div className="mt-4 flex flex-wrap items-center gap-2 text-xs">
                <span className="inline-flex items-center gap-1 rounded-full bg-navy-900/[0.04] px-2 py-1 text-navy-900/70">
                  <Wrench className="w-3.5 h-3.5" /> 本应用工具
                </span>
                {mounted ? (
                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-1 font-medium text-emerald-700">
                    已挂载 · {a.tools?.description || a.tools?.server_id}
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-1 font-medium text-amber-800">
                    {unknown ? '未知（平台未返回工具清单）' : '未挂载'}
                  </span>
                )}
                {typeof a.tools?.total_servers === 'number' && (
                  <span className="text-muted-foreground">该账号共 {a.tools.total_servers} 个 MCP 工具集</span>
                )}
              </div>

              {!mounted && !unknown && (
                <p className="mt-3 rounded-md bg-amber-50/70 px-3 py-2 text-xs leading-relaxed text-amber-900">
                  这个智能体还没挂载本应用的工具集，应用内能对话但调不到发帖等工具。
                  需要平台管理员在「智能体 → 工具」里给它挂上 <code className="rounded bg-white/70 px-1">{a.tools?.server_id || 'app_social_growth'}</code>。
                </p>
              )}

              <div className="mt-4 flex items-center gap-2">
                <button onClick={() => nav('/chat')} className="flex items-center gap-1.5 rounded-md bg-bronze-500 px-4 py-2 text-sm font-medium text-white hover:bg-bronze-600">
                  <MessageCircle className="w-4 h-4" /> 开始对话 <ArrowRight className="w-4 h-4" />
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
