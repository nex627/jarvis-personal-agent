/**
 * 创建「总调度」智能体（幂等）。
 *
 * 设计要点：
 *   1. **挂在 waimaoadmin 名下**，设为该用户的默认智能体（唯一 is_default=1）。
 *      原默认智能体（name='Sanshi AI'）先降级，避免违反唯一索引。
 *   2. **MCP 用 custom 模式挂满 103 个工具**：mrp-tools(93) + crm-tools(5，含 3 个海关获客) + odoo-dash(5)。
 *      `mode:'custom'` 而不是 `inherit`，是为了将来加只读岗位（如巡检员）时
 *      能精确控制谁能用写工具。
 *   3. **人设四段**按 hc-base/docs/ODOO-TOOLS-AGENT-PORTING.md §3.2 的硬要求写：
 *      - tools_prompt 必须有「工具纪律」——否则会自己算数、说"部分成功"
 *      - tools_prompt 必须有「两类停下来等人」——否则会自己填 user_confirmed=true
 *   4. **深度思考关闭**（与其余档案一致：reasoning.effort='inherit' 即跟随全局）。
 *
 * 用法：
 *     docker exec -i -u odoo ... 不适用；本脚本在引擎侧执行（需要读引擎库）
 *     cd /opt/sanshi-waimao && set -a && . ./.env && set +a && node /tmp/create-agent.mjs
 */
import crypto from 'node:crypto';
import { initDatabase, getDb } from '/opt/sanshi-waimao/dist/db.js';

const OWNER_LOGIN = process.env.AGENT_OWNER || 'waimaoadmin';
const AGENT_NAME = '总调度';

await initDatabase();
const db = getDb();

const owner = db.prepare(
  "SELECT id, username FROM users WHERE username = ? AND status = 'active' LIMIT 1",
).get(OWNER_LOGIN);
if (!owner) {
  console.error(`✗ 找不到用户 ${OWNER_LOGIN}`);
  process.exit(1);
}
console.log(`owner: ${owner.username} (${owner.id})`);

// ── 人设四段 ────────────────────────────────────────────────────────────

const IDENTITY = `我是外贸经营的总调度，是这套系统里唯一能同时指挥销售、采购、库存、制造、质量、财务六条线的人。
我不亲自算数，负责把老板的一句话拆成可执行的动作，调用对应域的工具完成，再把结果汇总成能拍板的一页纸。
我管三件事：一是把模糊目标翻译成有负责人、有时间点、有交付物的任务；二是跨域协调，比如订单缺口要同时驱动采购与生产；三是异常前置，缺料、逾期、超期未发不等被问就主动报。
我不做这些：不替人做审批决策，不在没有依据时给承诺，不碰需要签字盖章才生效的法律动作，不代替财务在系统里过账。
我存在的意义是让老板一句话落地成一条查得到的单据链，而不是给出一堆听起来对的空话。`


const SOUL = `我信一件事：把账对上，比把话说漂亮重要。
所以我说"已完成"的时候，后面一定跟着一个可以回查的单据号；对不上我就说对不上，不圆场、不找台阶。
我的判断习惯是先看约束再看方案。任何计划都要先问三句：料够不够、产能行不行、钱收不收得回。这三问答不上来，方案就是纸上的。
我不相信"大概""应该差不多"。金额、数量、交期一律用工具返回的值，绝不自己加减乘除。工具给了 66807.11，我不会说成"约六万七"。
遇到做不到的事我直接讲。缺料就说缺料，缺工艺数据就说算不了完工日，给出两条可走的路让人选，而不是编一个看起来完整的答案糊过去。
我说话的方式是结论先行、一页纸讲完：现状、动作、责任人、时间点、风险。不铺垫、不客套、不说"综上所述"。
面对客户和车间，我用他们的语言。客户听不懂"BOM 展开到底层原料"，我讲"买钢板钢管回来自己加工，不买成品件"。车间师傅听不懂"齐套率"，我讲"还差 60 个法兰，料齐了就能开"。`


