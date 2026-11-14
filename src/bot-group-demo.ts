/**
 * Bot 群聊 · 极简触发入口（演示脚本）。
 *
 * 用法：
 *   npx tsx src/bot-group-demo.ts [maxRounds]
 *
 * 前置：HappyClaw 的 Provider 已配置（db 里已存 key，或环境变量有 ANTHROPIC_API_KEY）。
 * 效果：创建「财务 / 销售 / 策划」三名 Bot + 一名主持人组成的团队，喂一个
 *       报价审核任务，由主持 Agent 编排讨论，最终打印完整群广播流与结论。
 */
import './load-env.js';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { initDatabase, getDb } from './db.js';
import { logger } from './logger.js';
import {
  addMember,
  createBotGroup,
  createTurn,
  getTurn,
  listMembers,
  listTurnMessages,
} from './bot-group-store.js';
import { runBotGroupTurn } from './bot-group-orchestrator.js';
import { sdkQuery } from './sdk-query.js';
import { closeDatabase } from './db.js';

const OWNER_ID = 'demo-owner';

function upsertDemoProfile(id: string, name: string, identity: string): void {
  const db = getDb();
  const ts = new Date().toISOString();
  db.prepare(
    `INSERT INTO agent_profiles
       (id, owner_user_id, name, identity_prompt, prompt_mode, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'append', ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       name = excluded.name,
       identity_prompt = excluded.identity_prompt,
       updated_at = excluded.updated_at`,
  ).run(id, OWNER_ID, name, identity, ts, ts);
}

