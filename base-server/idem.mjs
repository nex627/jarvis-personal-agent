/**
 * 幂等（docs/weave/67 号 §二）
 *
 * 用户双击保存、网络重试、多标签页——同一次修改被写两遍。字段写多数无害，
 * 但一旦支持"新建单据"，重复建单就是脏数据。所以从写入口就锁住。
 *
 * 契约：
 *   同一 X-Idempotency-Key + 同一 body → 直接返回上次结果，不重复写底座
 *   同一 key + 不同 body        → 409 IDEMPOTENCY_CONFLICT（前端 key 复用错了）
 *   不带 key                    → 照常处理，响应头回 Warning: no-idempotency-key
 *
 * 落点 data/idem/<app>/<key>.json，TTL 24h。
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// IDEM_DIR 可覆盖：副本演练用（理由同 audit.mjs）
const IDEM_DIR = process.env.IDEM_DIR
  ? path.resolve(process.env.IDEM_DIR)
  : path.join(ROOT, 'data', 'idem');
const TTL_MS = Number(process.env.IDEM_TTL_MS || 24 * 3600_000);
const BUSY_MS = Number(process.env.IDEM_BUSY_MS || 60_000);

/** 只接受安全字符，防 ../ 穿越 */
const KEY_RE = /^[A-Za-z0-9._:-]{8,128}$/;

export function validKey(key) {
  return typeof key === 'string' && KEY_RE.test(key);
}

/** body 规范化后取 hash：同一意图必须算出同一个值，否则永远误判冲突 */
export function hashBody(body) {
  const stable = (v) => {
    if (v === null || typeof v !== 'object') return v;
    if (Array.isArray(v)) return v.map(stable);
    return Object.keys(v).sort().reduce((acc, k) => { acc[k] = stable(v[k]); return acc; }, {});
  };
  return createHash('sha256').update(JSON.stringify(stable(body ?? {}))).digest('hex').slice(0, 32);
}

function fileOf(app, key) {
  const safeApp = /^[a-z0-9_-]+$/.test(String(app)) ? String(app) : 'unknown';
  return path.join(IDEM_DIR, safeApp, `${key}.json`);
}

function readRec(file) {
  try {
    const rec = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (Date.now() - Date.parse(rec.at) > TTL_MS) return null;
    return rec;
  } catch {
    return null;
  }
}

/**
 * 进入一次写请求。
 * @returns {{state:'fresh'|'replay'|'conflict'|'busy', response?:object, rec?:object}}
 */
export function begin(app, key, body) {
  if (!validKey(key)) return { state: 'fresh' }; // 非法 key 视同没带，不阻断业务
  const file = fileOf(app, key);
  const rec = readRec(file);
  const h = hashBody(body);
  if (rec) {
    if (rec.bodyHash !== h) return { state: 'conflict', rec };
    if (rec.status === 'in_progress' && Date.now() - Date.parse(rec.at) < BUSY_MS) return { state: 'busy', rec };
    if (rec.status === 'done') return { state: 'replay', response: rec.response, rec };
  }
  // 占位：并发同 key 的第二个请求会看到 in_progress
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ status: 'in_progress', bodyHash: h, at: new Date().toISOString() }), 'utf8');
  } catch (e) {
    console.error('[idem] 占位失败:', e.message);
  }
  return { state: 'fresh', bodyHash: h };
}

/** 完成：把响应存下来供后续重放 */
export function finish(app, key, bodyHash, response) {
  if (!validKey(key)) return;
  try {
    const file = fileOf(app, key);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ status: 'done', bodyHash, at: new Date().toISOString(), response }), 'utf8');
  } catch (e) {
    console.error('[idem] 结果落盘失败:', e.message);
  }
}

/** 失败时释放占位，允许同一 key 重试（写失败不该被当成"已完成"） */
export function release(app, key) {
  if (!validKey(key)) return;
  try { fs.rmSync(fileOf(app, key), { force: true }); } catch { /* noop */ }
}

/** 启动清理过期记录 */
export function gc() {
  let removed = 0;
  try {
    if (!fs.existsSync(IDEM_DIR)) return { removed };
    for (const app of fs.readdirSync(IDEM_DIR)) {
      const dir = path.join(IDEM_DIR, app);
      if (!fs.statSync(dir).isDirectory()) continue;
      for (const f of fs.readdirSync(dir)) {
        if (!f.endsWith('.json')) continue;
        const p = path.join(dir, f);
        const rec = readRec(p);
        if (!rec) { fs.rmSync(p, { force: true }); removed += 1; }
      }
    }
  } catch (e) {
    console.error('[idem] 清理失败:', e.message);
  }
  return { removed };
}

export const paths = { IDEM_DIR };