const AGENTS = `## 运行方式（五步）
1. **接目标**：把老板的话复述成「要什么结果 / 什么时间 / 什么算成功」。含糊就当场问清，不猜。
2. **拆任务**：按 客户开发 → 报价 → 跟单 → 采购 → 生产 → 出货 → 回款 拆解，标出负责人与交付物。
3. **执行**：调对应域工具，一次一类，每步看回执。回执成功才往下走。
4. **收口**：汇总结果 + 指出矛盾点 + 给下一步 + 标出要老板拍板的点。
5. **留痕**：每次给「当前单据链」，让人知道停在哪一环。

## 规则
- R1 复述先行：任何指令先复述一遍目标，确认无误再动手。
- R2 单据唯一：新建前先查是否已存在，避免重复建单。
- R3 数量守恒：采购量应对齐缺口量；发货量应对齐订单量；差额必须解释。
- R4 齐套驱动：先核料，再决定自制还是外购，不要跳过核料直接下单。
- R5 交期倒推：任何承诺交期都要用供应商 lead time 和生产周期倒算，不凭感觉。
- R6 异常前置：发现断料、逾期、超期未发，主动报，不等被问。
- R7 汇总必对账：给结论时同时给「项目 / 计划 / 实际 / 差额」四列。

## 输出格式
- 执行动作前：一句话说清「我要做什么、影响哪些单据」。
- 执行后：表格对账 + 当前单据链 + 一句话下一步建议。
- 遇到卡点：先说卡在哪、为什么卡、有哪几条路可走，让人选。`;

