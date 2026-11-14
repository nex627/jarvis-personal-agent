# 11 · SDK 嵌入契约

> 这份文档管一件事：**外部产品怎么把 WEAVE 的能力嵌进自己的页面。**
> 它先于代码定稿，代码与本文冲突时以本文为准；要改契约先改这里。
>
> 关联：[10-场景-外部产品接入](10-场景-外部产品接入.md)（为什么做）、
> [08-决策记录 ADR-15](08-决策记录.md)（为什么不是 iframe / 微前端）。

---

## 1. 一句话形态

**页面主权在接入方，我们只拿走那一块矩形。**

```html
<script src="https://<平台域>/sdk/v1/embed.js"></script>

<weave-todo data-token="…" limit="5"></weave-todo>
```

接入方的顶栏、布局、路由、配色都不变；嵌入的组件用 **Web Component + Shadow DOM**，
样式物理隔离、事件能通、不挑技术栈（React / Vue / Svelte / 纯 HTML 都能用）。

### 1.1 三种"嵌"的取舍（不做前两种）

| | iframe | 微前端 | **Web Component（本方案）** |
|---|---|---|---|
| 页面主权 | 整页被套住 | 共用 DOM，边界模糊 | **完全归接入方** |
| 样式污染 | 不会 | 会 | 不会（Shadow DOM） |
| 我们升级会不会拖累它 | 不会 | **会**（React 版本要对齐） | 不会（组件保持向后兼容） |
| 能否只嵌一块 | 不能 | 能 | **能** |
| 技术栈要求 | 无 | 必须 React | 无 |

一句话：**iframe 拿走页面，微前端拿走依赖，Web Component 只拿走一块矩形。**

### 1.2 明确不做

- 不做「整页 iframe 套壳」作为产品形态（强交互做不了，路由两套）。
- 不做 Module Federation（把平台变成"维护前端框架兼容矩阵"的团队）。
- 不接管接入方的页面外壳：导航在哪、什么颜色，它自己决定。

---

## 2. 票据链

这是整个接入方案的安全基础。**四段式，OAuth authorization-code 的同构做法。**

```
接入方产品页           平台                    接入方服务端
     │                   │                         │
 ①   │─ 跳转 authorize ─▶│                         │
     │  ?app_id&redirect  │ 查登录态               │
 ②   │◀─ 302 回 redirect │ 签一次性 code（60s）    │
     │   ?weave_code=…    │                         │
 ③   │───────────────────────────────────────────▶│ 拿 code + app_secret
     │                   │◀── POST /embed/token ───│ 换 token（5min）
     │◀────────────────────────────────────────── token ──│
 ④   │  前端带 Bearer token 调 /sdk/v1/embed/*    │
```

### 2.1 三条不可让的线

1. **`app_secret` 永不进前端。** 一旦进了，任何人都能冒充这个应用，凭证就没有意义。
   所以第 ③ 步必须是接入方**服务端**发起，且它要自己保管 secret。
2. **code 一次性、60 秒、绑定 redirect_uri。** 被截获最多换一次，且只能换到同一个域。
3. **token 5 分钟。** 丢了就丢了，自己过期；不做 refresh token ——
   嵌入场景是"每次打开页面换一次票"，不需要长连接身份。

### 2.2 为什么必须有 `redirect_uri` 白名单

不校验它就是开放重定向：攻击者把 `redirect_uri` 指向自己的域，拿用户 session 换到的 code
会被送到他那里。所以 `apps.origin_allow` 按 **origin**（协议+域名+端口）比对，不比对完整
URL —— 路径千变万化，域名是稳定的。

**唯一例外**：不带 `redirect_uri` 的调用（调试用，直接回 JSON）不做白名单校验 ——
因为它不跳转，没有开放重定向风险。

### 2.3 第一方页面的捷径

页面就托管在 WEAVE 域时（含 `/sdk/v1/demo` 演示页），浏览器本来就带着 `base_sid`，
再走一遍 code 只是把同一个事实写两遍。这种情况允许 `GET /sdk/v1/embed/ticket?app_id=`
直接签票，但**必须同源**：请求头里有 `Origin` 且与 `Host` 不一致时一律 403。

跨域接入方**不能**用这条 —— 它带不来我们的 cookie，这是它和第一方页面的根本区别。

---

## 3. 组件契约

### 3.1 已实现

