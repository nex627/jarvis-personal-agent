// HC-OWN ──────────────────────────────────────────────────────────────────
// Odoo 通用执行器 · 发现层 + 执行层
//
// 背景：业务刚展开，后面会不断加新动作。逐个封装端点永远是滞后一步。
//   本文件提供两条通道：
//     ① POST /odoo/execute  —— 透传 execute_kw，任意模型任意方法，新模块装上即可调用（零改代码）
//     ② GET  /odoo/models   —— 模型目录，让 AI 知道"现在有什么"，而不是靠猜
//
// 发现层的关键约束（2026-11-06 实测）：
//   服务账号 happyclaw 读不了 ir.model ⇒ 无法自动同步模型清单。
//   因此目录以静态表兜底；一旦给账号加上 ir.model 的 read 权限，
//   POST /odoo/sync-models 即可把全量模型灌进来，静态表退为中文别名补充。
//   ⇒ 权限到位前后**不需要改代码**。
//
// 安全：DELETE 语义在这里对应 unlink，必须 confirm:true；结构层模型永久禁写。
// ──────────────────────────────────────────────────────────────────────────
import { Hono } from 'hono';
import fs from 'node:fs';
import path from 'node:path';
import { authMiddleware } from '../middleware/auth.js';
import type { Variables } from '../web-context.js';
import { odooCallKw, odooDbForTenant } from '../services/odoo-client.js';
import { DATA_DIR } from '../config.js';
import { logger } from '../logger.js';
import { buildWriteCard } from '../odoo-card.js';

const exe = new Hono<{ Variables: Variables }>();
exe.use('*', authMiddleware);

// ── 方法分档 ─────────────────────────────────────────────────────────────

/** 只读：不改变任何状态。 */
const READ_METHODS = new Set([
  'search', 'search_read', 'search_count', 'read', 'read_group', 'web_read_group',
  'fields_get', 'name_search', 'name_get', 'default_get', 'exists',
  'check_access_rights', 'get_metadata',
  // ⚠️ 不列 fetch / search_fetch：Odoo 标记为 private，两通道都调不通（S1 F7 实测：
  //   json2=403、jsonrpc 报 "Private methods … cannot be called remotely"）。列了只会让 AI 收到
  //   一个它无法纠正的错，故从白名单移除，保持诚实。
]);

/** 写：可逆或业务允许。 */
const WRITE_METHODS = new Set([
  'create', 'write', 'copy', 'message_post', 'message_subscribe',
  'message_unsubscribe', 'toggle_active',
  // archive / unarchive 是合成方法：分发前映射成 write({'active': ...})（见 /odoo/execute 处理器）。
  'archive', 'unarchive',
]);

/** 不可逆：必须 confirm。 */
const IRREVERSIBLE_METHODS = new Set(['unlink']);

type Tier = 'read' | 'write' | 'irreversible';

/** 未登记的方法一律按 write 处理（保守），action_* / button_* 也归 write。 */
function tierOf(method: string): Tier {
  if (IRREVERSIBLE_METHODS.has(method)) return 'irreversible';
  if (READ_METHODS.has(method)) return 'read';
  if (WRITE_METHODS.has(method)) return 'write';
  if (/^(action_|button_|_)/.test(method)) return 'write';
  return 'write';
}

/**
 * archive / unarchive → write({'active': false/true})。
 * Odoo 19 没有 `archive` ORM 方法（S1 F7 实测两通道都报不存在），归档的真实语义是写 `active` 字段。
 * ids 形状兼容三种：`[[1,2]]`（标准 execute_kw）、`[1,2]`（裸 ids）、非法/空（回落空数组 = no-op）。
 * 导出供本地回归直接断言（不参与其它运行时路径）。
 */
