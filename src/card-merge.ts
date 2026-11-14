// HC-OWN ──────────────────────────────────────────────────────────────────
// 本平台新增文件（非上游文件，请勿被上游覆盖）。需求: HC-CARD-MERGE / D-044
// 用途: 把「同一个实体的多次同类改动」收成一张卡。
//
// 🔴 2026-10-25 用户实测：「这个工艺路线是每道工艺都要一个卡片吗？」
//    给一个成品配 3 道工序 ⇒ 对话里冒出 3 张**同名单卡**，每张只写一道。
//    真因是**工具粒度漏到了界面上**：`routing_edit` / `mrp_workorder_report` /
//    `workorder_correct` 一次只处理**一道**工序（参数是单值），每次调用各出一张回执卡。
//
// 该合的是**展示**，不是数据：审计仍按每次调用各留一条（ops 不动）。
//
// 规则表在 RULES 里，**新增一类只需加一条**。判定与合并的通用原则：
//   ① 键 = kind + name + **动作**。动作不同不许合 —— 「加一道 + 删一道」混成一张会算错；
//   ② 只有「子项型」工具参与合并（rows 里带子项字段：工序 / 本次实收…）；
//      其它 kind 同名一律不合 —— 那通常是真两个对象或真重复写入，合起来会把问题藏掉；
//   ③ 合并卡**不做算术**：金额/数量只做「列出 + 末次为准」，避免自己算错。
//
// 🔴 与前端 `web/src/components/chat/BizCard.tsx` 的 `mergeCards` **规则必须一致**
//    （前端那份负责历史消息的渲染期合并）。改这里就要改那里。
//
// 独立成文件是为了**能单独编译、单独单测**：web.ts 一 import 就会拉起整个引擎
// 模块图（含 DB 初始化），没法在脚本里裸跑（实测直接挂死）。
// ──────────────────────────────────────────────────────────────────────────

export interface MergeableCard {
  tool: string;
  data: Record<string, unknown>;
  actions: { label: string; message: string }[];
}

/** 从卡片的 rows（[[k,v],…]）里按 key 取值。 */
export function rowValue(rows: unknown, key: string): string | undefined {
  if (!Array.isArray(rows)) return undefined;
  for (const r of rows) {
    if (Array.isArray(r) && String(r[0] ?? '').trim() === key) {
      return String(r[1] ?? '').trim() || undefined;
    }
  }
  return undefined;
}

/** 报工卡的 badge 随进度变化（报工 50% / 报工 100% / 工序完工）⇒ 归一后才分得进一组。 */
const REPORT_BADGE_RE = /^报工|工序完工/;

/** 合并后「项目数」那一行的措辞。 */
type Rule = {
  /** 分组键；返回 null = 这类卡不参与合并。 */
  key: (c: MergeableCard) => string | null;
  /** 把一组同名同动作的卡合成一张。 */
  merge: (name: string, group: MergeableCard[]) => MergeableCard;
};

/**
 * 子项型的一条通用规则：`itemKey` 标识"这是哪个子项"，`detailKey` 是子项的明细值。
 * 产出 rows = [工序 N 道…, 明细 "喷砂 500/500 · 打字 500/500"]。
 */
function lineItemRule(opts: {
  kind: string;
  itemKey: string;
  detailKey?: string;
  /** 明细那一行的名字，默认「明细」。 */
  detailLabel?: string;
  /** 允许的 badge（不传 = 任意 badge，但 badge 会进分组键）。 */
  badgeTest?: RegExp;
  groupBadge?: boolean;
  countLabel: string;
}): Rule {
  return {
    key: (c) => {
      const kind = typeof c.data?.kind === 'string' ? c.data.kind : '';
      const name = typeof c.data?.name === 'string' ? c.data.name : '';
      if (kind !== opts.kind || !name) return null;
      if (!rowValue(c.data.rows, opts.itemKey)) return null;
      const badge = typeof c.data.badge === 'string' ? c.data.badge : '';
      if (opts.badgeTest && !opts.badgeTest.test(badge)) return null;
      return opts.groupBadge ? `${opts.kind}|${name}|${badge}` : `${opts.kind}|${name}|${opts.itemKey}`;
    },
    merge: (name, group) => {
      const items = group.map((g, i) => {
        const item = rowValue(g.data.rows, opts.itemKey) ?? `项目${i + 1}`;
        const detail = opts.detailKey ? rowValue(g.data.rows, opts.detailKey) : undefined;
        return detail ? `${item} ${detail}` : item;
      });
      const rows: string[][] = [
        [opts.itemKey === '工序' ? '工序' : '项目', `${items.length} ${opts.countLabel}`],
      ];
      if (opts.detailKey) rows.push([opts.detailLabel ?? '明细', items.join(' · ')]);
      return withLastMeta(name, opts.kind, group, rows);
    },
  };
}