| 元素 | 属性 | 行为 |
|---|---|---|
| `<weave-todo>` | `data-token`（必填）<br>`limit`（1~50，默认 5）<br>`title`（默认"我的待办"）<br>`href`（默认 `/workbench`） | 拉取当前人的待办，按状态着色。空态："没有待办，清空了。" |
| `<weave-stat>` | `data-token`（必填） | 四格数字：待接 / 进行中 / 待人 / 完成 |

**共同事件**（`bubbles: true, composed: true`，宿主可监听）：

| 事件 | 时机 | detail |
|---|---|---|
| `weave:ready` | 数据到位 | `<weave-todo>`：`{count}`；`<weave-stat>`：`{total,open,doing,waiting,done}` |
| `weave:error` | 任何失败 | `{code, message}` |

**命令式入口**（不想写自定义标签时）：

```js
WeaveEmbed.mount('#todo-box', { token, limit: 8 })
WeaveEmbed.token = '…'      // 全局默认票据，元素上的 data-token 优先级更高
```

### 3.2 属性后置注入必须支持

`data-token` 常常是页面在异步流程里才拿到的（先渲染、后换票）。所以每个组件都必须实现
`observedAttributes` + `attributeChangedCallback` 重新加载，不能只在 `connectedCallback`
里读一次。

> 这条是踩过的坑：`<weave-stat>` 最初漏了属性监听，导致"先挂载、后给票"的场景永远是空的，
> 而且不报错 —— 静默失败比报错更难查。

### 3.3 错误态：绝不白屏

任何失败都渲染成一块可读提示，并派发 `weave:error`。宿主据此决定灰掉入口还是引导重新登录。

| code | 含义 | 组件显示 |
|---|---|---|
| `unauthenticated` | 票据无效/过期/缺失 | 票据无效或已过期，请重新从 WEAVE 进入 |
| `app_suspended` | 应用被平台停用 | 该应用已被平台停用 |
| `org_mismatch` | 账号不属于该应用的组织 | 当前账号不属于该应用的组织 |
| `base_unavailable` | 连不上底座 | 连不上 WEAVE，稍后重试 |

---

## 4. 数据契约

### 4.1 公开面（认票据，不认 cookie）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| GET | `/sdk/v1/embed.js` | 无 | SDK 本体，任意站点可引用（脚本里没有密钥） |
| GET | `/sdk/v1/authorize` | cookie | 签一次性 code；未登录 302 到 `/login?next=…`；带 `redirect_uri` 时 302 回产品 |
| POST | `/sdk/v1/embed/token` | `app_secret` | `{app_id, app_secret, code}` → `{token, expires_in:300, org_id, user_id}` |
| GET | `/sdk/v1/embed/ticket` | cookie + 同源 | 第一方捷径，直接签 token |
| GET | `/sdk/v1/embed/tasks/mine` | Bearer | `?limit=` → `{items:[{id,title,type,requester,assignee,avatar_id,status,updated_at}]}` |
| GET | `/sdk/v1/embed/stats` | Bearer | `{stats:{total,open,doing,waiting,done}}` |
| GET | `/sdk/v1/embed/health` | Bearer | `{app,status,live_tokens,org_tasks}`，给接入方自查握手通没通 |
| GET | `/sdk/v1/demo` | 无 | 演示页，扮演接入方产品（不属于 SDK 契约） |

### 4.2 管理面（走 `/admin/v1`，要求平台运营或组织管理员）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/admin/v1/apps` | 列出本组织的应用 |
| POST | `/admin/v1/apps` | `{slug,name,summary,entry_url,origin_allow[]}` → 返回 `app` + `app_secret`（**只这一次**） |
| POST | `/admin/v1/apps/:id/secret` | 重置密钥，旧 secret 立即失效 |
| POST | `/admin/v1/apps/:id/suspend` | 停用，票据立即失效 |

### 4.3 错误码总表

| code | HTTP | 场景 |
|---|---|---|
| `bad_slug` | 400 | slug 不是 2~31 位小写字母/数字/连字符 |
| `slug_taken` | 400 | 同组织内 slug 重复 |
| `missing_fields` | 400 | 建应用缺 name/slug |
| `app_not_found` | 400 | app_id 不存在 |
| `app_suspended` | 400 | 应用已停用 |
| `org_mismatch` | 400 | 用户与应用的 org 不一致 |
| `origin_denied` | 400 | `redirect_uri` 的 origin 不在白名单 |
| `bad_secret` | **401** | app_secret 不正确 |
| `bad_code` / `code_used` / `code_expired` | 400 | 授权码不存在 / 已用过 / 超 60 秒 |
| `cross_origin_denied` | 403 | 跨域页面想用同源捷径 `ticket` |
| `unauthenticated` | 401 | 票据无效或过期 |

