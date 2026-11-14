// Neo 版「数字员工协同办公室」
//
// 数据口径：一切来自 GET /api/bot-groups/team-directory（经 useTeamDirectory 统一取数），
// 与 classic 版、员工详情页是同一份名册（后端 team-directory）；专家会议模块已下线，
// 也不再伪造状态/任务统计（真实数据没有的字段一律不显示或显示「—」）。
import { lazy, Suspense, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Loader2, RefreshCw, Search, Sparkles } from 'lucide-react';
import { Button } from './ui/button';
import { Input } from './ui/input';
import {
  DIRECTORY_TABS,
  capabilityChips,
  type DirectoryEntry,
  type DirectoryProcess,
  type DirectoryTabKey,
} from '../hooks/useTeamDirectory';

const SmartScene = lazy(() => import('./NeoSmartScene').then((m) => ({ default: m.NeoSmartScene })));

/** 真实专家团（GET /api/bot-groups 的条目，页面只传展示所需字段）。 */
export interface NeoExpertTeam {
  id: string;
  name: string;
  description: string;
  memberCount: number;
}

export interface NeoTeamWorkspaceProps {
  /** 兼容旧调用方；页头移除后本组件不再用 */
  isAdmin?: boolean;
  /** 当前正在发起任务的条目（profile_id），只有该卡片显示 loading */
  busyId: string | null;
  /** 真实名册条目（已按分组 + 搜索词过滤） */
  entries: DirectoryEntry[];
  /** 全量名册（与 entries 同源；本组件已直接按 entries 计数，保留仅为兼容） */
  entriesAll?: DirectoryEntry[];
  tab: DirectoryTabKey;
  onTab: (key: DirectoryTabKey) => void;
  query: string;
  setQuery: (value: string) => void;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  onInvoke: (entry: DirectoryEntry) => void;
  onDetail: (entry: DirectoryEntry) => void;
  /** 真实专家团列表（0 个时走空态） */
  teams: NeoExpertTeam[];
  teamsLoading: boolean;
  /** 预设班底面板（模板卡直接铺在专家团区块里；由页面注入，本组件不接建团逻辑） */
  templatePanel: ReactNode;
  /** 兼容旧调用方；页头「实时名册」已移除，不再使用 */
  realRoster?: { staff: number; expert: number; selfBuilt: number; total: number } | null;
}

/**
 * 分组徽标：按**业务环节**着色（原按 staff/expert 身份分，已取消）。
 *
 * 八个环节各一个色系，卡片左上角的小字直接告诉你在哪个环节；
 * 自建智能体单独一档。
 */
const PROCESS_BADGE: Record<DirectoryProcess, { label: string; cls: string }> = {
  marketing: { label: '获客营销', cls: 'bg-[#eaf2fb] text-[#2f5d8a] ring-[#cfe0f0]' },
  sales: { label: '销售报价', cls: 'bg-[#fdf0e6] text-[#8a5a2f] ring-[#efd9c3]' },
  supply: { label: '供应链采购', cls: 'bg-[#eef3ee] text-[#3f6a45] ring-[#d3e3d6]' },
  production: { label: '生产品控', cls: 'bg-[#fdf3e0] text-[#8a6530] ring-[#e9d6b4]' },
  fulfillment: { label: '履约单证', cls: 'bg-[#eef3f7] text-[#41617a] ring-[#d5e2ec]' },
  finance: { label: '财务风控', cls: 'bg-[#f3f0e8] text-[#6d6254] ring-[#e2dccd]' },
  service: { label: '客户服务', cls: 'bg-[#fbeef2] text-[#8a3f57] ring-[#eed2db]' },
  platform: { label: '内部支撑', cls: 'bg-[#f2f0fa] text-[#5a4f8a] ring-[#ded9f0]' },
  custom: { label: '自建智能体', cls: 'bg-[#f2f0fa] text-[#5a4f8a] ring-[#ded9f0]' },
};

function NeoAvatar({ entry }: { entry: DirectoryEntry }) {
  if (entry.avatar_url) {
    return (
      <img
        src={entry.avatar_url}
        alt={entry.name}
        className="size-10 shrink-0 rounded-xl object-cover object-top ring-1 ring-[#e7dfd1]"
      />
    );
  }
  return (
    <span
      className="grid size-10 shrink-0 place-items-center rounded-xl text-lg ring-1 ring-[#e7dfd1]"
      style={{ backgroundColor: `${entry.avatar_color ?? '#9a7a4d'}1f` }}
      aria-hidden
    >
      {entry.avatar_emoji || '🤖'}
    </span>
  );
}

