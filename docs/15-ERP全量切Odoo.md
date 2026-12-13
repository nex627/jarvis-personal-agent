# ERP 全量切 Odoo（第三期 · 收尾）

> 🗄 **上一代历史材料（docs/00–86）**：仅作历史留档，不是本平台的现行依据。现行口径见 [`docs/README.md`](README.md)。


> 时间：2026-11-04 21:00–22:20
> 范围：订单 / 发货 / 发票 / 收款 / 采购 / 收货 / 库存流水 / 经营总览 / 批量导入 / 报价导出
> 结论：`/api/erp/*` **全部 47 个端点已走 Odoo**，本地 `erpRoutes` 一行未改（保留作回滚）
> 验证：**152 项断言全通过**（新增 66 + 回归 86）

---

## 1. 覆盖清单（本地 erpRoutes 的 47 个端点全部有了 Odoo 实现）

| 域 | 端点 | Odoo 落点 |
|---|---|---|
| 往来单位 | GET/POST/PUT/DELETE `partners`、`claim`、`release` | `res.partner` |
| 产品 | GET/POST/PUT/DELETE `products`、`claim`、`release`、`import` | `product.template` |
| 供应商价格 | GET/POST/PUT/DELETE `supplier-prices` | `product.supplierinfo` |
| 报价单 | GET/POST/PUT/DELETE `quotations`、`price-preview`、`reprice`、`convert`、`export.csv` | `sale.order` |
| 销售订单 | GET/POST/PUT/DELETE `orders`、`claim`、`release`、`ship` | `sale.order` + `stock.picking` |
| 发票 | GET/POST/PUT/DELETE `invoices`、`claim`、`release`、`payment` | `account.move`（out_invoice） |
| 收付款 | GET/POST/DELETE `payments` | `account.payment` |
| 采购单 | GET/POST/PUT/DELETE `purchase-orders`、`claim`、`release`、`receive` | `purchase.order` + 收货单 |
| 库存 | GET `stock`、GET/POST/DELETE `stock/moves` | `stock.quant` / `stock.move` / `stock.picking` |
| 总览 | GET `stats` | 实时聚合 `sale.order` / `account.move` / `stock.move` |
| 其它 | POST `spec/parse`、GET `products/import-template`（静态 CSV，仍走本地） | — |

新增文件（后端）：

```
src/services/erp-odoo-orders.ts     销售订单 + 发货 + 转订单
src/services/erp-odoo-purchase.ts   采购单 + 收货
src/services/erp-odoo-invoices.ts   发票 + 收付款
src/services/erp-odoo-stock.ts      库存余额 / 流水 / 手工出入库 / 反向调整
src/services/erp-odoo-misc.ts       经营总览 / 规格解析 / 批量导入
src/routes/erp-odoo-ops.ts          上述域的 HTTP 端点
src/routes/erp-odoo-misc.ts         stats / spec / import / CSV
```

挂载顺序（`src/web.ts`，先注册者优先）：

```ts
app.route('/api/erp', erpOdooRoutes);       // 基础域（伙伴/产品/价格/报价）
app.route('/api/erp', erpOdooOpsRoutes);    // 订单/采购/发票/收付款/库存
app.route('/api/erp', erpOdooMiscRoutes);   // 总览/解析/导入/CSV
app.route('/api/erp', erpRoutes);           // ← 本地版，已不再命中任何路径
```

---

## 2. 六个「必须丢字段」的取舍（不是懒，是 Odoo 真没有）

