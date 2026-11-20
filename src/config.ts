import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { currentTenant, DEFAULT_TENANT_ID } from './tenant-context.js';

export const ASSISTANT_NAME = process.env.ASSISTANT_NAME || '三施智造';
export const POLL_INTERVAL = 2000;
export const SCHEDULER_POLL_INTERVAL = 60000;
// Conversation/spawn sessions with no activity for this long are archived to
// 'completed'; a new message in the bound thread still revives the session.
export const CONVERSATION_AGENT_ARCHIVE_DAYS = 30;

// Absolute paths needed for container mounts
const PROJECT_ROOT = process.cwd();

// Mount security: allowlist in project config/ directory
export const MOUNT_ALLOWLIST_PATH = path.resolve(
  PROJECT_ROOT,
  'config',
  'mount-allowlist.json',
);
export const DATA_DIR = path.resolve(PROJECT_ROOT, 'data');
/**
 * 🔴 `STORE_DIR` / `GROUPS_DIR` 是**模块加载期求值**的历史路径，等价于
 * default 租户的 private 路径。SaaS 下它们是错的（真实数据在
 * `data/tenants/<id>/`）。
 *
 * 只允许两处使用：
 *   1. private 的历史目录迁移（`migrateDataDirectories`，SaaS 下已直接 return）
 *   2. 与历史路径做兼容判断
 *
 * **请求路径、越权校验、文件读写一律用 `dataDirPath('db'|'groups', ...)`。**
 * N3-11 修的正是这条：`send_file` 的越权校验根用了 `GROUPS_DIR`，而文件实际在
 * `dataDirPath('groups')`，SaaS 下两者不等 → 全部被判路径穿越而拒绝。
 */
export const STORE_DIR = path.join(DATA_DIR, 'db');
/** 见 `STORE_DIR` 的说明：仅限 private 历史迁移使用。 */
export const GROUPS_DIR = path.join(DATA_DIR, 'groups');
export const MAIN_GROUP_FOLDER = 'main';
// 文件大小上限（MB）。Web 文件面板上传与 IM 渠道收文件（feishu/telegram/qq/
// dingtalk/discord/wechat inbound）共用此上限。注意：Web 下载是流式返回已存在
// 的文件，不受此上限约束。通过 MAX_FILE_SIZE_MB 环境变量调整（默认 50MB）；
// 非法值回退到 50。
const _maxFileSizeMb = parseInt(process.env.MAX_FILE_SIZE_MB || '50', 10);
export const MAX_FILE_SIZE_MB =
  Number.isFinite(_maxFileSizeMb) && _maxFileSizeMb > 0 ? _maxFileSizeMb : 50;
export const MAX_FILE_SIZE = MAX_FILE_SIZE_MB * 1024 * 1024;

export const CONTAINER_IMAGE =
  process.env.CONTAINER_IMAGE || 'riba2534/happyclaw-agent:latest';

export function deriveContainerProfileImage(
  image: string,
  profile: 'headroom',
): string | null {
  if (image.includes('@')) return null;
  const slash = image.lastIndexOf('/');
  const colon = image.lastIndexOf(':');
  const repository = colon > slash ? image.slice(0, colon) : image;
  const tag = colon > slash ? image.slice(colon + 1) : 'latest';
  return `${repository}:${tag}-${profile}`;
}

export const CONTAINER_IMAGE_HEADROOM =
  process.env.CONTAINER_IMAGE_HEADROOM ||
  deriveContainerProfileImage(CONTAINER_IMAGE, 'headroom') ||
  '';

export interface ContainerProxyConfig {
  httpsProxy: string;
  httpProxy: string;
  noProxy: string;
}

/**
 * Read the host proxy variables forwarded to container agents. Each variable
 * is independent, and lower-case aliases are accepted for common shell setups.
 */
export function readContainerProxyConfig(
  env: NodeJS.ProcessEnv = process.env,
): ContainerProxyConfig {
  return {
    httpsProxy: env.HTTPS_PROXY || env.https_proxy || '',
    httpProxy: env.HTTP_PROXY || env.http_proxy || '',
    noProxy: env.NO_PROXY || env.no_proxy || '',
  };
}

