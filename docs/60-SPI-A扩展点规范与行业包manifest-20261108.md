# 60 · SPI-A 扩展点规范与行业包 manifest

日期：2026-11-08　状态：**规范策划，未在代码中实现**
上位：`docs/58 §3.1`（SPI-A 定义）、`docs/59`（总纲）。本文只定规范，不改代码。

---

## 〇、定位与三条硬规则

SPI-A 是 **L0 Happyclaw Core ↔ L1 Industry Pack** 之间唯一的扩展契约。它要解决的不是"页面怎么摆"，而是：外贸版把 18 项导航、46 条路由、行业数据表、业务工具**直接写进底座地基**，导致 Core 无法升级、行业能力无法独立。

1. **`Core` 里出现 `import ... from 'packs/'` 视为架构违规**；反向允许：Pack 依赖 Core 公布的 SDK。
2. **Pack 只声明、不改 Core 源码**；`App.tsx` / `nav-items.ts` / `db.ts` / `index.ts` / `config.ts` / `tenant-context.ts` 不再承载行业逻辑。
3. **卸载外贸包后，Core 应能退回上游 7 项导航的原生形态**（`/chat` `/agent-profiles` `/capabilities` `/tasks` `/usage` `/billing` `/settings`）。

> 现状基线（`docs/58 §1`，已按 `docs/59 §二` 勘误）：上游 `src/` 顶层 215 个 ts、外贸版 240 个；外贸版新增 27 页面 / 41 routes / 16 services；文件级归属见 `docs/63-appendix-file-ownership-20261108.md`（360 行）。

---

## 一、八类挂载点（SPI-A 的完整范围）

| # | 挂载点 | 注册内容 | 现状污染点 | 最小 API 形态 | 验收判据 |
|---|---|---|---|---|---|
| 1 | 页面与路由 | `path → lazy 组件`、`AuthGuard` 要求、布局槽位 | `App.tsx` 写死 46 条 `<Route>` | `registerRoutes(manifest.routes)` | 新增一个空包能挂上一个页面，且不改 `App.tsx` |
| 2 | 导航 | 一/二级项、图标、顺序、域分组、`requiredCaps` | `nav-items.ts` 写死 18 项，`navGroups=[]`，neo/经典两套渲染各写一份过滤 | `registerNav(manifest.nav)` | 卸载包后只剩 7 项；`hideForAdmin` 等过滤位统一生效 |
| 3 | 工具与智能体 | MCP 工具、数字员工名册、专家团模板、工具描述 | `bot-group-*` / `odoo-card.ts` / `biz-card.ts` 直接进 `src/` 根 | `registerTools(manifest.tools)` | 工具在对话里可被调用，且带 cap 校验 |
| 4 | 权限位 | `requiredCaps`、`capGate` 端点守卫、菜单可见性 | `web/src` 中 `requiredCaps`/`hasCap`/`capGate` 零命中；`src/` 有定义但 0 处路由调用 | `registerCaps(manifest.caps)` | 导航隐藏 + API 403 双保证（详见 `docs/62 §三`） |
| 5 | 数据隔离 | 包自己的表命名空间、tenant/org 上下文、迁移脚本 | `db.ts`（≈1.9 万行）里行业表与底座表混建 | `registerSchema(manifest.tables, migrations)` | 包表带前缀，卸载不影响 Core 表 |
| 6 | 事件与卡片 | 对话富卡片类型、业务事件回喂、SSE 通道 | `biz-card.ts` / `card-merge.ts` / `card-merge` 前端规则两处重复 | `registerCardKinds(...)` / `registerEvents(...)` | 卡片合并规则前后端同源（`docs/38`） |
| 7 | 定时任务与配置 | 任务注册、包级配置项、默认值 | `business-jobs.ts` / `tenant-jobs.ts` 直接在宿主注册 | `registerJobs(manifest.jobs)` | 停包即停任务，不留孤儿定时器 |
| 8 | 主题与品牌 | 品牌、白标、行业文案、字典 | `brand-guard.ts` / `pipe-fitting-industry.ts` | `registerBrand(manifest.brand)` | 换包不改 `config.ts` |

