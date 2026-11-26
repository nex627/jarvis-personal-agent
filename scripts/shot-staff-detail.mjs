// 详情页数据契约冒烟（docs/190 §4 / §9 验收 2、3、6）
//
// 验的是**接口侧**：能力卡字段是否下发、卡片数量与状态是否与 docs/191 对得上、
// 卡内是否混进编号与实现名、台账是否带来源。页面渲染另有截图脚本。
//
// 用法：node scripts/shot-staff-detail.mjs [baseUrl]
import process from 'node:process';

const BASE = process.argv[2] || 'http://127.0.0.1:8787';
const USER = process.env.SANSHI_USER || 'niuguangzu';
const PASS = process.env.SANSHI_PASS || 'Sanshi@2026';

let pass = 0;
let fail = 0;
const failures = [];

function check(ok, label, detail = '') {
  if (ok) {
    pass++;
    console.log(`  ✓ ${label}`);
  } else {
    fail++;
    failures.push(label + (detail ? ` — ${detail}` : ''));
    console.log(`  ✗ ${label}${detail ? ` — ${detail}` : ''}`);
  }
}

// 默认视图禁止出现：能力编号、实现名、表名、菜单号、模块名
const FORBIDDEN = [/T\d-\d\d/, /purchase-split/, /\bRFQ\b/, /account_move/, /menu_id/, /mrp_subcontracting/];

async function login() {
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: USER, password: PASS }),
  });
  if (!res.ok) throw new Error(`登录失败 ${res.status}`);
  const body = await res.json();
  const token = body.token ?? body.access_token;
  const cookie = res.headers.get('set-cookie');
  return {
    ...(token ? { authorization: `Bearer ${token}` } : {}),
    ...(cookie ? { cookie: cookie.split(';')[0] } : {}),
  };
}

async function main() {
  const headers = await login();
  const res = await fetch(`${BASE}/api/bot-groups/team-directory`, { headers });
  if (!res.ok) throw new Error(`team-directory ${res.status}`);
  const dir = await res.json();
  const all = dir.all ?? [];
  const selfBuilt = dir.selfBuilt ?? [];

  console.log('\n[1] 能力卡字段下发');
  check(all.length === 38, `编制 38 条（实际 ${all.length}）`);
  check(
    all.every((e) => Array.isArray(e.capability_cards)),
    '每条都有 capability_cards 数组',
  );
  const cards = all.flatMap((e) => e.capability_cards ?? []);
  // 11-26：市场情报的「产学研对接」错挂已删（docs/182 改判归属产品资料），58 → 57
  check(cards.length === 57, `合计 57 张卡（实际 ${cards.length}）`);
  check(
    cards.filter((c) => c.status === 'ready').length === 6,
    `已可用 6 张（实际 ${cards.filter((c) => c.status === 'ready').length}）`,
  );
  check(
    all.every((e) => (e.capability_cards ?? []).length <= 3),
    '每角色不超过 3 张卡',
  );

  console.log('\n[2] 默认视图无编号、无实现名');
  const offenders = [];
  for (const entry of all) {
    const copy = [
      entry.name,
      entry.tagline ?? '',
      ...(entry.capability_cards ?? []).flatMap((c) => [
        c.label,
        c.give,
        c.back,
        ...(c.tools ?? []).map((t) => t.display),
      ]),
    ].join(' ');
    const hit = FORBIDDEN.find((p) => p.test(copy));
    if (hit) offenders.push(`${entry.role_id}:${hit}`);
  }
  check(offenders.length === 0, '38 个角色的卡片文案均无编号/实现名', offenders.slice(0, 5).join(','));

  console.log('\n[3] 状态与边界');
  // 聚合口径见 docs/190 §4：全 ready → 现在就能用；含 partial → 部分可用；全 hold → 暂不可用。
  // 当前没有「每张卡都 ready」的角色，所以「现在就能用」应为 0（不拔高）。
  const byHero = all.reduce((acc, e) => {
    const key = e.hero_status?.key ?? 'none';
    acc[key] = (acc[key] ?? 0) + 1;
    return acc;
  }, {});
  check(
    (byHero.ready ?? 0) === 0 && (byHero.partial ?? 0) === 27 && (byHero.hold ?? 0) === 2 && (byHero.none ?? 0) === 9,
    'hero 分布 = 0 现在就能用 / 27 部分可用 / 2 暂不可用 / 9 无徽标',
    JSON.stringify(byHero),
  );
  check(
    all.every((e) => (e.capability_cards ?? []).length === 0 || e.hero_status !== null),
    '有卡角色必有 hero 状态；无卡角色不给徽标',
  );
  check(
    all.every((e) => (e.boundary_yes ?? []).length === 2),
    '每角色「会做」固定 2 条',
  );
  check(
    all.every((e) => (e.boundary_no ?? []).length >= 2),
    '每角色「不会做」至少 2 条',
  );

  console.log('\n[4] 自建智能体：设定说明四块');
  if (selfBuilt.length === 0) {
    check(true, '当前无自建智能体（跳过）');
  } else {
    check(
      selfBuilt.every((e) => (e.setting_blocks ?? []).length === 4),
      `自建 ${selfBuilt.length} 个，四块设定齐全`,
    );
    check(
      selfBuilt.every((e) => e.hero_status === null),
      '自建不给状态徽标（无工具目录，无从判定）',
    );
    check(
      selfBuilt.every((e) => (e.capability_cards ?? []).length === 0),
      '自建不给能力卡（改设定说明）',
    );
  }

  console.log('\n[5] 台账带来源');
  const sample = all.find((e) => e.role_id === 'staff-sourcing') ?? all[0];
  const actRes = await fetch(
    `${BASE}/api/bot-groups/team-activity?role_id=${encodeURIComponent(sample.role_id)}`,
    { headers },
  );
  const act = await actRes.json();
  check(actRes.ok, `team-activity 可读（${sample.role_id}）`);
  check(
    (act.tasks ?? []).every((t) => ['human', 'automation', 'agent'].includes(t.source)),
    '每条记录都有合法 source',
  );
  check(
    /所有派给|真实派发台账/.test(act.note ?? ''),
    'note 口径已改为「所有派给它的活」',
    act.note,
  );

  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) {
    console.log('失败项：');
    for (const f of failures) console.log(`  - ${f}`);
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error('冒烟失败：', err.message);
  process.exitCode = 1;
});