// These values are written to the per-container 0600 runtime env file instead
// of docker argv, keeping credentials out of process listings and debug logs.
const CONTAINER_PROXY_CONFIG = readContainerProxyConfig();
export const CONTAINER_HTTPS_PROXY = CONTAINER_PROXY_CONFIG.httpsProxy;
export const CONTAINER_HTTP_PROXY = CONTAINER_PROXY_CONFIG.httpProxy;
export const CONTAINER_NO_PROXY = CONTAINER_PROXY_CONFIG.noProxy;

// Timezone for scheduled tasks (cron expressions, etc.)
// Uses TZ env var with Asia/Shanghai fallback
export const TIMEZONE =
  process.env.TZ ||
  Intl.DateTimeFormat().resolvedOptions().timeZone ||
  'Asia/Shanghai';

// Web server configuration
export const WEB_PORT = parseInt(process.env.WEB_PORT || '3000', 10);

// ── 租户模式（A2 只解析，不生效；A3 起才决定库路径）──────────────────────
// private = 单租户私有化部署（默认，即历史行为）：一个进程服务一家客户，
//           库固定在 data/db/messages.db，不接受外部租户头。
// saas    = 多租户：一个进程服务 N 家，库在 data/tenants/<id>/db/messages.db，
//           租户由网关注入的 X-HC-Tenant 决定（见 tenant-context.ts）。
// 非法值不静默：回退 private，并把原值导出给启动日志告警。
export type TenantMode = 'private' | 'saas';

const _rawTenantMode = (process.env.HC_TENANT_MODE || 'private').trim().toLowerCase();

export const TENANT_MODE: TenantMode = _rawTenantMode === 'saas' ? 'saas' : 'private';

/** 非空表示 HC_TENANT_MODE 写了非法值，已回退 private（启动时告警）。 */
export const TENANT_MODE_INVALID: string | null =
  _rawTenantMode === 'private' || _rawTenantMode === 'saas' ? null : _rawTenantMode;

export const IS_SAAS = TENANT_MODE === 'saas';

/**
 * 多租户数据根目录（每个租户一个子目录）。
 *
 * private 模式下**不参与**数据库路径解析：default 租户沿用历史的
 * `data/db/messages.db`，所以升级到本版本不会搬动任何现有数据文件。
 * 切到 saas 前需要显式迁移（见 db.ts 的 migrateLegacyDatabaseToTenant）。
 */
export function tenantsRootDir(): string {
  return path.join(DATA_DIR, 'tenants');
}

/** 某租户的 data 子目录：`data/tenants/<id>` */
export function tenantDataDir(tenantId: string): string {
  return path.join(tenantsRootDir(), tenantId);
}

/** 某租户的 db 目录：`data/tenants/<id>/db` */
export function tenantStoreDir(tenantId: string): string {
  return path.join(tenantDataDir(tenantId), 'db');
}

/**
 * `data/` 下**全局共享**的顶层子目录（不随租户走）。
 *
 * 只有「纯平台能力资产」可以进这里：
 * - `builtin-skills`  内置技能库，所有租户只读共用一份
 *
 * ⚠️ 反面（必须随租户，**不要**误加进来）：
 * - `config/`  含 session-secret.key。共用 ⇒ 可伪造他租户会话；它还派生
 *              邮箱凭据的 AES 密钥，等于连邮箱凭据一起泄露
 * - `sessions/` agent 会话与 transcript，含全部业务对话内容
 * - `skills/` `plugins/users|runtime/` 用户级能力与运行时
 * - `groups/` 群组工作区，两台机器同名 folder（都叫 main）会直接串
 */
const GLOBAL_DATA_SUBDIRS = new Set(['builtin-skills']);

/** 首段全局、其下按租户划分的子树（`plugins/catalog` 全局，其余随租户） */
const GLOBAL_SHARED_SUBTREES = new Set(['plugins']);

