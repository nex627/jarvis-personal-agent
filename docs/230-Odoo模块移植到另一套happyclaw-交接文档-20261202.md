# 230 · Odoo 模块移植 · 执行手册（代码路径与步骤）

> 日期：2026-12-02（2026-12-02 二次修订：**范围收敛到 `/opt/sanshi-base-test/` 单实例**）
> ⚠️ **先读 `docs/231-Odoo模块移植计划-范围与清单-20261202.md` 确认范围，再读本手册。** 本文只讲「代码在哪、怎么搬」，不讲「搬多少、搬哪些」。
> 面向读者：另一套 happyclaw 的执行 agent（照本文档**连上服务器取代码**，按顺序移植）
> 一句话：**只搬 `/opt/sanshi-base-test/` 这一个实例。它靠 factory + Odoo 连接器直连 Odoo 跑配方应用；富卡片/看板/ERP 业务接口在 3001 引擎侧，本次不搬。**

---

## ★ 服务器地址与代码位置（happyclaw 从这里读代码）

**代码在线上测试服，不在本地仓库。** 下面所有路径都是**服务器上已核实的真实路径**（2026-12-02 实测），可直接 `ssh` / `scp`。

### 连接信息

| 项 | 值 |
|---|---|
| 服务器 | `101.43.152.61`（测试服，域名 `https://erp.sanshiai.com/base-test/`） |
| SSH | `ssh root@101.43.152.61`（已配密钥，免密） |
| 取文件 | `scp root@101.43.152.61:<绝对路径> <本地>` |
| 系统 | systemd 直跑 node（非容器）；nginx `/base-test/` 剥前缀 |

### 唯一代码根目录

| 根目录 | 内容 |
|---|---|
| `/opt/sanshi-base-test/` | **本次唯一要搬的实例**：`base-server/`（factory + connector）、`recipes/`、`sql/`、`web/src/`、`web/dist/`、`config/`、`apps/`、`console/` |

⚠️ **不要再读 `/opt/sanshi-engine-src/`。** 那是另一个实例（3001 引擎），富卡片产卡、看板代理、67 个 ERP/CRM 接口都在那边，本次不搬（用户 2026-12-02 确认「没有就不要了」）。

### Odoo 实例与外部服务

| 服务 | 地址 | 说明 |
|---|---|---|
| Odoo 19 实例 | 容器 `workhub-odoo`，`127.0.0.1:8069`（也映射 `0.0.0.0:8069`） | 业务真源；库 `odoo` / `erp_<tenant>` |
| Odoo 凭据 | `/opt/sanshi-base-test/config/secrets.local.env`（`ODOO_BASE_URL` / `ODOO_DB` / `ODOO_USER` / `ODOO_PASSWORD`） | **敏感，不要抄进文档/对外** |
| 前端产物 | `/opt/sanshi-base-test/web/dist/`（子路径 `/base-test/` 构建） | 直接可取，勿用本地根路径产物 |
| 底座进程 | systemd `sanshi-base-test.service` → `node base-server/server.mjs`，端口 8787 | systemd 明确标注 "independent instance" |

> 另有一台**生产服** `62.234.28.244`（`waimao.sanshiai.com`），只有编译产物无源码；本次以测试服为准。

---

## 0. 给执行 agent 的起步指令（先读这三条）

1. **只从一个目录取代码**：`/opt/sanshi-base-test/`。不要再去 `/opt/sanshi-engine-src/` 拼代码——那是另一个实例。
2. **Odoo 本身不在这个目录里**。它是独立的 Odoo 19 容器 `workhub-odoo`（`127.0.0.1:8069`）。目标环境必须先有一个可连的 Odoo 和对应数据库，否则配方页全是 500。
3. **富卡片/看板/ERP 业务接口不要了**。这些依赖 3001 引擎，base-test 里只有调用它们的前端组件、没有后端。目标环境没有引擎时对应页面会 404，验收时跳过，不算失败。