export function mapArchiveToWrite(
  method: string,
  args: unknown[],
): { method: string; args: unknown[] } {
  if (method !== 'archive' && method !== 'unarchive') return { method, args };
  const ids = Array.isArray(args[0])
    ? (args[0] as unknown[])
    : args.length > 0 && args.every((x) => typeof x === 'number')
      ? args
      : [];
  return {
    method: 'write',
    args: [ids, { active: method === 'archive' ? false : true }],
  };
}

// ── 模型黑名单 ───────────────────────────────────────────────────────────
// 理由：这些模型写一条就能击穿隔离或执行任意代码，不适合交给 AI。

/** 全档禁用（读也不给）。 */
const BLOCKED_ANY = new Set([
  'ir.config_parameter', // 改系统参数＝改系统行为
  'ir.rule',             // 记录规则＝数据隔离本身
  'ir.cron',             // 定时任务＝可定时执行任意代码
  'ir.model.data',       // XML ID，写入破坏升级
  'ir.model',            // 结构层
  'ir.model.fields',
  'ir.model.access',
  'ir.ui.view',          // 改视图可注入
  'ir.actions.server',   // 服务端动作＝可执行任意代码
  // 2026-11-09：自动化规则＝第二个调度器 + 借 server action 执行任意代码的旁路。
  // 系统约定「只有一个调度器（HC task-scheduler）」，Odoo 侧不配自动化规则。
  'base.automation',
]);

/** 只禁写：可读（排查问题经常要读）。 */
const WRITE_BLOCKED = new Set([
  'res.users',        // 改组＝提权
  'res.groups',
  'ir.attachment',    // 附件写入绕过业务单据
]);

// ── 模型目录 ─────────────────────────────────────────────────────────────
// 静态兜底。字段不在这里维护 —— 字段随时会变，一律让 AI 用 fields_get 现查。

interface ModelEntry {
  model: string;
  name_cn: string;
  domain: string;
  note?: string;
  source?: 'static' | 'odoo';
}

const DOMAINS = ['crm', 'sales', 'purchase', 'inventory', 'manufacturing', 'finance', 'hr', 'base'];

