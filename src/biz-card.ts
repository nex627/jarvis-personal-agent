// HC-OWN ──────────────────────────────────────────────────────────────────
// 对话内业务卡片（工具回执即卡片，模型无写卡权）
//
// 链路：
//   工具成功 ⇒ 返回 JSON 的**第一个键**是 card（见 ai-mrp-tools attachCard）
//   ⇒ agent-runner 把结果截断到 400 字符，card 在最前面仍拿得到
//   ⇒ noteToolReceipt() 抠出来存进回执桶
//   ⇒ 定稿时 takeToolReceipts() 消费并清空
//   ⇒ 落进 channel_context.bizCard.cards
//   ⇒ 前端 BizCard 渲染
//
// 🔴 三条结构性保证（这是本设计真正值钱的地方，移植时不能省）：
//   1. **失败不出卡**：工具失败时返回体里根本没有 card 键，物理上出不了卡。
//      「接口报错却回 已建好 ✅」因此不依赖模型自觉（软约束拦不住，结构才拦得住）。
//   2. **预演不冒充成功**：pending:true 自动打标，引擎不当成功凭据。
//   3. **成功守卫**：正文声称"已完成"但无回执 ⇒ 顶部插事实条。
//
// 来源：hc-base/src/web.ts 内联实现，此处抽成独立模块以便维护。
// ──────────────────────────────────────────────────────────────────────────

import { logger } from './logger.js';

/**
 * 业务卡片 kind 白名单 —— **三处必须一起改**：
 *   本文件 / `web/src/components/chat/BizCard.tsx` / `web/src/services/bizDetail.ts`
 * 🔴 引擎对不认识的 kind **静默丢弃**（不报错不告警）。
 *    只改前端 ⇒ 该卡永远不出现，而日志里一个字都没有。
 */
export const BIZ_CARD_KINDS = [
  'sale', 'mo', 'picking', 'product', 'partner', 'bom', 'routing', 'rfq', 'po', 'invoice',
  // 获客链路（2026-11-05）：买家卡是「还没进 CRM 的外部线索」，
  // 线索卡是「已经落成 CRM 记录」。两者图标/用色不同，不能共用 partner。
  'lead', 'buyer',
  // 🔴 2026-11-06：以下 7 种前端早就有、引擎白名单一直缺 —— 等于发过来也被静默丢弃。
  // 与 BizCard.tsx 的 CARD_KINDS 对齐，省得以后又踩「前端改了引擎没改」。
  'quote', 'expense', 'ticket', 'employee', 'leave', 'qcorder', 'qcline',
  // 通用单据卡：Odoo 任意模型的写回执（见 src/odoo-card.ts）。
  // 有了它，新装模块不用再往这张表里加 kind。
  'record',
] as const;

export interface BizCardEntry {
  /** 来源：模型手写的 wh-card 围栏，或工具回执 */
  tool: 'wh-card' | 'receipt';
  data: Record<string, unknown>;
  actions: Array<{ label: string; message: string }>;
}

export interface ReceiptOp {
  tool: string;
  ok: boolean;
  reason?: string;
  /** true = 本轮只做了预演（pending:true），算出计划但没落库。绝不是成功凭据。 */
  pending?: boolean;
}

interface ReceiptBucket {
  cards: BizCardEntry[];
  ops: ReceiptOp[];
  /** 工具真被调用过的次数（含只读查询）。**绝不可**当作成功凭据。 */
  reads: number;
  at: number;
}

const receiptBuckets = new Map<string, ReceiptBucket>();
/** 兜底 TTL：跑飞的 run 不会把卡片漏到下一轮。 */
const RECEIPT_TTL_MS = 15 * 60 * 1000;

/** 卡片围栏：```wh-card ... ``` */
const BIZ_CARD_FENCE_RE = /```wh-card\s*\n([\s\S]*?)```/gi;

