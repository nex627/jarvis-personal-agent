// HC-OWN ──────────────────────────────────────────────────────────────────
// 本平台新增文件（非上游文件，请勿被上游覆盖）。需求: HC-ARCH-01
// 用途: 租户上下文（ADR-07 库级隔离的基石）—— 让「当前请求属于哪个租户」
//       在整个异步调用链中可解析，且在缺失时硬失败而非静默回落。
// ──────────────────────────────────────────────────────────────────────────
import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * 单租户模式（private / 未接入 SaaS 网关）下使用的租户 id。
 *
 * ⚠️ 它的存在**不是为了给多租户兜底**，而是为了让 private 部署在接入
 * 库级隔离后不必立刻改所有调用点。见`requireTenant` 的说明。
 */
export const DEFAULT_TENANT_ID = 'default';

/** 合法的租户 id：与网关 tenant 字段同构，路径里不能带 `/` 或 `..` */
const TENANT_ID_RE = /^[a-z0-9][a-z0-9_-]{0,62}$/i;

/**
 * 来自上游网关注入的可信请求头。仅当引擎部署在网关之后、且网关会剥掉
 * 客户端伪造的同名头时才可信。
 *
 * 🔴 安全约定：**引擎直连（绕过网关）时必须忽略此头**，否则公网请求可
 * 自行伪造 `X-HC-Tenant` 冒充其他租户。见`resolveTenantFromHeaders` 的
 * 启用条件。
 */
export const TENANT_HEADER = 'x-hc-tenant';

/** 声明当前进程是否由 SaaS 网关托管（决定是否信任 TENANT_HEADER） */
let gatewayManaged = false;

export function setGatewayManaged(managed: boolean): void {
  gatewayManaged = managed;
}

export function isGatewayManaged(): boolean {
  return gatewayManaged;
}

/**
 * G-01: SaaS 模式开关。
 *
 * 自托管单租户下 admin 的 Home 跑在 host 模式是为了「能操作宿主」；但在 SaaS
 * 模式下 admin = 客户自己的老板，那个口子就成了跨租户 + 跨系统的越权通道。
 * 开启后 admin 的 Home 也强制 container，不给宿主裸进程口子。
 *
 * 由 `initTenantModeFromEnv()` 在 `HC_TENANT_MODE=saas` 时置 true（与
 * `setGatewayManaged` 同级的显式开关，可审计、可 grep）。
 */
let saasMode = false;

export function setSaasMode(v: boolean): void {
  saasMode = v;
}

export function isSaasMode(): boolean {
  return saasMode;
}

const als = new AsyncLocalStorage<string>();

/** 是否显式开启了单租户兜底（private 部署） */
let defaultTenantFallback = false;

/**
 * 开启单租户兜底。仅供 `deploy.mode: private` 的部署在迁移期使用：
 * 开启后 `requireTenant()` 在无上下文时返回 DEFAULT_TENANT_ID 而不是抛错。
 *
 * 🔴 SaaS 部署**绝不可开启** —— 那等于取消租户校验。
 */
export function enableDefaultTenantFallback(): void {
  defaultTenantFallback = true;
}

export function isDefaultTenantFallbackEnabled(): boolean {
  return defaultTenantFallback;
}

/** 校验并归一化租户 id；非法一律拒绝（绝不"清洗"后放行） */
export function normalizeTenantId(raw: string | undefined | null): string {
  if (!raw) {
    throw new Error('[tenant] tenant id is empty');
  }
  const id = raw.trim();
  if (!TENANT_ID_RE.test(id)) {
    // 日志里只回显截断后的原值，避免把注入进来的长串打进日志
    throw new Error(
      `[tenant] invalid tenant id: ${JSON.stringify(id.slice(0, 32))}`,
    );
  }
  return id.toLowerCase();
}

/** 在 fn 的整个异步调用链中绑定租户 */
export function runWithTenant<T>(tenantId: string, fn: () => T): T {
  return als.run(normalizeTenantId(tenantId), fn);
}

/** 当前租户；不在上下文中返回 undefined */
export function currentTenant(): string | undefined {
  return als.getStore();
}

/** 当前租户是否已确定 */
export function hasTenant(): boolean {
  return als.getStore() !== undefined;
}

