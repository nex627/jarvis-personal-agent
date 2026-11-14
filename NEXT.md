# 当前状态 · sanshi-base 已容器化，P2 分身调度跑通

> 2026-11-13：实例复制 → 管理平台 → 接真实模型。
> 2026-11-14：定名 `sanshi-base`、容器化、**P2 分身调度**落地并全量回归。
> 这份文件是状态卡，不是待办清单。

---

## 一、跑起来（两种方式，任选）

**A · 本地直跑**（改代码时用）

```bash
cd D:/dev/sanshi-base-dev

# 只在第一次需要：建 mock 库 + M0/M1/M2 + 灌演示数据
node scripts/verify-mock.mjs --fresh
node scripts/seed-dev.mjs

node base-server/server.mjs                 # 默认读 secrets.local.env → 真实模型
SECRETS_FILE=off node base-server/server.mjs  # 纯 mock，不发任何网络请求
# → http://127.0.0.1:8787/，dev_admin 登录（DEV 不校验密码）
```

**B · Docker**（推荐，环境干净、自带重启自愈）

```bash
cd D:/dev/sanshi-base-dev
docker compose up -d --build     # 首次自动建库 + 灌数据
docker compose ps                # 应 Up (healthy)
docker compose logs -f
docker compose down              # 数据卷保留
# → http://127.0.0.1:8787/
```

容器默认 `SECRETS_FILE=off` 纯 mock；开真实模型见 `docker-compose.yml` 注释。
此前被取消的宿主机后台服务**没有重启**，容器是独立的部署形态。

自检命令：

```bash
node scripts/smoke-test.mjs                       # 42 项，自动起停服务，永远跑 mock
node scripts/verify-real-model.mjs                # 只看模型配置，不花钱
node scripts/verify-real-model.mjs --call         # 真实调用 2 次 + 端到端 11 项
MOCK_DB_PATH=data/mock/tmp.db node scripts/verify-mock.mjs --fresh   # 临时库验 DDL，不动主库
```

---

## 二、管理平台（九个页）

| 页 | 能做什么 |
|---|---|
| 概览 | 组织 / 账号 / 智能体 / 任务数、我的余额、模型出口状态 |
| 组织（公司） | 建组织、看全部平级组织、切换；组织间硬隔离 |
| 账号与分权 | 开通账号、改角色、团队；注册即自动分配分身 |
| 智能体与产品 | 注册智能体（产品容器 / 四档可见性 / 单价）、调用一次 |
| 待办与任务 | 派任务、状态含 `waiting_human`、按分身汇聚 |
| **分身调度链** | 每一跳的 org / 产品 / 耗时 / 状态；发起调度并看结构化结果 |
| 积分流水 | `charged_to` / `consumed_by` / `root_ref_id`、负数冲正 |
| 模型调用 | 出口状态、脱敏 key、熔断、最近 50 次真实 token 用量 |
| 契约自检 | 用产品侧 SDK 跑接口，验证幂等与降级 |

界面没有「修改余额」输入框；额度发放也是一条 `grant` 流水。

---

## 三、两条调用链（共用同一个内核）

```
产品直接调    BaseSDK.agent.invoke(id)  ─┐
                                        ├→ invokeAgent()：鉴权 → 授权 → 配额 → 模型 → 计量
分身转派      BaseSDK.avatar.dispatch() ─┘        ↓
                              model_calls(M1) + ledger + dispatch_runs(M2)
                              三张表用同一个 ref_id 对齐
```

- **`/agent` 语义一行未改**，产品不经分身照样能调（ADR-004）。
- `dispatch` 只加不改：任务 → 本人分身 → 可见的产品智能体；`charged_to` 记在发起账号。
- 失败降级：任务转 `waiting_human`、结构化返回、**不写 ledger**；调度链仍留一条错误记录。
- `model.mjs` 是唯一模型出口：30s 超时、连续失败 3 次熔断 30s，key 只在那一个文件里出现。
- ⚠️ 不要用 `--env-file`：Node 不覆盖 `process.env` 已有同名变量，机器上另有一把 key（规范 D8）。
- 接口只返回脱敏 `key_hint`，**不返回明文或上游地址**。

---

## 四、验证结果（2026-11-14 全量重跑）

| 项 | 结果 |
|---|---|
| M0 + M1 + M2 DDL / 触发器 / 三表不改余额口径 | **17 / 17** |
| 管理平台端到端冒烟（含 11 项分身调度用例） | **42 / 42** |
| 真实 `deepseek-flash` 端到端（重构后回归） | **11 / 11**（224 tokens / 1200ms 直连） |
| 静态守卫扫 base-server / console / sql | **0 违规** |
| Docker 镜像构建 + `docker compose up` | **healthy**，容器内登录 / 调度链 / 一次真实调度全通 |

> 守卫扫整个 `scripts/` 仍会报历史脚本的 ERROR（从 `waimao` 复制来的 104 个旧脚本），
> 本次新增 / 改动文件 0 违规。新建的容器库会带几条 `verify-mock` 的验证夹具流水，
> 那不是业务数据，是 DDL 验证脚本留下的。

---

## 五、刻意没动的

- **复制来的 `src/` 业务代码一行未改**（含 `src/credits/`）。P1 的计量走新 `ledger`，与它尚未打通。
- **不连生产 Odoo**：销售 / 采购智能体需 Odoo 身份，留到 P3 上线阶段验收。
- 实例内只有一份本地 mock 库；生产连接串全为 null；代码单向流动。
- 旧 `Dockerfile` / `DEPLOYMENT.md` / `README.md` 属外贸主站，保留但未改。
- 回滚本次改造：删 `base-server/`、`console/`、`docker/`、`docker-compose.yml` 与新增脚本。

---

## 六、下一步（按依赖排）

| 步 | 做什么 | 要不要你拍板 |
|---|---|---|
| 1 | **`src/credits/` 适配层**：`credit-engine` 当算价器、`ledger` 当唯一账本 | 倾向适配层；不动旧引擎一行 |
| 2 | **接视频 / 外贸**：把模型调用那一行换成 `BaseSDK.agent.invoke` | 上线前定实例形态即可 |
| 3 | **上线前**：跑 `probe-current-state.sh` 校准线上真实 schema，按 P0 重写施工图 | 需要服务器连接或你贴回输出 |
| 4 | 复制形态（A/B 并行 or 原地改造）上线阶段再定 | 现在不用拍 |

---

## 七、仍需你定的两件（都不阻塞上面）

1. **工作台派活方案**：线上 `erp.sanshiai.com` 需登录抓不到内容；`agent-router.ts` / `agent-delegate.ts`
   七个本地变体全都没有。可给截图 / 说明、给服务器只读取两个文件，或**不等它按对象模型自己实现**（倾向后者）。
   本轮 P2 已按对象模型实现，不依赖那两个文件。
2. **`src/credits/` 复用还是适配**：倾向「engine 当算价器、`ledger` 当唯一账本」的适配层。没定之前不动它一行。

> 另外：密钥在对话里以明文出现过，按已泄露处理，建议用完轮换。
