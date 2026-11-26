// HC-OWN ──────────────────────────────────────────────────────────────────
// 本平台新增文件。需求: CRM-ODOO-01
// 用途: CRM 领域服务层——所有客户读写经此落到 Odoo（res_partner + crm_lead 1:1）。
//   business.ts / business-crm.ts 的路由层只调这里的函数，不再碰 SQL。
//
// ★ 2026-10-28 重构：**客户以 Odoo 为唯一主键**
//   删掉了 `crm_odoo_map`（引擎 uuid ↔ odoo id 的记录级映射）。
//   原设计理由是「前端 URL 的客户 id 由引擎生成，保持 URL/收藏/深链稳定」，
//   但 Odoo 的 `crm_lead.id` 本就是自增稳定主键，uuid 只是额外一层；
//   且智能体/外部集成直接写 Odoo 时必然漏登记 ⇒ 那些记录永远"未分配"、
//   详情接口返回「客户不存在」。本地实测该表 0 行 = 从未生效。
//
//   现在的 id 形如 `odo:<lead_id>`，前端全程可用；引擎侧只保留两张表：
//     crm_ext(lead_id, data)               ← Odoo 没有的制造业字段
//     crm_user_map(hc_user_id, odoo_uid)   ← 人员翻译（见 crm-user-map.ts）
//   **两张都不是客户表**，客户数据 100% 在 Odoo。
// ──────────────────────────────────────────────────────────────────────────
import { getDb } from '../db.js';
import { odooCallKw } from './odoo-client.js';
import {
  partnerValues,
  leadValues,
  ODOO_LOST_STAGE_NAME,
} from './crm-odoo-map.js';
import {
  ensureCrmUserMapSchema,
  hcUserIdOf,
  odooToHcMap,
  odooUidOf,
} from './crm-user-map.js';
import { normalizeLifecycleStage } from './business/rules.js';
import { logger } from '../logger.js';

const m2oId = (v: unknown): number | null => (Array.isArray(v) ? (v[0] as number) : null);
/**
 * Odoo 的空值 → 空字符串。
 *
 * 🔴 Odoo 对空 char/text/m2o 返回的是**布尔 false**，不是 ''/null。
 *    直接 `String(v)` 会得到字面量 "false" —— 界面上就显示成一串 "false"
 *    （实测客户卡片的 联系方式/区域/核心需求 全变成 "false"）。
 *    这是最容易漏的一类映射错误：不报错、类型也对，只是内容荒谬。
 */
const s = (v: unknown): string => {
  if (v == null || v === false) return '';
  if (v === true) return '';
  return String(v);
};

/** 前端客户 id 规则：`odo:<crm_lead.id>`。唯一来源，前后端都按这个解析。 */
export function customerIdOf(leadId: number): string {
  return `odo:${leadId}`;
}

