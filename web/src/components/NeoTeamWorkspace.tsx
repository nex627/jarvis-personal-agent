// Neo 版「数字员工」
//
// 数据口径：一切来自 GET /api/bot-groups/team-directory（经 useTeamDirectory 统一取数），
// 与 classic 版、员工详情页是同一份名册（后端 team-directory）。
//
// 2026-11-26 改版（docs/194 §4，原型 prototype/staff-list-redesign.html）：
//   · 环节从「筛选」改成「分区 + 锚点条」——39 位一屏滑完，不用点 9 次筛选；
//   · 卡片只回答「找谁」：头像 / 名字 / 职位 / 一句话职责 / 叫它来帮忙 / 详情；
//   · 删掉状态角标、「承接 N 项场景」、关键词 chips、会议标签。
//     那四个角标来自 team-directory.ts 里对 tool_summary 文案做正则匹配，
//     是措辞的镜像而不是状态；能不能用只在详情页按能力卡说（docs/190）。
import { useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Loader2, Plus, RefreshCw, Search, Sparkles } from 'lucide-react';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { useSectionSpy } from '../hooks/useSectionSpy';
import { staffToolStrip } from '../utils/staff-tool-label';
import {
  groupDirectorySections,
  type DirectoryEntry,
  type ProcessGroup,
  type RosterSection,
} from '../hooks/useTeamDirectory';

/** 真实专家团（GET /api/bot-groups 的条目，页面只传展示所需字段）。 */
export interface NeoExpertTeam {
  id: string;
  name: string;
  description: string;
  memberCount: number;
}

export interface NeoTeamWorkspaceProps {
  /** 管理员才显示「新建智能体」入口（跳自定义智能体页） */
  isAdmin?: boolean;
  /** 当前正在发起任务的条目（profile_id），只有该卡片显示 loading */
  busyId: string | null;
  /** 名册条目（已按搜索词过滤；分组由本组件按 process 完成） */
  entries: DirectoryEntry[];
  /** 接口给的环节题干与顺序（label / hint 以后端为准） */
  processGroups: ProcessGroup[];
  query: string;
  setQuery: (value: string) => void;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  onInvoke: (entry: DirectoryEntry) => void;
  /** 真实专家团列表（0 个时走空态） */
  teams: NeoExpertTeam[];
  teamsLoading: boolean;
  /** 预设班底面板（模板卡直接铺在专家团区块里；由页面注入，本组件不接建团逻辑） */
  templatePanel: ReactNode;
}

function RosterCard({
  entry,
  busy,
  onInvoke,
}: {
  entry: DirectoryEntry;
  busy: boolean;
  onInvoke: (entry: DirectoryEntry) => void;
}) {
  const isSelf = entry.process === 'custom';
  const tool = staffToolStrip(entry);
  return (
    <article className={`nc-roster-card${isSelf ? ' is-self' : ''}`}>
      <span
        className="nc-roster-ava"
        style={{ backgroundColor: `${entry.avatar_color ?? '#9a7a4d'}1f` }}
      >
        {entry.avatar_url ? (
          <img src={entry.avatar_url} alt={entry.name} loading="lazy" />
        ) : (
          <span aria-hidden>{entry.avatar_emoji || '🤖'}</span>
        )}
      </span>
      <div className="nc-roster-who">
        <h3>{entry.name}</h3>
        <p>{entry.title}</p>
      </div>
      <p className="nc-roster-blurb">{entry.blurb}</p>
      <div className="nc-roster-tool-row">
        {tool.labels.map((label) => (
          <span
            key={label}
            className={`nc-roster-tool${tool.fallback ? ' is-fallback' : ''}`}
          >
            {label}
          </span>
        ))}
      </div>
      <div className="nc-roster-acts">
        <button
          type="button"
          className="summon"
          disabled={busy}
          aria-label={`召唤${entry.name}`}
          onClick={() => onInvoke(entry)}
        >
          {busy ? (
            <Loader2 className="size-3 animate-spin" />
          ) : (
            <Sparkles className="size-3" />
          )}
          叫它来帮忙
        </button>
        {/* 详情用 Link 而不是 onClick：保留新标签页 / 中键的语义 */}
        <Link className="more" to={`/digital-staff/${entry.role_id}`}>
          详情 <ArrowRight className="size-3" />
        </Link>
      </div>
    </article>
  );
}

