# 本地 DEV 实例 · 基线记录

> 2026-11-13 建立。**实例标识：DEV**（界面必须常驻显示，见 `智能底座-UI规范.md` §11）
> 依据：`开工前-文档状态与缺口.md` §6.1 本地优先路径 · `强制规范总纲.md` N1 例外二

## 一、这份代码从哪来

| 项 | 值 |
|---|---|
| 目录 | `D:\dev\sanshi-base-dev` |
| 主基线 | `D:\dev\waimao`（**本地**，未连服务器） |
| 选它的理由 | 7 个变体里 `src/*.ts` 最多（367）、最后改动最新（2026-11-09 10:31）、自带 `_remote-baseline/` 线上 dist 快照与 `_baseline-online.tgz` |
| 补充来源 | `D:\dev\hc-base\gateway\saas_gateway.py` → `gateway/saas_gateway.REFERENCE.py`（2548 行，saas 版网关，**仅参考**） |
| 复制方式 | tar 裁剪，**1115 文件 / 19MB** |
| 排除 | `node_modules` / `.git` / `web/dist` / `_*` 备份 / `data` / `*.log` / `*.tgz` |
| 数据库 | **不含任何 `.db`**。本地只有 `data/mock/mock-saas.db`（脚本生成，空壳假数据） |

> 源目录 `D:\dev\waimao` **一行未动**。整库 8 万个文件里，`dist.bak` / `_build` / `_cmp` / `node_modules` 占绝大多数，本就不该复制。

## 二、四条红线（N1 例外二）

1. **代码单向**：本地 → 服务器；**数据永不反向，本地库绝不回灌服务器**
2. 连接串不得指向生产 `saas.db` / 生产 Odoo（`config/instance.dev.json` 里留空）
3. 页面常驻 `DEV` 标识，日志与截图可辨
4. P3 的销售 / 采购智能体需要 Odoo，**不在本地验收**，留到上线阶段

判据：**生产真相在服务器，本地这份是测试数据，不是第二份真相。**

## 三、裁剪清单核对

| 要复用的能力 | 位置 | 状态 |
|---|---|---|
| 引擎运行时 / 会话 / 工具路由 | `src/` | ✅ |
| 智能体档案 CRUD | `src/platform-api.ts` 等 | ✅ |
| MCP 工具层 | `container/agent-runner/src/mcp-tools.ts` | ✅ |
| 前端源码（Semi token 基线） | `web/src/` | ✅ |
| 网关租户解析 + 鉴权 + `/admin` | `gateway/saas_gateway.REFERENCE.py` | ⚠️ 参考件，2548 行（线上记录为 2789 行，**版本较旧**） |
| 分身派活骨架 | `src/routes/agent-router.ts`、`src/agent-delegate.ts` | ❌ **7 个本地变体全都没有**，线上独有 |
| `saas.db` 五表真实结构 | — | ❌ 本地没有；mock 库按架构文档推断建的空壳 |

## 四、意外发现（影响设计，需拍板）

**`src/credits/` 已存在一套积分引擎**：`credit-config.ts` / `credit-engine.ts` / `credit-redeem.ts` / `credit-reports.ts`。

此前「完全没有计量计费代码」的结论只针对 `saas.db` 底座，漏查了主站引擎。所以 P1 的计量要定一件事：

- **A 复用** `src/credits/`：省事，但它可能绑了外贸业务语义和旧账户体系
- **B 按 `ledger` 重写**：符合 append-only / `charged_to` / `root_ref_id` 契约，但要废弃现有代码
- **C 适配层**：`credit-engine` 只当算价器，`ledger` 当唯一账本

**没定之前不要动 `src/credits/` 一行。**

## 五、已改造内容（2026-11-13 夜续）

复制之后已**实际开工**，不是只有地基。新增全部落在实例内，**复制来的 `src/` 业务代码一行未改**。

| 新增 | 内容 |
|---|---|
| `base-server/db.mjs` | 数据层；生产连接串非 null 即拒绝启动；四档可见性唯一实现 |
| `base-server/server.mjs` | 单进程服务：六个契约接口 + 管理接口 + 静态页 + mock 三模式 |
| `console/` | 管理平台（组织 / 账号与分权 / 智能体与产品 / 待办 / 流水 / 契约自检）+ `base.js` SDK + Semi token |
| `scripts/seed-dev.mjs` | 幂等演示数据：3 账号各带分身、4 个产品容器、5 个智能体、初始额度流水、2 条任务 |
| `scripts/smoke-test.mjs` | 31 项端到端冒烟，自动起停服务 |
| `base-server/model.mjs` · `secrets.mjs` | 唯一模型出口 + 密钥加载器（见第六节） |
| `sql/m1-model-calls.sql` · `scripts/verify-real-model.mjs` | M1 遥测表 + 真实调用验证 |