/** 工艺路线：工序按「顺序」排，串成 `10 喷砂 → 20 打字 → 30 涂漆包装`。 */
const routingRule: Rule = {
  key: (c) => {
    const kind = typeof c.data?.kind === 'string' ? c.data.kind : '';
    const name = typeof c.data?.name === 'string' ? c.data.name : '';
    if (kind !== 'routing' || !name) return null;
    if (!rowValue(c.data.rows, '工序')) return null;
    const badge = typeof c.data.badge === 'string' ? c.data.badge : '';
    // 加/删/改 是三种不同动作，混成一张会把净结果算错
    return `routing|${name}|${badge}`;
  },
  merge: (name, group) => {
    const steps = group
      .map((g, i) => {
        const seq = Number((rowValue(g.data.rows, '顺序')?.match(/\d+/) ?? [])[0] ?? Number.NaN);
        return {
          op: rowValue(g.data.rows, '工序') ?? `工序${i + 1}`,
          seq: Number.isFinite(seq) ? seq : 10_000 + i,
          uph: rowValue(g.data.rows, '产能') ?? '',
          idx: i,
        };
      })
      .sort((a, b) => a.seq - b.seq || a.idx - b.idx);
    const chain = steps.map((s) => `${s.seq < 10_000 ? `${s.seq} ` : ''}${s.op}`).join(' → ');
    const uphSet = new Set(steps.map((s) => s.uph).filter(Boolean));
    const uphText =
      uphSet.size === 0
        ? '未设工时'
        : uphSet.size === 1
          ? `${[...uphSet][0]}（各道相同）`
          : `${[...uphSet][0]} 等 ${uphSet.size} 种`;
    return withLastMeta(name, 'routing', group, [
      ['工序', `${steps.length} 道`],
      ['工艺', chain || '—'],
      ['产能', uphText],
    ]);
  },
};

/** 收款：同一张发票分多笔收款。**不求和** —— 只列金额、剩余以最后一次为准。 */
const paymentRule: Rule = {
  key: (c) => {
    const kind = typeof c.data?.kind === 'string' ? c.data.kind : '';
    const name = typeof c.data?.name === 'string' ? c.data.name : '';
    if (kind !== 'invoice' || !name) return null;
    return rowValue(c.data.rows, '本次实收') ? `invoice|${name}|pay` : null;
  },
  merge: (name, group) => {
    const amounts = group.map((g) => rowValue(g.data.rows, '本次实收') ?? '—');
    const customer = rowValue(group[0].data.rows, '客户');
    const residual = rowValue(group[group.length - 1].data.rows, '剩余');
    const rows: string[][] = [];
    if (customer) rows.push(['客户', customer]);
    rows.push(['收款', `${amounts.length} 笔`]);
    rows.push(['明细', amounts.join(' · ')]);
    if (residual) rows.push(['剩余', residual]);
    return withLastMeta(name, 'invoice', group, rows);
  },
};

const RULES: Rule[] = [
  routingRule,
  lineItemRule({
    kind: 'mo',
    itemKey: '工序',
    detailKey: '累计',
    detailLabel: '报工明细',
    badgeTest: REPORT_BADGE_RE,
    countLabel: '道已报工',
  }),
  lineItemRule({
    kind: 'mo',
    itemKey: '工序',
    detailKey: '改前→改后',
    detailLabel: '纠正明细',
    badgeTest: /^已纠正|无变化/,
    countLabel: '道已纠正',
  }),
  paymentRule,
];

/**
 * 合成卡的公共部分：**徽章/标题取本期最后一次动作**（用户最关心"我刚做的那次成了没"），
 * 预演卡合并后一律禁「查看详情」（逐项授权不能混成一张）。
 */
function withLastMeta(
  name: string,
  kind: string,
  group: MergeableCard[],
  rows: string[][],
): MergeableCard {
  const last = group[group.length - 1];
  const tone = last.data.badgeTone ?? last.data.tone;
  return {
    tool: last.tool,
    data: {
      kind,
      name,
      ...(typeof last.data.title === 'string' ? { title: last.data.title } : {}),
      badge: typeof last.data.badge === 'string' ? last.data.badge : '已更新',
      badgeTone: tone === 'green' || tone === 'blue' || tone === 'red' ? tone : 'amber',
      rows,
      ...(group.some((g) => g.data.pending === true) ? { noDetail: true } : {}),
    },
    actions: [],
  } as unknown as MergeableCard;
}

export function mergeReceiptCards<T extends MergeableCard>(cards: T[]): T[] {
  if (cards.length < 2) return cards;

  /** 每张卡归属哪个规则、哪个分组键。 */
  const assigned = cards.map((c) => {
    for (const r of RULES) {
      const key = r.key(c as MergeableCard);
      if (key) return { card: c, rule: r, key };
    }
    return { card: c, rule: null as Rule | null, key: null as string | null };
  });

  const groups = new Map<string, { rule: Rule; items: T[] }>();
  for (const a of assigned) {
    if (!a.rule || !a.key) continue;
    const g = groups.get(a.key);
    if (g) g.items.push(a.card);
    else groups.set(a.key, { rule: a.rule, items: [a.card] });
  }
  const mergeable = new Set(
    [...groups.entries()].filter(([, g]) => g.items.length > 1).map(([k]) => k),
  );
  if (mergeable.size === 0) return cards;

  const emitted = new Set<string>();
  const out: T[] = [];
  for (const a of assigned) {
    if (!a.rule || !a.key || !mergeable.has(a.key)) {
      out.push(a.card);
      continue;
    }
    if (emitted.has(a.key)) continue; // 已并入，跳过同组后续卡
    emitted.add(a.key);
    const g = groups.get(a.key)!;
    out.push(g.rule.merge(String(a.card.data.name), g.items) as unknown as T);
  }
  return out;
}