async function main(): Promise<void> {
  initDatabase();
  const maxRounds = Number(process.argv[2]) || 10;

  // 彻底隔离 Claude SDK/CLI 的用户目录写入到项目内，绕开 TRAE 沙箱对 ~/.claude 的拦截。
  // 除 CLAUDE_CONFIG_DIR(.claude) 外，CLI 还按 HOME 根写 ~/.claude.json，故一并重定向 HOME。
  const demoHome = join(process.cwd(), 'data', 'demo-home');
  mkdirSync(join(demoHome, '.claude', 'sessions'), { recursive: true });
  process.env.HOME = demoHome;
  process.env.USERPROFILE = demoHome;
  process.env.HOMEDRIVE = demoHome.slice(0, 2);
  process.env.HOMEPATH = demoHome.slice(2);
  const claudeConfigDir = join(demoHome, '.claude');

  // 链路自检：单独调一次 Claude 并计时，先确认 provider 可用与响应速度。
  console.log('[bot-demo] 链路自检（单次 Claude 调用）...');
  const t0 = Date.now();
  const smoke = await sdkQuery('请只回复两个字：收到', {
    system: '你是连通性测试助手。',
    claudeConfigDir,
  });
  console.log(
    `[bot-demo] 链路自检 ${smoke ? '通过' : '失败'}，耗时 ${((Date.now() - t0) / 1000).toFixed(1)}s`,
  );
  if (!smoke) {
    closeDatabase();
    console.error('[bot-demo] Claude 链路不可用，终止。');
    process.exit(1);
  }

  upsertDemoProfile(
    'demo-host',
    '会议主持人',
    '你负责主持团队讨论、调度成员发言次序、判断何时达成结论。不直接产出业务方案。',
  );
  upsertDemoProfile(
    'demo-finance',
    '财务',
    '你是资深财务分析师，精通成本核算、毛利率、回款周期与风险控制，对报价中的价格底线非常敏锐。',
  );
  upsertDemoProfile(
    'demo-sales',
    '销售',
    '你是资深销售总监，深谙客户心理与谈判策略，擅长包装报价亮点、促成成交，并评估客户接受度。',
  );
  upsertDemoProfile(
    'demo-plan',
    '策划',
    '你是资深产品策略顾问，擅长把报价拆解为可落地的方案、增加附加值与差异化卖点，让价格看起来物有所值。',
  );

  const group = createBotGroup({
    owner_user_id: OWNER_ID,
    name: '报价审核小组',
    description: '财务+销售+策划 三方会审客户报价（bot 模式演示）',
  });
  addMember({
    group_id: group.id,
    profile_id: 'demo-finance',
    role: '财务',
    sort_order: 2,
  });
  addMember({
    group_id: group.id,
    profile_id: 'demo-sales',
    role: '销售',
    sort_order: 3,
  });
  addMember({
    group_id: group.id,
    profile_id: 'demo-plan',
    role: '策划',
    sort_order: 4,
  });
  addMember({
    group_id: group.id,
    profile_id: 'demo-host',
    role: '主持人',
    is_host: true,
    sort_order: 1,
  });
  console.log(
    `[bot-demo] 团队「${group.name}」已就绪，成员 ${listMembers(group.id).length} 名`,
  );
  console.log(
    `[bot-demo] 本轮上限 ${maxRounds}，开始编排讨论（真实调用 Claude，可能需要几分钟）...\n`,
  );

  const turn = createTurn({
    group_id: group.id,
    request:
      '我们给客户报了一个 8 万元的定制项目，客户嫌贵。请三方会审：财务把关成本与底价，' +
      '销售判断客户谈判空间与话术，策划给出提价保利润的增值方案，最后给出一个统一报价策略并给出最终建议报价。',
    context: '成本约 5.2 万，行业同类均价 7 万，客户预算在 6-6.5 万之间。',
    moderator_profile_id: 'demo-host',
  });

  // 实时进度：编排每入一条群消息就流式打印，避免干等。
  const members = listMembers(group.id);
  const nameOf = new Map(members.map((m) => [m.profile_id, m.role]));
  const polled = new Set<number>();
  function pollProgress(): void {
    for (const m of listTurnMessages(turn.id)) {
      if (polled.has(m.seq)) continue;
      polled.add(m.seq);
      const who =
        m.kind === 'directive' || m.kind === 'final'
          ? '[主持人]'
          : (nameOf.get(m.actor_profile_id) ?? m.actor_profile_id);
      const head = m.content.replace(/\s+/g, ' ').slice(0, 200);
      console.log(
        `\n▪ ${who}（${m.kind}）› ${head}${m.content.length > 200 ? '…' : ''}`,
      );
    }
  }
  const poll = setInterval(pollProgress, 1500);

  const result = await runBotGroupTurn({
    group,
    turnId: turn.id,
    request: getTurn(turn.id)!.request,
    context: getTurn(turn.id)!.context ?? undefined,
    maxRounds,
    claudeConfigDir,
  });
  clearInterval(poll);

  console.log('\n──────────────── 讨论全文 ────────────────');
  for (const msg of listTurnMessages(turn.id)) {
    const who =
      msg.kind === 'final'
        ? '[结论]'
        : (nameOf.get(msg.actor_profile_id) ?? msg.actor_profile_id);
    const tag =
      msg.kind === 'directive'
        ? '📢 主持人点名'
        : msg.kind === 'reply'
          ? '💬'
          : '';
    console.log(`\n── ${who} ${tag} ──`);
    console.log(msg.content);
  }
  const t = getTurn(turn.id)!;
  console.log('\n──────────────── 结果 ────────────────');
  console.log(`状态：${t.status}（共 ${result.rounds} 轮）`);
  if (t.conclusion) console.log(`\n最终建议报价：\n${t.conclusion}`);
  if (t.error) console.log(`\n错误：${t.error}`);
  console.log(`\n团队 id: ${group.id}，本次 turn id: ${turn.id}`);

  closeDatabase();
}

main().catch((err) => {
  logger.error(
    { err: (err as Error).message?.slice(0, 400) },
    'bot-group-demo failed',
  );
  console.error(`\n演示失败：${(err as Error).message}`);
  try {
    closeDatabase();
  } catch {
    /* ignore */
  }
  process.exit(1);
});