const MODEL_CATALOG: ModelEntry[] = [
  // CRM / 客户
  { model: 'res.partner', name_cn: '客户/供应商/联系人', domain: 'crm', note: '一张表三种角色，用 customer_rank / supplier_rank 区分' },
  { model: 'res.partner.category', name_cn: '客户标签', domain: 'crm' },
  { model: 'crm.lead', name_cn: '线索/商机', domain: 'crm', note: 'type=lead 是线索，type=opportunity 是商机' },
  { model: 'crm.stage', name_cn: '商机阶段', domain: 'crm' },
  { model: 'crm.team', name_cn: '销售团队', domain: 'crm' },
  { model: 'mail.activity', name_cn: '跟进活动', domain: 'crm' },

  // 销售
  { model: 'sale.order', name_cn: '销售订单/报价单', domain: 'sales', note: 'state=draft 是报价，action_confirm 后变订单' },
  { model: 'sale.order.line', name_cn: '订单行', domain: 'sales', note: '用 order_id 关联表头' },
  { model: 'sale.report', name_cn: '销售分析', domain: 'sales', note: '只读视图，适合聚合统计' },
  { model: 'product.pricelist', name_cn: '价目表', domain: 'sales' },
  { model: 'product.pricelist.item', name_cn: '价目表明细', domain: 'sales' },

  // 产品
  { model: 'product.template', name_cn: '产品模板', domain: 'sales', note: '对外看的是 template；带规格变体才是 product.product' },
  { model: 'product.product', name_cn: '产品变体', domain: 'sales', note: '库存按这个算，不是 template' },
  { model: 'product.category', name_cn: '产品分类', domain: 'sales' },
  { model: 'product.supplierinfo', name_cn: '供应商价目', domain: 'purchase', note: '报价/交期/MOQ 都在这里，字段是 price / delay / min_qty' },
  { model: 'uom.uom', name_cn: '计量单位', domain: 'base' },
  { model: 'uom.category', name_cn: '单位分类', domain: 'base' },

  // 采购
  { model: 'purchase.order', name_cn: '采购单/RFQ', domain: 'purchase', note: 'order_line 用 (0,0,{product_id,product_qty,price_unit}) 一次带行；建完 button_confirm 变 purchase' },
  { model: 'purchase.order.line', name_cn: '采购单行', domain: 'purchase' },
  { model: 'purchase.order.group', name_cn: '采购分组', domain: 'purchase' },
  { model: 'purchase.request', name_cn: '采购申请', domain: 'purchase', note: '需安装 purchase_request 模块' },

  // 库存
  { model: 'stock.picking', name_cn: '出入库单', domain: 'inventory', note: 'picking_type_id 区分收/发/内部调拨；建单带 move_ids:[[0,0,{product_id,product_uom_qty,location_id,location_dest_id}]]' },
  { model: 'stock.move', name_cn: '库存移动', domain: 'inventory', note: 'state=done 才影响库存；Odoo 19 无 name 字段（传了报 Invalid field），说明写 description_picking' },
  { model: 'stock.move.line', name_cn: '移动明细', domain: 'inventory', note: '批次/序列号在这一层' },
  { model: 'stock.quant', name_cn: '库存余额', domain: 'inventory', note: '盘点：写 inventory_quantity + inventory_quantity_set=true，再 action_apply_inventory 才落库' },
  { model: 'stock.location', name_cn: '库位', domain: 'inventory' },
  { model: 'stock.warehouse', name_cn: '仓库', domain: 'inventory' },
  { model: 'stock.lot', name_cn: '批次/序列号', domain: 'inventory' },
  { model: 'stock.picking.type', name_cn: '作业类型', domain: 'inventory' },
  { model: 'stock.scrap', name_cn: '报废单', domain: 'inventory' },

  // 制造
  { model: 'mrp.production', name_cn: '生产订单', domain: 'manufacturing', note: 'state=confirmed 待产 / progress 生产中 / done 完工' },
  { model: 'mrp.bom', name_cn: '物料清单 BOM', domain: 'manufacturing', note: 'bom_line_ids 用 (0,0,{product_id,product_qty,product_uom_id}) 一次带行；Odoo 19 单位字段是 product_uom_id' },
  { model: 'mrp.bom.line', name_cn: 'BOM 投料行', domain: 'manufacturing' },
  { model: 'mrp.workorder', name_cn: '工序/报工单', domain: 'manufacturing', note: '报工用 workorder 的 button_start / button_finish' },
  { model: 'mrp.workcenter', name_cn: '工作中心', domain: 'manufacturing' },
  { model: 'mrp.routing.workcenter', name_cn: '工艺路线工序', domain: 'manufacturing' },
  { model: 'mrp.unbuild', name_cn: '拆解单', domain: 'manufacturing' },

  // 财务
  { model: 'account.move', name_cn: '发票/凭证', domain: 'finance', note: 'move_type 区分：out_invoice 销项 / in_invoice 进项 / entry 凭证' },
  { model: 'account.move.line', name_cn: '分录行', domain: 'finance' },
  { model: 'account.payment', name_cn: '收付款单', domain: 'finance' },
  { model: 'account.journal', name_cn: '日记账', domain: 'finance' },
  { model: 'account.account', name_cn: '会计科目', domain: 'finance' },
  { model: 'account.tax', name_cn: '税', domain: 'finance' },
  { model: 'account.analytic.account', name_cn: '分析账户', domain: 'finance' },
  { model: 'account.fiscal.position', name_cn: '财政状况', domain: 'finance' },

  // 人事
  { model: 'hr.employee', name_cn: '员工', domain: 'hr' },
  { model: 'hr.department', name_cn: '部门', domain: 'hr' },
  { model: 'hr.job', name_cn: '岗位', domain: 'hr' },

  // 基础
  { model: 'res.currency', name_cn: '币种', domain: 'base' },
  { model: 'res.currency.rate', name_cn: '汇率', domain: 'base' },
  { model: 'res.company', name_cn: '公司', domain: 'base' },
  { model: 'res.country', name_cn: '国家', domain: 'base' },
  { model: 'res.lang', name_cn: '语言', domain: 'base' },
  { model: 'ir.attachment', name_cn: '附件', domain: 'base', note: '只读；写入会绕过业务单据' },
];

