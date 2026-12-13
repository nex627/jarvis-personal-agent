# SaaS 迁移方案（架构层优先）

> 🗄 **上一代历史材料（docs/00–86）**：仅作历史留档，不是本平台的现行依据。现行口径见 [`docs/README.md`](README.md)。


> 2026-11-03
> 决策：先搬架构层（SaaS 多租户），再搬业务模块。众鑫定制后续再说。
> 理由：SaaS 是地基，业务模块是地基上的房间。先装房间后铺地基，等于全部返工。

---

## 一、为什么要先搬 SaaS

外贸版当前是**单实例单库**：一个进程、一个 `data/db/messages.db`、所有用户共用一个库。

如果先搬业务模块（流程编排、Odoo、知识库…），再回来做多租户，会出现：

- 每个新模块都要**返工改一遍**（表要加租户维度、查询要加租户过滤、循环要按租户跑）
- 模块越多，返工面越大
- 中间还夹着 hc-base 与自己分叉的模块（`bot-group-*` 等 22 个同名文件）

**先做租户隔离，业务模块搬进来时天然就是多租户的。**

---

## 二、现状：外贸版 db.ts 是干净的单例

这是好消息 —— 没有历史包袱。

```ts
// src/db.ts
let db: InstanceType<typeof Database>;        // L105  一个全局变量

export function getDb(): InstanceType<typeof Database> {
  if (!db?.open) throw new Error('Database not initialized');   // L122
  return db;
}

export function initDatabase(options): void {   // L582  约 120 行
  const dbPath = path.join(STORE_DIR, 'messages.db');   // 唯一库路径
  ...
}
```

| 对比项 | 外贸版 | hc-base |
|---|---|---|
| `db.ts` 行数 | 18561 | 15473 |
| 租户相关行 | **0** | 86 |
| `getDb()` 结构 | 单例 | 按租户查 Map |
| `initDatabase` | 直接开库建表 | 拆成 `applyTenantSchema(conn, dbPath, tenantId)` |
| 连接缓存 | 无 | `_tenantConnections: Map<tenant, Database>` |

**关键点**：`getDb()` 是全模块唯一的连接出口，外贸版有 **690 处**调用（202 处 `const db = getDb()`、52 处 `getDb().prepare`、7 处 `getDb().exec`）。

**所有改造收敛在 `getDb` 一个函数内部，690 处调用点一行不用改。** 这是 hc-base 已验证过的做法。

---

## 三、五步迁移

### 第 1 步：搬 `tenant-context.ts`（不接线）

**做**：把 `hc-base/src/tenant-context.ts`（323 行）拷到 `waimao/src/`。

**为什么安全**：这是一个**纯新增文件**，此时没有任何代码引用它，编译通过但不起作用。

**产出**：文件在，行为零变化。

**验证**：`tsc` 通过、现有功能不变。

---

### 第 2 步：开启 private 模式，验证零变化

**做**：
1. 在 `src/index.ts` 启动流程里加：
   ```ts
   import { enableDefaultTenantFallback, setSaasMode } from './tenant-context.js';
   // private 模式：单租户，允许无上下文时回落 default
   if (process.env.HC_TENANT_MODE !== 'saas') {
     enableDefaultTenantFallback();
   }
   ```
2. `db.ts` 的 `getDb()` 暂时**不改**，仍返回单例。

**为什么这一步值得单独做**：它验证了「新代码加进来不改变任何现有行为」。这是后面动 db.ts 的信心基础。

**如果这步就有问题**，说明 tenant-context 依赖了外贸版没有的东西，得先补齐。

**验证**：启动正常、登录正常、数据读写正常、`tsc` 通过。

---

### 第 3 步：改造 `db.ts`（关键步骤，风险最高）

#### 3.1 要改的三处

**① `getDb()`：单例 → 按租户取连接**

```ts
// 改造前
export function getDb() {
  if (!db?.open) throw new Error('Database not initialized');
  return db;
}

// 改造后（结构示意）
const _tenantConnections = new Map<string, InstanceType<typeof Database>>();

export function getDb() {
  const tenant = currentTenantForDb();      // 优先 ALS，private 模式回落 default
  const conn = _tenantConnections.get(tenant);
  if (conn?.open) {
    db = conn;                              // 模块内 300+ 处裸 db.xxx() 仍可用
    return conn;
  }
  return getOrOpenTenantDb(tenant);         // 惰性开库
}

function currentTenantForDb(): string {
  const t = currentTenant();
  if (t !== undefined) return t;
  if (isDefaultTenantFallbackEnabled()) return DEFAULT_TENANT_ID;
  return requireTenant('opening a database connection');
}
```

**② `initDatabase()`：启动期不再开"唯一那个"连接**

