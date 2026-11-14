#!/usr/bin/env node
/**
 * 静态资源 CDN 推送（T05；不绑定厂商——endpoint 参数化）。
 *
 *   node scripts/push-static-to-cdn.mjs --endpoint=https://cdn.example.com/upload \
 *        [--dist=web/dist] [--token=$CDN_TOKEN] [--dry-run]
 *
 * 行为：
 *   1. 扫描 web/dist/assets/** 与 web/dist/fonts/**（内容寻址，长期不可变）；
 *   2. 对每个文件计算 sha256，POST <endpoint>（multipart：file + 期望的相对路径）；
 *   3. 已存在（服务端按 sha 应答 200/deduplicated）则跳过（增量推送）；
 *   4. 全部成功后打印需要配置的 cdnBaseUrl（写回管理后台系统设置或 env）。
 *
 * 厂商适配：endpoint 只需接受 multipart 文件上传并支持
 *   GET <endpoint>/<相对路径> 的回源即可（S3/OSS/COS/R2 均可包装实现）。
 * 本脚本不做删除（immutable 资产只增不删；旧版本随发布自然失效）。
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');

// ── 参数 ──
const argv = process.argv.slice(2);
const getOpt = (name, fallback) => {
  const hit = argv.find((a) => a === name || a.startsWith(`${name}=`));
  if (!hit) return fallback;
  const eq = hit.indexOf('=');
  return eq === -1 ? '' : hit.slice(eq + 1);
};
const endpoint = getOpt('--endpoint', '');
const distDir = path.resolve(root, getOpt('--dist', 'web/dist'));
const token = getOpt('--token', process.env.CDN_UPLOAD_TOKEN ?? '');
const dryRun = argv.includes('--dry-run');

if (!endpoint && !dryRun) {
  console.error('用法：node scripts/push-static-to-cdn.mjs --endpoint=https://... [--dist=web/dist] [--token=...] [--dry-run]');
  console.error('（--dry-run 只列清单不上传）');
  process.exit(1);
}

// ── 收集不可变资产 ──
const collect = (dir) => {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) out.push(...collect(path.join(dir, entry.name)));
    else out.push(path.join(dir, entry.name));
  }
  return out;
};

const files = [
  ...collect(path.join(distDir, 'assets')).map((f) => ({ abs: f, rel: path.relative(distDir, f).replaceAll(path.sep, '/') })),
  ...collect(path.join(distDir, 'fonts')).map((f) => ({ abs: f, rel: path.relative(distDir, f).replaceAll(path.sep, '/') })),
];

if (files.length === 0) {
  console.error(`[push-static] 未找到静态资源（期望 ${distDir}/assets 与 ${distDir}/fonts；请先构建前端）`);
  process.exit(1);
}

console.log(`[push-static] 待处理 ${files.length} 个文件（endpoint=${dryRun ? '<dry-run>' : endpoint}）`);

let pushed = 0;
let skipped = 0;
let failed = 0;

for (const file of files) {
  const buf = fs.readFileSync(file.abs);
  const sha = crypto.createHash('sha256').update(buf).digest('hex');
  if (dryRun) {
    console.log(`  DRY ${file.rel} (${(buf.length / 1024).toFixed(1)} KB sha=${sha.slice(0, 12)}…)`);
    continue;
  }
  const form = new FormData();
  form.append('file', new Blob([buf]), path.basename(file.rel));
  form.append('path', file.rel);
  form.append('sha256', sha);
  if (token) form.append('token', token);
  try {
    const res = await fetch(endpoint, { method: 'POST', body: form });
    if (res.ok) {
      const body = (await res.json().catch(() => ({})));
      if (body.deduplicated) {
        skipped += 1;
      } else {
        pushed += 1;
        console.log(`  ↑ ${file.rel} (${(buf.length / 1024).toFixed(1)} KB)`);
      }
    } else {
      failed += 1;
      console.error(`  ✗ ${file.rel}（HTTP ${res.status}）`);
    }
  } catch (err) {
    failed += 1;
    console.error(`  ✗ ${file.rel}：${err.message}`);
  }
}

if (dryRun) process.exit(0);
console.log(`\n[push-static] 完成：pushed=${pushed} skipped=${skipped} failed=${failed}`);
if (failed > 0) {
  console.error('[push-static] 存在失败项，请重跑（已上传的会按 sha 去重跳过）');
  process.exit(1);
}
const cdnBase = new URL(endpoint).origin;
console.log(`[push-static] 下一步：管理后台系统设置 cdnBaseUrl = ${cdnBase}（或 env SANSHI_CDN_BASE_URL）`);
