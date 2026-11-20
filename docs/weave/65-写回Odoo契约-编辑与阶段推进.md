# 65 · 写回 Odoo 契约（G0 闸门首版：编辑 + 阶段推进）

> 状态：**待实施**（本文档先定契约，随后落地 T4-write）
> 上游：[64](64-通用智能应用工厂方案.md) 通用智能应用工厂 · [63](63-Odoo为业务底座的CRM与ERP契约.md) Odoo 为业务底座
> 触发：2026-11-18 11:09 用户「只读可以看到了，后续是可以操作，这个也加上」

---

## 一、做什么 / 不做什么

### 做（首版）

| 能力 | 说明 |
|---|---|
| **改字段** | 详情页里改「可写字段」（`writable: true`），保存后写回 Odoo 真源，回读校验 |
| **推进阶段** | 列表/详情里的阶段下拉，选新阶段即写回（CRM 商机最关键的操作） |
| **审计** | 每次写记一条 append-only 记录（谁 / 何时 / 哪个应用 / 哪一行 / 改了什么 / 结果） |
| **失败可读** | 写失败必须回滚前端乐观状态并给出人话错误（不静默成功） |

### 不做（明确划界，避免"顺手就做了"）

- **新建记录**：Odoo 各模型必填字段差异大（`sale.order` 缺 `partner_invoice_id` 就建不出来），首版不做通用新建。
  → **2026-11-18 17:5x 调整**：仍然不做"通用新建"，改为**声明式新建**（connector 写了 `create` 映射才能建，必填由 `required` 声明），首版只对 `crm.lead` 开。见 §九。
- **删除**：业务数据删除风险高，且 Odoo 多为归档（`active=false`）而非物理删除。首版一律不删。
- **批量写**：批量改阶段看着简单，实际要处理"部分成功"语义，首版不做。
- **复杂录入**：一对多子表（订单行）、附件、向导类（付款/发票）。这类走 64 号 §二·五 的**逃生舱**（受控 iframe 嵌 Odoo 原生页）。
- **直接改 Odoo 前端**：仍然一行不碰。

---

## 二、写回链路

```
详情页改字段 / 选阶段
   ↓  POST /base-sdk/v1/app/factory/data/:appKey/:rowRef
① 鉴权（登录）+ 取配方
② 白名单校验：只接受配方里 writable:true 的 canonical 字段
③ 取值校验：类型 / 枚举 / 范围（stage 必须在配方 stages 里）
④ 归属校验：按 Connector 的 domain 反查该 rowRef 在不在范围（防越权改别家数据）
⑤ Connector 反向映射：canonical → Odoo 字段名 + 值（stage key → stage_id）
⑥ Odoo execute_kw write（JSON-RPC）
⑦ 回读该行 → 返回 canonical 对象（前端以服务端返回为准，不用本地猜测）
⑧ 审计落盘（成功/失败都记）
```

**为什么一定要第 ⑦ 步回读**：Odoo 有自动计算字段（`probability` 会随阶段变、`expected_revenue` 可能被币种换算），前端本地赋值必然与真源不一致。回读是唯一诚实的做法。

---

## 三、配方契约（新增两处，均向后兼容）

### 3.1 字段可写标记

```json
{ "key": "amount", "label": "预计金额", "type": "money", "writable": true }
```

- 没写 `writable` 的字段一律**只读**（默认安全）。
- `stage` 类型字段可写时，可选值**只从 `recipe.stages` 取**，不允许前端传任意值。

### 3.2 Connector 写映射（厂商痕迹继续只允许出现在这里）

```json
"write": {
  "name":   { "path": "name", "type": "text" },
  "amount": { "path": "expected_revenue", "type": "money" },
  "stage":  { "path": "stage_id", "type": "stage", "reverse": { "new": 1, "qualified": 2, "proposal": 3, "won": 4 } },
  "deadline": { "path": "date_deadline", "type": "date" }
}
```

- `write` 里出现的 canonical key 必须同时在配方里 `writable: true`，**双向校验**（配置错了启动自检就报）。
- `stage` 的 `reverse` 是读映射 `map` 的逆；两处不一致时以 `reverse` 为准（写更危险，需显式声明）。

---

## 四、安全与隔离

