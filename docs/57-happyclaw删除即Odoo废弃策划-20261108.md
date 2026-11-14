# 57 · 策划：happyclaw 层「删除 = Odoo 废弃」，废弃数据前台不显示

> 2026-11-08 11:42 用户口径（两条消息合并）：
> ①「不给智能体开删除的工具，但可以给智能体开废弃的工具；对用户来讲废弃就是删除，
> 用户说删除某数据，可以直接废弃就可以，废弃的数据也不需要在前台显示」
> ②「或者我们定义一下在 happyclaw 层删除 = odoo 废弃，废弃的数据在 happyclaw 不显示」
>
> **状态：策划 v1，11:50 复核后发现根本性缺陷（见 §9），P2/P3 设计需修订后再实施。**
> 本轮只做只读核实 + 写本文档；**没有改任何产品代码，没有上传，线上零变化**。
> ⚠️ §2.2 的 G6 与 §4「`active=false` = 废弃」的假设**已被证伪**，不要按 v1 直接开发。

---

## 一、口径定义（建议写成平台契约，一处定义全端遵守）

| 词 | happyclaw 层含义 | Odoo 层动作 | 数据是否还在 |
|---|---|---|---|
| **删除**（用户/智能体口中） | **废弃**（软删）的同义词，不另设语义 | 按实体走 `active=false` 或 `state=cancel` | **在**，留痕可撤销 |
| 废弃 / 作废 / 归档 / 停用 | 同一件事的不同中文说法，统一收敛到「废弃」 | 同上 | 在 |
| 物理删除 / `unlink` / `DELETE` | **平台不提供**，不是"权限不够"，是"没有这个能力" | 不允许 | 不在（禁止） |

三条硬约束：

1. **不给智能体删除工具** ⇒ 网关无 `DELETE`，万能通道无 `unlink`，不是加 `confirm` 门就算合规。
2. **用户/智能体说「删除」→ 直接映射到废弃**，不反问、不解释、不回"删除必须由人工在页面上点"。
3. **废弃数据 happyclaw 前台默认不显示**；数据本体留在 Odoo，保留撤销（`/unvoid` / `restore`）与审计入口。

红线：**可撤销**。用户说"废弃就是删除"是交互语义，不是数据语义；工程上绝不物理删，否则误操作无法恢复、历史单据断链。

---

## 二、现状盘点（2026-11-08 只读实测，线上 `:3010` + 本地源码）

### 2.1 已经做对的（约 80%）

| # | 位置 | 现状 |
|---|---|---|
| 1 | `src/platform-api.ts:11-18` / 线上 `dist/platform-api.js` | Verb 白名单 `GET/POST/PATCH/PUT`，**DELETE 永久拒绝**，注释「删除不可逆，必须人工在页面上点」 |
| 2 | `platform-api.ts:234-239` `ENDPOINT_CATALOG` | 询盘 / 报价 / 订单三类已有 `/void` + `/unvoid`，note 明写「**不删除**」 |
| 3 | `docs/45`（11-06 拍板「只作废不删」） | 作废 = Odoo `action_cancel` + 本地 `voided_at / void_reason / void_prev_status` 留痕，撤销走 `action_draft`；已开票/已发货拒绝，已确认单需管理员 |
| 4 | `services/crm-odoo.ts:968-977` | 客户软删 = `crm.lead write {active:false}`，注释「绝不物理 unlink，保审计」；`restoreCustomer()` 可恢复 |
| 5 | `routes/trade.ts:212-226,370-404` + `web/.../OrderCenterPage.tsx:241-259` | `voided = hide / all / only` 三态，**默认 `hide`** |
| 6 | `routes/erp-odoo-execute.ts:45-55` | 万能通道把 `unlink` 划为 `irreversible` 档，无 `confirm:true` 返回 400 |

线上存量实测：`sale_order state=cancel` **6**、`crm_lead active=false` **1**、`res_partner active=false` **11**、`product_template active=false` **0**、`purchase_order cancel` **0**。
`/api/erp/partners` 返回 42 家、`active=false` 行 **0** ⇒ Odoo `active_test` 默认过滤生效，废弃供应商已不显示。

