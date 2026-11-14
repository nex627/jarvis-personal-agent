#!/usr/bin/env node
/**
 * 构建后修补：把「线上有、源码无」的产物补回 _build/dist。
 *
 * 背景（详见 docs/09 附录 A 的 W-1/W-2/W-3）：
 *   2026-11-02 那次改动编译后没有回写源码，以下三块只剩编译产物：
 *     W-1  routes/trade.js      392 行跨职能协作（询价转采购/采购池/订单转采购/排产/生产视图）
 *     W-2  crm-dedup.js + erp-import.js        CRM 查重 / ERP 伙伴两段式导入
 *     W-3  index.js 里三个 IPC case（crm_dedup_check / erp_import_partners / erp_confirm_partners）
 *
 *   直接全量编译会静默丢掉它们 ⇒ 生产功能消失且不报错。
 *   本脚本在 tsc 之后运行，把三块补回去，使产物与线上等价。
 *
 * 用法：
 *   node scripts/postbuild-restore-orphans.mjs           # 修补 _build/dist
 *   node scripts/postbuild-restore-orphans.mjs --check   # 只检查，不写入（CI 用）
 *
 * 退出码：0 成功；1 修补失败（缺基准文件或锚点）。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, '_build', 'dist');
const ORPHANS = path.join(ROOT, '_recovered', 'orphans');
const CHECK_ONLY = process.argv.includes('--check');

const COPIES = [
  ['crm-dedup.js', 'crm-dedup.js'],
  ['erp-import.js', 'erp-import.js'],
  ['routes/trade.js', 'routes/trade.js'],
];

const IMPORTS = [
  "import { dedupCheckCandidates, logDedupAudit } from './crm-dedup.js';",
  "import { createPartnerDraft, confirmPartnerDraft } from './erp-import.js';",
];

const CASE_BLOCK = path.join(ORPHANS, 'ipc-block', 'cases.js');
const ANCHOR_CASE = "        case 'automation_log_step': {";
const IMPORT_ANCHOR = "import { importCustomers } from './crm-import.js';";

const errors = [];
const notes = [];

// ---- 1) 还原孤儿产物文件 ------------------------------------------------
for (const [src, dst] of COPIES) {
  const from = path.join(ORPHANS, src);
  const to = path.join(DIST, dst);
  if (!fs.existsSync(from)) {
    errors.push(`缺基准文件 ${from}`);
    continue;
  }
  if (!fs.existsSync(path.dirname(to))) {
    errors.push(`目标目录不存在 ${path.dirname(to)}`);
    continue;
  }
  const before = fs.existsSync(to) ? fs.readFileSync(to, 'utf8') : null;
  const want = fs.readFileSync(from, 'utf8');
  if (before === want) {
    notes.push(`= ${dst} 已是孤儿版本`);
    continue;
  }
  if (!CHECK_ONLY) fs.writeFileSync(to, want);
  notes.push(`${CHECK_ONLY ? '?' : '✔'} ${dst} 用孤儿产物覆盖`);
}

// ---- 2) 往 index.js 注入三个 IPC case + 两条 import ----------------------
const indexFile = path.join(DIST, 'index.js');
if (!fs.existsSync(indexFile)) {
  errors.push(`找不到 ${indexFile}（先跑构建）`);
} else if (!fs.existsSync(CASE_BLOCK)) {
  errors.push(`缺 IPC 基准块 ${CASE_BLOCK}`);
} else {
  const src = fs.readFileSync(indexFile, 'utf8');
  const block = fs.readFileSync(CASE_BLOCK, 'utf8').replace(/\s+$/, '');
  const hasCases = src.includes("case 'crm_dedup_check':");
  const hasImports = IMPORTS.every((line) => src.includes(line));

  if (hasCases && hasImports) {
    notes.push('= index.js 三个 case 与 import 均已存在');
  } else {
    let out = src;

    if (!hasImports) {
      if (!out.includes(IMPORT_ANCHOR)) {
        errors.push('index.js 找不到 import 锚点（crm-import）');
      } else {
        out = out.replace(IMPORT_ANCHOR, [IMPORT_ANCHOR, ...IMPORTS].join('\n'));
        notes.push(`${CHECK_ONLY ? '?' : '✔'} index.js 注入 2 条 import`);
      }
    }

    if (!hasCases) {
      const at = out.indexOf(ANCHOR_CASE);
      if (at < 0) {
        errors.push("index.js 找不到 case 锚点（automation_log_step）");
      } else {
        out = out.slice(0, at) + block + '\n' + out.slice(at);
        notes.push(`${CHECK_ONLY ? '?' : '✔'} index.js 注入 3 个 IPC case`);
      }
    }

    if (!CHECK_ONLY && out !== src) fs.writeFileSync(indexFile, out);
  }
}

// ---- 3) 报告 ------------------------------------------------------------
for (const n of notes) console.log(n);
if (errors.length) {
  console.error('\n✗ 修补失败：');
  for (const e of errors) console.error('  - ' + e);
  process.exit(1);
}
console.log(CHECK_ONLY ? '\n检查完成（未写入）' : '\n修补完成：产物已与线上等价');
