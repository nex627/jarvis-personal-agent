#!/usr/bin/env node
/**
 * make-delivery.mjs — 三石 AI 外贸工作台 · 对外交付打包脚本
 *
 * 白名单制：只复制明确列出的顶层目录/文件，其余一律不进交付包。
 * 产出 dist-delivery/sanshi-ai-delivery/ 目录，可用任意工具压 ZIP。
 *
 * 用法（工程根目录执行）:
 *   node scripts/make-delivery.mjs [--out dist-delivery]
 *
 * 排除内容（相对工程根）:
 *   - data/            运行数据：密钥、数据库、会话、聊天记录（首次启动自动建空库）
 *   - .git/            提交历史（122MB）
 *   - .tools/          内置 node 二进制（171MB，客户自备 Node）
 *   - audit/           历史验收截图（118MB）
 *   - node_modules/    依赖（按客户 OS 重装或预装）
 *   - *.log / *.cjs 调试脚本 / 乱码 txt / DELIVERY-README.txt
 *   - tmp/
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const args = process.argv.slice(2);
const outIdx = args.indexOf('--out');
const OUT_ROOT = path.resolve(
  ROOT,
  outIdx >= 0 ? args[outIdx + 1] : 'dist-delivery',
);
const DELIVERY_NAME = 'sanshi-ai-delivery';
const OUT = path.join(OUT_ROOT, DELIVERY_NAME);

// ---- 白名单（顶层） ------------------------------------------------------
// 目录整体复制（内部再按 EXCLUDE 过滤）
const INCLUDE_DIRS = [
  'src',
  'dist', // 后端已编译产物，node dist/index.js 直接跑
  'container', // Agent Runner + Docker 配置
  'shared',
  'mcp-servers',
  'scripts',
  'tests',
  'docs',
  'config',
  'web', // 前端（含 src + dist）
];
// 单文件复制
const INCLUDE_FILES = [
  'package.json',
  'package-lock.json',
  'tsconfig.json',
  'vitest.config.ts',
  'Makefile',
  '.prettierrc',
  'LICENSE', // MIT 上游版权声明（合规必须保留）
  'NOTICE', // 二次开发声明（阶段B产出，暂允许缺失）
  'README.md', // 阶段B重写后生效
  'DEPLOYMENT.md', // 阶段B重写后生效
  'INSTALL.md', // 阶段C产出，暂允许缺失
  'OPERATIONS.md', // 阶段C产出，暂允许缺失
  '.env.example', // 阶段B产出，暂允许缺失
  'docker-compose.yml', // 阶段C产出，暂允许缺失
  '.gitignore',
  '启动.bat',
  'start.sh',
  'Dockerfile',
];

// ---- 复制时排除（目录名 / 文件名 / glob 后缀） --------------------------
const EXCLUDE_DIR_NAMES = new Set([
  'node_modules',
  '.git',
  '.tools',
  'audit',
  'tmp',
  'dist-delivery',
  'test-results',
  'playwright-report',
  'coverage',
]);
const EXCLUDE_FILE_NAMES = new Set([
  'DELIVERY-README.txt',
  '.DS_Store',
  'fix5.cjs',
  'inspect.cjs',
  'inspect2.cjs',
  '.wb-build-backend.log',
  '.wb-build-web.log',
  '.wb-install-root.log',
  '.wb-install-web.log',
  '.wb-server.log',
  '.wb-server2.log',
  '.wb-run.log',
  '部署说明.txt'.normalize(),
]);
const EXCLUDE_EXT = new Set(['.log', '.zip', '.7z', '.bak']);

let copiedFiles = 0;
let copiedBytes = 0;
let skipped = [];

function humanSize(n) {
  if (n > 1024 * 1024 * 1024) return (n / 1024 / 1024 / 1024).toFixed(1) + 'G';
  if (n > 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + 'M';
  if (n > 1024) return (n / 1024).toFixed(1) + 'K';
  return n + 'B';
}

function isExcluded(name, isDir) {
  if (isDir && EXCLUDE_DIR_NAMES.has(name)) return true;
  // 备份/临时目录（node_modules_old_*、dist_old_* 等）
  if (isDir && /_(old_|bak)\d*$/.test(name)) return true;
  if (isDir && name.startsWith('dist_old')) return true;
  if (isDir && name.startsWith('node_modules')) return true;
  if (!isDir) {
    if (EXCLUDE_FILE_NAMES.has(name)) return true;
    // 排除根目录散落的乱码 txt（非 ASCII 文件名且非白名单）
    const ext = path.extname(name).toLowerCase();
    if (EXCLUDE_EXT.has(ext)) return true;
  }
  return false;
}

function copyDir(srcDir, dstDir, relPrefix) {
  fs.mkdirSync(dstDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (isExcluded(entry.name, entry.isDirectory())) {
      skipped.push(relPrefix + entry.name);
      continue;
    }
    const s = path.join(srcDir, entry.name);
    const d = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      copyDir(s, d, relPrefix + entry.name + '/');
    } else if (entry.isFile()) {
      // 符号链接不跟随（entry.isFile 对 symlink 为 false，自然跳过）
      fs.copyFileSync(s, d);
      copiedFiles++;
      copiedBytes += fs.statSync(s).size;
    }
  }
}

function main() {
  if (fs.existsSync(OUT)) {
    console.error(
      `[abort] 输出目录已存在，请先删除（安全起见不自动覆盖）: ${OUT}`,
    );
    process.exit(1);
  }
  fs.mkdirSync(OUT, { recursive: true });

  const missing = [];
  for (const dir of INCLUDE_DIRS) {
    const s = path.join(ROOT, dir);
    if (!fs.existsSync(s)) {
      missing.push(dir + '/');
      continue;
    }
    copyDir(s, path.join(OUT, dir), dir + '/');
  }
  for (const file of INCLUDE_FILES) {
    const s = path.join(ROOT, file);
    if (!fs.existsSync(s)) {
      // 阶段B/C 产物允许缺失，仅提示
      if (
        [
          'NOTICE',
          'INSTALL.md',
          'OPERATIONS.md',
          '.env.example',
          'docker-compose.yml',
        ].includes(file)
      ) {
        missing.push(file + ' (阶段后续产出，暂缺)');
      } else {
        missing.push(file);
      }
      continue;
    }
    fs.copyFileSync(s, path.join(OUT, file));
    copiedFiles++;
    copiedBytes += fs.statSync(s).size;
  }

  console.log('──────────────────────────────────────────');
  console.log('三石 AI 外贸工作台 · 交付打包完成');
  console.log(`输出目录: ${OUT}`);
  console.log(`文件数:   ${copiedFiles}`);
  console.log(`体积:     ${humanSize(copiedBytes)}`);
  console.log(`排除项:   ${skipped.length} 个（目录/文件级）`);
  if (missing.length) {
    console.log(`缺失白名单项（注意检查）:`);
    for (const m of missing) console.log(`  - ${m}`);
  }
  console.log('──────────────────────────────────────────');
  console.log('下一步: cd dist-delivery/sanshi-ai-delivery && 压缩为 ZIP');
}

main();
