/**
 * Bot 群聊 · 专家账号部署脚本。
 *
 * 把专家角色库的 13 个数字员工（主持人 + 12 专家）以「每个用户各自一份」
 * 幂等部署到系统里的全部账号名下（前端"添加成员"下拉只显示当前用户自己的
 * profile，所以必须按 owner 逐个落库）。
 *
 * 可选：SEED_DEMO_GROUPS=1 时额外为 OWNER_ID 用户创建 3 支示例小组与
 * 已收敛的讨论流（默认关闭，避免污染真实工作台）。
 *
 * 幂等可重复跑。用法：npx tsx src/seed-bot-groups.ts
 */
import './load-env.js';
import { initDatabase, getDb, closeDatabase } from './db.js';
import { ensureExpertRoleProfiles } from './bot-group-expert-library.js';
import {
  ensureBotGroupSchema,
  createBotGroup,
  addMember,
  createTurn,
  finishTurn,
  appendTurnMessage,
} from './bot-group-store.js';

function listAllUserIds(): string[] {
  const rows = getDb()
    .prepare(
      `SELECT id FROM users WHERE status = 'active' ORDER BY created_at ASC`,
    )
    .all() as Array<{ id: string }>;
  return rows.map((r) => r.id);
}

function seedDemoTurn(
  groupId: string,
  opts: {
    moderatorProfileId: string;
    request: string;
    context?: string;
    messages: Array<{
      profile_id: string;
      kind: 'directive' | 'reply' | 'final';
      content: string;
    }>;
    conclusion: string;
    summary?: string;
  },
): void {
  const turn = createTurn({
    group_id: groupId,
    request: opts.request,
    context: opts.context,
    moderator_profile_id: opts.moderatorProfileId,
  });
  opts.messages.forEach((m) =>
    appendTurnMessage({
      turn_id: turn.id,
      group_id: groupId,
      actor_profile_id: m.profile_id,
      kind: m.kind,
      content: m.content,
    }),
  );
  finishTurn(turn.id, {
    status: 'done',
    conclusion: opts.conclusion,
    summary: opts.summary,
  });
}

async function main(): Promise<void> {
  initDatabase();
  ensureBotGroupSchema();

  const userIds = listAllUserIds();
  console.log(`开始为 ${userIds.length} 个账号部署 13 个专家角色…`);
  for (const userId of userIds) {
    ensureExpertRoleProfiles(userId);
    console.log(`  ✓ ${userId}`);
  }
  console.log('部署完成。');

  if (process.env.SEED_DEMO_GROUPS === '1') {
    const ownerId = process.env.OWNER_ID || userIds[0];
    if (ownerId) {
      ensureExpertRoleProfiles(ownerId);
      const g1 = createBotGroup({
        owner_user_id: ownerId,
        name: '镜盒 OEM 报价会审',
        description: '主持人（财务 + 销售 + 策划）会审眼镜盒 OEM 报价策略',
      });
      addMember({
        group_id: g1.id,
        profile_id: `${ownerId}::expert-host`,
        role: '主持人',
        is_host: true,
      });
      addMember({
        group_id: g1.id,
        profile_id: `${ownerId}::expert-finance`,
        role: '财务',
      });
      addMember({
        group_id: g1.id,
        profile_id: `${ownerId}::expert-sales`,
        role: '销售',
      });
      addMember({
        group_id: g1.id,
        profile_id: `${ownerId}::expert-plan`,
        role: '策划',
      });
      seedDemoTurn(g1.id, {
        moderatorProfileId: `${ownerId}::expert-host`,
        request:
          '客户把我们眼镜盒 OEM 报价压到 55 元/只，目标是成交 60，该怎么谈？',
        context:
          '毛坯成本约 12 元/只，电镀+装配+模具分摊约 38 元/只；客户年采购量 3 万只。',
        messages: [
          {
            profile_id: `${ownerId}::expert-host`,
            kind: 'directive',
            content:
              '各位，客户压价到 55，目标 60。财务先给成本与让价底限，销售评估客户诚意，策划想增值谈法。',
          },
          {
            profile_id: `${ownerId}::expert-finance`,
            kind: 'reply',
            content:
              '按 12 毛坯 + 38 加工分摊，单位完全成本约 50 元，含税价 55 仅剩约 9% 毛利，扣除账期与包装基本贴本。让价底线建议守 58，55 必须换取增量或预付。',
          },
          {
            profile_id: `${ownerId}::expert-sales`,
            kind: 'reply',
            content:
              '客户报 55 应是参考散客价试探。年采购 3 万只是稳定订单，可用"满量阶梯返点"换 59-60 成交，并绑定首次下单 30% 预付。',
          },
          {
            profile_id: `${ownerId}::expert-plan`,
            kind: 'reply',
            content:
              '增值谈法：承诺 45 天交付、免费环保包装与第二色打样作为让步对价，把"降价"换成"服务+批量返点"，把价格锚定回 60。',
          },
          {
            profile_id: `${ownerId}::expert-host`,
            kind: 'final',
            content:
              '结论：守 60 为目标、58 为底线；用 3 万年量阶梯返点 + 预付 + 免费服务换价，55 仅在同配置退出的前提下以特批形式接单。',
          },
        ],
        conclusion:
          '报价策略：标价 60、底线 58。以"3 万年量阶梯返点 + 30% 预付 + 免费环保包装/二色打样"作为让步对价，把客户锚定回 60；55 元仅在客户接受"标准配置降配或特批流程、责任与账期收紧"时才可接单。',
        summary:
          '财务守 58，销售与策划用批量返点+预付+增值服务换价，主持人收敛为 60 目标/58 底线。',
      });
      console.log(`示例小组已创建: ${g1.id}（owner=${ownerId}）`);
    }
  }

  closeDatabase();
}

void main();