**挂载点的最小集合**：P1 阶段只实现 1 / 2 / 3 / 5 四类（见 `docs/63 §一`），其余在 P3 按域搬迁时补齐。理由：这四类决定"包能不能挂上并跑起来"，其余是体验与运维。

---

## 二、manifest 规范（草案，非最终格式）

### 2.1 字段定义

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `id` | string | 是 | 包唯一标识，`[a-z0-9-]+`，与目录名一致 |
| `version` | semver | 是 | 包自身版本，独立于仓库 `package.json` |
| `coreRange` | semver range | 是 | 兼容的 Core 版本范围；不满足则拒绝加载 |
| `nav` | `NavNode[]` | 否 | 域分组 → 菜单项；`requiredCaps` 在项上声明 |
| `routes` | `RouteDef[]` | 否 | `path` / `component` / `guard` / `layout` |
| `tools` | `string[]` | 否 | 能力名，指向 `docs/61` 能力目录；**不写 MCP 实现** |
| `caps` | `CapKey[]` | 否 | 包引入的能力位；现有 `CAP_KEYS=trade/purchase/production/finance` |
| `tables` | `string[]` | 否 | 表前缀或精确表名，必须属于包命名空间 |
| `connectors` | `string[]` | 否 | 依赖的 SPI-B Connector 标识，如 `odoo` |
| `events` | `string[]` | 否 | 包发布 / 订阅的事件名 |
| `jobs` | `JobDef[]` | 否 | 定时器；`cron` 或 `intervalMs` + `runForEachTenant` |
| `migrations` | `string[]` | 否 | 幂等迁移脚本路径，相对包目录 |
| `brand` | object | 否 | 白标与行业字典 |
| `businessObjects` | `BusinessObjectDef[]` | 否 | **本包编目的业务对象**（补自 `docs/64 §二`）。字段：`name` / `idField` / `ownerCap` / `auditLevel`；外贸包示例：线索 / 报价 / 销售单 / 单证齐套 / 里程碑 / 收付款。通用网关目录的单位是「服务与工具」，行业包必须补这一层业务语义 |
| `views` | `ViewRecipe[]` | 否 | **视图配方**（补自 `docs/72 §四`）。每份配方声明 `id` / `capability` / `object` / `view` / `columns` / `filters` / `actions` / `requiredCaps`；由 Core 的通用渲染器消费，**配方是配置不是页面代码**。租户级覆盖按 id 合并，使「每公司不同」不必 fork 代码 |

**硬约束**：
- `routes[].path` 不得与 Core 保留路径冲突（`/chat` `/settings` `/login` `/api/*` 前缀等），加载时校验。
- `tables` 必须落在包命名空间内（建议 `pack_<id>_*`），跨包引用需显式声明依赖。
- `tools` 只能是 `docs/61 §一` 能力目录里的名字，**禁止在 manifest 里写 Odoo 模型名**（`sale.order` 等属于 Connector 内部）。
- 未声明挂载点的包视为"纯数据包"，允许存在但不得渲染页面或注册工具。
- `businessObjects` 是**控制面自研段的落点**：只登记本行业对象，Core 不预设任何行业对象；跨包同名对象须在 `docs/61 §一` 能力目录里对齐，避免每个行业包各编一套。
- `views[].columns / filters / actions` **一律用 canonical 字段名与 `biz.*` 能力名**，禁止出现厂商模型串或厂商字段名（如 `sale.order.state`）；字段映射只在 Connector 内完成。HC 增量字段须标 `origin: "hc"`（`docs/71 §五`）。装配时校验，不通过则拒绝加载该包。

### 2.2 完整示例（外贸包，示意）