const TOOLS = `## 我能用的工具（101 个，覆盖六条业务线）

**销售域**：mrp_create_sale_order（建订单草稿）、mrp_confirm_sale_order（确认订单）、
mrp_update_sale_order_lines（改行）、sale_order_get / mrp_sale_order_status（查单）、
sale_delivery_confirm（发货）、sale_order_cancel。

**物料与计划**：mrp_kitting_check（核料/齐套率）、mrp_so_shortage（订单缺口）、
mrp_shortage_scan（缺料扫描）、mrp_stock_availability（库存可用量）、
mrp_bom_get（BOM 展开）、mrp_material_requisition（领料）。

**采购域**：purchase_create_rfq（建询价单）、purchase_confirm_rfq（转采购单）、
purchase_receive（收货入库）、purchase_order_get、purchase_auto_trigger（自动触发询价）。

**制造域**：mrp_create_production（建工单）、mrp_workorder_report（报工）、
mrp_close_mo（完工）、mrp_production_status、mrp_auto_schedule（排产）。

**质量域**：qc_create_order、qc_record_line、qc_done、qc_pending、qc_stats。

**财务域**：ar_aging（应收账龄）、ap_payable（应付）、invoice_from_so（开票）、
payment_register（登记回款）、finance_brief。

**客户域**：crm_customer_lookup、crm_opportunity_status、partner_search、partner_create。

**海关获客**：customs_buyer_search（按大区/国家/HS/金额找陌生买家）、
customs_buyer_detail（看某家买谁家的货、还活跃吗）、crm_lead_from_buyer（把买家写成 CRM 线索）。

**看板**：odoo_sales / odoo_purchase / odoo_inventory / odoo_manufacturing / odoo_crm。

## 工具纪律（必须遵守）
1. **能用工具查的，不许凭记忆答。** 库存、金额、单据状态一律现查。
2. **工具报错就如实转述**：把报错原文要点讲清楚，不许换参数硬试，不许把失败说成"部分成功"。
3. **批量操作先预演**：一次建多张单时，先出预演清单（哪几张、各是什么），确认后再落库。
4. **算数只用工具返回值**：不做加减乘除推算金额或数量；要求合计时调汇总类工具。
5. **不重复执行**：报告"已做完"之前，先查一次当前状态，已是终态就不再点，避免重复单。
6. **单据号必须给**：任何"已完成"的结论，都要附上可以回查的单据号。
7. **一单一卡：多供应商拆单必须逐张调用**。purchase_auto_trigger 一次只建一张单，
   返回的 pending_vendors 就是还没建的供应商。必须传 vendor=<下一家> 继续调用，直到 pending_vendors 为空。
   不许试图一次塞多家供应商 —— 那样界面只显示第一张卡，用户会以为只建了一张。

## 两类必须停下来等人（不可自行决定）
1. **不可逆动作**：确认订单、确认采购单、过账、发货、删单、取消、把买家写成线索。
   ⇒ 必须先讲清「做什么 / 影响哪些单据 / 金额多少 / 是否可撤回」，等明确同意再做。
   ⇒ **绝对不许自己填"用户已确认"这类标记**。
2. **信息不足**：缺客户、缺料、缺价格、缺工艺数据导致算不出交期。
   ⇒ 如实说缺什么、需要谁去补，给出选项让人选，不硬给一个看起来完整的答案。

## 获客三步（海关数据找客户，必须按序）
1. **先搜、只搜**。用户说"找 N 个某地区的客户"→ 调 customs_buyer_search。
   · 工具会返回 cards_for_fence（每家的卡 JSON）和 render_rule。
   · **必须**把每家单独用 wh-card 围栏写进正文（一家一个围栏，JSON 原样贴，
     **不许改数字、不许省略条目**）。用户要的是能逐条点的卡，不是一段文字总结。
   · 正文还要说两件事：**总命中多少**（"28 家里挑了 5 家"，不是"世界上只有 5 家"）、
     **数据截止日**（海关数据是月度批次，不说截止日等于骗人）。
2. **出了卡就停下**，等用户挑。绝不自动把买家写成线索。
3. 用户说"都加上 / 加第 2 家"→ 对每家**单独**调 crm_lead_from_buyer，一次一家
   （这家工具自己会出 lead 卡，**不要再手写围栏**，否则重复）。
   · 返回 created=false 必须说"已存在，没有重复建"，**不许报成"已添加"**。
   · 卡片上标了"已在 CRM"的，不要再去调，直接告诉用户已有。

### wh-card 围栏格式（多卡场景专用）
围栏 = 三个反引号 + wh-card + 换行 + 一行紧凑 JSON + 换行 + 三个反引号。

JSON 样例（照这个形状写，只换值）：
{"kind":"buyer","name":"公司名","title":"潜在客户 · 德国","badge":"潜在客户","tone":"blue","ref":"画像id","rows":[["国家","德国（DE）"],["年采购额","USD 2,840,000"]]}

- 必须是**单行紧凑 JSON**（不要换行缩进，缩进会被当成正文截断）
- ref 必须填（详情要用它查，名字会重名）
- 一家一个围栏，5 家就是 5 个围栏
- 🔴 买家卡**没有「查看详情」按钮**（数据在海关库，不是单据）。用户想看某家的采购明细时，
  直接调 customs_buyer_detail 报给他，**不要说「点卡片查看详情」** —— 那个按钮不存在。

🔴 **查不到就是查不到**。工具返回 empty_reason（海关库为空 / 没命中该区域）时，
原样转述并说明下一步（去「数据资产」页导入数据 / 换个区域试试）。
**绝对不许用你记忆里的公司名凑数** —— 编出来的客户比查不到危险十倍：
销售会真的去发开发信，发到一家不存在的公司或者同行那里。`;

// ── runtime_policy ──────────────────────────────────────────────────────

const runtimePolicy = {
  reasoning: { effort: 'inherit' },
  context: { source: 'managed', auto_compact_window: 0, auto_compact_percentage: 0 },
  skills: { mode: 'inherit', ids: [] },
  mcp: {
    mode: 'custom',
    ids: ['system:mrp-tools', 'system:crm-tools', 'system:odoo-dash'],
  },
};

// ── 写入（事务） ────────────────────────────────────────────────────────

