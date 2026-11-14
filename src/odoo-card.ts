// HC-OWN ──────────────────────────────────────────────────────────────────
// Odoo 写操作 → 对话富卡片（通用、元数据驱动）
//
// 为什么不用「模型 → 卡片」映射表：
//   业务还在长，今天补 mrp.bom，明天上 quality，后天装新模块 —— 映射表永远落后一步，
//   而且每加一个就要求前端同步加 kind。本模块**只读 Odoo 自己的元数据**：
//     · 记录显示名   ← read(display_name)，Odoo 所有模型都有，不依赖 rec_name
//     · 字段中文标签 ← fields_get().string（context.lang=zh_CN，服务端已翻译，零维护）
//     · 哪些字段值得展示 ← 按类型 + 命名惯例打分（状态/往来/产品/数量/金额/日期）
//   ⇒ 新模型装上即可出卡，前后端都不用改。
//
// 🔴 中文标签的前提：Odoo 库必须激活 zh_CN 并载入模块术语。
//    Odoo 19 已经去掉 `res.lang.load_language`，要用
//    `env['ir.module.module']._load_module_terms(installed, ['zh_CN'])`。
//    没载入翻译时 fields_get 会静默回英文 —— 不报错，卡片变成 "Sales Price"。
//
// 卡片形状（🔴 必须扁平，不能有嵌套对象）：
//   引擎侧 biz-card.ts 用 /\{[^{}]*\}/ 从这个 JSON 里抠卡，
//   一旦值里出现花括号，正则就断在那儿 —— 所以所有单元格都要 sanitize()。
//
// 只对**写操作**产卡：读查询没有"凭据"语义，出卡会变成噪音。
// ──────────────────────────────────────────────────────────────────────────
import { odooCallKw, odooDbForTenant } from './services/odoo-client.js';
import { logger } from './logger.js';

/** 自动产卡的 kind。前端 web/src/components/chat/BizCard.tsx 的 CARD_KINDS 必须同步。 */
export const GENERIC_CARD_KIND = 'record';

/** 卡片标签语言。Odoo 侧必须已装该语言，否则静默回英文。 */
const CARD_LANG = 'zh_CN';

interface FieldMeta {
  type?: string;
  string?: string;
  required?: boolean;
  selection?: Array<[string, string]>;
  relation?: string;
}

interface FieldCacheEntry {
  at: number;
  fields: Record<string, FieldMeta>;
}

const FIELD_TTL_MS = 10 * 60 * 1000;
/** db → model → 字段表。多租户下字段可能不同（装的模块不一样），键必须带库名。 */
const fieldCache = new Map<string, Map<string, FieldCacheEntry>>();

function cacheKeyDb(): string {
  try {
    return odooDbForTenant();
  } catch {
    return 'default';
  }
}

async function fieldsOf(model: string): Promise<Record<string, FieldMeta>> {
  const db = cacheKeyDb();
  let byModel = fieldCache.get(db);
  if (!byModel) {
    byModel = new Map();
    fieldCache.set(db, byModel);
  }
  const hit = byModel.get(model);
  if (hit && Date.now() - hit.at < FIELD_TTL_MS) return hit.fields;

  const raw = (await odooCallKw<Record<string, FieldMeta>>(model, 'fields_get', [], {
    attributes: ['string', 'type', 'required', 'selection', 'relation'],
    context: { lang: CARD_LANG },
  })) as Record<string, FieldMeta>;
  if (!raw || typeof raw !== 'object') return {};
  byModel.set(model, { at: Date.now(), fields: raw });
  return raw;
}

/**
 * 单元格清洗。
 * 🔴 花括号会截断引擎侧的卡片正则；换行会把两列表格撑坏；过长会挤掉后面的行。
 */