| 本地字段 | Odoo 现实 | 处置 |
|---|---|---|
| 订单 `status`（6 个） | `sale.order` 只有 draft/sent/sale/cancel，**没有 done** | 派生：`delivery_status`=full/partial/started → 已发货；有进行中生产工单 → 生产中；其余 → 已确认 |
| 采购 `status`（已入库/已完成） | `purchase.order` 只有 draft/sent/to approve/purchase/cancel | 按行 `qty_received` 派生 |
| 发票 `status`（4 个） | `state` × `payment_state` 两维 | 映射：cancel→已作废，paid→已付清，partial/in_payment→部分付款，其余未付款 |
| 发票 `paid_amount` | 无此字段 | `amount_total - amount_residual` 派生，**永不写入**（避免两套账） |
| 采购 `paid_amount` | 同上 | 汇总该单的供应商账单已核销额 |
| 收款 `method`（T/T、L/C…） | `account.payment` 无此字段 | 并入 `memo`，并回 warning 说明 |
| 报价行 `spec/std/material` | 行项只有 `name` 一个自由文本位 | 创建时拼进 `name`；导出 CSV 时这三列留空（**不硬拆**，拆错比留空更误导） |

### 运费为什么必须挂产品（本次最大的坑）

本地 `freight_amount` 是头级数字，早先实现成「追加一行无产品的文字行」。看着能用，**一按「转订单」就炸**：

```
odoo.exceptions.UserError — 部分订单行缺少产品，请修正后再继续。
```

原因：`action_confirm` 要按行生成库存动作与开票计划，无产品行给不出这些。修法：

1. 建一个内部服务产品 `FREIGHT`（type=service，不影响库存）；
2. 运费行与所有「纯文字行」都挂到它上面，**行名保留用户写的内容**；
3. 转订单前再兜底一次：把历史报价里的无产品行补挂上去（并提示补了几行）；
4. 读回时按**行名**识别运费（不再依赖「无 product_id」，那个判据已经不成立）；
5. `reprice` 跳过 FREIGHT 行 —— 否则一重算就把运费金额刷成供应商成本价；
6. `listProducts` 过滤掉 FREIGHT —— 否则它会出现在产品下拉里被当成可售商品误选（实测把重算用例都带偏了）。

---

## 3. 四个「故意拒绝」的操作（宁可报错，不假装成功）

| 操作 | 行为 | 为什么 |
|---|---|---|
| 删除已发货订单 | 400「已发货，不能删除」 | 已有出库流水，删了库存账就断了 |
| 删除已过账发票 | 未收款 → **作废**（留痕）；已收款 → 400 | 会计凭证不能物理删除；有核销要先冲销 |
| 重复发货 | 400「已全部发货」 | `delivery_status=full` 时 Odoo 不报错，只是不动 —— 不查就会给出「已出库」的假提示 |
| 删除库存流水 | **生成反向调整**，原流水保留 | 已过账流水是库存账凭证；反向单据才能同时表达「货退回去了」和「账要能查」 |
| 删除已入库采购单 | 400 | 库存已增加，删单会让入库单变孤儿 |

> 判据一条：**能被 Odoo 拒绝的事，就不要在前端假装成功**。
> 这期所有 400 的 message 都是可以直接展示给用户的中文句子。

---

## 4. 这一期踩到并修掉的 5 个 bug（都很隐蔽）

### ① 向导类按钮的 `context` 传错位置

```ts
// ❌ 报 BaseModel.create() takes 2 positional arguments but 3 were given
odooCallKw('account.payment.register', 'create', [vals, ctx]);
// ✅ context 必须走 kwargs（第 4 个参数）
odooCallKw('account.payment.register', 'create', [vals], { context: ctx });
```

收款一开始全挂在这里：金额、状态、核销一个都没动，但接口返回 200（向导没跑，后面也没校验）。

### ② `button_*` 只返回向导，必须跑完再回读

`button_validate` 在部分数量 / 有回单时返回的是 `stock.backorder.confirmation` 的 action dict，
不是「已完成」。统一封装 `runWizardIfAny()`：识别 4 种向导 → `create` + `process`，然后**回读 state 才算数**。

### ③ 产品模板 id ≠ 变体 id

引擎前端所有主键是 `product.template.id`（产品页读模板），而销售行/采购行/发票行的 `product_id`
要的是 `product.product.id`。两张表各有自己的序列 —— 本库恰好相等过，一旦出现多变体就会**把价格挂到别的产品上**。
统一 `resolveVariantOfTemplate()` 翻译并缓存，四个写路径全部改走它。

