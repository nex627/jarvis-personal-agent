# ERP 写端点切 Odoo（P1.6 后半）

> 时间：2026-11-04 20:00–20:40
> 范围：往来单位 / 产品 / 供应商价格 三域的写操作（33 个端点中的前 13 个）
> 原则：**读已切、写按域灰度**，未切的域继续走本地，绝不半写半本地
>
> ⚠️ **本文是第二期记录。剩余端点（订单/采购/发票/收付款/库存/总览）已于当晚全部切完，
> 见 `docs/15-ERP全量切Odoo.md`**。文末「下一步」在第 15 篇里已全部销项。

## 1. 覆盖情况

| 域 | 端点 | 状态 |
|---|---|---|
| 往来单位 | `POST/PUT/DELETE /partners`、`/partners/:id/claim`、`/release` | ✅ 已切 Odoo |
| 产品 | `POST/PUT/DELETE /products`、`/products/:id/claim`、`/release` | ✅ 已切 Odoo |
| 供应商价格 | `GET/POST/PUT/DELETE /supplier-prices` | ✅ 已切 Odoo |
| 报价单 | `GET/POST/PUT/DELETE /quotations`、`/price-preview`、`/reprice` | ✅ 已切 Odoo（`/convert` 见 docs/15） |
| 订单 | `POST/PUT/DELETE /orders`、`/claim`、`/release`、`/ship` | ✅ 已切（docs/15） |
| 发票 / 收付款 | `/invoices`、`/payments` | ✅ 已切（account.move / account.payment） |
| 采购单 | `/purchase-orders`、`/receive` | ✅ 已切（purchase.order） |
| 库存流水 | `/stock/moves` | ✅ 已切（stock.move / picking / quant） |
| 产品导入 | `POST /products/import` | ✅ 已切（200 行/次） |

## 2. 三条设计铁律（写代码时定的，改动前先读）

### ① Odoo 没有的字段不许硬报错，进 `warnings`

前端表单是照本地表设计的，字段必然对不上。硬报错的结果是「用户一保存就 500，且不知道该删哪一行」。

```ts
// 有映射就写；没有就进 warnings
if (body.currency) warnings.push('币种不在往来单位上保存（Odoo 按公司本位币与价目表计价）');
```

前端拿 `warnings` 后走 `toast.warning`（不是 `toast.success`），并延长到 8 秒：

```ts
function toastWriteResult(res, okText) {
  const w = res?.warnings?.filter(Boolean) ?? [];
  if (!w.length) return toast.success(okText);
  toast.warning(w.join('；'), { duration: 8000 });
}
```

> 🔴 这条不是体验问题，是**数据诚实**问题：只看成功码就提示「已保存」，
> 用户会以为全部存上了，下次打开发现少一半 —— 这种静默丢失最难查。

### ② 删除 = 归档

Odoo 里被单据引用的 partner/product **不能 unlink**。统一：
```
先试 unlink → 失败则 write { active: false }
```
返回里说明「已归档」而不是「已删除」。业务上也不该真删客户（历史订单要能查）。

### ③ 写前查重

同名同税号的客户、同编码的产品，**直接复用已有记录**并返回提示，不重复创建。
防的是「用户连点两次保存」和「网络超时后重试」。

## 3. 字段映射与「无对应字段」处置

### 往来单位（→ `res.partner`）

| 前端字段 | Odoo 字段 | 说明 |
|---|---|---|
| name | name | 必填 |
| partner_type | customer_rank / supplier_rank | 单值枚举 → 两个计数；含「客户+供应商」时两者都=1 |
| contact_phone | phone | |
| contact_email | email | |
| address | street | 整串写入（Odoo 拆 street/city/zip，这里不拆） |
| country | country_id | 按 code 精确 → 按 name 模糊，找不到进 warnings |
| tax_no | vat | |
| notes | comment | |
| tags | category_id | m2m；不存在的标签**自动创建**，并告知「已新建标签：X」 |
| currency | — | ⚠️ 无对应（Odoo 按公司本位币），warnings |
| payment_terms | — | ⚠️ 无对应（需先维护付款条件档案），warnings |
| bank_info | — | ⚠️ 无对应（Odoo 银行账户是结构化记录），warnings |
| contact_name | — | ⚠️ 无对应（Odoo 联系人是 child_ids 子记录），warnings |

**认领/退回**：`user_id` 写入/清空。认领前必须有 `crm_user_map` 映射，否则报「当前账号还没有对应的 ERP 账号」。

### 产品（→ `product.template`）

