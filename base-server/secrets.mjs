/**
 * 本地 DEV 密钥加载器 · 单一权威来源
 *
 * 背景（实测 2026-11-13）：Node 的 --env-file 不会覆盖 process.env 里已存在的
 * 同名变量。机器上原本注入了另一个 DEEPSEEK_API_KEY，结果「以为在用新 key，
 * 实际用的是旧 key」，而且界面完全看不出来。靠启动命令记顺序必定再犯。
 *
 * 所以定死一条优先级：
 *   1. SECRETS_FILE=off / none  → 完全不加载，纯 mock（测试用）
 *   2. SECRETS_FILE=<路径>      → 用指定文件，并强制覆盖同名环境变量
 *   3. 默认                    → config/secrets.local.env，强制覆盖同名环境变量
 *   4. 文件不存在              → 不注入任何 key；provider 保持 mock
 *
 * 「强制覆盖」是刻意的：本地 DEV 实例只认自己目录里那一份。
 * 该文件由 .gitignore 排除，不入库、不回灌、不进日志、不进前端。
 * 本文件与 model.mjs 一样不出现任何密钥字面量（守卫 D8）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function loadLocalSecrets() {
  const requested = String(process.env.SECRETS_FILE || 'config/secrets.local.env').trim();
  if (['off', 'none', '0', 'false'].includes(requested.toLowerCase())) {
    return { loaded: false, source: null, count: 0, reason: 'SECRETS_FILE=off' };
  }
  const abs = path.isAbsolute(requested) ? requested : path.join(root, requested);
  if (!fs.existsSync(abs)) {
    return { loaded: false, source: null, count: 0, reason: 'secrets 文件不存在，保持 mock' };
  }

  let count = 0;
  const text = fs.readFileSync(abs, 'utf8');
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const i = line.indexOf('=');
    if (i < 1) continue;
    const key = line.slice(0, i).trim();
    let value = line.slice(i + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    if (!/^[A-Z][A-Z0-9_]*$/.test(key)) continue;
    process.env[key] = value;          // 显式覆盖：本地文件优先于系统注入
    count++;
  }
  return { loaded: true, source: requested, count, reason: null };
}
