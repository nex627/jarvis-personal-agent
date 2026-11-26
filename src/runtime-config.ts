import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import os from 'os';

import { ASSISTANT_NAME, tenantConfigDir, dataDirPath } from './config.js';
import { logger } from './logger.js';
import { clearProviderQuotaObservation } from './provider-quota-observation.js';

const MAX_FIELD_LENGTH = 2000;
const DEFAULT_THIRD_PARTY_PROFILE_ID = 'default';
const DEFAULT_THIRD_PARTY_PROFILE_NAME = '默认第三方';
const OFFICIAL_CLAUDE_PROFILE_ID = '__official__';

/**
 * 写加密 / OAuth / IM 凭据等含敏感数据的 JSON 配置文件。
 * 即便外层 AES-256-GCM 已加密 ciphertext，密文 + IV + auth tag 仍不应让
 * 同主机其他本地账号读到（旧版默认 0o644 在多租户场景下泄漏整套 IM/OAuth 凭据
 * 的 ciphertext，配合 key 文件泄漏即可解密）。统一走该 helper：tmp 文件以
 * 0o600 创建，rename 后再次 chmod 防御 APFS 上 mode 不跟随 inode 的边角情况。
 */
function writeSecretFile(targetPath: string, data: string): void {
  const tmp = `${targetPath}.tmp`;
  // 先 unlink stale tmp，避免 fs.writeFileSync 在文件已存在时复用旧 mode
  // (Node 文档：mode 仅在 on-create 时应用)。残留 0o644 会让我们这次写入
  // 落到 0o644 ciphertext，rename 后即便 chmod 0o600 也有 race 窗口。
  try {
    fs.unlinkSync(tmp);
  } catch (err: any) {
    if (err && err.code !== 'ENOENT') {
      // 罕见路径权限错：让外层捕捉到，避免静默把 secret 落到 0o644。
      throw err;
    }
  }
  // 用 fd 路径强制 0o600 创建：fs.openSync 的 mode 在 O_CREAT 时一定生效，
  // fs.writeFileSync(fd, ...) 内部循环处理 short-write。
  const fd = fs.openSync(
    tmp,
    fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC,
    0o600,
  );
  try {
    fs.writeFileSync(fd, data);
  } finally {
    try {
      fs.closeSync(fd);
    } catch {
      /* ignore */
    }
  }
  fs.renameSync(tmp, targetPath);
  try {
    fs.chmodSync(targetPath, 0o600);
  } catch {
    /* best effort */
  }
}

// 配置文件目录按租户解析（A5 收尾 ①）：private 沿用 data/config，
// saas 用 data/tenants/<id>/config。凭据是单槽 JSON，共用一份会互相覆盖。
const configDir = (): string => tenantConfigDir();
const claudeProviderConfigFile = (): string => path.join(configDir(), 'claude-provider.json');
const claudeProviderKeyFile = (): string => path.join(configDir(), 'claude-provider.key');
const claudeProviderAuditFile = (): string => path.join(configDir(), 'claude-provider.audit.log');
const claudeCustomEnvFile = (): string => path.join(configDir(), 'claude-custom-env.json');
const feishuProviderConfigFile = (): string => path.join(configDir(), 'feishu-provider.json');
const telegramProviderConfigFile = (): string => path.join(configDir(), 'telegram-provider.json');
const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const RESERVED_CLAUDE_ENV_KEYS = new Set([
  'CLAUDE_CODE_OAUTH_TOKEN',
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_MODEL',
  'HAPPYCLAW_CLAUDE_ENDPOINT_KIND',
  'HAPPYCLAW_FALLBACK_MODEL',
]);

const CLAUDE_ENDPOINT_KIND_ENV = 'HAPPYCLAW_CLAUDE_ENDPOINT_KIND';

const INHERITED_CLAUDE_PROVIDER_ENV_KEYS = [
  CLAUDE_ENDPOINT_KIND_ENV,
  'CLAUDE_CODE_OAUTH_TOKEN',
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_MODEL',
  'ANTHROPIC_CUSTOM_HEADERS',
  'ANTHROPIC_DEFAULT_OPUS_MODEL',
  'ANTHROPIC_DEFAULT_SONNET_MODEL',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL',
  'CLAUDE_CODE_AUTO_COMPACT_WINDOW',
  'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC',
  'CLAUDE_CODE_EFFORT_LEVEL',
  'CLAUDE_CODE_NO_FLICKER',
  'API_TIMEOUT_MS',
] as const;

/**
 * Remove provider-owned values inherited from the HappyClaw parent process.
 * The selected provider is reapplied afterwards from buildContainerEnvLines().
 * Without this reset, switching to an official provider in host mode can retain
 * a previous ANTHROPIC_BASE_URL/model/token and silently use the wrong endpoint.
 */
export function clearInheritedClaudeProviderEnv(
  env: Record<string, string | undefined>,
): void {
  for (const key of INHERITED_CLAUDE_PROVIDER_ENV_KEYS) {
    delete env[key];
  }
}

const THIRD_PARTY_CONFIGURABLE_ENV_KEYS = new Set([
  // These values receive provider-level defaults below, but remain editable
  // through the provider's advanced settings. Workspace overrides stay
  // blocked so one workspace cannot silently change provider behavior.
  'ANTHROPIC_DEFAULT_OPUS_MODEL',
  'ANTHROPIC_DEFAULT_SONNET_MODEL',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL',
  'CLAUDE_CODE_AUTO_COMPACT_WINDOW',
  'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC',
  'CLAUDE_CODE_EFFORT_LEVEL',
  'CLAUDE_CODE_NO_FLICKER',
  'API_TIMEOUT_MS',
]);

const THIRD_PARTY_RUNTIME_DEFAULTS = {
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  CLAUDE_CODE_EFFORT_LEVEL: 'max',
  CLAUDE_CODE_NO_FLICKER: '1',
  API_TIMEOUT_MS: '3000000',
} as const;

function isOneMillionContextModel(model: string): boolean {
  return /\[1m\]$/i.test(model.trim());
}
const DANGEROUS_ENV_VARS = new Set([
  // Code execution / preload attacks
  'LD_PRELOAD',
  'LD_LIBRARY_PATH',
  'LD_AUDIT',
  'DYLD_INSERT_LIBRARIES',
  'DYLD_LIBRARY_PATH',
  'DYLD_FRAMEWORK_PATH',
  'NODE_OPTIONS',
  'JAVA_TOOL_OPTIONS',
  'PERL5OPT',
  // Path manipulation
  'PATH',
  'PYTHONPATH',
  'RUBYLIB',
  'PERL5LIB',
  'GIT_EXEC_PATH',
  'CDPATH',
  // Shell behavior
  'BASH_ENV',
  'ENV',
  'PROMPT_COMMAND',
  'ZDOTDIR',
  // Editor / terminal (可被利用执行命令)
  'EDITOR',
  'VISUAL',
  'PAGER',
  // SSH / Git（防止凭据泄露或命令注入）
  'SSH_AUTH_SOCK',
  'SSH_AGENT_PID',
  'GIT_SSH',
  'GIT_SSH_COMMAND',
  'GIT_ASKPASS',
  // Sensitive directories
  'HOME',
  'TMPDIR',
  'TEMP',
  'TMP',
  // HappyClaw 内部路径映射
  'HAPPYCLAW_WORKSPACE_GROUP',
  // Legacy internal names remain blocked for rollback/old-runner safety even
  // though the current runtime no longer reads or mounts these paths.
  'HAPPYCLAW_WORKSPACE_GLOBAL',
  'HAPPYCLAW_WORKSPACE_MEMORY',
  'HAPPYCLAW_WORKSPACE_IPC',
  'CLAUDE_CONFIG_DIR',
]);

function isDangerousEnvKey(key: string): boolean {
  return (
    DANGEROUS_ENV_VARS.has(key) ||
    key.startsWith('HAPPYCLAW_SESSION_') ||
    key.startsWith('HAPPYCLAW_INTERNAL_') ||
    key === 'HAPPYCLAW_HOST_IDENTITY_MODE' ||
    key === 'HAPPYCLAW_HOST_UID' ||
    key === 'HAPPYCLAW_HOST_GID' ||
    key === 'HAPPYCLAW_PASSWD_FILE' ||
    key === 'HAPPYCLAW_RECONCILE_SESSION_PERMISSIONS' ||
    key === 'HAPPYCLAW_MOUNT_PREPARE_MODE' ||
    key === 'HAPPYCLAW_RUNTIME_USER'
  );
}
const MAX_CUSTOM_ENV_ENTRIES = 50;
const MAX_THIRD_PARTY_PROFILES = 20;

// Fallback scopes for .credentials.json when stored credentials lack scopes.
// Differs from OAUTH_SCOPES in routes/config.ts (the authorize-flow request):
// authorize requests org:create_api_key; credential files need user:sessions:claude_code.
const DEFAULT_CREDENTIAL_SCOPES = [
  'user:inference',
  'user:profile',
  'user:sessions:claude_code',
];

export interface ClaudeOAuthCredentials {
  accessToken: string;
  refreshToken: string;
  expiresAt: number; // Unix timestamp (ms)
  scopes: string[];
  subscriptionType?: string; // e.g. 'max', 'pro' — written to .credentials.json if present
}

export interface OAuthUsageBucket {
  /** Percentage reported by the OAuth usage endpoint, in the 0..100 unit. */
  utilization: number | null;
  resets_at: string | null;
}

export interface OAuthModelUsageBucket extends OAuthUsageBucket {
  /** Server-supplied label. Do not infer model buckets from fixed field names. */
  display_name: string;
}

export interface OAuthExtraUsage {
  is_enabled: boolean;
  monthly_limit: number | null;
  used_credits: number | null;
  /** Percentage reported by the OAuth usage endpoint, in the 0..100 unit. */
  utilization: number | null;
  currency: string | null;
}

export interface OAuthUsageResponse {
  five_hour: OAuthUsageBucket | null;
  seven_day: OAuthUsageBucket | null;
  seven_day_oauth_apps: OAuthUsageBucket | null;
  seven_day_opus: OAuthUsageBucket | null;
  seven_day_sonnet: OAuthUsageBucket | null;
  model_scoped: OAuthModelUsageBucket[];
  extra_usage: OAuthExtraUsage | null;
}

export interface CachedOAuthUsage {
  data: OAuthUsageResponse;
  fetchedAt: number; // Unix timestamp ms
  error?: string;
  /** Latest bounded SDK rate_limit_event snapshot for this provider. */
  observation?:
    | import('./provider-quota-observation.js').ProviderQuotaSnapshot
    | null;
}

export interface ClaudeProviderConfig {
  anthropicBaseUrl: string;
  anthropicAuthToken: string;
  anthropicApiKey: string;
  claudeCodeOauthToken: string;
  claudeOAuthCredentials: ClaudeOAuthCredentials | null;
  anthropicModel: string;
  updatedAt: string | null;
}

export interface ClaudeProviderPublicConfig {
  anthropicBaseUrl: string;
  anthropicModel: string;
  updatedAt: string | null;
  hasAnthropicAuthToken: boolean;
  hasAnthropicApiKey: boolean;
  hasClaudeCodeOauthToken: boolean;
  anthropicAuthTokenMasked: string | null;
  anthropicApiKeyMasked: string | null;
  claudeCodeOauthTokenMasked: string | null;
  hasClaudeOAuthCredentials: boolean;
  claudeOAuthCredentialsExpiresAt: number | null;
  claudeOAuthCredentialsAccessTokenMasked: string | null;
}

export interface ClaudeThirdPartyProfile {
  id: string;
  name: string;
  anthropicBaseUrl: string;
  anthropicAuthToken: string;
  anthropicModel: string;
  updatedAt: string | null;
  customEnv: Record<string, string>;
}

export interface FeishuProviderConfig {
  appId: string;
  appSecret: string;
  enabled?: boolean;
  updatedAt: string | null;
}

export type FeishuConfigSource = 'runtime' | 'env' | 'none';

export interface FeishuProviderPublicConfig {
  appId: string;
  hasAppSecret: boolean;
  appSecretMasked: string | null;
  enabled: boolean;
  updatedAt: string | null;
  source: FeishuConfigSource;
}

export interface TelegramProviderConfig {
  botToken: string;
  proxyUrl?: string;
  enabled?: boolean;
  updatedAt: string | null;
}

export type TelegramConfigSource = 'runtime' | 'env' | 'none';

export interface TelegramProviderPublicConfig {
  hasBotToken: boolean;
  botTokenMasked: string | null;
  proxyUrl: string;
  enabled: boolean;
  updatedAt: string | null;
  source: TelegramConfigSource;
}

interface SecretPayload {
  anthropicAuthToken: string;
  anthropicApiKey: string;
  claudeCodeOauthToken: string;
  claudeOAuthCredentials?: ClaudeOAuthCredentials | null;
}

interface EncryptedSecrets {
  iv: string;
  tag: string;
  data: string;
}

interface FeishuSecretPayload {
  appSecret: string;
}

interface TelegramSecretPayload {
  botToken: string;
}

interface StoredFeishuProviderConfigV1 {
  version: 1;
  appId: string;
  enabled?: boolean;
  updatedAt: string;
  ownerOpenId?: string;
  autoIsolateContext?: boolean;
  secret: EncryptedSecrets;
}

interface StoredTelegramProviderConfigV1 {
  version: 1;
  proxyUrl?: string;
  enabled?: boolean;
  updatedAt: string;
  secret: EncryptedSecrets;
}

interface StoredClaudeProviderConfigV2 {
  version: 2;
  anthropicBaseUrl: string;
  updatedAt: string;
  secrets: EncryptedSecrets;
}

interface StoredClaudeThirdPartyProfileV1 {
  id: string;
  name: string;
  anthropicBaseUrl: string;
  anthropicModel: string;
  updatedAt: string;
  secrets: EncryptedSecrets;
  customEnv?: Record<string, string>;
}

interface StoredClaudeProviderConfigV3 {
  version: 3;
  activeProfileId: string;
  profiles: StoredClaudeThirdPartyProfileV1[];
  official: {
    updatedAt: string;
    secrets: EncryptedSecrets;
    customEnv?: Record<string, string>;
  };
}

interface StoredClaudeProviderConfigLegacy {
  anthropicBaseUrl?: string;
  anthropicAuthToken?: string;
  anthropicApiKey?: string;
  claudeCodeOauthToken?: string;
  updatedAt?: string;
}

interface ClaudeStoredStateV3Resolved {
  activeProfileId: string;
  profiles: StoredClaudeThirdPartyProfileV1[];
  officialSecrets: SecretPayload;
  officialUpdatedAt: string | null;
  officialCustomEnv: Record<string, string>;
}

// ─── V5 模型配置（每项都是一套完整 Provider 运行环境）──────────

export interface BalancingConfig {
  strategy: 'round-robin' | 'weighted-round-robin' | 'failover';
  unhealthyThreshold: number;
  recoveryIntervalMs: number;
}

const DEFAULT_BALANCING_CONFIG: BalancingConfig = {
  strategy: 'round-robin',
  unhealthyThreshold: 3,
  recoveryIntervalMs: 300_000,
};

/** V4 磁盘格式 — 每个供应商的 secrets 独立加密 */
interface StoredProviderV4 {
  id: string;
  name: string;
  type: 'official' | 'third_party';
  enabled: boolean;
  weight: number;
  anthropicBaseUrl: string;
  anthropicModel: string;
  secrets: EncryptedSecrets;
  customEnv?: Record<string, string>;
  updatedAt: string;
}

interface StoredClaudeProviderConfigV4 {
  version: 4;
  providers: StoredProviderV4[];
  balancing: BalancingConfig;
  updatedAt: string;
}

interface StoredClaudeProviderConfigV5 {
  version: 5;
  providers: StoredProviderV4[];
  /** Legacy V5 field. Read only so older files can be normalized in place. */
  defaultProviderId?: string | null;
  balancing: BalancingConfig;
  updatedAt: string;
}

/** 解密后的统一供应商运行时结构 */
export interface UnifiedProvider {
  id: string;
  name: string;
  type: 'official' | 'third_party';
  enabled: boolean;
  weight: number;
  anthropicBaseUrl: string;
  anthropicAuthToken: string;
  anthropicModel: string;
  anthropicApiKey: string;
  claudeCodeOauthToken: string;
  claudeOAuthCredentials: ClaudeOAuthCredentials | null;
  customEnv: Record<string, string>;
  updatedAt: string;
}

/** UnifiedProvider 的公开（脱敏）版本 */
export interface UnifiedProviderPublic {
  id: string;
  name: string;
  type: 'official' | 'third_party';
  enabled: boolean;
  weight: number;
  anthropicBaseUrl: string;
  anthropicModel: string;
  hasAnthropicAuthToken: boolean;
  anthropicAuthTokenMasked: string | null;
  hasAnthropicApiKey: boolean;
  anthropicApiKeyMasked: string | null;
  hasClaudeCodeOauthToken: boolean;
  claudeCodeOauthTokenMasked: string | null;
  hasClaudeOAuthCredentials: boolean;
  claudeOAuthCredentialsExpiresAt: number | null;
  claudeOAuthCredentialsAccessTokenMasked: string | null;
  customEnv: Record<string, string>;
  updatedAt: string;
}

const MAX_PROVIDERS = 20;
const providerPoolConfigFile = (): string => path.join(configDir(), 'provider-pool.json');

interface ClaudeConfigAuditEntry {
  timestamp: string;
  actor: string;
  action: string;
  changedFields: string[];
  metadata?: Record<string, unknown>;
}