| 前端字段 | Odoo 字段 | 说明 |
|---|---|---|
| sku | default_code | 必填，查重用 |
| name | name | 必填 |
| unit_price | list_price | 保留 4 位（精度已在库层面调到 4） |
| barcode | barcode | |
| category | categ_id | 按名称查，不存在则 warnings |
| unit | uom_id | 按名称查（如 `Units`） |
| spec + **10 个规格维度** | description | 见下 |
| is_storable | is_storable + type='consu' | 🔴 不设就是「消耗品」，建不了库存 |
| hs_code | — | 并入 description |

**10 个规格维度**（`std/material/pressure_class/size_spec/wall_sched/facing/净重/毛重/体积/包装`）
在 Odoo 一个都没有，但它们是**外贸报价的核心参数**，不能丢 → 统一拼进 `description`（HTML）：

```html
<p>标准：ASME B16.5<br/>材质：A105<br/>压力等级：CL150<br/>…</p>
```

**产品认领** → `responsible_id`（Odoo 产品没有 `user_id`，但确有产品负责人字段）。

### 供应商价格（→ `product.supplierinfo`）

| 前端 | Odoo | 说明 |
|---|---|---|
| partner_id | partner_id | 必须是已建档供应商，否则报「先建档」 |
| product_id | product_tmpl_id | 注意是 **tmpl** 不是 variant |
| sku | product_code | 供应商侧货号 |
| unit_price | price | |
| valid_from / valid_until | date_start / date_end | 取前 10 位 |
| currency | currency_id | 按币种代码查 |
| spec_text / source / notes / tags | — | ⚠️ 无对应，warnings |

## 4. 修掉的三个只读期遗留缺陷

### ① `tags` 读成 `'[]'` → 编辑保存会清空标签

前端 `save()` 提交的是**整个表单对象**，不是差量。只读期 `partnerToEngine` 里
`tags: '[]'` 是硬编码的空值，于是：

```
用户点开客户 → 只改了个电话 → 保存
→ category_id 被写成 [[6,0,[]]]  → Odoo 里客户标签全没了
```

**修法**：读取时回真实值 `JSON.stringify(tagNamesOf(p.category_id))`，前端原样带回。

> 这类「读假值 → 写回真值」的坑，只要前端是整体提交就必然存在。
> 判据：**凡是后端硬编码过的只读字段，都要检查会不会被回写成空。**

### ② `currency` 硬编码 `'USD'`

公司本位币是 CNY，读回来却显示 USD。修法：返回空字符串，前端显示空。
不假装知道 —— 硬编码一个错的比留空更糟。

### ③ 【重要】m2m 字段 `read` 返回纯 id 数组，不是 `[[id,name]]`

这个坑花了最久，值得详细记：

```
现象：建客户带标签 → 响应里 tags 是 "[]" → 以为写入失败
排查：直接查 res_partner_res_partner_category_rel 表 → 标签**全在**
真相：写入一直是对的，是**读取**解析错了
```

| 字段类型 | `read` / `search_read` 返回 |
|---|---|
| many2one | `[id, "名称"]` |
| **many2many** | **`[id, id, ...]`（只有 id，没有名称）** |

我按 m2o 的形状去解析 m2m（`Array.isArray(x) && typeof x[1] === 'string'`），
每个元素都是数字 ⇒ 全部过滤掉 ⇒ 永远返回空数组。

**修法**：拿到 id 数组后**再查一次** `res.partner.category` 取名；列表页批量查一次（不 N+1）。

> 🔴 教训：**「保存后看不到」先分清是写丢了还是读错了**。
> 查一眼关联表（`*_rel`）就能判定 —— 这次是先做了两次无谓的写入侧排查才想到查表。
> 判据：如果 `*_rel` 表有记录，写入就是对的，问题一定在读取映射。

另外 `tags` 的返回类型也统一成**数组**（前端类型是 `string[]`），
之前返回 JSON 字符串，虽然大多处没用到，但一旦有人写 `.map` 就会崩。

## 4.5 报价单（→ `sale.order`）的特殊处理

报价单是三域里**字段丢失最多**的一个，因为它是外贸业务特有的模型，Odoo 的销售订单只覆盖其中一部分。

### 字段映射