| 风险 | 处置 |
|---|---|
| 越权改别家数据 | 写前用 Connector 的 `domain` 反查 rowRef；不在范围内 → `403 ROW_OUT_OF_SCOPE` |
| 前端塞任意字段 | 服务端白名单：只取 `writable:true` 的交集，其余**静默丢弃并记审计**（不报错以免泄漏字段名） |
| 前端塞非法枚举/类型 | `400 INVALID_VALUE`，附允许值列表 |
| 写错模型 | rowRef 前缀带模型（`odoo:crm.lead:82`），与 Connector 的 `model` 不符直接 `400 BAD_ROW_REF` |
| Odoo 拒绝（约束/权限） | 原样透出 Odoo 错误摘要 → `502 ODOO_REJECTED`，前端保留用户输入 |
| 无法追溯 | 审计 JSONL（见下） |

### 审计（首版用 append-only JSONL，不改库表）

`data/factory-writes.jsonl`，一行一条：

```json
{"at":"2026-11-18T03:20:11Z","actor":"u_dev_admin","org":"sanshi","app":"crm","row":"odoo:crm.lead:82","patch":{"stage":"proposal"},"ok":true}
```

**为什么先不建 sqlite 表**：审计只是追加写，JSONL 零 schema 成本、可直接 `tail` 排查、坏了不影响业务；等真要出报表/合规查询再迁表（文档记下这个迁移点，别当成永久方案）。

---

## 五、界面（同批改）

1. **左右留间隔**：外层不再是 `w-screen` 贴边，改为页面留白 + 侧栏与主区各自成卡片（`rounded-xl border bg-card`），两者之间也有 gap。窄屏（<lg）收成单列，不挤压内容。
2. **详情页可编辑**：可写字段渲染输入控件（文本/数字/日期/阶段下拉），底部「保存 / 取消」；保存中禁用，失败红字提示并保留输入。
3. **列表页快捷阶段**：阶段列直接是下拉，选新值即提交（行内写，最小成本）。
4. **写权限可见**：有可写字段时顶部徽标从「Odoo 真实数据 · 首版只读」改为「可编辑 · 写回 Odoo」，全只读模块保持原文案。

---

## 六、验收（副本演练，不碰 8787 与真库）

`scripts/verify-factory-write.mjs`：

1. 只读字段不可写（塞 `customer` → 被丢弃，真实值不变）
2. 合法改金额 → Odoo 值变了、回读一致
3. 阶段推进 → `stage_id` 变了、回读的 canonical 与新值一致
   > 实测修正：`probability` **不会**因 `write(stage_id)` 自动重算（Odoo 只在表单 onchange 里联动）。所以回读的价值不是"看计算字段自动变"，而是**以服务端真值为准、不靠前端猜**——金额会带小数点、日期会带时区、空值会被规范成 `false`，这些都只能靠回读。
4. 非法枚举 → `400 INVALID_VALUE`，Odoo 未被改
5. 越权 rowRef（伪造别模型/不在 domain） → `400 BAD_ROW_REF` / `403 ROW_OUT_OF_SCOPE`
6. 未登录 → `401`
7. 审计文件新增对应行
8. **写完还原**：测试数据改回原值，避免污染演示库

---

## 七、被否方案（记下理由，别再提）

| 方案 | 否掉的理由 |
|---|---|
| 前端直接把 Odoo 字段名发给后端 | 配方就白设计了；厂商痕迹会从前端漏出去，R1 门禁形同虚设 |
| 乐观更新不回读 | `probability`/`expected_revenue` 是 Odoo 计算字段，本地猜必错 |
| 用 `active=false` 代替删除 | 会给业务造成"数据消失但还在库里"的错觉；首版干脆不做删除 |
| 写操作只给管理员 | 一线销售推进阶段是最高频动作，只给管理员等于不可用；靠 domain + 审计兜底 |
| 审计直接建 sqlite 表 | 多一次 schema 迁移成本，首版用 JSONL 足够；真要就要设计成可查询的报表表 |

---

> 本轮先落契约，随后实施：`factory.mjs` 写回 + `server.mjs` 端点 + 配方 `writable` + Connector `write` + 前端可编辑与留白 + 验收脚本。

---

## 八、实施记录（2026-11-18 11:20 落地）

### 8.1 代码落点

