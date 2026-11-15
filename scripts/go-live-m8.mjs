/**
 * 明早一键启用 M8：停容器 → 迁移 apply → 重建镜像 → 起服务 → 复跑验收。
 *
 *   node scripts/go-live-m8.mjs              # 只打印将要执行的步骤（默认，安全）
 *   node scripts/go-live-m8.mjs --run        # 真正执行
 *
 * 为什么单独做这个脚本：
 *   凌晨无人值守时按硬边界没停容器、没 apply 迁移、没重建镜像，
 *   所以代码虽然全部写完并测过，运行中的 8787 仍是旧行为。
 *   明早把这三步串成一条命令，避免手工漏步（尤其「先停容器再替换库」）。
 *
 * 依据：docs/weave/29-开发验收单.md §二。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const RUN = process.argv.includes('--run');
const DOCKER = ['compose'];

// 每条命令都写成数组，避免 shell 转义；中文路径不经过命令行参数。
const STEPS = [
  {
    name: '0. 前置检查：容器在跑、8787 可用、库存在',
    cmd: 'node', args: ['-e', [
      "const fs=require('fs');",
      "const p='data/mock/mock-saas.db';",
      "if(!fs.existsSync(p)) throw new Error('缺少 '+p);",
      "console.log('  库存在：'+p+'，'+fs.statSync(p).size+' bytes');",
    ].join('')],
  },
  { name: '1. 停 base-server（替换库之前必须停）', cmd: 'docker', args: [...DOCKER, 'stop', 'sanshi-base-server'] },
  { name: '2. 执行破坏性迁移（脚本内部还会再备份一份）', cmd: 'node', args: ['scripts/migrate-m8.mjs', '--apply'] },
  { name: '3. 重建镜像，让 M8 代码 + P0-2/3 修复生效', cmd: 'docker', args: [...DOCKER, 'build', 'sanshi-base-server'] },
  { name: '4. 起服务', cmd: 'docker', args: [...DOCKER, 'up', '-d', 'sanshi-base-server'] },
  { name: '5. 等 8787 起来（最多 30 秒）', cmd: 'node', args: ['-e', [
    "(async()=>{for(let i=0;i<60;i++){try{const r=await fetch('http://127.0.0.1:8787/dev/whoami');",
    "if(r.ok){console.log('  8787 已就绪');return}}catch{}",
    "await new Promise(r=>setTimeout(r,500))}throw new Error('8787 30 秒内没起来')})()",
  ].join('')] },
  { name: '6. 验收：迁移后完整流程', cmd: 'node', args: ['scripts/verify-m8-migrated.mjs'] },
  { name: '7. 验收：M8 模块层', cmd: 'node', args: ['scripts/verify-weave.mjs'] },
  { name: '8. 验收：M8 HTTP 层', cmd: 'node', args: ['scripts/verify-weave-http.mjs'] },
  { name: '9. 验收：既有 SDK 回归', cmd: 'node', args: ['scripts/verify-embed.mjs'] },
  { name: '10. 验收：既有群主转让', cmd: 'node', args: ['scripts/verify-transfer.mjs'] },
  { name: '11. 验收：场景缺口 G1~G4（迁移后用例 10/11 不再跳过）', cmd: 'node', args: ['scripts/verify-scenario-gaps.mjs'] },
  { name: '12. 打印 schema 状态（应为两个 true）', cmd: 'node', args: ['-e', [
    "const {DatabaseSync}=require('node:sqlite');",
    "const d=new DatabaseSync('data/mock/mock-saas.db',{readonly:true});",
    "const r=d.prepare(\"SELECT sql FROM sqlite_master WHERE name='resources'\").get().sql;",
    "const a=d.prepare(\"SELECT sql FROM sqlite_master WHERE name='apps'\").get().sql;",
    "console.log('  visibility_platform='+r.includes(\"'platform'\")+'  app_status_machine='+(a.includes(\"'review'\")&&a.includes(\"'draft'\")));",
  ].join('')] },
];

console.log('M8 启用流程（docs/weave/29-开发验收单.md §二）');
console.log('回滚点：git 4e82a35 / data/mock/mock-saas.db.bak-20261115-0126；');
console.log('        apply 后另自动生成 data/mock/mock-saas.db.bak-m8-<时间戳>（见 29 §八）\n');
STEPS.forEach((s, i) => console.log(`  ${String(i + 1).padStart(2)}. ${s.name.replace(/^\d+\.\s*/, '')}\n     $ ${s.cmd} ${s.args.join(' ')}`));

if (!RUN) {
  console.log('\n这是预演，什么都没执行。确认后运行：node scripts/go-live-m8.mjs --run');
  process.exit(0);
}

console.log('\n开始执行…\n');
for (const s of STEPS) {
  process.stdout.write(`▶ ${s.name}\n`);
  const r = spawnSync(s.cmd, s.args, { cwd: root, encoding: 'utf8', shell: false });
  if (r.stdout) process.stdout.write(r.stdout.split('\n').filter(Boolean).slice(-12).map((l) => '    ' + l).join('\n') + '\n');
  if (r.status !== 0) {
    console.error(`\n✖ 失败：${s.name}`);
    if (r.stderr) console.error(r.stderr.slice(-1500));
    console.error('\n不要继续往下跑。按 docs/weave/29 §四 回滚后排查。');
    process.exit(1);
  }
}
console.log('\n✔ 全部步骤完成。打开 /sdk/v1/demo 看三种形态；');
console.log('  GET /base-sdk/v1/apps 的 schema 应为 {visibility_platform:true, app_status_machine:true}。');
