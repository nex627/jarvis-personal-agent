# 25 · 行业对照：DeepSeek / Grok Bot / Meta 三家怎么做 Bot

> 2026-11-15 00:55　｜　**状态：事实核查稿。由本文引出的 P19 / P20 / P21 已于 01:12 全部定稿。**
>
> 起因：用户问「deepseek bot、grok bot 都怎么做，facebook 是不是也有一个 bot」。
> 本文只做事实整理与对照，**不替用户拍板**；对本项目设计的修正列在 §七，需要认可的单独标出。
>
> 检索时间：2026-11-15 00:53。来源见 §十。

---

## 一、先分清：四家其实是五个东西

「Bot」这个词在这五样东西上含义完全不同，混着谈会得出错误结论。

| # | 产品 | 谁做的 | 形态 | 面向谁 |
|---|---|---|---|---|
| 1 | **DeepSeek Bot（DS Bot）** | 社区（`Fei2411/deepseek-bot`，Apache-2.0，JS） | DeepSeek Harness 的**插件**，把 DSH 变成「一群长驻 Bot」 | 开发者个人 |
| 2 | **DeepSeek Super-Agent** | DeepSeek Harness 团队（官方，但自称 research prototype） | **Router + Worker** 的编码代理，监听 GitHub / 飞书 | 开发团队 |
| 3 | **Grok Bot** | xAI | **Bot 是主对象**的持久智能体系统，可多人共享 | 个人 + 团队 |
| 4 | **Muse**（内部代号 Hatch） | Meta | **C 端个人代理**，跑在每人一台专属云 VM 上 | 消费者 |
| 5 | **Meta Business Agent** | Meta | **B 端商家代理**，跑在 WhatsApp / Messenger / IG | 商家 |

> 最容易混的两处：**①** DS Bot 是社区插件，不是 DeepSeek 官方产品；
> **②** Meta 的 Muse（C 端）和 Business Agent（B 端）是两套完全不同的东西，不要当成一个。

---

## 二、DeepSeek：一个社区插件 + 一个官方原型

### 2.1 DS Bot（社区插件）

README 自述：*"A team of long-lived bots for DeepSeek Harness, with main bots,
bot-to-bot messages and group chats."*

- 首次启动会问数据与 Bot 文件存在哪，并提供**从你已有的 DSH 里复制一个 Bot 团队**（只读 DSH）；
- 有 `main bot` 概念 —— **一个主 Bot + 若干 Bot，Bot 之间能互发消息、能群聊**；
- 2026-10-07 建仓，一周内 1.8k stars；Windows 应用自动更新，macOS 手动确认。

**对我们的意义**：它的结构与 [22](22-分身复数模型与三层入口.md) 的
「小助理 + 分身」几乎同构 —— **一个 main bot 带 N 个专责 bot，bot 之间可直连**。
但注意：它是**个人本地**产品，没有组织、没有租户、没有账本，所以「bot 之间直连」在它那儿没问题，
在我们这儿就是 [04 §2.3](04-智能体与协作.md) 禁止的那条（跨归属直连）。

### 2.2 Super-Agent（官方原型，dsh-superagent）

2026-10-31 发布，MIT，**README 自己写明是 research prototype、"不是 DeepSeek 官方产品"**，
且公开代码与内部版本不一致、设计文里有些想法尚未实现。

架构与实测（这些数字值得记）：

| 项 | 内容 |
|---|---|
| 分层 | **Router**（长驻、维护全局上下文、对话 + 派活）/ **Worker**（隔离会话、各自目录、并行执行） |
| 模型分配 | Router **可以不挂 Bash 工具、可用更轻的模型**；Worker 挂全量工具、需要最强模型 |
| 触发源 | 聊天消息、PR 评论、CI 结果、邮件；**先规则过滤噪声，再由模型决定是否行动** |
| **Watchdog** | 独立的第三类会话，**定时唤醒**，判断每个 Worker 是真在推进还是跑偏了 |
| **接手模式** | `off` / `observe` / `auto` 三档，**默认 observe** —— 记录「它本来会做什么」但不执行 |
| 性能 | p95 完成 15.7 min vs 单会话 29.5 min（≈1.9×）；p50 12.4 min |
| 代价 | cache-read tokens **23.2M vs 6.1M**（2~4×）；去掉直接事件透传后 Router 决策 +30%、token +37% |
| 安全 | Router/Worker **以启动者的 OS 用户权限运行、有完整访问权**，官方建议用独立 OS 账号隔离 |
| 自评局限 | 用合成消息与模拟工具测的，**没测代码质量**，无独立基准 |