/** 解析单个 wh-card JSON 体；缺 kind/rows 视为无效卡。 */
function parseBizCard(body: string): BizCardEntry | null {
  let data: Record<string, unknown>;
  try {
    const parsed = JSON.parse(body.trim()) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    data = parsed as Record<string, unknown>;
  } catch {
    logger.warn({ len: body.length }, '[biz-card] wh-card JSON 解析失败，忽略该卡');
    return null;
  }
  const kind = typeof data.kind === 'string' ? data.kind : null;
  if (!kind || !(BIZ_CARD_KINDS as readonly string[]).includes(kind) || !Array.isArray(data.rows)) {
    logger.warn({ kind: data.kind }, '[biz-card] wh-card 缺 kind/rows 或 kind 非法，忽略');
    return null;
  }
  const rawActions = Array.isArray(data.actions) ? data.actions : [];
  const actions = rawActions
    .map((a) => {
      const o = a as Record<string, unknown>;
      const label = typeof o?.label === 'string' ? o.label : null;
      const message = typeof o?.message === 'string' ? o.message : null;
      return label && message ? { label, message } : null;
    })
    .filter((x): x is { label: string; message: string } => x !== null)
    .slice(0, 3);
  return { tool: 'wh-card', data, actions };
}

/**
 * 从回复正文抽取业务卡片，返回剔除卡片块后的正文。
 * 🔴 围栏**一律剥掉**（不管解析成不成功）—— wh-card 是系统内部标记，
 *    解析失败也绝不当正文给用户看（否则用户会看到一坨裸 markup，还带复制按钮）。
 */
export function extractBizCards(text: string): { text: string; cards: BizCardEntry[] } {
  if (!text || !/wh-card/i.test(text)) return { text, cards: [] };
  const cards: BizCardEntry[] = [];
  const cleaned = text.replace(BIZ_CARD_FENCE_RE, (_m, body: string) => {
    const entry = parseBizCard(String(body));
    if (entry) cards.push(entry);
    else logger.warn({ len: String(body).length }, '[biz-card] 围栏内容无法解析，已丢弃');
    return '';
  });
  const outText = cleaned.replace(/\n{3,}/g, '\n\n').trim();
  if (cards.length > 0) logger.info({ cards: cards.length }, '[biz-card] wh-card 抽取成功');
  return { text: outText, cards };
}

/** 写工具名（其回执才进「本轮是否真做成」的判断，只读查询不算）。 */
const WRITE_TOOL_NAME_RE =
  /^(?:product_create|mrp_create_|mrp_confirm_|mrp_apply_|mrp_advance_|mrp_reserve_|mrp_update_|mrp_report_|mrp_material_requisition|purchase_create_|purchase_confirm_|purchase_amend_|sale_batch_confirm|crm_create_|vision_capture_capacity|qc_create_|qc_record_|qc_done|stock_adjust|stock_transfer|stock_scrap|payment_register|invoice_from_so|partner_create|partner_update)/;

/** 回执桶的键：必须统一剥掉运行时后缀，否则「带 #agent: 的 jid」跟「不带的」对不上会丢卡。 */
export function receiptKey(chatJid: string): string {
  return String(chatJid || '')
    .replace(/#agent:.*$/, '')
    .trim();
}

/**
 * 从 tool_result 展示文本里抠 card / more_cards。
 * 契约上 card 内部**只有扁平的 kind/name/badge/tone/rows**（无嵌套对象），
 * 所以 `\{[^{}]*\}` 就是精确边界 —— 不需要配平括号扫描（那才会被截断搞坏）。
 */
function parseReceiptCards(text: string): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  const push = (s: string) => {
    try {
      const v = JSON.parse(s) as unknown;
      if (v && typeof v === 'object' && !Array.isArray(v)) out.push(v as Record<string, unknown>);
    } catch {
      /* 截断导致的不完整 JSON：丢弃即可，不报错 */
    }
  };
  const one = text.match(/"card"\s*:\s*(\{[^{}]*\})/);
  if (one) push(one[1]);
  const more = text.match(/"more_cards"\s*:\s*(\[\s*\{[^{}]*\}(?:\s*,\s*\{[^{}]*\})*\s*\])/);
  if (more) {
    try {
      const arr = JSON.parse(more[1]) as unknown;
      if (Array.isArray(arr)) {
        for (const v of arr) {
          if (v && typeof v === 'object' && !Array.isArray(v)) out.push(v as Record<string, unknown>);
        }
      }
    } catch {
      /* 截断：丢掉附加卡，主卡仍在 */
    }
  } else if (/"more_cards"/.test(text)) {
    logger.warn(
      { len: text.length },
      '[biz-card] more_cards 不完整（大概率被 400 字符截断）——附卡已丢失，主卡正常',
    );
  }
  return out;
}