### 2.2 六个真实缺口 / 自相矛盾处

| # | 问题 | 证据 | 严重度 |
|---|---|---|---|
| **G1** | **「删除=归档」注释与实现相反**。`archivePartner()` / `archiveProduct()` 是**先 `unlink` 真删**，只有被单据引用导致失败才 fallback `active=false`。无引用时数据真没了，函数名却叫 archive | `erp-odoo.ts:357-359`（铁律 2）vs `:563` / `:824` | 🔴 高，直接违反口径 |
| **G2** | **智能体仍有硬删后门**：万能通道 `POST /api/erp/odoo/execute` 的 `unlink` 带 `confirm:true` 即放行，且目录 note 主动教智能体「`unlink` 删(必须 confirm:true)」 | `erp-odoo-execute.ts:455-460`、`platform-api.ts:329`（线上 `:291`） | 🔴 高，与「不给删除工具」矛盾 |
| **G3** | **没有「删除意图 → 废弃」语义映射**。智能体收到"删除 X"时，DELETE 被 400 拒绝后无兜底路由；目录里只有各 `/void` 条目，无一条规则说明"用户说删除就调它" | 全仓搜 `删除.*作废` 无命中；`platform-api.ts:457` 拒绝文案 | 🔴 高，用户体感直接失败 |
| **G4** | **前端仍叫「删除」且语义不定**：ERP 页「删除供应商 / 删除产品」确认框写「确定删除…存在关联单据时无法删除」，实际有时真删有时归档 | `ErpPage.tsx:1127,1150-1157,1848-1855`；订单中心却在 `:2847` 强调「作废不是删除」 | 🟡 中，同一系统两套说法 |
| **G5** | **前台仍保留作废筛选入口**：「含作废 / 只看作废」，与今天「废弃数据不需要在前台显示」有出入（11-07 是用户自己要求「单独筛选才出现」） | `OrderCenterPage.tsx:241-258,1321` | 🟡 口径待拍板 |
| **G6** | ~~客户 domain 显式绕过 active_test，建议去掉 `[true,false]`~~ 🔴 **11:50 撤销此建议：这是业务必需**。`crm.lead active=false` 同时是「搁置流失」阶段的编码（`docs/39:70`），看板要显示流失客户才故意把 inactive 一起捞回来。按 v1 去掉 domain 会把正常业务数据藏掉，见 §9-R1 | `crm-odoo.ts:628-631, 317-319`；`CrmPage.tsx:1509` | 🔴 **v1 设计错误** |

---

## 三、目标架构：三层契约

```
用户/智能体说「删除 X」
        │  L1 语义层：统一动词表，删除 → 废弃（不反问）
        ▼
happyclaw 废弃入口（按实体一个动词：POST /{entity}/{id}/void）
        │  L2 执行层：查映射表 → Odoo 原生废弃手段，永不 unlink
        ▼
Odoo：active=false  |  action_cancel / state=cancel  |  红冲（会计）
        │  L3 展示层：读链路统一带废弃过滤
        ▼
happyclaw 前台列表：默认不含废弃数据（后台/审计可显式 include_voided）
```

**L1 语义层**（当前完全缺失，最小改动收益最大）
- 在 `platform-api.ts` 的 `__catalog__` 目录头 + 工具描述里写一条平台级规则：
  「本系统没有删除。用户说删除/去掉/清掉/不要了 → 调用对应实体的 `/void`；不要尝试 DELETE，不要用 `unlink`」。
- 网关兜底：`method === 'DELETE'` 或目录命中 `delete` 类端点时，**不再只返回 400**，改为返回带 `hint.action` 的指引，直接给出可调用的 `/void` 路径（AI 可自愈，无需人工）。
- 智能体侧不新增工具，只改描述与兜底文案 ⇒ 不动模型、不动 prompt 模板，风险最低。

**L2 执行层**
- 新增一处「废弃映射表」常量（单一真相源），按实体声明：`voidMethod` / `restoreMethod` / `odooModel` / `odooCall`。
- 所有删除类入口收敛到它；`archivePartner` / `archiveProduct` 去掉 `unlink` 分支，恒走 `active=false`（G1）。
- 万能通道把 `unlink` 从「`confirm` 门」升级为**硬禁止**（403 + hint 指向 `/void`），并同步改目录 note（G2）。
- 🔴 例外白名单：测试数据清理脚本、Odoo 后台人工操作不在此约束内（脚本走独立服务账号，不经过智能体网关）。

