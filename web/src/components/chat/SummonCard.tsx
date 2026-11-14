// 召唤卡片：把「召唤数字员工 / 召唤专家团」的指令消息在聊天流里渲染成
// WorkBuddy 风格的结构化卡片，指令原文折叠可查。
//
// 数据协议（与 web/src/utils/summon-card.ts 配套）：
//   消息正文以一行 HTML 注释开头：
//   <!--summon:{"kind":"employee"|"team","title":"…","subtitle":"…",
//             "members":[{"name":"…","title":"…","avatar":"/experts/x.jpg"}]}-->
//   其后是发给模型的指令原文。
// 渲染规则：识别到该标记的用户消息 → 卡片 + 可展开「指令原文」；
// 助手回复、旧消息（无标记）不受影响。标记对 Markdown 渲染器不可见
// （HTML 注释本就不展示），降级安全。

import { useState } from 'react';
import { ChevronDown, Sparkles, Users } from 'lucide-react';
import { parseSummonHeader, type SummonHeader } from '../../utils/summon-card';

/** 从消息正文里解析召唤头；不是召唤消息返回 null。 */
export function readSummonHeader(content: string): SummonHeader | null {
  return parseSummonHeader(content);
}

function MemberChip({
  member,
}: {
  member: { name: string; title: string; avatar?: string };
}) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-background/80 border border-border/70 pl-1 pr-2.5 py-0.5 max-w-full">
      {member.avatar ? (
        <img
          src={member.avatar}
          alt=""
          className="size-5 rounded-full object-cover border border-border/50"
          loading="lazy"
        />
      ) : (
        <span className="size-5 rounded-full bg-primary/15 text-primary flex items-center justify-center text-[10px] font-semibold">
          {member.name.slice(0, 1)}
        </span>
      )}
      <span className="text-xs font-medium text-foreground truncate">
        {member.name}
      </span>
      {member.title && (
        <span className="text-[11px] text-muted-foreground truncate hidden sm:inline">
          {member.title}
        </span>
      )}
    </span>
  );
}

/**
 * 召唤卡片本体。isTeam 区分单员工（单人 + 职责）与专家团（成员列表 + 目标）。
 * 指令原文默认折叠，展开后按纯文本 pre-wrap 展示。
 */
export function SummonCard({
  header,
  instruction,
}: {
  header: SummonHeader;
  instruction: string;
}) {
  const [open, setOpen] = useState(false);
  const isTeam = header.kind === 'team';
  const members = header.members ?? [];

  return (
    <div
      data-summon-card={header.kind}
      className="w-full rounded-2xl border border-primary/25 bg-gradient-to-br from-primary/[0.07] via-background to-background shadow-sm overflow-hidden"
    >
      {/* 头部：图标 + 类型徽标 + 标题 */}
      <div className="px-4 pt-3.5 pb-3 flex items-start gap-3">
        <span
          className={`mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-xl ${
            isTeam ? 'bg-violet-500/15 text-violet-600 dark:text-violet-300' : 'bg-primary/15 text-primary'
          }`}
          aria-hidden="true"
        >
          {isTeam ? <Users className="size-4.5" /> : <Sparkles className="size-4.5" />}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 flex-wrap">
            <span
              className={`text-[11px] font-semibold rounded-full px-2 py-0.5 ${
                isTeam
                  ? 'bg-violet-500/15 text-violet-700 dark:text-violet-300'
                  : 'bg-primary/15 text-primary'
              }`}
            >
              {isTeam ? '专家团会议' : '召唤数字员工'}
            </span>
            <span className="text-sm font-semibold text-foreground truncate">
              {header.title}
            </span>
          </div>
          {header.subtitle && (
            <p className="mt-1 text-xs text-muted-foreground line-clamp-2">
              {header.subtitle}
            </p>
          )}
        </div>
      </div>

      {/* 成员区 */}
      {members.length > 0 && (
        <div className="px-4 pb-3 flex flex-wrap gap-1.5">
          {members.map((m, i) => (
            <MemberChip key={`${m.name}-${i}`} member={m} />
          ))}
        </div>
      )}

      {/* 指令原文折叠区 */}
      {instruction.trim() && (
        <div className="border-t border-border/60">
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            aria-expanded={open}
            className="w-full flex items-center gap-1.5 px-4 py-2 text-xs text-muted-foreground hover:text-foreground hover:bg-muted/40 transition-colors cursor-pointer"
          >
            <ChevronDown
              className={`size-3.5 transition-transform ${open ? 'rotate-180' : ''}`}
            />
            {open ? '收起指令原文' : '查看指令原文'}
          </button>
          {open && (
            <pre className="mx-4 mb-3 max-h-64 overflow-y-auto rounded-lg bg-muted/60 border border-border/50 px-3 py-2.5 text-xs leading-relaxed text-foreground/80 whitespace-pre-wrap break-words font-mono">
              {instruction.trim()}
            </pre>
          )}
        </div>
      )}
    </div>
  );
}