**三个可直接借的机制**：Watchdog、observe 默认、轻 Router + 重 Worker 的模型分配。

---

## 三、Grok Bot：把"聊天"降级，"Bot"升为主对象

xAI 的设计文把这件事讲得最清楚，也最值得抄。

### 3.1 五个原语，只留五个

他们砍到只剩：**Bots / Chats / Prompts / Tools / Artifacts**。
chats、sessions、context windows、memories、projects、skills、connectors、sandboxes、
permissions、automations —— **全部藏到界面下面**，用户没理由关心。

### 3.2 主对象是 Bot，不是对话

原话大意：*聊天是一次性的，一周后你不会回头看第五个以前的；
但对面那个东西如果本该认识你、记得上次的活、能长期负责，还按聊天组织就错了。*
所以 **Bot 有名字、头像、职位、自己的电脑与工具、记得和你的对话**；
你明天回来，是回到**同一个 Bot**。

### 3.3 能力与上下文走**不同的边界**（最值得抄的一条）

| 东西 | 归属层级 | 理由 |
|---|---|---|
| **Tools / Skills** | **账号级** | 很多 Bot 都可能需要浏览网页、处理文档、发邮件 → 共享 |
| **Memory / Routines** | **Bot 级** | 反映那个角色长期知道什么、做什么 → 隔离 |

**「能力可以广泛共享，上下文留在需要它的角色那里。」**

这条正好是我们 [23](23-共享智能体与数据隔离.md) 「一份实例 + N 份绑定 + `tenant_value` 隔离」
的行业依据 —— 只是 Grok 把它推广到了**同一账号内的多个 Bot 之间**。

### 3.4 Chief of Staff Bot：用户自己长出来的，官方顺势支持

- 用户建了多个 Bot 之后，**自发**做了一个 Chief of Staff Bot 来协调专责 Bot；
- xAI 明确说：**考虑过加 dashboard、assignment board、显式交接控件，但每一个都给用户更多协调工作，所以没做**；
- 改为「协调型 Bot 处理日常路由，需要判断时才把人拉进来」。

> 这与 [20 §四](20-账号初始智能体与小助理模型.md) 引 Copilot Studio 的结论完全一致：
> **不要把用户变成调度员。**

### 3.5 Routines：让 Bot 有常驻职责

按计划或事件触发（盯着某个行业、每天早上出简报）。xAI 起初当成次要配置，
后来发现它是自主工作的关键，**移到了 Bot 主界面**。
他们还有一句话值得记：*「随着时间推移，越来越多的工作可能完全在用户不在场时开始。」*

### 3.6 硬上限与减法

- 每账号 **≈50 个 Bot**、每群聊 **6 个 Bot**；
- 界面全程做减法：移除窗口/面板控制、computer-view 选项、agent metadata；
- 判断标准只有一句：*「这对用户是有助于委派，还是又多了一件要管的事？」*

### 3.7 Grok Bot 1.0（近期更新）

多人共享 Bot（Slack / Teams / 视频会议）、主动式（发现该做的活主动接）、
更强的浏览器与文档/演示能力、**Bot 尊重每个人的权限、敏感操作先问、
检查信息是否适合在公开频道共享**。

已知短板（第三方实测）：**不能选模型**（系统自动决定）、语音只支持听写、
网站会阻断自动化。定价：无免费层，绑 Cursor 付费计划或 SuperGrok；xAI 已收购 Cursor。

---

## 四、Meta（Facebook）：C 端和 B 端是两套东西

### 4.1 Muse —— C 端个人代理（2026-09 推出）

**最要紧的一条**：路透报道称，**Muse 以开源代理工具 OpenClaw 为范本设计**。
OpenClaw 就是 happyclaw 的上游家族（我们的 `brand-guard.ts` 把
`openclaw` / `open-claw` / `happyclaw` 一并当品牌泄漏处理）。
**也就是说：Meta 的 C 端代理与我们底座同源。**