export function NeoTeamWorkspace({
  isAdmin,
  busyId,
  entries,
  processGroups,
  query,
  setQuery,
  loading,
  error,
  onRetry,
  onInvoke,
  teams,
  teamsLoading,
  templatePanel,
}: NeoTeamWorkspaceProps) {
  /**
   * 一级视图（2026-11-05 用户拍板，2026-11-26 收敛为两项）：
   *   智能体 / 智能体团队
   *
   * 2026-11-26：「智能场景」删除（docs/194 §5）。那个视图是旧车间原型的 iframe，
   * 自带「旧版车间遥测尚未接入当前系统」的声明，与真实名册没有数据关系，
   * 却和「智能体 / 智能体团队」并列成一级视图，会让人以为能看到实时工位。
   */
  const [view, setView] = useState<'agents' | 'teams'>('agents');

  /** 按环节分区：顺序以后端 processGroups 为准，自建恒排最后；空分区不渲染。 */
  const sections = useMemo<RosterSection[]>(
    () => groupDirectorySections(entries, processGroups),
    [entries, processGroups],
  );

  /** 锚点高亮与跳转：滚到哪个分区就点亮哪个（neo / 经典两版共用一份逻辑）。 */
  const { activeKey, jumpTo, bind } = useSectionSpy(sections.map((s) => s.key));

  return (
    <div data-neo-phase3="team" className="nc-page">
      <nav className="nc-view-switch" aria-label="智能体视图">
        <button aria-pressed={view === 'agents'} onClick={() => setView('agents')}>
          智能体
        </button>
        <button aria-pressed={view === 'teams'} onClick={() => setView('teams')}>
          智能体团队
        </button>
      </nav>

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

      {/* ── 智能体：搜索 + 环节锚点 + 分区卡片流 ── */}
      {view === 'agents' && (
        <>
          <div className="nc-roster-head">
            <div>
              <h1>数字员工</h1>
              <p>
                {loading
                  ? '正在读取名册…'
                  : `${entries.length} 位同事，按业务环节排班。说清你要干什么，它们接。`}
              </p>
            </div>
            <div className="nc-roster-tools">
              <label className="nc-search">
                <Search className="size-4" />
                <Input
                  aria-label="搜索数字员工"
                  placeholder="找人或找活，如「报价」「领英」"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
              </label>
              {isAdmin && (
                <Link to="/agent-profiles">
                  <Plus className="size-3.5" />
                  新建智能体
                </Link>
              )}
            </div>
          </div>

          {entries.length > 0 && (
            <nav className="nc-roster-anchors" aria-label="业务环节">
              <button
                type="button"
                aria-current={activeKey === 'all' ? 'true' : undefined}
                onClick={() => jumpTo('all')}
              >
                <span>全部</span>
                <small>{entries.length}</small>
              </button>
              {sections.map((s) => (
                <button
                  key={s.key}
                  type="button"
                  aria-current={activeKey === s.key ? 'true' : undefined}
                  onClick={() => jumpTo(s.key)}
                >
                  <span>{s.label}</span>
                  <small>{s.items.length}</small>
                </button>
              ))}
            </nav>
          )}

          <div className="nc-roster-body">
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
              <div className="nc-empty">
                {query.trim()
                  ? '没有匹配的同事。换个说法试试，或清空搜索。'
                  : '名册里还没有人。'}
              </div>
            ) : (
              sections.map((s) => (
                  <section
                    key={s.key}
                    id={`g-${s.key}`}
                    data-section={s.key}
                    className="nc-roster-section"
                    ref={bind(s.key)}
                  >
                  <header>
                    <h2>{s.label}</h2>
                    {s.hint && <span className="hint">{s.hint}</span>}
                    <span className="count">{s.items.length} 位</span>
                  </header>
                  <div className="nc-roster-grid">
                    {s.items.map((entry) => (
                      <RosterCard
                        key={entry.profile_id}
                        entry={entry}
                        busy={busyId === entry.profile_id}
                        onInvoke={onInvoke}
                      />
                    ))}
                  </div>
                </section>
              ))
            )}
          </div>
        </>
      )}
    </div>
  );
}
