#!/usr/bin/env node
/**
 * check-delivery.mjs — 交付前合规扫描（全绿才放行）
 *
 * 用法:
 *   node scripts/check-delivery.mjs [目标目录]
 *   不传参数时扫描当前工程根（排除运行时目录）
 *
 * 检查项:
 *   1. 敏感文件: data/ .git/ audit/ *.log *.key *.db 调试脚本 乱码txt
 *   2. 密钥模式: sk- 开头真实形态密钥、明文密码
 *   3. 品牌残留: 用户可见的 HappyClaw 品牌暴露（白名单豁免内部标识符）
 *   4. 体积异常: 单文件 > 10M（除构建产物）
 *
 * 退出码: 0=全绿 1=有 ERROR（必须修复）2=仅 WARNING（人工确认）
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TARGET = path.resolve(
  process.argv[2] || path.resolve(__dirname, '..'),
);

const errors = [];
const warnings = [];

// ---- 内部标识符白名单（协议/数据兼容，必须保留，不算泄漏） ----
// mcp__happyclaw__* 工具名、HAPPYCLAW_* 环境变量、happyclaw_* 内部键名、
// riba2534/happyclaw-agent 镜像名（可配置替换）
const IDENTIFIER_OK =
  /(mcp__happyclaw|happyclaw_|HAPPYCLAW_|happyclaw-|__happyclaw|'happyclaw'|\/happyclaw\/|\.happyclaw|happyclaw\.|happyclaw:)/gi;
// 驼峰/帕斯卡命名标识符：
//   HappyClawXxx / xxxHappyClawXxx / happyclawPrompt（happyclaw+大写字母=驼峰边界）
const CAMEL_OK = /[A-Za-z_]*[Hh]appyClaw[A-Za-z_]*|[A-Za-z_]*happyclaw[A-Z][A-Za-z_]*/g;
// 合法技术引用：上游公共镜像名与下载 URL（NOTICE 已声明来源）
const TECH_REF_OK = /(riba2534\/happyclaw-agent|riba2534\/feishu-cli|happyclaw\.cc)/gi;
// 纯注释行（// 或 * 或 /* 开头）中的品牌名：仅文档性，警告不阻断
const COMMENT_LINE = /^\s*(\/\/|\*|\/\*|#)/;
// 行内尾随注释（code; // HappyClaw xxx）：代码部分需单独判定
function stripTrailingComment(line) {
  const m = line.match(/^(.*?)(\/\/[^'"]*$)/);
  return m ? m[1] : line;
}

const SCAN_EXTS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.mjs',
  '.cjs',
  '.json',
  '.md',
  '.yml',
  '.yaml',
  '.html',
  '.css',
  '.sh',
  '.bat',
  '.ps1',
]);

// 跳过的目录（运行时/依赖/本扫描产物）
const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'data',
  'audit',
  'tmp',
  'test-results',
  'playwright-report',
  'coverage',
  'dist-delivery',
  '.tools',
]);

// ---- 1. 敏感文件存在性 ----
function checkSensitiveFiles() {
  const badTopLevel = ['data', '.git', 'audit', '.tools', 'tmp'];
  for (const d of badTopLevel) {
    if (fs.existsSync(path.join(TARGET, d))) {
      // 扫工程根时这些目录是正常存在的（运行时），只对"交付目录"报错：
      // 判定方法：交付目录包含我们重写的 README（有"三石 AI 外贸工作台"标题）
      const isDelivery =
        fs.existsSync(path.join(TARGET, 'README.md')) &&
        fs
          .readFileSync(path.join(TARGET, 'README.md'), 'utf-8')
          .includes('三石 AI 外贸工作台');
      if (isDelivery) {
        errors.push(`敏感目录进入交付包: ${d}/`);
      }
    }
  }
  const badFiles = [
    'fix5.cjs',
    'inspect.cjs',
    'inspect2.cjs',
    'DELIVERY-README.txt',
  ];
  for (const f of badFiles) {
    if (fs.existsSync(path.join(TARGET, f))) {
      errors.push(`调试/内部文件进入交付包: ${f}`);
    }
  }
}