/** 从 Odoo 同步来的全量模型（权限到位后才有值）。按库隔离，避免多租户串味。 */
interface SyncState {
  models: ModelEntry[];
  at: string;
}

const syncState = new Map<string, SyncState>();

function currentDb(): string {
  try {
    return odooDbForTenant();
  } catch {
    return 'default';
  }
}

function statePath(db: string): string {
  return path.join(DATA_DIR, 'odoo-models', `${db}.json`);
}

/**
 * 取同步结果：内存 → 磁盘。
 * 🔴 必须落盘 —— 否则服务一重启就退回静态 54 个模型，等于每次重启都要手工同步。
 */
function getState(): SyncState | null {
  const db = currentDb();
  const hit = syncState.get(db);
  if (hit) return hit;
  try {
    const j = JSON.parse(fs.readFileSync(statePath(db), 'utf8')) as { models?: ModelEntry[]; synced_at?: string };
    if (Array.isArray(j.models) && j.models.length) {
      const s: SyncState = { models: j.models, at: j.synced_at || '' };
      syncState.set(db, s);
      return s;
    }
  } catch {
    /* 没缓存是正常状态 */
  }
  return null;
}

function saveState(models: ModelEntry[], at: string): void {
  const db = currentDb();
  syncState.set(db, { models, at });
  try {
    const p = statePath(db);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, JSON.stringify({ db, synced_at: at, models }), 'utf8');
  } catch (e) {
    logger.warn({ err: (e as Error).message, db }, '[odoo-execute] 模型目录落盘失败（仅内存生效）');
  }
}

/** 静态目录 + 同步目录合并；同步的覆盖静态（保留中文名）。 */
function mergedCatalog(): ModelEntry[] {
  const st = getState();
  if (!st?.models.length) return MODEL_CATALOG;
  const byModel = new Map<string, ModelEntry>();
  for (const s of MODEL_CATALOG) byModel.set(s.model, s);
  for (const m of st.models) {
    const prev = byModel.get(m.model);
    byModel.set(m.model, prev ? { ...prev, source: 'odoo' } : { ...m, source: 'odoo' });
  }
  return [...byModel.values()];
}

/**
 * 取模型中文名（卡片标题用）。
 * 同步来的 name_cn 就是 Odoo ir.model.name 的译文 —— 不额外查库，零成本。
 */
function catalogLabel(model: string): string | undefined {
  const hit = mergedCatalog().find((m) => m.model === model);
  return hit?.name_cn;
}

// ── 错误分类 ─────────────────────────────────────────────────────────────
interface Failure {
  kind:
    | 'unknown_model'
    | 'acl'
    | 'missing_field'
    | 'bad_domain'
    | 'validation'
    | 'need_confirm'
    | 'unreachable'
    | 'unknown';
  message: string;
  odoo_name?: string;
}