/** 解析前端客户 id → Odoo lead_id。非法返回 null。 */
export function leadIdOf(customerId: string): number | null {
  const m = /^odo:(\d+)$/.exec(String(customerId || '').trim());
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

// ── Odoo 阶段表（唯一阶段来源）───────────────────────────────────────────
/**
 * Odoo 的 `crm.stage` 阶段清单。
 *
 * 🔴 2026-11-05：**阶段一律以 Odoo 为准**，引擎不再自造阶段名。
 *    原来 `assemble()` 里 `stage = ext.lifecycle_stage || '线索'` —— 完全忽略
 *    `stage_id`，后果是在 Odoo 看板把卡片从「新建」拖到「已评估」，
 *    本平台页面仍显示「线索」，两边永远不同步。
 *
 *    现在按 Odoo 的 `sequence` 顺序派生引擎阶段（第 1 档=线索、第 2 档=意向、
 *    其余未成交=方案），`is_won` 的算成交。同时把 Odoo 真实阶段名
 *    `odoo_stage_name` 一并返回给前端展示 —— 页面直接显示「新建/已评估/提案/赢得」，
 *    与 Odoo 看板逐字一致。
 *
 *    缓存 5 分钟：阶段表几乎不变，但用户改了阶段名/加了新阶段能在 5 分钟内生效，
 *    不至于每次列表都多打一次 Odoo。
 */
export interface OdooStageInfo {
  id: number;
  /** Odoo 里的原始阶段名（用于与 `crm.lead.stage_id` 对应、做筛选匹配） */
  name: string;
  /** 展示用中文名。Odoo 库里是中文就用库里的；是英文标准名就翻译成中文 */
  label: string;
  sequence: number;
  isWon: boolean;
  fold: boolean;
}

/**
 * Odoo 标准阶段的英文名 → 中文（兜底）。
 *
 * 正常情况用不到：线上 `erp_waimao` 已把阶段名改成业务话术（初步接触…成交签约），
 * 库本身是中文。这里只为「刚装的 Odoo 默认库」兜底，避免开发库上出现英文阶段名。
 */
const STAGE_LABEL_ZH: Record<string, string> = {
  New: '初步接触',
  Qualified: '需求确认',
  Proposition: '方案报价',
  Won: '成交签约',
};
export function localizeStageName(name: string): string {
  const raw = String(name || '').trim();
  if (!raw) return '';
  return STAGE_LABEL_ZH[raw] ?? raw;
}

let stageCache: { at: number; list: OdooStageInfo[] } | null = null;
const STAGE_TTL_MS = 5 * 60_000;

/** Odoo 阶段表（失败时降级为内置 4 档，避免整个列表 502）。 */
export async function listOdooStages(): Promise<OdooStageInfo[]> {
  const now = Date.now();
  if (stageCache && now - stageCache.at < STAGE_TTL_MS) return stageCache.list;
  try {
    // 🔴 不传 `context: {lang:'zh_CN'}`：没装中文包的库会直接报
    //    `Invalid language code: zh_CN`（实测本地 demo 库），整个阶段表读取失败。
    //    线上库的阶段名本来就是中文（已改造成业务话术），直接用库里的值即可；
    //    英文默认库由 localizeStageName 兜底翻译。
    const rows = (await odooCallKw('crm.stage', 'search_read', [[]], {
      fields: ['id', 'name', 'sequence', 'is_won', 'fold'],
      order: 'sequence asc, id asc',
    })) as Array<Record<string, unknown>>;
    const list = rows.map((r) => {
      const name = s(r.name);
      return {
        id: Number(r.id),
        name,
        label: localizeStageName(name),
        sequence: typeof r.sequence === 'number' ? r.sequence : 0,
        isWon: r.is_won === true,
        fold: r.fold === true,
      };
    });
    if (list.length) {
      stageCache = { at: now, list };
      return list;
    }
  } catch (err) {
    logger.warn({ err }, '[crm-odoo] 读取 Odoo 阶段表失败，降级用内置阶段');
  }
  return FALLBACK_STAGES;
}

/**
 * Odoo 阶段表读取失败时的降级值。
 *
 * 🔴 2026-11-05：线上 `crm.stage` 已改造成业务话术 5 档（见 docs/23），
 *    降级值必须与线上一致，否则 Odoo 短暂抖动时页面会退回到 Odoo 默认阶段名，
 *    用户会看到阶段突然「变了」。
 */
const FALLBACK_STAGES: OdooStageInfo[] = [
  { id: 1, name: '初步接触', label: '初步接触', sequence: 1, isWon: false, fold: false },
  { id: 2, name: '需求确认', label: '需求确认', sequence: 2, isWon: false, fold: false },
  { id: 3, name: '方案报价', label: '方案报价', sequence: 3, isWon: false, fold: false },
  { id: 7, name: '商务谈判', label: '商务谈判', sequence: 4, isWon: false, fold: false },
  { id: 4, name: '成交签约', label: '成交签约', sequence: 5, isWon: true, fold: false },
];

/**
 * Odoo 阶段 → 引擎生命周期阶段（**只处理未成交**）。
 *
 * 🔴 2026-11-05：线上阶段已改成业务话术 5 档，与引擎的 7 档生命周期是**两套模型**：
 *    Odoo 阶段回答「跟到哪一步」（业务人员认的话术），
 *    引擎生命周期回答「客户状态」（线索→已开发→意向→方案→洽谈→落地→续约）。
 *
 *    这里按 Odoo 阶段顺序**按比例**落到引擎档位，只保证单调不倒退：
 *      初步接触 → 线索
 *      需求确认 → 意向
 *      方案报价 / 商务谈判 → 方案
 *      成交签约 → 落地（is_won，由调用方处理）
 *
 *    引擎生命周期只用于「逾期预警 / 加权金额」这类内部计算，不再作为界面文案。
 */
export function openStageOf(stageId: number | null, stages: OdooStageInfo[]): string {
  const open = stages
    .filter((x) => !x.isWon)
    .sort((a, b) => a.sequence - b.sequence || a.id - b.id);
  if (stageId === null) return '线索';
  const idx = open.findIndex((x) => x.id === stageId);
  if (idx <= 0) return '线索';
  if (idx === 1) return '意向';
  return '方案';
}

/**
 * 把「阶段 id 或阶段名」解析成 Odoo `crm.stage.id`。
 *
 * 解析不到返回 `null`（调用方决定回落还是报错）。**不做模糊匹配** ——
 * 阶段是写操作，猜错比失败更糟。
 *
 * 同时按 `name`（Odoo 原始名）和 `label`（本地化名）匹配：
 * 中英两层内容可能不同（`translate=True`），两个都要认。
 */
export async function resolveOdooStageId(
  input: string | number,
): Promise<number | null> {
  const stages = await listOdooStages();
  if (typeof input === 'number' && Number.isFinite(input)) {
    return stages.some((s) => s.id === input) ? input : null;
  }
  const raw = String(input ?? '').trim();
  if (!raw) return null;
  // 纯数字字符串也当 id 处理（前端有时把 id 序列化成字符串）
  if (/^\d+$/.test(raw)) {
    const n = Number(raw);
    return stages.some((s) => s.id === n) ? n : null;
  }
  const hit =
    stages.find((s) => s.name === raw) || stages.find((s) => s.label === raw);
  return hit ? hit.id : null;
}

/**
 * 阶段语义别名词表：把「人话」映射到阶段表里的某一档。
 *
 * 🔴 2026-11-06 事故驱动：智能体收到「帮我录入成交客户」时，会传
 *    `stage: '成交'`（或「已成交」「成交客户」）。而 Odoo 阶段表里叫
 *    **「成交签约」**，`resolveOdooStageId` 精确匹配失败 → `engineStageToOdoo('成交')`
 *    走 `default` → **静默写成 stage_id=1（初步接触）**，接口还返回 201。
 *    用户看到的就是「说好了成交，列表里却是初步接触、成交签约栏里没有」。
 *
 *    这类词永远不可能穷举（AI 每次措辞都不同），所以这里按**语义**兜底：
 *    命中关键词后，按「阶段表里的第几档」动态取 id，不写死 id，
 *    换库/改阶段名/加阶段都不影响。
 *
 * ⚠️ 顺序敏感：先判成交与流失（强语义），再判中间档。
 */
const STAGE_ALIAS: Array<{
  re: RegExp;
  slot: 'first' | 'second' | 'third' | 'penult' | 'won' | 'lost';
}> = [
  { re: /成交|签约|已签|签单|下单|落地|续约|won|closed.?won|赢单/i, slot: 'won' },
  { re: /流失|丢失|丢单|搁置|作废|放弃|lost/i, slot: 'lost' },
  { re: /谈判|议价|洽淡|洽谈|negotiat/i, slot: 'penult' },
  { re: /报价|方案|提案|proposal|proposit/i, slot: 'third' },
  { re: /需求|意向|评估|确认|qualif|intent/i, slot: 'second' },
  { re: /初步|接触|新建|线索|开发|商机|new|lead|prospect/i, slot: 'first' },
];

/**
 * 宽松阶段解析：精确匹配优先，失败再按语义别名 + 阶段档位兜底。
 *
 * 返回 `{ stageId, isWon, lost }`；`lost=true` 时 stageId 取第一档
 * （Odoo 的「流失」是用 `active=false` + 流失原因表达，不是一个独立 stage）。
 * 完全认不出返回 `null` —— 调用方应当**报错**，不要再静默落到第一档。
 */
export async function resolveStageLoose(
  input: string | number,
): Promise<{ stageId: number; isWon: boolean; lost?: boolean } | null> {
  const stages = await listOdooStages();
  if (!stages.length) return null;

  const exact = await resolveOdooStageId(input);
  if (exact !== null) {
    const info = stages.find((x) => x.id === exact);
    return { stageId: exact, isWon: info?.isWon === true };
  }

  const raw = String(input ?? '').trim();
  if (!raw) return null;

  const open = stages
    .filter((x) => !x.isWon)
    .sort((a, b) => a.sequence - b.sequence || a.id - b.id);
  const won = stages.find((x) => x.isWon) ?? null;

  for (const a of STAGE_ALIAS) {
    if (!a.re.test(raw)) continue;
    if (a.slot === 'won') return won ? { stageId: won.id, isWon: true } : null;
    if (a.slot === 'lost') {
      const first = open[0] ?? stages[0];
      return { stageId: first.id, isWon: false, lost: true };
    }
    const pick =
      a.slot === 'first'
        ? open[0]
        : a.slot === 'second'
          ? open[1]
          : a.slot === 'third'
            ? open[2]
            : open[open.length - 1];
    if (pick) return { stageId: pick.id, isWon: false };
  }
  return null;
}

/** 认不出阶段时统一用这句话报错（把可用阶段直接给模型/用户，便于自我纠正）。 */
export async function unknownStageError(raw: string): Promise<string> {
  const stages = await listOdooStages();
  return `未知阶段「${raw}」。可用阶段：${stages.map((x) => x.label).join(' / ')}`;
}

/**
 * 直接改阶段（页面拖拽 / 详情抽屉 / 智能体都走这里）。
 *
 * 与 `updateCustomer({stage})` 的区别：这个函数**只改阶段**，语义单一、失败会报错，
 * 不会被「优先级」之类的隐式规则绕过去。改完返回新阶段信息，便于前端回显。
 */
export async function setCustomerStage(
  customerId: string,
  stageInput: string | number,
): Promise<{ stage_id: number; stage_name: string; is_won: boolean }> {
  ensureCrmSchema();
  const leadId = leadIdOf(customerId);
  if (leadId === null) throw new Error(`客户 id 非法: ${customerId}`);
  // 和创建/编辑同源解析（精确 → 语义别名 → 报错），避免三条路径三种口径
  const hit = await resolveStageLoose(stageInput);
  if (!hit) throw new Error(await unknownStageError(String(stageInput)));
  const stageId = hit.stageId;
  const stages = await listOdooStages();
  const info = stages.find((s) => s.id === stageId)!;
  const vals: Record<string, unknown> = { stage_id: stageId };
  if (info.isWon) {
    vals.active = true;
    vals.probability = 100;
  } else if (hit.lost) {
    vals.active = false;
    vals.probability = 0;
  } else {
    vals.active = true;
  }
  await odooCallKw('crm.lead', 'write', [[leadId], vals]);
  // 阶段历史：引擎侧留痕（Odoo 自己也有 stage 变更记录，但跨系统不便查）
  try {
    extSet(leadId, {
      // 🔴 这里必须写**引擎生命周期枚举**（线索/已开发/意向/方案/洽谈/落地/续约），
      //    早期版本写的是 `info.label`（「初步接触」这类 Odoo 阶段名），
      //    会把非法值灌进 crm_ext —— 详情页就渲染成「业务阶段：初步接触」。
      lifecycle_stage: hit.isWon ? '落地' : hit.lost ? '搁置流失' : lifecycleForStage(stageId, stages),
    });
  } catch {
    /* ext 写失败不影响主流程 */
  }
  return { stage_id: stageId, stage_name: info.label, is_won: info.isWon };
}

/**
 * Odoo 阶段 → 引擎生命周期（按阶段表里的序号动态映射，不写死 id）。
 * 5 档时：初步接触→线索 / 需求确认→意向 / 方案报价→方案 / 商务谈判→洽谈 / 成交签约→落地。
 */
export function lifecycleForStage(stageId: number, stages: OdooStageInfo[]): string {
  const open = stages
    .filter((x) => !x.isWon)
    .sort((a, b) => a.sequence - b.sequence || a.id - b.id);
  const idx = open.findIndex((x) => x.id === stageId);
  if (idx <= 0) return '线索';
  if (idx === 1) return '意向';
  if (idx === 2) return '方案';
  return '洽谈';
}

// ── 引擎侧表：扩展字段 + 人员翻译 ───────────────────────────────────────
// 🔴 实测结论（2026-10-24）：Odoo 19 的 lead_properties **写入任意 key 都落库，
// 但 read API 只返回「已定义」的 key，而属性定义机制黑盒（无公开注册 API）**——
// 不可作为引擎扩展字段的可靠存储。因此：
//   主体字段（名称/电话/阶段/预算/需求…）→ Odoo res_partner + crm_lead
//   制造业扩展字段（行业/公司类型/生命周期/标签/360°档案…）→ 引擎侧 crm_ext
export function ensureCrmSchema(): void {
  const db = getDb();
  ensureCrmUserMapSchema();

  // crm_ext 主键迁移：customer_id(TEXT，含引擎 uuid) → lead_id(INTEGER)
  const cols = db
    .prepare('PRAGMA table_info(crm_ext)')
    .all()
    .map((c: { name?: unknown }) => s(c.name));
  if (cols.length > 0 && cols.includes('customer_id') && !cols.includes('lead_id')) {
    const legacy = db
      .prepare('SELECT customer_id, data, updated_at FROM crm_ext')
      .all() as Array<{ customer_id: string; data: string; updated_at: string }>;
    db.exec('DROP TABLE crm_ext');
    db.exec(`
      CREATE TABLE IF NOT EXISTS crm_ext (
        lead_id INTEGER PRIMARY KEY,
        data TEXT NOT NULL DEFAULT '{}',
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `);
    // 旧 id 只可能是 `odo:<n>`（前端实际形态）或旧 map 里的 uuid
    let moved = 0;
    let lost = 0;
    for (const r of legacy) {
      const direct = leadIdOf(r.customer_id);
      let leadId = direct;
      if (!leadId) {
        // 老 uuid 尝试从已废弃的 map 表翻译（该表若还在）
        try {
          const hit = db
            .prepare('SELECT lead_id FROM crm_odoo_map WHERE customer_id = ?')
            .get(r.customer_id) as { lead_id: number } | undefined;
          leadId = hit?.lead_id ?? null;
        } catch {
          leadId = null;
        }
      }
      if (leadId) {
        db.prepare(
          `INSERT INTO crm_ext (lead_id, data, updated_at) VALUES (?, ?, ?)
           ON CONFLICT(lead_id) DO UPDATE SET data = excluded.data`,
        ).run(leadId, r.data, r.updated_at);
        moved++;
      } else {
        lost++;
      }
    }
    logger.info({ moved, lost }, '[crm] crm_ext 已迁移到 lead_id 主键');
    if (lost > 0) {
      logger.warn({ lost }, '[crm] crm_ext 有无法翻译的旧 uuid 行已丢弃（原表为 0 行时不会发生）');
    }
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS crm_ext (
      lead_id INTEGER PRIMARY KEY,            -- Odoo crm_lead.id
      data TEXT NOT NULL DEFAULT '{}',        -- JSON：industry/company_type/lifecycle_stage/tags/360°…
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
}

/** @deprecated 旧名，保留以免外部脚本引用断掉。新代码用 ensureCrmSchema。 */
export const ensureCrmOdooMapSchema = ensureCrmSchema;

function extGet(leadId: number): Record<string, unknown> {
  const row = getDb().prepare('SELECT data FROM crm_ext WHERE lead_id = ?').get(leadId) as
    | { data: string }
    | undefined;
  try {
    return row ? (JSON.parse(row.data) as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** 供路由层读 360° 等 ext 字段（按前端客户 id）。 */
export function extOfCustomer(customerId: string): Record<string, unknown> {
  const id = leadIdOf(customerId);
  return id === null ? {} : extGet(id);
}

/** 供路由层写 ext 字段（读改写，保历史键不丢）。 */
export function patchExtOfCustomer(customerId: string, patch: Record<string, unknown>): void {
  const id = leadIdOf(customerId);
  if (id === null) return;
  extSet(id, patch);
}

function extSet(leadId: number, patch: Record<string, unknown>): void {
  const merged = { ...extGet(leadId), ...patch };
  getDb()
    .prepare(
      `INSERT INTO crm_ext (lead_id, data, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(lead_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`,
    )
    .run(leadId, JSON.stringify(merged), new Date().toISOString());
}

export interface OdooCustomer {
  id: string; // `odo:<lead_id>`
  owner_user_id: string;
  /**
   * Odoo 原始负责人 uid（`crm.lead.user_id`）。
   * 🔴 2026-11-05：公海/私海的判定**只能用它**，不能用 `owner_user_id`。
   *    `owner_user_id` 是经 `crm_user_map` 翻译后的引擎用户 id，映射缺失时为空串；
   *    拿它判公海，会把「Odoo 里明明有负责人、只是引擎认不出是谁」错判成公海
   *    （实测 waimao_api 名下 5 条被误判，页面显示公海 5，而 Odoo 侧公海是 0）。
   */
  odoo_user_id: number | null;
  /** 有 Odoo 负责人，但 `crm_user_map` 里没有这个 uid ⇒ 引擎认不出是谁（归属不明）。 */
  owner_unmapped: boolean;
  /** Odoo 真实阶段名（新建 / 已评估 / 提案 / 赢得），随 Odoo 阶段表变动 */
  odoo_stage_name: string;
  /** 阶段中文展示名（英文标准名已本地化；自建阶段原样） */
  odoo_stage_label: string;
  odoo_stage_id: number | null;
  odoo_stage_sequence: number;
  /** 该阶段在 Odoo 里是否算「成交」（`crm.stage.is_won`） */
  odoo_is_won: boolean;
  partner_id: number;
  lead_id: number;
  /** 标题 = Odoo `crm_lead.name`（商机/线索主题），与 Odoo 看板卡片一致 */
  name: string;
  /** 公司名（res.partner.name，仅 is_company 时有值），前端作副标题 */
  company_name: string;
  stage: string;
  intent_product: string;
  budget_estimate: string;
  key_requirements: string;
  contact_name: string;
  contact_title: string;
  contact_phone: string;
  /**
   * 客户邮箱（`res.partner.email` 优先，回落 `crm.lead.email_from`）。
   * 🔴 2026-11-09 新增。原样保留 Odoo 里的整串（可能是多邮箱拼接，
   *    分隔符有 `;` `；` `,` ` / ` 多种），**不做规范化**。
   *    发信时用 `firstEmail()` 取第一个有效地址；界面展示原串。
   */
  email: string;
  region: string;
  industry: string;
  company_type: string;
  source: string;
  business_profile: string;
  risk_notes_360: string;
  competitor_info: string;
  intent_level: string;
  tags: string[];
  next_follow_up_at: string | null;
  expected_revenue: number;
  probability: number;
  active: boolean;
  created_at: string;
  updated_at: string;
}

type LeadRow = Record<string, unknown>;
type PartnerRow = Record<string, unknown>;

/** 从 Odoo 行 + 引擎 ext 组装引擎形状的客户对象。 */
function assemble(
  lead: LeadRow,
  partner: PartnerRow | null,
  ownerUserId: string,
  stages: OdooStageInfo[],
): OdooCustomer {
  const leadId = lead.id as number;
  const ext = extGet(leadId) as Record<string, string | string[]>;
  const str = (k: string): string => s(ext[k]);
  // Odoo 侧的负责人事实（是否分配），与引擎能否翻译无关。公海判定看它。
  const odooUserId = m2oId(lead.user_id);
  const stageId = m2oId(lead.stage_id);
  const stageInfo = stages.find((x) => x.id === stageId) ?? null;
  // 🔴 2026-11-05：阶段**只认 Odoo**。是否成交看阶段的 `is_won`
  //    （不写死 id=4，换库/改阶段也能对上），`won_status` 仅作兜底。
  const wonByOdoo =
    stageInfo?.isWon === true || lead.won_status === true || lead.won_status === 'won';
  const lost = lead.active === false;
  const stage = lost
    ? '搁置流失'
    : wonByOdoo
      ? (str('lifecycle_stage') === '续约' ? '续约' : '落地')
      : openStageOf(stageId, stages);
  return {
    id: customerIdOf(leadId),
    owner_user_id: ownerUserId,
    odoo_user_id: odooUserId,
    owner_unmapped: odooUserId !== null && !ownerUserId,
    partner_id: m2oId(lead.partner_id) ?? 0,
    lead_id: leadId,
    /** Odoo 真实阶段名（新建/已评估/提案/赢得），前端列表直接展示 */
    odoo_stage_name: stageInfo?.name ?? '',
    odoo_stage_label: stageInfo?.label ?? '',
    odoo_stage_id: stageId,
    odoo_stage_sequence: stageInfo?.sequence ?? 0,
    odoo_is_won: wonByOdoo,
    // ★ 2026-10-28 用户要求「跟 Odoo 一致」。
    //
    //   Odoo CRM 看板卡片的标题字段就是 `crm_lead.name`（主题），
    //   公司名（res.partner.name）不在标题里，是另一个字段：
    //     <field name="name" class="fw-bold fs-5"/>   ← 标题 = 主题
    //     <field name="contact_name"/>                ← 联系人
    //     <field name="user_id"/>                     ← 负责人
    //   ⇒ 这里 name 统一取**主题**，公司名单独放 `company_name`，由前端做副标题。
    //   这样也彻底消掉了上一版"单记录显公司名、多记录显主题"的双规则。
    name: s(lead.name) || s(lead.partner_name) || (partner ? s(partner.name) : ''),
    // 公司名：仅当 partner 是公司时才有值（个人联系人留空，避免把"王工"当公司）
    company_name: partner && partner.is_company === true ? s(partner.name) : '',
    stage,
    // 优先读 crm_ext（新数据的正规位置）；老数据没有 ext，退化为从标题后缀反解，
    // 兼容 2026-10-28 之前建的记录（它们的 name 形如「主题 · 意向产品」）。
    intent_product: str('intent_product') || (s(lead.name).includes(' · ') ? s(lead.name).split(' · ')[1] : ''),
    budget_estimate: typeof lead.expected_revenue === 'number' && lead.expected_revenue > 0
      ? `${lead.expected_revenue / 10000}万`
      : '',
    key_requirements: s(lead.description),
    // 联系人优先取引擎侧 ext（人工补录的更权威），没有就回落到 Odoo 线索上的联系人。
    contact_name: str('contact_name') || s(lead.contact_name),
    contact_title: str('contact_title'),
    contact_phone: partner ? s(partner.phone) : s(lead.phone),
    // 邮箱：partner 优先，回落线索上的 email_from（Odoo 线索常常只填邮箱、不建 partner）。
    // 原样输出，多邮箱串交给调用方用 firstEmail() 解析。
    email: (partner ? s(partner.email) : '') || s(lead.email_from),
    region: partner ? s(partner.street) : '',
    industry: str('industry'),
    company_type: str('company_type'),
    source: str('source'),
    business_profile: str('business_profile'),
    risk_notes_360: str('risk_notes_360'),
    competitor_info: str('competitor_info'),
    intent_level: str('intent_level') || '中',
    tags: Array.isArray(ext.tags) ? (ext.tags as string[]) : [],
    next_follow_up_at: lead.date_deadline ? s(lead.date_deadline) : null,
    expected_revenue: typeof lead.expected_revenue === 'number' ? lead.expected_revenue : 0,
    probability: typeof lead.probability === 'number' ? lead.probability : 0,
    active: lead.active !== false,
    created_at: s(lead.create_date),
    updated_at: s(lead.write_date),
  };
}

const LEAD_FIELDS = [
  'name', 'partner_id', 'stage_id', 'probability', 'expected_revenue', 'description',
  'type', 'active', 'won_status', 'date_deadline', 'phone', 'create_date', 'write_date',
  'lead_properties', 'partner_name',
  // 2026-10-28：补 contact_name / email_from —— Odoo 的线索常常只填联系人不建
  // partner，漏掉它等于丢掉唯一的人（实测线索 54 的「王工」读不到）。
  'contact_name', 'email_from',
  // 🔴 2026-10-28 补 user_id：**负责人本来只从已废弃的 crm_odoo_map 取**，
  //    该表空 ⇒ 所有客户"未分配" ⇒ 页面「我的客户 0」。负责人是 Odoo 的字段，
  //    应当直接读 Odoo，再经 crm_user_map 翻译成引擎用户。
  'user_id',
];
// 🔴 2026-11-09 补 `email`：此前没读，导致前端客户对象完全没有邮箱 ——
//    CRM 抽屉「联系人」区块恒空、「发邮件」恒提示「主要联系人无邮箱」。
//    实测 Odoo 里 1041 个公司 partner 有 766 个带邮箱，全被漏读。
const PARTNER_FIELDS = ['name', 'phone', 'email', 'street', 'is_company', 'comment'];

/**
 * 列客户。
 *
 * `ownerUserId` 语义（2026-10-28 修正）：**只用于前端算「我的客户」的原始数据**，
 * 不再在这里按 owner 过滤 —— 因为 DAG 式"公海/私海"分页由路由层做一次聚合，
 * 而按 owner 过滤会让「客户公海」「全部客户」统计拿不到分母。
 * 真正的可见性由 Odoo 的 `user_id` 是否存在表达（公海 = 无负责人）。
 */
export async function listCustomers(opts: {
  ownerUserId: string;
  stage?: string;
  q?: string;
  pool?: 'private' | 'public';
  limit?: number;
}): Promise<OdooCustomer[]> {
  ensureCrmSchema();

  // 🔴 2026-10-28：原来只查 `type='opportunity'`，**把线索(type='lead')整类排除**。
  //    Odoo 把未转化记录标成 lead、转化后标成 opportunity，两者同属 crm.lead 表；
  //    引擎的 stage 模型第一档就叫「线索」，排除 lead 是自相矛盾的 ——
  //    直接后果：智能体在 Odoo 建好的线索（如 54「法兰NN03 15cm 询价」）
  //    在 /crm 页面永远看不到。
  const domain: Array<unknown> = [
    ['type', 'in', ['lead', 'opportunity']],
    ['active', 'in', [true, false]],
  ];
  // 公海 = Odoo 侧无负责人。注意"未分配"只有这一种表达，不再看 tags。
  if (opts.pool === 'public') domain.push(['user_id', '=', false]);
  if (opts.q) domain.push(['name', 'ilike', opts.q]);

  const leads = (await odooCallKw('crm.lead', 'search_read', [domain], {
    fields: LEAD_FIELDS,
    limit: opts.limit ?? 200,
    order: 'write_date desc',
  })) as LeadRow[];

  // partner 补全（一次 read，避免 N+1）
  const pids = [...new Set(leads.map((l) => m2oId(l.partner_id)).filter(Boolean))] as number[];
  const partners = pids.length
    ? ((await odooCallKw('res.partner', 'read', [pids], { fields: PARTNER_FIELDS })) as PartnerRow[])
    : [];
  const pmap = new Map(partners.map((p) => [p.id as number, p]));

  // 人员翻译：一次取全量对照，避免每条查一次库
  const uids = [...new Set(leads.map((l) => m2oId(l.user_id)).filter(Boolean))] as number[];
  const ownerMap = odooToHcMap();
  void uids;
  // 阶段表同样一次取回（带 5 分钟缓存），逐条 assemble 时查表
  const stages = await listOdooStages();

  // 标题统一取主题（与 Odoo 看板一致，见 assemble 注释），此处不再按
  // 单记录/多记录做区分 —— 上一版的 leadCountByPartner 双规则已移除。
  return leads.map((l) => {
    const uid = m2oId(l.user_id);
    // 未映射时留空串（前端按"未分配"处理）；已映射则给引擎 uuid
    const owner = uid ? (ownerMap.get(uid) ?? hcUserIdOf(uid)) : '';
    return assemble(l, pmap.get(m2oId(l.partner_id) ?? 0) || null, owner, stages);
  });
}

/**
 * 批量取客户名（邮件模板 `{{name}}` 变量用）。
 * 一次 search_read 解决，避免逐条 getCustomer 把批量发送拖慢成 N×3 次往返。
 */
export async function getCustomerNames(customerIds: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const pairs = customerIds
    .map((id) => ({ id, leadId: leadIdOf(id) }))
    .filter((x): x is { id: string; leadId: number } => x.leadId !== null);
  if (!pairs.length) return out;
  try {
    const rows = (await odooCallKw('crm.lead', 'read', [pairs.map((p) => p.leadId)], {
      fields: ['id', 'name', 'partner_name'],
    })) as Array<Record<string, unknown>>;
    const byLead = new Map(rows.map((r) => [Number(r.id), s(r.name) || s(r.partner_name)]));
    for (const p of pairs) {
      const n = byLead.get(p.leadId);
      if (n) out.set(p.id, n);
    }
  } catch (err) {
    logger.warn({ err }, '[crm-odoo] 批量取客户名失败（模板变量退化为空）');
  }
  return out;
}

/** 单客户详情。 */
export async function getCustomer(customerId: string): Promise<OdooCustomer | null> {
  ensureCrmSchema();
  const leadId = leadIdOf(customerId);
  if (leadId === null) return null;

  const leads = (await odooCallKw('crm.lead', 'read', [[leadId]], { fields: LEAD_FIELDS })) as LeadRow[];
  if (!leads.length) return null;
  const pid = m2oId(leads[0].partner_id);
  const partners = pid
    ? ((await odooCallKw('res.partner', 'read', [[pid]], { fields: PARTNER_FIELDS })) as PartnerRow[])
    : [];
  const uid = m2oId(leads[0].user_id);
  // 列表与详情同源（assemble 里 name 统一取主题），不需要再额外判断条数
  return assemble(leads[0], partners[0] || null, uid ? hcUserIdOf(uid) : '', await listOdooStages());
}

/**
 * 从标签推断阶段 —— **只在完全没有显式阶段时兜底**。
 *
 * 🔴 2026-11-06：TANSUMAL LLC 那次事故的两条线索在同一个请求体里自相矛盾：
 *    标签写「成交客户 / 成交档案」，却一个阶段字段都没传（或传了认不出的词）。
 *    后端只看 stage，于是落第一档。这里补上「同一份数据里已经说过的信息」，
 *    不是凭空猜阶段。
 *
 * ⚠️ 刻意只认**已完成**的词：`待成交 / 意向成交 / 未签约` 这类必须放过，
 *    否则会把「快成交」判成「已成交」，比不推断更糟。
 */
export function inferStageFromTags(tags: unknown): string | null {
  const list = Array.isArray(tags)
    ? tags.map(String)
    : typeof tags === 'string'
      ? parseTags(tags)
      : [];
  for (const raw of list) {
    const tag = raw.trim();
    if (!tag) continue;
    if (/待|未|非|潜在|意向|跟进|目标/.test(tag)) continue;
    if (/成交|签约|已签|签单|赢单|落地/.test(tag)) return tag;
  }
  return null;
}

/** 新建客户：partner + lead 各建一条。返回 `odo:<lead_id>`。 */
export async function createCustomer(input: {
  ownerUserId: string;
  /** 商机/线索主题 → Odoo `crm_lead.name` */
  name: string;
  /** 公司名称 → Odoo `res.partner.name`。留空则沿用主题（Odoo 新建时会同名建客户） */
  company_name?: string;
  stage?: string;
  /**
   * 入公海 = **不设负责人**（Odoo 侧「公海」的判定就是 user_id 为空，
   * 见 listCustomers 注释）。缺省 false = 私海，负责人取 ownerUserId 的映射。
   */
  to_public?: boolean;
  [k: string]: unknown;
}): Promise<{ customer_id: string; partner_id: number; lead_id: number }> {
  ensureCrmSchema();
  // ── 阶段：先解析成 stage_id，**认不出就报错**，绝不静默落第一档 ──────────
  // 见 resolveStageLoose 的注释（2026-11-06「成交客户被记成初步接触」事故）。
  // 必须放在 res.partner 创建之前：否则一个非法阶段会留下"没有商机的孤儿公司档案"。
  let stageRaw = String(input.stage ?? '').trim();
  let stageFromTags: string | null = null;
  if (!stageRaw) {
    // 没传阶段时，看同一份数据里的标签有没有明说「已成交」——见 inferStageFromTags。
    stageFromTags = inferStageFromTags(input.tags);
    if (stageFromTags) {
      stageRaw = stageFromTags;
      logger.info(
        { name: input.name, tag: stageFromTags },
        '[crm-odoo] 未传阶段，按标签推断（成交语义）',
      );
    }
  }
  let stageHit: { stageId: number; isWon: boolean; lost?: boolean } | null = null;
  if (stageRaw) {
    stageHit = await resolveStageLoose(stageRaw);
    if (!stageHit) throw new Error(await unknownStageError(stageRaw));
  }

  // ★ 对齐 Odoo：主题与公司名是两个字段（Odoo 新建商机时，"Opportunity" 是标题，
  //   "Customer" 是另一个选择/新建的档案）。这里 company_name 未填就退回主题，
  //   保持"一个输入也能建成"的旧体验，同时允许两者不同。
  const companyName = String(input.company_name || '').trim() || input.name;
  const pv = partnerValues({ ...input, name: companyName } as never);
  delete (pv as Record<string, unknown>)._industry;
  const partnerId = (await odooCallKw('res.partner', 'create', [pv])) as number;

  // 线索主题始终用 input.name，不被公司名覆盖
  const lv = leadValues({ ...input, name: input.name } as never);
  (lv as Record<string, unknown>).partner_id = partnerId;
  // 🔴 2026-11-25：联系人四件套同步到 crm.lead。
  //    原来只写了 res.partner 的 email/phone 和 crm_ext 的 contact_name/title，
  //    crm.lead 的 contact_name / function / email_from 全是空 ⇒ CRM 客户详情的主
  //    联系人显示成公司名（`loadCustomerContacts` 回落 `p.name`），看着像联系人丢了。
  //    `updateCustomer` 早就在写这三个字段，create 侧漏了。
  if (input.contact_name) (lv as Record<string, unknown>).contact_name = String(input.contact_name);
  if (input.contact_title) (lv as Record<string, unknown>).function = String(input.contact_title);
  if (input.contact_phone && !(lv as Record<string, unknown>).phone) {
    (lv as Record<string, unknown>).phone = String(input.contact_phone);
  }
  if (input.contact_email) (lv as Record<string, unknown>).email_from = String(input.contact_email);
  if (stageHit) {
    (lv as Record<string, unknown>).stage_id = stageHit.stageId;
    if (stageHit.isWon) (lv as Record<string, unknown>).probability = 100;
    if (stageHit.lost) {
      (lv as Record<string, unknown>).active = false;
      (lv as Record<string, unknown>).probability = 0;
    }
  }
  // 负责人写进 Odoo（不再只记在引擎侧映射里，否则换环境就丢）。
  // 入公海时不写 user_id —— 没有负责人的线索就是公海件。
  const uid = input.to_public ? null : odooUidOf(input.ownerUserId);
  if (uid) (lv as Record<string, unknown>).user_id = uid;

  const leadId = (await odooCallKw('crm.lead', 'create', [lv])) as number;
  // 生命周期（引擎侧枚举，与 Odoo 阶段是两套东西）：
  //   '成交'/'已成交'/'成交客户' 都不是合法枚举值，归一化会退成「线索」；
  //   所以这里以**阶段判定结果为准**，只把「续约」这种显式意图保留下来。
  const lifecycleRaw = String(input.lifecycle_stage ?? '').trim();
  let lifecycle: string;
  if (stageHit?.lost) lifecycle = '搁置流失';
  else if (stageHit?.isWon) lifecycle = /续约/.test(lifecycleRaw) ? '续约' : '落地';
  else if (stageHit) lifecycle = lifecycleForStage(stageHit.stageId, await listOdooStages());
  else lifecycle = normalizeLifecycleStage(lifecycleRaw);
  // 扩展字段全部落引擎侧 crm_ext（见文件头实测说明）
  extSet(leadId, {
    lifecycle_stage: lifecycle,
    company_type: input.company_type || '',
    industry: input.industry || '',
    contact_name: input.contact_name || '',
    contact_title: input.contact_title || '',
    tags: parseTags(input.tags),
    business_profile: input.business_profile || '',
    risk_notes_360: input.risk_notes_360 || '',
    competitor_info: input.competitor_info || '',
    intent_level: input.intent_level || '中',
    source: input.source || '',
    intent_product: String(input.intent_product || ''),
    // 🔴 2026-11-25：补三个原先只存在于本地 crm_customers 的列。
    //    `crm-import` 改成单写 Odoo 后（docs/164 A2），这三个字段没有别处可落：
    //    budget_estimate 只把数值转成 expected_revenue，原文会丢；
    //    deal_probability 只有在「赢单」时才被写成 100；
    //    follow_up_records 完全没有对应字段。
    budget_estimate: String(input.budget_estimate || ''),
    deal_probability: Number.isFinite(Number(input.deal_probability))
      ? Number(input.deal_probability)
      : 50,
    follow_up_records: String(input.follow_up_records || ''),
  });
  const customerId = customerIdOf(leadId);
  logger.info({ customerId, partnerId, leadId }, '[crm-odoo] customer created');
  return { customer_id: customerId, partner_id: partnerId, lead_id: leadId };
}

function parseTags(v: unknown): string[] {
  if (Array.isArray(v)) return v.map(String);
  if (typeof v === 'string' && v.trim()) {
    try {
      const p = JSON.parse(v);
      return Array.isArray(p) ? p.map(String) : [];
    } catch {
      return [];
    }
  }
  return [];
}

/** update 时允许写入 crm_ext 的扩展键。 */
const EXT_KEYS = [
  'lifecycle_stage', 'company_type', 'industry', 'contact_name', 'contact_title',
  'tags', 'business_profile', 'risk_notes_360', 'competitor_info', 'intent_level', 'source',
  // 意向产品：2026-10-28 从标题后缀搬到这里。原来靠 `${name} · ${intent_product}`
  // 拼进 Odoo 主题，导致主题被污染、且要 split(' · ') 反解字段。
  'intent_product',
  // 2026-11-25 随 crm-import 单写 Odoo 补齐（原只在本地 crm_customers 有列）
  'budget_estimate', 'deal_probability', 'follow_up_records',
] as const;

/** 更新：主体字段散到 partner / lead；扩展字段进 crm_ext。 */
export async function updateCustomer(
  customerId: string,
  patch: Record<string, unknown>,
): Promise<void> {
  ensureCrmSchema();
  const leadId = leadIdOf(customerId);
  if (leadId === null) throw new Error(`客户不存在: ${customerId}`);
  const leads = (await odooCallKw('crm.lead', 'read', [[leadId]], {
    fields: ['name', 'partner_id'],
  })) as LeadRow[];
  if (!leads.length) throw new Error(`客户不存在: ${customerId}`);
  const partnerId = m2oId(leads[0].partner_id);

  const partnerPatch: Record<string, unknown> = {};
  // ★ 对齐 Odoo：`name` 改的是**商机主题**（crm_lead.name），`company_name` 改的是
  //   公司档案（res.partner.name）。上一版把 name 同时写到 partner，会把公司名也改掉。
  if ('company_name' in patch && String(patch.company_name || '').trim()) {
    partnerPatch.name = String(patch.company_name).trim();
  }
  if ('contact_phone' in patch) partnerPatch.phone = patch.contact_phone;
  if ('region' in patch) partnerPatch.street = patch.region;
  if (partnerId && Object.keys(partnerPatch).length) {
    await odooCallKw('res.partner', 'write', [[partnerId], partnerPatch]);
  }

  const leadPatch: Record<string, unknown> = {};
  // 商机主题（crm_lead.name）—— 与公司名分开，见上面 partnerPatch 的说明
  if ('name' in patch && String(patch.name || '').trim()) {
    leadPatch.name = String(patch.name).trim();
  }
  if ('key_requirements' in patch) leadPatch.description = patch.key_requirements;
  if ('budget_estimate' in patch) {
    const lv = leadValues(patch as never);
    leadPatch.expected_revenue = (lv as { expected_revenue: number }).expected_revenue;
  }
  // 意向产品不再拼进主题（对齐 Odoo），只落 crm_ext（见 EXT_KEYS）。
  // 老数据若仍带「 · 意向产品」后缀，用户不改主题就不动它。
  if ('contact_name' in patch) leadPatch.contact_name = patch.contact_name;
  // ── 阶段 ────────────────────────────────────────────────────────────────
  // 🔴 2026-11-05 修正：**优先按 Odoo 阶段名 / stage_id 直接写**。
  //
  //    原来的写法只看 `engineStageToOdoo()` 那张引擎生命周期表（线索/意向/方案/洽谈/落地），
  //    而页面现在传的是 Odoo 阶段名（初步接触/需求确认/方案报价/商务谈判/成交签约）。
  //    二者对不上 ⇒ 全部走 `default` 分支 ⇒ 静默写成 stage_id=1，
  //    接口还返回 200 —— 用户以为改成功了，其实什么都没变（实测「商务谈判」→ 仍是初步接触）。
  //
  //    现在的判定顺序：
  //      ① 数字 / 精确阶段名 ⇒ 直接对上（resolveStageLoose 内部先做精确匹配）
  //      ② 「成交」「已成交」「报价中」这类人话 ⇒ 按语义档位动态取 id
  //      ③ 仍认不出 ⇒ **报错并列出可用阶段**（2026-11-06 起不再静默回落第一档；
  //         静默回落就是「说改成交、实际还是初步接触」那次事故的直接原因）
  const stageInput = patch.lifecycle_stage ?? patch.stage;
  let stageHit: { stageId: number; isWon: boolean; lost?: boolean } | null = null;
  if (stageInput !== undefined && stageInput !== null && stageInput !== '') {
    stageHit = await resolveStageLoose(stageInput as string | number);
    if (!stageHit) throw new Error(await unknownStageError(String(stageInput)));
    leadPatch.stage_id = stageHit.stageId;
    if (stageHit.isWon) {
      // 成交阶段不能处于归档状态
      leadPatch.active = true;
      leadPatch.probability = 100;
    } else if (stageHit.lost) {
      leadPatch.active = false;
      leadPatch.probability = 0;
    } else {
      leadPatch.active = true;
    }
  }
  if ('next_follow_up_at' in patch) leadPatch.date_deadline = patch.next_follow_up_at || false;
  // 负责人变更（认领/释放/分配都走这里）
  if ('owner_user_id' in patch) {
    const uid = odooUidOf(String(patch.owner_user_id || '')) ;
    leadPatch.user_id = uid ?? false;
  }
  if (Object.keys(leadPatch).length) {
    await odooCallKw('crm.lead', 'write', [[leadId], leadPatch]);
  }

  // 扩展字段 → crm_ext
  const extPatch: Record<string, unknown> = {};
  for (const k of EXT_KEYS) {
    if (patch[k] === undefined) continue;
    if (k === 'lifecycle_stage') {
      // 生命周期是引擎侧枚举（线索/已开发/意向/方案/洽谈/落地/续约），
      // 「成交」「已成交」这类词一律归一化；阶段判定为 won 时以阶段为准。
      const raw = String(patch[k] ?? '').trim();
      extPatch[k] = stageHit?.lost
        ? '搁置流失'
        : stageHit?.isWon
          ? (/续约/.test(raw) ? '续约' : '落地')
          : normalizeLifecycleStage(raw);
      continue;
    }
    extPatch[k] = k === 'tags' ? parseTags(patch[k]) : patch[k];
  }
  // 只改阶段、没显式给生命周期时，生命周期跟着阶段走 ——
  // 否则详情里会出现「阶段=成交签约、生命周期=线索」两个字段互相打架。
  // 只在**语义真的变了**时写：won → 落地/续约；lost → 搁置流失；
  // 从成交退回其它阶段 → 重置为线索（否则会一直挂着「落地」）。
  if (stageHit && extPatch.lifecycle_stage === undefined) {
    const cur = String((extGet(leadId) as Record<string, unknown>).lifecycle_stage ?? '');
    if (stageHit.isWon) {
      extPatch.lifecycle_stage = /续约/.test(cur) ? '续约' : '落地';
    } else if (stageHit.lost) {
      extPatch.lifecycle_stage = '搁置流失';
    } else if (cur === '落地' || cur === '续约' || cur === '搁置流失') {
      extPatch.lifecycle_stage = '线索';
    }
  }
  if (Object.keys(extPatch).length) extSet(leadId, extPatch);
}

/** 转移负责人（认领/释放/分配）。odooUid 传 null = 释放到公海。 */
export async function setOwnerByUid(customerId: string, odooUid: number | null): Promise<void> {
  const leadId = leadIdOf(customerId);
  if (leadId === null) throw new Error(`客户不存在: ${customerId}`);
  await odooCallKw('crm.lead', 'write', [[leadId], { user_id: odooUid ?? false }]);
}

/** 软删 = Odoo active=false（绝不物理 unlink，保审计）。 */
export async function archiveCustomer(customerId: string): Promise<void> {
  const leadId = leadIdOf(customerId);
  if (leadId === null) throw new Error(`客户不存在: ${customerId}`);
  await odooCallKw('crm.lead', 'write', [[leadId], { active: false }]);
}

export async function restoreCustomer(customerId: string): Promise<void> {
  const leadId = leadIdOf(customerId);
  if (leadId === null) throw new Error(`客户不存在: ${customerId}`);
  await odooCallKw('crm.lead', 'write', [[leadId], { active: true }]);
}

/** 管线统计（按阶段计数）：复用 listCustomers 一次读全量后聚合。 */
export async function pipelineStats(ownerUserId: string): Promise<Record<string, number>> {
  const customers = await listCustomers({ ownerUserId, limit: 1000 });
  const out: Record<string, number> = {};
  for (const c of customers) out[c.stage] = (out[c.stage] || 0) + 1;
  return out;
}

/** 流失原因字典名（Odoo crm.lost.reason），供「搁置流失」写入用。 */
export const LOST_REASON_NAME = ODOO_LOST_STAGE_NAME;
