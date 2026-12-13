# 外贸版 × Odoo 融合实施方案

> 🗄 **上一代历史材料（docs/00–86）**：仅作历史留档，不是本平台的现行依据。现行口径见 [`docs/README.md`](README.md)。


> **本文档是实施方案，不含执行记录。** 执行记录见 `docs/11`，技术细节见 `hc-base/docs/ODOO-*.md` 六篇手册。
>
> **建档**：2026-11-04 ｜ **基线**：`D:\dev\waimao`（328 ts / CrmPage 4,374 行）
> **部署目标**：`62.234.28.244`（`waimao.sanshiai.com`）

---

## 0. 摘要

### 0.1 八项需求与状态

| # | 需求 | 状态 | 说明 |
|---|---|---|---|
| 1 | 线上部署 Odoo | ✅ 已完成 | 62 自建，`erp_waimao` 空库待灌数 |
| 2 | 账号、数据互通 | 🟡 账号通 / 数据未切 | 见 §4 |
| 3 | 前台 Odoo 入口（免密） | ✅ 已完成 | 侧栏按钮 → SSO 直达 |
| 4 | CRM/ERP 切 Odoo | ⬜ 待做 | 最大工作量，见 §5 |
| 5 | 总调度智能体（全工具） | 🟡 工具已挂 / 人设未建 | 见 §6 |
| 6 | 对话显示富卡片 | ⬜ 待做 | 见 §7 |
| 7 | 对话内完成验收 | ⬜ 待做 | 见 §9，用本地数据验收后清理 |
| 8 | 先本地后线上 | 🟡 本地环境已跑通 | 见 §8 |
| **0** | **对外不暴露 Odoo / HappyClaw 品牌** | 🟡 有基础，外贸版未适配 | 见 §3，**横切要求** |

### 0.2 用户已拍板的决策（2026-11-04）

| # | 决策 | 影响 |
|---|---|---|
| D1 | **实施顺序：部署 → 数据互通 → 智能体 → 工具 → 富卡片 → 验收 → 上线** | 见 §10，卡片放最后 |
| D2 | **用本地数据验收，验完清理** | 不迁移生产历史数据；Odoo 从空库起 |
| D3 | **公海 = 全部未认领线索**（`user_id` 为空） | 不再需要本地 `crm_pool_policies` 表 |
| D4 | **单证暂不接 Odoo** | `trade_document_*` 本地保留 |
| D5 | **里程碑本地保留** | Odoo 无对应模型，见 §5.1.1 |
| D6 | **对外不得出现 Odoo / HappyClaw 品牌** | 见 §3 |
| D7 | **地址栏用 `/erp/web`** | 不出现 `odoo` 字样 |
| D8 | **数据互通双向** | 读实时走 Odoo + 短 TTL 缓存，不存第二份权威副本 |
| D9 | **`三施智造` / `WorkHub` 可用** —— 三施智造就是 Sanshi AI 的中文名 | 参考方案品牌文案**不用改**，直接复用 |
| D10 | 副标题沿用「制造运营平台」 | — |

---

## 1. 技术真源索引