function classifyError(e: unknown): Failure {
  const err = e as { message?: string; odooName?: string };
  const msg = String(err?.message || '未知错误');
  const name = err?.odooName || (msg.match(/Odoo (\S+)/)?.[1] ?? '');

  if (/AccessError|not allowed to access|access_rights/i.test(msg + name)) {
    return { kind: 'acl', message: msg, odoo_name: name };
  }
  // 🔴 模型级缺失必须先判：Odoo 报 "Object xxx doesn't exist"，
  //    若被下面的字段规则吃掉，AI 会去查字段而不是查模型目录（走错方向）。
  if (/Object\s+\S+\s+doesn't exist|No model|Invalid model|KeyError/i.test(msg)) {
    return { kind: 'unknown_model', message: msg, odoo_name: name };
  }
  if (/Invalid field|not a valid field|doesn't exist|does not exist/i.test(msg)) {
    return { kind: 'missing_field', message: msg, odoo_name: name };
  }
  // 关联字段写错成 ['location_id','usage','=','internal'] 时，Odoo 只说
  // "Domain() invalid item in domain"，不点明是字段路径写法问题 —— 归到 unknown
  // 会让 AI 去猜别的原因。单独一类，直接给正确写法。
  if (/Domain\(\) invalid item|invalid (item in )?domain|Domain.*invalid/i.test(msg)) {
    return { kind: 'bad_domain', message: msg, odoo_name: name };
  }
  if (/ValidationError|UserError|Warning|Constraint|违反/i.test(msg + name)) {
    return { kind: 'validation', message: msg, odoo_name: name };
  }
  if (/不可达|连接失败|ECONNREFUSED|timeout|fetch failed/i.test(msg)) {
    return { kind: 'unreachable', message: msg };
  }
  return { kind: 'unknown', message: msg, odoo_name: name || undefined };
}

/** 给 AI 的下一步动作 —— 让它能自己纠正，而不是把原始报错甩给用户。 */
function hintFor(f: Failure, model: string, method: string): Record<string, unknown> {
  switch (f.kind) {
    case 'unknown_model':
      return {
        action: '这个模型名不存在。先查模型目录，别猜。',
        next: { endpoint: `GET /api/erp/odoo/models?q=${encodeURIComponent(model)}` },
      };
    case 'missing_field':
      return {
        action: '字段名不对（或这个模型没这个字段）。先取真实字段名再重试。',
        next: { model, method: 'fields_get', args: [], kwargs: { attributes: ['string', 'type', 'required'] } },
      };
    case 'bad_domain':
      return {
        action:
          'domain 写法不对。关联字段要用点号拼成一个字符串，不能拆成数组：' +
          "✅ [['location_id.usage','=','internal']] ❌ [['location_id','usage','=','internal']]",
        note: 'domain 是数组的数组，每个叶子是 [字段, 运算符, 值] 三段；跨表用 a.b 形式。',
      };
    case 'acl':
      return {
        action: '服务账号没有该模型的操作权限。换一条路，或告诉用户需要人工在 Odoo 里操作。',
        note: '不要重试同一个调用，重试也不会通过。',
      };
    case 'validation':
      return {
        action: '业务规则没满足（不是接口问题）。把 message 原文转给用户，说明缺什么条件。',
        note: '常见原因：必填字段为空、数量与库存不符、单据状态不允许该动作。',
      };
    case 'need_confirm':
      return { action: '这是不可逆操作，确认后带 confirm: true 重试。' };
    case 'unreachable':
      return { action: 'Odoo 服务不可达，属基础设施故障。不要重试，直接告知用户。' };
    default:
      return {
        action: '未归类错误。先看 message 原文；如果提到字段，调 fields_get 核对。',
        next: method !== 'fields_get' ? { model, method: 'fields_get', args: [] } : undefined,
      };
  }
}

// ── 路由 ─────────────────────────────────────────────────────────────────

/** 能力清单：AI 主动取，不必等报错。 */
exe.get('/odoo/models', (c) => {
  const q = (c.req.query('q') || '').trim().toLowerCase();
  const domain = (c.req.query('domain') || '').trim();
  let list = mergedCatalog();
  const st = getState();
  if (domain) list = list.filter((m) => m.domain === domain);
  if (q) {
    list = list.filter(
      (m) => m.model.toLowerCase().includes(q) || m.name_cn.includes(q) || (m.note || '').toLowerCase().includes(q),
    );
  }
  return c.json({
    ok: true,
    total: list.length,
    source: st?.models.length ? `static+odoo(${st.models.length})` : 'static',
    synced_at: st?.at || null,
    domains: DOMAINS,
    models: list,
    note: st?.models.length
      ? '已包含 Odoo 全量模型；字段请用 POST /odoo/execute 调 fields_get 现查。'
      : '当前仅静态常用模型。全量需给服务账号加 ir.model 读权限后调 POST /odoo/sync-models。',
  });
});