```ts
export function initDatabase(options = {}): void {
  const tenant = isDefaultTenantFallbackEnabled() ? DEFAULT_TENANT_ID : undefined;
  if (tenant) {
    getOrOpenTenantDb(tenant);              // private：保留"启动即就绪"语义
    return;
  }
  // saas：启动期不知道有哪些租户，只确保根目录存在
  fs.mkdirSync(tenantStoreDir(DEFAULT_TENANT_ID), { recursive: true });
  logger.info('[db] multi-tenant mode: tenant databases open lazily on first request');
}
```

**③ 把 `initDatabase` 的主体抽成 `applyTenantSchema(conn, dbPath, tenantId)`**

原 `initDatabase` 里约 120 行（PRAGMA 设置、schema 版本校验、建表、迁移）**原样搬进新函数**，只把 `db` 换成传入的 `conn`。

**这 120 行不需要一行行改**，靠"迁移期间把模块级 `db` 指向本连接"的技巧复用：

```ts
function applyTenantSchema(conn, dbPath, tenantId) {
  const prevDb = db;
  db = conn;                          // 让下列 300+ 处建表语句原样可用
  try {
    // ... 原 initDatabase 主体原样搬入 ...
  } finally {
    db = prevDb;
  }
}
```

#### 3.2 🔴 必须避免的坑：先登记，再迁移

`applyTenantSchema` 内部会调辅助函数（`enforcePreMigrationBackup`、`tableExists`、`getRouterStateInternal`…），这些辅助函数会**经 `getDb()` 取连接**。

如果顺序写错：

```ts
// ❌ 错误顺序
const conn = new Database(dbPath);
applyTenantSchema(conn, dbPath, tenantId);   // 内部调 getDb() → 查不到 → 再进来 → 无限递归
_tenantConnections.set(tenantId, conn);
```

hc-base 实测过这个错误，表现为：**库文件建出来了，但表一直建不完，请求卡死 2 分钟以上，表数恒为 0。**

正确顺序：

```ts
// ✅ 正确顺序
const conn = new Database(dbPath);
_tenantConnections.set(tenantId, conn);      // 先登记
_tenantsBeingOpened.add(tenantId);
try {
  applyTenantSchema(conn, dbPath, tenantId);  // 迁移期间重入会命中缓存
} catch (e) {
  _tenantConnections.delete(tenantId);        // 失败不能留半成品连接
  try { conn.close(); } catch {}
  throw e;
} finally {
  _tenantsBeingOpened.delete(tenantId);
}
```

**另外**：`_tenantsBeingOpened` 集合是防回归护栏 —— 万一将来有人新增一条经 `getDb()` 的间接路径，会被拦下并抛出可读错误，而不是静默递归。

#### 3.3 目录结构变化

```
改造前：
  data/db/messages.db

改造后：
  data/tenants/default/db/messages.db
  data/tenants/sanshi/db/messages.db
  data/tenants/mingyang/db/messages.db
```

**老数据迁移**：private 模式下 `DEFAULT_TENANT_ID = 'default'`，如果 `data/tenants/default/db/messages.db` 不存在而 `data/db/messages.db` 存在，需要一次性搬迁（或建软链）。

#### 3.4 验证

| 项 | 方法 |
|---|---|
| 编译 | `tsc` 零错误 |
| 启动 | private 模式启动正常 |
| 单库行为 | 老库能读、能写、迁移正常 |
| 多库隔离 | 手工建两个租户，`X-HC-Tenant` 切换，确认数据不串 |
| 递归检测 | 故意打日志确认 `applyTenantSchema` 只进入一次 |

---

### 第 4 步：常驻循环按租户遍历（23 个）

**问题**：外贸版有 23 个文件持有 `setInterval`：

```
auth.ts · business-jobs.ts · channel-reliability-recovery.ts · channel-turn-runtime.ts
device-hub.ts · feishu-streaming-card.ts · feishu.ts · im-channel.ts
im-safety/processing-lock.ts · index.ts · ipc-watcher-manager.ts · orgs/org-jobs.ts
qq.ts · routes/business-cockpit.ts · routes/config.ts · skill-import-service.ts
streaming-buffer.ts · task-scheduler.ts · telegram.ts · web-context.ts · web.ts
ws-heartbeat.ts · bot-group-demo.ts
```

**这些循环在启动时就没有租户上下文**，如果直接跑 `getDb()`，在 saas 模式下会抛 `TenantContextMissingError`。

**做法**（hc-base 的方案）：在 `tenant-context.ts` 里维护「已知租户注册表」，循环按表逐个切上下文执行：