### ④ 前端「整单提交」导致改备注被判成改明细

前端保存传的是整个对象（含 `lines`）。如果后端「带 lines 就拒绝」，用户连改个备注都会被拦。
改法：**比对**（产品/名称/数量/单价）而不看字段是否存在；只有真变了才拦。

### ⑤ 静默归零比 502 更危险

`/api/erp/stats` 原实现是 SQL 聚合本地表。数据切走后这些表是空的 —— 页面会显示「本月销售 0」，
不报错、不告警。同样的问题出现在 `/api/erp/stock`：旧实现返回 `items`，而前端读 `stock`，
页面直接空表。两处都已重写成读 Odoo，并**按前端真实字段名返回**。

---

## 5. 验证（152 项断言）

```
test-erp-write.mjs        41 / 41   往来单位·产品·供应商价格（回归）
test-quotation.mjs        27 / 27   报价单 + 运费还原 + 港口（回归）
test-reprice.mjs          11 / 11   按供应商价重算（回归）
test-price-preview2.mjs    7 /  7   报价试算换算（回归）
test-erp-ops.mjs          66 / 66   本期新增（全链路）
```

`test-erp-ops.mjs` 的 66 项（都是**回读 Odoo 状态**，不是只看 200）：

```
① 总览      本月销售非空 / 订单状态含已发货 / 库存产品数>0 / TOP 客户非空
② 库存      stock 数组形状正确 / DN200 期末=0 / 流水含入库+出库 / 产品 id 为 odoo:
③ 订单      S00002 在列表且已发货 / 未税 66807.11 / 详情 6 行 / 报价列表不含它
④ 新建订单  201 + 已确认 + 合计 2500 / 整单回存只改备注成功 / 发货后每行 qty_delivered=qty
             / 重复发货 400
⑤ 发票      从订单开票 201 + 拿到 INV/2026/xxxxx / 金额 2500 / 未付款
             / 部分收款 1000 → 部分付款 / 超额 400 / 补收 1500 → 已付清
             / 收付款列表回读到发票号与方向
⑥ 采购      新建已确认 / 收货后=已完成 / 已收=3 / 库存 +3（回读 quant）
⑦ 转订单    200 + 转出订单号 / 重复转 400 / 出现在订单列表 / 从报价列表消失
⑧ 其它      规格解析出 DN200+B16.5 / 导入 1 新增 1 更新 1 跳过 / CSV 含港口且 Content-Type 正确
```

---

## 6. 验证产生的测试单据（需要清理时看这里）

跑完用例会在 Odoo 里留下这些（**只影响演示数据的整洁度，不影响功能**）：

| 类型 | 单据号 | 处理建议 |
|---|---|---|
| 销售订单 | S00015 / S00018 / S00021（及转单生成的 2 张） | 已发货，需先退回/取消出库单才能删 |
| 发票 | INV/2026/00001（未付款） / 00002、00003（已付清） | 已付清的需先撤销收款 |
| 采购单 | P00014 / P00015 / P00016（均已收货） | 已入库，需先取消入库单 |
| 收付款 | 对应上面发票的 4 笔 | 随发票一起处理 |
| 产品 | `OPS-IMP-*` ×3、`FREIGHT`（运费服务产品） | 前者**已归档**；FREIGHT 必须保留 |
| 报价单 | 若干 `OPS` 测试报价 | 直接删（草稿态） |

> 正式上线前建议**整库重来**：`docs/13` §6 的验收数据清理清单 + 上面这张表一起做，
> 比逐单冲销可靠得多。测试脚本本身是幂等的（SKU 随机、单号自动生成）。

---

## 7. 回滚

```ts
// src/web.ts：注释掉这三行即可整块回落到本地 SQLite 版
app.route('/api/erp', erpOdooRoutes);
app.route('/api/erp', erpOdooOpsRoutes);
app.route('/api/erp', erpOdooMiscRoutes);
```