/** 给定的相对路径是否应落到租户私有目录 */
function isTenantPrivate(relPath: string): boolean {
  const head = relPath.split(/[\\/]/)[0];
  if (head === '') return true;
  if (GLOBAL_SHARED_SUBTREES.has(head)) {
    const second = relPath.split(/[\\/]/)[1];
    return second !== 'catalog';
  }
  return !GLOBAL_DATA_SUBDIRS.has(head);
}

/**
 * 按**当前租户**解析 `data/` 下的相对路径。这是 100+ 处 `path.join(DATA_DIR, …)`
 * 的统一替换入口。
 *
 * - private（default）：`data/<rel>` —— **历史路径，零迁移**
 * - saas：`data/tenants/<id>/<rel>`
 *
 * 白名单内的（`builtin-skills`、`plugins/catalog`）始终落回 `data/<rel>`。
 */
export function dataDirPath(...segments: string[]): string {
  const rel = path.join(...segments);
  if (!isTenantPrivate(rel)) return path.join(DATA_DIR, rel);
  const t = currentTenant() ?? DEFAULT_TENANT_ID;
  if (!IS_SAAS && t === DEFAULT_TENANT_ID) {
    return path.join(DATA_DIR, rel);
  }
  return path.join(tenantDataDir(t), rel);
}

/**
 * 当前租户的**配置文件目录**（凭据 / provider / 外观设置）。
 *
 * - private（default）：沿用历史路径 `data/config` → 升级零迁移，现有凭据照旧可用
 * - saas：`data/tenants/<id>/config` → 每个租户各自的飞书 appId / TG botToken
 *
 * 🔴 为什么要按租户：凭据文件是**单槽 JSON**（一个文件存一套 appId/appSecret）。
 * 共用一份时，第二个租户保存凭据会直接覆盖第一个，表现为「A 家配好飞书，
 * B 家一保存，A 家就掉线」——而且是静默的。
 */
export function tenantConfigDir(): string {
  const t = currentTenant() ?? DEFAULT_TENANT_ID;
  if (!IS_SAAS && t === DEFAULT_TENANT_ID) {
    return path.join(DATA_DIR, 'config');
  }
  return path.join(tenantDataDir(t), 'config');
}

/**
 * 当前租户的 IPC 目录（agent ↔ 宿主的文件通道）。
 *
 * private（default）：沿用历史 `data/ipc` → 零迁移，容器挂载路径不变
 * saas：`data/tenants/<id>/ipc` → 各租户的 agent 文件通道互不可见
 *
 * 🔴 必须分租户：IPC 目录按 group folder 命名，两个租户可能有同名 folder
 * （例如都叫 main）。共用一份时，A 租户的 agent 能读到 B 租户的指令文件，
 * 等同跨租户命令注入。
 */
export function tenantIpcDir(): string {
  const t = currentTenant() ?? DEFAULT_TENANT_ID;
  if (!IS_SAAS && t === DEFAULT_TENANT_ID) {
    return path.join(DATA_DIR, 'ipc');
  }
  return path.join(tenantDataDir(t), 'ipc');
}

// Cookie configuration
// When accessed over HTTPS: use __Host- prefix (requires Secure; Path=/; no Domain)
// When accessed over HTTP (localhost dev or no TLS): use plain name
// Determined per-request via isSecureRequest(), not at startup
export const SESSION_COOKIE_NAME_SECURE = '__Host-happyclaw_session';
export const SESSION_COOKIE_NAME_PLAIN = 'happyclaw_session';
// 按需解析（不能是模块级常量）：模块加载期无租户上下文，
// 算出的路径会被永久冻结，SaaS 下所有租户共用同一个目录。
function sessionSecretFile(): string {
  return dataDirPath('config', 'session-secret.key');
}

