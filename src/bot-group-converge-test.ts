/**
 * 收敛判定 · 纯逻辑离线自测（不调用真实 Claude）。
 *
 * 验证 bot-group-orchestrator 里三个关键分支：
 *  1) hasConvergenceSignal —— 强收敛信号检测是否命中/不命中；
 *  2) tryParseHostDecision —— 主持人 JSON 指令解析（delegate / finish / 非标）；
 *  3) forceConclude 的收尾约束语义，通过解析器行为间接覆盖。
 *
 * 用法：npx tsx src/bot-group-converge-test.ts
 */
import {
  hasConvergenceSignal,
  tryParseHostDecision,
} from './bot-group-orchestrator.js';

let pass = 0;
let fail = 0;

function assert(cond: boolean, name: string, detail?: string): void {
  if (cond) {
    pass += 1;
    console.log(`  ✓ ${name}`);
  } else {
    fail += 1;
    console.error(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

function section(title: string): void {
  console.log(`\n【${title}】`);
}

// ── 1. 收敛信号检测 ──
section('hasConvergenceSignal');

assert(
  hasConvergenceSignal('统一报价策略：锚 8 万，主推 7.0，成交目标 6.8'),
  '命中「统一…策略」',
);
assert(
  hasConvergenceSignal('最终建议报价：6.8 万元'),
  '命中「最终(建议)报价」',
);
assert(
  hasConvergenceSignal('得出最终结论：不做低于 6.3 的单'),
  '命中「最终结论」',
);
assert(
  hasConvergenceSignal('这是一份可直接签字的工作方案'),
  '命中「可直接签字」',
);
assert(hasConvergenceSignal('行动项：明天上午财务出核单'), '命中「行动项」');
assert(hasConvergenceSignal('一句话总结：价格守 6.5'), '命中「一句话总结」');
assert(
  !hasConvergenceSignal('财务口径据此统一：安全底价=6.3 万'),
  '普通补充发言不误触发',
);
assert(!hasConvergenceSignal('让客户自己选 A / B 档即可'), '纯讨论不触发');

// ── 2. 主持人指令解析 ──
section('tryParseHostDecision');

let d = tryParseHostDecision(
  '{"action":"delegate","target_profile_id":"demo-finance","instruction":"复核成本口径"}',
);
assert(
  d?.action === 'delegate' && d.target_profile_id === 'demo-finance',
  '解析 delegate 派活指令',
);

d = tryParseHostDecision(
  '{"action":"finish","conclusion":"最终报价 6.8 万","summary":"三方已收敛"}',
);
assert(
  d?.action === 'finish' && d.conclusion === '最终报价 6.8 万',
  '解析 finish 收尾指令',
);

// 主持人偶尔用 Markdown 代码块包裹 JSON（降噪容错）
d = tryParseHostDecision(
  '```json\n{"action":"finish","conclusion":"同意 6.8 万成交","summary":"无异议"}\n```',
);
assert(d?.action === 'finish', '容忍 Markdown 代码块包裹的 JSON');

d = tryParseHostDecision('我再想一想，派谁合适呢？');
assert(d === null, '非 JSON 文本返回 null（走兜底点名）');

d = tryParseHostDecision('{"action":"do_something","foo":"bar"}');
assert(d === null, '未知 action 返回 null（不误判为合法指令）');

// ── 3. 收尾约束的解析语义 ──
section('forceConclude 收尾约束（解析层）');

// 收尾轮只允许 finish；若模型误输出 delegate，forceConclude 应判定为不可收尾
d = tryParseHostDecision(
  '{"action":"delegate","target_profile_id":"demo-sales","instruction":"再补一版"}',
);
assert(
  d?.action === 'delegate',
  '收尾轮模型若误给 delegate，会被拦截（不为null即可识别）',
);

// 空文本
d = tryParseHostDecision('');
assert(d === null, '空文本返回 null');

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail > 0 ? 1 : 0);