**L3 展示层**
- 读链路统一：所有 Odoo `search_read` 默认带废弃条件；`active` 类实体靠 `active_test`（已生效，别再写 `[true,false]`），`state` 类实体显式排除 `cancel`。
- 🔴 **不能简单过滤 `state=cancel`**：`doc-source.ts:219-220,430` 把「Odoo 中 cancel 且无本地询盘扩展行」当作询盘兜底来源，之前修过「同一张作废单在询盘页与订单页重复计数」的 bug。改过滤必须连桥接行判定一起回归。
- CRM：去掉 `['active','in',[true,false]]`（G6），或保留但前端按 `active` 字段隐藏，二选一。
- 前台不给「查看废弃」入口（按今天口径）；**后台/审计保留 `include_voided=true`**，用于撤销与对账。

---

## 四、Odoo 实体废弃映射（线上 `ir_model_fields` 实测，非推测）

| 实体 | 有 `active` | 有 `state` | 废弃手段 | 撤销 | 硬约束 |
|---|:---:|:---:|---|---|---|
| `crm.lead` 客户 | ✅ | ❌ | `write {active:false}` | `active:true` | 已有实现 |
| `res.partner` 供应商/往来单位 | ✅ | ❌ | `write {active:false}` | `active:true` | 被单据引用时 Odoo 本就不许 `unlink` |
| `product.template` 产品 | ✅ | ❌ | `write {active:false}` | `active:true` | 同上 |
| `sale.order` 询盘/报价/订单 | ❌ | ✅ | `action_cancel` | `action_draft` | 已开票/已发货拒绝；已确认单需管理员 |
| `purchase.order` 采购单 | ❌ | ✅ | `action_cancel` | `action_draft` | 已收货需先退货 |
| `account.move` 发票 | ❌ | ✅ | **红冲**（`action_reverse`），不是删也不是简单作废 | 不可撤销 | 会计凭证不能物理删；已有收款记录先撤销收款（`erp-odoo-invoices.ts:485-499`） |

> 🔴 **11:50 修订警告**：这张表描述的是「Odoo 能做什么动作」，**不等于「用什么判定废弃」**。
> `active=false` 和 `state=cancel` 都已被业务语义占用（流失 / 订单取消），不能拿来当废弃标记，
> 否则「前台不显示」会连带隐藏正常业务数据。判定标记必须独立，见 §9-R1。
> 会计走红冲、不能一刀切，这一点仍然成立。

---

## 五、分期实施（每期独立可上线、可回退）

| 期 | 内容 | 改动面 | 风险 | 验收要点 |
|---|---|---|---|---|
| **P0 止血** | 关掉 `unlink` 后门（G2）；`archivePartner/Product` 恒归档不真删（G1） | `erp-odoo-execute.ts`、`erp-odoo.ts`、`platform-api.ts` 目录 note | 低 | 万能通道 `unlink` 带 confirm 也 403；删除供应商后 pg 里行仍在且 `active=false` |
| **P1 语义统一** | 加「删除→废弃」映射表 + 网关兜底 hint + 目录头规则（G3）；前端文案「删除」→「废弃」（G4） | `platform-api.ts`、一个新增常量文件、`ErpPage.tsx` | 中 | 智能体说「删除 XX」能自动落到 `/void`；全站不再出现「删除成功」 |
| **P2 展示统一** | 读链路废弃过滤（含 G6）、订单中心筛选入口按拍板结果处理（G5） | `doc-source.ts` / `order-source.ts` / `crm-odoo.ts` / 前端 | **中高**（有重复计数前科） | 见下节验收矩阵 |
| **P3 可选** | 后台「废弃箱」：管理员查看/批量撤销/审计追溯 | 新增页面 | 低 | 用户今天口径是「前台不显示」，P3 属后台能力，**需单独批准** |