export function NeoTeamWorkspace({
  busyId,
  entries,
  tab,
  onTab,
  query,
  setQuery,
  loading,
  error,
  onRetry,
  onInvoke,
  onDetail,
  teams,
  teamsLoading,
  templatePanel,
}: NeoTeamWorkspaceProps) {
  /**
   * 三个一级视图（2026-11-05 用户拍板）：
   *   智能体 / 智能体团队 / 智能场景
   *
   * 原实现是「员工团队 + 智能场景」两视图，且把「全部员工 / 业务数字员工 /
   * 专家角色 / 自建智能体」的分组计数做成左侧竖排副导航（nc-rail）。用户要求：
   *   · 去掉左侧「业务团队」副导航；
   *   · 去掉页头（协同 / 数字员工 · 数字员工协同办公室 · 说明 · 实时名册）；
   *   · 一级导航改成上面那三项。
   * 所以分组计数收进「智能体」视图里的筛选行，副导航整块删除。
   */
  const [view, setView] = useState<'agents' | 'teams' | 'scene'>('agents');
  const countOf = (key: DirectoryTabKey): number =>
    key === 'all' ? entries.length : entries.filter((e) => e.process === key).length;

  return (
    <div data-neo-phase3="team" className="nc-page">
      <nav className="nc-view-switch" aria-label="智能体视图">
        <button aria-pressed={view === 'agents'} onClick={() => setView('agents')}>
          智能体
        </button>
        <button aria-pressed={view === 'teams'} onClick={() => setView('teams')}>
          智能体团队
        </button>
        <button aria-pressed={view === 'scene'} onClick={() => setView('scene')}>
          智能场景
        </button>
      </nav>

      {view === 'scene' && (
        <div className="nc-scene">
          <Suspense fallback={<p role="status">正在加载原版智能场景…</p>}>
            <SmartScene />
          </Suspense>
        </div>
      )}

      {/* ── 智能体团队：专家团 + 预设班底 ── */}
      {view === 'teams' && (
        <div className="nc-team-content">
          <section className="nc-expert-teams" aria-label="智能体团队">
            <div className="nc-expert-teams-heading">
              <h2>智能体团队</h2>
              <p>把多位数字员工打包成一支班子，在对话里一键召唤</p>
            </div>
            {teamsLoading ? (
              <p className="nc-expert-teams-empty" role="status">
                <Loader2 className="mr-1.5 inline size-3.5 animate-spin" />
                正在读取智能体团队…
              </p>
            ) : teams.length === 0 ? null : (
              <div className="nc-expert-team-cards">
                {teams.map((team) => (
                  <article key={team.id} className="nc-expert-team-card">
                    <h3>{team.name}</h3>
                    <p>{team.description || '未填写目标'}</p>
                    <div className="nc-expert-team-members">
                      <small>{team.memberCount} 位成员</small>
                    </div>
                  </article>
                ))}
              </div>
            )}
            {/* 预设班底：直接铺在区块里，不藏在弹窗后面 */}
            {templatePanel}
          </section>
        </div>
      )}

      {/* ── 智能体：目录 + 筛选 + 搜索 ── */}
      {view === 'agents' && (
        <div className="nc-team-content">
          <div className="nc-list-heading">
            <div>
              <h2>智能体</h2>
              <p>
                {loading
                  ? '正在读取名册…'
                  : `当前显示 ${entries.length} 位 · 查看职责后发起协作`}
              </p>
            </div>
            <label className="nc-search">
              <Search className="size-4" />
              <Input
                aria-label="搜索数字员工"
                placeholder="搜索员工、职责或能力"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </label>
          </div>

          {/* 原左侧副导航的分组，收成一行筛选胶囊（去掉竖向栏，省掉一列） */}
          <div className="nc-filter-row" role="tablist" aria-label="智能体分组">
            {DIRECTORY_TABS.map((item) => {
              const n = countOf(item.key);
              if (item.key !== 'all' && n === 0) return null;
              return (
                <button
                  key={item.key}
                  role="tab"
                  aria-selected={tab === item.key}
                  aria-current={tab === item.key ? 'page' : undefined}
                  onClick={() => onTab(item.key)}
                >
                  <span>{item.key === 'all' ? '全部' : item.label}</span>
                  <small>{n}</small>
                </button>
              );
            })}
          </div>

            {loading ? (
              <div className="nc-empty" role="status">
                <Loader2 className="mr-1.5 inline size-4 animate-spin" />
                正在读取团队名册…
              </div>
            ) : error ? (
              <div className="nc-empty">
                <p role="alert">{error}</p>
                <Button variant="outline" className="mt-2" onClick={onRetry}>
                  <RefreshCw className="size-3.5" /> 重试
                </Button>
              </div>
            ) : entries.length === 0 ? (
              <div className="nc-empty">没有匹配的员工，请调整分类或搜索词。</div>
            ) : (
              <div className="nc-team-cards">
                {entries.map((entry) => {
                  const badge = PROCESS_BADGE[entry.process];
                  const chips = capabilityChips(entry.tags, 3);
                  const hasDetail = entry.process !== 'custom';
                  return (
                    <article key={entry.profile_id} className="nc-employee">
                      <div className="nc-employee-heading">
                        <NeoAvatar entry={entry} />
                        <div className="min-w-0">
                          <small>{badge.label}</small>
                          <h3>{entry.name}</h3>
                          <p>{entry.title}</p>
                        </div>
                      </div>
                      <p className="nc-employee-duty">{entry.blurb}</p>
                      {chips.length > 0 && (
                        <div className="nc-tags">
                          {chips.map((c) => (
                            <span key={c}>{c}</span>
                          ))}
                        </div>
                      )}
                      {entry.meeting_label && (
                        <p className="nc-employee-meeting-label">{entry.meeting_label}</p>
                      )}
                      <footer>
                        <span>职责与能力</span>
                        <div className="flex items-center gap-1.5">
                          {/* 与专家团卡完全同规格的按钮：h-6 / 10.5px */}
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-6 px-2 text-[10.5px]"
                            disabled={busyId === entry.profile_id}
                            onClick={() => onInvoke(entry)}
                            aria-label={`召唤${entry.name}`}
                          >
                            {busyId === entry.profile_id ? (
                              <Loader2 className="size-3 animate-spin" />
                            ) : (
                              <Sparkles className="size-3" />
                            )}
                            <span className="ml-1">召唤</span>
                          </Button>
                          {hasDetail && (
                            <Link
                              to={`/digital-staff/${entry.role_id}`}
                              onClick={() => onDetail(entry)}
                              className="inline-flex h-6 items-center gap-1 rounded-md border border-border bg-card px-2 text-[10.5px] text-foreground hover:bg-muted"
                            >
                              查看员工 <ArrowRight className="size-3" />
                            </Link>
                          )}
                        </div>
                      </footer>
                    </article>
                  );
                })}
              </div>
            )}
        </div>
      )}
    </div>
  );
}