启动：`node base-server/server.mjs` → `http://127.0.0.1:8787/`（仅本机）。
**默认自动加载** `config/secrets.local.env` → 真实模型；`SECRETS_FILE=off node base-server/server.mjs` → 纯 mock，不加载任何 key。
验证：DDL 14/14、冒烟 31/31、真实模型端到端 11/11、守卫 0 违规。详见 `NEXT.md`。

**红线复核**：实例内仍只有一份 `data/mock/mock-saas.db`，生产连接串全为 null，
页面常驻 DEV 标识，代码单向流动；销售 / 采购智能体仍不连 Odoo。

## 六、真实模型出口（2026-11-13 夜三续）

`/agent` 第 4 步由 mock 换成真实调用，**这是「智能底座」名副其实的那一步**。

| 项 | 落地 |
|---|---|
| 模型 | `deepseek-flash`（DeepSeek-V4.1-Flash-1017），OpenAI 兼容端点，不加 `/v1` |
| 唯一出口 | `base-server/model.mjs`。key 只在这一层出现；超时 30s、连续失败 3 次熔断 30s、返回结构化错误 |
| 密钥 | `config/secrets.local.env`（`.gitignore` 已排除），由 `base-server/secrets.mjs` 加载并**强制覆盖同名环境变量** |
| 计量 | `model_calls`（M1 新迁移，M0 一行未改）记 token / 模型 / 耗时 / 状态；`ledger` 仍只记积分，余额口径不变 |
| 界面 | 「模型调用」页：出口状态、脱敏 key、熔断、最近 50 次 token 用量 |

**实测坑（已修）**：Node `--env-file` 不覆盖 `process.env` 里已有的同名变量，机器上原本有另一把 key，会「以为用新 key 实际用旧 key」且界面无感知。所以**不用 `--env-file`**，优先级由 `secrets.mjs` 在代码里定死；`SECRETS_FILE=off` 是完全关闭的开关。

**红线复核不变**：key 不进源码 / 前端 / 日志 / 接口返回；接口只给脱敏 `key_hint`。聊天里出现过明文，按已泄露处理，建议用完轮换。

## 七、仍需你定的两件（不阻塞继续开发）

1. **工作台派活方案**：线上 `erp.sanshiai.com` 需登录，抓不到内容；`agent-router` / `agent-delegate`
   七个本地变体全都没有。可给截图 / 说明、给服务器只读取两个文件，或不等它按对象模型自己实现（倾向后者）。
2. **Semi 不冲突**：已有 `dashboard-proto/UI规范.md` + `tokens.css` 就是 Semi Design 2.80.0 真实 token，
   已复制为 `console/tokens.css` 并声明沿用，不用另起一套。

## 八、命名、容器与 P2（2026-11-14）

**命名（ADR-025，用户拍板）**：项目 `sanshi-base` / 中文「三施智能底座」/ 服务 `sanshi-base-server` /
镜像 `sanshi-base-server:dev`。**契约层 `/base-sdk/v1` + `BaseSDK` 冻结不动**——它已中性、不绑产品，
不值得为统一名字付风险。`sanshi-ai`（外贸主站）与 `engine`（happyclaw 会话运行时）均被占用，禁止复用。
`package.json` name、`config/instance.dev.json` 的 `project` 段、页面标题已同步；
根目录旧 `Dockerfile` / `DEPLOYMENT.md` / `README.md` 是外贸主站遗留，保留但不用于底座。

**容器**：新增 `docker/Dockerfile`、`docker/entrypoint.sh`、`docker-compose.yml`、`.dockerignore`。
`server.mjs` 的 `HOST` 改为可配置（默认 `127.0.0.1`；容器里由 compose 显式设 `0.0.0.0`，
端口仍只映射回环）。`entrypoint.sh` 只在库不存在时跑 `verify-mock.mjs --fresh` + `seed-dev.mjs`，
已有数据一律复用。`SECRETS_FILE=off` 是默认，密钥与 `.db` 都不进镜像。

**P2 分身调度（ADR-026）**：`sql/m2-avatar-dispatch.sql` 新增 `dispatch_runs`；
`POST /base-sdk/v1/avatar/dispatch` 与 `/agent` **共用 `invokeAgent()`**，不允许两条计量链路；
管理台加「分身调度链」页，SDK 加 `BaseSDK.avatar.dispatch()`。
失败转 `waiting_human`、不写 `ledger`、调用链留痕；`charged_to` 仍由底座从会话解出。

**验证**：DDL 17/17 · 冒烟 42/42 · 真实 `deepseek-flash` 11/11 ·
静态守卫（base-server / console / sql）0 违规 · 容器 `healthy` 且容器内调度端到端跑通。

> 现有 `data/mock/mock-saas.db` 用幂等 SQL 追加 M2 表，**未重建**，8 条真实模型调用记录保留。
> `verify-mock.mjs` 支持 `MOCK_DB_PATH`，可在临时库上跑 `--fresh` 而不动主库。

详见 `NEXT.md`。