**发布流程**（用户 11-07 约定，不可省）：本地构建 + `node --check` + Node 文件集合比对 → 上传（tar md5 + 逐文件 md5）→ 先备份 + 原子替换 → 探活 + 失败自动回滚 + `--check` 已验证的一键回滚脚本。

---

## 六、验收矩阵（P2 必须逐格跑）

| 场景 | 期望 |
|---|---|
| 作废一张询盘 / 报价 / 订单 | Odoo `state=cancel`、本地留 `voided_at`、行**未物理消失**、前台三个页签默认都看不到 |
| 废弃客户 / 供应商 / 产品 | Odoo `active=false`、pg 行仍在、前台列表不含、`/api` 返回不含 `active=false` 行 |
| 同一张 cancel 单 | **不重复**出现在询盘页与订单页（回归 `doc-source.ts` 桥接行 bug） |
| 撤销废弃 | `/unvoid` / `restore` 后重新出现在前台，状态与作废前一致 |
| 智能体说「把 XX 删掉」 | 不报 400「删除必须人工点」，自动落到对应 `/void`，返回话术讲「已废弃」 |
| 智能体走万能通道 `unlink` | 403 + 提示改用废弃；即使带 `confirm:true` 也不执行 |
| 已开票 / 已发货订单、已收款发票 | 拒绝废弃并给明确原因，不静默成功 |
| 跨角色 | 业务岗 / 职能岗 / admin 看到的前台隐藏行为一致（`data_scope` 只影响范围，不影响废弃过滤） |

---

## 七、风险与红线

1. 🔴 **别把「前台不显示」做成「读不到」**：历史单据详情、对账、审计、撤销入口仍需能按 id 读到废弃行；过滤只加在**列表 domain**，不加在单行 `read`。
2. 🔴 **`state=cancel` 在 `doc-source.ts` 是询盘兜底数据源**，改过滤极易造成单据整片消失或重复计数，必须带桥接行回归。
3. 🔴 **会计凭证例外**：发票只能红冲，把它塞进统一的 `action_cancel` 会破坏账务。
4. 🔴 **Odoo 组/记录规则不解决这件事**：引擎用共享 `waimao_api`(uid=5, Administrator) `execute_kw` 直读，`ir.rule` 对它绕过（详见 `docs/55`）。本策划是引擎侧契约，与 Odoo 权限真相源是两条独立线，不要混做。
5. **废弃原因留痕**：`/void` 已有 `reason`；`active=false` 类实体目前**没有原因字段**，推广时需补（本地扩展表或 Odoo `message_post`）。
6. **存量数据**：现有 6 张 cancel 单 + 11 个停用 partner + 1 个停用 lead，改口径后它们应当继续隐藏，不要误"恢复"。

---

## 八、待用户拍板（这 6 项不确认就不动代码）

| # | 问题 | 建议默认 |
|---|---|---|
| 1 | 「前台不显示」是**彻底移除**「含作废 / 只看作废」筛选，还是**只保留默认隐藏**（11-07 你要求过「单独筛选才出现」）？ | 保留三态但默认隐藏，避免与旧需求打架；若确认「彻底不显示」再删入口 |
| 2 | 管理员后台要不要「废弃箱」（查看 / 撤销 / 审计）？今天口径是前台不显示 | 要，但放 P3、单独批准 |
| 3 | 「删除」文案是否全站改成「废弃」（含 ERP 页确认框）？ | 改，否则用户仍以为能真删 |
| 4 | 废弃范围是否本期就覆盖客户 / 供应商 / 产品 / 发票，还是先只做三类单据 + 关后门？ | 先 P0+P1，P2 再推广 |
| 5 | 万能通道 `unlink` 是**硬禁止**还是保留给「人工在 Odoo 后台」？ | 对智能体硬禁止；人工走 Odoo 界面，不经过网关 |
| **6** | **是否引入 happyclaw 独立废弃标记**（不复用 `active` / `state`）？这是 §9-R1 的前提 | **必须引入**，否则方案会误伤业务数据；P2 因此要重做 |

---

## 九、设计复核：v1 的风险与问题（2026-11-08 11:50）