function normalizeSecret(input: unknown, fieldName: string): string {
  if (typeof input !== 'string') {
    throw new Error(`Invalid field: ${fieldName}`);
  }
  // eslint-disable-next-line no-control-regex
  const ascii = input.replace(/[^\x00-\x7F]/g, '').trim();
  // An ANTHROPIC_AUTH_TOKEN may intentionally be an Authorization header value
  // ("Bearer <token>"); collapse internal whitespace to a single space so the
  // prefix survives. Every other secret — API keys, OAuth tokens, and bare
  // auth tokens — stays compact so an accidental pasted space can't break auth.
  const value =
    fieldName === 'anthropicAuthToken' && /^Bearer\s/i.test(ascii)
      ? ascii.replace(/\s+/g, ' ')
      : ascii.replace(/\s+/g, '');
  if (value.length > MAX_FIELD_LENGTH) {
    throw new Error(`Field too long: ${fieldName}`);
  }
  return value;
}

function normalizeBaseUrl(input: unknown): string {
  if (typeof input !== 'string') {
    throw new Error('Invalid field: anthropicBaseUrl');
  }
  const value = input.trim();
  if (!value) return '';
  if (value.length > MAX_FIELD_LENGTH) {
    throw new Error('Field too long: anthropicBaseUrl');
  }

  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error('Invalid field: anthropicBaseUrl');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Invalid field: anthropicBaseUrl');
  }
  return value;
}

function normalizeModel(input: unknown): string {
  if (typeof input !== 'string') {
    throw new Error('Invalid field: anthropicModel');
  }
  const value = input.trim();
  if (!value) return '';
  if (value.length > 128) {
    throw new Error('Field too long: anthropicModel');
  }
  return value;
}

function normalizeFeishuAppId(input: unknown): string {
  if (typeof input !== 'string') {
    throw new Error('Invalid field: appId');
  }
  const value = input.trim();
  if (!value) return '';
  if (value.length > MAX_FIELD_LENGTH) {
    throw new Error('Field too long: appId');
  }
  return value;
}

function normalizeTelegramProxyUrl(input: unknown): string {
  if (input === undefined || input === null) return '';
  if (typeof input !== 'string') {
    throw new Error('Invalid field: proxyUrl');
  }
  const value = input.trim();
  if (!value) return '';
  if (value.length > MAX_FIELD_LENGTH) {
    throw new Error('Field too long: proxyUrl');
  }

  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error('Invalid field: proxyUrl');
  }
  const protocol = parsed.protocol.toLowerCase();
  if (!['http:', 'https:', 'socks:', 'socks5:'].includes(protocol)) {
    throw new Error('Invalid field: proxyUrl');
  }
  return value;
}

function normalizeProfileName(input: unknown): string {
  if (typeof input !== 'string') {
    throw new Error('Invalid field: name');
  }
  const value = input.trim();
  if (!value) {
    throw new Error('Invalid field: name');
  }
  if (value.length > 64) {
    throw new Error('Field too long: name');
  }
  return value;
}

function normalizeProfileId(input: unknown): string {
  if (typeof input !== 'string') {
    throw new Error('Invalid field: id');
  }
  const value = input.trim();
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(value)) {
    throw new Error('Invalid field: id');
  }
  return value;
}

function sanitizeCustomEnvMap(
  input: Record<string, string>,
  options?: { skipReservedClaudeKeys?: boolean },
): Record<string, string> {
  const entries = Object.entries(input);
  if (entries.length > MAX_CUSTOM_ENV_ENTRIES) {
    throw new Error(
      `customEnv must have at most ${MAX_CUSTOM_ENV_ENTRIES} entries`,
    );
  }

  const out: Record<string, string> = {};
  for (const [key, rawValue] of entries) {
    if (!ENV_KEY_RE.test(key)) {
      throw new Error(`Invalid env key: ${key}`);
    }
    if (options?.skipReservedClaudeKeys && RESERVED_CLAUDE_ENV_KEYS.has(key)) {
      continue;
    }
    if (isDangerousEnvKey(key)) continue;
    out[key] = sanitizeCustomEnvValue(
      key,
      typeof rawValue === 'string' ? rawValue : String(rawValue),
    );
  }
  return out;
}

function normalizeConfig(
  input: Omit<ClaudeProviderConfig, 'updatedAt'>,
): Omit<ClaudeProviderConfig, 'updatedAt'> {
  return {
    anthropicBaseUrl: normalizeBaseUrl(input.anthropicBaseUrl),
    anthropicAuthToken: normalizeSecret(
      input.anthropicAuthToken,
      'anthropicAuthToken',
    ),
    anthropicApiKey: normalizeSecret(input.anthropicApiKey, 'anthropicApiKey'),
    claudeCodeOauthToken: normalizeSecret(
      input.claudeCodeOauthToken,
      'claudeCodeOauthToken',
    ),
    claudeOAuthCredentials: input.claudeOAuthCredentials ?? null,
    anthropicModel: normalizeModel(input.anthropicModel),
  };
}

function buildConfig(
  input: Omit<ClaudeProviderConfig, 'updatedAt'>,
  updatedAt: string | null,
): ClaudeProviderConfig {
  return {
    ...normalizeConfig(input),
    updatedAt,
  };
}

function getOrCreateEncryptionKey(): Buffer {
  fs.mkdirSync(configDir(), { recursive: true });

  if (fs.existsSync(claudeProviderKeyFile())) {
    const raw = fs.readFileSync(claudeProviderKeyFile(), 'utf-8').trim();
    const key = Buffer.from(raw, 'hex');
    if (key.length === 32) return key;
    throw new Error('Invalid encryption key file');
  }

  const key = crypto.randomBytes(32);
  fs.writeFileSync(claudeProviderKeyFile(), key.toString('hex') + '\n', {
    encoding: 'utf-8',
    mode: 0o600,
  });
  return key;
}

function encryptSecrets(payload: SecretPayload): EncryptedSecrets {
  const key = getOrCreateEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);

  const plaintext = Buffer.from(JSON.stringify(payload), 'utf-8');
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();

  return {
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    data: encrypted.toString('base64'),
  };
}

function decryptSecrets(secrets: EncryptedSecrets): SecretPayload {
  const key = getOrCreateEncryptionKey();
  const iv = Buffer.from(secrets.iv, 'base64');
  const tag = Buffer.from(secrets.tag, 'base64');
  const encrypted = Buffer.from(secrets.data, 'base64');

  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);

  const decrypted = Buffer.concat([
    decipher.update(encrypted),
    decipher.final(),
  ]).toString('utf-8');

  const parsed = JSON.parse(decrypted) as Record<string, unknown>;
  const result: SecretPayload = {
    anthropicAuthToken: normalizeSecret(
      parsed.anthropicAuthToken ?? '',
      'anthropicAuthToken',
    ),
    anthropicApiKey: normalizeSecret(
      parsed.anthropicApiKey ?? '',
      'anthropicApiKey',
    ),
    claudeCodeOauthToken: normalizeSecret(
      parsed.claudeCodeOauthToken ?? '',
      'claudeCodeOauthToken',
    ),
  };
  // Restore OAuth credentials if present
  if (
    parsed.claudeOAuthCredentials &&
    typeof parsed.claudeOAuthCredentials === 'object'
  ) {
    const creds = parsed.claudeOAuthCredentials as Record<string, unknown>;
    if (
      typeof creds.accessToken === 'string' &&
      typeof creds.refreshToken === 'string'
    ) {
      result.claudeOAuthCredentials = {
        accessToken: creds.accessToken,
        refreshToken: creds.refreshToken,
        expiresAt: typeof creds.expiresAt === 'number' ? creds.expiresAt : 0,
        scopes: Array.isArray(creds.scopes) ? (creds.scopes as string[]) : [],
        ...(typeof creds.subscriptionType === 'string'
          ? { subscriptionType: creds.subscriptionType }
          : {}),
      };
    }
  }
  return result;
}

function encryptChannelSecret<T>(payload: T): EncryptedSecrets {
  const key = getOrCreateEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const plaintext = Buffer.from(JSON.stringify(payload), 'utf-8');
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    data: encrypted.toString('base64'),
  };
}

