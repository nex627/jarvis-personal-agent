/**
 * Bot 群聊 · 智能组队演示脚本。
 *
 * 用法：
 *   npx tsx src/bot-group-auto-demo.ts [maxRounds]
 *
 * 前置：HappyClaw 的 Provider 已配置（db 里已存 key，或环境变量有 ANTHROPIC_API_KEY）。
 * 效果：用户只给一个任务，主持人 AI 自行从专家库选角 → 动态建团 → 跑群聊讨论 → 收敛结论。
 */
import './load-env.js';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { initDatabase, getDb, closeDatabase } from './db.js';
import { listMembers, listTurnMessages, getTurn } from './bot-group-store.js';
import { runAutoGroupTurn } from './bot-group-auto-orchestrator.js';
import { EXPERT_ROLES } from './bot-group-expert-library.js';

const OWNER_ID = 'demo-owner';

function upsertDemoProfile(id: string, name: string, identity: string): void {
  const db = getDb();
  const ts = new Date().toISOString();
  db.prepare(
    `INSERT INTO agent_profiles
       (id, owner_user_id, name, identity_prompt, prompt_mode, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'append', ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       identity_prompt = excluded.identity_prompt,
       updated_at = excluded.updated_at`,
  ).run(id, OWNER_ID, name, identity, ts, ts);
}

async function main(): Promise<void> {
  initDatabase();

  // 设备 X 专家角色（含主持人）的 profile，确保角色库可被注册。
  for (const r of EXPERT_ROLES)
    upsertDemoProfile(r.profileId, r.name, r.systemPrompt);

  // 彻底隔离 HOME/CLAUDE_CONFIG_DIR，绕开沙箱写入拦截（与 bot-group-demo 同理）。
  // 每次用全新目录，避免 SDK 复用旧会话导致选角调用卡死。
  const home = join(process.cwd(), 'data', `auto-demo-${Date.now()}`);
  mkdirSync(join(home, '.claude', 'sessions'), { recursive: true });
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  process.env.HOMEDRIVE = home.slice(0, 2);
  process.env.HOMEPATH = home.slice(2);

  const maxRounds = Number(process.argv[2]) || 12;

  const request =
    '客户对我们眼镜盒 OEM 的报价压价到 55 元/只，但目标是成交 60 元/只。' +
    '毛坯成本约 12 元/只，单工序电镀+装配加模具分摊合计约 38 元/只。' +
    '请组队讨论：该不该接受 55 元？最低能守到多少？怎么让客户接受 60？给出最终报价策略。';
  const context =
    '行业均价约 65 元；客户年采购量 3 万只；我们的设备吨位与良率比同行高 8%。' +
    '交付期要求 45 天内保证 30% 预付。';

  console.log('==================================================');
  console.log('【智能组队】主持人收到任务，正在自选专家成团...');
  console.log('任务：' + request);
  console.log('背景：' + context);
  console.log('==================================================');

  const r = await runAutoGroupTurn({
    ownerUserId: OWNER_ID,
    request,
    context,
    maxRounds,
    claudeConfigDir: join(home, '.claude'),
  }).catch((err) => {
    console.error('智能组队失败：', err);
    return null;
  });
  if (!r) {
    closeDatabase();
    return;
  }

  const members = listMembers(r.teamId);
  console.log(
    `\n✅ 主持人组队完成：${members.map((m) => `${m.role}`).join(' + ')}`,
  );
  console.log(`团队 id: ${r.teamId}，turn id: ${r.turnId}\n`);

  const msgs = listTurnMessages(r.turnId).sort((a, b) => a.seq - b.seq);
  console.log('──────────────── 群聊广播流 ────────────────');
  for (const m of msgs) {
    console.log(`\n[${m.actor_profile_id}]`);
    console.log(m.content);
  }

  const turn = getTurn(r.turnId);
  console.log('\n──────────────── 结论 ────────────────');
  console.log(`状态：${turn?.status}`);
  if (turn?.conclusion) console.log(turn.conclusion);
  else console.log('（本轮未产出收敛结论）');

  closeDatabase();
}

void main();