| 本地字段 | Odoo | 处置 |
|---|---|---|
| quote_no | name | Odoo 自动生成 S00xxx，本地单号不复用 |
| partner_id | partner_id | `odoo:N` → N |
| quote_date | date_order | 补 `00:00:00` 成 datetime |
| valid_until | validity_date | |
| incoterm | incoterm | 按 **code**（FOB/CIF）查，不按名称 |
| currency | currency_id | |
| payment_terms | payment_term_id | 查不到就并入 note |
| notes | note | |
| **port_loading / port_destination** | — | 🔴 拼进 note：`<p>装运港：Shanghai</p>`，读回时解析还原 |
| **freight_amount** | — | 🔴 追加一行「运费」明细（社区版无 delivery 模块，没有头级运费字段） |
| **exchange_rate / markup_percent** | — | 🔴 不写（Odoo 按价目表与成本层核算），给 warnings |
| lead_time | — | 拼进 note |
| tags | — | 无对应，warnings |
| status | state | 🔴 **不映射**，见下 |

### 运费的坑

本地 `freight_amount` 是头级数字；Odoo 社区版没装 `delivery` 模块，`sale.order` 上没有运费字段。
唯一能让金额汇总对得上的办法是**追加一行明细**：

```js
{ name: '运费', product_uom_qty: 1, price_unit: amount, sequence: 9000 }
```

读回时识别「name === '运费' 且无 product_id」的行，还原到 `freight_amount`，**不混进 lines**。
否则报价详情里会多出一行假的"运费商品"，而且合计会重复计算。

### 状态绝不自动变更

本地「已发送 / 已成交」在 Odoo 对应 `action_quotation_sent` / `action_confirm`。
这两个都是**人的动作**（对外发函、对内锁库存）。保存表单时顺手做掉会出两种事故：

- 客户还没收到报价，系统显示"已发送" → 销售以为发出去了
- 库存还没备齐就 `action_confirm` → 锁了不该锁的库存

⇒ 新建/编辑**一律保持 draft**，传了非草稿状态就回一条 warning 说明为什么没生效。

### incoterm 要取 code 不是 name

```
read 返回：incoterm = [4, "FREE ON BOARD"]
业务需要：FOB
```

直接用 `m2oName` 会得到 "FREE ON BOARD"，前端下拉框选不中、打印报价单也不对。
所以额外 `read account.incoterms` 拿 `code`，批量做一次（不 N+1）。

### price-preview 必须重写（否则静默返回 0）

本地实现读 `erp_supplier_prices`，但产品主键已经是 `odoo:N` —— 查不到就返回
`has_price:false, unit_price:0`。**空结果比报错更危险**：用户以为"这产品没报价"，
实际上是有供应商价的，只是查错了表。

新实现走 `product.supplierinfo`：
1. 取产品在 `onDate` 有效的所有供应商价（`date_start ≤ onDate ≤ date_end`）
2. **同币种内**取最低价（跨币种比价会被汇率带偏结论）
3. 按 `costToQuoteCurrency` 换算到报价币种（1 报价币种 = rate 人民币）
4. × (1 + 加价率)

### reprice 的两个保护

- **纯文字行（无产品）不动**：运费、手工服务费必须保持原价，否则一重算就归零
- **无价行保持原值**：查不到供应商价就跳过并提示，绝不刷成 0

### 报价列表默认排除已确认订单

`sale.order` 同时承载「报价」和「订单」。不排除的话，已确认的 S00002 会出现在报价列表里，
用户会以为报价被重复创建了。默认 domain：`state in (draft, sent, cancel)`，
要看待成交的用 `status=已成交` 显式筛。

## 5. 错误码约定

| 情形 | HTTP | 例 |
|---|---|---|
| 业务校验不过 | 400 | 「往来单位名称必填」「产品编码（SKU）必填」「该客户不是本系统的单据，无法修改（请刷新列表）」 |
| Odoo 不可达 / 返回错误 | 502 | 原样带上游原因 |

判据用正则区分（`必填|无法|不存在|不是本系统|没有可保存|找不到`），不靠错误类抛。

## 6. 验证

`.deploy-tmp/test-erp-write.mjs` —— **41 项断言全通过**：

```
① 新建客户      201 / 返回 odoo:N / 名称·电话·国家·税号回读正确 / 4 条字段提示
② 同名重复建    复用同一主键，未重复创建
③ 修改          名称·类型·电话都改到
④ 认领/退回     pool: public → private → public
⑤ 新建产品      201 / 单价保留 4 位（12.3456）/ is_storable 已开
⑥ 同编码重复建  复用同一主键
⑦ 供应商价格    201 / 单价 9.87 / 供应商·产品·生效日都对 / 列表可查
⑧ 删除价格      列表里消失
⑨ 归档          客户与产品都从列表消失
⑩ 错误路径      4 种都返回 400 且提示可读，无 500
```

