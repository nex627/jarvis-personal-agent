// 预设专家团模板区
//
// 产品形态：模板 = 一套角色搭配 + 业务场景说明，**不是已存在的团队**。
//
// 卡面设计原则（2026-10-25 定稿）：
//   - 每套班底都有一个主管（templateHostRole → staff-ops-chief），左上角直接放
//     这位主管的真实头像——比抽象图标更能让人一眼认出「这是谁带的班子」；
//   - 卡面只留「主管头像 + 团名 + 一句定位 + 两个按钮」，不再堆三条能力/产出/
//     议题——信息太密反而看不清，具体介绍放点开后的详情弹窗；
//   - 两个按钮与下面的数字员工卡一致：右下角「召唤」「查看专家团」。
//
// 两种状态：
//   - 还没有任何真实专家团：模板区直接铺开（不插入任何解释性文案）；
//   - 已有真实团：真实团由上层渲染在上方，这里默认折叠成「更多预设班底」。
import { useMemo, useState } from 'react';
import { ChevronDown, Loader2, Sparkles, Users } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import {
  EXPERT_TEAM_TEMPLATES,
  TEMPLATE_CATEGORIES,
  templateCoverRole,
  type ExpertTeamTemplate,
  type TemplateCategory,
} from '@/config/expert-team-templates';

/** 角色解析结果（名称取自真实名册；解析不到时退回 role_id 的人类可读形式） */
export interface TemplateRoleView {
  roleId: string;
  name: string;
  title: string;
  /** 真实档案 id（召唤时用它开对话） */
  profileId?: string;
  /** 真人头像（名册里的 avatar_url）；没有则退回 emoji + 底色 */
  avatarUrl?: string | null;
  avatarEmoji?: string | null;
  avatarColor?: string | null;
}

export interface ExpertTeamTemplatesProps {
  /** 是否已有真实专家团（有则默认折叠） */
  hasExistingTeams: boolean;
  /** role_id → 角色展示信息（来自 team-directory；缺项时组件自行降级） */
  resolveRole: (roleId: string) => TemplateRoleView | null;
  /** 「召唤」：建团并直接与该班封面人物开始协作（卡面与详情弹窗共用） */
  onSummon?: (template: ExpertTeamTemplate) => void;
  /** 正在创建中的模板 key（该卡显示 loading 且禁用） */
  creatingKey?: string | null;
}

/** 分类配色：分类徽标 */
const CATEGORY_TONE: Record<string, string> = {
  获客增长: 'bg-[#eaf3ee] text-[#2f6b4f]',
  订单履约: 'bg-[#e9f0f7] text-[#2f5470]',
  经营决策: 'bg-[#f6efe2] text-[#8a6530]',
  市场开拓: 'bg-[#f3edf8] text-[#5b3f77]',
  内容品牌: 'bg-[#fdeef2] text-[#8c3f57]',
  风险合规: 'bg-[#eef0f3] text-[#465061]',
};

/** 角色头像（真人图优先，缺图退 emoji 底色） */
function RoleAvatar({
  role,
  size,
  ring = false,
}: {
  role: TemplateRoleView;
  size: number;
  ring?: boolean;
}) {
  const style = { width: size, height: size };
  if (role.avatarUrl) {
    return (
      <img
        src={role.avatarUrl}
        alt={role.name}
        title={role.name}
        loading="lazy"
        style={style}
        className={cn('shrink-0 rounded-full object-cover', ring && 'ring-1 ring-card')}
      />
    );
  }
  return (
    <span
      title={role.name}
      style={{
        ...style,
        background: role.avatarColor || '#94a3b8',
        fontSize: Math.round(size * 0.46),
      }}
      className={cn(
        'flex shrink-0 items-center justify-center rounded-full font-semibold text-white',
        ring && 'ring-1 ring-card',
      )}
    >
      {role.avatarEmoji || role.name.slice(0, 1)}
    </span>
  );
}

