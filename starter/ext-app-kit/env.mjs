/**
 * 极简 .env 读写（零依赖）。
 *
 * 之所以不装 dotenv：这个接入包要能被对方直接拷进任何 Node 项目，
 * 少一个依赖就少一次「装不上」的借口。
 */
import fs from 'node:fs';

/** 解析 .env 文本 → 对象。支持 # 注释、KEY=VALUE、值两侧引号。 */
export function parseEnv(text) {
  const out = {};
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const i = line.indexOf('=');
    if (i === -1) continue;
    const k = line.slice(0, i).trim();
    let v = line.slice(i + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    if (k) out[k] = v;
  }
  return out;
}

/** 读 .env 并灌进 process.env（已存在的环境变量优先，方便容器注入覆盖）。 */
export function loadEnv(file) {
  if (!fs.existsSync(file)) return {};
  const parsed = parseEnv(fs.readFileSync(file, 'utf8'));
  for (const [k, v] of Object.entries(parsed)) {
    if (process.env[k] === undefined) process.env[k] = v;
  }
  return parsed;
}

/**
 * 写 .env —— 合并而不是覆盖。
 * 覆盖会顺手清掉对方自己加的行（比如 DATABASE_URL），那种「一键脚本改坏配置」
 * 的事故比省几行代码贵得多。
 */
export function writeEnv(file, patch) {
  const cur = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const lines = cur ? cur.split(/\r?\n/) : [];
  const done = new Set();
  const next = lines.map((line) => {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=/);
    if (m && Object.prototype.hasOwnProperty.call(patch, m[1])) {
      done.add(m[1]);
      return `${m[1]}=${patch[m[1]]}`;
    }
    return line;
  });
  for (const [k, v] of Object.entries(patch)) {
    if (!done.has(k)) next.push(`${k}=${v}`);
  }
  fs.writeFileSync(file, next.filter((l, i) => l !== '' || i < next.length - 1).join('\n').replace(/\n*$/, '\n'), 'utf8');
  return file;
}