报价单与重算（`test-quotation.mjs` 27 项 / `test-reprice.mjs` 11 项 / `test-price-preview2.mjs` 7 项）：

```
① 新建报价（2 行 + 运费 500）  201；运费还原 500；lines 只有 2 行（运费不混入）；
                              合计 2500 = 10×100 + 5×200 + 500；
                              装运港/目的港/贸易术语 FOB 全部还原正确
② 读取详情                    200，单号 S00xxx
③ 改明细与运费                1 行 + 运费 800 → 合计 2800
④ 列表                        能看到；不含「已成交」
⑤ 状态不可由保存触发          仍是草稿 + 有提示
⑥ 校验                        空明细 400；无产品纯文字行可建；缺客户 400
⑦ 删除                        200，详情转 404
—— 重算 ——
① 单价 1 → 84.96（供应商价 10USD × 7.2 × 1.18），运费行未动，合计 1149.6
② 纯手工行（999）重算后仍是 999，并提示「全是手工项」
③ 已成交订单重算被拒 400
—— 价格预览 ——
① CNY / USD 两种报价币种换算全部正确（独立写法交叉验证）
② 空入参返回空 items（不 500）
```

补充用例 `test-tag-preserve.mjs`（专项验证标签往返）：

```
① 建客户带 2 个标签    201  tags=["华东区","重点客户"]
② 读取                typeof=object isArray=true（不是字符串 "[]"）
③ 只改电话后保存       200  tags 原样保留
④ 再读一次            tags=["华东区","重点客户"] ✓
```

清理：测试数据已随用例归档（`active=false`），不会污染业务列表。

## 7. 构建速度（顺手修的）

`build-in-docker.sh` 原本每次都要 `apt-get install python3 make g++`，
网络一慢就卡十几分钟（实测卡过 **14 分钟无任何输出**，日志 0 字节）。

tsc 只做类型检查与转译，**不需要** node-pty 这类原生模块的二进制，所以：

```diff
- $APT
- npm ci --no-audit --no-fund
+ # 不装 python3/make/g++；npm ci 跳过 install 脚本
+ npm ci --no-audit --no-fund --ignore-scripts
```

构建稳定在 3~4 分钟，且不再受 apt 网络影响。
> 需要跑原生依赖的测试时另开一条命令装 —— 别把构建路径绑在外网可用性上。

## 8. 回滚

```ts
// src/web.ts
app.route('/api/erp', erpOdooRoutes);   // ← 注释掉这一行
app.route('/api/erp', erpRoutes);       // 自动回落到本地路由
```
本地 `erpRoutes` 33 个端点**一行未改**，随时可切回。

## 9. 本地历史数据不会自动出现（必须交代）

切到 Odoo 之后，**本地的历史单据在页面上看不到了**（数据还在 SQLite，只是不再被读）。

| 表 | 条数 | 现状 |
|---|---|---|
| `erp_partners` | 8 | 不显示（页面读 `res.partner`） |
| `erp_products` | 3 | 不显示 |
| `erp_quotations` | 6 | 不显示（页面读 `sale.order`） |

三条路，需要业务拍板：

1. **只当归档**：本地表留着不动，需要查历史时直接读库（最省事，但页面上找不到）
2. **迁到 Odoo**：写一次性迁移脚本。难点是客户/产品 id 要重新映射（`erp_xxx.id` → `res.partner.id`），
   报价行的 `product_id` 也要重新指向；且历史报价单的状态怎么映射（本地「已转订单」没有对应）
3. **导出成 Excel 存档**：迁不迁都不影响日常，只是留个可读的凭证

> 建议先做 3（成本最低），有实际查阅需求再做 2。

## 10. 下一步（按风险排序）

1. **报价转订单 `/convert`**：本地版会在 `erp_orders` 里建单，但订单域还没切 Odoo
   ⇒ 现在点「转订单」会造成「报价在 Odoo、订单在本地」的分裂。**建议与订单域一起切**，
   直接调 `sale.order.action_confirm`（这才是人的动作，要人点）。
2. **订单 → `sale.order`** + 发货 `stock.picking`：与发货强绑定，需先验证库存扣减
3. **采购单 → `purchase.order`** + 收货：与入库单联动
4. **发票/收付款 → `account.move` / `account.payment`**：涉及会计期间与过账，最后做
5. **库存流水 → `stock.move`**：只读为宜（手工调库风险高，建议保留本地或只走工具）
6. **产品批量导入**：几十条一次提交，必须做成「预演 → 确认 → 逐条落库」，不能一把梭