export function ExpertTeamTemplates({
  hasExistingTeams,
  resolveRole,
  onSummon,
  creatingKey = null,
}: ExpertTeamTemplatesProps) {
  const [expanded, setExpanded] = useState(!hasExistingTeams);
  const [category, setCategory] = useState<TemplateCategory | '全部'>('全部');
  const [detail, setDetail] = useState<ExpertTeamTemplate | null>(null);

  const templates = EXPERT_TEAM_TEMPLATES;

  const cards = useMemo(
    () =>
      templates.map((tpl) => {
        const roles = tpl.roles.map((roleId) => {
          const found = resolveRole(roleId);
          return found ?? { roleId, name: roleId, title: '' };
        });
        const coverRoleId = templateCoverRole(tpl);
        const cover =
          roles.find((r) => r.roleId === coverRoleId) ?? roles[1] ?? roles[0];
        return { tpl, roles, cover };
      }),
    [templates, resolveRole],
  );

  const categoryCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const t of templates) map.set(t.category, (map.get(t.category) ?? 0) + 1);
    return map;
  }, [templates]);

  const visibleCards = useMemo(
    () => (category === '全部' ? cards : cards.filter((c) => c.tpl.category === category)),
    [cards, category],
  );

  const detailRoles = useMemo(() => {
    if (!detail) return [];
    return detail.roles.map((roleId) => {
      const found = resolveRole(roleId);
      return found ?? { roleId, name: roleId, title: '' };
    });
  }, [detail, resolveRole]);

  return (
    <section className="flex flex-col gap-2.5" aria-label="预设专家团模板">
      {hasExistingTeams && (
        <div className="flex justify-end px-1">
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            aria-expanded={expanded}
            className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 text-[11px] text-muted-foreground hover:bg-muted"
          >
            {expanded ? '收起更多预设班底' : '更多预设班底'}
            <ChevronDown
              className={cn('size-3 transition-transform', expanded ? 'rotate-180' : '')}
            />
          </button>
        </div>
      )}

      {expanded && (
        <>
          <div
            className="flex flex-wrap items-center gap-1.5 px-1"
            role="tablist"
            aria-label="专家团分类"
          >
            {(['全部', ...TEMPLATE_CATEGORIES] as const).map((cat) => {
              const count = cat === '全部' ? templates.length : (categoryCounts.get(cat) ?? 0);
              if (count === 0) return null;
              const active = category === cat;
              return (
                <button
                  key={cat}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setCategory(cat)}
                  className={cn(
                    'inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] transition-colors',
                    active
                      ? 'border-[#93622d] bg-[#93622d] font-medium text-white'
                      : 'border-border bg-card text-muted-foreground hover:border-[#c8a97a] hover:text-foreground',
                  )}
                >
                  {cat}
                  <span
                    className={cn(
                      'text-[9.5px]',
                      active ? 'text-white/70' : 'text-muted-foreground/70',
                    )}
                  >
                    {count}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {visibleCards.map(({ tpl, cover }) => {
              const busy = creatingKey === tpl.key;
              return (
                <article
                  key={tpl.key}
                  data-template-card={tpl.key}
                  className="flex min-h-[280px] flex-col rounded-xl border border-border bg-card px-4 py-4 transition-colors hover:border-[#c8a97a]"
                >
                  <div className="flex items-start gap-3">
                    <RoleAvatar role={cover} size={88} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <h3
                          className="truncate text-[15px] font-semibold leading-5 text-foreground"
                          title={tpl.name}
                        >
                          {tpl.name}
                        </h3>
                        <span
                          className={cn(
                            'shrink-0 rounded px-1 py-px text-[9.5px] font-medium',
                            CATEGORY_TONE[tpl.category] ?? 'bg-muted text-muted-foreground',
                          )}
                        >
                          {tpl.category}
                        </span>
                      </div>
                      <p className="text-[11.5px] leading-5 text-muted-foreground" title={tpl.tagline}>
                        {tpl.tagline}
                      </p>
                    </div>
                  </div>

                  <p
                    className="mt-3 line-clamp-2 text-[11.5px] leading-[1.7] text-muted-foreground"
                    title={tpl.intro}
                  >
                    {tpl.intro}
                  </p>

                  <div className="mt-auto flex items-center justify-end gap-1.5 pt-3">
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-6 px-2 text-[10.5px]"
                      disabled={busy}
                      onClick={() => onSummon?.(tpl)}
                    >
                      {busy ? (
                        <Loader2 className="size-3 animate-spin" />
                      ) : (
                        <Sparkles className="size-3" />
                      )}
                      <span className="ml-1">召唤</span>
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-6 px-2 text-[10.5px]"
                      onClick={() => setDetail(tpl)}
                    >
                      <Users className="size-3" />
                      <span className="ml-1">查看专家团</span>
                    </Button>
                  </div>
                </article>
              );
            })}
          </div>
        </>
      )}

      {/* 详情：卡面只看一眼，具体介绍在这里 */}
      <Dialog open={Boolean(detail)} onOpenChange={(v) => !v && setDetail(null)}>
        <DialogContent className="max-w-2xl">
          {detail && (
            <>
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2 text-[16px]">
                  <span className="text-[20px]">{detail.icon}</span>
                  {detail.name}
                  <span
                    className={cn(
                      'rounded px-1.5 py-0.5 text-[10px] font-medium',
                      CATEGORY_TONE[detail.category] ?? 'bg-muted text-muted-foreground',
                    )}
                  >
                    {detail.category}
                  </span>
                </DialogTitle>
                <DialogDescription className="text-[12.5px]">{detail.tagline}</DialogDescription>
              </DialogHeader>

              <div className="flex flex-col gap-3 text-[12.5px] leading-6 text-foreground/85">
                <p>{detail.intro}</p>

                <div>
                  <h4 className="mb-1 text-[11.5px] font-semibold text-foreground">能给你什么</h4>
                  <ul className="flex flex-col gap-1">
                    {detail.highlights.map((h) => (
                      <li key={h} className="flex gap-1.5">
                        <span className="text-[#93622d]">·</span>
                        <span>{h}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                <div className="rounded-lg bg-muted/50 px-3 py-2">
                  <span className="font-medium text-foreground">产出：</span>
                  {detail.deliverable}
                </div>

                <div>
                  <h4 className="mb-1.5 text-[11.5px] font-semibold text-foreground">
                    班子构成（{detailRoles.length} 人）
                  </h4>
                  <div className="flex flex-wrap gap-2">
                    {detailRoles.map((r) => (
                      <span
                        key={r.roleId}
                        title={r.title || r.roleId}
                        className="inline-flex items-center gap-1.5 rounded-full border border-border bg-background py-0.5 pl-0.5 pr-2.5 text-[11px]"
                      >
                        <RoleAvatar role={r} size={20} />
                        {r.name}
                      </span>
                    ))}
                  </div>
                </div>

                <p className="text-[11.5px] text-muted-foreground">
                  <span className="text-foreground/60">典型议题：</span>
                  {detail.scenarioExample}
                </p>
              </div>

              <div className="mt-1 flex justify-end gap-2">
                <Button
                  size="sm"
                  className="h-8 bg-[#93622d] text-[11.5px] hover:bg-[#7b4f24]"
                  disabled={creatingKey === detail.key}
                  onClick={() => {
                    onSummon?.(detail);
                    setDetail(null);
                  }}
                >
                  {creatingKey === detail.key ? (
                    <Loader2 className="mr-1 size-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="mr-1 size-3.5" />
                  )}
                  召唤
                </Button>
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>
    </section>
  );
}