**建议阅读顺序**：
```
docs/231-Odoo模块移植计划-范围与清单-20261202.md       ← 先读：范围已收敛到 base-test 单实例
docs/212-Odoo相关模块策划-20261129.md                   ← 什么算「Odoo 相关模块」，7 个配方
docs/weave/63-Odoo为业务底座的CRM与ERP契约.md           ← factory + connector 六动词的设计契约
docs/weave/64-通用智能应用工厂方案.md                    ← 配方驱动、零前端定制的架构
docs/11-Odoo接入部署记录.md                             ← 连接与部署形态（JSON-RPC、凭据）
```

---

## 1. 移植范围：包含哪些界面

只有**配方驱动页**是本次范围（数据来自 Odoo，零前端定制）；业务经营页依赖 3001 引擎，不搬。

### 1.1 智能 ERP / 应用工厂页（配方驱动，Odoo 取数）— 本次范围

| 路由 | 组件文件 | 数据来源 |
|---|---|---|
| `/apps/erp` | `web/src/pages/erp/SmartErpPage.tsx` | 合并 `origin=odoo` 的配方 |
| `/apps/erp/:appKey` | `web/src/pages/erp/ErpModulePage.tsx` | 渲染 `GenericAppPage` |
| `/app/f/:appKey` | `web/src/factory/GenericAppPage.tsx` | `GET /base-sdk/v1/app/factory/data/:appKey` |
| `/app/crm` | `web/src/pages/CrmAppPage.tsx` | 同上（配方驱动的 CRM） |

配方 7 个 app_key：`crm` / `sale` / `finance` / `product` / `purchase` / `stock` / `project`。
每个 4 份文件：`recipes/<key>.json` + `*.manifest.json` + `*.policy.json` + `base-server/connectors/odoo/<key>.json`。

### 1.2 不搬的界面（依赖 3001 引擎，base-test 没后端）

| 路由 | 组件文件 | 为什么不要 |
|---|---|---|
| `/dashboard` | `web/src/pages/dashboard/BusinessDashboardPage.tsx` | 走 `/api/odoo-dash/*`，后端在引擎 + `ai-odoo-tools:8802` |
| `/crm` | `web/src/pages/CrmPage.tsx` | 走 `/api/business/crm/*`，后端在引擎 |
| `/orders` | `web/src/pages/OrderCenterPage.tsx` | 走 `/api/business/*`、`/api/erp/*`，后端在引擎 |
| `/erp` | `web/src/pages/ErpPage.tsx` | 走 `/api/erp/*`，后端在引擎 |
| 对话里的富卡片 | `web/src/components/chat/BizCard.tsx` | 产卡后端（`odoo-card.ts`）在引擎；渲染器留着但收不到卡 |

### 1.3 明确不要搬（非 Odoo 驱动）

- `web/src/modules/ExpensePage.tsx` / `HrPage.tsx` / `PartnerPage.tsx`：纯前端 mock，刷新还原。
- `web/src/modules/mail/`、`social/`、`website/`、`web/src/pages/AcademyPage.tsx`：非 Odoo 智能应用。
- `docs/150/151/174` 等 OPC 社区文档：产品策划，不是 Odoo 代码模块。

---

## 2. 代码地图：相关代码都是什么、去哪里读

所有路径均相对 `/opt/sanshi-base-test/`。

### 2.1 应用工厂核心（必搬，最先搬）