/** 从 Odoo 同步全量模型。权限不足时返回可执行的修复指引。 */
exe.post('/odoo/sync-models', async (c) => {
  try {
    const rows = (await odooCallKw('ir.model', 'search_read', [[]], {
      fields: ['model', 'name'],
      limit: 2000,
    })) as Array<{ model: string; name: string }>;
    if (!Array.isArray(rows) || !rows.length) {
      return c.json({ ok: false, error: 'ir.model 返回空' }, 502);
    }
    // 保留静态表里的中文名与域；新增的按 model 前缀猜域
    const staticByModel = new Map(MODEL_CATALOG.map((m) => [m.model, m]));
    const models: ModelEntry[] = rows.map((r) => {
      const prev = staticByModel.get(r.model);
      return (
        prev ?? {
          model: r.model,
          name_cn: r.name,
          domain: guessDomain(r.model),
        }
      );
    });
    const at = new Date().toISOString();
    saveState(models, at);
    logger.info({ count: models.length, db: currentDb() }, '[odoo-execute] models synced');
    return c.json({ ok: true, count: models.length, synced_at: at, persisted: true });
  } catch (e) {
    const f = classifyError(e);
    if (f.kind === 'acl') {
      return c.json(
        {
          ok: false,
          error: '服务账号读不了 ir.model，无法自动同步',
          need: '给服务账号所在组加 ir.model / ir.model.fields 的 read 权限（只读，不是系统管理员）',
          how: [
            '方式一（推荐，可审计）：Odoo 设置 → 用户与公司 → 群组 → 新建「API 元数据只读」组，',
            '  在「访问权限」里为 ir.model 和 ir.model.fields 添加 read；把服务账号加入该组。',
            '方式二（服务器 shell）：odoo shell 里创建两条 ir.model.access 记录，perm_read=True。',
            '完成后调本接口，目录自动变为全量，前端与 AI 无需改代码。',
          ],
          fallback: '在此之前，GET /odoo/models 返回静态常用模型，业务不受阻。',
        },
        409,
      );
    }
    return c.json({ ok: false, error: f.message, kind: f.kind }, 502);
  }
});