function sanitize(v: string, max = 48): string {
  const s = v
    .replace(/[{}]/g, '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

function asId(v: unknown): number | null {
  if (typeof v === 'number' && Number.isInteger(v) && v > 0) return v;
  if (typeof v === 'string' && /^\d+$/.test(v)) return Number(v);
  return null;
}

/** 从方法签名/返回值里定位被写的记录 id。 */
function pickRecordId(method: string, args: unknown[], result: unknown): number | null {
  if (method === 'create' || method === 'copy') return asId(result);
  const first = args[0];
  const direct = asId(first);
  if (direct) return direct;
  if (Array.isArray(first)) {
    for (const v of first) {
      const id = asId(v);
      if (id) return id;
    }
  }
  return null;
}

// ── 展示字段打分 ─────────────────────────────────────────────────────────
// 顺序就是优先级：状态 > 往来单位 > 产品 > 编码/来源 > 数量 > 金额 > 日期。
// 这是「通用」的核心 —— 不认具体模型，只认字段语义。
// 🔴 每组取的是**候选**不是最终行：有的候选值是 false（例如 template 型 BOM 的
//    product_id 为空），必须在 read 之后按实际值取舍，否则会出现「选中了空字段、
//    有值的备选反而被挤掉」——BOM 卡当时就少了产品名。

const FIELD_PLAN: Array<{ names: string[]; max: number }> = [
  { names: ['state', 'status'], max: 1 },
  { names: ['partner_id', 'vendor_id', 'customer_id', 'supplier_id', 'user_id'], max: 1 },
  { names: ['product_id', 'product_tmpl_id'], max: 2 },
  { names: ['default_code', 'code', 'origin'], max: 1 },
  {
    names: ['product_qty', 'product_uom_qty', 'quantity', 'qty_done', 'qty_available', 'product_uom_id', 'uom_id'],
    max: 2,
  },
  {
    names: [
      'amount_total', 'amount_untaxed', 'price_total', 'total_amount',
      'balance', 'list_price', 'standard_price', 'price_unit',
    ],
    max: 2,
  },
  {
    names: ['date_order', 'date_done', 'scheduled_date', 'date_planned', 'date_start', 'date'],
    max: 1,
  },
];

const MAX_ROWS = 5;

/** 永远不展示：内部字段或对业务无意义。 */
const NEVER_SHOW = new Set([
  'id', '__last_update', 'create_uid', 'write_uid', 'create_date', 'write_date',
  'display_name', 'access_token', 'website_message_ids',
]);

/** one2many 里噪音很大的一批（消息、附件、活动），绝不当「明细行数」展示。 */
const OM_NOISE = /^(message|activity|attachment|mail|rating|website|access|portal|snapshot)/;

/**
 * 生成有序候选字段。不做最终取舍 —— 取舍在 read 之后按值决定。
 */
function planCandidates(fields: Record<string, FieldMeta>): string[] {
  const picked: string[] = [];
  const seen = new Set<string>();
  for (const plan of FIELD_PLAN) {
    let taken = 0;
    for (const name of plan.names) {
      if (taken >= plan.max) break;
      if (!fields[name] || seen.has(name) || NEVER_SHOW.has(name)) continue;
      picked.push(name);
      seen.add(name);
      taken += 1;
    }
  }
  // 明细行数：订单行 / 投料行这类 one2many 只展示「N 条」，read 返回的是 id 数组，开销小。
  if (!picked.some((n) => fields[n]?.type === 'one2many')) {
    const om = Object.keys(fields).find(
      (n) => fields[n]?.type === 'one2many' && !OM_NOISE.test(n) && !seen.has(n),
    );
    if (om) picked.push(om);
  }
  return picked;
}

const STATE_TONE: Record<string, 'amber' | 'blue' | 'green' | 'red'> = {
  draft: 'amber',
  new: 'amber',
  waiting: 'amber',
  sent: 'blue',
  confirmed: 'blue',
  assigned: 'blue',
  progress: 'blue',
  in_progress: 'blue',
  purchase: 'blue',
  done: 'green',
  sale: 'green',
  posted: 'green',
  paid: 'green',
  closed: 'green',
  cancel: 'red',
};

/** 方法 → 徽章。拿不到 state 时用它，保证「建了」和「确认了」不混为一谈。 */
function badgeOfMethod(method: string): { badge: string; tone: 'amber' | 'blue' | 'green' | 'red' } {
  if (method === 'create') return { badge: '已创建', tone: 'blue' };
  if (method === 'copy') return { badge: '已复制', tone: 'blue' };
  if (method === 'write') return { badge: '已更新', tone: 'blue' };
  if (method === 'toggle_active' || method === 'archive' || method === 'unarchive')
    return { badge: '已归档切换', tone: 'blue' };
  if (/cancel|refuse|reject/.test(method)) return { badge: '已取消', tone: 'red' };
  if (/(validate|done|mark_done|finish|close|post|confirm)/.test(method))
    return { badge: '已执行', tone: 'green' };
  return { badge: '已执行', tone: 'green' };
}

function fmtValue(meta: FieldMeta, val: unknown): string | null {
  if (val === false || val === null || val === undefined || val === '') return null;
  const type = String(meta.type || '');

  if (type === 'selection') {
    const s = String(val);
    const hit = (meta.selection || []).find((p) => Array.isArray(p) && p[0] === s);
    return hit ? String(hit[1]) : s;
  }
  if (type === 'many2one') {
    if (Array.isArray(val) && val.length >= 2) return String(val[1]);
    return null;
  }
  if (type === 'one2many' || type === 'many2many') {
    return Array.isArray(val) ? `${val.length} 条` : null;
  }
  if (type === 'boolean') return val === true ? '是' : '否';
  if (type === 'datetime') return String(val).replace('T', ' ').slice(0, 16);
  if (type === 'date') return String(val).slice(0, 10);
  if (type === 'monetary' || type === 'float' || type === 'integer') {
    const n = typeof val === 'number' ? val : Number(val);
    if (!Number.isFinite(n)) return String(val);
    return n.toLocaleString('zh-CN', { maximumFractionDigits: 2 });
  }
  if (Array.isArray(val)) return `${val.length} 项`;
  if (typeof val === 'object') return null;
  return String(val);
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    p,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error('card timeout')), ms)),
  ]);
}