| 路径 | 作用 | 关键符号 / 行 |
|---|---|---|
| `base-server/factory.mjs` | 工厂核心：配方解析、取数、写回、R1/R2 自检 | `appData` `:437`、`appUpdate` `:766`、`appCreate` `:1001`、`appHealth` `:1179`；`CONNECTORS_DIR` `:32` |
| `base-server/server.mjs` | 路由挂载，产品契约 `/base-sdk/v1/*` | factory 段 `:2543-2760`、`CRM` `:2445`；`API = '/base-sdk/v1'` `:46` |
| `base-server/connectors/index.mjs` | 厂商注册，`DEFAULT_VENDOR = 'odoo'` | `getProvider()` |
| `base-server/connectors/odoo/index.mjs` | **Odoo 六动词**：`search/read/write/create/probe/link/watch/health` | `BASE()` `:20`、`login()` `:54`、`rpc()` `:39`；env `:20-25`；`exec` 自动重登 `:68-79` |

**连接协议**：`POST ${ODOO_BASE_URL}/jsonrpc`，`object.execute_kw`。原生 fetch，无专用 npm 依赖。
`write` 带 `expect.write_date` 乐观锁；`probe()` 走 `fields_get`（带 5 分钟缓存）。

⚠️ `factory.mjs` **不认识任何厂商**：所有底座交互都走 connectors 六动词。配方里绝不出现厂商模型名/字段名（R1 门禁）。

### 2.2 配方与连接器（必搬）

```
recipes/crm.json              recipes/crm.manifest.json      recipes/crm.policy.json
recipes/sale.json             recipes/sale.manifest.json     recipes/sale.policy.json
recipes/finance.json          recipes/finance.manifest.json  recipes/finance.policy.json
recipes/product.json          recipes/product.manifest.json  recipes/product.policy.json
recipes/purchase.json         recipes/purchase.manifest.json recipes/purchase.policy.json
recipes/stock.json            recipes/stock.manifest.json    recipes/stock.policy.json
recipes/project.json          recipes/project.manifest.json  recipes/project.policy.json
base-server/connectors/odoo/{crm,sale,finance,product,purchase,stock,project}.json
```

共 **21 份配方 JSON + 7 份 connector JSON**，缺一不可。
新增一个模块的公式：**4 份 JSON + 注册表一行，零前端代码、零后端定制**（`docs/212 §1.1`）。

R2 静态对账：配方 ⇄ connector ⇄ manifest 三方必须自洽，`factory.mjs:172-224` 会校验。

### 2.3 底座支撑模块（必搬）

| 路径 | 作用 |
|---|---|
| `base-server/perm.mjs` | 权限 |
| `base-server/orgScope.mjs` | 组织隔离 |
| `base-server/identity.mjs` | 身份映射（`odoo_user_map`） |
| `base-server/db.mjs` | 数据库连接 |
| `base-server/circuit.mjs` | 熔断（`guard('odoo')`） |
| `base-server/idem.mjs` | 幂等 |
| `base-server/audit.mjs` | 审计 |
| `base-server/errors.mjs` | 错误码收敛 |
| `base-server/secrets.mjs` | 密钥加载（⚠️ ESM 顶层读 env 的坑见 §5） |

### 2.4 前端（必搬）

| 路径 | 作用 |
|---|---|
| `web/src/factory/GenericAppPage.tsx` | 通用配方页，吃 `/base-sdk/v1/app/factory/data/:appKey` |
| `web/src/pages/CrmAppPage.tsx` | CRM 应用页（就是 GenericAppPage 包一层） |
| `web/src/pages/erp/SmartErpPage.tsx`、`ErpModulePage.tsx` | ERP 入口路由 |
| `web/src/api/base.ts` | `/base-sdk/v1/*` 调用层（注意：此文件也含 `/api/*` 智能层调用，目标无引擎时那些函数不用） |
| `web/dist/` | 前端产物（可直接部署） |
| `web/vite.config.ts` | 构建配置：`VITE_API_PROXY_TARGET`(3001) / `VITE_BASE_API_TARGET`(8787) / `VITE_BASE_PATH` |

### 2.5 数据库 schema（必搬）