export class TenantContextMissingError extends Error {
  constructor(operation: string) {
    super(
      `[tenant] no tenant context bound while ${operation}. ` +
        `This means the request bypassed the tenant-binding middleware, or the ` +
        `code path runs outside a request. Refusing to fall back to a default ` +
        `tenant — that would risk cross-tenant data access.`,
    );
    this.name = 'TenantContextMissingError';
  }
}

/**
 * 取当前租户，**缺失即抛错**。
 *
 * 这是防止「串到别人的库」的最后一道闸。**绝不可写成
 * `currentTenant() ?? DEFAULT_TENANT_ID`** —— 那会让任何漏绑上下文的路径
 * 静默落到默认租户，正是我们要杜绝的串数据形态。
 *
 * @param operation 用于错误信息的操作名（如 'getDb'、'readSessionFile'）
 */
export function requireTenant(operation = 'accessing engine data'): string {
  const t = als.getStore();
  if (t !== undefined) return t;
  if (defaultTenantFallback) return DEFAULT_TENANT_ID;
  throw new TenantContextMissingError(operation);
}

/**
 * 从请求头解析租户。
 *
 * 仅在 `setGatewayManaged(true)` 时才认TENANT_HEADER —— 直连部署下忽略它，
 * 否则任何客户端都能伪造该头冒充其他租户。
 */
export function resolveTenantFromHeaders(
  headers: Record<string, string | string[] | undefined> | undefined,
): string | undefined {
  if (!gatewayManaged || !headers) return undefined;

  // 🔴 Hono 的 c.req.raw.headers 在 Node 下是 undici Headers 实例（大小写不敏感
  // 的 get()），不是普通对象。直接用 headers['x-hc-tenant'] 取值在两种形态下
  // 都可能拿不到（对象形态的键是大写、带下划线）。故两条路都试。
  let raw: string | string[] | undefined;
  const getter = (headers as { get?: (k: string) => string | null }).get;
  if (typeof getter === 'function') {
    raw = getter.call(headers, TENANT_HEADER) ?? undefined;
  }
  if (raw === undefined) {
    raw =
      headers[TENANT_HEADER] ??
      headers[TENANT_HEADER.toUpperCase()] ??
      // Node 原生 headers 会把下划线保留、连字符小写化；两种都兜一遍
      headers['x_hc_tenant'];
  }

  const value = Array.isArray(raw) ? raw[0] : raw;
  if (!value) return undefined;
  try {
    return normalizeTenantId(value);
  } catch {
    logger.warn(`[tenant] rejected malformed tenant header: ${String(value).slice(0, 32)}`);
    return undefined;
  }
}

// ── 每租户的一次性启动任务 ────────────────────────────────────────────────
// HC-OWN: SaaS 模式下，引擎启动时还不知道有哪些租户，因此「清理陈旧任务、
// 迁移历史数据」这类一次性维护不能跑在启动期 —— 它们得在每个租户首次
// 被访问时各跑一次，且**只跑一次**。
//
// 这里是ADR-07 的第五处「模块级单例按租户分桶」：任务登记表是进程级的，
// 但已执行标记必须按租户记，否则第二个租户会复用第一个的完成状态。

type StartupTask = () => void;

let registeredStartupTasks: StartupTask[] = [];

/** 记录每个租户已跑过哪些任务（键=租户 id，值=任务标签集合） */
const completedStartupTasksByTenant = new Map<string, Set<string>>();

export function registerTenantStartupTasks(tasks: StartupTask[]): void {
  registeredStartupTasks = tasks;
}

/**
 * 幂等执行：某租户首次触发时跑，重复调用直接返回。
 *
 * @param label 任务标签（同一租户内唯一即可；重复标签会被跳过）
 * @param fn实际任务体
 */
export function runTenantStartupTasksOnce(label: string, fn: () => void): void {
  const tenant = als.getStore();
  if (tenant === undefined) {
    // 无租户上下文时绝不能跑：否则它会作用到某个不确定的库上。
    logger.warn(
      `[tenant] skipped startup task "${label}" (no tenant context bound)`,
    );
    return;
  }
  let done = completedStartupTasksByTenant.get(tenant);
  if (!done) {
    done = new Set<string>();
    completedStartupTasksByTenant.set(tenant, done);
  }
  if (done.has(label)) return;
  // 先置位再执行：即使任务抛错也不重复执行（避免每次请求都重试一个坏任务）
  done.add(label);
  fn();
}