function decryptChannelSecret<T>(secrets: EncryptedSecrets): T {
  const key = getOrCreateEncryptionKey();
  const iv = Buffer.from(secrets.iv, 'base64');
  const tag = Buffer.from(secrets.tag, 'base64');
  const encrypted = Buffer.from(secrets.data, 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  const decrypted = Buffer.concat([
    decipher.update(encrypted),
    decipher.final(),
  ]).toString('utf-8');
  return JSON.parse(decrypted) as T;
}

function readLegacyConfig(
  raw: StoredClaudeProviderConfigLegacy,
): ClaudeProviderConfig {
  return buildConfig(
    {
      anthropicBaseUrl: raw.anthropicBaseUrl ?? '',
      anthropicAuthToken: raw.anthropicAuthToken ?? '',
      anthropicApiKey: raw.anthropicApiKey ?? '',
      claudeCodeOauthToken: raw.claudeCodeOauthToken ?? '',
      claudeOAuthCredentials: null,
      anthropicModel: process.env.ANTHROPIC_MODEL || '',
    },
    typeof raw.updatedAt === 'string' ? raw.updatedAt : null,
  );
}

function toStoredProfile(
  profile: ClaudeThirdPartyProfile,
): StoredClaudeThirdPartyProfileV1 {
  const sanitizedEnv = sanitizeCustomEnvMap(profile.customEnv || {}, {
    skipReservedClaudeKeys: true,
  });
  return {
    id: normalizeProfileId(profile.id),
    name: normalizeProfileName(profile.name),
    anthropicBaseUrl: normalizeBaseUrl(profile.anthropicBaseUrl),
    anthropicModel: normalizeModel(profile.anthropicModel),
    updatedAt: profile.updatedAt || new Date().toISOString(),
    secrets: encryptSecrets({
      anthropicAuthToken: normalizeSecret(
        profile.anthropicAuthToken,
        'anthropicAuthToken',
      ),
      anthropicApiKey: '',
      claudeCodeOauthToken: '',
      claudeOAuthCredentials: null,
    }),
    ...(Object.keys(sanitizedEnv).length > 0
      ? { customEnv: sanitizedEnv }
      : {}),
  };
}

function fromStoredProfile(
  stored: StoredClaudeThirdPartyProfileV1,
): ClaudeThirdPartyProfile {
  const secrets = decryptSecrets(stored.secrets);
  return {
    id: normalizeProfileId(stored.id),
    name: normalizeProfileName(stored.name),
    anthropicBaseUrl: normalizeBaseUrl(stored.anthropicBaseUrl),
    anthropicAuthToken: secrets.anthropicAuthToken,
    anthropicModel: normalizeModel(
      stored.anthropicModel ?? (stored as any).happyclawModel ?? '',
    ),
    updatedAt: stored.updatedAt || null,
    customEnv: sanitizeCustomEnvMap(stored.customEnv || {}, {
      skipReservedClaudeKeys: true,
    }),
  };
}

function makeDefaultThirdPartyProfile(
  config: ClaudeProviderConfig,
): ClaudeThirdPartyProfile {
  return {
    id: DEFAULT_THIRD_PARTY_PROFILE_ID,
    name: DEFAULT_THIRD_PARTY_PROFILE_NAME,
    anthropicBaseUrl: config.anthropicBaseUrl,
    anthropicAuthToken: config.anthropicAuthToken,
    anthropicModel: normalizeModel(
      config.anthropicModel || process.env.ANTHROPIC_MODEL || '',
    ),
    updatedAt: config.updatedAt || new Date().toISOString(),
    customEnv: {},
  };
}

function normalizeOfficialSecrets(input: SecretPayload): SecretPayload {
  return {
    anthropicAuthToken: '',
    anthropicApiKey: normalizeSecret(
      input.anthropicApiKey ?? '',
      'anthropicApiKey',
    ),
    claudeCodeOauthToken: normalizeSecret(
      input.claudeCodeOauthToken ?? '',
      'claudeCodeOauthToken',
    ),
    claudeOAuthCredentials: input.claudeOAuthCredentials ?? null,
  };
}

function isOfficialClaudeMode(activeProfileId: string): boolean {
  return activeProfileId === OFFICIAL_CLAUDE_PROFILE_ID;
}

function normalizeStoredState(
  state: ClaudeStoredStateV3Resolved,
): ClaudeStoredStateV3Resolved {
  const normalizedProfiles = state.profiles
    .map((item) => fromStoredProfile(item))
    .slice(0, MAX_THIRD_PARTY_PROFILES)
    .map((profile) => toStoredProfile(profile));

  const officialSecrets = normalizeOfficialSecrets(state.officialSecrets);
  const officialMode = isOfficialClaudeMode(state.activeProfileId);
  let officialCustomEnv = sanitizeCustomEnvMap(state.officialCustomEnv || {}, {
    skipReservedClaudeKeys: true,
  });

  // Lazy migration: if all profiles have empty customEnv, migrate from legacy global file
  const allEmpty =
    Object.keys(officialCustomEnv).length === 0 &&
    normalizedProfiles.every(
      (p) => !p.customEnv || Object.keys(p.customEnv).length === 0,
    );
  if (allEmpty) {
    try {
      if (fs.existsSync(claudeCustomEnvFile())) {
        const parsed = JSON.parse(
          fs.readFileSync(claudeCustomEnvFile(), 'utf-8'),
        ) as { customEnv?: Record<string, string> };
        const legacyEnv = sanitizeCustomEnvMap(parsed.customEnv || {}, {
          skipReservedClaudeKeys: true,
        });
        if (Object.keys(legacyEnv).length > 0) {
          if (officialMode) {
            officialCustomEnv = legacyEnv;
          } else {
            // Assign to the active profile
            const activeIdx = normalizedProfiles.findIndex(
              (p) => p.id === state.activeProfileId,
            );
            if (activeIdx >= 0) {
              normalizedProfiles[activeIdx] = {
                ...normalizedProfiles[activeIdx],
                customEnv: legacyEnv,
              };
            }
          }
          logger.info('Migrated legacy global customEnv to active profile');
        }
      }
    } catch (err) {
      logger.warn({ err }, 'Failed to migrate legacy global customEnv');
    }
  }

  if (normalizedProfiles.length === 0) {
    if (officialMode) {
      return {
        activeProfileId: OFFICIAL_CLAUDE_PROFILE_ID,
        profiles: [],
        officialSecrets,
        officialUpdatedAt: state.officialUpdatedAt,
        officialCustomEnv,
      };
    }

    const defaultProfile = toStoredProfile(
      makeDefaultThirdPartyProfile({
        anthropicBaseUrl: '',
        anthropicAuthToken: '',
        anthropicApiKey: '',
        claudeCodeOauthToken: '',
        claudeOAuthCredentials: null,
        anthropicModel: process.env.ANTHROPIC_MODEL || '',
        updatedAt: null,
      }),
    );
    return {
      activeProfileId: defaultProfile.id,
      profiles: [defaultProfile],
      officialSecrets,
      officialUpdatedAt: state.officialUpdatedAt,
      officialCustomEnv,
    };
  }

  const hasActive = normalizedProfiles.some(
    (item) => item.id === state.activeProfileId,
  );
  const activeProfileId = officialMode
    ? OFFICIAL_CLAUDE_PROFILE_ID
    : hasActive
      ? state.activeProfileId
      : normalizedProfiles[0].id;

  return {
    activeProfileId,
    profiles: normalizedProfiles,
    officialSecrets,
    officialUpdatedAt: state.officialUpdatedAt,
    officialCustomEnv,
  };
}

function readStoredState(): ClaudeStoredStateV3Resolved | null {
  if (!fs.existsSync(claudeProviderConfigFile())) return null;
  try {
    const content = fs.readFileSync(claudeProviderConfigFile(), 'utf-8');
    const parsed = JSON.parse(content) as Record<string, unknown>;

    if (parsed.version === 3) {
      const v3 = parsed as unknown as StoredClaudeProviderConfigV3;
      const profiles = Array.isArray(v3.profiles) ? v3.profiles : [];
      const officialSecrets = v3.official
        ? decryptSecrets(v3.official.secrets)
        : {
            anthropicAuthToken: '',
            anthropicApiKey: '',
            claudeCodeOauthToken: '',
            claudeOAuthCredentials: null,
          };
      return normalizeStoredState({
        activeProfileId:
          typeof v3.activeProfileId === 'string'
            ? isOfficialClaudeMode(v3.activeProfileId)
              ? OFFICIAL_CLAUDE_PROFILE_ID
              : normalizeProfileId(v3.activeProfileId)
            : DEFAULT_THIRD_PARTY_PROFILE_ID,
        profiles: profiles as StoredClaudeThirdPartyProfileV1[],
        officialSecrets,
        officialUpdatedAt: v3.official?.updatedAt || null,
        officialCustomEnv: v3.official?.customEnv || {},
      });
    }

    if (parsed.version === 2) {
      const v2 = parsed as unknown as StoredClaudeProviderConfigV2;
      const secrets = decryptSecrets(v2.secrets);
      const legacyConfig = buildConfig(
        {
          anthropicBaseUrl: v2.anthropicBaseUrl,
          anthropicAuthToken: secrets.anthropicAuthToken,
          anthropicApiKey: secrets.anthropicApiKey,
          claudeCodeOauthToken: secrets.claudeCodeOauthToken,
          claudeOAuthCredentials: secrets.claudeOAuthCredentials ?? null,
          anthropicModel: process.env.ANTHROPIC_MODEL || '',
        },
        v2.updatedAt || null,
      );
      const profile = toStoredProfile(
        makeDefaultThirdPartyProfile(legacyConfig),
      );
      return normalizeStoredState({
        activeProfileId: profile.id,
        profiles: [profile],
        officialSecrets: {
          anthropicAuthToken: '',
          anthropicApiKey: legacyConfig.anthropicApiKey,
          claudeCodeOauthToken: legacyConfig.claudeCodeOauthToken,
          claudeOAuthCredentials: legacyConfig.claudeOAuthCredentials,
        },
        officialUpdatedAt: legacyConfig.updatedAt,
        officialCustomEnv: {},
      });
    }

    const legacy = readLegacyConfig(parsed as StoredClaudeProviderConfigLegacy);
    const profile = toStoredProfile(makeDefaultThirdPartyProfile(legacy));
    return normalizeStoredState({
      activeProfileId: profile.id,
      profiles: [profile],
      officialSecrets: {
        anthropicAuthToken: '',
        anthropicApiKey: legacy.anthropicApiKey,
        claudeCodeOauthToken: legacy.claudeCodeOauthToken,
        claudeOAuthCredentials: legacy.claudeOAuthCredentials,
      },
      officialUpdatedAt: legacy.updatedAt,
      officialCustomEnv: {},
    });
  } catch (err) {
    logger.error(
      { err, file: claudeProviderConfigFile() },
      'Failed to read Claude provider config, falling back to defaults',
    );
    return null;
  }
}

// ─── V5 模型配置 Read / Write / CRUD ───────────────────────────

function toStoredProviderV4(provider: UnifiedProvider): StoredProviderV4 {
  const secrets: SecretPayload = {
    anthropicAuthToken: provider.anthropicAuthToken || '',
    anthropicApiKey: provider.anthropicApiKey || '',
    claudeCodeOauthToken: provider.claudeCodeOauthToken || '',
    claudeOAuthCredentials: provider.claudeOAuthCredentials ?? null,
  };
  const sanitizedEnv = sanitizeCustomEnvMap(provider.customEnv || {}, {
    skipReservedClaudeKeys: true,
  });
  return {
    id: provider.id,
    name: provider.name,
    type: provider.type,
    enabled: provider.enabled,
    weight: Math.max(1, Math.min(100, provider.weight || 1)),
    anthropicBaseUrl: provider.anthropicBaseUrl || '',
    anthropicModel: provider.anthropicModel || '',
    secrets: encryptSecrets(secrets),
    ...(Object.keys(sanitizedEnv).length > 0
      ? { customEnv: sanitizedEnv }
      : {}),
    updatedAt: provider.updatedAt || new Date().toISOString(),
  };
}

function fromStoredProviderV4(stored: StoredProviderV4): UnifiedProvider {
  const secrets = decryptSecrets(stored.secrets);
  return {
    id: stored.id,
    name: stored.name,
    type: stored.type,
    enabled: stored.enabled,
    weight: Math.max(1, Math.min(100, stored.weight || 1)),
    anthropicBaseUrl: stored.anthropicBaseUrl || '',
    anthropicAuthToken: secrets.anthropicAuthToken || '',
    anthropicModel: stored.anthropicModel || '',
    anthropicApiKey: secrets.anthropicApiKey || '',
    claudeCodeOauthToken: secrets.claudeCodeOauthToken || '',
    claudeOAuthCredentials: secrets.claudeOAuthCredentials ?? null,
    customEnv: sanitizeCustomEnvMap(stored.customEnv || {}, {
      skipReservedClaudeKeys: true,
    }),
    updatedAt: stored.updatedAt || '',
  };
}

/** Migrate V3 stored state to V4 unified provider list */
function migrateV3toV4(v3: ClaudeStoredStateV3Resolved): {
  providers: UnifiedProvider[];
  balancing: BalancingConfig;
} {
  const providers: UnifiedProvider[] = [];
  const now = new Date().toISOString();

  // 1. Official credentials → official provider (if any secret present)
  const hasOfficial =
    !!v3.officialSecrets.anthropicApiKey ||
    !!v3.officialSecrets.claudeCodeOauthToken ||
    !!v3.officialSecrets.claudeOAuthCredentials;
  if (hasOfficial) {
    providers.push({
      id: OFFICIAL_CLAUDE_PROFILE_ID,
      name: '官方 Claude',
      type: 'official',
      enabled: isOfficialClaudeMode(v3.activeProfileId),
      weight: 1,
      anthropicBaseUrl: '',
      anthropicAuthToken: '',
      anthropicModel: '',
      anthropicApiKey: v3.officialSecrets.anthropicApiKey,
      claudeCodeOauthToken: v3.officialSecrets.claudeCodeOauthToken,
      claudeOAuthCredentials: v3.officialSecrets.claudeOAuthCredentials ?? null,
      customEnv: v3.officialCustomEnv || {},
      updatedAt: v3.officialUpdatedAt || now,
    });
  }

  // 2. Each third-party profile → third_party provider
  for (const stored of v3.profiles) {
    const profile = fromStoredProfile(stored);
    providers.push({
      id: profile.id,
      name: profile.name,
      type: 'third_party',
      enabled: profile.id === v3.activeProfileId,
      weight: 1,
      anthropicBaseUrl: profile.anthropicBaseUrl,
      anthropicAuthToken: profile.anthropicAuthToken,
      anthropicModel: profile.anthropicModel,
      anthropicApiKey: '',
      claudeCodeOauthToken: '',
      claudeOAuthCredentials: null,
      customEnv: profile.customEnv || {},
      updatedAt: profile.updatedAt || now,
    });
  }

  // 3. If provider-pool.json exists with mode=pool, use its members' enabled/weight
  let balancing: BalancingConfig = { ...DEFAULT_BALANCING_CONFIG };
  try {
    if (fs.existsSync(providerPoolConfigFile())) {
      const poolContent = fs.readFileSync(providerPoolConfigFile(), 'utf-8');
      const pool = JSON.parse(poolContent) as Record<string, unknown>;
      if (pool.version === 1 && pool.mode === 'pool') {
        const members = pool.members as Array<{
          profileId: string;
          weight: number;
          enabled: boolean;
        }>;
        if (Array.isArray(members)) {
          for (const member of members) {
            const p = providers.find((pv) => pv.id === member.profileId);
            if (p) {
              p.enabled = member.enabled;
              p.weight = Math.max(1, Math.min(100, member.weight || 1));
            }
          }
        }
        // Migrate strategy and thresholds
        if (
          typeof pool.strategy === 'string' &&
          ['round-robin', 'weighted-round-robin', 'failover'].includes(
            pool.strategy,
          )
        ) {
          balancing.strategy = pool.strategy as BalancingConfig['strategy'];
        }
        if (typeof pool.unhealthyThreshold === 'number') {
          balancing.unhealthyThreshold = pool.unhealthyThreshold;
        }
        if (typeof pool.recoveryIntervalMs === 'number') {
          balancing.recoveryIntervalMs = pool.recoveryIntervalMs;
        }
      }
    }
  } catch (err) {
    logger.warn({ err }, 'Failed to read provider-pool.json during migration');
  }

  // 4. Ensure at least one provider is enabled
  if (providers.length > 0 && !providers.some((p) => p.enabled)) {
    providers[0].enabled = true;
  }

  return { providers, balancing };
}

/** Read V5 config, with automatic V3/V4 migration. */
function readStoredStateV4(): {
  providers: UnifiedProvider[];
  balancing: BalancingConfig;
} | null {
  if (!fs.existsSync(claudeProviderConfigFile())) return null;
  try {
    const content = fs.readFileSync(claudeProviderConfigFile(), 'utf-8');
    const parsed = JSON.parse(content) as Record<string, unknown>;

    if (parsed.version === 5) {
      const v5 = parsed as unknown as StoredClaudeProviderConfigV5;
      const providers = v5.providers.map(fromStoredProviderV4);
      const state = {
        providers,
        balancing: {
          strategy: v5.balancing?.strategy || DEFAULT_BALANCING_CONFIG.strategy,
          unhealthyThreshold:
            v5.balancing?.unhealthyThreshold ??
            DEFAULT_BALANCING_CONFIG.unhealthyThreshold,
          recoveryIntervalMs:
            v5.balancing?.recoveryIntervalMs ??
            DEFAULT_BALANCING_CONFIG.recoveryIntervalMs,
        },
      };
      if (Object.hasOwn(v5, 'defaultProviderId')) {
        writeStoredStateV4(state.providers, state.balancing);
        logger.info(
          'Removed legacy default model pointer from Claude model configuration',
        );
      }
      return state;
    }

    if (parsed.version === 4) {
      const v4 = parsed as unknown as StoredClaudeProviderConfigV4;
      const providers = v4.providers.map(fromStoredProviderV4);
      const migrated = {
        providers,
        balancing: {
          strategy: v4.balancing?.strategy || DEFAULT_BALANCING_CONFIG.strategy,
          unhealthyThreshold:
            v4.balancing?.unhealthyThreshold ??
            DEFAULT_BALANCING_CONFIG.unhealthyThreshold,
          recoveryIntervalMs:
            v4.balancing?.recoveryIntervalMs ??
            DEFAULT_BALANCING_CONFIG.recoveryIntervalMs,
        },
      };
      writeStoredStateV4(migrated.providers, migrated.balancing);
      logger.info('Migrated Claude model configuration from V4 to V5');
      return migrated;
    }

    // V3 or older → read as V3, then migrate
    const v3 = readStoredState();
    if (!v3) return null;

    const migrated = migrateV3toV4(v3);

    // Auto-save as V5 on first read (lazy migration)
    writeStoredStateV4(migrated.providers, migrated.balancing);
    logger.info(
      { providerCount: migrated.providers.length },
      'Migrated Claude provider config from V3 to V5',
    );

    return migrated;
  } catch (err) {
    logger.error(
      { err, file: claudeProviderConfigFile() },
      'Failed to read Claude model configuration V5',
    );
    return null;
  }
}

function writeStoredStateV4(
  providers: UnifiedProvider[],
  balancing: BalancingConfig,
): void {
  const payload: StoredClaudeProviderConfigV5 = {
    version: 5,
    providers: providers.map(toStoredProviderV4),
    balancing,
    updatedAt: new Date().toISOString(),
  };

  fs.mkdirSync(configDir(), { recursive: true });
  writeSecretFile(claudeProviderConfigFile(), JSON.stringify(payload, null, 2) + '\n');
}

// ─── V5 公开 API ─────────────────────────────────────────────

export function getProviders(): UnifiedProvider[] {
  const state = readStoredStateV4();
  return state?.providers ?? [];
}

export function getEnabledProviders(): UnifiedProvider[] {
  return getProviders().filter((p) => p.enabled);
}

/**
 * 解析用于图片预处理的智谱原生视觉凭据。
 *
 * 在所有已配置的 provider（含 disabled）中找一个走智谱（bigmodel.cn）的，复用其已解密的 API Key
 * 调用原生 /api/paas/v4/chat/completions 端点描述图片。刻意不走 Anthropic 兼容端点
 * （open.bigmodel.cn/api/anthropic）：后者转换图片时会降质，导致视觉模型幻觉。
 *
 * 用于在 buildContainerEnvLines 里把 GLM_VISION_BASE_URL / GLM_VISION_API_KEY 注入
 * 容器，让 agent-runner 的 describe-image 模块能为非视觉主模型（如 DeepSeek）生成
 * 图片文字描述。无可用智谱 provider 时返回 null，调用方静默跳过。
 */
export function resolveGlmVisionCredentials(): {
  baseUrl: string;
  apiKey: string;
} | null {
  const zhipu = getProviders().find(
    (p) =>
      !!(p.anthropicApiKey || p.anthropicAuthToken) &&
      /bigmodel\.cn/i.test(p.anthropicBaseUrl),
  );
  const apiKey = zhipu?.anthropicApiKey || zhipu?.anthropicAuthToken;
  if (!apiKey) return null;
  // 确保baseUrl以/结尾，然后替换
  const baseUrl = zhipu.anthropicBaseUrl.endsWith('/')
    ? zhipu.anthropicBaseUrl
    : zhipu.anthropicBaseUrl + '/';
  return {
    baseUrl: baseUrl.replace('api/anthropic/', 'api/paas/v4/'),
    apiKey,
  };
}

export function getBalancingConfig(): BalancingConfig {
  const state = readStoredStateV4();
  return state?.balancing ?? { ...DEFAULT_BALANCING_CONFIG };
}

export function saveBalancingConfig(
  config: Partial<BalancingConfig>,
): BalancingConfig {
  const state = readStoredStateV4() || {
    providers: [],
    balancing: { ...DEFAULT_BALANCING_CONFIG },
  };
  const merged: BalancingConfig = {
    ...state.balancing,
    ...config,
  };
  writeStoredStateV4(state.providers, merged);
  return merged;
}

export function createProvider(input: {
  name: string;
  type: 'official' | 'third_party';
  anthropicBaseUrl?: string;
  anthropicAuthToken?: string;
  anthropicModel?: string;
  anthropicApiKey?: string;
  claudeCodeOauthToken?: string;
  claudeOAuthCredentials?: ClaudeOAuthCredentials | null;
  customEnv?: Record<string, string>;
  weight?: number;
  enabled?: boolean;
}): UnifiedProvider {
  const state = readStoredStateV4() || {
    providers: [],
    balancing: { ...DEFAULT_BALANCING_CONFIG },
  };

  if (state.providers.length >= MAX_PROVIDERS) {
    throw new Error(`最多只能创建 ${MAX_PROVIDERS} 个供应商`);
  }

  const now = new Date().toISOString();
  const provider: UnifiedProvider = {
    id: crypto.randomBytes(8).toString('hex'),
    name: normalizeProfileName(input.name),
    type: input.type,
    enabled: input.enabled ?? false,
    weight: Math.max(1, Math.min(100, input.weight ?? 1)),
    anthropicBaseUrl: input.anthropicBaseUrl
      ? normalizeBaseUrl(input.anthropicBaseUrl)
      : '',
    anthropicAuthToken: input.anthropicAuthToken
      ? normalizeSecret(input.anthropicAuthToken, 'anthropicAuthToken')
      : '',
    anthropicModel: input.anthropicModel
      ? normalizeModel(input.anthropicModel)
      : '',
    anthropicApiKey: input.anthropicApiKey
      ? normalizeSecret(input.anthropicApiKey, 'anthropicApiKey')
      : '',
    claudeCodeOauthToken: input.claudeCodeOauthToken
      ? normalizeSecret(input.claudeCodeOauthToken, 'claudeCodeOauthToken')
      : '',
    claudeOAuthCredentials: input.claudeOAuthCredentials ?? null,
    customEnv: sanitizeCustomEnvMap(input.customEnv || {}, {
      skipReservedClaudeKeys: true,
    }),
    updatedAt: now,
  };

  state.providers.push(provider);
  writeStoredStateV4(state.providers, state.balancing);
  return provider;
}

export function updateProvider(
  id: string,
  patch: {
    name?: string;
    anthropicBaseUrl?: string;
    anthropicModel?: string;
    customEnv?: Record<string, string>;
    weight?: number;
  },
): UnifiedProvider {
  const state = readStoredStateV4();
  if (!state) throw new Error('Claude 配置不存在');

  const idx = state.providers.findIndex((p) => p.id === id);
  if (idx < 0) throw new Error('未找到指定供应商');

  const current = state.providers[idx];
  const updated: UnifiedProvider = {
    ...current,
    ...(patch.name !== undefined
      ? { name: normalizeProfileName(patch.name) }
      : {}),
    ...(patch.anthropicBaseUrl !== undefined
      ? { anthropicBaseUrl: normalizeBaseUrl(patch.anthropicBaseUrl) }
      : {}),
    ...(patch.anthropicModel !== undefined
      ? { anthropicModel: normalizeModel(patch.anthropicModel) }
      : {}),
    ...(patch.customEnv !== undefined
      ? {
          customEnv: sanitizeCustomEnvMap(patch.customEnv, {
            skipReservedClaudeKeys: true,
          }),
        }
      : {}),
    ...(patch.weight !== undefined
      ? { weight: Math.max(1, Math.min(100, patch.weight)) }
      : {}),
    updatedAt: new Date().toISOString(),
  };

  state.providers[idx] = updated;
  writeStoredStateV4(state.providers, state.balancing);
  return updated;
}

export function updateProviderSecrets(
  id: string,
  secrets: {
    anthropicAuthToken?: string;
    clearAnthropicAuthToken?: boolean;
    anthropicApiKey?: string;
    clearAnthropicApiKey?: boolean;
    claudeCodeOauthToken?: string;
    clearClaudeCodeOauthToken?: boolean;
    claudeOAuthCredentials?: ClaudeOAuthCredentials;
    clearClaudeOAuthCredentials?: boolean;
  },
): UnifiedProvider {
  const state = readStoredStateV4();
  if (!state) throw new Error('Claude 配置不存在');

  const idx = state.providers.findIndex((p) => p.id === id);
  if (idx < 0) throw new Error('未找到指定供应商');

  const current = state.providers[idx];
  const updated = { ...current, updatedAt: new Date().toISOString() };

  if (typeof secrets.anthropicAuthToken === 'string') {
    updated.anthropicAuthToken = normalizeSecret(
      secrets.anthropicAuthToken,
      'anthropicAuthToken',
    );
  } else if (secrets.clearAnthropicAuthToken) {
    updated.anthropicAuthToken = '';
  }

  if (typeof secrets.anthropicApiKey === 'string') {
    updated.anthropicApiKey = normalizeSecret(
      secrets.anthropicApiKey,
      'anthropicApiKey',
    );
  } else if (secrets.clearAnthropicApiKey) {
    updated.anthropicApiKey = '';
  }

  if (typeof secrets.claudeCodeOauthToken === 'string') {
    updated.claudeCodeOauthToken = normalizeSecret(
      secrets.claudeCodeOauthToken,
      'claudeCodeOauthToken',
    );
  } else if (secrets.clearClaudeCodeOauthToken) {
    updated.claudeCodeOauthToken = '';
  }

  if (secrets.claudeOAuthCredentials) {
    updated.claudeOAuthCredentials = secrets.claudeOAuthCredentials;
    // When full OAuth creds set, clear legacy single token
    updated.claudeCodeOauthToken = '';
  } else if (secrets.clearClaudeOAuthCredentials) {
    updated.claudeOAuthCredentials = null;
  }

  state.providers[idx] = updated;
  writeStoredStateV4(state.providers, state.balancing);
  clearProviderQuotaObservation(id);
  return updated;
}

function oauthCredentialsSnapshot(credentials: ClaudeOAuthCredentials): string {
  return JSON.stringify({
    accessToken: credentials.accessToken,
    refreshToken: credentials.refreshToken,
    expiresAt: credentials.expiresAt,
    scopes: [...new Set(credentials.scopes)].sort(),
    ...(credentials.subscriptionType
      ? { subscriptionType: credentials.subscriptionType }
      : {}),
  });
}

/**
 * Persist an SDK-refreshed OAuth credential only if the provider still holds
 * the exact credential snapshot used to start reconciliation. The synchronous
 * read/modify/write is a compare-and-swap boundary inside the Node process, so
 * an admin update or another session refresh cannot be silently overwritten.
 */
export function updateProviderOAuthCredentialsIfCurrent(
  id: string,
  expected: ClaudeOAuthCredentials,
  refreshed: ClaudeOAuthCredentials,
): boolean {
  const state = readStoredStateV4();
  if (!state) throw new Error('Claude 配置不存在');
  const idx = state.providers.findIndex((provider) => provider.id === id);
  if (idx < 0) throw new Error('未找到指定供应商');

  const current = state.providers[idx];
  const currentOauth = buildClaudeAiOauthPayload(providerToConfig(current));
  if (
    !currentOauth ||
    oauthCredentialsSnapshot(currentOauth) !==
      oauthCredentialsSnapshot(expected)
  ) {
    return false;
  }

  state.providers[idx] = {
    ...current,
    claudeOAuthCredentials: {
      ...refreshed,
      scopes: [...new Set(refreshed.scopes)].sort(),
    },
    updatedAt: new Date().toISOString(),
  };
  writeStoredStateV4(state.providers, state.balancing);
  return true;
}

export function setProviderEnabled(
  id: string,
  enabled: boolean,
): UnifiedProvider {
  const state = readStoredStateV4();
  if (!state) throw new Error('Claude 配置不存在');

  const idx = state.providers.findIndex((p) => p.id === id);
  if (idx < 0) throw new Error('未找到指定供应商');

  const provider = state.providers[idx];
  if (provider.enabled === enabled) return provider;

  state.providers[idx] = {
    ...provider,
    enabled,
    updatedAt: new Date().toISOString(),
  };
  writeStoredStateV4(state.providers, state.balancing);
  return state.providers[idx];
}

export function deleteProvider(id: string): void {
  const state = readStoredStateV4();
  if (!state) throw new Error('Claude 配置不存在');

  const idx = state.providers.findIndex((p) => p.id === id);
  if (idx < 0) throw new Error('未找到指定供应商');

  state.providers.splice(idx, 1);
  writeStoredStateV4(state.providers, state.balancing);
  clearProviderQuotaObservation(id);
}

/** Convert a UnifiedProvider to the flat ClaudeProviderConfig used by container runner */
export function providerToConfig(
  provider: UnifiedProvider,
): ClaudeProviderConfig {
  return {
    anthropicBaseUrl: provider.anthropicBaseUrl,
    anthropicAuthToken: provider.anthropicAuthToken,
    anthropicApiKey: provider.anthropicApiKey,
    claudeCodeOauthToken: provider.claudeCodeOauthToken,
    claudeOAuthCredentials: provider.claudeOAuthCredentials,
    anthropicModel: provider.anthropicModel,
    updatedAt: provider.updatedAt,
  };
}

/** Convert UnifiedProvider to public (masked) representation */
export function toPublicProvider(
  provider: UnifiedProvider,
): UnifiedProviderPublic {
  return {
    id: provider.id,
    name: provider.name,
    type: provider.type,
    enabled: provider.enabled,
    weight: provider.weight,
    anthropicBaseUrl: provider.anthropicBaseUrl,
    anthropicModel: provider.anthropicModel,
    hasAnthropicAuthToken: !!provider.anthropicAuthToken,
    anthropicAuthTokenMasked: maskSecret(provider.anthropicAuthToken),
    hasAnthropicApiKey: !!provider.anthropicApiKey,
    anthropicApiKeyMasked: maskSecret(provider.anthropicApiKey),
    hasClaudeCodeOauthToken: !!provider.claudeCodeOauthToken,
    claudeCodeOauthTokenMasked: maskSecret(provider.claudeCodeOauthToken),
    hasClaudeOAuthCredentials: !!provider.claudeOAuthCredentials,
    claudeOAuthCredentialsExpiresAt:
      provider.claudeOAuthCredentials?.expiresAt ?? null,
    claudeOAuthCredentialsAccessTokenMasked: provider.claudeOAuthCredentials
      ? maskSecret(provider.claudeOAuthCredentials.accessToken)
      : null,
    customEnv: provider.customEnv || {},
    updatedAt: provider.updatedAt,
  };
}

/**
 * Resolve a provider by ID to { config, customEnv } in a single disk read.
 * Used by container-runner for pool-selected providers.
 */
export function resolveProviderById(providerId: string): {
  config: ClaudeProviderConfig;
  customEnv: Record<string, string>;
} {
  const state = readStoredStateV4();
  if (!state) return { config: defaultsFromEnv(), customEnv: {} };

  const provider = state.providers.find((p) => p.id === providerId);
  if (!provider) {
    logger.warn(
      { providerId },
      'resolveProviderById: provider not found, falling back to first enabled',
    );
    const fallback =
      state.providers.find((p) => p.enabled) || state.providers[0];
    if (!fallback) return { config: defaultsFromEnv(), customEnv: {} };
    return {
      config: providerToConfig(fallback),
      customEnv: fallback.customEnv,
    };
  }

  return {
    config: providerToConfig(provider),
    customEnv: provider.customEnv,
  };
}

function defaultsFromEnv(): ClaudeProviderConfig {
  const raw = {
    anthropicBaseUrl: process.env.ANTHROPIC_BASE_URL || '',
    anthropicAuthToken: process.env.ANTHROPIC_AUTH_TOKEN || '',
    anthropicApiKey: process.env.ANTHROPIC_API_KEY || '',
    claudeCodeOauthToken: process.env.CLAUDE_CODE_OAUTH_TOKEN || '',
    claudeOAuthCredentials: null,
    anthropicModel: process.env.ANTHROPIC_MODEL || '',
  };

  try {
    return buildConfig(raw, null);
  } catch {
    return {
      anthropicBaseUrl: '',
      anthropicAuthToken: raw.anthropicAuthToken.trim(),
      anthropicApiKey: raw.anthropicApiKey.trim(),
      claudeCodeOauthToken: raw.claudeCodeOauthToken.trim(),
      claudeOAuthCredentials: null,
      anthropicModel: raw.anthropicModel.trim(),
      updatedAt: null,
    };
  }
}

function readStoredFeishuConfig(): FeishuProviderConfig | null {
  if (!fs.existsSync(feishuProviderConfigFile())) return null;
  const content = fs.readFileSync(feishuProviderConfigFile(), 'utf-8');
  const parsed = JSON.parse(content) as Record<string, unknown>;
  if (parsed.version !== 1) return null;

  const stored = parsed as unknown as StoredFeishuProviderConfigV1;
  const secret = decryptChannelSecret<FeishuSecretPayload>(stored.secret);
  return {
    appId: normalizeFeishuAppId(stored.appId ?? ''),
    appSecret: secret.appSecret,
    enabled: stored.enabled,
    updatedAt: stored.updatedAt || null,
  };
}

function defaultsFeishuFromEnv(): FeishuProviderConfig {
  const raw = {
    appId: process.env.FEISHU_APP_ID || '',
    appSecret: process.env.FEISHU_APP_SECRET || '',
  };
  return {
    appId: raw.appId.trim(),
    appSecret: raw.appSecret.trim(),
    updatedAt: null,
  };
}

export function getFeishuProviderConfigWithSource(): {
  config: FeishuProviderConfig;
  source: FeishuConfigSource;
} {
  try {
    const stored = readStoredFeishuConfig();
    if (stored) return { config: stored, source: 'runtime' };
  } catch (err) {
    logger.warn(
      { err },
      'Failed to read runtime Feishu config, falling back to env',
    );
  }

  const fromEnv = defaultsFeishuFromEnv();
  if (fromEnv.appId || fromEnv.appSecret) {
    return { config: fromEnv, source: 'env' };
  }

  return { config: fromEnv, source: 'none' };
}

export function getFeishuProviderConfig(): FeishuProviderConfig {
  return getFeishuProviderConfigWithSource().config;
}

export function saveFeishuProviderConfig(
  next: Omit<FeishuProviderConfig, 'updatedAt'>,
): FeishuProviderConfig {
  const normalized: FeishuProviderConfig = {
    appId: normalizeFeishuAppId(next.appId),
    appSecret: normalizeSecret(next.appSecret, 'appSecret'),
    enabled: next.enabled,
    updatedAt: new Date().toISOString(),
  };

  const payload: StoredFeishuProviderConfigV1 = {
    version: 1,
    appId: normalized.appId,
    enabled: normalized.enabled,
    updatedAt: normalized.updatedAt || new Date().toISOString(),
    secret: encryptChannelSecret<FeishuSecretPayload>({
      appSecret: normalized.appSecret,
    }),
  };

  fs.mkdirSync(configDir(), { recursive: true });
  writeSecretFile(feishuProviderConfigFile(), JSON.stringify(payload, null, 2) + '\n');
  return normalized;
}

export function toPublicFeishuProviderConfig(
  config: FeishuProviderConfig,
  source: FeishuConfigSource,
): FeishuProviderPublicConfig {
  return {
    appId: config.appId,
    hasAppSecret: !!config.appSecret,
    appSecretMasked: maskSecret(config.appSecret),
    enabled: config.enabled !== false,
    updatedAt: config.updatedAt,
    source,
  };
}

// ========== Telegram Provider Config ==========

function readStoredTelegramConfig(): TelegramProviderConfig | null {
  if (!fs.existsSync(telegramProviderConfigFile())) return null;
  const content = fs.readFileSync(telegramProviderConfigFile(), 'utf-8');
  const parsed = JSON.parse(content) as Record<string, unknown>;
  if (parsed.version !== 1) return null;

  const stored = parsed as unknown as StoredTelegramProviderConfigV1;
  const secret = decryptChannelSecret<TelegramSecretPayload>(stored.secret);
  return {
    botToken: secret.botToken,
    proxyUrl: normalizeTelegramProxyUrl(stored.proxyUrl ?? ''),
    enabled: stored.enabled,
    updatedAt: stored.updatedAt || null,
  };
}

function defaultsTelegramFromEnv(): TelegramProviderConfig {
  const raw = {
    botToken: process.env.TELEGRAM_BOT_TOKEN || '',
    proxyUrl: process.env.TELEGRAM_PROXY_URL || '',
  };
  return {
    botToken: raw.botToken.trim(),
    proxyUrl: normalizeTelegramProxyUrl(raw.proxyUrl),
    updatedAt: null,
  };
}

export function getTelegramProviderConfigWithSource(): {
  config: TelegramProviderConfig;
  source: TelegramConfigSource;
} {
  try {
    const stored = readStoredTelegramConfig();
    if (stored) return { config: stored, source: 'runtime' };
  } catch (err) {
    logger.warn(
      { err },
      'Failed to read runtime Telegram config, falling back to env',
    );
  }

  const fromEnv = defaultsTelegramFromEnv();
  if (fromEnv.botToken) {
    return { config: fromEnv, source: 'env' };
  }

  return { config: fromEnv, source: 'none' };
}

export function getTelegramProviderConfig(): TelegramProviderConfig {
  return getTelegramProviderConfigWithSource().config;
}

export function saveTelegramProviderConfig(
  next: Omit<TelegramProviderConfig, 'updatedAt'>,
): TelegramProviderConfig {
  const normalized: TelegramProviderConfig = {
    botToken: normalizeSecret(next.botToken, 'botToken'),
    proxyUrl: normalizeTelegramProxyUrl(next.proxyUrl),
    enabled: next.enabled,
    updatedAt: new Date().toISOString(),
  };

  const payload: StoredTelegramProviderConfigV1 = {
    version: 1,
    proxyUrl: normalized.proxyUrl,
    enabled: normalized.enabled,
    updatedAt: normalized.updatedAt || new Date().toISOString(),
    secret: encryptChannelSecret<TelegramSecretPayload>({
      botToken: normalized.botToken,
    }),
  };

  fs.mkdirSync(configDir(), { recursive: true });
  writeSecretFile(
    telegramProviderConfigFile(),
    JSON.stringify(payload, null, 2) + '\n',
  );
  return normalized;
}

export function toPublicTelegramProviderConfig(
  config: TelegramProviderConfig,
  source: TelegramConfigSource,
): TelegramProviderPublicConfig {
  return {
    hasBotToken: !!config.botToken,
    botTokenMasked: maskSecret(config.botToken),
    proxyUrl: config.proxyUrl ?? '',
    enabled: config.enabled !== false,
    updatedAt: config.updatedAt,
    source,
  };
}

function maskSecret(value: string): string | null {
  if (!value) return null;
  if (value.length <= 8)
    return `${'*'.repeat(Math.max(value.length - 2, 1))}${value.slice(-2)}`;
  return `${value.slice(0, 3)}${'*'.repeat(Math.max(value.length - 7, 4))}${value.slice(-4)}`;
}

export function toPublicClaudeProviderConfig(
  config: ClaudeProviderConfig,
): ClaudeProviderPublicConfig {
  return {
    anthropicBaseUrl: config.anthropicBaseUrl,
    anthropicModel: config.anthropicModel,
    updatedAt: config.updatedAt,
    hasAnthropicAuthToken: !!config.anthropicAuthToken,
    hasAnthropicApiKey: !!config.anthropicApiKey,
    hasClaudeCodeOauthToken: !!config.claudeCodeOauthToken,
    anthropicAuthTokenMasked: maskSecret(config.anthropicAuthToken),
    anthropicApiKeyMasked: maskSecret(config.anthropicApiKey),
    claudeCodeOauthTokenMasked: maskSecret(config.claudeCodeOauthToken),
    hasClaudeOAuthCredentials: !!config.claudeOAuthCredentials,
    claudeOAuthCredentialsExpiresAt:
      config.claudeOAuthCredentials?.expiresAt ?? null,
    claudeOAuthCredentialsAccessTokenMasked: config.claudeOAuthCredentials
      ? maskSecret(config.claudeOAuthCredentials.accessToken)
      : null,
  };
}

export function getClaudeProviderConfig(): ClaudeProviderConfig {
  try {
    const state = readStoredStateV4();
    if (state) {
      const selected = state.providers.find((p) => p.enabled);
      if (selected) return providerToConfig(selected);
      throw new Error('没有启用的模型配置，请先在模型配置页面打开一个模型');
    }
  } catch (err) {
    if (
      err instanceof Error &&
      err.message === '没有启用的模型配置，请先在模型配置页面打开一个模型'
    ) {
      throw err;
    }
    // Ignore corrupted files and use the legacy environment fallback.
  }
  return defaultsFromEnv();
}

/** Strip control characters from a value before writing to env file (defense-in-depth) */
export function sanitizeEnvValue(value: string): string {
  return value.replace(/[\r\n\0]/g, '');
}

function sanitizeCustomEnvValue(key: string, value: string): string {
  if (key === 'ANTHROPIC_CUSTOM_HEADERS') {
    return value.replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\0/g, '');
  }
  return sanitizeEnvValue(value);
}