| 项 | 内容 |
|---|---|
| 运行环境 | **Muse Secure VM** —— 每人一台专属云虚拟机，同时装 agent 和这个人的数据；别人家的 agent 碰不到 |
| **守门人** | **Sentinel** 跑在同一台机器上、**系统级与 Muse 隔离**；Muse 的任何外网访问与连接器动作都要它批准，必要时再问人。**注意：它不是智能体**，是确定性授权点（详见 §4.2） |
| 凭据 | Muse **看不到**密码与支付方式；凭据进安全存储，Muse 能用但看不见 |
| 审计 | 完整审计轨迹：做过什么、打算做什么 |
| **可命名** | **用户可以给 Muse 起名字、设头像**（Meta AI 负责人汪滔给自己的那只取名 **Euler**，是他狗的名字） |
| 独立身份 | Muse **有自己的邮箱地址**，可以作为通信对象 |
| 触达 | Muse app / WhatsApp / web / Mac 桌面 / AI 眼镜 / Muse Charm 设备 |
| 支付 | 接 Link（Stripe），一次性虚拟卡；**首个被 Link 购买保护覆盖的 AI 代理** |
| 定价 | 基础免费，$20 / $100 两档 |

### 4.2 Muse 的调度结构：一个智能体 + 一批临时子智能体 + 一个**不是智能体**的守门人

用户追问：Muse 是「调度 + 主智能体」两层方案？还是就一个智能体？还是调度智能体不让用户感知？

**答案：三个都不是。** 准确结构是三层，但**只有一层是智能体**。

| 层 | 是什么 | 是不是智能体 | 用户可见 |
|---|---|---|---|
| **Hatch daemon** | 核心 agentic harness —— 那个"你家的 Muse" | **是，且是唯一一个长驻的** | 是（唯一头像 + 唯一名字） |
| **Subagent** | 按需 fan out 的并行子任务，跑在 isolated worktree 里 | 是，但**临时、无名、用完即弃** | 否 |
| **Sentinel** | host 侧独立 systemd 单元，连接器动作与**全部出网**的唯一授权方 | **不是**。确定性策略执行点，不做规划 | 只在要审批时弹窗 |

Meta 官方原话：***"Muse proposes actions, but only Sentinel can grant permission."***

三条结论：

1. **不存在「调度智能体」这个独立对象。** 调度不是实体，是那一个智能体的**行为**。
   所以严格说不是"藏起来"，而是**根本没被做出来**——用户无感是因为无物可感。
2. **但也不是纯单智能体。** 它会 fan out：官方自述 *"launches swarms of subagents"*，
   把 `multi-agent coordination` 列入模型训练目标；复杂任务拆到多个 isolated worktree 并行，避免冲突。
3. **Sentinel 不是第二大脑。** 它不选人、不拆任务、不理解意图。只看五要素——
   `connector` / `action` / `destination` / `context` / `user policy`——输出 **allow / deny / pause**。
   把它当成"调度层"是本轮最容易犯的误读。

**运行环境里还有四个非智能体进程**（都在 runtime cell 之外）：

| 组件 | 职责 |
|---|---|
| `hatch-safety` | 独立的安全与提示注入分类器，围在推理两侧；放在 cell 外所以攻击者关不掉 |
| `privsepworkers` | 用最小权限执行内置连接器代码 |
| `hatch-authd` | 存凭据、签发 surrogate token；模型只见替身 |
| 状态与代理服务 | 持久状态、推理路由、遥测放在 cell 外 |

**用户的 Muse 内部长什么样**（有人把文件系统导出看过）：`/home/hatch` 下有
`soul.md`、`identity.md`、`memory`、`tools` 四类；外加夜间 `dreams` 作业（整理记忆）、
crystallized skills（把跑通的流程固化成技能）、per-goal crons（按目标定时跑）。

#### 对我们最要紧的一条：**Muse 的 subagent 不能当我们的分身用**

| 差别 | Muse subagent | 我们的分身 |
|---|---|---|
| 生命周期 | 任务结束即销毁 | **常驻**，直到用户删除 |
| 身份 | 没有 name / avatar，不可寻址 | **有名、有主、可寻址** |
| 责任 | 不被委托、不挂责任、不进账本 | **L2 的寻址单位**，任务单落在它头上（[22](22-分身复数模型与三层入口.md)） |

所以 **Muse 不需要"分身"这一层，因为它是单边产品**：只有我消费，没有我对外提供服务。
我们多出这一层，是因为我们要让**别人**能委托你——那必须有持久、可追责的身份门面。
这条差别反过来印证了 [22 §5.1](22-分身复数模型与三层入口.md)：分身是**门面**，不是"一次任务"。

#### Sentinel 才是我们 L2 契约网关的现成模板