/** 回执卡 → BizCardEntry（形状与模型直给的卡一致，前端同一套渲染）。 */
function receiptToEntry(raw: Record<string, unknown>): BizCardEntry | null {
  const kind = typeof raw.kind === 'string' ? raw.kind : null;
  if (!kind || !(BIZ_CARD_KINDS as readonly string[]).includes(kind)) return null;
  const name =
    typeof raw.name === 'string' || typeof raw.name === 'number' ? String(raw.name) : null;
  if (!name) return null;
  const tone = raw.tone ?? raw.badgeTone;
  const rows = Array.isArray(raw.rows)
    ? (raw.rows as unknown[]).filter((r): r is unknown[] => Array.isArray(r) && r.length >= 2)
    : [];
  return {
    tool: 'receipt',
    data: {
      kind,
      name,
      title: typeof raw.title === 'string' ? raw.title : undefined,
      badge: typeof raw.badge === 'string' ? raw.badge : '已创建',
      badgeTone: tone === 'green' || tone === 'blue' || tone === 'red' ? tone : 'amber',
      rows,
      // 批量/汇总卡没有单一单据可查 ⇒ 前端不渲染「查看详情」
      ...(raw.noDetail === true ? { noDetail: true } : {}),
      // 预演卡：虚线 + ⏳待确认，且不提供查看详情（单据还不存在）
      ...(raw.pending === true ? { pending: true } : {}),
      // 机器读主键：海关买家卡的 profile_id / 线索卡的 CRM id。
      // 🔴 不能靠 name 查详情 —— 买家唯一键是 (名称, 国家)，同名不同国会串。
      ...(typeof raw.ref === 'string' && raw.ref ? { ref: raw.ref } : {}),
    },
    actions: [],
  };
}

/** 从失败返回里抽一句给用户看的原因。 */
function pickReceiptReason(text: string): string | undefined {
  const err = text.match(/"error"\s*:\s*"((?:[^"\\]|\\.){1,160})"/);
  if (err) return err[1].replace(/\\n/g, ' ').replace(/\\"/g, '"').slice(0, 160);
  const code = text.match(/"code"\s*:\s*"([a-z_]+)"/);
  return code ? code[1] : undefined;
}

/** 记录一次工具回执：写工具进 ops，任何工具都计入 reads 通道。 */
export function noteToolReceipt(
  chatJid: string,
  toolName: string | undefined,
  resultText: string | undefined,
): void {
  if (!resultText) return;
  const tool = toolName ?? '';
  const cards = parseReceiptCards(resultText);

  /**
   * 🔴 工具名判据**不能单独用**：agent-runner 的 `tool_result` 事件可能不带 toolName。
   * 兜底判据用 `card` 键本身 —— 它是本系统私有契约，工具成功才有、失败根本没有。
   */
  /**
   * 通用网关 platform_api 不在写工具名白名单里：它的写是 POST/PATCH 到业务端点，
   * 回执顶层带 write:true（见 platform-api.ts）。不认这个标记的话，明明通过网关
   * 真完成了入库/建单，成功守卫仍会插「本轮只做了只读查询」的错误事实条。
   * 预演（mode=preview / pending）不打 write 标记，守卫照常拦「空口说完成」。
   */
  const isWriteReceipt =
    WRITE_TOOL_NAME_RE.test(tool) ||
    cards.length > 0 ||
    /"write"\s*:\s*true/.test(resultText) ||
    /**
     * 兜底判据（2026-11-06 实测）：容器侧会把网关返回**重新拼装**成
     * 「调用成功：POST /api/erp/products → HTTP 201」，一旦它漏透传 write 标记，
     * 这里就再也看不到 JSON 字段。而「网关 + 写方法 + 2xx」这段文本本身
     * 已经足以证明本轮真落库了 —— 用它兜底，避免回复被插上
     * 「本轮只做了只读查询」的错误事实条。
     */
    /调用成功：(?:POST|PUT|PATCH)\b[^\n]*HTTP 2\d\d/.test(resultText);
  const key = receiptKey(chatJid);
  const now = Date.now();

  let bucket = receiptBuckets.get(key);
  if (!bucket) {
    bucket = { cards: [], ops: [], reads: 0, at: now };
    receiptBuckets.set(key, bucket);
  }
  bucket.at = now;
  bucket.reads += 1;

  if (isWriteReceipt) {
    const ok = !/"ok"\s*:\s*false/.test(resultText) && !/"error"\s*:/.test(resultText);
    if (ok) {
      for (const raw of cards) {
        const entry = receiptToEntry(raw);
        if (entry) bucket.cards.push(entry);
      }
    }
    bucket.ops.push({
      tool: tool || (cards.length ? 'card-tool' : 'unknown'),
      ok,
      ...(ok ? {} : { reason: pickReceiptReason(resultText) }),
      ...(/"pending"\s*:\s*true/.test(resultText) ? { pending: true } : {}),
    });
  }

  // 惰性清理过期桶
  for (const [k, v] of receiptBuckets) {
    if (now - v.at > RECEIPT_TTL_MS) receiptBuckets.delete(k);
  }
}