/** 通用执行：一个通道覆盖全部模型与方法。 */
exe.post('/odoo/execute', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    model?: string;
    method?: string;
    args?: unknown;
    kwargs?: Record<string, unknown>;
    confirm?: boolean;
  };

  const model = String(body.model || '').trim();
  const method = String(body.method || '').trim();

  if (!model || !method) {
    return c.json({ ok: false, error: { kind: 'unknown', message: 'model 和 method 必填' } }, 400);
  }
  if (!/^[a-z0-9_.]+$/i.test(model)) {
    return c.json({ ok: false, error: { kind: 'unknown_model', message: `模型名不合法：${model}` } }, 400);
  }
  if (!/^[a-z_][a-z0-9_]*$/i.test(method)) {
    return c.json({ ok: false, error: { kind: 'unknown', message: `方法名不合法：${method}` } }, 400);
  }

  // 黑名单
  if (BLOCKED_ANY.has(model)) {
    return c.json(
      {
        ok: false,
        error: { kind: 'acl', message: `${model} 属结构层/系统层模型，已永久禁用（写一条即可击穿隔离）` },
        hint: { action: '这不是权限问题，是设计上的硬禁止。业务数据请改用具体业务模型。' },
      },
      403,
    );
  }
  const tier = tierOf(method);
  if (WRITE_BLOCKED.has(model) && tier !== 'read') {
    return c.json(
      {
        ok: false,
        error: { kind: 'acl', message: `${model} 只允许读，禁止写入` },
        hint: { action: '如需改用户权限/附件，由人工在 Odoo 界面操作。' },
      },
      403,
    );
  }
  if (tier === 'irreversible' && body.confirm !== true) {
    return c.json(
      {
        ok: false,
        error: { kind: 'need_confirm', message: `${model}.${method} 不可逆，需 confirm: true` },
        hint: hintFor({ kind: 'need_confirm', message: '' }, model, method),
      },
      400,
    );
  }

  const args = Array.isArray(body.args) ? body.args : [];
  const kwargs = body.kwargs && typeof body.kwargs === 'object' ? body.kwargs : {};
  const t0 = Date.now();

  // archive / unarchive 不是 Odoo 真实 ORM 方法（S1 F7 实测：jsonrpc 报 "method does not exist"、
  //   json2=404），但白名单曾误列，让 AI 以为可调。映射成 write({'active': ...}) —— 与 Odoo 界面
  //   "归档 / 取消归档" 动作语义等价，可逆、低风险。映射后走真实 write，两条 RPC 通道都支持。
  const mapped = mapArchiveToWrite(method, args);
  const callMethod = mapped.method;
  const callArgs = mapped.args;
  const callKwargs = kwargs;

  try {
    const result = await odooCallKw<unknown>(model, callMethod, callArgs, callKwargs);
    const elapsed = Date.now() - t0;

    if (tier !== 'read') {
      logger.info(
        {
          model,
          method,
          tier,
          confirm: body.confirm === true,
          args: JSON.stringify(args).slice(0, 200),
          ctx_keys: kwargs.context ? Object.keys(kwargs.context as object) : undefined,
          elapsed,
        },
        '[odoo-execute] write',
      );
    }

    /**
     * 写成功 ⇒ 生成通用回执卡（字段自动推断，新模型零维护，见 src/odoo-card.ts）。
     * 🔴 只对写操作出卡：读查询没有"凭据"语义，出卡只会变噪音。
     * 🔴 卡片放在返回体**第一位** —— 容器侧把响应 JSON 文本化后有 6000 字符截断，
     *    放末尾在 result 较大的写操作里会被截掉。
     */
    let card: Record<string, unknown> | null = null;
    let cardMs = 0;
    if (tier !== 'read' && method !== 'unlink') {
      const ct = Date.now();
      card = await buildWriteCard({
        model,
        method,
        args,
        result,
        label: catalogLabel(model),
      });
      cardMs = Date.now() - ct;
    }

    return c.json({
      ...(card ? { card } : {}),
      ok: true,
      model,
      method,
      result,
      count: Array.isArray(result) ? result.length : undefined,
      elapsed_ms: elapsed,
      ...(card ? { card_ms: cardMs } : {}),
    });
  } catch (e) {
    const f = classifyError(e);
    logger.info({ model, method, kind: f.kind, msg: f.message.slice(0, 200) }, '[odoo-execute] failed');
    return c.json(
      {
        ok: false,
        model,
        method,
        error: { kind: f.kind, odoo_name: f.odoo_name, message: f.message },
        hint: hintFor(f, model, method),
      },
      f.kind === 'unreachable' ? 503 : 400,
    );
  }
});

/** 模型前缀 → 域（同步来的未知模型用这个归类）。 */
function guessDomain(model: string): string {
  if (/^(sale|product\.pricelist)/.test(model)) return 'sales';
  if (/^purchase/.test(model)) return 'purchase';
  if (/^(stock|delivery)/.test(model)) return 'inventory';
  if (/^(mrp|quality)/.test(model)) return 'manufacturing';
  if (/^(account|payment)/.test(model)) return 'finance';
  if (/^(hr|resource)/.test(model)) return 'hr';
  if (/^(crm|mail|calendar)/.test(model)) return 'crm';
  return 'base';
}

export default exe;