而且是**反面提醒式**的：网关必须是**模型之外的确定性代码**，
不能是"再叫一个模型来判断这个动作能不能做"。四个可借的点：

| # | 机制 | 对我们的用处 |
|---|---|---|
| 1 | **审批请求绕开智能体上下文，直达客户端** | 原话：*approvals go directly from Sentinel to the client rather than appearing as ordinary text in the agent conversation*。注入的提示词无法替自己批准。我们 L2 的人工确认必须同样走带外通道 |
| 2 | **授权是 capability 不是建议**：一次性 / 会话级 / 任务级 / 时限 / 永久 五档 | 对应我们"契约"的粒度，而不是一个全局开关 |
| 3 | **tainted egress**：进程读过用户数据就降权，失去自动放行 | 读过 A 组织数据的执行体，不该再有自动出网权。这是 [23](23-共享智能体与数据隔离.md) 行级隔离缺的那条**出口**约束 |
| 4 | **凭据代换**：模型只见 surrogate token，真凭据在网络边界才注入 | 我们接外部产品（[10](10-场景-外部产品接入.md)）时同理：模型不该持有 `app_secret` 原文 |

#### 顺带把 P9 / P12 的三角补上

三家在"要不要把调度拆成独立对象"上给了三个不同答案，且都有理由：

| 做法 | 谁 | 收益 | 代价 |
|---|---|---|---|
| **不拆**，编排放模型里 | Muse | 零额外调用，用户体验最简 | 不可审计、token 不可控、出错难定位 |
| **拆**，Router 独立常驻 | DS Super-Agent | 可观测；Router 可挂轻模型省钱；p95 快 1.9× | **token 2~4×**（23.2M vs 6.1M）；多一层要维护 |
| **阈值触发** | 我们（建议 P9） | 小规模省、大规模才拆 | 要定阈值、要做两套路径 |

注意 DS 那组数字的方向：**拆了更快，但更贵**（p95 15.7 min vs 29.5 min，token 2~4 倍）。
所以"拆"不是免费的升级，是**拿钱换时间和可观测性**。这恰好支持 P9 的
「≈10 个专家才触发」，而不是开户就拆。

### 4.3 Meta Business Agent —— B 端商家代理（2026-06 推出）

- 跑在 WhatsApp / Messenger / Instagram，**100 万+ 商家**已用；
- 能力：回答业务问题、目录推荐、约时间、筛线索、**成交**、人工随时接管；
- **Meta Business Agent Platform**：企业自建、定制、规模化部署，可接 Shopify / Zendesk / Shopee；
- 免费起步，后续转订阅；大企业按 token 计费（2026-09 的 Meta One / Meta Enterprise Platform）。

**结构上它对应我们的「共享智能体」场景**：一个商家一个 agent，服务 N 个客户；
agent 归商家，不归客户。**客户之间不共享上下文，也不共享 agent 身份。**

---

## 五、五张表对照

### 5.1 入口与命名

| 产品 | 产品名（固定） | 实例名（可改） | 一个用户几个 |
|---|---|---|---|
| Happy | happy | `profile.name` **可改** | 1 主 + N 子 |
| **Grok Bot** | Grok Bot | **Bot 有 name / avatar / title，可改** | ≈50 上限 |
| **Muse** | Muse | **可改**（官方演示里叫 Euler） | 1 |
| DeepSeek DS Bot | DS Bot | Bot 可建可命名 | main bot + N |
| Meta Business Agent | Business Agent | 商家自己配 | 每商家 1 |

> **统一规律：产品名固定，实例名可改。** 没有一家把「实例名」锁死。

### 5.2 调度的组织方式

| 产品 | 调度者 | 调度是模型还是代码 | 用户是否当调度员 |
|---|---|---|---|
| DS Super-Agent | Router（长驻、独立对象） | Router 是模型，但**先过规则过滤** | 否，Web 面板只列「需要人的」 |
| Grok Bot | **Chief of Staff Bot**（用户自建、可见） | 模型 | 否，xAI 刻意不做协调 UI |
| **Muse** | **没有独立调度者** —— 就是那个唯一的 Muse 自己在排 | 模型内部行为 + **Sentinel 只做出网授权、不参与调度** | 否，只在敏感操作时问 |
| DS Bot | main bot | 模型 | 否 |
| 我们（建议） | 小助理（路由层） | **确定性代码优先**（[13](13-能力编排与选择依据.md)） | 否 |