| 文件 | 表 / 作用 |
|---|---|
| `sql/m10a-odoo-user-map.sql` | `odoo_user_map`（`org_id,user_id,odoo_uid,odoo_login`），权限 `scope=self` 前置 |
| `sql/m10b-org-odoo-scope.sql` | `org_odoo_scope`（公司隔离边界），含存量组织补 `company_id=1` |
| `base-server/server.mjs:2445` 的 `/base-sdk/v1/app/crm/*` | 读写**本地 `crm_customers` 表**，不是 Odoo（见 231 §1.3） |

⚠️ `sql/m10-crm.sql` 头部注释说「CRM 自建表为真源」是**历史口径**，别照它做判断。本次按「配方页走 Odoo，底座自带 CRM 走本地表」两条线理解。

---

## 3. 配置与环境变量（目标环境必须准备）

### 3.1 环境变量清单（Odoo 连接器用）

```
ODOO_BASE_URL          Odoo 地址，默认 http://127.0.0.1:8069
ODOO_DB                默认库（如 odoo / erp_waimao）
ODOO_USER              Odoo 登录账号
ODOO_PASSWORD          口令（从 /opt/sanshi-base-test/config/secrets.local.env 读，不随代码搬）
ODOO_TIMEOUT_MS        超时，默认 8000
ODOO_FIELD_TTL_MS      字段缓存 TTL，默认 300000
```

**不需要** `ODOO_DASH_URL`（看板不搬）、`ODOO_PUBLIC_BASE_URL`（SSO 不搬）、`ODOO_RPC_MODE`/`ODOO_API_KEY`（JSON-2 通道是引擎侧的，不搬）。

### 3.2 配置落点

- `config/secrets.local.env`：密钥文件，由 `base-server/secrets.mjs` 覆盖同名 env；**不要提交/外传**。
- `base-server/server.mjs`：监听 `PORT=8787`、`HOST=0.0.0.0`（见 systemd unit）。
- nginx：`/base-test/` 剥前缀（`x-forwarded-prefix`）；前端产物按子路径构建。

---

## 4. 移植步骤（按顺序执行，每步有验证）

### 从服务器取代码的标准命令（先做这一步）

```bash
# 连通性
ssh root@101.43.152.61 'hostname'

# 整目录取回（推荐，省事）
scp -r root@101.43.152.61:/opt/sanshi-base-test ./base-test-incoming/

# 取回后剔除以下内容再部署：
#   config/secrets.local.env   口令，目标环境自配
#   data/                      运行期数据（会话/审计/账号），目标环境重新初始化
#   web/dist.old* / web/dist.prev* / web/dist.bak* / web/dist.bad-build-*  历史备份
#   backup/                    历史备份

# 或只取核心文件（更精简）
# scp -r root@101.43.152.61:/opt/sanshi-base-test/base-server ./base-server/
# scp -r root@101.43.152.61:/opt/sanshi-base-test/recipes ./recipes/
# scp -r root@101.43.152.61:/opt/sanshi-base-test/sql ./sql/
# scp -r root@101.43.152.61:/opt/sanshi-base-test/web/dist ./web-dist/

# 注意：不要再 scp /opt/sanshi-engine-src/ —— 那是另一个实例，本次不搬
```

### 步骤 0 · 前置检查
1. 目标环境有可连的 Odoo 19，库、账号、口令就绪。
2. `curl ${ODOO_BASE_URL}/web/login` 返回 200。
3. 目标机器可跑 node（底座进程 :8787），不需要 3001 引擎。

### 步骤 1 · 配置 Odoo 凭据
在目标环境写 `config/secrets.local.env`（`ODOO_BASE_URL` / `ODOO_DB` / `ODOO_USER` / `ODOO_PASSWORD`），不要从测试服拷。

### 步骤 2 · 建 schema
跑 `sql/m10a-odoo-user-map.sql`、`sql/m10b-org-odoo-scope.sql`。
验证：`odoo_user_map` 与 `org_odoo_scope` 两张表建出来。

