/**
 * 组织数据密钥（ODK）服务（主设计 §1.3 Q5 定稿 / §2.1）。
 *
 *   - ODK：per-org 随机 32B 数据密钥；由部署主密钥（env SANSHI_DATA_MASTER_KEY）
 *     wrap 后存 client_orgs.chat_enc_kv（JSON：{v,kid,iv,tag,ct}）；
 *   - encPayload/seal：AES-256-GCM 静态加密（密文形态与客户端 keystore v1 一致，
 *     但密钥体系独立——云端 ODK vs 本地 DEK）；
 *   - nameBlindIdx：HMAC-SHA256(ODK, normalize(name)) 精确搜索盲索引；
 *   - kid 版本管理：wrap 体带 kid，二期组织自持密钥时按 kid 路由解密。
 *
 * 红线：ODK 明文只存在进程内存；日志永不含密钥材料。
 */

import { dataDirPath } from '../.././config.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getDb } from '../../db.js';

export interface EncPayload {
  v: 1;
  alg: 'aes-256-gcm';
  kid: string;
  iv: string;
  tag: string;
  ct: string;
}

interface OrgKeyRecord {
  odk: Buffer;
  kid: string;
}

/** 进程内 ODK 缓存（org_id → 解开的密钥） */
const odkCache = new Map<string, OrgKeyRecord>();

/** 部署主密钥（32B hex/bytes；缺省时惰性生成并落 data/.master-key 保证可重启） */
function masterKey(): Buffer {
  const fromEnv = process.env.SANSHI_DATA_MASTER_KEY;
  if (fromEnv) {
    const buf = /^[0-9a-f]{64}$/i.test(fromEnv) ? Buffer.from(fromEnv, 'hex') : Buffer.from(fromEnv, 'utf8');
    if (buf.length >= 32) return buf.subarray(0, 32);
    throw new Error('SANSHI_DATA_MASTER_KEY 至少 32 字节（64 位 hex）');
  }
  // 自托管兜底：文件主密钥（首次生成；SaaS 部署应显式配 env）
  const STORE_DIR = (process.env.SANSHI_STORE_DIR as string | undefined) ?? path.join(process.cwd(), 'data');
  const keyFile = dataDirPath('db', '.master-key');
  fs.mkdirSync(STORE_DIR, { recursive: true });
  if (fs.existsSync(keyFile)) {
    const existing = fs.readFileSync(keyFile);
    if (existing.length === 32) return existing;
  }
  const fresh = crypto.randomBytes(32);
  fs.writeFileSync(keyFile, fresh, { mode: 0o600 });
  hardenKeyFileAcl(keyFile);
  return fresh;
}

/**
 * R1（2026-10-21 QA）：Windows 下 POSIX mode 不生效（实际 666）。
 * 主密钥文件生成后立即用 icacls 收紧：切断继承、只留当前用户与 SYSTEM。
 * 非 Windows / icacls 失败静默跳过（不影响主流程；Linux/macOS 的 0600 已足够）。
 */
function hardenKeyFileAcl(keyFile: string): void {
  if (process.platform !== 'win32') return;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { execSync } = require('node:child_process') as typeof import('node:child_process');
    execSync(`icacls "${keyFile}" /inheritance:r`, { stdio: 'pipe' });
    execSync(`icacls "${keyFile}" /grant:r "%USERNAME%:F" /grant:r "SYSTEM:F"`, {
      stdio: 'pipe',
    });
  } catch {
    // ACL 收紧失败不阻塞启动；文件仍受 %USERPROFILE% 默认 ACL 保护
  }
}

function wrapOdk(odk: Buffer, kid: string): EncPayload {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', masterKey(), iv);
  cipher.setAAD(Buffer.from(`odk:${kid}`, 'utf8'));
  const ct = Buffer.concat([cipher.update(odk), cipher.final()]);
  return {
    v: 1, alg: 'aes-256-gcm', kid,
    iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'),
    ct: ct.toString('base64'),
  };
}