```ts
// 启动时登记
registerTenantStartupTask(label, fn);

// 循环体内
for (const tenant of listKnownTenants()) {
  runWithTenant(tenant, () => { /* 该租户的任务 */ });
}
```

**另一个坑**：租户首次访问时的启动任务（清理陈旧任务、迁移历史数据）不能同步跑在中间件里——IM 通道连接要等网络握手，会把第一个请求拖几十秒。**必须 `setImmediate` 挪到下一个 tick。**

**优先级**：按影响面排序，先改 `task-scheduler`、`business-jobs`、`ws-heartbeat`（这三个不按租户跑会导致定时任务只服务第一个租户）。

---

### 第 5 步：开 saas 模式，接网关

**做**：

```ts
// src/index.ts
if (process.env.HC_TENANT_MODE === 'saas') {
  setSaasMode(true);
}
if (process.env.HC_GATEWAY_MANAGED === '1') {
  setGatewayManaged(true);      // 只有此时才信 X-HC-Tenant 头
}
```

**安全红线**：`resolveTenantFromHeaders` 只在 `gatewayManaged` 为真时才读 `X-HC-Tenant`。直连部署下必须忽略该头，否则任何客户端都能伪造它冒充其他租户。

**saas 模式下还要注意**：

1. **admin 不能再跑 host 模式**（`setSaasMode` 已处理）：SaaS 下 admin = 客户老板，host 模式是跨租户越权通道
2. **登录限流**：外贸版 `auth.ts` 的内存 Map 在 SaaS 下 IP 恒为反代地址 → **一人连错锁整租户**，只能重启。需要改为按 `租户+账号` 计数
3. **健康检查必须带租户头**：`/api/health` 在无租户上下文时返回 503（这是正确的安全行为），部署脚本的健康检查要带 `X-HC-Tenant`

---

## 四、与现有 SaaS 的关系

**101 上已有一套 SaaS 在跑**：`/opt/happyclaw-wt/saas/app`（:3020），hc-base 系，服务三施/铭洋两个租户。

外贸版也做成 SaaS 后，会存在**两套 SaaS**。三个选择：

| 方案 | 说明 | 评价 |
|---|---|---|
| **A. 外贸版 SaaS 先只做本地验证** | 不接生产网关 | ✅ 推荐：先验证，风险最低 |
| **B. 用外贸版替换 101 的 hc-base SaaS** | 需迁三施/铭洋数据 | 一步到位，但要数据迁移 |
| **C. 两套并存** | 外贸 SaaS 给新客户 | ❌ 又会分裂 |

**建议走 A → 验证通过后评估 B。**

---

## 五、风险清单

| 风险 | 影响 | 控制手段 |
|---|---|---|
| `applyTenantSchema` 递归 | 请求卡死、表建不完 | 先登记连接再迁移 + `_tenantsBeingOpened` 护栏 |
| 老库路径变化导致数据"消失" | 用户看到空数据 | 一次性搬迁 + 启动日志确认库路径 |
| 常驻循环只跑第一个租户 | 其他租户定时任务失效 | 逐个改为按 `listKnownTenants()` 遍历 |
| 登录限流锁整租户 | 一人连错全员被锁 | 改为按 `租户+账号` 计数 |
| 忘了 `setSaasMode` | admin 保留 host 模式 | 启动日志打印当前模式 |
| 直连时信了 `X-HC-Tenant` | 跨租户越权 | 只在 `gatewayManaged` 时读该头 |

---

## 六、执行建议

**先做第 1、2 步**，加起来不到半天，零风险。

这两步能验证：
- 外贸版能容纳多租户代码而不炸
- 编译通过、页面正常、功能零变化

**验证通过后再决定是否进第 3 步**（真正动刀的那步）。

```
第 1 步  搬 tenant-context.ts         ← 建议现在做
第 2 步  开 private 模式验证零变化     ← 建议现在做
──────── 以上零风险，到这里停下来评估 ────────
第 3 步  改 db.ts 单例→多连接          ← 风险最高
第 4 步  23 个循环按租户遍历
第 5 步  开 saas 模式接网关
```

---

## 附录：关键代码位置

| 内容 | 位置 |
|---|---|
| `tenant-context.ts` 源 | `D:/dev/hc-base/src/tenant-context.ts`（323 行） |
| `db.ts` 租户改造参考 | `D:/dev/hc-base/src/db.ts` L492-590（`currentTenantForDb` / `initDatabase` / `getOrOpenTenantDb` / `applyTenantSchema`） |
| 外贸版待改文件 | `D:/dev/waimao/src/db.ts`（L105 `let db`、L122 `getDb`、L582 `initDatabase`） |
| 外贸版接线点 | `src/index.ts`（启动）、`src/web.ts`（中间件）、`src/middleware/auth.ts` |
