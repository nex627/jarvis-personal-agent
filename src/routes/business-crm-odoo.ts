// HC-OWN ──────────────────────────────────────────────────────────────────
// 本平台新增文件。需求: CRM-ODOO-01（2026-10-24 数据层整合到 Odoo）
// 用途: /api/business/crm/* 路由的 **纯适配层**——把 HTTP 请求翻译成
//   src/services/crm-odoo.ts 的领域调用，自己不碰任何存储。
//   主体数据在 Odoo（res_partner + crm_lead），扩展字段在引擎 crm_ext 表。
// 响应形状与旧版（crm_customers 直读）兼容：前端 CrmPage 无需大改。
// ──────────────────────────────────────────────────────────────────────────
import { Hono } from 'hono';

import { getDb } from '../db.js';
import type { Variables } from '../web-context.js';
import { authMiddleware } from '../middleware/auth.js';
import type { AuthUser } from '../types.js';
import {
  listCustomers,
  getCustomer,
  createCustomer,
  updateCustomer,
  archiveCustomer,
  restoreCustomer,
  ensureCrmSchema,
  extOfCustomer,
  patchExtOfCustomer,
  setOwnerByUid,
  listOdooStages,
  setCustomerStage,
  leadIdOf,
} from '../services/crm-odoo.js';
import { ensurePoolPolicy } from '../services/business/pool-policy.js';
import { odooUidOf, seedDefaultUserMapping } from '../services/crm-user-map.js';
import { odooCallKw } from '../services/odoo-client.js';
import { logger } from '../logger.js';

const crm = new Hono<{ Variables: Variables }>();
crm.use('*', authMiddleware);

const now = () => new Date().toISOString();

/** Odoo 值归一：`false`/null/undefined ⇒ 空串（Odoo 的"空"是 false，不是 null） */
const str = (v: unknown): string => (v == null || v === false ? '' : String(v));

/** m2o 字段显示名（`[id, "名字"]`）；不是 m2o 就返回空串 */
function m2oDisplay(v: unknown): string {
  return Array.isArray(v) && v.length > 1 ? String(v[1] ?? '') : '';
}