function unwrapOdk(payload: EncPayload): Buffer {
  const decipher = crypto.createDecipheriv('aes-256-gcm', masterKey(), Buffer.from(payload.iv, 'base64'));
  decipher.setAAD(Buffer.from(`odk:${payload.kid}`, 'utf8'));
  decipher.setAuthTag(Buffer.from(payload.tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(payload.ct, 'base64')), decipher.final()]);
}

/** 取组织 ODK（惰性生成 + wrap 落库 + 进程缓存）。组织不存在抛错。 */
export function getOrgOdk(orgId: string): OrgKeyRecord {
  const cached = odkCache.get(orgId);
  if (cached) return cached;

  const row = getDb()
    .prepare('SELECT chat_enc_kv FROM client_orgs WHERE id = ?')
    .get(orgId) as { chat_enc_kv: string | null } | undefined;
  if (!row) throw new Error(`组织不存在：${orgId}`);

  if (row.chat_enc_kv) {
    const payload = JSON.parse(row.chat_enc_kv) as EncPayload;
    const record: OrgKeyRecord = { odk: unwrapOdk(payload), kid: payload.kid };
    odkCache.set(orgId, record);
    return record;
  }
  // 首次：生成 ODK + kid（odk-<8hex>）并 wrap 落库
  const odk = crypto.randomBytes(32);
  const kid = `odk-${crypto.randomBytes(4).toString('hex')}`;
  const payload = wrapOdk(odk, kid);
  getDb()
    .prepare('UPDATE client_orgs SET chat_enc_kv = ?, updated_at = ? WHERE id = ?')
    .run(JSON.stringify(payload), new Date().toISOString(), orgId);
  const record: OrgKeyRecord = { odk, kid };
  odkCache.set(orgId, record);
  return record;
}

/** 加密任意明文（组织域；kid 进密文支持二期轮换） */
export function sealOrgData(orgId: string, plaintext: string | Buffer): EncPayload {
  const { odk, kid } = getOrgOdk(orgId);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', odk, iv);
  const data = Buffer.isBuffer(plaintext) ? plaintext : Buffer.from(plaintext, 'utf8');
  const ct = Buffer.concat([cipher.update(data), cipher.final()]);
  return {
    v: 1, alg: 'aes-256-gcm', kid,
    iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'),
    ct: ct.toString('base64'),
  };
}

/** 解密（kid 不匹配当前 ODK 时抛错——轮换迁移期由调用方按 kid 处理，一期单 kid） */
export function openOrgData(orgId: string, payload: EncPayload): Buffer {
  const { odk } = getOrgOdk(orgId);
  const decipher = crypto.createDecipheriv('aes-256-gcm', odk, Buffer.from(payload.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(payload.tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(payload.ct, 'base64')), decipher.final()]);
}

/** 字符串便捷封装 */
export function sealText(orgId: string, text: string): string {
  return JSON.stringify(sealOrgData(orgId, text));
}
export function openText(orgId: string, sealed: string): string {
  return openOrgData(orgId, JSON.parse(sealed) as EncPayload).toString('utf8');
}

/** 搜索名归一（去空白/全半角/大小写；盲索引与查询共用） */
export function normalizeSearchName(name: string): string {
  return String(name ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '')
    .replace(/[\uff01-\uff5e]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0));
}

/** 客户名精确搜索盲索引：HMAC-SHA256(ODK, normalize(name)) hex */
export function nameBlindIdx(orgId: string, name: string): string {
  const { odk } = getOrgOdk(orgId);
  return crypto.createHmac('sha256', odk).update(normalizeSearchName(name)).digest('hex');
}

/** 进程缓存失效（测试/密钥轮换后台任务用） */
export function invalidateOrgCryptoCache(orgId?: string): void {
  if (orgId) odkCache.delete(orgId);
  else odkCache.clear();
}