/** Convert KEY=value lines to shell-safe format by single-quoting values.
 *  Used when writing env files that are `source`d by bash. */
export function shellQuoteEnvLines(lines: string[]): string[] {
  return lines.map((line) => {
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) return line;
    const key = line.slice(0, eqIdx);
    const value = line.slice(eqIdx + 1);
    // Escape embedded single quotes: ' → '\''
    const quoted = "'" + value.replace(/'/g, "'\\''") + "'";
    return `${key}=${quoted}`;
  });
}

export function buildClaudeEnvLines(
  config: ClaudeProviderConfig,
  profileCustomEnv?: Record<string, string>,
): string[] {
  const lines: string[] = [];

  // When full OAuth credentials exist, authentication is handled by .credentials.json file.
  // Only fall back to CLAUDE_CODE_OAUTH_TOKEN env var for legacy single-token mode.
  if (!config.claudeOAuthCredentials && config.claudeCodeOauthToken) {
    lines.push(
      `CLAUDE_CODE_OAUTH_TOKEN=${sanitizeEnvValue(config.claudeCodeOauthToken)}`,
    );
  }
  if (config.anthropicApiKey) {
    lines.push(`ANTHROPIC_API_KEY=${sanitizeEnvValue(config.anthropicApiKey)}`);
  }
  if (config.anthropicBaseUrl) {
    lines.push(
      `ANTHROPIC_BASE_URL=${sanitizeEnvValue(config.anthropicBaseUrl)}`,
    );
  }
  if (config.anthropicAuthToken) {
    const bearerMatch = /^Bearer\s+(.+)$/i.exec(config.anthropicAuthToken);
    if (config.anthropicBaseUrl && !bearerMatch) {
      // Most third-party Anthropic-compatible endpoints expect API-key style
      // auth (the SDK sends a bare token as `X-Api-Key`). A plain token maps to
      // ANTHROPIC_API_KEY so non-Anthropic endpoints don't 404 on the OAuth path.
      lines.push(
        `ANTHROPIC_API_KEY=${sanitizeEnvValue(config.anthropicAuthToken)}`,
      );
    } else {
      // An explicit `Bearer <token>` (or first-party usage) goes to
      // ANTHROPIC_AUTH_TOKEN so the SDK emits `Authorization: Bearer <token>`.
      // The SDK adds the `Bearer ` prefix itself, so strip the user-supplied
      // one to avoid a doubled `Authorization: Bearer Bearer <token>`.
      const token = bearerMatch ? bearerMatch[1] : config.anthropicAuthToken;
      lines.push(`ANTHROPIC_AUTH_TOKEN=${sanitizeEnvValue(token)}`);
    }
  }
  if (config.anthropicModel) {
    lines.push(`ANTHROPIC_MODEL=${sanitizeEnvValue(config.anthropicModel)}`);
  }

  // Use explicit profileCustomEnv if provided (pool mode), otherwise active profile.
  const customEnv = profileCustomEnv ?? getActiveProfileCustomEnv();

  // Anthropic-compatible third-party endpoints need a predictable Claude Code
  // runtime. Prefill the implementation-level environment from the model and
  // [1m] suffix, while allowing provider-level advanced settings to replace
  // any default explicitly.
  if (config.anthropicBaseUrl) {
    const configuredValue = (key: string, fallback: string): string =>
      Object.hasOwn(customEnv, key)
        ? sanitizeCustomEnvValue(key, customEnv[key])
        : fallback;

    if (config.anthropicModel) {
      const model = sanitizeEnvValue(config.anthropicModel);
      lines.push(
        `ANTHROPIC_DEFAULT_OPUS_MODEL=${configuredValue('ANTHROPIC_DEFAULT_OPUS_MODEL', model)}`,
      );
      lines.push(
        `ANTHROPIC_DEFAULT_SONNET_MODEL=${configuredValue('ANTHROPIC_DEFAULT_SONNET_MODEL', model)}`,
      );
      lines.push(
        `ANTHROPIC_DEFAULT_HAIKU_MODEL=${configuredValue('ANTHROPIC_DEFAULT_HAIKU_MODEL', model)}`,
      );
    }

    lines.push(
      `CLAUDE_CODE_AUTO_COMPACT_WINDOW=${configuredValue(
        'CLAUDE_CODE_AUTO_COMPACT_WINDOW',
        isOneMillionContextModel(config.anthropicModel) ? '1000000' : '200000',
      )}`,
    );
    for (const [key, value] of Object.entries(THIRD_PARTY_RUNTIME_DEFAULTS)) {
      lines.push(`${key}=${configuredValue(key, value)}`);
    }
  }

  for (const [key, value] of Object.entries(customEnv)) {
    if (RESERVED_CLAUDE_ENV_KEYS.has(key) || isDangerousEnvKey(key)) continue;
    if (config.anthropicBaseUrl && THIRD_PARTY_CONFIGURABLE_ENV_KEYS.has(key)) {
      continue;
    }
    lines.push(`${key}=${sanitizeCustomEnvValue(key, value)}`);
  }

  return lines;
}