用户问「这样设计有什么风险、问题吗」后逐条实测复核。**结论：P0/P1 基本成立，P2 的过滤设计有根本缺陷，不能直接开发。**

### R1 🔴 根本缺陷：把已被业务占用的状态位当成「废弃位」

v1 假设 Odoo 的 `active=false` / `state=cancel` 是干净的废弃标记，**实测不是**：

| 字段值 | 已被谁占用 | 证据 |
|---|---|---|
| `crm.lead active=false` | **「搁置流失」阶段**（正常业务状态） | `docs/39:70`「流失\|丢失\|丢单\|搁置\|作废\|放弃\|lost → 第一档 + `active=false`」；`crm-odoo.ts:317-319, 786-789, 910-913` 改阶段时写；`CrmPage.tsx:1509` 看板特意区分流失 |
| 同一个 `active=false` | `archiveCustomer()` 的软删 | `crm-odoo.ts:968-972`，**写的完全是同一个字段同一个值** |
| `sale.order state=cancel` | 「订单取消」业务事件，会进 Odoo 销售分析/取消率 | `action_cancel` 是标准业务动作；11-07 清 S00091/92 脏数据也是标「已取消」 |

线上唯一一条 inactive lead（id=63「BDR客户询价01」，`probability=98.1`）**不是**流失路径产生的（流失应写 `probability=0`），说明这个字段已经被两种语义混写，无法反推。

**后果**，三条都真实：
1. 按「废弃不显示」一刀切 ⇒ **把「搁置流失」客户和真实取消订单一起藏掉**，销售看板、丢单分析直接失真。
2. `restoreCustomer()` 会把一个「搁置流失」客户复活成 `active=true`，但阶段仍是流失 ⇒ 正是 `docs/39 §4.3` 专门修过的「两个字段打架」。
3. 把「用户误建脏数据想删掉」记成 `cancel` ⇒ **取消率/丢单报表长期被污染**，且 Odoo 侧无法区分。

**v1 里 G6 建议「去掉 `['active','in',[true,false]]`」因此是错的，已在 §2.2 撤销。**

✅ **修正方向**：happyclaw 侧引入**独立废弃标记**作为唯一判定依据 —— 三类单据已有本地 `voided_at`，其他实体补 `hc_voided_at / hc_void_reason / hc_voided_by` 扩展列（或 Odoo 自定义字段 `x_hc_voided`）。
Odoo 的 `active=false` / `action_cancel` 只作为**必要的业务动作**照做，但「前台是否显示」只看 happyclaw 标记：
`废弃 = hc_voided_at IS NOT NULL`；`流失客户 = active=false 且 hc_voided_at IS NULL` ⇒ 照常显示。
这样 §3-L3 的读链路过滤条件也要从「过滤 active/state」改成「过滤 happyclaw 标记 + 桥接行」，**P2 需重新设计**。

### R2 🔴 L1 语义映射挡不住「改字段式删除」

智能体完全可以绕过 `/void`：用万能通道 `write {active:false}` 或 `write {state:'cancel'}` 静默改状态 —— 这在 `erp-odoo-execute.ts` 属于 **L2 写档，直接放行**，不留 `void_reason`、不触发业务留痕、用户也看不到「已废弃」回执。
目录头写一句「本系统没有删除」只是劝导，不是强制；DELETE 的兜底 hint 只覆盖显式 DELETE。

✅ 修正：复用 `platform-api.ts` 已有的 `isDestructive()`（`DESTRUCTIVE_FALSE_KEYS` / `DESTRUCTIVE_STATUS_VALUES`）把这类写也纳入 428 confirm 门，并要求带 `reason`；或干脆在 L2 层禁止直接写 `active` / `state`，强制走 `/void`。

### R3 🟠 后门没有结构化审计，关之前先补

`erp-odoo-execute.ts` 全文只有 `logger.info/warn`，**未见 `biz_audit_log` 落库**；`platform-api.ts:18` 声称的「全量审计」写入在 IPC 调用侧，两条通道不是一回事。
⇒ 现在通过万能通道做的 `unlink` / `active:false` **没有可追溯的结构化记录**。P0 若只把 `unlink` 改成 403 而不补审计，历史删除仍然查不到，出事无法定责。

