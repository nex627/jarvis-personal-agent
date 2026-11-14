#!/usr/bin/env node
/**
 * 发布前差异闸门：把「本地构建产物」与「线上基线」逐文件比对。
 *
 * 为什么需要：2026-11-09 差点用本地构建覆盖 `routes/business-mail.js`，
 * 而线上那版比本地多 23.7KB（含 mailOrgCtxOf 等本地源码根本没有的功能）。
 * 根因是没有基线，只能临时 ssh 抓文件比。此脚本把那次临时动作固化。
 *
 * 用法：
 *   node scripts/check-dist-drift.mjs                  # 与最近一次基线比
 *   node scripts/check-dist-drift.mjs --baseline <ts>  # 与指定基线比
 *   node scripts/check-dist-drift.mjs --only a.js,b.js # 只看这几个文件（发布前列名单用）
 *
 * 退出码：
 *   0 = 目标文件与基线一致，或只新增
 *   1 = 目标文件在线上有本地没有的内容（**禁止覆盖**）
 *   2 = 基线缺失 / 用法错误
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const ROOT = process.cwd();
const BASE_DIR = path.join(ROOT, '_remote-baseline');
const LOCAL_DIST = path.join(ROOT, '_build', 'dist');

function md5(file) {
  return crypto.createHash('md5').update(fs.readFileSync(file)).digest('hex');
}

function walkJs(dir, rel = '') {
  const out = new Map();
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const relPath = rel ? `${rel}/${e.name}` : e.name;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      for (const [k, v] of walkJs(full, relPath)) out.set(k, v);
    } else if (e.name.endsWith('.js')) {
      out.set(relPath, full);
    }
  }
  return out;
}

// ── 参数 ────────────────────────────────────────────────────────────────
const args = process.argv.slice(2);
const onlyIdx = args.indexOf('--only');
const only = onlyIdx >= 0 && args[onlyIdx + 1] ? new Set(args[onlyIdx + 1].split(',').map((s) => s.trim())) : null;
const bIdx = args.indexOf('--baseline');
let baselineTs = bIdx >= 0 ? args[bIdx + 1] : null;

// ── 找基线 ──────────────────────────────────────────────────────────────
if (!fs.existsSync(BASE_DIR)) {
  console.error(`❌ 基线目录不存在: ${BASE_DIR}`);
  console.error('   先取一次线上快照（见同目录 README）');
  process.exit(2);
}
if (!baselineTs) {
  const cands = fs
    .readdirSync(BASE_DIR)
    .map((f) => /^dist-md5-(\d{8}-\d{6})\.txt$/.exec(f))
    .filter(Boolean)
    .map((m) => m[1])
    .sort();
  baselineTs = cands[cands.length - 1];
}
if (!baselineTs) {
  console.error('❌ 找不到任何 dist-md5-*.txt 基线清单');
  process.exit(2);
}

const manifestPath = path.join(BASE_DIR, `dist-md5-${baselineTs}.txt`);
if (!fs.existsSync(manifestPath)) {
  console.error(`❌ 基线清单不存在: ${manifestPath}`);
  process.exit(2);
}

// 清单行格式：<md5>  dist/<rel>
const remote = new Map();
for (const line of fs.readFileSync(manifestPath, 'utf8').split('\n')) {
  const m = /^([0-9a-f]{32})\s+dist\/(.+)$/.exec(line.trim());
  if (m) remote.set(m[2], m[1]);
}

// ── 本地产物 ────────────────────────────────────────────────────────────
if (!fs.existsSync(LOCAL_DIST)) {
  console.error(`❌ 本地构建产物不存在: ${LOCAL_DIST}（先跑 build-in-docker.sh backend）`);
  process.exit(2);
}
const localFiles = walkJs(LOCAL_DIST);
const local = new Map();
for (const [rel, full] of localFiles) local.set(rel, md5(full));

// ── 比对 ────────────────────────────────────────────────────────────────
console.log(`基线: dist-md5-${baselineTs}.txt（线上 ${remote.size} 个 js）`);
console.log(`本地: ${local.size} 个 js${only ? `，仅检查 ${only.size} 个目标` : ''}`);
console.log('');

const onlyRemote = [...remote.keys()].filter((f) => !local.has(f)).sort();
const onlyLocal = [...local.keys()].filter((f) => !remote.has(f)).sort();
const differ = [...remote.keys()].filter((f) => local.has(f) && local.get(f) !== remote.get(f)).sort();

if (onlyLocal.length) {
  console.log(`【本地新增 ${onlyLocal.length}】线上不存在，可安全新增`);
  for (const f of onlyLocal) console.log(`   + ${f}`);
  console.log('');
}

if (onlyRemote.length) {
  console.log(`【仅线上有 ${onlyRemote.length}】本地没有对应产物 —— 整包覆盖会删除它们`);
  for (const f of onlyRemote) console.log(`   R ${f}`);
  console.log('');
}

if (differ.length) {
  console.log(`【内容不同 ${differ.length}】需逐个判断能否覆盖`);
  for (const f of differ) console.log(`   ~ ${f}  线上 ${remote.get(f).slice(0, 8)} / 本地 ${local.get(f).slice(0, 8)}`);
  console.log('');
}

// ── 发布闸门判定 ────────────────────────────────────────────────────────
const targets = only ? [...only] : differ;
const blocking = [];
for (const f of targets) {
  if (!remote.has(f)) continue; // 线上没有 = 新增，安全
  if (!local.has(f)) {
    blocking.push([f, '线上有、本地没有']);
  } else if (local.get(f) !== remote.get(f)) {
    // 内容不同：若本地不是线上超集，就有删功能风险。这里只提示，需人工确认。
    blocking.push([f, '内容不同（须确认本地是否包含线上全部功能）']);
  }
}

console.log('─'.repeat(66));
if (!only) {
  const safe = differ.length === 0 && onlyRemote.length === 0;
  if (safe) {
    console.log('✅ 本地产物与线上基线一致（或仅新增），可安全整包发布');
    process.exit(0);
  }
  console.log('⚠️  存在差异。发布前请用 --only <本次要发布的文件> 再确认一次');
  console.log(`   若只发指定文件，检查是否属于「仅线上有」或「内容不同」：`);
  for (const [f, why] of blocking) console.log(`   🔴 ${f}  ${why}`);
  process.exit(1);
}

if (blocking.length === 0) {
  console.log(`✅ 目标 ${targets.length} 个文件与基线一致或为新增，可安全发布`);
  process.exit(0);
}
console.log(`🔴 目标中有 ${blocking.length} 个文件不能直接覆盖：`);
for (const [f, why] of blocking) console.log(`   ${f}  ${why}`);
console.log('');
console.log('处理方式：对这类文件改做「外科补丁」——只改目标函数段，');
console.log('补完再 grep 校验线上独有符号仍在（参见 docs/73 §10.1）。');
process.exit(1);