/**
 * 追加一个一次性任务，之后注册的租户都会执行它。
 *
 * HC-OWN: 供「循环类组件在启动时把自己登记为每租户启动任务」用——
 * 例如调度器的启动清理。调用时机通常在 startXxxLoop 里，必须早于首个请求。
 */
export function registerTenantStartupTask(label: string, fn: () => void): void {
  const wrapped = () => runTenantStartupTasksOnce(label, fn);
  registeredStartupTasks.push(wrapped);
}

/** 某租户的启动任务是否已全部完成（诊断/测试用） */
export function hasRunTenantStartupTasks(tenantId: string): boolean {
  return (
    registeredStartupTasks.length === 0 ||
    (completedStartupTasksByTenant.get(tenantId)?.size ?? 0) >=
      registeredStartupTasks.length
  );
}

// ── 已知租户注册表 ────────────────────────────────────────────────────────
// HC-OWN: 需求 HC-ARCH-01。常驻循环（调度器、轮询器）在启动时不存在租户上下文，
// 却必须覆盖所有租户。与其让它们去磁盘扫目录，不如在这里登记：
// 每个租户第一次带上下文进来时自动登记，循环按此表逐个切上下文执行。

const knownTenants = new Set<string>();

/** 登记一个租户（首次请求时自动调用，也可由网关预热时显式调用） */
export function registerTenant(tenantId: string): void {
  try {
    knownTenants.add(normalizeTenantId(tenantId));
  } catch {
    /* 非法 id 不登记 */
  }
}

/** 当前已知的全部租户 */
export function listKnownTenants(): string[] {
  return [...knownTenants];
}

/** 仅供测试/运维清空注册表 */
export function clearKnownTenants(): void {
  knownTenants.clear();
}

/**
 * 首次访问该租户时执行它的一次性启动任务。由中间件在绑定租户后调用。
 *
 * 🔴 必须在 `runWithTenant` 内部调用 —— 否则任务体里的 DB/路径访问
 * 拿不到租户上下文。
 */
export function ensureTenantStartupTasks(): void {
  if (registeredStartupTasks.length === 0) return;
  const tenant = als.getStore();
  if (tenant === undefined) return;
  registerTenant(tenant);
  const done = completedStartupTasksByTenant.get(tenant);
  if (done && done.size >= registeredStartupTasks.length) return;
  for (const t of registeredStartupTasks) t();
}

/**
 * 把「首次访问该租户」时的启动任务挪到**下一个 tick** 执行，不阻塞当前请求。
 *
 * 🔴 动机：这些任务里有异步的（IM 通道连接会等网络握手）。若在中间件里同步跑，
 *    第一个请求会被拖住几十秒甚至超时 —— 实测表现为「建了库但表没建完」，
 *    客户端断开后连接半开。改成异步后：请求立即返回，任务在后台补齐。
 *
 * 代价：租户的第一个请求可能看到「还没初始化完」的状态。对本项目可接受
 * —— 首次访问本来就伴随页面加载，用户不会在那几毫秒内读库。
 */
export function scheduleTenantStartupTasks(): void {
  if (registeredStartupTasks.length === 0) return;
  const tenant = als.getStore();
  if (tenant === undefined) return;
  registerTenant(tenant);
  const done = completedStartupTasksByTenant.get(tenant);
  if (done && done.size >= registeredStartupTasks.length) return;
  // 已在排队中，避免并发请求重复排队
  if (pendingTenants.has(tenant)) return;
  pendingTenants.add(tenant);
  setImmediate(() => {
    pendingTenants.delete(tenant);
    // setImmediate 已脱离 ALS，必须显式重建租户上下文
    try {
      runWithTenant(tenant, () => ensureTenantStartupTasks());
    } catch (err) {
      logger.warn(
        `[tenant] startup tasks failed for ${tenant}: ${String(err).slice(0, 160)}`,
      );
    }
  });
}

const pendingTenants = new Set<string>();

// 局部 logger，避免为本文件引入 config.ts 而形成循环依赖
// （config.ts 会在阶段 3 依赖 tenant-context.ts）。
const logger = {
  warn(msg: string): void {
    // eslint-disable-next-line no-console
    console.warn(msg);
  },
};