本地 `src/routes/erp.ts`（47 个端点）**一行未改**，本地表也一条未删。
注意：回滚后只能看到切换**之前**的本地数据，切换之后在 Odoo 里产生的单据页面上看不到。

---

## 7.5 数据对账（2026-11-04 22:10）

用户问「ERP 显示应收 2500，跟 Odoo 对得上吗」→ 做了**全量对账**（不是抽查）：先把 Odoo 原始表逐条导出
（`reconcile-truth.py` → `/tmp/odoo-truth.json`），再调引擎接口逐项比（`reconcile-api.mjs`）。
**36 项断言全过。**

| 项 | Odoo 原始 | 引擎接口 | 结果 |
|---|---|---|---|
| CRM 客户（crm.lead 有效） | 1 | 1 | ✅ |
| 往来单位（customer/supplier_rank>0） | 6（客户 1 / 供应商 5） | 6（1 / 5） | ✅ |
| 销售订单（state=sale） | 10 张 / 未税 83,307.11 | 10 张 / 83,307.11 | ✅ 逐单金额一致 |
| 订单状态派生 | delivery_status | 已发货/已确认 | ✅ 逐单一致 |
| 采购单 | 10 张（全部已收货） | 10 张（已完成） | ✅ 金额+状态一致 |
| 发票（out_invoice） | 5 张 | 5 张 | ✅ |
| **应收余额** | CNY 2,500 | CNY 2,500 | ✅ 逐张总额/已收一致 |
| 收付款 | 8 笔 / 收款 10,000 | 8 笔 / 10,000 | ✅ |
| 库存（8 个 storable 产品） | quant 8 行 | 8 个 | ✅ 逐产品数量一致 |
| 库存流水 | 38 条 done | 38 条 | ✅ |
| 待开票（invoice_status=to invoice） | 70,807.11 | 70,807.11 | ✅ |

### 应收 2,500 是怎么来的（容易被误判为"漏了"）

```
已确认订单 10 张，未税合计 83,307.11
  ├─ 已开票 5 张  → 应收
  │    ├─ INV/2026/00001  2,500  未收  ←★ 应收就是这一张
  │    └─ INV/...02~05   各 2,500  已收清（收款 10,000）
  └─ 未开票 5 张  → 待开票 70,807.11
       ├─ S00002  66,807.11  ← 验收大单，已发货但没开票
       └─ S00019/22/39/42  各 1,000
```

**应收 ≠ 销售额**。S00002 那 66,807.11 没开票，所以不在应收里 —— 这是会计口径正确的表现，
不是数据丢失。为了让用户一眼看懂，总览页新增 **`to_invoice`（待开票）** 指标，与应收并列。

### 对账中发现并修掉的 3 个真问题

#### ① 运费被默认加了 15% 的税（金额错，实测 4 张单）
新建「运费」服务产品时没写 `taxes_id`，Odoo 自动继承公司默认销售税（15%）。
结果 `S00019/22/39/42` 的 1,000 元订单变成 **1,015**（运费 100 收 15 税）。

- 商品行一直是 0% 出口税，只有运费错，所以**总额差 15 元，很容易被当成四舍五入忽略**
- 修：① 产品建时 `taxes_id: [[6,0,[]]]` ② 运费行也显式 `tax_ids: [[6,0,[]]]`（双保险）
  ③ 已有 4 条行单独清税（代码修复只影响新建）
- 教训：Odoo 新建任何产品/单据行，**不显式给税就会继承默认税**。外贸出口场景必须显式清空。

#### ② CRM 空字段显示成字面量 "false"（内容荒谬）
Odoo 对空 char/text 返回**布尔 `false`**，而 CRM 的 `s()` 是 `String(v)` → `"false"`。
于是客户卡的「联系方式 / 区域 / 核心需求」全显示成 `false`。

```ts
// ❌ const s = (v) => (v == null ? '' : String(v));   // false → "false"
// ✅ v === false 也要当空
```