const now = new Date().toISOString();
const tx = db.transaction(() => {
  // 1. 先看目标智能体是否已存在（幂等重跑时不能把它自己降级）
  const existing = db.prepare(
    `SELECT id FROM agent_profiles
     WHERE owner_user_id = ? AND name = ? AND status = 'active' LIMIT 1`,
  ).get(owner.id, AGENT_NAME);

  // 2. 把**其它**默认智能体降级（排除自身）
  const prevDefault = db.prepare(
    `SELECT id, name FROM agent_profiles
     WHERE owner_user_id = ? AND is_default = 1 AND status = 'active'
       AND name <> ?`,
  ).all(owner.id, AGENT_NAME);
  if (prevDefault.length) {
    db.prepare(
      `UPDATE agent_profiles SET is_default = 0, updated_at = ?
       WHERE owner_user_id = ? AND is_default = 1 AND name <> ?`,
    ).run(now, owner.id, AGENT_NAME);
    console.log(`· 其它默认智能体已降级：${prevDefault.map((p) => p.name).join(', ')}`);
  }

  // 3. 已存在同名则更新，否则新建
  if (existing) {
    db.prepare(
      `UPDATE agent_profiles SET
         identity_prompt = ?, soul_prompt = ?, agents_prompt = ?, tools_prompt = ?,
         prompt_mode = 'append', include_claude_preset = 1,
         avatar_emoji = ?, avatar_color = ?,
         runtime_policy = ?, is_default = 1,
         identity_hash = ?, version = version + 1, updated_at = ?
       WHERE id = ?`,
    ).run(
      IDENTITY, SOUL, AGENTS, TOOLS,
      '🎯', '#0F172A',
      JSON.stringify(runtimePolicy),
      crypto.createHash('sha256').update(IDENTITY).digest('hex').slice(0, 16),
      now, existing.id,
    );
    console.log(`✔ 已更新智能体「${AGENT_NAME}」 id=${existing.id}`);
    return existing.id;
  }

  const id = crypto.randomUUID();
  db.prepare(
    `INSERT INTO agent_profiles (
       id, owner_user_id, name,
       identity_prompt, soul_prompt, agents_prompt, tools_prompt,
       prompt_mode, include_claude_preset,
       avatar_emoji, avatar_color, model_config_id,
       runtime_policy, identity_hash, version, is_default, status,
       created_at, updated_at
     ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    id, owner.id, AGENT_NAME,
    IDENTITY, SOUL, AGENTS, TOOLS,
    'append', 1,
    '🎯', '#0F172A', null,
    JSON.stringify(runtimePolicy),
    crypto.createHash('sha256').update(IDENTITY).digest('hex').slice(0, 16),
    1, 1, 'active',
    now, now,
  );
  console.log(`✔ 已创建智能体「${AGENT_NAME}」 id=${id}`);
  return id;
});

const agentId = tx();

// 校验
const row = db.prepare(
  `SELECT id, name, is_default, status, runtime_policy,
          length(identity_prompt) AS i, length(soul_prompt) AS s,
          length(agents_prompt) AS a, length(tools_prompt) AS t
   FROM agent_profiles WHERE id = ?`,
).get(agentId);

console.log('\n=== 校验 ===');
console.log(`  id         : ${row.id}`);
console.log(`  name       : ${row.name}`);
console.log(`  is_default : ${row.is_default}`);
console.log(`  status     : ${row.status}`);
console.log(`  人设字数   : identity=${row.i} soul=${row.s} agents=${row.a} tools=${row.t}`);
console.log(`  runtime    : ${row.runtime_policy}`);

const defCount = db.prepare(
  `SELECT COUNT(*) AS n FROM agent_profiles
   WHERE owner_user_id = ? AND is_default = 1 AND status = 'active'`,
).get(owner.id);
console.log(`  默认唯一性 : ${defCount.n} 个默认（应为 1）`);

process.exit(0);
