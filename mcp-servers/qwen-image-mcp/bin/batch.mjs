#!/usr/bin/env node
/**
 * qwen-image 批量头像生成脚本 — 由定时任务（script 模式）或命令行启动。
 *
 * 名册：26 名数字员工全员真人商务照片风格（秘书用高级职场秘书写实模板，
 * 其余 25 人按部门差异化真人企业员工照），与前端
 * digital-employee-roster.ts 保持同一口径。
 * 执行策略：串行，每批 1 张，间隔 8 秒；失败记录到进度文件后继续，
 * 不中断整体任务。进度原子写 batch-progress.json（前端轮询展示）。
 *
 * 用法：
 *   node batch.mjs                 # 全量 26 人
 *   node batch.mjs 3               # 只跑前 3 人（mini 验证）
 *   node batch.mjs 2,5             # 跑指定 id
 *   QWEN_IMAGE_DEMO=1 node batch.mjs   # 模拟演示（不外呼）
 * 环境变量：
 *   QWEN_BATCH_INTERVAL_MS  间隔毫秒（默认 8000）
 *   QWEN_BATCH_STYLE_REF    全员画风锁定的参考资产ID（可选）
 */
import fs from 'node:fs';
import path from 'node:path';
import { generateOne, isDemoMode, ASSETS_ROOT } from '../core.mjs';

// ─── 26 名数字员工名册（与 web/src/utils/digital-employee-roster.ts 同口径）───
const ROSTER = [
  { id: 1, name: '秘书｜全局总调度智能体', dept: '总调度中枢' },
  { id: 2, name: '经营分析助理', dept: '高管协同组' },
  { id: 3, name: '战略研判助理', dept: '高管协同组' },
  { id: 4, name: '财务核算助理', dept: '财务部' },
  { id: 5, name: '预算管控助理', dept: '财务部' },
  { id: 6, name: '税务合规助理', dept: '财务部' },
  { id: 7, name: '内容营销助理', dept: '市场部' },
  { id: 8, name: '品牌推广助理', dept: '市场部' },
  { id: 9, name: '线索研判助理', dept: '市场部' },
  { id: 10, name: '客户跟进专员', dept: '销售&客户部' },
  { id: 11, name: 'CRM客户助理', dept: '销售&客户部' },
  { id: 12, name: '商务谈判助理', dept: '销售&客户部' },
  { id: 13, name: '项目计划助理', dept: '项目实施部' },
  { id: 14, name: '项目风控助理', dept: '项目实施部' },
  { id: 15, name: '交付文档助理', dept: '项目实施部' },
  { id: 16, name: '需求分析助理', dept: '技术研发部' },
  { id: 17, name: '技术文档助理', dept: '技术研发部' },
  { id: 18, name: '测试校验助理', dept: '技术研发部' },
  { id: 19, name: '供应链助理', dept: '供应链生产部' },
  { id: 20, name: '生产工艺助理', dept: '供应链生产部' },
  { id: 21, name: '工单处理助理', dept: '售后运维部' },
  { id: 22, name: '客户回访助理', dept: '售后运维部' },
  { id: 23, name: '方案撰写工程师', dept: '文档智库组' },
  { id: 24, name: '知识库助理', dept: '文档智库组' },
  { id: 25, name: '人事行政助理', dept: '综合行政组' },
  { id: 26, name: '会议纪要助理', dept: '综合行政组' },
];

const INTERVAL_MS = Number(process.env.QWEN_BATCH_INTERVAL_MS || 8_000);
const PROGRESS_PATH = path.join(ASSETS_ROOT, 'batch-progress.json');

// ─── 进度文件（原子写）───────────────────────────────────
function writeProgress(state) {
  fs.mkdirSync(ASSETS_ROOT, { recursive: true });
  const tmp = PROGRESS_PATH + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
  fs.renameSync(tmp, PROGRESS_PATH);
}

function readProgress() {
  try { return JSON.parse(fs.readFileSync(PROGRESS_PATH, 'utf8')); } catch { return null; }
}

// ─── 主流程 ──────────────────────────────────────────────
const arg = process.argv[2] || '';
let queue = ROSTER;
if (/^\d+$/.test(arg)) queue = ROSTER.slice(0, Number(arg));           // 前 N 人
else if (/^\d+(,\d+)*$/.test(arg)) {
  const ids = arg.split(',').map(Number);
  queue = ROSTER.filter((r) => ids.includes(r.id));
}

const batchId = `batch_${new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)}_${Math.random().toString(16).slice(2, 6)}`;
const state = {
  batch_id: batchId,
  status: 'running',
  demo: isDemoMode(),
  total: queue.length,
  done: 0,
  failed: 0,
  current: null,
  started_at: new Date().toISOString(),
  finished_at: null,
  results: [],
};
writeProgress(state);
console.log(`[batch] ${batchId} start: ${queue.length} staff, demo=${state.demo}, interval=${INTERVAL_MS}ms`);

const styleRefAll = process.env.QWEN_BATCH_STYLE_REF || null;
const failures = [];

for (const staff of queue) {
  state.current = { id: staff.id, name: staff.name, dept: staff.dept };
  writeProgress(state);
  console.log(`[batch] generate #${staff.id} ${staff.name} (${staff.dept})`);

  const t0 = Date.now();
  const r = await generateOne({ agentName: staff.name, dept: staff.dept, styleRefAssetId: styleRefAll, variant: 1 });
  const elapsed = ((Date.now() - t0) / 1000).toFixed(1);

  if (r.ok) {
    state.done += 1;
    state.results.push({
      id: staff.id, name: staff.name, dept: staff.dept,
      asset_id: r.asset.asset_id, file_path: r.asset.file_path,
      template: r.asset.template, elapsed_s: Number(elapsed),
    });
    console.log(`[batch] ok #${staff.id} → ${r.asset.asset_id} (${elapsed}s)`);
  } else {
    state.failed += 1;
    const failure = {
      id: staff.id, name: staff.name, dept: staff.dept,
      error: r.error, at: new Date().toISOString(),
    };
    state.results.push(failure);
    failures.push(failure);
    console.error(`[batch] FAIL #${staff.id} ${staff.name}: ${r.error?.code} ${r.error?.message} — continue`);
    // 失败记录日志，不中断整体任务
  }
  writeProgress(state);
  if (staff !== queue[queue.length - 1]) await new Promise((res) => setTimeout(res, INTERVAL_MS));
}

state.current = null;
state.status = 'completed';
state.finished_at = new Date().toISOString();
writeProgress(state);
console.log(`[batch] ${batchId} completed: ok=${state.done} fail=${state.failed}/${state.total}`);
if (failures.length > 0) {
  console.error(`[batch] failures: ${failures.map((f) => `#${f.id}${f.name}(${f.error.code})`).join(', ')}`);
}
// script 任务退出码 0（部分失败不算任务失败，明细看进度文件）
process.exit(0);