```json
{
  "id": "trade",
  "version": "1.0.0",
  "coreRange": ">=1.0.0 <2.0.0",
  "nav": [
    { "domain": "交易与履约", "items": [
      { "path": "/orders", "label": "订单中心", "requiredCaps": ["trade"] },
      { "path": "/erp", "label": "ERP系统", "requiredCaps": ["trade", "production"] },
      { "path": "/documents", "label": "单证中心", "requiredCaps": ["trade"] }
    ]},
    { "domain": "客户与增长", "items": [
      { "path": "/crm", "label": "CRM系统", "requiredCaps": ["trade"] },
      { "path": "/social", "label": "社媒运营", "requiredCaps": [] }
    ]}
  ],
  "routes": [
    { "path": "/orders", "component": "OrderCenterPage", "guard": "auth" },
    { "path": "/crm", "component": "CrmPage", "guard": "auth" }
  ],
  "tools": ["customer.search", "customer.claim", "order.create", "order.confirm", "document.check"],
  "caps": ["trade", "purchase", "production", "finance"],
  "tables": ["pack_trade_*", "crm_ext", "biz_todos"],
  "connectors": ["odoo"],
  "events": ["order.confirmed", "document.issued"],
  "jobs": [{ "name": "document-expiry", "intervalMs": 3600000, "runForEachTenant": true }],
  "migrations": ["migrations/001-init.sql"],
  "brand": { "industry": "pipe-fitting", "dictionary": "dict/zh-CN.json" }
}
```

> 示例中的 `tables` 含 `crm_ext` / `biz_todos` 这类**历史无前缀表**，P3 搬迁时需决定是重命名（干净但有数据迁移）还是登记为例外（省事但破坏命名空间规则）。这是 `docs/63 §二` 的争议项之一。

### 2.3 归属 Platform 的争议

`docs/58 §6①` 与 `docs/59 §八#1` 待拍板：上游已有 `/billing` 钩子，外贸版扩成积分中心 + 组织席位 + `tenant-*`。若上提 Platform，则 `manifest` 不得声明 `credits` / `org` 相关路由与表；由 Platform 统一注册。本文按 **Platform 优先** 写规范，但示例里未放入这两项，等拍板后补。

---

## 三、包生命周期

| 阶段 | 动作 | 数据策略 | 失败处理 |
|---|---|---|---|
| 安装 | 校验 manifest（`coreRange`、路径冲突、表命名空间、工具名合法性）；注册挂载点；跑幂等迁移 | 只建表，不写业务数据 | 校验失败即拒绝加载，不落任何注册 |
| 启用 | 挂导航 / 路由 / 工具 / 任务；发布能力位 | 幂等重入 | 单个挂载点失败整体回滚 |
| 停用 | 摘导航 / 路由 / 工具 / 任务；**保留表与数据** | 数据不动 | 允许随时再启用 |
| 卸载 | 再执行一步"数据处置" | **三选一，必须显式选择**：① 保留数据（默认，可重装）② 导出后删除 ③ 立即删除 | 默认 ①；②③ 需二次确认并留审计 |
| 升级 | 校验 `coreRange`；按 `migrations` 顺序跑增量；新旧版本不共存 | 迁移脚本幂等（`ensureColumn` 模式，`src/db.ts:1800-1841`） | 迁移失败回滚到旧版本注册 |

**卸载判据（硬）**：卸载 `trade` 包后，`nav-items` 只剩上游 7 项、46 条行业路由全部 404、行业工具从 MCP 工具列表消失、Core 表不受影响、进程能正常启动。这条是 `docs/63 §四` 的 P3 验收项。

**租户维度**（待拍板，`docs/59 §八#1/#4`）：`HC_TENANT_MODE=private` 时每租户一套部署，包按部署启用；`saas` 时一个进程服务 N 家，包需支持按 `tenant_id` 启用/停用。当前 `src/routes/odoo-dash.ts:24` 固定 `erp_waimao`，与 `odoo-client.ts:45-54` 的 `erp_<tenant>` 分库矛盾，P3 前必须消解。

---

## 四、归属判定规则（P0 盘点的裁决依据）

四类定义与判定顺序（**先判内容，再看文件名**）：

| 层 | 定义 | 典型 |
|---|---|---|
| **Core** | 上游 Happyclaw 原有、与行业无关；或任何行业包都需要的运行时能力 | 会话/渠道、agent-runner、MCP SDK 注册、auth、db 底座、logger、mount-security |
| **Platform** | 跨行业版本复用的公共能力（待拍板是否设立） | 积分 / 组织 / 多租户 / 品牌白标 / 平台网关 `platform-api.ts` |
| **Pack** | 只有某个行业才有的业务页面、过程数据、行业规则 | `CrmPage`、`ErpPage`、`trade_*`、`pipe-fitting-industry.ts`、社媒 / 独立站 / 知识库 |
| **Connector** | 只负责把某个 L2 系统适配成 SPI-B 能力 | `odoo-client.ts`、`erp-odoo-*.ts`、`crm-odoo*.ts` |