> 三家的分歧点不是"谁调度"，而是**调度要不要成为可见/可寻址的实体**：
> Muse 不做（用户无感是因为无物可感）、Grok 让用户自己长出来、DS 做成独立 Router。
> 我们选的是第四种：**由阈值决定要不要长出那个实体**（P9）。

### 5.3 隔离靠什么

| 产品 | 隔离单位 | 机制 |
|---|---|---|
| **Muse** | **每人一台 VM** | 物理级：独立 VM + Sentinel 系统级隔离 |
| Grok Bot | Bot | Memory 按 Bot 隔离，Tools/Skills 账号共享 |
| DS Super-Agent | Worker 会话 | 独立会话 + 独立目录；**OS 账号隔离（建议，非默认）** |
| Meta Business Agent | 商家 | 商家即租户 |
| 我们（已定 P15） | 行级 `org_id` + `user_id` | `tenant_value` 绑定钉死 |

---

## 六、可以直接借的五个机制

| # | 机制 | 出处 | 对我们哪儿有用 |
|---|---|---|---|
| 1 | **Watchdog 会话** | DS Super-Agent | [21](21-两层调度边界与A2A契约网关.md) L1 缺的组件：定时检查 Worker 是否跑偏、卡住、空转。比「等用户发现」便宜得多 |
| 2 | **`observe` 默认、`auto` 需显式开启** | DS Super-Agent | 主动式能力的治理默认值。我们 21 号「跨主体委托」若做主动发起，默认应只观察不执行 |
| 3 | **能力账号级 / 上下文角色级** | Grok Bot | [23](23-共享智能体与数据隔离.md) 的理论依据：**共享的是能力，隔离的是记忆** |
| 4 | **拒绝做协调 UI** | Grok Bot | [24 §五](24-命名与产品呈现.md) 的旁证：不要让用户当调度员，也就不要给他两个名字去选 |
| 5 | **模型之外的确定性授权点（Sentinel）** | Muse | 三个用处：① [23 §1.2](23-共享智能体与数据隔离.md)「通用智能体不可对外」可以用**系统级拦截**实现，而不是只拦接口；② [21](21-两层调度边界与A2A契约网关.md) L2 网关的形态参考（**不是智能体**，是策略执行点）；③ 审批走带外通道，不让智能体自己批准自己 |

---

## 七、暴露我们三处判断错误

### 7.1 「主智能体不可改名」是错的 —— 我把产品名和实例名搞混了

[24 §二](24-命名与产品呈现.md) 我写「Happy / Grok / Claude / Copilot 全都是一个名字、不可改」。
**这个归纳不准确**：

- Claude / Copilot / ChatGPT 的「名字」是**产品名**，不是「我这个 agent 实例的名字」；
- **Grok Bot 的每个 Bot 有独立 name / avatar / title，可改**；
- **Muse 可以让用户给自己的那只起名字**（汪滔的叫 Euler）。

真实规律是：**产品名固定，实例名可改。**

这条恰好与 [24 §2.1](24-命名与产品呈现.md) 的代码实测一致（`aiName` 固定 + `profile.name` 可改），
**说明我们现有的实现是对的，是我上一轮的表述错了。** 24 号已在 00:45 修正，本文补上行业侧的旁证。

### 7.2 「共享实例 + 行级隔离」在 C 端个人代理场景不成立

Muse 的选择是**每人一台 VM**。为什么？因为它存的是**个人隐私**（邮件、支付、健康、家庭），
一旦串号就是灾难，行级隔离不够，要物理隔离。

但**Business Agent 用的就是共享/租户模型**。所以：

> **不是「VM 隔离 vs 行级隔离」谁更先进，而是数据性质决定隔离强度。**
> 个人隐私 → 物理隔离；组织业务数据 → 行级 + 绑定钉死。

这与 P15 已定的「默认共享 + N 份绑定，只有监管/合同要求物理隔离才一人一实例」**一致**，
但需要补一条：**用户私有记忆（通用智能体的上下文）应该按人隔离，不参与共享绑定的那套。**

### 7.3 「主动式」已经是行业默认，不是加分项

Grok Bot 1.0 把 proactive 做成主线；Muse 在后台持续工作、有事才回来问；
DS Super-Agent 观察群聊主动提 PR。**三家都在做「不等你开口」。**

我们的 [21](21-两层调度边界与A2A契约网关.md) 把「委托」写成必须由人发起 —— 这在 2026 年
已经偏保守。但**不等于要跟**：DS 的默认 observe 说明行业自己也没放开。
建议维持「默认不主动跨主体」，仅 L1 内部可主动（见 §九）。