/**
 * 当前租户的会话签名密钥（按需解析 + 进程内缓存）。
 *
 * 🔴 必须按租户：session token 用这个密钥做 HMAC。共用一把 ⇒ A 租户可以伪造
 * B 租户的会话；它还经 scrypt 派生邮箱凭据的 AES 密钥（services/business/shared.ts），
 * 等于连邮箱密码一起泄露。
 *
 * 🔴 **不能在模块加载时求值**。原实现是 `export const WEB_SESSION_SECRET =
 * getOrCreateSessionSecret()`，模块一 import 就写盘。租户化之后这一步会落在
 * 「当前上下文租户」，而加载期通常没有上下文 → 在 saas 下会凭空创建
 * `data/tenants/default/config/`，进而被 refreshTenantRegistry 扫成一个**假租户**。
 */
const _sessionSecretCache = new Map<string, string>();

export function sessionSecret(): string {
  // 1. 环境变量最高优先（运维显式覆盖，所有租户共用一把是运维的选择）
  if (process.env.WEB_SESSION_SECRET) {
    return process.env.WEB_SESSION_SECRET;
  }

  const ctxTenant = currentTenant();
  if (ctxTenant === undefined && IS_SAAS) {
    // saas 下无上下文：不落盘到任何租户，直接报错（与 db 层的硬失败一致）
    throw new Error(
      'No tenant context for session secret (SaaS mode). ' +
        'Signing/verifying must happen inside a tenant-bound request.',
    );
  }
  const tenantId = ctxTenant ?? DEFAULT_TENANT_ID;

  const cached = _sessionSecretCache.get(tenantId);
  if (cached) return cached;

  // 2. 文件持久化（跨重启稳定）
  try {
    if (fs.existsSync(sessionSecretFile())) {
      const stored = fs.readFileSync(sessionSecretFile(), 'utf-8').trim();
      if (stored) {
        _sessionSecretCache.set(tenantId, stored);
        return stored;
      }
    }
  } catch {
    // ignore read errors, fall through
  }

  // 3. 生成并持久化
  const generated = crypto.randomBytes(32).toString('hex');
  try {
    fs.mkdirSync(path.dirname(sessionSecretFile()), { recursive: true });
    fs.writeFileSync(sessionSecretFile(), generated + '\n', {
      encoding: 'utf-8',
      mode: 0o600,
    });
  } catch {
    // non-fatal: secret works for this process, just won't survive restart
  }
  _sessionSecretCache.set(tenantId, generated);
  return generated;
}

/** 清掉某租户（或不传则全部）的密钥缓存，仅测试 / 密钥轮换用 */
export function clearSessionSecretCache(tenantId?: string): void {
  if (tenantId === undefined) _sessionSecretCache.clear();
  else _sessionSecretCache.delete(tenantId);
}

// Proxy trust configuration
// Set TRUST_PROXY=true when behind a reverse proxy (nginx, Cloudflare, etc.)
export const TRUST_PROXY = process.env.TRUST_PROXY === 'true';

// Docker availability check (cached for the lifetime of the process)
const execFileAsync = promisify(execFile);
let _dockerAvailable: boolean | null = null;

/**
 * 允许 member 在没有 Docker 的机器上以 host 模式运行。
 *
 * 默认 false。原因：host 模式没有容器隔离，member 本该被隔离在容器里；
 * 在"没有容器能力"的机器上自动放开，等于**静默放弃隔离边界**，这种事必须由
 * 部署方显式声明，不能由代码替人决定（docs/108 §2.2）。
 *
 * 设为 true 的典型场景：内网测试服——机器不装 Docker，且用户都是自己人。
 */
export const ALLOW_MEMBER_HOST_WITHOUT_DOCKER =
  process.env.ALLOW_MEMBER_HOST_WITHOUT_DOCKER === 'true';

export async function isDockerAvailable(): Promise<boolean> {
  if (_dockerAvailable !== null) return _dockerAvailable;
  try {
    await execFileAsync('docker', ['info'], { timeout: 10000 });
    _dockerAvailable = true;
  } catch {
    _dockerAvailable = false;
  }
  return _dockerAvailable;
}

/**
 * 同步读取 Docker 可用性缓存，供无法 await 的权限判定使用。
 * 未探测过（null）时返回 null —— 调用方必须按"保守"处理，不要当成可用。
 */
export function dockerAvailabilityCached(): boolean | null {
  return _dockerAvailable;
}