### 步骤 3 · 启动底座进程
`cd <部署目录> && PORT=8787 HOST=0.0.0.0 node base-server/server.mjs`（systemd 托管更稳）。
验证：`curl http://127.0.0.1:8787/base-sdk/v1/app/factory/recipes` 返回 7 个配方且 R1 自检通过。

### 步骤 4 · 验配方取数与写回
- `GET /base-sdk/v1/app/factory/data/crm` 有真实 Odoo 数据（不是空/demo）。
- `POST /base-sdk/v1/app/factory/data/crm/<rowRef>` 写回后，Odoo 后台能看到改动。
- 连测 7 个 appKey：`crm` / `sale` / `finance` / `product` / `purchase` / `stock` / `project`。

### 步骤 5 · 部署前端
直接用 `web/dist/`（按目标子路径配置 nginx 剥前缀）；如需改子路径/域名，带 `web/src/` + `vite.config.ts` 重新构建。
验证：`/app/f/crm`、`/app/crm`、`/apps/erp` 能打开且列表是真实 Odoo 数据。

### 步骤 6 · 验收（本次范围）
- 7 个配方页都能打开、有数据、能写回。
- 组织隔离：`org_odoo_scope` 生效，A 组织看不到 B 组织数据。
- 乐观锁：`write` 带 `expect.write_date`，并发写冲突能报错而非静默覆盖。
- **跳过**：富卡片、经营看板、ERP/CRM 业务接口页（依赖 3001 引擎，本次不搬，404 不算失败）。

---

## 5. 已知坑（移植时别踩）

1. **不要搬错实例**：只搬 `/opt/sanshi-base-test/`，不是 `/opt/sanshi-engine-src/`。后者是另一个实例（3001 引擎）。
2. **就是两套连接**：底座 :8787 有自己一套 Odoo 连接（connectors/odoo），凭据都要配；引擎那套本次不搬。
3. **secrets 加载顺序**：`base-server/appMcp.mjs` 曾因 ESM 顶层读 env 导致取不到密钥（docs/222 §11）；env 加载顺序要小心。
4. **SQL 口径冲突**：`sql/m10-crm.sql` 说「CRM 自建表为真源」是历史口径；本次按「配方页走 Odoo，底座 CRM 走本地表」理解。
5. **记录主键格式**：底座 connector 的主键是 `odoo:<vendor>:<model>:<id>`（factory `:365`），不是引擎的 `odoo:123`；别混用。
6. **R2 对账**：配方 ⇄ connector ⇄ manifest 三方自洽，改任何一个都要同步另外两个，否则 factory 自检失败。
7. **前端代理**：`vite.config.ts` 里 `/api` 指向 3001、`/base-sdk/v1` 指向 8787；目标无引擎时 `/api` 那半不用，别误配成必需。
8. **历史前端备份**：`web/` 下有十几份 `dist.old*`/`dist.prev*`/`dist.bak*`，只取当前 `web/dist/`。
9. **文档同号**：`docs/150/151/160/167` 各有同号不同主题的文件，引用时带全名，别按编号猜。

---

## 6. 最小可运行集合（先跑通一个配方页再补全）

只搬这些就能让一个 Odoo 配方页跑通：
```
base-server/{factory.mjs,server.mjs,secrets.mjs,db.mjs,perm.mjs,orgScope.mjs,identity.mjs,circuit.mjs,idem.mjs,audit.mjs,errors.mjs}
base-server/connectors/{index.mjs,odoo/index.mjs,odoo/crm.json}
recipes/{crm.json,crm.manifest.json,crm.policy.json}
sql/{m10a-odoo-user-map.sql,m10b-org-odoo-scope.sql}
web/dist/（或 web/src/factory/GenericAppPage.tsx + web/src/pages/CrmAppPage.tsx 自行构建）
```
验证 `/app/f/crm` 能列出真实 Odoo 客户 → 再按 §2.2 补全其余 6 个模块的 18 份 JSON + connector。
