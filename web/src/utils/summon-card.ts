// 召唤消息协议：召唤数字员工 / 专家团时，在发出的指令正文前埋一个
// 单行 HTML 注释头，聊天流的 MessageBubble 识别后渲染成结构化卡片。
//
// 形态：
//   <!--summon:{"kind":"employee","title":"…","subtitle":"…","members":[…]}-->
//   （换行）指令原文…
//
// 为什么用 HTML 注释而不是改消息表结构：
//   - 对旧消息零影响（没有标记就原样渲染）；
//   - 对模型零干扰（HTML 注释不会作为内容展示，指令原文完整保留）；
//   - 渲染器降级安全：即使某端不识别，Markdown 也只显示指令原文。
// 协议头必须保持单行、紧跟正文开头；JSON 里不允许出现换行。

export interface SummonMember {
  name: string;
  title: string;
  avatar?: string;
}

export interface SummonHeader {
  kind: 'employee' | 'team';
  title: string;
  subtitle?: string;
  members?: SummonMember[];
  /**
   * 真实角色库 id（自建智能体等于 profile id）。
   * 可选：用于溯源「召唤的是哪个岗位」，也便于后续把任务路由到对应执行链。
   */
  roleId?: string;
}

const MARKER = '<!--summon:';
const MARKER_END = '-->';

/** 造召唤消息：header 序列化成单行注释 + 指令原文。 */
export function buildSummonMessage(
  header: SummonHeader,
  instruction: string,
): string {
  const json = JSON.stringify({
    kind: header.kind,
    title: header.title,
    ...(header.subtitle ? { subtitle: header.subtitle } : {}),
    ...(header.members?.length ? { members: header.members } : {}),
    ...(header.roleId ? { roleId: header.roleId } : {}),
  });
  if (json.includes('\n')) {
    // 防御：JSON.stringify 正常不会带换行；万一有就直接退化成纯指令。
    return instruction;
  }
  return `${MARKER}${json}-->\n${instruction}`;
}

/** 解析召唤头；正文不是召唤消息时返回 null。 */
export function parseSummonHeader(content: string): SummonHeader | null {
  if (typeof content !== 'string' || !content.startsWith(MARKER)) return null;
  const end = content.indexOf(MARKER_END, MARKER.length);
  if (end === -1) return null;
  let header: SummonHeader | null = null;
  try {
    const parsed = JSON.parse(content.slice(MARKER.length, end)) as SummonHeader;
    if (
      parsed &&
      (parsed.kind === 'employee' || parsed.kind === 'team') &&
      typeof parsed.title === 'string' &&
      parsed.title.trim()
    ) {
      header = parsed;
    }
  } catch {
    header = null;
  }
  return header;
}

/** 取指令原文（去掉协议头之后的部分）。 */
export function stripSummonHeader(content: string): string {
  const end = content.indexOf(MARKER_END, MARKER.length);
  if (end === -1) return content;
  return content.slice(end + MARKER_END.length).replace(/^\n/, '');
}