// ---- 2+3+4. 遍历扫描 ----
function scanDir(dir, rel) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (SKIP_DIRS.has(e.name)) continue;
    const abs = path.join(dir, e.name);
    const r = rel + e.name;
    if (e.isDirectory()) {
      scanDir(abs, r + '/');
      continue;
    }
    if (!e.isFile()) continue;
    const ext = path.extname(e.name).toLowerCase();

    if (ext === '.log') {
      errors.push(`日志文件进入交付包: ${r}`);
      continue;
    }
    if (ext === '.key' || ext === '.db' || ext === '.db-wal' || ext === '.db-shm') {
      errors.push(`密钥/数据库文件进入交付包: ${r}`);
      continue;
    }
    // 非 ASCII 文件名（乱码 txt 类）
    if (!/^[\x20-\x7E._-]+$/.test(e.name) && ext === '.txt') {
      errors.push(`非ASCII文件名(疑似内部文档): ${r}`);
      continue;
    }
    if (!SCAN_EXTS.has(ext)) continue;

    let stat;
    try {
      stat = fs.statSync(abs);
    } catch {
      continue;
    }
    if (stat.size > 10 * 1024 * 1024) {
      warnings.push(`大文件(${(stat.size / 1024 / 1024).toFixed(1)}M): ${r}`);
    }
    let content;
    try {
      content = fs.readFileSync(abs, 'utf-8');
    } catch {
      continue;
    }

    // 密钥模式（真实形态 sk-xxx）
    for (const m of content.matchAll(/sk-[A-Za-z0-9_-]{20,}/g)) {
      const s = m[0];
      // 豁免：已知服务商前缀（文档示例）
      if (/^(sk-ant-api|sk-proj)/.test(s)) continue;
      // 豁免：测试夹具特征 —— 连续字母段 / 纯小写+连字符的任务ID形态（真实密钥必含大小写数字混合）
      if (/abcdefghij|abcdefghijklmnop/.test(s)) continue;
      if (/^sk-[a-z]+(-[a-z]+)*$/.test(s)) continue;
      if (/^sk-ant-o[at]t01/.test(s)) continue; // keychain 测试 OAuth 假 token
      // 测试文件中的其余形态：降级为警告
      if (/\.test\.(ts|tsx|js)$/.test(r)) {
        warnings.push(`测试文件密钥形态(人工确认): ${r} → ${s.slice(0, 10)}...`);
        continue;
      }
      errors.push(`疑似真实密钥: ${r} → ${s.slice(0, 12)}...(已截断)`);
    }

    // 品牌残留（用户可见）
    if (/happyclaw/i.test(content) || /riba2534/i.test(content)) {
      const lines = content.split('\n');
      lines.forEach((line, i) => {
        if (!/happyclaw|riba2534/i.test(line)) return;
        // 白名单：内部标识符 + 合法技术引用（正则均带 g，替换全部出现）
        const stripped = stripTrailingComment(line)
          .replace(TECH_REF_OK, '')
          .replace(IDENTIFIER_OK, '');
        const codePart = stripped.replace(CAMEL_OK, '');
        if (!/happyclaw|riba2534/i.test(codePart)) return;
        // 测试文件：内部测试，警告
        if (/\.test\.(ts|tsx)$/.test(r)) {
          warnings.push(`测试文件品牌引用: ${r}:${i + 1}`);
          return;
        }
        // 注释行：文档性引用，警告
        if (COMMENT_LINE.test(line)) {
          warnings.push(`注释品牌引用: ${r}:${i + 1}: ${line.trim().slice(0, 60)}`);
          return;
        }
        // docs/ 内部设计文档：警告（交付前可整目录移除）
        if (r.startsWith('docs/')) {
          warnings.push(`docs/ 品牌引用: ${r}:${i + 1}`);
          return;
        }
        // dist/ 编译产物与 container/ runner 源码：与 src/ 同源的内部实现，降级为警告
        if (r.startsWith('dist/') || r.startsWith('container/')) {
          warnings.push(`内部实现品牌引用: ${r}:${i + 1}: ${line.trim().slice(0, 60)}`);
          return;
        }
        // 扫描器自身与安装脚本：内部工具，豁免
        if (
          r === 'scripts/check-delivery.mjs' ||
          r === 'scripts/install-host-tools.sh'
        ) {
          return;
        }
        errors.push(`用户可见品牌残留: ${r}:${i + 1}: ${line.trim().slice(0, 70)}`);
      });
    }
  }
}

checkSensitiveFiles();
scanDir(TARGET, '');

console.log('════════ 交付合规扫描 ════════');
console.log(`目标: ${TARGET}`);
if (errors.length) {
  console.log(`\n❌ ERROR (${errors.length}) — 必须修复:`);
  errors.slice(0, 30).forEach((e) => console.log('  - ' + e));
}
if (warnings.length) {
  console.log(`\n⚠️  WARNING (${warnings.length}) — 人工确认:`);
  warnings.slice(0, 20).forEach((w) => console.log('  - ' + w));
}
if (!errors.length && !warnings.length) {
  console.log('\n✅ 全绿，可以交付');
}
console.log('══════════════════════════════');
process.exit(errors.length ? 1 : warnings.length ? 2 : 0);