| 文件 | 改动 |
|---|---|
| `base-server/factory.mjs` | 新增 `parseRowRef` / `validatePatch` / `odooExecute`（args 与 kwargs **必须分开传**，踩过一次）/ `rowInScope` / `appendAudit` / `appUpdate`；`odooSearchRead` 支持 `extraDomain` |
| `base-server/server.mjs` | `factoryRoutes` 增加 `POST /base-sdk/v1/app/factory/data/:appKey/:rowRef`，错误码逐个映射（`bad_row_ref`/`invalid_value`/`nothing_to_write`/`row_out_of_scope`/`odoo_rejected`）；签名加 `user` 透传审计身份 |
| `recipes/crm.json` | `writable: true` → `name` `stage` `amount` `deadline`（`customer`/`owner`/`probability` 保持只读） |
| `recipes/sale.json` | 只 `deadline` 可写（订单的 `state` 有业务流转方法，**不能直接 write**） |
| `base-server/connectors/odoo/*.json` | 新增 `write` 段；crm 的 `stage.reverse` = `{new:1, qualified:2, proposal:3, won:4}`（已核实本地 `crm_stage` 真实 id） |
| `web/src/factory/GenericAppPage.tsx` | 卡片化布局（左右留白）+ 详情页可编辑（含标题）+ 列表阶段下拉快捷写 + 徽标按 `writable` 切换文案 |

### 8.2 界面（用户「左右各留间隔」）

外层 `h-screen p-2.5 md:p-4` + 内层 `max-w-[1680px] gap-2.5 md:gap-4`：整个应用浮在画布上，**侧栏与主区各自是圆角卡片**，两者之间也有间隔；窄屏收成 `w-52`。

### 8.3 验收

`node scripts/verify-factory-write.mjs` → **17 PASS / 0 FAIL**（未登录 401、只读字段丢弃且 Odoo 未变、非法枚举被拒、错模型 rowRef 被拒、改金额与 Odoo 真值一致、阶段推进、sale 的 state 不可写、审计成功失败都记、测试数据已还原）。

浏览器实测（本地 8787 与公网 `https://101.43.152.61/wbf/app/f/crm`）：可编辑徽标、5 个阶段下拉、详情页「可改」标记与名称输入、保存后出现「已保存到 Odoo」，零 console error（除未接入引擎的 `/api/auth/me` 401）。

### 8.4 踩坑

1. **execute_kw 的 args/kwargs 必须分开**：写成 `args=[domain, {fields}]` 会被 Odoo 当成位置参数 → `Invalid field 'fields'`。正确是 `execute_kw(..., 'search_read', [domain], {fields})`。
2. **被拒的写尝试也要记审计**：最初 `validatePatch` 后直接 return，导致"改不可写字段/塞非法枚举"这类越权探测**没有留痕**——已改为先落审计再返回，验收项从 FAIL 转 PASS。
3. **`probability` 不会因 write(stage_id) 自动重算**（Odoo 只在 onchange 联动），别把回读的价值说成"看计算字段自动变"。

---

## 九、`create`（新建）契约 —— 2026-11-18 17:5x 增补

### 9.1 为什么推翻 §一 的"不做新建"

当时否掉的是**通用新建**：不分模型，前端随便传字段 → 必然在 `sale.order`（缺 `partner_invoice_id`）、
`account.move`、`mrp.production` 上撞必填约束，报错还看不懂。

现在做的仍然是"不做通用新建"，但把它降级成**声明式新建**：

1. **只有 connector 里显式写了 `create` 映射的模型才能新建** —— 没写就是不能（失败关闭，不猜）。
2. **必填由 connector 的 `required: true` 声明**，服务端拿它校验，不去猜 Odoo 的数据库约束。
3. **首版只给 `crm.lead` 开**（A 档范围）。`sale.order` 之类继续走逃生舱（64 号 §二·五）。

一句话：**不是一个能建任何表的通用表单，是一个"照映射建一条"的窄口**。

### 9.2 端点与链路

```
点「新建」→ 表单（只列 recipe.writable ∩ connector.create 的字段）
   ↓  POST /base-sdk/v1/app/factory/data/:appKey     ← 注意：没有 rowRef
① 登录 + 配方 + connector + capabilities.create（不支持 → 400 BAD_REQUEST）
② 权限：<object>.create（新动作，见 §9.7）
③ 字段白名单：只接受 connector.create 里有的 canonical key，其余静默丢弃并回报 dropped
④ 必填校验：connector.create[key].required
⑤ 服务端注入（前端传了也覆盖，见 §9.3）
⑥ 幂等 begin（X-Idempotency-Key **必带**：新建比修改更需要，双击就是两条脏数据）
⑦ connector.create → Odoo create → 返回新 id
⑧ readOne 回读 → canonical 对象（含 rev），前端以返回值为准
⑨ 审计 kind:"create"
```

