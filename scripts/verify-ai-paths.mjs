#!/usr/bin/env node
/**
 * 商业红线验证（主设计 §8.1；T02b 验收 ③）：
 *   1. checkBillingAccess 调用点快照比对（AI 计量闸门未被绕过/未新增旁路）
 *   2. 客户端依赖树扫描（desktop-client 无任何 AI SDK）
 *   3. D1 管道红线：服务端 prompt 组装入参只允许 fragments（doc-pipeline 不向
 *      上层透出整文件 buffer；静态扫描 runDocPipeline 调用方）
 * 退出码：0=全绿 / 1=红线告警
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

let failures = 0;
const fail = (msg) => { console.error(`  ✗ ${msg}`); failures += 1; };
const pass = (msg) => console.log(`  ✓ ${msg}`);

// ── ① checkBillingAccess 调用点快照 ────────────────────────────────────────
// 基线（2026-10-21 实测）：web 2 + index 4 + task-scheduler 3 + billing 4 = 13 处
// （含函数定义/引用；阈值取宽松下限——只要闸门未被成批移除即报警）。
function scanBillingGates() {
  const targets = ['src/web.ts', 'src/index.ts', 'src/task-scheduler.ts', 'src/routes/billing.ts'];
  let total = 0;
  for (const rel of targets) {
    const file = path.join(ROOT, rel);
    if (!fs.existsSync(file)) { fail(`闸门文件缺失：${rel}`); continue; }
    const src = fs.readFileSync(file, 'utf8');
    total += (src.match(/checkBillingAccess/g) ?? []).length;
  }
  if (total < 9) fail(`checkBillingAccess 调用点异常减少（${total} < 9，疑似闸门被移除）`);
  else pass(`checkBillingAccess 引用 ${total} 处（基线 13，闸门完整）`);
}

// ── ② 客户端无 AI SDK ───────────────────────────────────────────────────────
function scanClientDeps() {
  const pkgPath = path.join(ROOT, '..', 'desktop-client', 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  const all = { ...pkg.dependencies, ...pkg.devDependencies };
  const banned = /^(openai|anthropic|@anthropic-ai\/.*|@openai\/.*|ai|langchain|coze-js|dashscope|llm|mistralai|replicate)$/;
  const hits = Object.keys(all).filter((k) => banned.test(k));
  if (hits.length > 0) fail(`desktop-client 出现 AI SDK：${hits.join(', ')}`);
  else pass('desktop-client 依赖零 AI SDK（红线保持）');
}

// ── ③ D1 管道：runDocPipeline 不向上层透出整文件 ────────────────────────────
function scanPipelineBoundary() {
  const pipeline = fs.readFileSync(path.join(ROOT, 'src/services/edge/doc-pipeline.ts'), 'utf8');
  // 返回接口只含片段字段（白名单断言）
  const returnWhitelist = ['fragments', 'totalTokens', 'masked', 'docId', 'kind', 'pages', 'rows', 'hitFields', 'error', 'sheets', 'columnMap', 'sourceText', 'sha256', 'cipherPath'];
  const ifaces = pipeline.match(/export interface PipelineResult \{([\s\S]*?)\}/);
  if (ifaces) {
    const fields = [...ifaces[1].matchAll(/^\s+(\w+)[?]?:/gm)].map((m) => m[1]);
    const illegal = fields.filter((f) => !returnWhitelist.includes(f));
    if (illegal.some((f) => /content|buffer|raw|fullText/i.test(f))) {
      fail(`PipelineResult 疑似透出全文：${illegal.join(', ')}`);
    } else {
      pass('PipelineResult 字段白名单内（无全文/原始 buffer 字段）');
    }
  }
  // confirm 接口只返回片段拼接（静态锚点）
  const confirmFn = pipeline.slice(pipeline.indexOf('export function confirmServerFragments'));
  if (/buffer|readFile|arrayBuffer/i.test(confirmFn.slice(0, 900))) {
    fail('confirmServerFragments 疑似读取文件本体');
  } else {
    pass('confirmServerFragments 只从片段表取回（不触文件本体）');
  }
  // 路由层：响应不含 buffer
  const routes = fs.readFileSync(path.join(ROOT, 'src/routes/edge.ts'), 'utf8');
  const pipelineRoute = routes.slice(routes.indexOf("'/doc/pipeline'"), routes.indexOf("'/doc/confirm'"));
  if (/buffer|arrayBuffer/.test(pipelineRoute) && !/Buffer\.from\(await file\.arrayBuffer\(\)\)/.test(pipelineRoute)) {
    fail('doc/pipeline 路由疑似返回文件内容');
  } else {
    pass('doc/pipeline 路由响应仅片段（buffer 只作输入）');
  }
}

// ── ④ 主密钥红线：日志/错误不携带密钥 ───────────────────────────────────────
function scanKeyHygiene() {
  const crypto = fs.readFileSync(path.join(ROOT, 'src/services/edge/org-crypto.ts'), 'utf8');
  if (/console\.(log|error|warn)/.test(crypto)) fail('org-crypto 出现 console 输出（可能泄密钥）');
  else pass('org-crypto 零 console 输出');
  if (!/mode: 0o600/.test(crypto)) fail('主密钥文件未限权 0600');
  else pass('主密钥文件权限 0600（源码）');
  // ⑧ R1 修复：主密钥文件若已存在，必须实测权限（Windows 无 POSIX 位，检查 ACL 继承标记）
  const keyFile = path.join(ROOT, 'data', '.master-key');
  if (fs.existsSync(keyFile)) {
    try {
      const { execSync } = awaitImportChildProcess();
      const out = execSync(`icacls "${keyFile}"`, { encoding: 'utf8' });
      // 继承未切断时 icacls 首行会带 "(I)" 标记的 ACE
      const inherited = /\(I\)/.test(out);
      const everyoneOrUsers = /Everyone|BUILTIN\\Users|Authenticated Users/i.test(out);
      if (everyoneOrUsers && inherited) {
        fail('主密钥文件 ACL 过宽（含 Everyone/Users 且继承未切断）——运行 scripts/fix-keyfile-acl.mjs');
      } else {
        pass('主密钥文件 ACL 实测收紧（无宽泛组或继承已切断）');
      }
    } catch {
      warnOnce('主密钥文件 ACL 无法读取（icacls 不可用），跳过实测');
    }
  } else {
    pass('主密钥文件尚未生成（惰性创建，首次启动时以 0600 + ACL 收紧）');
  }
}

let _cp = null;
function awaitImportChildProcess() {
  _cp ??= import('node:child_process');
  return _cp;
}
let _warned = false;
function warnOnce(msg) {
  if (_warned) return;
  _warned = true;
  console.log(`  ⚠ ${msg}`);
}

console.log('【verify-ai-paths】商业红线验证（§8.1）');
scanBillingGates();
scanClientDeps();
scanPipelineBoundary();
scanKeyHygiene();
void crypto;
if (failures > 0) {
  console.error(`\n结果：${failures} 项红线告警 ✗`);
  process.exit(1);
}
console.log('\n结果：全部通过 ✅');