export function getActiveProfileCustomEnv(): Record<string, string> {
  const state = readStoredStateV4();
  if (!state) return {};

  const selected = state.providers.find((p) => p.enabled);
  if (!selected) return {};

  return sanitizeCustomEnvMap(selected.customEnv || {}, {
    skipReservedClaudeKeys: true,
  });
}

export function appendClaudeConfigAudit(
  actor: string,
  action: string,
  changedFields: string[],
  metadata?: Record<string, unknown>,
): void {
  const entry: ClaudeConfigAuditEntry = {
    timestamp: new Date().toISOString(),
    actor,
    action,
    changedFields,
    metadata,
  };
  fs.mkdirSync(configDir(), { recursive: true });
  // 用 fd + O_APPEND 路径强制 0o600 创建：fs.appendFileSync 不接受 mode 参数，
  // 首次落盘 mode = 0o666 & ~umask（实测 0o644），同主机其他本地账号能读
  // 管理员审计轨迹（用户名 / OAuth 登录时点 / IM 凭据轮换时间窗 = 暴力破解
  // 窗口枚举素材）。和 writeSecretFile 同形态强 0o600。
  const flags =
    fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_APPEND;
  const fd = fs.openSync(claudeProviderAuditFile(), flags, 0o600);
  try {
    fs.writeSync(fd, `${JSON.stringify(entry)}\n`);
  } finally {
    try {
      fs.closeSync(fd);
    } catch {
      /* ignore */
    }
  }
  // 自愈历史 0o644 文件：appendFileSync 在升级前已经创建过，单纯切到 fd 路径
  // 只对新文件生效；显式 chmod 保证存量也收紧。
  try {
    fs.chmodSync(claudeProviderAuditFile(), 0o600);
  } catch {
    /* best effort */
  }
}

/**
 * 记录 IM 通道密钥/配置轮换。复用 claude-provider.audit.log 文件以集中
 * 审计；调用方需提供 channel ('feishu'|'telegram'|...) 和 changedFields
 * （如 ['appSecret','encryptKey']）。同 appendClaudeConfigAudit 一样不抛错。
 */
export function appendImConfigAudit(
  actor: string,
  channel: string,
  action: string,
  changedFields: string[],
  metadata?: Record<string, unknown>,
): void {
  appendClaudeConfigAudit(
    actor,
    `im_${channel}_${action}`,
    changedFields,
    metadata,
  );
}

// ─── Per-container environment config ───────────────────────────

// 按需解析（不能是模块级常量）：模块加载期无租户上下文，
// 算出的路径会被永久冻结，SaaS 下所有租户共用同一个目录。
function containerEnvDir(): string {
  return dataDirPath('config', 'container-env');
}

export interface ContainerEnvConfig {
  /** Claude provider overrides — empty string means "use global" */
  anthropicBaseUrl?: string;
  anthropicAuthToken?: string;
  anthropicApiKey?: string;
  claudeCodeOauthToken?: string;
  claudeOAuthCredentials?: ClaudeOAuthCredentials | null;
  anthropicModel?: string;
  /** Arbitrary extra env vars injected into the container */
  customEnv?: Record<string, string>;
}

export interface ContainerEnvPublicConfig {
  anthropicBaseUrl: string;
  anthropicAuthTokenMasked: string | null;
  anthropicApiKeyMasked: string | null;
  claudeCodeOauthTokenMasked: string | null;
  hasAnthropicAuthToken: boolean;
  hasAnthropicApiKey: boolean;
  hasClaudeCodeOauthToken: boolean;
  anthropicModel: string;
  customEnv: Record<string, string>;
}

function containerEnvPath(folder: string): string {
  if (folder.includes('..') || folder.includes('/')) {
    throw new Error('Invalid folder name');
  }
  return path.join(containerEnvDir(), `${folder}.json`);
}

export function getContainerEnvConfig(folder: string): ContainerEnvConfig {
  const filePath = containerEnvPath(folder);
  try {
    if (fs.existsSync(filePath)) {
      const stored = JSON.parse(
        fs.readFileSync(filePath, 'utf-8'),
      ) as ContainerEnvConfig & { happyclawModel?: string };
      // Backward compat: migrate old field name
      if (
        stored.anthropicModel === undefined &&
        stored.happyclawModel !== undefined
      ) {
        stored.anthropicModel = stored.happyclawModel;
        delete stored.happyclawModel;
      }
      return stored;
    }
  } catch (err) {
    logger.warn(
      { err, folder },
      'Failed to read container env config, returning defaults',
    );
  }
  return {};
}

export function saveContainerEnvConfig(
  folder: string,
  config: ContainerEnvConfig,
): void {
  // Sanitize all string fields to prevent env injection
  const sanitized: ContainerEnvConfig = { ...config };
  if (sanitized.anthropicBaseUrl)
    sanitized.anthropicBaseUrl = sanitizeEnvValue(sanitized.anthropicBaseUrl);
  if (sanitized.anthropicAuthToken)
    sanitized.anthropicAuthToken = sanitizeEnvValue(
      sanitized.anthropicAuthToken,
    );
  if (sanitized.anthropicApiKey)
    sanitized.anthropicApiKey = sanitizeEnvValue(sanitized.anthropicApiKey);
  if (sanitized.claudeCodeOauthToken)
    sanitized.claudeCodeOauthToken = sanitizeEnvValue(
      sanitized.claudeCodeOauthToken,
    );
  if (sanitized.anthropicModel)
    sanitized.anthropicModel = sanitizeEnvValue(sanitized.anthropicModel);
  if (sanitized.customEnv) {
    const cleanEnv: Record<string, string> = {};
    for (const [k, v] of Object.entries(sanitized.customEnv)) {
      if (isDangerousEnvKey(k)) {
        logger.warn(
          { key: k },
          'Rejected dangerous env variable in saveContainerEnvConfig',
        );
        continue;
      }
      cleanEnv[k] = sanitizeEnvValue(v);
    }
    sanitized.customEnv = cleanEnv;
  }

  fs.mkdirSync(containerEnvDir(), { recursive: true });
  writeSecretFile(
    containerEnvPath(folder),
    JSON.stringify(sanitized, null, 2) + '\n',
  );
}

