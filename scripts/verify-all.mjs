/**
 * 全门禁串跑（69 号 W2 第 12 项）
 *
 *   node scripts/verify-all.mjs              # 跑全部
 *   node scripts/verify-all.mjs baseline     # 只跑名字含 baseline 的
 *
 * 为什么要有这个：六套 verify 各自独立，靠人记「这次改了哪些要重跑」必然漏。
 * 一条命令出总表，红了就是红了，不靠回忆。
 *
 * 注意：每个 verify 自己负责「副本演练 + 收尾」，本脚本只负责按顺序跑和汇总，
 * 不共享实例、不并发（并发会抢端口、抢 Odoo 测试数据）。
 * 唯一的例外是**末尾统一兜一次副本清理**：环境的 safe-delete 钩子偶发拦下 unlink，
 * 各脚本收尾删不掉时会把 `_test-*.db` 与 `data/_verify-*` 留到最后一次。
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import { rmTree, rmFileAsync } from './lib/tmpclean.mjs';

const SUITE = [
  ['verify-factory.mjs', '工厂取数 / 零代码出数'],
  ['verify-factory-write.mjs', '写回 Odoo / 审计'],
  ['verify-registry.mjs', '应用注册表 / 上架'],
  ['verify-shell.mjs', '应用外壳 / 响应式 / 降级'],
  ['verify-baseline.mjs', '接入基线 W2'],
  ['verify-odoo-map.mjs', '主体映射 W3 第 0 步'],
  ['verify-perm.mjs', '通用权限 W3 主体'],
  ['verify-org-iso.mjs', '组织业务域隔离 W3.1'],
];

const filters = process.argv.slice(2).filter((a) => !a.startsWith('-'));
const runs = filters.length
  ? SUITE.filter(([f]) => filters.some((k) => f.includes(k)))
  : SUITE;

if (!runs.length) {
  console.error('没有匹配的验收脚本，可用：' + SUITE.map(([f]) => f).join(', '));
  process.exit(1);
}

const parse = (out) => {
  const all = [...out.matchAll(/(\d+)\s*PASS\s*\/\s*(\d+)\s*FAIL/g)];
  if (!all.length) return null;
  const last = all[all.length - 1];
  return { pass: Number(last[1]), fail: Number(last[2]) };
};

const rows = [];
for (const [file, label] of runs) {
  process.stdout.write(`\n──────── ${file} · ${label} ────────\n`);
  const t0 = Date.now();
  const r = spawnSync(process.execPath, [path.join('scripts', file)], {
    cwd: process.cwd(),
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
  const ms = Date.now() - t0;
  const out = `${r.stdout || ''}${r.stderr || ''}`;
  // 只回显失败行与结论行，避免刷屏；完整输出重跑单条即可
  for (const line of out.split('\n')) {
    if (/FAIL|结果：|=== .* PASS/.test(line)) console.log('  ' + line.trim());
  }
  const parsed = parse(out);
  // 失败关闭：解析不到 "N PASS / N FAIL" 一律判红。
  // 曾经这里写的是 fallback 到 0，结果某次 verify-factory 的结论行没被捕获，
  // 总表显示 `0 PASS / 0 FAIL ✅`，合计从 242 静默掉到 212 —— 门禁自己把自己骗过去了。
  if (!parsed) {
    console.log(`  ! 未捕获到结果行（status=${r.status}，输出 ${out.length} 字符），判为失败；末尾原始输出：`);
    for (const line of out.split('\n').filter(Boolean).slice(-5)) console.log('    | ' + line.trim());
  }
  rows.push({
    file,
    label,
    ms,
    pass: parsed ? parsed.pass : 0,
    fail: parsed ? parsed.fail : Math.max(1, r.status || 0),
    ok: r.status === 0 && !!parsed && parsed.fail === 0,
  });
}

const pad = (s, n) => String(s) + ' '.repeat(Math.max(0, n - String(s).length));
console.log('\n══════════ 总表 ══════════');
console.log(pad('脚本', 28) + pad('PASS', 6) + pad('FAIL', 6) + pad('耗时', 9) + '结论');
for (const r of rows) {
  console.log(
    pad(r.file, 28) + pad(r.pass, 6) + pad(r.fail, 6)
    + pad(`${(r.ms / 1000).toFixed(1)}s`, 9) + (r.ok ? '✅' : '❌'),
  );
}
const tp = rows.reduce((a, r) => a + r.pass, 0);
const tf = rows.reduce((a, r) => a + r.fail, 0);
const bad = rows.filter((r) => !r.ok).length;
console.log('──────────────────────────');
console.log(`合计 ${tp} PASS / ${tf} FAIL　${bad ? `${bad} 个脚本未通过` : '全部通过'}`);

// 收尾兜底：各脚本自己删不掉的副本在这里清一次（best-effort，删不掉不改变结论）
const dataDir = path.join(process.cwd(), 'data');
let leftDb = 0;
try {
  for (const d of fs.readdirSync(dataDir)) {
    if (d.startsWith('_verify-')) rmTree(path.join(dataDir, d));
  }
  const mockDir = path.join(dataDir, 'mock');
  for (const f of fs.readdirSync(mockDir)) {
    if (f.startsWith('_test-')) { const r = await rmFileAsync(path.join(mockDir, f), { tries: 6, waitMs: 200 }); if (!r.ok) leftDb++; }
  }
} catch { /* 目录不存在或权限问题：不影响结论 */ }
// 说明清楚：不是"没清干净"，是环境的 safe-delete 钩子拒绝本进程的 trash 操作。
// 这些副本名是固定的（每个脚本一个），下次跑就覆盖，不会累积；真要清就在终端手工删。
if (leftDb) console.log(`（${leftDb} 个副本 db 留在 data/mock/_test-*.db：固定名、下次运行覆盖、不累积）`);

process.exitCode = bad ? 1 : 0;