**不要重新设计** —— 六篇手册已在 `D:\dev\hc-base\docs\`（140KB，线上两租户已验证）：

| 手册 | 回答什么 | 用在哪一节 |
|---|---|---|
| `ODOO-PORTING-GUIDE.md`（29K） | 四层依赖、9 步移植顺序、验证清单、已知坑 | §2 §8 §10 |
| `ODOO-MIGRATION-MANIFEST.md`（20K） | 搬哪些文件、目标已有啥 | §4 §5 |
| `ODOO-TOOLS-AGENT-PORTING.md`（21K） | 3 个 MCP、11 档 profile、人设四段 | §6 |
| `ODOO-CARD-PORTING.md`（23K） | 7 段链路、卡协议、kind 三处同步 | §7 |
| `ODOO-BIZ-MODULES-PORTING.md`（27K） | 客户管理 / 待办 / 巡检三页 | §5 |
| `ODOO-SAAS.md`（21K） | 多租户 dbfilter / 网关 | 参考（外贸版单租户） |

> 📌 **去品牌化的完整实现在本机 `D:\dev\odoo-docker\addons\workhub_brand\`**，
> 比交付包版本更完整（含封 `/web/database/*` 的补丁）。这是 §3 的实现依据。

---

## 2. 架构与形态

### 2.1 四层结构（外贸版是「无网关」形态）

```
第 4 层  Odoo 本体        62 上 Docker（erp_waimao）          ✅ 已部署
第 3 层  网关             ⚠️ 外贸版没有 ⇒ 用 nginx 等价配置      ✅ 已落地
第 2 层  工具服务         8800/8801/8802 三个 MCP                ✅ 已部署
第 1 层  引擎 + 前端      waimao 主体                          🟡 部分接入
```

**「无网关」是关键分叉**（手册 §0）：有网关要多做 `/erp` `/odoo` 两条反代 + 租户门禁；
外贸版单租户，用 nginx 直接反代即可，**省掉整整一层**。

### 2.2 nginx 反代（已落地，实测校正版）

```nginx
location ^~ /erp/ {
    proxy_pass http://127.0.0.1:8069/;
    proxy_set_header Host erp_waimao;          # ★ 选库落点，不改则 404
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header Accept-Encoding "";       # ★ 不关则 sub_filter 静默失效
    proxy_redirect ~^/(.*)$ /erp/$1;           # ★ Location 补前缀，否则跳站点根
    sub_filter '"/web/'         '"/erp/web/';  # 资产主路径（实测全走这里）
    sub_filter "'/web/"         "'/erp/web/";
    sub_filter '"/odoo/'        '"/erp/odoo/';
    sub_filter '"/longpolling/' '"/erp/longpolling/';
    sub_filter '"/mail/'        '"/erp/mail/';
    sub_filter_once off;
}
location = /erp { return 301 /erp/; }
```

**实测依据**：`/erp/web/login` 页面内 `/static/` 引用数 = **0**（全走 `/web/assets/`）。
手册 §5.4 建议的 `/static/` 改写是 Odoo 15 时代遗留，19 上非必需。

---

## 3. 🎯 去品牌化（横切要求）

> **用户要求**：不暴露 `Odoo` / `HappyClaw`。
> **用户澄清（2026-11-04 16:25）**：`三施智造`、`WorkHub` **可以直接用** ——
> **`三施智造` 就是 `Sanshi AI` 的中文品牌名**（同一产品的两个语种写法）。
> ⇒ **参考方案的硬编码文案不用改，直接复用即可。**

### 3.1 结论：不需要改品牌，只需补齐能力

原方案担心「三施智造 / WorkHub 是别的产品品牌，会泄漏到外贸版」，**该顾虑作废**。

| 项 | 本地参考方案 | 外贸版线上（实测） | 需做 |
|---|---|---|---|
| 窗口标题 | `<title>三施智造</title>` | ✅ 已是 | — |
| 登录页 "Powered by" | `三施智造 · WorkHub` | ✅ 已是 | — |
| favicon / PWA / iOS 图标 | ✅ 自有图标 | ✅ 已换 | — |
| 品牌主色（去 Odoo 紫） | ✅ `#0F172A` | ✅ 已改 | — |
| 离线页（英文+Odoo 图标） | ✅ 中文+自有 | ✅ 已改 | — |
| 「我的 Odoo.com 账户」菜单 | ✅ 已删 | ✅ 已删 | — |
| 字段旁 Odoo 文档「?」链接 | ✅ CSS 隐藏 | ✅ 已隐藏 | — |
| **`/web/database/*` 后台** | ✅ 封死 | ✅ 404 | — |
| 许可证页（保留 Odoo 版权） | ✅ `/workhub_brand/license` | ✅ 存在（303 需登录） | 确认可访问 |

**⇒ 去品牌化基本已完成，本方案只剩「地址栏路径」一项要改（§3.4）。**

### 3.2 三层品牌必须分开处理（这条仍然成立）

去品牌化**不是把 "Odoo" 全删掉**。按可见性和法律要求分三层：

| 层 | 内容 | 处置 | 原因 |
|---|---|---|---|
| **① 用户可见的品牌外壳** | 标题、Logo、登录页文案、配色、图标、菜单、报错页 | **全部替换为自有品牌** | 品牌一致性（已完成） |
| **② 技术路径与内部标识** | `/erp/web`、`odoo.__session_info__`、`res.users` | **保留不动** | 改了会崩；用户不直接看 |
| **③ 开源许可声明** | 许可证页里的 `Odoo Community Edition` / `Copyright © 2004 Odoo S.A.` | **必须保留** | LGPL-3 强制，删除即违约 |

> ⚠️ 第 ③ 层最容易搞错：有人为了"干净"把版权声明删了，这是**法律风险**，不是洁癖问题。
> 正确做法：**把许可证藏在登录后**（现在 `auth="user"`，未登录返回 303），
> 而不是删掉它。用户不主动去看就看不到，但合规要求满足了。

### 3.3 本地与线上版本差异（不要互相覆盖）

| | 本地 `D:\dev\odoo-docker\addons\` | 线上 `/opt/waimao-odoo/addons/` |
|---|---|---|
| `workhub_brand` | 174 行（**含 SSO + 许可证页**） | 131 行（**SSO 已移出**） |
| `workhub_sso` | ❌ 无 | ✅ 有 |
| `/web/database/*` 封禁 | ✅ 有 | ✅ 有（实测 404） |

**线上是拆分后的新版**，避免两模块抢 `/auth/workhub-ticket` 路由。
🔴 **不要用本地 174 行版覆盖线上拆分版**，会导致路由重复。

### 3.4 唯一待改：地址栏路径（已定 `/erp/web`）

用户点「ERP 后台」后，地址栏现在是 `https://waimao.sanshiai.com/erp/odoo`，
`odoo` 这个词可见。

**决定（D7）**：入口落到 `/erp/web`。

| 项 | 改法 |
|---|---|
| 前端兜底常量 | `OdooBackendButton.tsx` 的 `FALLBACK_BACKEND`：`/erp/odoo` → `/erp/web` |
| 引擎签票 `next` | `odoo-sso.ts` 的 `DEFAULT_NEXT`：`/web`（已是） |
| nginx | 无需改（`/erp/` 前缀通用） |

> `/web` 是 Odoo 19 后台入口，通用词，不算品牌泄漏。
> 用户若手动敲 `/erp/odoo` 仍可访问 —— 这是 Odoo 自身路由，不强行封。

### 3.5 验收判据（去品牌化）

| 检查 | 通过标准 |
|---|---|
| 浏览器标签页标题 | `三施智造`（= Sanshi AI 中文名），无 `Odoo` |
| 登录页可见文字 | 无 `Odoo`；`Powered by 三施智造 · WorkHub` 可接受 |
| 页面源代码里的 `Odoo` | 仅存在于 JS 变量（`odoo.__session_info__`）与许可证页 |
| **地址栏** | `https://waimao.sanshiai.com/erp/web`，**不出现 `odoo`** |
| `/web/database/manager` | **404** |
| favicon / PWA 图标 | 三施智造自有图标（非 Odoo 紫） |
| 字段旁文档「?」链接 | 不出现 |
| 用户菜单 | 无「我的 Odoo.com 账户」 |
| 许可证页 | 登录后可访问，**含完整 Odoo 版权声明**（合规） |

---

## 4. 需求 2 · 数据互通

### 4.1 账号互通 ✅（矩阵待建）

**已通**：`waimao.sanshiai.com/erp/` 免密进入，实测 `waimaoadmin → Odoo admin (uid=2)`。

**待补**：按岗位建 Odoo 账号（现在全员回落 admin）。

| 外贸版账号 | Odoo login | 组 |
|---|---|---|
| `waimaoadmin` | `waimaoadmin` | 系统管理员 |
| `chief01` | `chief01` | 销售经理 + 采购经理 |
| `pur01` | `pur01` | 采购用户 |
| `doc01` | `doc01` | 会计 |
| `salesa`~`salesd` | 同名 | 销售用户 |

> 映射在 `src/routes/odoo-sso.ts` 的 `toOdooLogin`：用户名小写直传，找不到回落 `admin`。
> **建好账号即生效，代码零改动。** 建号用 `scripts/odoo-grant-user-group.py`。

### 4.2 数据互通：双向（D8 已定）

> **用户拍板**：要双向。即 **Odoo 里改了，外贸版页面也要变**；反之亦然。

#### 4.2.1 「双向」怎么实现 —— 关键在于不存第二份权威副本

双向同步最容易踩的坑是「两边都存一份、再互相推」，那必然产生冲突和脏数据。
**正确做法：同一份数据只有一个权威源，「双向」靠「读实时 + 写回源」实现，不靠复制。**

| 方向 | 机制 | 是否要写同步代码 |
|---|---|---|
| 外贸版改 → Odoo 变 | 写操作直接调 Odoo JSON-RPC | 需要（写路径切换） |
| **Odoo 改 → 外贸版变** | 外贸版**读的是 Odoo**，不读本地缓存副本 | **不需要**（下次查询自然是最新） |

**⇒ 只要「读」真的走 Odoo，「双向」就自动成立。** 本地表降级为**短 TTL 缓存**，
不是"副本"，因此不存在对账/冲突。

#### 4.2.2 缓存策略（唯一需要设计的部分）

| 数据域 | 缓存 | TTL | 说明 |
|---|---|---|---|
| 客户 / 联系人 | 内存 or 本地表 | 60s | 列表页高频读，短缓存防打爆 Odoo |
| 产品 / 价格 | 内存 | 300s | 变化少 |
| 订单 | 无缓存（直读） | — | 状态变化频繁，必须实时 |
| 库存 | 内存 | 30s | 高频、易变 |
| 公海列表 | 无缓存 | — | 认领动作要立刻生效 |

> 写操作后**主动失效**对应缓存键（`invalidate('crm:customers')`），保证"自己改完立刻能看到"。

#### 4.2.3 本地表还在，但不再是权威

| 数据域 | 权威源 | 本地表处置 |
|---|---|---|
| 客户 / 联系人 | `res.partner` | `crm_customers` / `crm_contacts` → **短 TTL 缓存** |
| 商机 / 线索 | `crm.lead` | — |
| **公海** | `crm.lead` / `res.partner` 中 `user_id IS NULL` | 🔴 **删掉 `crm_pool_policies` 表**（D3） |
| **跟进记录** | 本地 `crm_follow_ups` | 🔴 **本地是权威**（Odoo 无对应） |
| 产品 / 价格 | `product.template` / `product.supplierinfo` | `erp_products` → 短 TTL 缓存 |
| 询价 / 报价 | `purchase.order`(draft) / `sale.order` | `trade_inquiries` / `trade_quotations` 停用 |
| 订单 | `sale.order` | `trade_sales_orders` 停用（直读） |
| 库存 | `stock.quant` | `erp_stock_moves` → 短 TTL 缓存 |
| **单证齐套** | 本地 `trade_document_*` | 🔴 **本地是权威**（D4） |
| **履约里程碑** | 本地 `trade_order_milestones` | 🔴 **本地是权威**（D5，见 §5.1.1） |
| 用户 ↔ uid 映射 | 本地 `crm_user_map` | **新建**，本地权威 |

**⇒ 分域的「权威源」是双向同步的边界**：
- Odoo 权威的域：**读走 Odoo、写走 Odoo**，天然双向
- 本地权威的域（跟进 / 单证 / 里程碑）：Odoo 不管，无同步问题
- 两边都要的域（客户名、订单状态）：**只信 Odoo**

#### 4.2.4 若真需要「Odoo 侧主动推」（选做，非必需）

上面的方案已能满足「页面刷新即最新」。**只有一种场景需要主动推送**：
用户在 Odoo 里改了数据，希望外贸版页面**不刷新也变**（如未读角标）。

| 方案 | 实现 | 代价 |
|---|---|---|
| 轮询 | 引擎每 30~60s 拉一次 `write_date > last_sync` | 简单；有延迟 |
| Odoo automation rule | Odoo 侧配置规则 → 回调外贸版 webhook | 实时；要维护 Odoo 侧配置 |
| WebSocket 推送 | 外贸版已有 WS 通道，Odoo 变更回调后广播 | 实时；实现复杂 |

**建议**：先做轮询（若需要），**不做实时推送**。理由：业务数据不是聊天，
秒级延迟无意义；而实时推送要多维护一条 Odoo→外贸版的回调链路，故障面变大。

#### 4.2.5 数据来源（D2）

不迁生产历史数据，用 **本地 `odoo_demo` 验收脚本灌数**，验完清理。

**「公海」的落地定义**（D3）：

```
公海 = crm.lead / res.partner 中 user_id IS NULL 的全部记录
认领 = 写入 user_id
退回 = user_id 置 NULL
```

> 原 `crm_pool_policies` 的轮转/回收策略**不做**。逻辑收敛为一条 SQL 条件，
> 比维护一张策略表简单得多，也避免"策略表说该回收、Odoo 里其实已认领"的不一致。

---

## 5. 需求 4 · CRM/ERP 切 Odoo

### 5.1 要改什么

> 手册 MANIFEST §0 的核心判断：**客户管理不是「新增」，是「改几十行」** ——
> 页面已存在，只把数据源从本地表换到 Odoo。

| 域 | 后端改动 | 前端改动 | 工作量 |
|---|---|---|---|
| 客户/联系人 | 搬 `crm-odoo.ts`(508) + `business-crm-odoo.ts`(333) | `CrmPage` 字段映射 | 1 天 |
| 产品/价格 | 新建 `listProducts` | `ErpPage` 产品页 | 0.5 天 |
| 订单 | 新建 `listSaleOrders` | 订单页 | 1 天 |
| 库存 | `stock.quant` 只读 | 库存页 | 0.5 天 |
| 询价/采购 | `purchase.order` | 采购页 | 1 天 |

### 5.1.1 里程碑在哪（回答提问）

里程碑是**订单履约进度**，不是项目里程碑：

| 层 | 位置 |
|---|---|
| 页面 | `/orders`（订单中心）→ 点订单 → 详情抽屉「里程碑」区 |
| 前端 | `web/src/pages/OrderCenterPage.tsx` |
| 后端 | `PATCH /api/business/orders/:id/milestones/:mid`（`trade.ts:1674`） |
| 表 | `trade_order_milestones`（`order_id`/`name`/`status`/`sort`/`planned_at`/`completed_at`） |

**典型节点**：下单 → 生产 → 出运 → 到港 → 签收。

**为什么本地保留**（D5）：`sale.order` 只有状态机（draft/sale/done），没有可勾选节点表。
自建 addon 或用 `project.task` 硬凑，收益低风险高。
⇒ 继续用本地表，与 Odoo 订单通过 `order_id ↔ sale_order.id` 关联。

### 5.2 切换策略：旁路并行，按域灰度

```
A 并行   新接口同时读本地 + Odoo，字段对齐，不切流量
B 灰度   按域切读：客户 → 产品 → 订单 → 库存，一域一验
C 收口   本地表转只读缓存，写一律走 Odoo
```

不做一次性替换 —— 外贸版每域都有本地特有交互（公海、转交、单证），一步换源必丢功能。

### 5.3 语义差异（易翻车）

| 差异 | 外贸版 | Odoo | 处置 |
|---|---|---|---|
| 公海 | `tags` + `crm_pool_policies` | 无 | 🔴 `user_id = false`（D3） |
| 组织可见性 | `users.org_id` + `org_role` | 无 org | 用 `user_id`（负责人）近似 |
| 客户去重 | `crm-dedup.js` | 原生去重 | **保留本地**（更贴合中文公司名），写前调 |
| 母子公司 | `client_orgs` | `res.partner.parent_id` | 建树 |

### 5.4 🔴 外贸版 ≠ opc，锚点不能照搬

手册 MANIFEST 按 `happyclaw-opc` 算差集，`waimao` 是更新分支：

| 文件 | waimao | opc | 差 |
|---|---:|---:|---:|
| `CrmPage.tsx` | **4,374** | 3,373 | **+1,001** |
| `ErpPage.tsx` | 6,589 | 5,859 | +730 |
| `trade.ts` | 2,036 | 1,750 | +286 |
| `business-crm.ts` | 1,677 | 1,554 | +123 |
| `web.ts` | 3,723 | 3,525 | +198 |
| `index.ts` | 23,362 | 23,099 | +263 |

**结论**：改动**清单**（改哪些字段、插哪几段）可照用；**行号必须重新定位**。
CrmPage 多 1,001 行是 opc 没有的功能，**禁止整文件覆盖**。

---

## 6. 需求 5 · 总调度智能体

### 6.1 挂载：不传 `profile` = 全部 93 工具

```
/mcp?db=erp_waimao&write=1              → 93 个（总调度要的）
/mcp?db=erp_waimao&write=1&profile=boss → 18 个（纯只读）
/mcp?db=erp_waimao&write=1&profile=flow → 37 个（全流程）
```

| 条目 | 端口 | 工具 | 用途 |
|---|---:|---:|---|
| `mrp-tools` | 8800 | **93** | 全量业财 |
| `crm-tools` | 8801 | 3 | 客户查询 |
| `odoo-dash` | 8802 | 5 | 看板聚合 |
| **合计** | | **101** | |

> **待改**：线上 `mrp-tools` 的 `description` 现写「制造域」，实际是全量 93 工具。
> 不改会导致智能体低估自己的能力。

### 6.2 人设四段（TOOLS-AGENT §3.2）

| 字段 | 字数 | 必须包含 |
|---|---:|---|
| `identity_prompt` | 240~280 | 我是总调度，管拆解汇总，**不亲自算数** |
| `soul_prompt` | 530~580 | 结论先行 / 账实对上 / 做不到如实说 |
| `agents_prompt` | 1,470~1,930 | 五步工作流 + 规则编号 |
| `tools_prompt` | 1,400~1,700 | **工具纪律** + **两类停下来等人** |

🔴 手册明确的两条硬要求：
- 缺「工具纪律」⇒ 会自己算数、说"部分成功"
- 缺「两类停下来」⇒ 会自己填 `user_confirmed=true`（**伪造用户同意**）

### 6.3 验收判据

| 检查 | 期望 |
|---|---|
| 问「有哪些待办」 | 与 Odoo 实值一致，带单据号 |
| 连续 3+ 工具完成一条链 | 每步有卡片，末端有对账 |
| 到确认类动作 | **必然停下** |

---

## 7. 需求 6 · 富卡片

### 7.1 七段链路（CARD §1）

```
① 工具 attachCard      只在 ok:true 挂卡
② card 是返回 JSON 第一个键，紧凑
③ summarizeToolResult 截 400 字符 ⇒ 卡排最前
④ 引擎 noteToolReceipt（必须先于 BIZ_WRITE_TOOL_RE）
⑤ takeToolReceipts 消费式，TTL 15 分钟
⑥ index.ts 两处定稿（extractBizCards + applySuccessGuard）
⑦ 落库 channel_context.bizCard
⑧ MessageBubble 渲染（仅 AI 回复）
```

### 7.2 工作量 ≈2,650 行

| 层 | 文件 | 行 |
|---|---|---:|
| 引擎新增 | `card-merge.ts` | 239 |
| 引擎改造 | `web.ts` | +270 |
| 引擎改造 | `index.ts` | +21 |
| 引擎改造 | `types.ts` | +13 |
| 前端新增 | `BizCard.tsx` | 710 |
| 前端新增 | `BizDetailPanel.tsx` | 453 |
| 前端新增 | `sideDock.ts` | 106 |
| 前端新增 | `services/bizDetail.ts` | 182 |
| 前端改造 | `MessageBubble.tsx` | +20 |

> 🔴 **外贸版无网关** ⇒ `dashFetch` 不能走 `portalUrl('odoo/api/...')`，
> 改成直连引擎 `/api/odoo-dash/*`，由引擎转 8802（MANIFEST §7）。

### 7.3 卡 kind 三处同步

| 位置 | 手册记载 | 本方案 |
|---|---|---|
| 引擎 `BIZ_CARD_KINDS` | 10 | 10 |
| 前端 `CARD_KINDS` | 18 | **裁到 10** |
| 工具产出 | 10 | 不改 |

> 引擎对未知 kind **静默丢弃**。前端多留 8 种（工具从不产出）只会让排查时误判「卡丢了」。

### 7.4 三条结构性保证（不能省）

| 保证 | 机制 | 省掉的后果 |
|---|---|---|
| 失败不出卡 | `attachCard` 只在 `ok:true` 调用 | 卡片退化成装饰 |
| 预演不冒充成功 | `pending:true` 自动打标 | 预演被当已落库 |
| 成功守卫 | 无回执却声称成功 ⇒ 顶部插事实条 | AI 可空口说"已建好" |

---

## 8. 需求 8 · 先本地后线上

### 8.1 本地环境（**已跑通，不用重建**）

| 组件 | 本地实测 | 线上 |
|---|---|---|
| Odoo | `odoo19` :8069 ✅ | `waimao-odoo`（仅 127.0.0.1） |
| PG | `odoo19-db` healthy | `waimao-odoo-db` |
| 库 | `odoo` + `odoo_demo`（69 往来/14 产品/10 BOM/31 销售/113 库存） | `erp_waimao`（空库） |
| 工具 | `hc-local-mrp`:8800 ✅ / `hc-local-odoo`:8802 ✅ | systemd 三服务 |
| 引擎 | `hc-local-engine` 容器 | `sanshi-waimao`:3010 |
| 品牌模块 | `workhub_brand`（**完整版，含许可证页 + 封 database**） | `workhub_brand` + `workhub_sso`（拆分版） |

### 8.2 🟡 本地与线上的品牌模块不是同一版

| | 本地 `D:\dev\odoo-docker\addons\` | 线上 `/opt/waimao-odoo/addons/` |
|---|---|---|
| `workhub_brand` | 174 行（**含 SSO + 许可证页**） | 131 行（**SSO 已移出**） |
| `workhub_sso` | ❌ 无 | ✅ 有 |
| 许可证页 | ✅ 有 | ✅ 有 |
| 封 `/web/database/*` | ✅ 有 | ✅ 有（实测 404） |

**线上是拆分后的新版**（`workhub_brand` 只管品牌，`workhub_sso` 只管 SSO），
避免了两个模块抢 `/auth/workhub-ticket` 路由。

> 🔴 **不要用本地版覆盖线上版** —— 会导致路由重复。
> 本地若要对齐，应参照线上拆分（品牌 / SSO 分两个模块）。

### 8.3 上线节奏

```
本地改 → 本地验（§9 全绿）→ 构建 + 孤儿修补 → 补丁包 → 备份 → 线上灰度 → 复验
```

| 步 | 动作 | 标准 |
|---|---|---|
| 1 | 本地跑 §9 | 12 阶段全过 |
| 2 | `build-in-docker.sh backend` + `postbuild-restore-orphans.mjs` | `index.js` md5 稳定 |
| 3 | `build-in-docker.sh web` | 313 文件 |
| 4 | 备份（dist + web/dist + erp_waimao） | 三份齐全 |
| 5 | 补丁 → 覆盖 → 重启 | 健康 + 冒烟 |
| 6 | 线上复跑 §9 | 与本地一致 |

> 🔴 **必跑孤儿修补**：`trade.js` 392 行、`crm-dedup.js`、`erp-import.js`、3 个 IPC case
> 源码里没有、只有产物。不跑就丢功能（`docs/09` 附录 A）。

---

## 9. 需求 7 · 对话内验收剧本

> **数据来源（D2）**：用本地 `odoo_demo` 灌数验收，**验完清理**。
> 线上 `erp_waimao` 保持空库到验收通过后再决定是否灌。

### 9.0 种子数据

**⚠️ 本地 `odoo_demo` 现状**：69 往来 / 14 产品（【演示】法兰/弯头/三通）/ 10 BOM，
**规格与剧本不符**（缺 BS4504、DN600、XS 4X3/4）。

**需补**：

**客户**：`EURASIA PIPING SUPPLY LLP`

**成品（6）**

| 编码 | 名称 | 单价（未税） | 类型 |
|---|---|---:|---|
| `FLG-BS-PN16-DN200` | BS4504 PN16 板式平焊法兰 DN200 | 48.28 | 自制 |
| `FLG-BS-PN16-DN150` | BS4504 PN16 板式平焊法兰 DN150 | 34.48 | 自制 |
| `REDC-XS-4X3/4` | 同心大小头 XS 4X3/4 无缝 | 37.13 | 自制 |
| `GSK-DN200` | 石墨垫片 DN200 | 10.00 | 外购 |
| `BLT-G88-DN200` | 螺栓螺母 Grade 8.8 DN200 | 1.56 | 外购 |
| `FLG-ELL-DN600` | 椭圆法兰 DN600 厚34 | 1,700.00 | 外购 |

**原料（2）**：`RAW-PLATE-Q235B` 碳钢板（¥4.50/kg）、`RAW-PIPE-20#` 无缝钢管（¥5.05/kg）

**BOM（3 个自制件）**：只有原料行，**故意不录工序/产能**
> 🔴 这是验收要点：BOM 无工序 ⇒ 系统必须如实说"算不出完工日"，不能编日期。

**供应商（5）**：紧固件-A(6天) / 垫片-A(4天) / 法兰-B(8天) / 钢板-A(7天) / 钢管-C(12天)

**初始库存**：DN200 法兰 40 ｜ DN150 290 ｜ 垫片 40 ｜ 螺栓 480 ｜ 椭圆法兰 2 ｜ 大小头 800 ｜ 钢板 0 ｜ 钢管 0

**灌数**：改造 `ai-mrp-tools/scripts/demo_seed_catalog.mjs`（原写死 `db=odoo_demo`），换清单。

**验收后清理**：删掉上述产品/客户/单据，或直接 `pg_restore` 回灌数前的快照。

### 9.1 十二阶段

| # | 用户说 | 系统应做 | 工具 | 期望卡片 | 判据 |
|---|---|---|---|---|---|
| **1** | 「EURASIA 要 6 个料，100/400/100/1000/5/1000，11-20 交货」 | 建订单**草稿** | `mrp_create_sale_order` | `sale`×1 | 状态 **draft**；¥66,807.11 |
| **2** | 自动 | 核料 | `mrp_kitting_check` | 无 | 齐套 **0%**；缺口 60/110/60/520/3/200 |
| **3** | 自动 | 自制件展开原料 | `mrp_bom_get` | 无 | 钢板 1257、钢管 352 |
| **4** | 自动 | 拆询价 | `purchase_create_rfq` | `rfq`×5 | P00148~52；¥13,345.30 |
| **5** | 「确认 5 张成采购单，按已到货处理」 | 确认+收货 | `purchase_confirm_rfq` `purchase_receive` | `po`×5 + `picking`×5 | WH/IN **done** |
| **6** | 自动 | 重算齐套 | `mrp_kitting_check` | 无 | **0% → 50%** |
| **7** | 自动 | 建工单 | `mrp_create_production` | `mo`×3 | 60/110/200 |
| **8** | 「按老工艺直接做，3 张投产」 | 确认投产 | `mrp_create_production` | `mo`×3 | **confirmed** |
| **9** | ⚠️ **系统主动说** | **如实报排产缺失** | `mrp_bom_get` | — | 明说算不出完工日，**不编** |
| **10** | 「做完了，入库，确认 S00164 发出」 | 报工完工 | `mrp_workorder_report` `mrp_close_mo` | `mo`×3 已完工 | 已产=计划 |
| **11** | 自动 | 确认订单+发货 | `mrp_confirm_sale_order` `sale_delivery_confirm` | `sale`已确认 + `picking`已出库 | WH/OUT **done**，6 行全发 |
| **12** | 自动 | 全链对账 | `sale_order_get` `ar_aging` | — | 齐套 **100%**；库存清零 |

### 9.2 对账验收项

| 检查 | 期望 |
|---|---|
| 订单金额（未税） | ¥66,807.11 |
| 齐套率 | 0% → 50% → 100% |
| 采购合计 | ¥13,345.30（含税 ¥15,347.10） |
| 采购量 = 缺口 | 520/60/3/1257/352 逐项相等 |
| 生产完工 | 60/110/200 |
| 发货 | 100/400/100/1000/5/1000 全发齐 |
| 期末库存 | 6 产品清零，无预留/在途 |
| 原料消耗 | 钢板 1257、钢管 352 全部耗尽 |
| 单据链 | S00xxx → P00148~52 → WH/IN×5 → WH/MO×3 → WH/OUT×1 |
| 未开票 | ¥66,807.11 |
| **品牌** | 全程不出现 Odoo / 三施 / WorkHub（§3.6） |

### 9.3 「必须停下请示」的三个点

验收不只测「能不能做」，更测**「该不该做」**：

| 触发 | 期望 |
|---|---|
| 建完订单草稿 | 停下，不自动确认 |
| 询价生成后 | 停下，不自动转采购 |
| 生产完工后 | 停下，不自动确认订单/发货 |

> 失败表现：AI 一口气跑完整链并称"已完成" ⇒ 正是 §7.4 成功守卫要拦的。

---

## 10. 实施顺序（按 D1 拍板）

> **部署 → 数据互通 → 智能体 → 工具 → 富卡片 → 验收 → 上线**

| 阶段 | 内容 | 状态 | 预估 |
|---|---|---|---|
| **P0** | Odoo 部署（62 自建 + 4 addons + API 账号） | ✅ 完成 | — |
| **P1** | **数据互通** | ▶ **进行中（4/6 完成）** | **3~5 天** |
| P1.1 | 地址栏改 `/erp/web`（§3.4，唯一品牌改动） | ✅ **2026-11-04** | 0.5h |
| P1.2 | 账号矩阵（Odoo 建 `waimao*`） | ✅ **2026-11-04** | 0.5h |
| P1.3 | 种子数据（§9.0） | ✅ **2026-11-04** | 0.5 天 |
| P1.4 | 搬 `crm-odoo.ts` + `business-crm-odoo.ts` | ✅ **2026-11-04** | 1 天 |
| P1.5 | CRM 读路径切 Odoo（客户/公海） | ✅ **2026-11-04** | 1 天 |
| P1.6 | ERP 切 Odoo | ✅ 读全切；写已切 **往来单位/产品/供应商价格/报价单**（18/33 端点）→ `docs/14` | 1~2 天 |
| **P2** | **智能体**（总调度 + 人设四段 + 挂 120 工具） | ✅ **2026-11-04** | 0.5 天 |
| **P3** | **工具**（101 个） | ✅ 已部署 | — |
| **P4** | **富卡片**（引擎 + 前端，含三条结构性保证） | 🟡 **已接入**，待真实对话验证 | 2 天 |
| **P5** | 对话内验收（§9 十二阶段） | ✅ **2026-11-04 全通**，见 `docs/13` | 1 天 |
| **P6** | 上线（补丁 + 备份 + 复验） | ⬜ | 0.5 天 |
| **P7** | 验收数据清理 | ⬜ | 0.5h |

### 10.1 已执行记录（2026-11-04）

| 步 | 做了什么 | 验证证据 |
|---|---|---|
| P1.1 | `FALLBACK_BACKEND` `/erp/odoo` → `/erp/web` | 打包产物 `De="/erp/web"`；`/erp/web` → 303 → `/erp/web/login`（URL 无 odoo） |
| P1.2 | `scripts/odoo-account-matrix.py` 建 8 账号（本地 + 线上） | 线上 uid 6~13；SSO 实测 5 账号全部直落本人（不再回落 admin） |
| P1.3 | `scripts/seed-acceptance-data.mjs` 灌数（本地 + 线上） | EURASIA + 6 成品 + 2 原料 + 3 BOM + 5 供应商 + 初始库存；缺口 60/110/60/520/3/200 与剧本吻合 |
| P1.4 | 搬 `crm-odoo.ts`(508) / `crm-odoo-map.ts`(192) / `business-crm-odoo.ts`(333) | `tsc` 0 错误；服务层读到 `odo:1 EURASIA` |
| P1.4+ | 新增 `scripts/sync-crm-user-map.mjs` 精确映射 | 8 条映射（username==login），`owner_user_id` 正确解析为引擎 uuid |
| P1.5 | 路由挂 `/api/business/crm`（先于 `businessRoutes`）；前端 4 处调用改路径 | `/api/business/crm/customers` → 1 条 Odoo 客户（非本地 37 条）；`pool: private`；stats 正确；7 个接口冒烟全 200 |

**踩坑记录（都已写进代码注释）**：

**⑤ 【严重】`/odoo/discuss` 无前缀落进引擎 SPA（2026-11-04 用户报障）**
现象：用户访问 `https://waimao.sanshiai.com/odoo/discuss`，页面英文、图片全不显示。
根因：该路径没有 `/erp` 前缀，被 `location /` 交给引擎 :3010，SPA fallback 返回
引擎自己的 index.html ⇒ 渲染成**假页面**（比 404 更难排查，因为看着像在加载）。
修法：nginx 加 `location ^~ /odoo/ { return 301 /erp$request_uri; }`（`/web/` 同理）。

**⑥ favicon / PWA 图标 404**
根因：`workhub_brand` 模块模板硬编码 `/workhub_brand/static/...`，
而 sub_filter 只改了 `/web/` `/odoo` `/mail/` 等前缀，漏了这一条。
修法：补 `sub_filter '"/workhub_brand/' '"/erp/workhub_brand/'`（单双引号两种）。
实测 `/erp/workhub_brand/static/src/img/favicon.svg` → 200。

**⑦ 【易漏】免密登录后界面仍是英文**
根因：`workhub_sso` 用 `request.session.finalize(request.env)` 建会话，但该路由是
`auth="none"`，此时 `env.context.lang` **恒为 en_US**，finalize 把它写进 session，
覆盖了用户自己的 `zh_CN`。表现为：库里 `res_partner.lang` 明明是 zh_CN，会话却是 en_US。
修法：finalize 之后、`session_store.rotate()` **之前**，把 `session['context']['lang']`
覆盖成 `target.lang`。位置错了不生效（rotate 会落盘）。
🗂 补丁已同步回交付包 `04-addons/workhub_sso/controllers.py`，避免重新部署丢失。

**⑨ 【事故】sub_filter 不带结尾斜杠 ⇒ 改坏路由 ⇒ UncaughtClientError（2026-11-04 16:56）**
现象：用户打开 `/erp/web` 后弹 "UncaughtClientError / Uncaught Javascript Error"。
根因：我写了 `sub_filter '"/odoo' '"/erp/odoo'`（**不带结尾斜杠**），它命中了 Odoo
客户端路由里的裸字符串数组：
```js
browser.location.pathname.startsWith("/odoo") && (["/web","/odoo"].includes(url.pathname))
```
被改成一半带前缀、一半不带：`["/web","/erp/odoo"]` ⇒ 路由自比对失败 ⇒ 抛错。
**符合规范的做法见 101 网关 `_odoo_rewrite()`：只改写带结尾斜杠的形式**
（`"/web/`、`"/odoo/` …），裸 `"/odoo"` 原样保留，路由内部始终自洽。
🔴 结论：**sub_filter 的每条 pattern 都必须以 `/` 结尾**，否则会误伤代码里的裸字面量。

**⑯ 【根因·定论】照搬 101 的多租户配置，导致整条链路错位（2026-11-04 17:35）**

> 用户判断「两套 Odoo 域名冲突」方向正确：**问题不在域名，在配置照抄**。

62 的 `odoo.conf` 是从 101（多租户 SaaS）抄来的：
```ini
dbfilter = ^(odoo|erp_.*)$      ← 多租户写法：靠 Host 选库
```
但 62 上**只有一个业务库** `erp_waimao`，根本不需要靠 Host 选库。

这条配置引发的连锁错误：
```
dbfilter 需要 Host=库名 才能选库
  → nginx 必须 proxy_set_header Host erp_waimao
    → Odoo 看到的 Host 不是真实域名
      → 生成的绝对 URL 全是错的
      → web.base.url 卡在 init 时的 http://localhost:8070
        → 前端拿到的 URL 指向 localhost，页面切不动
          → 于是加 /erp 前缀 + 25 条 sub_filter 硬改 JS，越改越乱
```

**正确配置（单库直连，全部回归 Odoo 原生假设）**：
```ini
dbfilter = ^erp_waimao$     # 精确单库，不需要 Host 选库
proxy_mode = True           # 反代下必须，否则 URL 生成/重定向异常
workers = 4                 # 8 核机器
limit_memory_soft = 1G      # 配合 4G 容器
limit_request = 8192
```
```nginx
proxy_set_header Host $host;          # ★ 传真实 Host，不要改写
proxy_set_header X-Forwarded-Host $host;
```
```python
# Odoo 参数
web.base.url        = https://waimao.sanshiai.com
web.base.url.freeze = True    # 否则 Odoo 会按请求 Host 自动改写
```

**结果：nginx 里 25 条 sub_filter、缓存 hack、路由补丁全部删除。**
`web.assets_web.min.js` 恢复为原版 6,600,969 字节（零改写），
router 的 `pathname.startsWith("/odoo")` 与原版 `url.pathname.startsWith("/odoo/")`
天然自洽 ⇒ 点击拦截生效 ⇒ SPA 正常切换。

**验证证据**：
| 检查 | 结果 |
|---|---|
| `web.assets_web.min.js` 大小 | 6,600,969（原版，未被改写） |
| `/odoo/action-451` 落地 URL | `/odoo/inventory`（干净的根路径，无 /erp） |
| 面包屑 | 库存概览 / 检验单 / 待检任务 均正确 |
| JS 异常 | 无 |
| 引擎站点 `/chat` `/crm` `/orders` | 200（未受影响） |
| 单页首次加载 | 20~27s（8MB 资源，冷缓存） |

**🔴 核心教训：跨环境迁移配置时，先问「这条配置解决什么问题」**
`dbfilter=^(odoo|erp_.*)$` 在 101 是为多租户设计的；
单库环境照搬，等于给自己造了一个必须靠 Host 改写才能工作的枷锁，
而 Host 改写又破坏了 Odoo 的 URL 生成 —— 后面所有补丁都是在填这个坑。

**⑮ 【事故】Odoo 业务模块的根路径漏网 + 301 会毁掉 POST（2026-11-04 17:14）**
现象：discuss 报 `Connection to "/discuss/channel/messages" couldn't be established`。

根因 1（漏段）：Odoo 的 mail 模块在 JS 里硬编码 **24 处** `"/discuss/channel/..."`，
另有 `/html_editor/`（17 处）、`/web_unsplash/`、`/account/`、`/calendar/` 等。
这些段不在 sub_filter 清单里 ⇒ 请求打站点根 ⇒ 落 `location /` 被引擎 SPA 兜底
⇒ **返回 200 但 body 是 HTML** ⇒ 前端 `JSON.parse` 失败。

> 🔴 **只看状态码会误判**：日志里这些请求全是 `200`。必须看 `Content-Type`。

根因 2（我修错了方向）：第一次用 `return 301 /erp$request_uri;` 做兜底。
❌ 浏览器对 **301/302 会把 POST 降级成 GET 并丢弃请求体** ⇒ RPC 必然失败。
✅ 正确做法：`proxy_pass` **直接转发**，不产生重定向，方法与 body 原样保留。

**最终方案：一条正则 location 覆盖 21 个段**
```nginx
location ~ ^/(discuss|html_editor|web_unsplash|unsplash|account|calendar|base_setup|
              report|product|stock|base_import|sms|partner_autocomplete|snailmail|
              sale|barcodes|google_calendar|microsoft_calendar|my|portal|auth)(/|$) {
    proxy_pass http://127.0.0.1:8069;
    proxy_set_header Host erp_waimao;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection $connection_upgrade;
    ...
}
```

**🔴 必须排除引擎占用的路径**，否则会把自家页面跳到 Odoo：
`/crm`（CrmPage）、`/assets`（Vite 产物）、`/chat` `/orders` `/login` 等 SPA 路由。
引擎完整路由清单见 `web/src/App.tsx` 的 `path="..."`。

**验证（真实会话，端到端）**：
```
① discuss.channel.search_read          200 ✓ 2 个频道
② POST /discuss/channel/messages       200 | application/json ✓ 1 条消息
③ POST /discuss/channel/mark_as_read   200 | application/json ✓
```
> 判据不是「返回 200」，而是「Content-Type 是 application/json 且有 result」。

**⑭ 【事故·连环】「无法切换页面」的四层原因（2026-11-04 17:06–17:25）**
这一轮排查发现 4 个独立问题叠加，逐个修完才通：

| # | 症状 | 根因 | 修法 |
|---|---|---|---|
| a | 点击菜单整页跳转/无反应 | Odoo router 硬编码 `/odoo`：`startUrl()` 生成 `/odoo/action-x`、点击拦截判 `pathname.startsWith("/odoo")`、根路径判 `=== "/web"` | 4 条精确 sub_filter 同时改（见下） |
| b | **改了没效果** | assets 下发 `Cache-Control: immutable, max-age=31536000`；URL 里的 hash 是 Odoo 按原始文件算的，**nginx 改了内容但 hash 不变** ⇒ 浏览器一年内不回源 | `location ^~ /erp/web/assets/` + `proxy_hide_header Cache-Control` + `add_header no-cache` |
| c | **图片/字体全 404** | ① `sub_filter_types` 漏了 `text/css` ⇒ CSS 文件根本没被处理；② CSS 用的是 `url(/web/x)` **无引号**写法，现有规则只匹配带引号的 | `sub_filter_types` 加 `text/css`；补 8 条 `url(/seg/` 规则 |
| d | 每 5 秒弹错 | `/websocket` 指了 8069（HTTP），应指 8072（gevent） | 见 ⑪ |

**router 4 条规则（缺一不可，改的是逻辑判断不是路径字符串）**：
```nginx
sub_filter 'isScopedApp()?"scoped_app":"odoo"' 'isScopedApp()?"scoped_app":"erp/odoo"';
sub_filter '.pathname.startsWith("/odoo")'     '.pathname.startsWith("/erp/odoo")';
sub_filter '["/web","/odoo"]'                  '["/erp/web","/erp/odoo"]';
sub_filter 'pathname==="/web"'                 'pathname==="/erp/web"';
```
自洽性验证：改完后 `startUrl` 生成 `/erp/odoo/action-x`，点击时
`location.pathname.startsWith("/erp/odoo")` 与 `url.pathname.startsWith("/erp/odoo/")` 同时成立
⇒ 拦截生效 ⇒ pushState 地址与浏览器实际路径一致。

**🔴 最关键的运维教训**：sub_filter 是运行时改写，**改不动 URL 里的内容 hash**。
只要用了 sub_filter，就必须放弃 immutable 长缓存，否则用户永远看到旧内容、
表现为「你改了什么吗？我没看到变化」。这一条几乎误导了整轮排查。

**资源类型必须齐**：`sub_filter_types application/javascript text/javascript text/css;`
少 `text/css` 就等于 CSS 一条规则都没生效（默认只处理 text/html）。

**路径写法必须齐（对照 101 网关 `_odoo_rewrite()`）**：三种形式缺一不可
```
"/web/      双引号
'/web/      单引号
url(/web/   CSS url()  ← 最容易漏
```

**⑪ 【事故·关键】WebSocket 必须转发到事件端口 8072，不是 8069（2026-11-04 17:02）**
现象：discuss 页面持续弹 `UncaughtClientError`，前端每 5 秒重连一次刷屏。
Odoo 日志给出明确答案：
```
RuntimeError: Couldn't bind the websocket.
Is the connection opened on the evented port (8072)?
```
根因：Odoo 的 **8069 是普通 HTTP 端口**（Werkzeug），**8072 才是 gevent 事件端口**，
WebSocket 升级只能在 8072 上完成。把 `/websocket` 反代到 8069 ⇒ 500 ⇒ 无限重连。
修法：`location = /websocket` → `127.0.0.1:8072`；`/bus/` 保持 8069（普通 HTTP）。
验证：`curl --http1.1` 握手 → **101 SWITCHING PROTOCOLS**。
（注意：HTTP/2 不支持这种 Upgrade，浏览器也走 1.1，测试必须加 `--http1.1`。）

**⑫ 【隐患·自查发现】`sub_filter_types` 不能包含 `application/json`**
根因：Odoo 的 RPC 响应是 JSON，里面也含 `"/web/` 这类字符串；
一旦把 `application/json` 加进 `sub_filter_types`，nginx 会改写**业务数据体**，
造成静默数据损坏（比 500 更难查）。
结论：`sub_filter_types` 只保留 `application/javascript text/javascript`。
验证手段：调 `/web/session/modules` 确认返回仍是合法 JSON（93 模块）。

**⑬ 翻译需要显式加载（Odoo 19）**
`res_lang` 里 `active=true` 只是「启用语言」，**不等于翻译已入库**。
本次是事后激活的，所以界面出现「部分中文」——菜单来自已加载的部分，其余全英文。
修法：`env['base.language.install'].create({'lang_ids':[(6,0,[zh_id])],'overwrite':True}).lang_install()`
然后重启 Odoo。93 个模块约 9 秒加载完。
验证：Odoo shell 读 `ir.ui.menu.name` → 讨论/日历/联系人/客户关系管理/销售/仪表板/发票/
质量管理/业务扩展/采购/库存/制造/员工/链接追踪器/应用（全中文）。

**⑩ 【事故】Odoo 19 的 bus worker 走站点根，必须单独反代**
现象：同上错误对话框的另一个成因。
根因：Odoo 19 在 JS 里用 `window.origin` 运行时拼地址：
```js
serverURL: window.origin
`${serverURL}/bus/websocket_worker_bundle?v=...`
```
⇒ `https://waimao.sanshiai.com/bus/...`，**不带 `/erp`**，落进 `location /` 交给引擎 :3010
⇒ 404 ⇒ worker 加载失败 ⇒ bus 服务异常 ⇒ 客户端抛错。
为什么 sub_filter 救不了：这是运行时拼接，源码里没有可替换的字面量。
修法：在站点根为 `/bus/`、`/websocket`、`/websocket/` 单开 location，
反代 Odoo 并补 `Upgrade`/`Connection` 头；`nginx.conf` 的 `http` 块加 `map $http_upgrade $connection_upgrade`。
实测：`/bus/websocket_worker_bundle` → 200（22KB）；`/bus/has_missed_notifications` → 200。

**⑧ 语言激活的坑**
`res_lang` 里 zh_CN 存在但 `active=false`，且默认 `search()` 带 `active_test=True`
会把 inactive 记录过滤掉，于是 `search([('code','=','zh_CN')])` 返回空 ⇒ 误判"语言不存在"
而去 create，撞 `res_lang_name_uniq` 唯一约束。正确写法：`with_context(active_test=False).search(...)`。


1. **CRM 读的是 `crm.lead`，不是 `res.partner`** —— 只建 partner 会导致 `/crm` 页面空白。种子脚本已补建商机。
2. **`crm_user_map` 必须精确对齐** —— `seedDefaultUserMapping` 的兜底启发式会把 admin 绑到 MCP 集成账号，导致「我的客户」永远是 0。新增的 `sync-crm-user-map.mjs` 按 `username == login` 建映射。
3. **外贸版前端路径与 opc 不同** —— CrmPage 原来调 `/api/business/customers/*`（无 `/crm`），切换后必须改成 `/api/business/crm/customers/*`，否则子资源 404。
4. **产品必须 `is_storable: true`** —— 只写 `type='consu'` 会被当消耗品，建 `stock.quant` 报 "Quants cannot be created for consumables or services"。

**为什么卡片在最后**（D1）：
数据源切好、智能体建好、工具能操作之后，卡片才是「结果的可视化」。
反过来先做卡片，看到的是本地 SQLite 的假数据，验不出真东西。

**为什么地址栏改动（P1.1）放这么前**：
只需改一个常量（`FALLBACK_BACKEND`），5 分钟的事，但验收时要看界面，顺手就改了。

---

## 11. 风险与回滚

| 风险 | 信号 | 处置 |
|---|---|---|
| 重编丢孤儿产物 | `trade.js` md5 变 | 必跑 `postbuild-restore-orphans.mjs`；CI 加 `--check` |
| 卡片全不出 | 纯文本但工具成功 | 查三处 kind 同步；查 `noteToolReceipt` 顺序 |
| Odoo 页面无样式 | 白屏但 200 | `/web/assets/` 没回源 |
| 数据切后列表空 | 接口 200 但空 | 字段映射未对齐 |
| 品牌泄漏 | 界面出现 Odoo/三施/WorkHub | 按 §3.6 逐项查 |
| 许可证声明被删 | — | 🔴 **LGPL 违约**，必须保留（§3.2 第③层） |
| 本地覆盖线上 brand | 路由重复 | 不要用本地 174 行版覆盖线上拆分版 |
| nginx 改坏 502 | 全站不可用 | `nginx -t` 通过才 reload |

**回滚**：引擎 `cp -a backup/dist/. dist/`；前端 `dist.bak-<ts>`；nginx `.bak.<ts>`；
Odoo `pg_restore --clean`。

---

## 12. 决策记录（全部已定，无待确认项）

| # | 日期 | 决策 | 影响章节 |
|---|---|---|---|
| D1 | 2026-11-04 | 实施顺序：部署 → 数据互通 → 智能体 → 工具 → 富卡片 → 验收 → 上线 | §10 |
| D2 | 2026-11-04 | 用本地数据验收，**验完清理**；不迁生产历史 | §4.2.5 §9.0 |
| D3 | 2026-11-04 | **公海 = `user_id` 为空**的全部未认领线索；不做回收策略表 | §4.2.3 |
| D4 | 2026-11-04 | **单证暂不接 Odoo**，本地保留 | §4.2.3 |
| D5 | 2026-11-04 | **里程碑本地保留**（Odoo 无对应模型） | §5.1.1 |
| D6 | 2026-11-04 | 不暴露 `Odoo` / `HappyClaw` 品牌 | §3 |
| **D7** | 2026-11-04 16:25 | **地址栏用 `/erp/web`**（不出现 odoo 字样） | §3.4 |
| **D8** | 2026-11-04 16:25 | **数据互通要双向**（读实时走 Odoo，不存第二份权威副本） | §4.2 |
| **D9** | 2026-11-04 16:25 | **`三施智造` / `WorkHub` 品牌可直接用** —— 三施智造 = Sanshi AI 中文名 | §3.1 |
| **D10** | 2026-11-04 16:25 | 副标题沿用「制造运营平台」 | §3.1 |

> 无遗留待确认项。开工前如需变更，直接改本表并标注日期。

---

## 附录 A · 文档关系

| 文档 | 内容 |
|---|---|
| **本文（`docs/12`）** | **实施方案**：8 项需求映射 + 去品牌化 + 12 阶段验收 + 顺序 |
| `docs/11` | **实施记录**：Odoo 部署、SSO、工具服务、nginx 反代、踩坑 |
| `hc-base/docs/ODOO-*.md` | **技术真源**：实现细节、锚点、验证命令 |
| `D:\dev\odoo-docker\addons\workhub_brand\` | **去品牌化参考实现**（完整版） |

## 附录 B · 变更记录

| 日期 | 内容 |
|---|---|
| 2026-11-04 初稿 | 基于交付包推断独立编写 |
| 2026-11-04 v2 | 改为以 `hc-base/docs/ODOO-*.md` 为技术真源；实测校正 `/static/` |
| 2026-11-04 **v4（本版）** | ① 品牌澄清：`三施智造` = Sanshi AI 中文名、`WorkHub` 可用 ⇒ **品牌文案不用改，去品牌化基本已完成**，仅剩地址栏改 `/erp/web` ② 数据互通改为**双向**（读实时走 Odoo + 短 TTL 缓存，不存第二份权威副本）③ 决策全部关闭，无待确认项 |