/** 消费式取走：取完即清空，绝不返回上一轮残留。 */
export function takeToolReceipts(chatJid: string): {
  cards: BizCardEntry[];
  ops: ReceiptOp[];
  reads: number;
} {
  const key = receiptKey(chatJid);
  const bucket = receiptBuckets.get(key);
  if (!bucket) return { cards: [], ops: [], reads: 0 };
  receiptBuckets.delete(key);
  if (Date.now() - bucket.at > RECEIPT_TTL_MS) return { cards: [], ops: [], reads: 0 };
  return { cards: bucket.cards, ops: bucket.ops, reads: bucket.reads };
}

/**
 * 成功守卫：正文声称"已做好"但本轮没有成功回执 ⇒ 顶部插事实条。
 * 🔴 这是拦「模型空口说完成」的最后一道闸。只读查询不算成功凭据。
 */
export function applySuccessGuard(text: string, ops: ReceiptOp[], reads = 0): string {
  if (!text) return text;
  /**
   * 识别「声称已完成」——只认**写入类**完成，不认分析类完成。
   *
   * 踩过的坑（2026-11-04 实测）：原正则含单独的「完成」，于是
   *   "核料完成…齐套率 0%" → 被当成"空口说完成"，插了事实条。
   * 但核料本就是只读任务，它说"完成"是实话。误报会消耗信任。
   *
   * 现在的判据：
   *   ① 明确的写入动词（建好/确认/入库/发货/完工…）
   *   ② 或「单据名词 + 完成」紧邻出现（"3 张工单全部完成"）
   *   —— 只写「完成」而前面没有单据名（"核料完成""盘点完成"）一律不算。
   */
  const WRITE_CLAIM_RE = new RegExp(
    [
      '已(?:经)?(?:全部|都|均)?(?:建好|创建|下单|确认|入库|出库|发货|完工|投产|开工|生成|提交|更新|修改|删除|过账|开票|收款|办妥|搞定|处理完毕)',
      '(?:全部|全都)(?:确认|入库|出库|发货|完工|投产|搞定)',
    ].join('|'),
  );
  const DOC_DONE_RE = new RegExp(
    '(?:工单|采购单|订单|入库单|出库单|调拨单|发票|单据|报价单|询价单)' +
      '[^。；\n]{0,10}?(?:已)?(?:全部|都|均)?完成',
  );
  /**
   * 否定语境豁免（2026-11-06 对话验收实测）。
   *
   * 🔴 踩到的原话：「；没有「已完工但待入库」的单据」——这是在描述**系统里没有这类单据**，
   *    语义与「本轮已完工」正相反，旧逻辑却把里面的「已完工」当成写入声称，
   *    给一段纯只读的生产进度汇报顶上插了「本轮只做了只读查询」。
   *    用户看到的是：AI 先把生产情况汇报清楚，然后自己被质疑"没做过"。
   *
   * 判据：命中位置往前 8 个字符内出现 没有/无/未/不存在/尚无（允许一个引号），即视为否定。
   */
  const NEGATED_BEFORE_RE = /(?:没有|尚无|不存在|未|无)[「"“']?$/;
  const hasUnnegatedClaim = (re: RegExp): boolean => {
    const scan = new RegExp(re.source, 'g');
    let m: RegExpExecArray | null;
    while ((m = scan.exec(text))) {
      const before = text.slice(Math.max(0, m.index - 8), m.index);
      if (NEGATED_BEFORE_RE.test(before)) continue;
      return true;
    }
    return false;
  };
  if (!hasUnnegatedClaim(WRITE_CLAIM_RE) && !hasUnnegatedClaim(DOC_DONE_RE)) return text;

  /**
   * 对账/汇总轮豁免。
   *
   * 🔴 实测踩到（2026-11-04 第二次验收）：最后一轮让模型「给我对账」，它列了
   *    「工单 3 张全部完工 done / 入库单 5 张全部已收齐」，这些是**引用系统当前状态**，
   *    不是声称本轮做了写入 —— 但守卫照样插了「本轮只做了只读查询…不是系统事实」，
   *    读起来像在质疑它自己刚给的对账数字。
   *
   * 判据：文本是汇总形态（含 对账/汇总/核验/账面/期末库存），**且本轮没有失败的工具调用**。
   *       只要有一个失败，仍然照插 —— 失败必须说出来。
   */
  const RECON_RE = /对账|汇总|核验|账面|期末库存/;
  const anyFailed = ops.some((o) => !o.ok);
  if (RECON_RE.test(text) && !anyFailed) return text;

  /**
   * 状态/进度汇报豁免（2026-11-06 对话验收实测）。
   *
   * 🔴 踩到的原话：「真正处于「生产中」的只有 1 张…说明**已经开工**、但还没有实际完工入库」。
   *    「已经开工」是**描述单据当前状态**，不是声称本轮开了工，但正则照命中，
   *    于是给一份纯只读的生产进度汇报顶上插了「本轮只做了只读查询」。
   *
   * 判据：文本同时具备
   *   ① 汇报语境词（进度/状态/预警/逾期/排产/在产/待生产/未完成）
   *   ② 至少一处「数字 + 量词」（3 张 / 2 条 / 1 笔）—— 说明在统计既有单据
   * 且本轮没有失败的工具调用。两个条件必须同时成立，避免把「我已确认这 3 张订单」
   * 这类真正的写入声称放过去（它没有汇报语境词）。
   */
  const STATUS_REPORT_RE = /进度|状态|预警|逾期|排产|在产|待生产|未完成/;
  const COUNT_RE = /\d+\s*(?:张|单|条|笔|件)/;
  if (STATUS_REPORT_RE.test(text) && COUNT_RE.test(text) && !anyFailed) return text;

  const success = ops.filter((o) => o.ok && !o.pending).length;
  if (success > 0) return text;

  const pendingOnly = ops.length > 0 && ops.every((o) => o.pending);
  let bar: string;
  if (pendingOnly) {
    bar = '> ⏳ 本轮只做了**预演**，没有任何单据落库 —— 确认后再执行。';
  } else if (ops.length > 0) {
    const failed = ops.filter((o) => !o.ok);
    bar =
      `> ⚠️ **本轮没有成功的写入**：${failed.map((o) => o.tool).join('、')} 返回失败` +
      (failed[0]?.reason ? `（${failed[0].reason}）` : '') +
      '。上面的"已完成"不是系统事实。';
  } else if (reads > 0) {
    bar = '> ⚠️ 本轮只做了**只读查询**，没有发生任何写入。上面的"已完成"不是系统事实。';
  } else {
    bar = '> ⚠️ 本轮**没有调用任何工具**。上面的"已完成"不是系统事实，请要求重新执行。';
  }
  return `${bar}\n\n${text}`;
}