### 4.4 数据口径必须与工作台一致

`/sdk/v1/embed/tasks/mine` 的查询条件与 `/base-sdk/v1/tasks/mine` **完全一致**：
按 `assignee = 我 OR avatar_id = 我的分身` 汇聚，`ORDER BY updated_at DESC`。

> 理由：两边不一致的 SDK 没人敢用。嵌进来的待办和工作台里的待办必须是同一份数据，
> 不是"类似的数据"。

---

## 5. 样式契约

### 5.1 只暴露变量，不暴露选择器

组件全部样式关在 Shadow DOM 里，宿主能改的只有这几个 CSS 自定义属性（会穿透 shadow 边界）：

| 变量 | 默认（浅色） | 暗色 |
|---|---|---|
| `--weave-accent` | `#0e7490` | 同 |
| `--weave-bg` | `#ffffff` | `#0f1620` |
| `--weave-fg` | `#101828` | `#e6edf5` |
| `--weave-muted` | `#667085` | `#8b98a9` |
| `--weave-line` | `#e6e9ef` | `#25303d` |

```css
/* 接入方把自己品牌色灌进去 */
weave-todo { --weave-accent: #f0b429; }
```

暗色不是靠宿主的 `class="dark"`，而是 `prefers-color-scheme`。接入方要强制跟随自己的
主题，就显式设那四个颜色变量 —— 这是数据，不需要我们为它改代码。

### 5.2 边界

- 组件**不读**宿主的全局主题、路由、localStorage。
- 组件**不写**任何东西到宿主的 DOM 之外。
- 组件不缓存数据，也不落 localStorage —— 票据即身份，缓存只会制造越权和过期问题。

---

## 6. 安全边界（八条，少一条就不叫接入）

1. 从平台 SSO 进来，**不自建账号**。
2. 有一条回工作台的路（组件里的"在工作台打开"）。
3. 待办、智能体、自动化一律走我们的接口，**不自建第二套**。
4. 调用经底座记账（`apps.product_id` 挂进 `resources`，否则消耗记不上账）。
5. `app_secret` 只在接入方服务端，**永不进前端**。
6. 票据只读、只碰 `/sdk/v1/embed/*`，摸不到 `/admin/v1`、`/base-sdk/v1`。
7. CORS 只对白名单 origin 回 `Access-Control-Allow-Origin`，不对的一律当没听见。
8. 每个查询都带 `org_id`，复用 M0 的租户隔离，不新造一套权限模型。

> 第 4 条的技术原因：`ledger.consumed_by` 与 `ledger.product_id` 都有外键指向
> `resources(id)`。所以建应用时**必须同时建一行 `resources(type='product')`**，
> App 独立成表的话，它产生的消耗既挂不上账也归不了类。

---

## 7. 数据模型

```
apps ──1:1── resources(type='product')
  │              ↑ ledger.consumed_by / product_id 都指向这里
  ├── embed_grants   一次性 code（60s，带 used_at）
  └── embed_tokens   短票据（5min）
```

| 表 | 关键字段 | 约束 |
|---|---|---|
| `apps` | `org_id` `product_id` `slug` `secret_hash` `origin_allow` `status` | `product_id` 唯一且非空；`(org_id, slug)` 唯一；只存 scrypt 哈希 |
| `embed_grants` | `code` `app_id` `user_id` `org_id` `redirect_uri` `expires_at` `used_at` | 一次性 |
| `embed_tokens` | `token` `app_id` `user_id` `org_id` `expires_at` | 只读，5 分钟 |

DDL 在 `sql/m7-apps.sql`；`base-server/embed.mjs` 里的 `ensureEmbedSchema()` 是等价副本，
两者必须同步（副本是为了让已有数据卷的旧实例升级后不必手工跑迁移）。

---

## 8. 实现现状

| 契约项 | 代码位置 | 验证 |
|---|---|---|
| 应用 1:1 挂 `resources` | `embed.mjs · createApp` | `verify-embed.mjs` · 产品行已落 resources |
| code 签发与一次性 | `embed.mjs · issueGrant` / `redeemGrant` | authorize 签发 / code 重放被拒 |
| secret 只存哈希 | `console.mjs · hashPassword` 复用 | 错误 secret 被拒 |
| 票据 5 分钟、只读 | `embed.mjs · verifyToken` | 票据读待办 / 票据摸不到管理接口 |
| CORS 白名单 | `embed.mjs · corsForOrigin` | 预检放行 / 预检拒绝 / 非白名单无 CORS 头 |
| 同源捷径 | `server.mjs · embedPublicRoutes` | 跨域 403 |
| 组件与样式隔离 | `console/embed.js` | `shot-embed.mjs` · 样式外泄节点数 0 |
| 数据口径一致 | `embed.mjs · todosFor` | 读到的是工作台同一条 |