/** 把 Odoo 的 HTML 正文压成一行纯文本（用于没有 subject 的消息摘要） */
function stripHtml(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * 懒初始化：首次访问 CRM 接口时确保 schema + 默认人员映射就绪。
 *
 * 为什么放请求里而不是启动时：`getDb()` 是按租户返回连接的，
 * 启动阶段还没有租户上下文（会抛 TenantContextMissingError），
 * 所以只能在有请求、有租户时做。
 */
let userMapSeeded = false;
let userMapSeeding: Promise<void> | null = null;
async function ensureCrmReady(hcUserId: string): Promise<void> {
  ensureCrmSchema();
  if (userMapSeeded) return;
  if (!userMapSeeding) {
    userMapSeeding = (async () => {
      await seedDefaultUserMapping(hcUserId);
      userMapSeeded = true;
    })().catch((err) => {
      logger.warn({ err }, '[crm] 默认人员映射初始化失败（不阻断读取）');
      userMapSeeded = true; // 避免每次请求都重试失败
    });
  }
  await userMapSeeding;
}

/** 引擎客户形状（前端 CrmCustomer 契约）补齐默认字段。ext 里的 360° 字段已由服务层读回。 */
function shape(c: Awaited<ReturnType<typeof getCustomer>>) {
  if (!c) return null;
  return {
    ...c,
    follow_up_records: '',
    attachments: [],
    is_demo: false,
    decision_chain: [],
    comm_records: [],
    stage_history: [],
    deal_probability: c.probability ?? 50,
    lifecycle_stage: c.stage,
    // 阶段名一律以 Odoo 为准（`odoo_stage_name` 由服务层从 crm.stage 读回）。
    // 前端列表直接展示它，与 Odoo 看板逐字一致；`stage` 这个引擎值只用于
    // 内部逻辑（逾期预警、加权金额），不再作为展示文案。
    stage_label: c.odoo_stage_label || c.odoo_stage_name || c.stage,
    deleted_at: c.active ? null : now(),
    // 2026-10-28：公海语义改为**看 Odoo 有没有负责人**（user_id 为空），
    // 不再用 tags 里的「公海」标记冒充 —— 那个标记只影响前端展示，
    // Odoo 侧负责人根本没动，导致「释放到公海」后别人竞单拿不到。
    //
    // 🔴 2026-11-05 修正：判定必须用 **Odoo 原始 uid**（`odoo_user_id`），
    //    不能用翻译后的 `owner_user_id`。后者在 `crm_user_map` 缺映射时是空串，
    //    会把「Odoo 有负责人、引擎不认识」错判成公海 ——
    //    实测 waimao_api(uid=5) 名下 5 条被误判，页面显示公海 5，
    //    而后端 `?pool=public`（按 user_id=false 查）返回 0，两套标准打架。
    pool: (c.odoo_user_id ? 'private' : 'public') as 'private' | 'public',
    owner_name: ownerNameOf(c.owner_user_id),
  };
}

/** 引擎用户 id → 显示名（列表/卡片用，取不到就留空）。 */
function ownerNameOf(hcUserId: string): string {
  if (!hcUserId) return '';
  try {
    const row = getDb()
      .prepare('SELECT display_name, username FROM users WHERE id = ?')
      .get(hcUserId) as { display_name: string | null; username: string } | undefined;
    return row ? String(row.display_name || row.username || '') : '';
  } catch {
    return '';
  }
}

// ── 列表 ────────────────────────────────────────────────────────────────
crm.get('/customers', async (c) => {
  const user = c.get('user') as AuthUser;
  const q = (c.req.query('q') || '').trim();
  const pool = c.req.query('pool') === 'public' ? 'public' : undefined;
  const trashed = c.req.query('trashed') === '1'; // 回收站视图：只看已归档
  try {
    await ensureCrmReady(user.id);
    const list = await listCustomers({
      ownerUserId: user.id,
      q: q || undefined,
      pool,
      limit: 1000,
    });
    const shaped = list.map((x) => shape(x));
    const visible = shaped.filter(Boolean) as NonNullable<ReturnType<typeof shape>>[];
    // 回收站语义：active=false（deleted_at 有值）默认不进主列表
    const scoped = visible.filter((r) => (trashed ? !r.active : r.active));
    const stats = {
      publicTotal: scoped.filter((r) => r.pool === 'public').length,
      // 🔴 2026-11-05 回归 Odoo 语义：**私海 = 有负责人**，与阶段无关。
      //    上午曾把「已成交」排除出私海，那是把阶段混进归属维度；
      //    现在按用户决定改成 Odoo 的做法 —— 私海承载「归谁」，
      //    成交与否由「阶段」列表达（新建/已评估/提案/赢得）。
      privateTotal: scoped.filter((r) => r.pool === 'private').length,
      // 归属不明：Odoo 有负责人，但 crm_user_map 里没有这个 uid（认不出是谁）。
      // 既不是公海（不是无人负责），也没法算进某个人的私海 —— 单列出来。
      unmappedTotal: scoped.filter((r) => r.owner_unmapped).length,
      newLeads: scoped.filter((r) => r.stage === '线索').length,
      pendingFollowUp: scoped.filter((r) => r.next_follow_up_at && r.active).length,
      intentCustomers: scoped.filter((r) => ['意向', '方案', '洽谈'].includes(r.stage)).length,
      wonCustomers: scoped.filter((r) => ['落地', '续约'].includes(r.stage)).length,
      overdueWarnings: scoped.filter(
        (r) =>
          !!r.next_follow_up_at &&
          String(r.next_follow_up_at).slice(0, 10) < now().slice(0, 10) &&
          !['落地', '续约', '搁置流失'].includes(r.stage),
      ).length,
    };
    // 阶段计数：按阶段中文展示名归组（顺序即 Odoo 的 sequence），
    // 前端阶段列/筛选直接用它，不再自造阶段枚举。
    const stageOrder = await listOdooStages();
    const byStage: Record<string, number> = {};
    for (const st of stageOrder) byStage[st.label] = 0;
    for (const r of scoped) {
      const name = r.stage_label || r.stage;
      if (name) byStage[name] = (byStage[name] || 0) + 1;
    }
    return c.json({
      customers: scoped,
      stats,
      // 阶段清单（含 is_won），供前端渲染阶段列/看板列。
      // name = Odoo 原始名（用于与数据匹配），label = 中文展示名。
      stages: stageOrder.map((x) => ({
        id: x.id,
        name: x.name,
        label: x.label,
        is_won: x.isWon,
      })),
      byStage,
    });
  } catch (e) {
    logger.error({ err: e }, '[crm-odoo] list failed');
    return c.json({ error: (e as Error).message || '客户列表读取失败' }, 502);
  }
});

// ── 详情 ────────────────────────────────────────────────────────────────
crm.get('/customers/:id', async (c) => {
  try {
    const cust = await getCustomer(c.req.param('id'));
    if (!cust) return c.json({ error: '客户不存在' }, 404);
    const shaped = shape(cust);
    // 360° 字段（决策链/沟通纪要）从引擎侧 ext 读回（crm_ext 现按 lead_id 存）
    if (shaped) {
      const data = extOfCustomer(cust.id);
      shaped.decision_chain = (data.decision_chain as never) ?? [];
      shaped.comm_records = (data.comm_records as never) ?? [];
    }
    return c.json({ customer: shaped });
  } catch (e) {
    return c.json({ error: (e as Error).message }, 502);
  }
});

// ── 新建 ────────────────────────────────────────────────────────────────
crm.post('/customers', async (c) => {
  const user = c.get('user') as AuthUser;
  const body = await c.req.json();
  if (!body?.name) return c.json({ error: '客户名称必填' }, 400);
  try {
    const created = await createCustomer({
      ownerUserId: user.id,
      name: String(body.name),
      // 公司名称（Odoo res.partner.name）。留空时由服务层退回主题，
      // 保持"只填一个也能建成"的旧体验。
      company_name: String(body.company_name || ''),
      // 阶段：**不要在这里补默认值**。
      //   🔴 原来写成 `String(body.lifecycle_stage || body.stage || '线索')`，
      //      把「调用方没传阶段」伪装成「调用方要求线索」，服务层就再也没机会
      //      从标签（「成交客户」）里看出真实意图。现在空就是空，由服务层决定：
      //      有显式阶段 → 用它；没有 → 看标签；都没有 → Odoo 默认第一档。
      stage: body.lifecycle_stage || body.stage || '',
      lifecycle_stage: body.lifecycle_stage || body.stage || '',
      company_type: body.company_type || '其他',
      industry: body.industry || '',
      region: body.region || '',
      contact_name: body.contact_name || '',
      contact_title: body.contact_title || '',
      contact_phone: body.contact_phone || '',
      source: body.source || '',
      intent_product: body.intent_product || 'AI智能体部署',
      budget_estimate: body.budget_estimate || '',
      key_requirements: body.key_requirements || '',
      next_follow_up_at: body.next_follow_up_at || null,
      tags: body.tags ?? [],
      business_profile: body.business_profile || '',
      risk_notes_360: body.risk_notes_360 || '',
      competitor_info: body.competitor_info || '',
      intent_level: body.intent_level || '中',
    });
    const cust = await getCustomer(created.customer_id);
    return c.json({ customer: shape(cust) }, 201);
  } catch (e) {
    const msg = (e as Error).message || '客户创建失败';
    // 阶段认不出属于**调用方参数问题**，返回 400 + 可用阶段清单，
    // 让智能体能自我纠正而不是把 502 甩给用户（2026-11-06）。
    if (msg.startsWith('未知阶段')) return c.json({ error: msg }, 400);
    logger.error({ err: e }, '[crm-odoo] create failed');
    return c.json({ error: msg }, 502);
  }
});

// ── 编辑 ────────────────────────────────────────────────────────────────
crm.put('/customers/:id', async (c) => {
  const body = await c.req.json();
  try {
    // 360° 结构化字段（决策链/沟通纪要）存引擎侧 crm_ext（Odoo 无对应模型），
    // 其余字段由服务层分发 Odoo / ext。读改写保历史不丢。
    for (const k of ['decision_chain', 'comm_records'] as const) {
      if (body && typeof body === 'object' && k in body) {
        patchExtOfCustomer(c.req.param('id'), { [k]: body[k] });
        delete body[k];
      }
    }
    await updateCustomer(c.req.param('id'), body);
    const cust = await getCustomer(c.req.param('id'));
    const shaped = shape(cust);
    // 360° 字段读回（服务层 OdooCustomer 无此二字段，从 ext 补）
    if (shaped) {
      const data = extOfCustomer(c.req.param('id'));
      shaped.decision_chain = (data.decision_chain as never) ?? [];
      shaped.comm_records = (data.comm_records as never) ?? [];
    }
    return c.json({ customer: shaped });
  } catch (e) {
    const msg = (e as Error).message;
    if (msg.includes('不存在')) return c.json({ error: msg }, 404);
    if (msg.startsWith('未知阶段')) return c.json({ error: msg }, 400);
    logger.error({ err: e }, '[crm-odoo] update failed');
    return c.json({ error: msg || '客户更新失败' }, 502);
  }
});

// ── 阶段变更（管线拖拽 / 详情抽屉 / 智能体）──────────────────────────────
crm.patch('/customers/:id/stage', async (c) => {
  const user = c.get('user') as AuthUser;
  const body = await c.req.json().catch(() => ({}));
  // 接受三种入参：stage / lifecycle_stage / stage_id（数字）
  const input =
    body?.stage_id ?? body?.lifecycle_stage ?? body?.stage ?? '';
  if (input === '' || input === null || input === undefined) {
    return c.json({ error: '缺少目标阶段（stage 或 stage_id）' }, 400);
  }
  try {
    await ensureCrmReady(user.id);
    const cust = await getCustomer(c.req.param('id'));
    if (!cust) return c.json({ error: '客户不存在' }, 404);
    // 权限：管理员任意；普通成员只能改自己的私海
    if (
      user.role !== 'admin' &&
      cust.odoo_user_id !== null &&
      cust.owner_user_id !== user.id
    ) {
      return c.json({ error: '只能修改自己负责的客户' }, 403);
    }
    // 🔴 直接写 Odoo stage_id，不走引擎生命周期映射 ——
    //    原来走映射时，传 Odoo 阶段名会全部落进 default 分支被静默写成 stage_id=1。
    const result = await setCustomerStage(c.req.param('id'), input);
    const updated = await getCustomer(c.req.param('id'));
    return c.json({
      customer: shape(updated),
      stage: result,
    });
  } catch (e) {
    const msg = (e as Error).message || '阶段更新失败';
    // 未知阶段属于用户输入问题，返回 400 而不是 502
    return c.json({ error: msg }, msg.includes('未知阶段') ? 400 : 502);
  }
});

// ── 软删 / 恢复（Odoo active=false 语义）────────────────────────────────
crm.delete('/customers/:id', async (c) => {
  try {
    await archiveCustomer(c.req.param('id'));
    return c.json({ ok: true });
  } catch (e) {
    const msg = (e as Error).message;
    if (msg.includes('不存在')) return c.json({ error: msg }, 404);
    return c.json({ error: msg }, 502);
  }
});

crm.post('/customers/:id/restore', async (c) => {
  try {
    await restoreCustomer(c.req.param('id'));
    const cust = await getCustomer(c.req.param('id'));
    return c.json({ customer: shape(cust) });
  } catch (e) {
    return c.json({ error: (e as Error).message }, 502);
  }
});

// ── 管线看板 ────────────────────────────────────────────────────────────
//
// 🔴 2026-11-25（docs/166）：本端点原来是 `{stats}` 计数版，**前端从没调过它** ——
//   前端 `CrmPage` 调的是 `/api/business/pipeline`（挂载在旧域、读本地 SQLite 的
//   `crm_customers`）。结果是管道页只能看到本地残留行，Odoo 的 5 条客户全丢。
//   现在改成与前端 `PipelineData` 完全对齐的契约，数据**只**来自 listCustomers()
//   （与客户列表同源），旧域那条同路径端点已删。
const STAGNANT_DAYS = 14;

/**
 * Odoo 的 `write_date` 是 UTC 但**不带时区标记**（`2026-11-22 10:53:46.237505`）。
 * 直接 `new Date()` 会按本地时区解析，整体偏 8 小时；这里显式补 `Z`。
 */
function odooIso(v: unknown): string {
  const str = v == null ? '' : String(v);
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(str);
  if (!m) return str;
  return `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z`;
}

type PipelineCard = {
  id: string;
  name: string;
  region: string | null;
  lifecycle_stage: string | null;
  intent_level: string | null;
  deal_probability: number | null;
  intent_product: string | null;
  updated_at: string;
  last_event_at: string | null;
  stagnant: boolean;
};

crm.get('/pipeline', async (c) => {
  const user = c.get('user') as AuthUser;
  try {
    await ensureCrmReady(user.id);
    const list = await listCustomers({ ownerUserId: user.id, limit: 1000 });
    const cutoff = new Date(Date.now() - STAGNANT_DAYS * 86_400_000).toISOString();

    // 🔴 2026-11-25（docs/172）：列头原来固定用引擎 7 档（线索/已开发/…），
    //   而下面的 `x.stage` 是 **Odoo 阶段名**（新建/已评估/提案/赢得），
    //   两边永不相等 ⇒ 每张卡都掉进 `lost_count`，管道看板永远一列都填不满。
    //   现在列头直接取 Odoo 阶段表，并用「原始名 + 本地化名」双键索引兜住
    //   lead 上的 `stage_label` 与阶段表 label 偶发不逐字相同的情况。
    const stageRows = await listOdooStages();
    const stages = stageRows.map((s) => ({
      stage: s.label,
      customers: [] as PipelineCard[],
    }));
    const stageIndex = new Map<string, (typeof stages)[number]>();
    stageRows.forEach((row, i) => {
      stageIndex.set(row.name, stages[i]);
      stageIndex.set(row.label, stages[i]);
    });
    let stagnantCount = 0;
    let lostCount = 0;
    let archivedCount = 0;

    for (const x of list) {
      // 已归档（Odoo active=false）= 搁置流失，不进 7 段看板
      if (!x.active) {
        archivedCount += 1;
        continue;
      }
      const updatedAt = odooIso(x.updated_at) || odooIso(x.created_at);
      const stagnant = Boolean(updatedAt && updatedAt <= cutoff);
      if (stagnant) stagnantCount += 1;
      // 🔴 原实现是 `(bucket ?? stages[0])` —— 认不出的阶段会被塞进「线索」列，
      //    制造假数据。现在认不出就不进任何列，单独计数。
      const bucket =
        stageIndex.get(x.odoo_stage_label || '') ??
        stageIndex.get(x.odoo_stage_name || '') ??
        stageIndex.get(x.stage);
      if (!bucket) {
        lostCount += 1;
        continue;
      }
      bucket.customers.push({
        id: x.id,
        name: x.name,
        region: x.region || null,
        lifecycle_stage: x.stage,
        intent_level: x.intent_level || null,
        deal_probability: x.probability ?? null,
        intent_product: x.intent_product || null,
        updated_at: updatedAt,
        // Odoo 没有事件流（见台账 A8），不用 updated_at 冒充「最近动态」
        last_event_at: null,
        stagnant,
      });
    }

    const total = stages.reduce((n, s) => n + s.customers.length, 0) + lostCount;
    return c.json({
      stages,
      stagnant_count: stagnantCount,
      stagnant_days: STAGNANT_DAYS,
      lost_count: lostCount,
      archived_count: archivedCount,
      total,
    });
  } catch (e) {
    logger.error({ err: e }, '[crm-odoo] pipeline failed');
    return c.json({ error: (e as Error).message }, 502);
  }
});

// ── 公海策略（规则来自本地配置，数据来自 Odoo）────────────────────────────
//
// 2026-11-25（docs/166）：旧域那版读本地 `crm_customers`，实测 holdings=1
// 而 Odoo 私海 5 条。这里改成：策略参数仍读 `crm_pool_policies`（配置，Odoo
// 无对应表），持有量/公海量/倒计时全部按 Odoo 事实算。
//
// 倒计时口径：Odoo 没有 `expected_recycle_at` 字段，按策略推算 ——
//   expected = max(最后活动 + recycle_days, 创建 + protection_days)
// 最后活动用 Odoo `write_date`（客户每被编辑一次就续命，语义上等同「多久没动」）。
crm.get('/pool/strategy', async (c) => {
  const user = c.get('user') as AuthUser;
  try {
    await ensureCrmReady(user.id);
    const policy = ensurePoolPolicy(user.id);
    const list = await listCustomers({ ownerUserId: user.id, limit: 1000 });
    const active = list.filter((x) => x.active);

    const privateRows = active.filter((x) => x.odoo_user_id !== null);
    const poolRows = active.filter((x) => x.odoo_user_id === null);

    const nowMs = Date.now();
    const soonMs = nowMs + 7 * 86_400_000;
    const rows = privateRows
      .map((x) => {
        const lastActivity = Date.parse(odooIso(x.updated_at) || odooIso(x.created_at));
        const created = Date.parse(odooIso(x.created_at));
        const base = Number.isNaN(lastActivity) ? nowMs : lastActivity;
        const floor = Number.isNaN(created) ? base : created;
        const expectedMs = Math.max(
          base + policy.recycle_days * 86_400_000,
          floor + policy.protection_days * 86_400_000,
        );
        return {
          id: x.id,
          name: x.name,
          lifecycle_stage: x.stage || null,
          owner_name: ownerNameOf(x.owner_user_id) || null,
          expected_recycle_at: new Date(expectedMs).toISOString(),
          _ms: expectedMs,
        };
      })
      .sort((a, b) => a._ms - b._ms);

    const strip = ({ _ms, ...rest }: (typeof rows)[number]) => {
      void _ms;
      return rest;
    };
    const overdue = rows.filter((r) => r._ms <= nowMs).map(strip);
    const upcoming = rows.filter((r) => r._ms > nowMs && r._ms <= soonMs).map(strip);

    return c.json({
      policy,
      holdings: privateRows.length,
      pool_total: poolRows.length,
      upcoming,
      overdue,
      auto_recycle_enabled: Boolean(policy.auto_recycle_enabled),
      countdown_basis: 'write_date',
    });
  } catch (e) {
    logger.error({ err: e }, '[crm-odoo] pool strategy failed');
    return c.json({ error: (e as Error).message }, 502);
  }
});

// ── 占位端点（旧前端会调；第一期 Odoo 整合不含这些子资源）───────────────
// ── 联系人 ──────────────────────────────────────────────────────────────
//
// 🔴 2026-11-09 之前这里是空占位 `c.json({ contacts: [] })`，直接导致：
//    CRM 抽屉「联系人」永远显示「暂无联系人」；「发邮件」永远提示
//    「主要联系人无邮箱」——因为前端 primaryContact 恒为 undefined。
//
// 数据事实（线上实测）：
//   - Odoo 里 `is_company=false AND parent_id IS NOT NULL` 的**子联系人共 0 条**，
//     邮箱全部挂在公司 partner 上 ⇒ 必须把公司 partner 自身当作主联系人返回，
//     否则这个端点在现有数据下永远是空的。
//   - 客户邮箱可能是一串多地址（实测 49 条），分隔符有 `;` `；` `,` ` / `，
//     这里**原样返回整串**，不规范化；发信方用 firstEmail() 取第一个有效地址。
const relId = (v: unknown): number | null => {
  if (typeof v === 'number') return v;
  if (Array.isArray(v) && typeof v[0] === 'number') return v[0];
  return null;
};
const asStr = (v: unknown): string => (v == null ? '' : String(v));

export type ContactOut = {
  id: string;
  name: string;
  title: string;
  email: string;
  phone: string;
  is_primary: number;
};

/**
 * 组装某客户的联系人列表（**导出以便直接测**，避免为了测逻辑去绕过鉴权中间件）。
 * 路由只负责取客户 + 调这里。
 */
export async function loadCustomerContacts(cust: {
  lead_id: number;
  partner_id: number;
  name: string;
  email: string;
  contact_name: string;
  contact_phone: string;
}): Promise<ContactOut[]> {
  const contacts: ContactOut[] = [];
  const partnerId = cust.partner_id || 0;

  if (!partnerId) {
    // 没有 partner 的线索：用线索自身的联系人与邮箱兜一条。
    if (cust.email || cust.contact_name) {
      contacts.push({
        id: `lead:${cust.lead_id}`,
        name: cust.contact_name || cust.name,
        title: '',
        email: cust.email || '',
        phone: cust.contact_phone || '',
        is_primary: 1,
      });
    }
    return contacts;
  }

  const partners = (await odooCallKw('res.partner', 'read', [[partnerId]], {
    fields: ['id', 'name', 'email', 'phone', 'function', 'is_company', 'child_ids'],
  })) as Record<string, unknown>[];
  const p = partners?.[0];
  if (!p) return contacts;

  // 公司 partner 自身作为主联系人（现有数据 100% 走这条分支）
  const companyEmail = asStr(p.email) || cust.email || '';
  const companyPhone = asStr(p.phone) || cust.contact_phone || '';
  if (companyEmail || companyPhone) {
    contacts.push({
      id: `p:${p.id}`,
      name: cust.contact_name || asStr(p.name) || cust.name,
      title: asStr(p.function),
      email: companyEmail,
      phone: companyPhone,
      is_primary: 1,
    });
  }

  // 真有人联系人层时各补一条（当前为 0 条，为将来预留）
  const childIds = Array.isArray(p.child_ids)
    ? (p.child_ids as unknown[]).map(relId).filter((x): x is number => x !== null)
    : [];
  if (childIds.length) {
    const children = (await odooCallKw('res.partner', 'read', [childIds], {
      fields: ['id', 'name', 'email', 'phone', 'function'],
    })) as Record<string, unknown>[];
    for (const ch of children) {
      const email = asStr(ch.email);
      const phone = asStr(ch.phone);
      if (!email && !phone) continue;
      contacts.push({
        id: `p:${ch.id}`,
        name: asStr(ch.name),
        title: asStr(ch.function),
        email,
        phone,
        is_primary: 0,
      });
    }
  }

  return contacts;
}

crm.get('/customers/:id/contacts', async (c) => {
  const user = c.get('user') as AuthUser;
  try {
    await ensureCrmReady(user.id);
    const cust = await getCustomer(c.req.param('id'));
    if (!cust) return c.json({ error: '客户不存在' }, 404);
    return c.json({ contacts: await loadCustomerContacts(cust) });
  } catch (e) {
    return c.json({ error: (e as Error).message }, 502);
  }
});
crm.get('/customers/:id/timeline', (c) => c.json({ timeline: [] }));

/**
 * 客户 360「最近动态」（docs/171 A8）。
 *
 * 原来这里直接 `c.json({ items: [], summary: {} })` —— 前端两个入口
 * （`CrmCustomer360Page` 的「最近动态」卡、`CrmPage` 的客户抽屉）都读它，
 * 所以两处永远显示「暂无动态」。
 *
 * 口径（唯一新增语义，写进 docs/171 §3）：
 *   Odoo `mail.message`（crm.lead 上的留言/邮件/阶段变更）
 *   + 本地 `crm_follow_ups`（业务跟进任务，与 `/api/business/follow-ups` 同一张表）
 * 按时间倒序合并。**不引入第三个源**，也不把 Odoo 的 mail.activity 当跟进任务
 * （那 9 条是系统生成的活动，不是谁认领的待办）。
 *
 * 返回键名同时给 `summary` 与 `title`：抽屉读 summary、360 页读 title，
 * 一处返回两种键名，避免改前端契约。
 */
crm.get('/customers/:id/timeline360', async (c) => {
  const user = c.get('user') as AuthUser;
  const customerId = c.req.param('id');
  const limit = Math.min(Number(c.req.query('limit')) || 60, 200);
  const leadId = leadIdOf(customerId);

  interface Event {
    id: string;
    kind: string;
    summary: string;
    title: string;
    detail: string | null;
    at: string;
    by: string | null;
    status: string | null;
    amount: number | null;
    currency: string | null;
  }
  const events: Event[] = [];
  let odooError = '';

  // ── 1. Odoo：建档事件 + 留言/邮件/变更消息 ──
  if (leadId != null) {
    try {
      // 实测（2026-11-25）：本库 crm.lead 上大量 notification 消息 body 为空、
      // subject 也是 false（系统通知被清过），只靠 mail.message 会得到一条都没有的动态。
      // 所以先给一条**来自线索本身**的建档事件（create_date 是事实，不是编的）。
      const lead = (await odooCallKw('crm.lead', 'read', [[leadId]], {
        fields: ['id', 'name', 'create_date', 'user_id'],
      })) as Array<Record<string, unknown>>;
      if (lead.length) {
        const created = str(lead[0].create_date);
        if (created) {
          events.push({
            id: `lead:${leadId}:create`,
            kind: 'create',
            summary: `客户建档：${str(lead[0].name)}`,
            title: `客户建档：${str(lead[0].name)}`,
            detail: null,
            at: created,
            by: m2oDisplay(lead[0].user_id) || null,
            status: null,
            amount: null,
            currency: null,
          });
        }
      }

      const rows = (await odooCallKw('mail.message', 'search_read', [
        [['model', '=', 'crm.lead'], ['res_id', '=', leadId]],
      ], {
        fields: ['id', 'date', 'subject', 'body', 'message_type', 'author_id', 'subtype_id'],
        order: 'date desc',
        limit,
      })) as Array<Record<string, unknown>>;
      for (const m of rows) {
        const type = String(m.message_type || '');
        const summary =
          str(m.subject) || stripHtml(str(m.body)).slice(0, 140);
        if (!summary) continue;
        events.push({
          id: `msg:${m.id}`,
          // comment = 人工留言/备注；email = 邮件；notification = 系统变更（阶段/负责人/创建）
          kind: type === 'comment' ? 'note' : type === 'email' ? 'email' : 'change',
          summary,
          title: summary,
          detail: null,
          at: String(m.date || ''),
          by: m2oDisplay(m.author_id) || null,
          status: null,
          amount: null,
          currency: null,
        });
      }
    } catch (e) {
      // 读不到 Odoo 不等于没有动态：带上 _odoo_error，本地跟进仍然返回
      odooError = (e as Error).message || '读取 Odoo 消息失败';
      logger.warn({ err: e, leadId }, '[crm] 读 mail.message 失败');
    }
  }

  // ── 2. 本地跟进任务（与 /api/business/follow-ups 同一张表） ──
  const globalScope = user.role === 'admin' || user.data_scope === 'all';
  const followRows = getDb()
    .prepare(
      `SELECT id, title, due_at, status, created_at, owner_user_id, remark
         FROM crm_follow_ups
        WHERE customer_id = ?${globalScope ? '' : ' AND owner_user_id = ?'}`,
    )
    .all(
      ...(globalScope ? [customerId] : [customerId, user.id]),
    ) as Array<Record<string, unknown>>;
  for (const f of followRows) {
    const status = String(f.status || '');
    events.push({
      id: `fu:${f.id}`,
      kind: 'followup',
      summary: str(f.title) || '跟进任务',
      title: str(f.title) || '跟进任务',
      detail: str(f.remark) || null,
      at: str(f.due_at) || str(f.created_at),
      by: null,
      status: status === 'done' ? '已完成' : status === 'cancelled' ? '已取消' : '待跟进',
      amount: null,
      currency: null,
    });
  }

  events.sort((a, b) => String(b.at).localeCompare(String(a.at)));
  return c.json({
    events: events.slice(0, limit),
    summary: {
      total: events.length,
      odoo_events: events.filter((e) => e.kind !== 'followup').length,
      follow_ups: events.filter((e) => e.kind === 'followup').length,
    },
    ...(odooError ? { _odoo_error: odooError } : {}),
  });
});

/**
 * 移交申请：`crm_transfer_requests` 表已随 docs/168 删除，移交功能本来就没做。
 * 保留端点但标明"未启用" —— 空数组会被误读成"当前没有待批的移交"。
 */
crm.get('/transfer-requests', (c) =>
  c.json({ requests: [], _retired: '移交功能未启用（无数据模型，crm_transfer_requests 已删）' }),
);

// 前端 store 调用走 /api/business/crm/customers（带 /crm 前缀），与上面的
// /customers* 并行提供一份别名路由（CrmPage 直调的是不带 /crm 的 /customers/:id/stage 等）。

// ── 公海/私海（2026-10-28：真实改 Odoo user_id）────────────────────────
// 🔴 原来这三个端点只往 crm_ext 的 tags 里塞「公海」二字，**Odoo 侧负责人一动不动**。
//    后果：释放到公海后，记录在 Odoo 里仍挂在原负责人名下，"别人能认领"只是
//    前端假象；认领也不会把 user_id 改到自己头上。
//    现在：认领=写自己的 uid，释放=写 false（Odoo 无负责人即公海），分配=写目标 uid。

crm.post('/customers/:id/claim', async (c) => {
  const user = c.get('user') as AuthUser;
  const uid = odooUidOf(user.id);
  if (!uid) {
    return c.json(
      { error: '当前账号未绑定 Odoo 用户，无法认领（请先配置 crm_user_map）' },
      409,
    );
  }
  try {
    await setOwnerByUid(c.req.param('id'), uid);
    const cust = await getCustomer(c.req.param('id'));
    return c.json({ customer: shape(cust) });
  } catch (e) {
    return c.json({ error: (e as Error).message }, 502);
  }
});

crm.post('/customers/:id/release', async (c) => {
  const user = c.get('user') as AuthUser;
  try {
    // 2026-11-09 修：原来无任何归属校验，任何成员都能把「别人的」客户放回公海。
    // 规则对齐本地路径（routes/business.ts:459）：仅本人或管理员。
    const cust = await getCustomer(c.req.param('id'));
    if (!cust) return c.json({ error: '客户不存在' }, 404);
    if (cust.odoo_user_id !== null && cust.owner_user_id !== user.id && user.role !== 'admin') {
      return c.json({ error: '只能释放自己负责的客户' }, 403);
    }
    await setOwnerByUid(c.req.param('id'), null);
    const updated = await getCustomer(c.req.param('id'));
    return c.json({ customer: shape(updated) });
  } catch (e) {
    return c.json({ error: (e as Error).message }, 502);
  }
});

crm.post('/customers/:id/assign', async (c) => {
  const user = c.get('user') as AuthUser;
  // 2026-11-09 修：本端点挂在 /api/business/crm 且先于 businessRoutes 注册，
  // 请求只会命中这里，而这里原来**没有角色校验** —— 等于任何成员都能把任意
  // 客户改到任意人名下（含把自己不想要的客户甩给别人）。
  // 规则：归属变更（转给别人）只允许管理员，成员不能自行转交。
  // 这样「客户转交要走审批流」就不需要了：改不了，就不用批。
  if (user.role !== 'admin') {
    return c.json({ error: '仅管理员可变更客户归属' }, 403);
  }
  const body = await c.req.json().catch(() => ({}) as Record<string, unknown>);
  const target = String(
    (body as Record<string, unknown>).target_user_id ||
      (body as Record<string, unknown>).assignee ||
      (body as Record<string, unknown>).owner_user_id ||
      '',
  );
  const uid = target ? odooUidOf(target) : null;
  if (!uid) return c.json({ error: '目标用户未绑定 Odoo 账号或未提供目标用户' }, 400);
  try {
    await setOwnerByUid(c.req.param('id'), uid);
    const cust = await getCustomer(c.req.param('id'));
    return c.json({ customer: shape(cust) });
  } catch (e) {
    return c.json({ error: (e as Error).message }, 502);
  }
});

export default crm;