**第 ⑧ 步回读同样不能省**：Odoo 会给新行补默认值（`probability`、`date_deadline`、`team_id`），
前端拿自己提交的值插进列表，下一秒刷新就变了 —— 与 §二 的理由完全一样。

### 9.3 服务端强制注入（写死，不许前端传）

| 字段 | 来源 | 缺失时 |
|---|---|---|
| `company_id` | `org_odoo_scope` 里当前组织绑定的公司（**必须恰好一个**） | 409 `ORG_SCOPE_UNBOUND` |
| `user_id`（负责人） | `odoo_user_map.odoo_uid`（当前登录人） | 409 `ODOO_UNBOUND` |
| `stage_id` | 配方 `stages[0]` → connector 的 `reverse` 反查 | 不注入，交给 Odoo 默认 |
| `type` | connector.create 里声明（crm：`opportunity`，不是 `lead`） | — |

**为什么必须注入 `user_id`**：不注入就是 API 账号（admin）当负责人。而 `scope: "self"` 是按 `user_id` 过滤的 ——
结果是销售新建的商机自己看不见，全挂在管理员名下。这是"新建"最容易踩且最难查的坑。

**为什么必须注入 `company_id`**：不注入就落 API 账号的默认公司。别的组织的人一建，数据就写进别人的公司，
73 号那条边界等于没有。所以它和写回一样，**注入失败必须整体失败**，不带默认值兜底。

### 9.4 错误码

| 场景 | 码 |
|---|---|
| 没有 create 动作 | 403 `NO_CAP` |
| connector 没声明 create | 400 `BAD_REQUEST`（附 `reason: "connector 未声明 create 映射"`） |
| 缺必填 / 类型不对 / 枚举不在配方里 | 400 `INVALID_VALUE` |
| 组织没绑公司 / 账号没对上身份 | 409 `ORG_SCOPE_UNBOUND` / `ODOO_UNBOUND` |
| 同 key 不同内容 | 409 `IDEMPOTENCY_CONFLICT` |
| 写太频 | 429 `RATE_LIMITED` |

### 9.5 审计

`kind:"create"`、`row: "<新 id>"`、`meta.fields: ["name","amount",...]`（**只记字段名，不记值** —— 商机名里可能有客户敏感信息，
值已经在 Odoo 里，审计不需要副本）。

### 9.6 导出入口（同批补，不改契约）

后端 `?export=1` / `EXPORT_TOO_LARGE` / `kind:"export"` 审计在 W2 已就绪，**只是页面没按钮**（67 号 §385 记过这笔）。
本次只加前端入口：列表页放「导出」按钮，走当前筛选条件，超限时提示"加关键词再导出"。

### 9.7 权限动作从 4 个变 5 个

`perm.ACTIONS` 增加 `create`。策略文件需要：
- `objects.lead.actions` 加 `"create"`
- 角色 caps：`sales` 给 `lead.create`（否则销售连自己开单都不行），`manager` / `owner` 自然继承

**为什么 `sales` 必须给 create**：销售不能开单的 CRM 不叫 CRM。这是本次唯一放宽的权限。

### 9.8 验收（`verify-factory-write` 扩项）

1. 建一条 → 200，回读字段与提交一致，`rev` 非空
2. 新建后列表 `total` +1，且**当前用户能看见**（`scope=self` 下能查到 → 证明 `user_id` 注入对了）
3. 缺 `name` → 400 `INVALID_VALUE`
4. 角色无 `create` → 403 `NO_CAP`，且 Odoo 里没有新行
5. 同 idempotency-key 重放 → 不产生第二条
6. 组织未绑公司 → 409 `ORG_SCOPE_UNBOUND`，Odoo 里没有新行
7. 审计出现 `kind:"create"` 且 `meta.fields` 不含值
8. 传非白名单字段（如 `probability`）→ 被丢弃并在 `dropped` 里回报