ERP 侧用的是 `(x as string) || ''`，`false || ''` = `''`，所以没问题 —— **只有 CRM 有这个 bug**。
教训：`String()` 转 Odoo 字段几乎必错，判据是「字段类型是 char/text/m2o 且可能为空」。

#### ③ 库存页出现已归档产品（多 2 行空记录）
`listStockLevels` 只筛 `is_storable=true`，没筛 `active=true`，归档产品带着「库存 0」出现在库存页，
而 quant 里根本没有它们（10 条 vs 8 行）。已补 `active` 过滤。

### 顺带补的一个保护：负库存提示
对账发现 `GSK-DN200 = -60`（测试单发货时库存不够，Odoo 默认允许发成负数）。
本地版也不拦，所以**不改成拒绝**（行为对齐），但发货后检查负库存并回 warning，
不能让人以为库存够、等盘点才发现。

---

## 7.6 第二次全链验收（2026-11-04 22:23–22:36，对话内）

用户要求按 12 阶段剧本**重跑一遍**，且「前台留对话记录」。做法：
- 数据先归零（`reset-erp-data.py`：停容器 → SQL 清业务表 → 起容器 → `seed-acceptance-data.mjs` 重灌初始库存）
- 对话走**前台主会话 `web:main`**（总调度），全程 11 轮，用户可见
- 结果**独立查库核对**，不采信 AI 口述

### 结果：12 阶段全部通过，账实闭合

| 项 | 期望 | 实测 | 结论 |
|---|---|---|---|
| 销售订单 | 1 张，¥66,807.11，6 行 | **S00059，66,807.11，6 行** | ✅ 逐行加总 = 66,807.11 |
| 税额 | 0 | **0.00** | ✅ 出口零税 |
| 发货 | full，6 行全发 | **WH/OUT/00015 done，full** | ✅ 订量=发货量 |
| 采购单 | 5 张 / ¥13,345.30 | **P00021–P00025 / 13,345.30** | ✅ |
| 入库单 | 5 张 done | **WH/IN/00013–00017，全 done** | ✅ 收货量=订购量 |
| 生产工单 | 3 张，60/110/200 | **WH/MO/00004–6，done，60/110/200** | ✅ |
| 期末库存 | 8 项全 0 | **8 项全 0.00** | ✅ 含原料耗尽 |
| 发票 | 0（等财务） | **0 张** | ✅ 符合设计 |

卡片分布：阶段1 `sale`×1 → 阶段4 `rfq`×5 → 阶段5 `po`×5+`picking`×5 → 阶段7 `mo`×3 → 阶段8 `mo`×3 → 阶段9 `mo`×6 → 阶段10 `sale`+`picking`。"一单一卡"纪律全部生效。

### 这轮抓到 2 个新缺陷（已修）

#### ① 销售订单币种被静默忽略（传 CNY 得到 USD）

```
公司本位币 = CNY，但默认价目表 currency = USD
sale.order.currency_id  readonly=true   ← 由 pricelist 派生
⇒ 代码写 vals.currency_id = 6（CNY） 不报错，也不生效，单据仍是 USD
```

表现：验收单显示 **$66,807.11**，而剧本是 ¥。AI 如实报了 USD（这点没错），但业务口径不对。

修法（`resolvePricelistId`）：
1. 币种 → 找该币种的价目表；没有就**建一个**（外贸多币种是常态，不能硬编码）
2. 写 `pricelist_id`，不写 `currency_id`
3. 默认价目表改回 CNY（与公司本位币一致），停用自动生成的重复价目表

验证：传 CNY → 读回 CNY；传 USD → 读回 USD；**不传 → CNY**（6 项断言全过）。
> 同类检查过：`purchase.order.currency_id` 和 `account.move.currency_id` 都是可写，只有 `sale.order` 这个坑。

#### ② 成功守卫在「对账轮」误报

最后一轮让模型对账，它列出「工单 3 张全部完工 done / 入库单 5 张全部已收齐」——
这些是**引用系统当前状态**，但守卫判定为「空口说完成」，在前面插了
「⚠️ 本轮只做了只读查询…上面的"已完成"不是系统事实」，读起来像在否定自己刚给的数字。