export interface BuildCardOpts {
  model: string;
  method: string;
  args: unknown[];
  result: unknown;
  /** 模型中文名（调用方从模型目录取）。取不到就用模型名。 */
  label?: string;
}

/**
 * 给一次成功的写操作生成回执卡。任何异常都返回 null ——
 * 🔴 卡片是锦上添花，绝不能因为它失败了就让一次成功的写入报错。
 */
export async function buildWriteCard(opts: BuildCardOpts): Promise<Record<string, unknown> | null> {
  const { model, method, args, result } = opts;
  try {
    const id = pickRecordId(method, args, result);
    if (!id) return null;

    const fields = await withTimeout(fieldsOf(model), 5000);
    const plan = planCandidates(fields);
    /**
     * display_name 是 Odoo 的万能显示名（各模型重写 _compute_display_name），一定存在。
     * 🔴 state/status 必须**先确认模型真的有这个字段**再放进 read 列表 ——
     *    传一个模型没有的字段，Odoo 整条 read 直接 Invalid field 失败，
     *    结果是卡片静默消失（错误被 catch 吞掉，日志里只有一行 warn）。
     */
    const want = [
      ...new Set(['display_name', ...(fields.state ? ['state'] : []), ...(fields.status ? ['status'] : []), ...plan]),
    ];

    const rows = (await withTimeout(
      odooCallKw<Array<Record<string, unknown>>>(model, 'read', [[id]], {
        fields: want,
        context: { lang: CARD_LANG },
      }),
      5000,
    )) as Array<Record<string, unknown>>;
    const rec = Array.isArray(rows) ? rows[0] : undefined;
    if (!rec) return null;

    const display = fmtValue({ type: 'char' }, rec.display_name) || `#${id}`;

    // 「本次修改了哪些字段」—— 写操作里最有信息量的一行，优先占位
    const cells: Array<[string, string]> = [];
    if (method === 'write') {
      const vals = args[1];
      if (vals && typeof vals === 'object' && !Array.isArray(vals)) {
        const keys = Object.keys(vals as Record<string, unknown>).filter(
          (k) => !k.endsWith('_ids') && k !== 'id',
        );
        if (keys.length) {
          const labels = keys.slice(0, 4).map((k) => fields[k]?.string || k);
          cells.push(['本次修改', sanitize(labels.join('、'), 40)]);
        }
      }
    }

    for (const name of plan) {
      if (cells.length >= MAX_ROWS) break;
      const meta = fields[name];
      if (!meta) continue;
      const value = fmtValue(meta, rec[name]);
      if (!value) continue;
      // 「0 条」是纯噪音：每张卡都会挂一个空的关联集合（如 crm.lead 的会议 0 条），
      // 白占一行还挤掉了本该展示的数量/金额。只有真有明细时才展示条数。
      if (
        (meta.type === 'one2many' || meta.type === 'many2many') &&
        Array.isArray(rec[name]) &&
        (rec[name] as unknown[]).length === 0
      ) {
        continue;
      }
      // 与标题重复的行没有信息量（典型：产品卡的「产品模板」就是 display_name 本身）
      if (value === display) continue;
      cells.push([sanitize(String(meta.string || name), 12), sanitize(value)]);
    }

    // 状态优先做徽章：写完之后单据实际处于什么状态，比"调用了哪个方法"更可信
    const stateRaw =
      typeof rec.state === 'string' ? rec.state : typeof rec.status === 'string' ? rec.status : '';
    const stateMeta = fields.state || fields.status;
    let badge = badgeOfMethod(method).badge;
    let tone = badgeOfMethod(method).tone;
    if (stateRaw && stateMeta) {
      const text = fmtValue({ ...stateMeta, type: 'selection' }, stateRaw) || stateRaw;
      badge = text;
      tone = STATE_TONE[stateRaw] || 'blue';
      // 状态已经单独当徽章了，行里就不再重复
      const label = sanitize(String(stateMeta.string || '状态'), 12);
      const idx = cells.findIndex(([k]) => k === label);
      if (idx >= 0) cells.splice(idx, 1);
    }

    const labelCn = opts.label || model;
    return {
      kind: GENERIC_CARD_KIND,
      name: display,
      title: `${labelCn} · ${badge}`,
      badge,
      badgeTone: tone,
      rows: cells.slice(0, MAX_ROWS),
      // 详情面板目前只认 8 类业务单据；通用卡给真实主键但不挂"查看详情"，
      // 免得渲染出一个点了必 404 的假按钮（前端注释里明令禁止这种按钮）。
      noDetail: true,
      ref: `${model}:${id}`,
    };
  } catch (e) {
    logger.warn({ model, method, err: (e as Error).message }, '[odoo-card] 生成卡片失败（不影响写入）');
    return null;
  }
}