### R4 🟠 过滤必须下推到 Odoo domain，不能先分页再过滤

`crm-odoo.ts:638` `limit: opts.limit ?? 200`、`:983` `limit: 1000`；`/api/business/crm/customers` 实测返回 999 条，已顶到上限。
若把废弃过滤加在 JS 层（`Array.filter`），会**先取满 limit 再筛掉废弃行**，导致页面条数变少、后面的正常数据翻页翻不到。
✅ 修正：过滤条件写进 `search_read` 的 domain；`state=cancel` 的处理仍要带 `doc-source.ts` 桥接行回归（§7.2）。

### R5 🟠 撤销权限无依据：留痕缺 `voided_by`

`db.ts:4793-4805` 只加了 `voided_at / void_reason / void_prev_status`，**没有操作人**。
⇒ 无法做「只能撤销自己废弃的」，误删后连谁删的都查不出；`active=false` 类实体（客户/供应商/产品）连 `reason` 都没有。
（好的一面：`trade.ts:783` 重复作废幂等、`:860` 撤销幂等，这两处不用改。）

### R6 🟡 本项目特有的生效链坑

`platform_api` 是 IPC 工具（`index.ts:12262, 12699`），工具描述/规则在容器侧注册，不在 `platform-api.ts` 里。
若把「删除→废弃」写进 persona prompt，按项目红线 **改 `agent-prompts.ts` 后必跑 `seed-agent-persona.ts --tenant=default --discipline-only`，否则零生效**。
✅ 更稳的做法：规则放在 `platform-api.ts` 的运行时返回（`__catalog__` 头 + 兜底 hint），不依赖 prompt 重新灌库。

### R7 🟡 产品信任：话术不能说「已删除」

用户听到「已删除」，数据其实还在 Odoo；将来在 Odoo 界面或报表里又看到，会认为系统在骗人。
✅ 统一回「已废弃，可在后台恢复」，并与 §8 第 2 项的后台废弃箱配套；否则「不显示」= 数据凭空消失，对账时数字对不上也无从解释。

### 复核后的分期调整

| 期 | 调整 |
|---|---|
| P0 | **仍可做**（关 unlink 后门 + 恒归档），但**先补 R3 审计**；这两项不依赖废弃标记，风险低 |
| P1 | **仍可做**（语义映射 + 文案），但按 R2 补上「改字段式删除」的拦截，按 R6 走运行时 hint 而非 prompt |
| P2 | 🔴 **暂停，重新设计**：先落 R1 独立废弃标记 + 存量数据打标（区分「业务取消/流失」与「用户删除」），再做 R4 domain 下推与过滤 |
| P3 | 后台废弃箱依赖 R5 的 `voided_by`，顺带补齐 |

---

## 附：本轮核实用到的关键位置

- `src/platform-api.ts:11-18, 40, 44-69, 210-246, 329, 440-460, 492-503`
- `src/routes/erp-odoo-execute.ts:15, 40-55, 440-460`
- `src/services/erp-odoo.ts:350-359, 552-570, 812-830`
- `src/services/crm-odoo.ts:317-319, 580-592, 628-638, 786-789, 910-913, 968-977, 983`
  （`active=false` 双语义、`limit` 分页）
- `src/db.ts:4793-4805`（作废留痕三字段，无 `voided_by`）、`src/routes/trade.ts:783, 860`（幂等）
- `src/index.ts:12262, 12699`（`platform_api` 为 IPC 工具）、`src/routes/erp-odoo-execute.ts:473,519`（仅 logger，无结构化审计）
- `docs/39:70, 87-91`（流失 = `active=false`；字段联动）
- `src/routes/trade.ts:209-226, 370-404`
- `src/services/business/doc-source.ts:219-220, 265, 430, 459-462`
- `web/src/pages/OrderCenterPage.tsx:241-259, 555, 1321, 2847`；`ErpPage.tsx:1127,1150-1157,1848-1855`
- `docs/34`（万能通道 L1/L2/L3 分档）、`docs/42` 附录 D（只作废不删）、`docs/45`（作废实施）、`docs/50`（作废过滤）、`docs/55`（Odoo 权限策划）