修法：文本是汇总形态（含 对账/汇总/核验/账面/期末库存）**且本轮没有失败的工具调用** → 不插。
（只要有失败，照插 —— 失败必须说出来。）

### 顺手修掉的种子脚本语法错误

`scripts/seed-acceptance-data.mjs` 的头部注释在第 12 行提前 `*/` 闭合，导致后面
`* 验收剧本种子数据…` 成为裸文本 ⇒ **整个脚本 `node --check` 都过不了**。
说明上一轮验收没用这个脚本灌数（是手工/别的路径），所以一直没暴露。已修。

### 重跑方式（可复现）

```bash
# 1) 备份（必做）
docker exec waimao-odoo-db pg_dump -U odoo -Fc erp_waimao > /opt/odoo-backups/xxx.dump
# 2) 归零
python3 /tmp/reset-erp-data.py
# 3) 灌初始库存
ODOO_DB=erp_waimao ODOO_USER=waimao_api ODOO_PASSWORD=... node scripts/seed-acceptance-data.mjs
# 4) 对话（前台 web:main，11 轮）
node /tmp/run-acceptance.mjs
# 5) 独立对账（不采信 AI 口述）
python3 /tmp/verify-acceptance.py
```

> 驱动脚本两个坑已写在 `run-acceptance.mjs` 头部：不能用 `timestamp > since` 判本轮
> （上一轮回复会串进来），要用**自增 rowid**；`/clear` 之后必须等完全静默再发第一条。

---

## 7.7 汇率（2026-11-05）：Odoo 的 rate 是反的

用户问「现在汇率多少」→ 查得 **2026-11-04 中国外汇交易中心中间价：1 USD = 6.7180 CNY**
（实时价约 6.6755，会计用中间价）。

但把它填进 Odoo 时踩了坑：

```
res.currency.rate.rate 的语义 = 「1 公司币(CNY) = rate 该外币」
⇒ USD 的 rate 应填 1/6.7180 = 0.14885383，不是 6.7180
```

填 6.718 的后果：USD 100 的发票折成 **CNY 14.89**（差 45 倍），
**不报错、不告警**，只在报表里悄悄错掉。

**唯一可靠的验法**（不要凭字段名猜）：
建一张 USD 100 的发票，读 `account.move.line.balance`（公司币），反推隐含汇率。

```
rate = 0.14885383  →  USD 100 折 CNY 671.8  ✓
rate = 6.718       →  USD 100 折 CNY 14.89  ✗
```

推断字段自校验：
- `company_rate` = 1 公司币换多少外币
- `inverse_company_rate` = 1 外币换多少公司币（应等于 6.718）

> 这与 `docs/15 §4` 的「m2m 返回纯 id 数组」是同一类问题：
> **Odoo 的字段语义不能按名字猜，必须实测一次并留痕。**
>
> 待办：汇率是**静态快照**。真实业务要么接汇率 API 每日落 `res.currency.rate`，
> 要么在报价时手工填 `exchange_rate`（引擎侧 `costToQuoteCurrency` 用的就是手工值）。

---

## 8. 还没做的（明确边界）
1. **账单（供应商发票）没有界面**：采购付款若有账单会走核销，没有账单记为预付款并提示。
   要做「供应商发票」页需新增 `account.move(in_invoice)` 的一组端点，属于新模块。
2. **生产工单（MRP）不在 ERP 页面**：`生产中` 只是读出来展示，投料/报工仍在 Odoo 的制造模块。
3. **多币种汇率**：Odoo 里 USD 的汇率没维护（rate=1），跨币种金额只按 1:1 记。
   做外贸多币种报价前必须先维护汇率，否则应收应付的折算都是错的。
4. **发票重开**：已过账发票要改明细只能作废重开（这是会计规则，不是缺陷）。
5. **批量导入 200 行上限**：每行两次 RPC，2000 行会跑 3 分钟以上被网关掐断，已改成显式报错让用户分批。
