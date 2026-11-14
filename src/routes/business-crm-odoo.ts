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
  pipelineStats,
  ensureCrmSchema,
  extOfCustomer,
  patchExtOfCustomer,
  setOwnerByUid,
  listOdooStages,
  setCustomerStage,
} from '../services/crm-odoo.js';
import { odooUidOf, seedDefaultUserMapping } from '../services/crm-user-map.js';
import { odooCallKw } from '../services/odoo-client.js';
import { logger } from '../logger.js';

const crm = new Hono<{ Variables: Variables }>();
crm.use('*', authMiddleware);

const now = () => new Date().toISOString();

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

// ── 管线统计 ────────────────────────────────────────────────────────────
crm.get('/pipeline', async (c) => {
  const user = c.get('user') as AuthUser;
  try {
    await ensureCrmReady(user.id);
    const stats = await pipelineStats(user.id);
    return c.json({ stats });
  } catch (e) {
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
crm.get('/customers/:id/timeline360', (c) => c.json({ items: [], summary: {} }));
crm.get('/follow-ups', (c) => c.json({ follow_ups: [] }));
crm.get('/follow-ups/summary', (c) => c.json({ summary: { pending: 0, overdue: 0 } }));
crm.get('/transfer-requests', (c) => c.json({ requests: [] }));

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