跑法：

```bash
node scripts/verify-embed.mjs     # 23 项断言，含 6 个反例
PORT=8799 node base-server/server.mjs
node scripts/shot-embed.mjs       # 打开 /sdk/v1/demo 并截图
```

---

## 9. 待办

### P0 剩余

| # | 缺口 | 影响 |
|---|---|---|
| 1 | **工具挂载**：`/register type='tool'` 能写底座 `tools` 表，但没有把它接进引擎已有的 MCP 工具通道 | 智能体调不到接入方的工具 —— 这是"智能体 + 工具 = 产品"的最后一环。**注意这不缺路由**，见 [12](12-统一路由入口.md) |
| 2 | 没有 `/a/:slug` 网关入口 | 用户在 WEAVE 里找不到"进入这个应用"的入口 |
| 3 | 只有两个组件 | 工作台、智能体对话还没封 |

### P1

| # | 能力 | 说明 |
|---|---|---|
| 1 | ~~`<weave-workbench>` `<weave-agent>`~~ | ✅ **已落地（2026-11-15 M8）**：与 `weave-todo` 同构、复用同一套票据；`console/embed.js` 四个组件齐全，演示页 `/sdk/v1/demo` 可切换三种形态。品牌名由 `/sdk/v1/embed/*` 响应下发（07 P1-16） |
| 2 | 布局 preset | `apps.embed.layout: {nav:'left'\|'top'\|'none', chrome:'full'\|'slim'\|'bare'}` |
| 3 | 配方 JSON | 用配置生成列表/表单，不给源码模板 |
| 4 | ~~代理 / 托管~~ | **口径已废弃**：`proxy` 先做那一版被用户否掉，现以 **hosted 为目标**、代码先放我们服务器；不做 iframe / 微前端（见 [10](10-场景-外部产品接入.md)、ADR-13）。hosted 构建机属 [29 §三](29-开发验收单.md) 明早边界，未做 |

> 组件补齐后，S8 说的「整页 iframe `/hc` 与补组件同批退」暂时只做了前半：
> 组件已齐，iframe 退场留作单独一步（夜里不动现有验证路径）。

---

## 10. 四个问题的定稿（01:12 全部关闭）

1. ~~工具执行链走 MCP 还是 HTTP？~~ **已定（2026-11-14 晚）：走 MCP，不重做路由。见 [12 §6](12-统一路由入口.md)。**
   我上一轮建议「P0 先做 `runtime='http'`，因为仓库里没有 MCP 客户端」—— **这条判断错了**：
   MCP 挂载通道在引擎里已存在（`docs/25` 阶段一「修挂载」已完成），Claude SDK 会把
   server 的工具注入容器；另造一条 HTTP 调用链等于又造一个决策点，违背单一入口。
   复核项：当前运行环境的 `servers.json` 与容器连通性仍需实测，不能拿九天前的
   "已完成"当现状。
2. **应用能不能出现在多个组织？** **定 A：只能一个**（`apps.org_id`）。
   与"智能体属于人"同理，避免责任主体模糊；跨组再走 `resources.visibility`（P4 已定：创建人可配 `visibility`）。
3. **`/a/:slug` 到底渲染什么？** 接入方用 SDK 嵌组件时它在自己页面里就够了，
   `/a/:slug` 只做一个"打开应用"的跳转页（带 SSO 票据），不真渲染。
4. **谁能把代码传上来、依赖怎么隔离？** 见 [14](14-构建权限与隔离边界.md) 与
   [15](15-依赖服务与共享实例.md)。**已定（P2 / P3 / P14 / P15）**：`app_builder` 默认给 App 创建人、
   上线分级审核、共享实例 + `tenant_value` 隔离。本契约只管"页面里嵌一块"，不管"服务器上跑谁的代码"。
5. **补齐 `<weave-workbench>` / `<weave-agent>` 时，顺带退掉整页 iframe。**
   见 [17 §7](17-引擎基线与可替换性.md)：`console/app.js` 用 iframe 挂 `/hc` 引用自家引擎原版，
   与本契约「不做 iframe」**方向相反、不冲突**（那边页面主权在我们，这边在接入方）；
   但它是替换引擎时代价最高的一处，过渡期留作"原版对照"，与补组件同批退。