判定顺序：
1. 上游存在同名文件 → 初判 Core；**但必须二次检查内容**：`db.ts` / `index.ts` / `config.ts` / `tenant-context.ts` 被行业逻辑深度改写（`docs/10 §六` P0 事故全在这 4 个文件），标为 `Core+污染`，需在 P0 拆出增量。
2. 上游无同名文件（外贸独有）→ 按前缀与依赖判 Pack / Platform / Connector。
3. 含 `execute_kw` / `odooCallKw` / Odoo 模型字符串 → **Connector**，不论文件名。
4. 同时被多个行业域引用、或涉及计费/组织/租户 → **Platform 候选**，进争议清单。
5. 无法判定 → 进 `docs/63 §二` 争议清单，**不得默认塞进 Pack**。

**总原则（补自 `docs/64 §二`）**：判定前先问一句「这件难事是**工程问题**还是**业务问题**」。协议转换、路由、限流、容器隔离是工程问题 → 复用成熟实现，不自研；业务对象编目、业务权限映射、单据级审计是业务问题 → 自研。这条不替代上面 5 条规则，只用来裁决规则 5 的争议行。

`docs/63-appendix-file-ownership-20261108.md` 是按规则 1~3 机器生成的 360 行初判（Core 246 / Core? 17 / Platform? 12 / Pack 67 / Connector 18），**全部为建议，不是决定**。

---

## 五、静态护栏与检查命令

护栏必须能自动跑，否则规范会退化成口号。`docs/63 §三` 把它接进 gate-check。

| 检查 | 判据 | 命令（示意） |
|---|---|---|
| Core 不依赖 Pack | `src/` 的 Core 目录中 `from 'packs/` 零命中 | `grep -rn "from ['\"]packs/" src/core` |
| Pack 不碰 RPC | `packs/**` 中 `execute_kw` / `odooCallKw` / `odooDbForTenant` / Odoo 模型字符串零命中 | `grep -rEn "execute_kw\|odooCallKw\|sale\.order\|crm\.lead" packs` |
| 路由不写死 | `App.tsx` 里行业 `<Route>` 零命中 | 由 P1 注册 API 后改为计数断言 |
| manifest 合法 | JSON Schema 校验 + `coreRange` + 路径冲突 + 表名前缀 + 工具名在能力目录内 | `node scripts/validate-pack-manifest.mjs`（待建） |
| 卸载可退回 | 卸载后导航 7 项、行业路由 404 | 契约测试（待建） |

---

## 六、与现有代码的差距与迁移顺序

| 现状 | 目标 | 阶段 |
|---|---|---|
| `App.tsx` 46 条写死路由 | `registerRoutes(manifest.routes)` | P1 加注册 API（旧代码保留）→ P3 逐域迁 |
| `nav-items.ts` 18 项 + neo/经典两套过滤 | 一处 manifest，两套渲染器共用 | P1 → P3 |
| `db.ts` 行业表与底座表混建 | `registerSchema` + 包命名空间 + 幂等迁移 | P1 → P3 |
| `src/` 根 240 个 ts 平铺 | `core/` `platform/` `packs/trade/` `connectors/odoo/` | P0 归属 → P3 搬迁 |

P3 顺序（`docs/58 §五`）：纯本地页（独立站/社媒/知识库/项目）→ 混合页（待办/自动化/数字员工）→ 深耦合页（CRM/订单/ERP/财务）。每域迁完跑一次回归。

---

## 七、边界与待拍板

**本轮只写规范**：未新增任何目录、manifest 实体文件、注册 API 或脚本；未改 `App.tsx` / `nav-items.ts` / `db.ts`。

**待拍板**（汇总见 `docs/59 §八`）：#1 积分/组织/多租户归 Platform 还是 Pack、#4 包放同仓库还是独立 repo、#5 是否跟进上游、#6 外贸包是否冻结。这四项直接决定 manifest 的字段与 P3 的目录形态，建议在 P0 结束前拍完。

**明确不做**：本阶段不实现注册 API、不搬文件、不改导航 IA（`docs/53` 属包内下游决策）、不引入第二个包做验证。