---

## 八、明确不借鉴的

| 做法 | 为什么不借鉴 |
|---|---|
| **每人一台 VM**（Muse） | 我们服务的是组织与业务数据，行级隔离 + 绑定已够；每用户一台 VM 的成本在 B 端无法摊销 |
| **每账号 50 Bot / 每群聊 6 Bot 的硬上限**（Grok） | 那是消费级产品的防溢出设计；我们的上限应来自配额与账本，不是产品常量 |
| **Bot 之间随意直连**（DS Bot） | 它是个人本地产品、无租户；我们有组织边界，跨归属必须走 [21](21-两层调度边界与A2A契约网关.md) 的 L2 |
| **不做协调 UI 到极致**（Grok 连 assignment board 都不做） | 我们 B 端场景需要「任务单」作为**责任凭证**，不能只靠 Bot 之间口头交接；但**不该做成看板**，参考 21 号的任务单形态 |
| **模型不可选**（Grok 的短板） | 我们已有 `model_config`，B 端客户会按成本/合规要求指定模型，不能砍 |

---

## 九、本轮可能引出的决策（未拍板）

| # | 决策 | 建议 | 说明 |
|---|---|---|---|
| **P19** ✅ | 是否引入 **Watchdog** 机制（独立会话定时检查 Worker 是否跑偏） | **1a 不做，进 [07](07-现状与差距.md) 未做** | 需要先有 L1 的 Worker 拆分；现阶段没有 Worker 可看 |
| **P20** ✅ | 主动式能力的默认档位 | **默认 `observe`（只记录不执行），`auto` 需组织管理员显式开启**，且按动作类型分级（跨组织永远 observe + 人工确认） | 抄 DS 的默认值；与我们「先攒数据再放开」的一贯做法一致 |
| **P21** ✅ | 通用智能体的私有记忆是否参与共享绑定 | **不参与**：私有记忆按 `user_id` 隔离，不进 `agent_bindings` | §7.2 的推论，补 23 号的一处空白 |

> **01:12 收口**：三条全部定稿（用户「行，同意」）。P20 的完整分级表见 [08 ADR-32](08-决策记录.md)。
>
> **01:05 补充**：§4.2（Muse 调度结构）**不新增待拍项**。它只做两件事：
> ① 纠正「Sentinel 是 agent / 是调度层」的误读；② 给 [21 §7.6](21-两层调度边界与A2A契约网关.md)
> 留三条网关形态约束（审批带外、capability 粒度、tainted egress），等真做网关时照做，现在不动代码。

---

## 十、来源

- dailylaunch.org, *DeepSeek-Bot*（社区 repo `Fei2411/deepseek-bot`，Apache-2.0，2026-10-07 建仓）
- Innovation Essence, *DeepSeek's Super Agent Aims to Manage Itself*（引 The Asia Business Daily, 2026-11-01）
- Hackeruna, *DeepSeek Super-Agent: The Open Source Bot…*（MIT，`dsh-superagent-prototype`）
- AIMag, *DeepSeek launches open-source agent dsh-superagent — but autonomy is switched off by default*
- Tech-Quire, *DeepSeek publishes Super-agent coding prototype…*（Router/Worker、observe 默认、15.7 vs 29.5 min、23.2M tokens、Watchdog）
- xAI, *Designing Grok Bot for a world of persistent agents*（五个原语、Bots 为主对象、能力/上下文边界、Chief of Staff、Routines、50/6 上限）
- xAI, *Introducing Grok Bot 1.0*（Team Bots、proactive、权限与敏感操作）
- i-Scoop, *What is Grok Bot?*（短板：不可选模型、语音仅听写、定价）
- Meta, *Introducing Muse: The World's First Personal AI Agent Built for Everyone*（Secure VM、Sentinel、审计、凭据不可见、Link 支付保护）
- Meta, *Everything We Announced at Meta Connect 2026*（Muse 独立邮箱、Mac computer use、连接器、眼镜）
- 中央社 / IEK, *Meta推AI助理Muse*（**以 OpenClaw 为范本**、内部代号 Hatch、$20/$100 定价）
- 联合新闻网, *Meta重磅推出AI個人助理*（**可自取名与头像**、汪滔的 Euler、30 亿用户目标）
- Meta, *Conversations 2026: Introducing Meta Business Agent*（2026-06，100 万+ 商家、Agent Platform、Shopify/Zendesk）