export function deleteContainerEnvConfig(folder: string): void {
  const filePath = containerEnvPath(folder);
  try {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch {
    // ignore
  }
}

export function toPublicContainerEnvConfig(
  config: ContainerEnvConfig,
): ContainerEnvPublicConfig {
  return {
    anthropicBaseUrl: config.anthropicBaseUrl || '',
    hasAnthropicAuthToken: !!config.anthropicAuthToken,
    hasAnthropicApiKey: !!config.anthropicApiKey,
    hasClaudeCodeOauthToken: !!config.claudeCodeOauthToken,
    anthropicAuthTokenMasked: maskSecret(config.anthropicAuthToken || ''),
    anthropicApiKeyMasked: maskSecret(config.anthropicApiKey || ''),
    claudeCodeOauthTokenMasked: maskSecret(config.claudeCodeOauthToken || ''),
    anthropicModel: config.anthropicModel || '',
    customEnv: config.customEnv || {},
  };
}

/**
 * Merge global config with per-container overrides.
 * Non-empty per-container fields override the global value.
 */
export function hasExplicitWorkspaceClaudeAuth(
  override: ContainerEnvConfig,
): boolean {
  return !!(override.anthropicApiKey || override.anthropicAuthToken);
}

export function mergeClaudeEnvConfig(
  global: ClaudeProviderConfig,
  override: ContainerEnvConfig,
): ClaudeProviderConfig {
  const hasExplicitAuth = hasExplicitWorkspaceClaudeAuth(override);
  const merged: ClaudeProviderConfig = {
    anthropicBaseUrl: override.anthropicBaseUrl || global.anthropicBaseUrl,
    // A workspace key/token is an authentication-mode selection, not an
    // independent field overlay. Never combine it with a global credential of
    // another kind or with an inherited Claude OAuth session.
    anthropicAuthToken: hasExplicitAuth
      ? override.anthropicAuthToken || ''
      : override.anthropicAuthToken || global.anthropicAuthToken,
    anthropicApiKey: hasExplicitAuth
      ? override.anthropicApiKey || ''
      : override.anthropicApiKey || global.anthropicApiKey,
    claudeCodeOauthToken: hasExplicitAuth
      ? ''
      : override.claudeCodeOauthToken || global.claudeCodeOauthToken,
    claudeOAuthCredentials: hasExplicitAuth
      ? null
      : (override.claudeOAuthCredentials ?? global.claudeOAuthCredentials),
    anthropicModel: override.anthropicModel || global.anthropicModel,
    updatedAt: global.updatedAt,
  };

  // Third-party provider: strip OAuth credentials so the SDK does not try
  // the OAuth auth path (which skips the standard Bearer header and causes
  // 404 on non-Anthropic endpoints like Kimi).
  if (merged.anthropicBaseUrl) {
    merged.claudeOAuthCredentials = null;
    merged.claudeCodeOauthToken = '';
  }

  return merged;
}

// ─── Registration config (plain JSON, no encryption) ─────────────

const registrationConfigFile = (): string => path.join(configDir(), 'registration.json');

export interface RegistrationConfig {
  allowRegistration: boolean;
  requireInviteCode: boolean;
  updatedAt: string | null;
}

const DEFAULT_REGISTRATION_CONFIG: RegistrationConfig = {
  allowRegistration: true,
  requireInviteCode: true,
  updatedAt: null,
};

export function getRegistrationConfig(): RegistrationConfig {
  try {
    if (!fs.existsSync(registrationConfigFile())) {
      return { ...DEFAULT_REGISTRATION_CONFIG };
    }
    const raw = JSON.parse(
      fs.readFileSync(registrationConfigFile(), 'utf-8'),
    ) as Record<string, unknown>;
    return {
      allowRegistration:
        typeof raw.allowRegistration === 'boolean'
          ? raw.allowRegistration
          : true,
      requireInviteCode:
        typeof raw.requireInviteCode === 'boolean'
          ? raw.requireInviteCode
          : true,
      updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : null,
    };
  } catch (err) {
    logger.warn(
      { err },
      'Failed to read registration config, returning defaults',
    );
    return { ...DEFAULT_REGISTRATION_CONFIG };
  }
}

export function saveRegistrationConfig(
  next: Pick<RegistrationConfig, 'allowRegistration' | 'requireInviteCode'>,
): RegistrationConfig {
  const config: RegistrationConfig = {
    allowRegistration: next.allowRegistration,
    requireInviteCode: next.requireInviteCode,
    updatedAt: new Date().toISOString(),
  };
  fs.mkdirSync(configDir(), { recursive: true });
  const tmp = `${registrationConfigFile()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(config, null, 2) + '\n', 'utf-8');
  fs.renameSync(tmp, registrationConfigFile());
  return config;
}

/**
 * Build full env lines: merged Claude config + custom env vars.
 */
export function buildContainerEnvLines(
  global: ClaudeProviderConfig,
  override: ContainerEnvConfig,
  profileCustomEnv?: Record<string, string>,
): string[] {
  const merged = mergeClaudeEnvConfig(global, override);
  const lines = [
    `${CLAUDE_ENDPOINT_KIND_ENV}=${merged.anthropicBaseUrl ? 'custom' : 'official'}`,
    ...buildClaudeEnvLines(merged, profileCustomEnv),
  ];

  // Append custom env vars (with safety sanitization as defense-in-depth)
  if (override.customEnv) {
    for (const [key, value] of Object.entries(override.customEnv)) {
      if (!key || value === undefined) continue;
      if (!ENV_KEY_RE.test(key)) {
        logger.warn(
          { key },
          'Skipping invalid env key in buildContainerEnvLines',
        );
        continue;
      }
      // Block dangerous environment variables
      if (isDangerousEnvKey(key)) {
        logger.warn(
          { key },
          'Blocked dangerous env variable in buildContainerEnvLines',
        );
        continue;
      }
      if (
        RESERVED_CLAUDE_ENV_KEYS.has(key) ||
        (merged.anthropicBaseUrl && THIRD_PARTY_CONFIGURABLE_ENV_KEYS.has(key))
      ) {
        logger.warn(
          { key },
          'Skipping managed Claude environment variable in workspace override',
        );
        continue;
      }
      // Strip control characters to prevent env injection
      const sanitized = sanitizeCustomEnvValue(key, value);
      lines.push(`${key}=${sanitized}`);
    }
  }

  // 图片预处理凭据：把智谱原生视觉端点 + API Key 注入容器，让 agent-runner 的
  // describe-image 模块能调用 glm-4v-flash 为图片生成文字描述（覆盖不支持视觉的
  // 主模型，如 DeepSeek）。此处是 Docker（写 env 文件）和宿主机（回读 hostEnv）
  // 两条路径的共同入口，单点注入即可同时覆盖。无可用智谱 provider 时跳过。
  const glmVision = resolveGlmVisionCredentials();
  if (glmVision) {
    lines.push(`GLM_VISION_BASE_URL=${glmVision.baseUrl}`);
    lines.push(`GLM_VISION_API_KEY=${sanitizeEnvValue(glmVision.apiKey)}`);
  }

  return lines;
}

// ─── OAuth credentials file management ────────────────────────────

/**
 * Build the claudeAiOauth object in the exact shape Claude Code CLI reads,
 * shared by the .credentials.json file and the macOS Keychain entry so the
 * two credential stores can never disagree on content.
 */
export function buildClaudeAiOauthPayload(config: ClaudeProviderConfig): {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  scopes: string[];
  subscriptionType?: string;
} | null {
  const creds = config.claudeOAuthCredentials;
  if (!creds) return null;

  // Claude CLI requires scopes to recognize the token as valid.
  // Fall back to a sensible default when the stored credentials lack scopes
  // (e.g. tokens imported before scopes were captured).
  const scopes = creds.scopes?.length
    ? creds.scopes
    : DEFAULT_CREDENTIAL_SCOPES;

  const claudeAiOauth: ReturnType<typeof buildClaudeAiOauthPayload> = {
    accessToken: creds.accessToken,
    refreshToken: creds.refreshToken,
    expiresAt: creds.expiresAt,
    scopes,
  };
  // Only include subscriptionType when explicitly configured — avoids
  // misleading Claude CLI when the actual subscription tier is unknown.
  if (creds.subscriptionType) {
    claudeAiOauth!.subscriptionType = creds.subscriptionType;
  }
  return claudeAiOauth;
}

/**
 * Write .credentials.json to a Claude session directory.
 * Format matches what Claude Code CLI/Agent SDK natively reads.
 */
export function writeCredentialsFile(
  sessionDir: string,
  config: ClaudeProviderConfig,
): void {
  const claudeAiOauth = buildClaudeAiOauthPayload(config);
  if (!claudeAiOauth) return;

  const credentialsData = { claudeAiOauth };

  const filePath = path.join(sessionDir, '.credentials.json');
  const tmp = `${filePath}.tmp`;
  // 0o600 — credentials 是 plaintext OAuth access/refresh token，
  // 不能让同主机其他本地账号读取（旧版用 0o644 是泄漏）。
  fs.writeFileSync(tmp, JSON.stringify(credentialsData, null, 2) + '\n', {
    encoding: 'utf-8',
    mode: 0o600,
  });
  fs.renameSync(tmp, filePath);
  // 防御性 chmod：rename 在 macOS APFS 上有时会保留旧 inode 的 mode；
  // 显式再 chmod 一次确保最终落地权限严格。
  try {
    fs.chmodSync(filePath, 0o600);
  } catch {
    /* ignore — best effort */
  }
}

// ─── Appearance config (plain JSON, no encryption) ────────────────

const appearanceConfigFile = (): string => path.join(configDir(), 'appearance.json');

export interface AppearanceConfig {
  appName: string;
  aiName: string;
  aiAvatarEmoji: string;
  aiAvatarColor: string;
  aiAvatarUrl: string | null;
  aiAvatarMode: 'brand' | 'emoji';
  // 400x400 square mark shown in the collapsed sidebar rail.
  brandIconUrl: string | null;
  // 600x200 left-aligned wordmark shown above the workspace list.
  brandBannerUrl: string | null;
}

const DEFAULT_APPEARANCE_CONFIG: AppearanceConfig = {
  appName: ASSISTANT_NAME,
  aiName: ASSISTANT_NAME,
  aiAvatarEmoji: '\u{1F431}',
  aiAvatarColor: '#0d9488',
  aiAvatarUrl: null,
  aiAvatarMode: 'brand',
  brandIconUrl: null,
  brandBannerUrl: null,
};

export function getAppearanceConfig(): AppearanceConfig {
  try {
    if (!fs.existsSync(appearanceConfigFile())) {
      return { ...DEFAULT_APPEARANCE_CONFIG };
    }
    const raw = JSON.parse(
      fs.readFileSync(appearanceConfigFile(), 'utf-8'),
    ) as Record<string, unknown>;
    return {
      appName:
        typeof raw.appName === 'string' && raw.appName
          ? raw.appName
          : DEFAULT_APPEARANCE_CONFIG.appName,
      aiName:
        typeof raw.aiName === 'string' && raw.aiName
          ? raw.aiName
          : DEFAULT_APPEARANCE_CONFIG.aiName,
      aiAvatarEmoji:
        typeof raw.aiAvatarEmoji === 'string' && raw.aiAvatarEmoji
          ? raw.aiAvatarEmoji
          : DEFAULT_APPEARANCE_CONFIG.aiAvatarEmoji,
      aiAvatarColor:
        typeof raw.aiAvatarColor === 'string' && raw.aiAvatarColor
          ? raw.aiAvatarColor
          : DEFAULT_APPEARANCE_CONFIG.aiAvatarColor,
      aiAvatarUrl:
        typeof raw.aiAvatarUrl === 'string' && raw.aiAvatarUrl
          ? raw.aiAvatarUrl
          : null,
      aiAvatarMode: raw.aiAvatarMode === 'emoji' ? 'emoji' : 'brand',
      brandIconUrl:
        typeof raw.brandIconUrl === 'string' && raw.brandIconUrl
          ? raw.brandIconUrl
          : null,
      brandBannerUrl:
        typeof raw.brandBannerUrl === 'string' && raw.brandBannerUrl
          ? raw.brandBannerUrl
          : null,
    };
  } catch (err) {
    logger.warn(
      { err },
      'Failed to read appearance config, returning defaults',
    );
    return { ...DEFAULT_APPEARANCE_CONFIG };
  }
}

export function saveAppearanceConfig(
  next: Partial<AppearanceConfig>,
): AppearanceConfig {
  const existing = getAppearanceConfig();
  const config = {
    appName: next.appName || existing.appName,
    aiName: next.aiName || existing.aiName,
    aiAvatarEmoji: next.aiAvatarEmoji || existing.aiAvatarEmoji,
    aiAvatarColor: next.aiAvatarColor || existing.aiAvatarColor,
    aiAvatarUrl:
      next.aiAvatarUrl === undefined ? existing.aiAvatarUrl : next.aiAvatarUrl,
    aiAvatarMode: next.aiAvatarMode ?? existing.aiAvatarMode,
    brandIconUrl:
      next.brandIconUrl === undefined
        ? existing.brandIconUrl
        : next.brandIconUrl,
    brandBannerUrl:
      next.brandBannerUrl === undefined
        ? existing.brandBannerUrl
        : next.brandBannerUrl,
    updatedAt: new Date().toISOString(),
  };
  fs.mkdirSync(configDir(), { recursive: true });
  const tmp = `${appearanceConfigFile()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(config, null, 2) + '\n', 'utf-8');
  fs.renameSync(tmp, appearanceConfigFile());
  return {
    appName: config.appName,
    aiName: config.aiName,
    aiAvatarEmoji: config.aiAvatarEmoji,
    aiAvatarColor: config.aiAvatarColor,
    aiAvatarUrl: config.aiAvatarUrl,
    aiAvatarMode: config.aiAvatarMode,
    brandIconUrl: config.brandIconUrl,
    brandBannerUrl: config.brandBannerUrl,
  };
}

// ─── Per-user IM config (AES-256-GCM encrypted) ─────────────────

// 按需解析（不能是模块级常量）：模块加载期无租户上下文，
// 算出的路径会被永久冻结，SaaS 下所有租户共用同一个目录。
function userImConfigDir(): string {
  return dataDirPath('config', 'user-im');
}

export interface UserFeishuConfig {
  appId: string;
  appSecret: string;
  enabled?: boolean;
  updatedAt: string | null;
  ownerOpenId?: string; // auto-detected from first DM; used as sender_allowlist seed for new groups
  autoIsolateContext?: boolean; // auto-create isolated conversation for each new IM chat
}

export interface UserTelegramConfig {
  botToken: string;
  proxyUrl?: string;
  enabled?: boolean;
  updatedAt: string | null;
}

export interface UserQQConfig {
  appId: string;
  appSecret: string;
  enabled?: boolean;
  updatedAt: string | null;
}

export interface UserDingTalkConfig {
  clientId: string;
  clientSecret: string;
  enabled?: boolean;
  streamingMode?: 'card' | 'text';
  updatedAt: string | null;
}

interface StoredDingTalkProviderConfigV1 {
  version: 1;
  clientId: string;
  enabled?: boolean;
  streamingMode?: 'card' | 'text';
  updatedAt: string;
  secret: EncryptedSecrets;
}

interface DingTalkSecretPayload {
  clientSecret: string;
}

export interface UserDiscordConfig {
  botToken: string;
  enabled?: boolean;
  streamingMode?: 'edit' | 'off';
  updatedAt: string | null;
}

interface StoredDiscordProviderConfigV1 {
  version: 1;
  enabled?: boolean;
  streamingMode?: 'edit' | 'off';
  updatedAt: string;
  secret: EncryptedSecrets;
}

interface DiscordSecretPayload {
  botToken: string;
}

interface StoredQQProviderConfigV1 {
  version: 1;
  appId: string;
  enabled?: boolean;
  updatedAt: string;
  secret: EncryptedSecrets;
}

interface QQSecretPayload {
  appSecret: string;
}

function userImDir(userId: string): string {
  if (!/^[a-zA-Z0-9_-]+$/.test(userId)) {
    throw new Error('Invalid userId');
  }
  return path.join(userImConfigDir(), userId);
}

export function getUserFeishuConfig(userId: string): UserFeishuConfig | null {
  const filePath = path.join(userImDir(userId), 'feishu.json');
  try {
    if (!fs.existsSync(filePath)) return null;
    const content = fs.readFileSync(filePath, 'utf-8');
    const parsed = JSON.parse(content) as Record<string, unknown>;
    if (parsed.version !== 1) return null;

    const stored = parsed as unknown as StoredFeishuProviderConfigV1;
    const secret = decryptChannelSecret<FeishuSecretPayload>(stored.secret);
    return {
      appId: normalizeFeishuAppId(stored.appId ?? ''),
      appSecret: secret.appSecret,
      enabled: stored.enabled,
      updatedAt: stored.updatedAt || null,
      ownerOpenId: stored.ownerOpenId || undefined,
      autoIsolateContext: stored.autoIsolateContext ?? false,
    };
  } catch (err) {
    logger.warn({ err, userId }, 'Failed to read user Feishu config');
    return null;
  }
}

export function saveUserFeishuConfig(
  userId: string,
  next: Omit<UserFeishuConfig, 'updatedAt'>,
): UserFeishuConfig {
  const normalized: UserFeishuConfig = {
    appId: normalizeFeishuAppId(next.appId),
    appSecret: normalizeSecret(next.appSecret, 'appSecret'),
    enabled: next.enabled,
    updatedAt: new Date().toISOString(),
    ownerOpenId: next.ownerOpenId,
    autoIsolateContext: next.autoIsolateContext,
  };

  const payload: StoredFeishuProviderConfigV1 = {
    version: 1,
    appId: normalized.appId,
    enabled: normalized.enabled,
    updatedAt: normalized.updatedAt || new Date().toISOString(),
    ownerOpenId: normalized.ownerOpenId,
    autoIsolateContext: normalized.autoIsolateContext,
    secret: encryptChannelSecret<FeishuSecretPayload>({
      appSecret: normalized.appSecret,
    }),
  };

  const dir = userImDir(userId);
  fs.mkdirSync(dir, { recursive: true });
  const filePath = path.join(dir, 'feishu.json');
  writeSecretFile(filePath, JSON.stringify(payload, null, 2) + '\n');
  return normalized;
}

/**
 * Update only the ownerOpenId in an existing Feishu config file, preserving the encrypted secret.
 */
export function saveFeishuOwnerOpenId(userId: string, openId: string): void {
  const filePath = path.join(userImDir(userId), 'feishu.json');
  try {
    const content = fs.readFileSync(filePath, 'utf-8');
    const parsed = JSON.parse(content) as Record<string, unknown>;
    parsed.ownerOpenId = openId;
    writeSecretFile(filePath, JSON.stringify(parsed, null, 2) + '\n');
    logger.info({ userId, openId }, 'Feishu owner open_id saved');
  } catch (err) {
    logger.warn({ err, userId }, 'Failed to save Feishu owner open_id');
  }
}

export function getUserTelegramConfig(
  userId: string,
): UserTelegramConfig | null {
  const filePath = path.join(userImDir(userId), 'telegram.json');
  try {
    if (!fs.existsSync(filePath)) return null;
    const content = fs.readFileSync(filePath, 'utf-8');
    const parsed = JSON.parse(content) as Record<string, unknown>;
    if (parsed.version !== 1) return null;

    const stored = parsed as unknown as StoredTelegramProviderConfigV1;
    const secret = decryptChannelSecret<TelegramSecretPayload>(stored.secret);
    return {
      botToken: secret.botToken,
      proxyUrl: normalizeTelegramProxyUrl(stored.proxyUrl ?? ''),
      enabled: stored.enabled,
      updatedAt: stored.updatedAt || null,
    };
  } catch (err) {
    logger.warn({ err, userId }, 'Failed to read user Telegram config');
    return null;
  }
}

export function saveUserTelegramConfig(
  userId: string,
  next: Omit<UserTelegramConfig, 'updatedAt'>,
): UserTelegramConfig {
  const normalizedProxyUrl = next.proxyUrl
    ? normalizeTelegramProxyUrl(next.proxyUrl)
    : '';
  const normalized: UserTelegramConfig = {
    botToken: normalizeSecret(next.botToken, 'botToken'),
    proxyUrl: normalizedProxyUrl || undefined,
    enabled: next.enabled,
    updatedAt: new Date().toISOString(),
  };

  const payload: StoredTelegramProviderConfigV1 = {
    version: 1,
    proxyUrl: normalizedProxyUrl || undefined,
    enabled: normalized.enabled,
    updatedAt: normalized.updatedAt || new Date().toISOString(),
    secret: encryptChannelSecret<TelegramSecretPayload>({
      botToken: normalized.botToken,
    }),
  };

  const dir = userImDir(userId);
  fs.mkdirSync(dir, { recursive: true });
  const filePath = path.join(dir, 'telegram.json');
  writeSecretFile(filePath, JSON.stringify(payload, null, 2) + '\n');
  return normalized;
}

// ========== QQ User IM Config ==========

export function getUserQQConfig(userId: string): UserQQConfig | null {
  const filePath = path.join(userImDir(userId), 'qq.json');
  try {
    if (!fs.existsSync(filePath)) return null;
    const content = fs.readFileSync(filePath, 'utf-8');
    const parsed = JSON.parse(content) as Record<string, unknown>;
    if (parsed.version !== 1) return null;

    const stored = parsed as unknown as StoredQQProviderConfigV1;
    const secret = decryptChannelSecret<QQSecretPayload>(stored.secret);
    return {
      appId: normalizeFeishuAppId(stored.appId ?? ''),
      appSecret: secret.appSecret,
      enabled: stored.enabled,
      updatedAt: stored.updatedAt || null,
    };
  } catch (err) {
    logger.warn({ err, userId }, 'Failed to read user QQ config');
    return null;
  }
}

export function saveUserQQConfig(
  userId: string,
  next: Omit<UserQQConfig, 'updatedAt'>,
): UserQQConfig {
  const normalized: UserQQConfig = {
    appId: normalizeFeishuAppId(next.appId),
    appSecret: normalizeSecret(next.appSecret, 'appSecret'),
    enabled: next.enabled,
    updatedAt: new Date().toISOString(),
  };

  const payload: StoredQQProviderConfigV1 = {
    version: 1,
    appId: normalized.appId,
    enabled: normalized.enabled,
    updatedAt: normalized.updatedAt || new Date().toISOString(),
    secret: encryptChannelSecret<QQSecretPayload>({
      appSecret: normalized.appSecret,
    }),
  };

  const dir = userImDir(userId);
  fs.mkdirSync(dir, { recursive: true });
  const filePath = path.join(dir, 'qq.json');
  writeSecretFile(filePath, JSON.stringify(payload, null, 2) + '\n');
  return normalized;
}

// ========== WeChat User IM Config ==========

export interface UserWeChatConfig {
  botToken: string; // iLink bot_token
  ilinkBotId: string; // bot ID (xxx@im.bot)
  baseUrl?: string; // 默认 https://ilinkai.weixin.qq.com
  cdnBaseUrl?: string; // 默认 https://novac2c.cdn.weixin.qq.com/c2c
  getUpdatesBuf?: string; // 长轮询游标
  bypassProxy?: boolean; // 直连模式：绕过 HTTP 代理（默认 true）
  enabled?: boolean;
  updatedAt: string | null;
}

interface StoredWeChatProviderConfigV1 {
  version: 1;
  ilinkBotId: string;
  baseUrl?: string;
  cdnBaseUrl?: string;
  getUpdatesBuf?: string;
  bypassProxy?: boolean;
  enabled?: boolean;
  updatedAt: string;
  secret: EncryptedSecrets;
}

interface WeChatSecretPayload {
  botToken: string;
}

export function getUserWeChatConfig(userId: string): UserWeChatConfig | null {
  const filePath = path.join(userImDir(userId), 'wechat.json');
  try {
    if (!fs.existsSync(filePath)) return null;
    const content = fs.readFileSync(filePath, 'utf-8');
    const parsed = JSON.parse(content) as Record<string, unknown>;
    if (parsed.version !== 1) return null;

    const stored = parsed as unknown as StoredWeChatProviderConfigV1;
    const secret = decryptChannelSecret<WeChatSecretPayload>(stored.secret);
    return {
      botToken: secret.botToken,
      ilinkBotId: ((stored.ilinkBotId as string) ?? '').trim(),
      baseUrl: stored.baseUrl,
      cdnBaseUrl: stored.cdnBaseUrl,
      getUpdatesBuf: stored.getUpdatesBuf,
      bypassProxy: stored.bypassProxy ?? true, // 默认直连
      enabled: stored.enabled,
      updatedAt: stored.updatedAt || null,
    };
  } catch (err) {
    logger.warn({ err, userId }, 'Failed to read user WeChat config');
    return null;
  }
}

export function saveUserWeChatConfig(
  userId: string,
  next: Omit<UserWeChatConfig, 'updatedAt'>,
): UserWeChatConfig {
  const normalized: UserWeChatConfig = {
    botToken: normalizeSecret(next.botToken, 'botToken'),
    ilinkBotId: (next.ilinkBotId ?? '').trim(),
    baseUrl: next.baseUrl?.trim() || undefined,
    cdnBaseUrl: next.cdnBaseUrl?.trim() || undefined,
    getUpdatesBuf: next.getUpdatesBuf,
    bypassProxy: next.bypassProxy ?? true,
    enabled: next.enabled,
    updatedAt: new Date().toISOString(),
  };

  const payload: StoredWeChatProviderConfigV1 = {
    version: 1,
    ilinkBotId: normalized.ilinkBotId,
    baseUrl: normalized.baseUrl,
    cdnBaseUrl: normalized.cdnBaseUrl,
    getUpdatesBuf: normalized.getUpdatesBuf,
    bypassProxy: normalized.bypassProxy,
    enabled: normalized.enabled,
    updatedAt: normalized.updatedAt || new Date().toISOString(),
    secret: encryptChannelSecret<WeChatSecretPayload>({
      botToken: normalized.botToken,
    }),
  };

  const dir = userImDir(userId);
  fs.mkdirSync(dir, { recursive: true });
  const filePath = path.join(dir, 'wechat.json');
  writeSecretFile(filePath, JSON.stringify(payload, null, 2) + '\n');
  return normalized;
}

// ========== WhatsApp User IM Config ==========

export interface UserWhatsAppConfig {
  accountId: string;
  phoneNumber: string;
  enabled?: boolean;
  /** Whether the user has completed Baileys QR pairing (set by future PR) */
  paired?: boolean;
  updatedAt: string | null;
}

interface StoredWhatsAppProviderConfigV1 {
  version: 1;
  accountId: string;
  phoneNumber: string;
  enabled?: boolean;
  paired?: boolean;
  updatedAt: string;
}

export function getUserWhatsAppConfig(
  userId: string,
): UserWhatsAppConfig | null {
  const filePath = path.join(userImDir(userId), 'whatsapp.json');
  try {
    if (!fs.existsSync(filePath)) return null;
    const content = fs.readFileSync(filePath, 'utf-8');
    const parsed = JSON.parse(content) as Record<string, unknown>;
    if (parsed.version !== 1) return null;

    const stored = parsed as unknown as StoredWhatsAppProviderConfigV1;
    return {
      accountId: ((stored.accountId as string) ?? 'default').trim(),
      phoneNumber: ((stored.phoneNumber as string) ?? '').trim(),
      enabled: stored.enabled,
      paired: stored.paired,
      updatedAt: stored.updatedAt || null,
    };
  } catch (err) {
    logger.warn({ err, userId }, 'Failed to read user WhatsApp config');
    return null;
  }
}

export function saveUserWhatsAppConfig(
  userId: string,
  next: Omit<UserWhatsAppConfig, 'updatedAt'>,
): UserWhatsAppConfig {
  const normalized: UserWhatsAppConfig = {
    accountId: (next.accountId ?? 'default').trim() || 'default',
    phoneNumber: (next.phoneNumber ?? '').trim(),
    enabled: next.enabled,
    paired: next.paired,
    updatedAt: new Date().toISOString(),
  };

  const payload: StoredWhatsAppProviderConfigV1 = {
    version: 1,
    accountId: normalized.accountId,
    phoneNumber: normalized.phoneNumber,
    enabled: normalized.enabled,
    paired: normalized.paired,
    updatedAt: normalized.updatedAt || new Date().toISOString(),
  };

  const dir = userImDir(userId);
  fs.mkdirSync(dir, { recursive: true });
  const filePath = path.join(dir, 'whatsapp.json');
  writeSecretFile(filePath, JSON.stringify(payload, null, 2) + '\n');
  return normalized;
}

// ========== DingTalk User IM Config ==========

export function getUserDingTalkConfig(
  userId: string,
): UserDingTalkConfig | null {
  const filePath = path.join(userImDir(userId), 'dingtalk.json');
  try {
    if (!fs.existsSync(filePath)) return null;
    const content = fs.readFileSync(filePath, 'utf-8');
    const parsed = JSON.parse(content) as Record<string, unknown>;
    if (parsed.version !== 1) return null;

    const stored = parsed as unknown as StoredDingTalkProviderConfigV1;
    const secret = decryptChannelSecret<DingTalkSecretPayload>(stored.secret);
    return {
      clientId: ((stored.clientId as string) ?? '').trim(),
      clientSecret: secret.clientSecret,
      enabled: stored.enabled,
      streamingMode: stored.streamingMode === 'text' ? 'text' : 'card',
      updatedAt: stored.updatedAt || null,
    };
  } catch (err) {
    logger.warn({ err, userId }, 'Failed to read user DingTalk config');
    return null;
  }
}

export function saveUserDingTalkConfig(
  userId: string,
  next: Omit<UserDingTalkConfig, 'updatedAt'>,
): UserDingTalkConfig {
  const normalized: UserDingTalkConfig = {
    clientId: ((next.clientId as string) ?? '').trim(),
    clientSecret: normalizeSecret(next.clientSecret, 'clientSecret'),
    enabled: next.enabled,
    streamingMode: next.streamingMode === 'text' ? 'text' : 'card',
    updatedAt: new Date().toISOString(),
  };

  const payload: StoredDingTalkProviderConfigV1 = {
    version: 1,
    clientId: normalized.clientId,
    enabled: normalized.enabled,
    streamingMode: normalized.streamingMode === 'text' ? 'text' : 'card',
    updatedAt: normalized.updatedAt || new Date().toISOString(),
    secret: encryptChannelSecret<DingTalkSecretPayload>({
      clientSecret: normalized.clientSecret,
    }),
  };

  const dir = userImDir(userId);
  fs.mkdirSync(dir, { recursive: true });
  const filePath = path.join(dir, 'dingtalk.json');
  writeSecretFile(filePath, JSON.stringify(payload, null, 2) + '\n');
  return normalized;
}

// ========== Discord User IM Config ==========

export function getUserDiscordConfig(userId: string): UserDiscordConfig | null {
  const filePath = path.join(userImDir(userId), 'discord.json');
  try {
    if (!fs.existsSync(filePath)) return null;
    const content = fs.readFileSync(filePath, 'utf-8');
    const parsed = JSON.parse(content) as Record<string, unknown>;
    if (parsed.version !== 1) return null;

    const stored = parsed as unknown as StoredDiscordProviderConfigV1;
    const secret = decryptChannelSecret<DiscordSecretPayload>(stored.secret);
    return {
      botToken: secret.botToken,
      enabled: stored.enabled,
      streamingMode: stored.streamingMode === 'edit' ? 'edit' : 'off',
      updatedAt: stored.updatedAt || null,
    };
  } catch (err) {
    logger.warn({ err, userId }, 'Failed to read user Discord config');
    return null;
  }
}

export function saveUserDiscordConfig(
  userId: string,
  next: Omit<UserDiscordConfig, 'updatedAt'>,
): UserDiscordConfig {
  const normalized: UserDiscordConfig = {
    botToken: normalizeSecret(next.botToken, 'botToken'),
    enabled: next.enabled,
    streamingMode: next.streamingMode === 'edit' ? 'edit' : 'off',
    updatedAt: new Date().toISOString(),
  };

  const payload: StoredDiscordProviderConfigV1 = {
    version: 1,
    enabled: normalized.enabled,
    streamingMode: normalized.streamingMode,
    updatedAt: normalized.updatedAt || new Date().toISOString(),
    secret: encryptChannelSecret<DiscordSecretPayload>({
      botToken: normalized.botToken,
    }),
  };

  const dir = userImDir(userId);
  fs.mkdirSync(dir, { recursive: true });
  const filePath = path.join(dir, 'discord.json');
  writeSecretFile(filePath, JSON.stringify(payload, null, 2) + '\n');
  return normalized;
}

// ─── System settings (plain JSON, no encryption) ─────────────────

/**
 * 当前租户的设置文件路径。
 *
 * 🔴 **必须是函数，不能在模块加载时求值**。`configDir()` = `tenantConfigDir()`
 * = `currentTenant() ?? DEFAULT_TENANT_ID`，而模块加载期没有租户上下文 ——
 * 一旦写成 `const FILE = path.join(configDir(), …)`，常量就终生钉死在
 * `data/tenants/default/config/system-settings.json`：SaaS 下所有租户的
 * getSystemSettings() 都读 default 的文件，saveSystemSettings() 更会写穿到
 * default、影响全部租户（实测：default 目录不存在时直接 ENOENT 失败）。
 * 同文件其余配置路径（61-67 / 496 / 2340 / 2530）都是惰性箭头函数，
 * 这里是唯一漏网的跨行定义。教训见 config.ts sessionSecret 注释。
 */
const systemSettingsFile = (): string =>
  path.join(configDir(), 'system-settings.json');

/**
 * 设置缓存：**按文件路径键控**（路径含租户段，等价于按租户）。
 *
 * 不能退回单槽 `_settingsCache` + mtime：两个租户的设置文件若 mtimeMs 相同
 * （同毫秒创建，或文件系统时间粒度粗），单槽缓存会让 A 拿到 B 的设置。
 * 命中判定 = 路径（Map 键）+ mtime 双比较。
 */
const _settingsCacheByPath = new Map<
  string,
  { settings: SystemSettings; mtimeMs: number }
>();

export interface SystemSettings {
  containerTimeout: number;
  idleTimeout: number;
  containerMaxOutputSize: number;
  maxConcurrentContainers: number;
  maxLoginAttempts: number;
  loginLockoutMinutes: number;
  // Billing
  billingEnabled: boolean;
  billingMode: 'wallet_first';
  billingMinStartBalanceUsd: number;
  billingCurrency: string;
  billingCurrencyRate: number;
  // 积分系统（与旧 USD 钱包并行的新账本；上线矩阵 creditsEnabled=true 且
  // billingEnabled=false，避免双重扣费）
  creditsEnabled: boolean;
  /** 新客户注册赠送积分（默认 0 = 不赠送） */
  welcomeCredits: number;
  /**
   * 新客户注册自动播种演示业务数据。
   * 🔴 2026-11-25（docs/168 / A7）：默认已改为 **false**。原来默认 true，
   *    导致「库清干净 → 有人注册 → 假客户/假项目/假待办又长回来」。
   *    需要演示数据请显式打开本开关，或调 `POST /api/business/seed-demo`。
   */
  newCustomerAutoSeed: boolean;
  // 多席位体系（组织 + 席位 + 版本档位）
  /** 多席位灰度开关（默认 false）：关闭时 resolveUserOrg 返回 null、闸门回落
   *  一期口径，出问题可秒级回退；上线确认 true 且 creditsEnabled=true。 */
  multiseatEnabled: boolean;
  /** 免费体验版每日发放积分（默认 20，当日有效次日清零重发） */
  freeDailyCredits: number;
  /** 单席增购价（元）；2026-10-21 定稿：4980 */
  extraSeatPrice: number;
  /** 三档年费（元）；2026-10-21 定稿：标准 4980 / 升级 9980 / 旗舰 19800 */
  planPriceStandard: number;
  planPriceUpgrade: number;
  planPriceFlagship: number;
  // External Claude directory (admin only)
  externalClaudeDir: string;
  // 管理员纯宿主机模式：开启后，所有 active admin 拥有的 Workspace/任务
  // 都必须使用 host；普通成员仍保持 container 隔离。
  adminHostOnlyMode: boolean;
  // 默认主 Agent 是否继承宿主机 Claude 配置（仅 admin 生效）。
  mainAgentContextSource: 'managed' | 'host_claude';
  // 兼容旧版固定 token 阈值；新配置使用模型感知的百分比策略。
  mainAgentAutoCompactWindow: number;
  // 0 = 交给 SDK；50-90 = 按当前模型上下文窗口的百分比压缩。
  mainAgentAutoCompactPercentage: number;
  // 撞额度墙自动切模型：主模型在一轮里返回账号用量上限通知（如「You've reached
  // your Fable 5 limit」）时，用该模型（别名或完整 ID）在同一轮无缝重跑一次。
  // 空 = 关闭（保留原行为：把上限通知直接回给用户）。同一 OAuth 账号下不同模型有
  // 独立额度桶，因此 fable→opus 这类回退无需再配置第二个 provider。
  fallbackModel: string;
  // Plugin catalog 自动扫描：true（默认）= 启动 5s 后扫一次 + 每小时一次；
  // false = 关闭定时扫描，admin 仍可手点 POST /api/plugins/catalog/scan。
  // 适用于不希望本机私有 plugin 自动入共享 catalog 的环境。
  pluginAutoScan: boolean;
  // 端云分工（edge）T01：恢复凭证有效期（分钟）。D4 定稿：默认 30、云端可配置、
  // 同一申请内可一键重签（重签后旧凭证立即失效）。范围 5~1440 分钟。
  recoveryTicketTtlMinutes: number;
  // 端云分工（edge）T05：静态资源 CDN 基址（空=关闭，静态资源本机直出——默认零影响；
  // 设置后 /assets/*、/fonts/* 重写到 CDN 地址，需先跑 scripts/push-static-to-cdn.mjs
  // 推送产物；不绑定厂商，endpoint 参数化）
  cdnBaseUrl: string;
}

// Upper bound for the login lockout window. auth.ts reclaims login-attempt
// records on a fixed 24h TTL (its authoritative window check assumes the
// configured lockout never exceeds this); a larger value would let the cleanup
// timer drop a record mid-lockout, resetting the per-ip counter and letting an
// attacker resume brute-forcing by pausing ~24h. Every read path clamps to it,
// not just saveSystemSettings, so the env/file fallbacks can't bypass the cap.
const MAX_LOGIN_LOCKOUT_MINUTES = 1440;

const DEFAULT_SYSTEM_SETTINGS: SystemSettings = {
  containerTimeout: 1800000,
  idleTimeout: 1800000,
  containerMaxOutputSize: 10485760,
  maxConcurrentContainers: 20,
  maxLoginAttempts: 5,
  loginLockoutMinutes: 15,
  billingEnabled: false,
  billingMode: 'wallet_first',
  billingMinStartBalanceUsd: 0.01,
  billingCurrency: 'USD',
  billingCurrencyRate: 1,
  creditsEnabled: false,
  welcomeCredits: 0,
  newCustomerAutoSeed: false,
  multiseatEnabled: false,
  freeDailyCredits: 20,
  extraSeatPrice: 4980,
  planPriceStandard: 4980,
  planPriceUpgrade: 9980,
  planPriceFlagship: 19800,
  externalClaudeDir: '',
  adminHostOnlyMode: false,
  mainAgentContextSource: 'host_claude',
  mainAgentAutoCompactWindow: 0,
  mainAgentAutoCompactPercentage: 0,
  fallbackModel: '',
  pluginAutoScan: true,
  recoveryTicketTtlMinutes: 30,
  cdnBaseUrl: '',
};

type SystemSettingsSource = 'file' | 'env' | 'api';

function normalizeSystemSettings(
  raw: Record<string, unknown>,
  source: SystemSettingsSource,
): SystemSettings {
  const invalidFields = new Set<string>();
  const allowStringNumbers = source === 'env';

  const numberField = (
    key: keyof SystemSettings,
    fallback: number,
    min: number,
    max: number,
    integer = true,
  ): number => {
    const value = raw[key];
    if (value === undefined) return fallback;
    const parsed =
      typeof value === 'number'
        ? value
        : allowStringNumbers && typeof value === 'string' && value.trim()
          ? Number(value)
          : NaN;
    if (!Number.isFinite(parsed)) {
      invalidFields.add(String(key));
      return fallback;
    }
    const normalized = integer ? Math.floor(parsed) : parsed;
    const clamped = Math.min(max, Math.max(min, normalized));
    if (clamped !== parsed) invalidFields.add(String(key));
    return clamped;
  };

  const booleanField = (
    key: keyof SystemSettings,
    fallback: boolean,
  ): boolean => {
    const value = raw[key];
    if (value === undefined) return fallback;
    if (typeof value === 'boolean') return value;
    if (source === 'env' && value === 'true') return true;
    if (source === 'env' && value === 'false') return false;
    invalidFields.add(String(key));
    return fallback;
  };

  // Accept the former system-wide key as the main Agent default during upgrade.
  if (
    raw.mainAgentAutoCompactWindow === undefined &&
    raw.autoCompactWindow !== undefined
  ) {
    raw.mainAgentAutoCompactWindow = raw.autoCompactWindow;
  }
  const mainAgentAutoCompactRaw = numberField(
    'mainAgentAutoCompactWindow',
    DEFAULT_SYSTEM_SETTINGS.mainAgentAutoCompactWindow,
    0,
    1_000_000,
  );
  const mainAgentAutoCompactWindow =
    mainAgentAutoCompactRaw === 0
      ? 0
      : Math.max(100_000, mainAgentAutoCompactRaw);
  if (mainAgentAutoCompactWindow !== mainAgentAutoCompactRaw) {
    invalidFields.add('mainAgentAutoCompactWindow');
  }
  const mainAgentAutoCompactPercentageRaw = numberField(
    'mainAgentAutoCompactPercentage',
    DEFAULT_SYSTEM_SETTINGS.mainAgentAutoCompactPercentage,
    0,
    90,
  );
  const mainAgentAutoCompactPercentage =
    mainAgentAutoCompactPercentageRaw === 0
      ? 0
      : Math.max(50, mainAgentAutoCompactPercentageRaw);
  if (mainAgentAutoCompactPercentage !== mainAgentAutoCompactPercentageRaw) {
    invalidFields.add('mainAgentAutoCompactPercentage');
  }

  let fallbackModel = DEFAULT_SYSTEM_SETTINGS.fallbackModel;  if (raw.fallbackModel !== undefined) {
    if (typeof raw.fallbackModel === 'string') {
      // 空字符串合法（= 关闭撞墙自动切模型），仅去空白并限长。
      fallbackModel = raw.fallbackModel.trim().slice(0, 64);
    } else {
      invalidFields.add('fallbackModel');
    }
  }

  // 【T05】静态资源 CDN 基址：空=关闭（默认零影响）；合法值必须是 http(s) URL
  let cdnBaseUrl = DEFAULT_SYSTEM_SETTINGS.cdnBaseUrl;
  if (raw.cdnBaseUrl !== undefined) {
    if (typeof raw.cdnBaseUrl !== 'string') {
      invalidFields.add('cdnBaseUrl');
    } else {
      const candidate = raw.cdnBaseUrl.trim().replace(/\/+$/, '').slice(0, 512);
      if (!candidate) {
        cdnBaseUrl = ''; // 空串=显式关闭
      } else {
        try {
          const parsed = new URL(candidate);
          if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') throw new Error('bad protocol');
          cdnBaseUrl = candidate;
        } catch {
          invalidFields.add('cdnBaseUrl');
        }
      }
    }
  }

  let billingCurrency = DEFAULT_SYSTEM_SETTINGS.billingCurrency;
  if (raw.billingCurrency !== undefined) {
    if (
      typeof raw.billingCurrency === 'string' &&
      raw.billingCurrency.trim().length >= 1 &&
      raw.billingCurrency.trim().length <= 10
    ) {
      billingCurrency = raw.billingCurrency.trim();
    } else {
      invalidFields.add('billingCurrency');
    }
  }

  let externalClaudeDir = DEFAULT_SYSTEM_SETTINGS.externalClaudeDir;
  if (raw.externalClaudeDir !== undefined) {
    if (typeof raw.externalClaudeDir !== 'string') {
      invalidFields.add('externalClaudeDir');
    } else {
      const candidate = raw.externalClaudeDir.trim();
      if (candidate) {
        try {
          const resolved = fs.realpathSync(candidate);
          if (
            !path.isAbsolute(candidate) ||
            !fs.statSync(resolved).isDirectory()
          ) {
            invalidFields.add('externalClaudeDir');
          } else {
            externalClaudeDir = resolved;
          }
        } catch {
          invalidFields.add('externalClaudeDir');
        }
      }
    }
  }

  let mainAgentContextSource = DEFAULT_SYSTEM_SETTINGS.mainAgentContextSource;
  if (raw.mainAgentContextSource !== undefined) {
    if (
      raw.mainAgentContextSource === 'managed' ||
      raw.mainAgentContextSource === 'host_claude'
    ) {
      mainAgentContextSource = raw.mainAgentContextSource;
    } else {
      invalidFields.add('mainAgentContextSource');
    }
  }

  const normalized: SystemSettings = {
    containerTimeout: numberField(
      'containerTimeout',
      DEFAULT_SYSTEM_SETTINGS.containerTimeout,
      60_000,
      86_400_000,
    ),
    idleTimeout: numberField(
      'idleTimeout',
      DEFAULT_SYSTEM_SETTINGS.idleTimeout,
      60_000,
      86_400_000,
    ),
    containerMaxOutputSize: numberField(
      'containerMaxOutputSize',
      DEFAULT_SYSTEM_SETTINGS.containerMaxOutputSize,
      1_048_576,
      104_857_600,
    ),
    maxConcurrentContainers: numberField(
      'maxConcurrentContainers',
      DEFAULT_SYSTEM_SETTINGS.maxConcurrentContainers,
      1,
      100,
    ),
    maxLoginAttempts: numberField(
      'maxLoginAttempts',
      DEFAULT_SYSTEM_SETTINGS.maxLoginAttempts,
      1,
      100,
    ),
    loginLockoutMinutes: numberField(
      'loginLockoutMinutes',
      DEFAULT_SYSTEM_SETTINGS.loginLockoutMinutes,
      1,
      MAX_LOGIN_LOCKOUT_MINUTES,
    ),
    billingEnabled: booleanField(
      'billingEnabled',
      DEFAULT_SYSTEM_SETTINGS.billingEnabled,
    ),
    billingMode: 'wallet_first',
    billingMinStartBalanceUsd: numberField(
      'billingMinStartBalanceUsd',
      DEFAULT_SYSTEM_SETTINGS.billingMinStartBalanceUsd,
      0,
      1_000_000,
      false,
    ),
    billingCurrency,
    billingCurrencyRate: numberField(
      'billingCurrencyRate',
      DEFAULT_SYSTEM_SETTINGS.billingCurrencyRate,
      0.0001,
      1_000_000,
      false,
    ),
    creditsEnabled: booleanField(
      'creditsEnabled',
      DEFAULT_SYSTEM_SETTINGS.creditsEnabled,
    ),
    welcomeCredits: numberField(
      'welcomeCredits',
      DEFAULT_SYSTEM_SETTINGS.welcomeCredits,
      0,
      1_000_000,
      false,
    ),
    newCustomerAutoSeed: booleanField(
      'newCustomerAutoSeed',
      DEFAULT_SYSTEM_SETTINGS.newCustomerAutoSeed,
    ),
    multiseatEnabled: booleanField(
      'multiseatEnabled',
      DEFAULT_SYSTEM_SETTINGS.multiseatEnabled,
    ),
    freeDailyCredits: numberField(
      'freeDailyCredits',
      DEFAULT_SYSTEM_SETTINGS.freeDailyCredits,
      0,
      100_000,
      false,
    ),
    extraSeatPrice: numberField(
      'extraSeatPrice',
      DEFAULT_SYSTEM_SETTINGS.extraSeatPrice,
      0,
      10_000_000,
      false,
    ),
    planPriceStandard: numberField(
      'planPriceStandard',
      DEFAULT_SYSTEM_SETTINGS.planPriceStandard,
      0,
      10_000_000,
      false,
    ),
    planPriceUpgrade: numberField(
      'planPriceUpgrade',
      DEFAULT_SYSTEM_SETTINGS.planPriceUpgrade,
      0,
      10_000_000,
      false,
    ),
    planPriceFlagship: numberField(
      'planPriceFlagship',
      DEFAULT_SYSTEM_SETTINGS.planPriceFlagship,
      0,
      10_000_000,
      false,
    ),
    externalClaudeDir,
    adminHostOnlyMode: booleanField(
      'adminHostOnlyMode',
      DEFAULT_SYSTEM_SETTINGS.adminHostOnlyMode,
    ),
    mainAgentContextSource,
    mainAgentAutoCompactWindow:
      mainAgentAutoCompactPercentage > 0 ? 0 : mainAgentAutoCompactWindow,
    mainAgentAutoCompactPercentage,
    fallbackModel,
    pluginAutoScan: booleanField(
      'pluginAutoScan',
      DEFAULT_SYSTEM_SETTINGS.pluginAutoScan,
    ),
    recoveryTicketTtlMinutes: numberField(
      'recoveryTicketTtlMinutes',
      DEFAULT_SYSTEM_SETTINGS.recoveryTicketTtlMinutes,
      5,
      1440,
    ),
    cdnBaseUrl,
  };

  if (invalidFields.size > 0) {
    logger.warn(
      { source, invalidFields: Array.from(invalidFields).sort() },
      'Normalized invalid system settings',
    );
  }
  return normalized;
}

// In-memory cache 见文件上方 `_settingsCacheByPath`（按租户路径键控），
// 避免热路径同步 I/O：stdout data handler、队列容量检查都会调这里。

function readSystemSettingsFromFile(
  settingsPath: string,
): SystemSettings | null {
  if (!fs.existsSync(settingsPath)) return null;
  const raw = JSON.parse(
    fs.readFileSync(settingsPath, 'utf-8'),
  ) as Record<string, unknown>;
  return normalizeSystemSettings(raw, 'file');
}

function buildEnvFallbackSettings(): SystemSettings {
  return normalizeSystemSettings(
    {
      containerTimeout: process.env.CONTAINER_TIMEOUT,
      idleTimeout: process.env.IDLE_TIMEOUT,
      containerMaxOutputSize: process.env.CONTAINER_MAX_OUTPUT_SIZE,
      maxConcurrentContainers: process.env.MAX_CONCURRENT_CONTAINERS,
      maxLoginAttempts: process.env.MAX_LOGIN_ATTEMPTS,
      loginLockoutMinutes: process.env.LOGIN_LOCKOUT_MINUTES,
      billingEnabled: process.env.BILLING_ENABLED,
      billingMinStartBalanceUsd: process.env.BILLING_MIN_START_BALANCE_USD,
      billingCurrency: process.env.BILLING_CURRENCY,
      billingCurrencyRate: process.env.BILLING_CURRENCY_RATE,
      creditsEnabled: process.env.CREDITS_ENABLED,
      welcomeCredits: process.env.WELCOME_CREDITS,
      newCustomerAutoSeed: process.env.NEW_CUSTOMER_AUTO_SEED,
      multiseatEnabled: process.env.MULTISEAT_ENABLED,
      freeDailyCredits: process.env.FREE_DAILY_CREDITS,
      extraSeatPrice: process.env.EXTRA_SEAT_PRICE,
      planPriceStandard: process.env.PLAN_PRICE_STANDARD,
      planPriceUpgrade: process.env.PLAN_PRICE_UPGRADE,
      planPriceFlagship: process.env.PLAN_PRICE_FLAGSHIP,
      externalClaudeDir: process.env.EXTERNAL_CLAUDE_DIR,
      adminHostOnlyMode: process.env.ADMIN_HOST_ONLY_MODE,
      mainAgentContextSource: process.env.MAIN_AGENT_CONTEXT_SOURCE,
      mainAgentAutoCompactWindow:
        process.env.MAIN_AGENT_AUTO_COMPACT_WINDOW ??
        process.env.AUTO_COMPACT_WINDOW,
      mainAgentAutoCompactPercentage:
        process.env.MAIN_AGENT_AUTO_COMPACT_PERCENTAGE ??
        process.env.AUTO_COMPACT_PERCENTAGE,
      fallbackModel: process.env.FALLBACK_MODEL,
      pluginAutoScan: process.env.PLUGIN_AUTO_SCAN,
      cdnBaseUrl: process.env.SANSHI_CDN_BASE_URL,
    },
    'env',
  );
}

export function getSystemSettings(): SystemSettings {
  const settingsPath = systemSettingsFile();
  // Fast path: return cached value if this tenant's file hasn't changed (single stat)
  const cached = _settingsCacheByPath.get(settingsPath);
  if (cached) {
    try {
      const mtimeMs = fs.statSync(settingsPath).mtimeMs;
      if (mtimeMs === cached.mtimeMs) return cached.settings;
    } catch {
      return cached.settings; // file gone or stat failed — cached value is still valid
    }
  }

  // 1. Try reading from file
  try {
    const settings = readSystemSettingsFromFile(settingsPath);
    if (settings) {
      let mtimeMs = 0;
      try {
        mtimeMs = fs.statSync(settingsPath).mtimeMs;
      } catch {
        /* ignore */
      }
      _settingsCacheByPath.set(settingsPath, { settings, mtimeMs });
      return settings;
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      logger.warn(
        { err },
        'Failed to read system settings, falling back to env/defaults',
      );
    }
  }

  // 2. Fall back to env vars, then hardcoded defaults
  const settings = buildEnvFallbackSettings();
  // no file — mtimeMs=0 so the next call re-stats and picks up a newly created file
  _settingsCacheByPath.set(settingsPath, { settings, mtimeMs: 0 });
  return settings;
}

/**
 * One-time compatibility input for migrating the former system-wide compact
 * threshold into Agent profiles. New runtime reads must use Agent policy.
 */
export function getLegacySystemAutoCompactWindow(): number | undefined {
  let value: unknown = process.env.AUTO_COMPACT_WINDOW;
  const settingsPath = systemSettingsFile();
  try {
    if (fs.existsSync(settingsPath)) {
      const raw = JSON.parse(
        fs.readFileSync(settingsPath, 'utf-8'),
      ) as Record<string, unknown>;
      if (raw.autoCompactWindow !== undefined) value = raw.autoCompactWindow;
    }
  } catch (err) {
    logger.warn({ err }, 'Failed to read legacy auto compact setting');
  }
  const parsed =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim()
        ? Number(value)
        : NaN;
  if (!Number.isFinite(parsed) || parsed <= 0) return undefined;
  return Math.min(1_000_000, Math.max(100_000, Math.floor(parsed)));
}

/** 获取生效的外部 Claude 目录（externalClaudeDir 空时 fallback 到 ~/.claude） */
export function getEffectiveExternalDir(): string {
  const settings = getSystemSettings();
  return settings.externalClaudeDir || path.join(os.homedir(), '.claude');
}

export function saveSystemSettings(
  partial: Partial<SystemSettings>,
): SystemSettings {
  const existing = getSystemSettings();
  const merged = normalizeSystemSettings({ ...existing, ...partial }, 'api');

  const settingsPath = systemSettingsFile();
  fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
  const tmp = `${settingsPath}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(merged, null, 2) + '\n', 'utf-8');
  fs.renameSync(tmp, settingsPath);

  // Update in-memory cache immediately（只更新本租户路径的条目）
  let mtimeMs = 0;
  try {
    mtimeMs = fs.statSync(settingsPath).mtimeMs;
  } catch {
    /* ignore */
  }
  _settingsCacheByPath.set(settingsPath, { settings: merged, mtimeMs });

  return merged;
}

// ─── OAuth Usage Types ─────────────────────────────────────────────────────

const MAX_OAUTH_MODEL_WINDOWS = 32;
const MAX_OAUTH_MODEL_LABEL_LENGTH = 100;

function parseNullableFiniteNumber(value: unknown): number | null | undefined {
  if (value === null) return null;
  return typeof value === 'number' && Number.isFinite(value)
    ? value
    : undefined;
}

function parseNullableResetAt(value: unknown): string | null | undefined {
  if (value === null) return null;
  if (typeof value === 'string' && value.trim()) return value;
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    const milliseconds = value < 1e11 ? value * 1000 : value;
    const parsed = new Date(milliseconds);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  }
  return undefined;
}

/**
 * 解析 OAuth usage bucket 对象
 * 运行时类型守卫，验证 API 响应结构
 */
export function parseOAuthUsageBucket(v: unknown): OAuthUsageBucket | null {
  if (!v || typeof v !== 'object') return null;
  const obj = v as Record<string, unknown>;
  const utilization = parseNullableFiniteNumber(obj.utilization);
  const resetsAt = parseNullableResetAt(obj.resets_at);
  if (utilization === undefined && resetsAt === undefined) return null;
  return {
    utilization: utilization === undefined ? null : utilization,
    resets_at: resetsAt === undefined ? null : resetsAt,
  };
}

export function parseOAuthExtraUsage(v: unknown): OAuthExtraUsage | null {
  if (!v || typeof v !== 'object') return null;
  const obj = v as Record<string, unknown>;
  if (typeof obj.is_enabled !== 'boolean') return null;
  const monthlyLimit = parseNullableFiniteNumber(obj.monthly_limit);
  const usedCredits = parseNullableFiniteNumber(obj.used_credits);
  const utilization = parseNullableFiniteNumber(obj.utilization);
  const currency =
    obj.currency === null
      ? null
      : typeof obj.currency === 'string' && obj.currency.trim().length <= 16
        ? obj.currency.trim()
        : null;
  return {
    is_enabled: obj.is_enabled,
    monthly_limit: monthlyLimit === undefined ? null : monthlyLimit,
    used_credits: usedCredits === undefined ? null : usedCredits,
    utilization: utilization === undefined ? null : utilization,
    currency,
  };
}

function parseOAuthModelWindow(v: unknown): OAuthModelUsageBucket | null {
  if (!v || typeof v !== 'object') return null;
  const obj = v as Record<string, unknown>;
  const displayName =
    typeof obj.display_name === 'string' ? obj.display_name.trim() : '';
  if (!displayName || displayName.length > MAX_OAUTH_MODEL_LABEL_LENGTH)
    return null;
  const bucket = parseOAuthUsageBucket(obj);
  return bucket ? { display_name: displayName, ...bucket } : null;
}

/**
 * Project dynamic weekly model windows from either the current SDK shape
 * (`model_scoped`) or the raw OAuth endpoint's `limits[]` shape. The endpoint
 * owns the labels; HappyClaw deliberately does not invent fields such as
 * `seven_day_sonnet_max`.
 */
export function parseOAuthModelWindows(raw: unknown): OAuthModelUsageBucket[] {
  if (!raw || typeof raw !== 'object') return [];
  const obj = raw as Record<string, unknown>;
  const projected: OAuthModelUsageBucket[] = [];

  if (Array.isArray(obj.model_scoped)) {
    for (const candidate of obj.model_scoped) {
      const bucket = parseOAuthModelWindow(candidate);
      if (bucket) projected.push(bucket);
      if (projected.length >= MAX_OAUTH_MODEL_WINDOWS) break;
    }
  } else if (Array.isArray(obj.limits)) {
    for (const candidate of obj.limits) {
      if (!candidate || typeof candidate !== 'object') continue;
      const limit = candidate as Record<string, unknown>;
      if (limit.kind !== 'weekly_scoped') continue;
      const scope = limit.scope;
      if (!scope || typeof scope !== 'object') continue;
      const model = (scope as Record<string, unknown>).model;
      if (!model || typeof model !== 'object') continue;
      const displayName = (model as Record<string, unknown>).display_name;
      const bucket = parseOAuthModelWindow({
        display_name: displayName,
        utilization: limit.percent,
        resets_at: limit.resets_at,
      });
      if (bucket) projected.push(bucket);
      if (projected.length >= MAX_OAUTH_MODEL_WINDOWS) break;
    }
  }

  const unique = new Map<string, OAuthModelUsageBucket>();
  for (const bucket of projected) {
    const key = bucket.display_name.toLowerCase();
    if (!unique.has(key)) unique.set(key, bucket);
  }
  return [...unique.values()];
}

/**
 * Whether an upstream body contains a recognized usage snapshot. A 200 body
 * can still be an in-band error (`{ error: ... }`) or an unrelated object;
 * those responses must not replace the last known snapshot with empty data.
 */
export function hasOAuthUsageSignals(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const obj = raw as Record<string, unknown>;
  for (const key of [
    'five_hour',
    'seven_day',
    'seven_day_oauth_apps',
    'seven_day_opus',
    'seven_day_sonnet',
  ]) {
    if (!Object.prototype.hasOwnProperty.call(obj, key)) continue;
    if (obj[key] === null || parseOAuthUsageBucket(obj[key]) !== null) {
      return true;
    }
  }
  if (Object.prototype.hasOwnProperty.call(obj, 'extra_usage')) {
    if (
      obj.extra_usage === null ||
      parseOAuthExtraUsage(obj.extra_usage) !== null
    ) {
      return true;
    }
  }
  if (
    Object.prototype.hasOwnProperty.call(obj, 'model_scoped') &&
    Array.isArray(obj.model_scoped)
  ) {
    return true;
  }
  return (
    Object.prototype.hasOwnProperty.call(obj, 'limits') &&
    Array.isArray(obj.limits)
  );
}

export function parseOAuthUsageResponse(raw: unknown): OAuthUsageResponse {
  const obj =
    raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return {
    five_hour: parseOAuthUsageBucket(obj.five_hour),
    seven_day: parseOAuthUsageBucket(obj.seven_day),
    seven_day_oauth_apps: parseOAuthUsageBucket(obj.seven_day_oauth_apps),
    seven_day_opus: parseOAuthUsageBucket(obj.seven_day_opus),
    seven_day_sonnet: parseOAuthUsageBucket(obj.seven_day_sonnet),
    model_scoped: parseOAuthModelWindows(obj),
    extra_usage: parseOAuthExtraUsage(obj.extra_usage),
  };
}
