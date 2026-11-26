/**
 * 能力 ↔ 智能体 / 业务模块 / 知识库 对应核对（docs/182 的 45 项）
 *
 * 只做可验证的两类事：
 *   A. 硬核对：182 里写的 profileId 是否真实存在于画像库；45 个编号是否齐全、
 *      是否被 staff-capability-map（智能体详情页的能力编号）反向覆盖。
 *   B. 文字核对：三列里有多少项明确写了「待补 / 未建 / 暂不指定」——这决定
 *      「文档写了对应」和「系统里真对应」之间的差距，不能混为一谈。
 *
 * 输出：.shots/capability-audit/report.md + summary.json
 */
import fs from 'node:fs';
import path from 'node:path';

const OUT = '.shots/capability-audit';
fs.mkdirSync(OUT, { recursive: true });

const read = (p) => fs.readFileSync(p, 'utf8');
const doc182 = read('docs/182-45项全量重编排-智能体加工具加知识库加业务模块-20261125.md');
const doc175 = fs.readdirSync('docs').find((f) => f.startsWith('175-'));
const doc175Text = read(path.join('docs', doc175));

/* ---------- 1. 45 项权威名单 ---------- */
const all45 = [...new Set(doc175Text.match(/T[0-9]-[0-9]{2}/g) || [])].sort();

/* ---------- 2. 解析 182 表格 ---------- */
const rows = [];
for (const line of doc182.split('\n')) {
  if (!line.startsWith('|')) continue;
  if (!/T[0-9]-[0-9]{2}/.test(line)) continue;
  const cells = line.split('|').slice(1, -1).map((c) => c.trim());
  if (cells.length < 6) continue;
  const [idCell, name, agent, odoo, kb, biz, status] = cells;
  const ids = (idCell.match(/T[0-9]-[0-9]{2}/g) || []);
  if (!ids.length) continue;
  rows.push({ ids, name, agent, odoo, kb, biz, status: status ?? '' });
}

/* ---------- 3. 画像库真实 profileId ---------- */
const libFiles = ['src/bot-group-staff-library.ts', 'src/bot-group-staff-library-v2.ts'];
const realProfiles = new Set();
for (const f of libFiles) {
  for (const m of read(f).matchAll(/profileId:\s*'([a-z0-9-]+)'/g)) realProfiles.add(m[1]);
}

/* ---------- 4. staff-capability-map 反向覆盖 ---------- */
const mapText = read('src/staff-capability-map.ts');
const mapCoverage = new Map(); // 编号 -> Set(profileId)
{
  const entryRe = /'([a-z0-9-]+)':\s*\{\s*capabilityRefs:\s*\[([^\]]*)\]/g;
  for (const m of mapText.matchAll(entryRe)) {
    const pid = m[1];
    for (const id of m[2].match(/T[0-9]-[0-9]{2}/g) || []) {
      if (!mapCoverage.has(id)) mapCoverage.set(id, new Set());
      mapCoverage.get(id).add(pid);
    }
  }
}

/* ---------- 5. 统计 ---------- */
const idInDoc = new Set(rows.flatMap((r) => r.ids));
const missing = all45.filter((id) => !idInDoc.has(id));
const extra = [...idInDoc].filter((id) => !all45.includes(id));

const agentProfiles = new Set();
for (const r of rows) for (const m of r.agent.matchAll(/`([a-z0-9-]+)`/g)) agentProfiles.add(m[1]);
const ghostProfiles = [...agentProfiles].filter((p) => !realProfiles.has(p));

const flagged = { agent: [], odoo: [], kb: [], biz: [] };
const flagRules = {
  agent: /暂不指定|无对应|不指定/,
  odoo: /待补|缺|未接|没有/,
  kb: /待补|待定|待拍板|待定义|—/,
  biz: /未建|待建|不建页面|无页面|未做/,
};
for (const r of rows) {
  for (const k of Object.keys(flagRules)) {
    if (flagRules[k].test(r[k])) flagged[k].push({ ids: r.ids, name: r.name, cell: r[k] });
  }
}

const kbDash = rows.filter((r) => /^`?—`?/.test(r.kb.trim())).length;
const kbPending = rows.filter((r) => /待补|待定|待拍板|待定义/.test(r.kb)).length;
const bizDash = rows.filter((r) => /^`?—`?/.test(r.biz.trim())).length;
const bizNotBuilt = rows.filter((r) => /未建|待建|不建页面|无页面/.test(r.biz)).length;
const covered = all45.filter((id) => mapCoverage.has(id));
const uncovered = all45.filter((id) => !mapCoverage.has(id));

/* ---------- 6. 报告 ---------- */
const bizHas = rows.filter((r) => /已有/.test(r.biz)).length;
const kbHas = rows.filter((r) => /已有|已建|骨架已建|在库/.test(r.kb)).length;

const L = [];
L.push('# 能力对应核对（自动生成）\n');
L.push(`生成时间：${new Date().toISOString()}\n`);
L.push('## 1. 编号完整性\n');
L.push(`- 权威名单（docs/175）：**${all45.length}** 项`);
L.push(`- docs/182 表格覆盖：**${idInDoc.size}** 项（${rows.length} 行，含合并行）`);
L.push(`- 182 缺失：${missing.length ? missing.join('、') : '无'}`);
L.push(`- 182 多出：${extra.length ? extra.join('、') : '无'}\n`);

L.push('## 2. 智能体（硬核对）\n');
L.push(`- 182 里出现的 profileId：**${agentProfiles.size}** 个`);
L.push(`- 画像库里查不到的：${ghostProfiles.length ? ghostProfiles.map((p) => '`' + p + '`').join('、') : '无'}`);
L.push(`- 明确写「暂不指定 / 无对应」的：**${flagged.agent.length}** 行`);
for (const f of flagged.agent) L.push(`  - ${f.ids.join('/')} ${f.name} — ${f.cell}`);
L.push('');

L.push('## 3. 反向覆盖（智能体详情页里挂的能力编号）\n');
L.push(`- 45 项中已被某个智能体 capabilityRefs 引用的：**${covered.length}** 项`);
L.push(`- 没有任何智能体承接的：**${uncovered.length}** 项${uncovered.length ? ' — ' + uncovered.join('、') : ''}`);
L.push('');
for (const id of all45) {
  const ps = mapCoverage.get(id);
  L.push(`| ${id} | ${ps ? [...ps].map((p) => '`' + p + '`').join(' ') : '—'} |`);
}
L.push('');

L.push('## 4. 业务模块（文字判定，按 182 原话）\n');
L.push(`- 写「未建 / 待建 / 不建页面」：**${bizNotBuilt}** 行`);
L.push(`- 写 \`—\`（对话内出稿、不建页面）：**${bizDash}** 行`);
for (const f of flagged.biz) L.push(`  - ${f.ids.join('/')} ${f.name} — ${f.cell}`);
L.push('');

L.push('## 5. 知识库（文字判定，按 182 原话）\n');
L.push(`- 写「待补 / 待定 / 待拍板」：**${kbPending}** 行`);
L.push(`- 写「已有 / 已建 / 骨架已建」：**${kbHas}** 行`);
L.push(`- 写 \`—\`（不需要知识库）：**${kbDash}** 行`);
L.push('');
L.push('> 注意：知识库列写的是「要给智能体补什么内容」的**计划**，不等于库里已有条目。');
L.push('> 本机知识库实际条目数需另查（`knowledge` 相关表），本文不代填。');
L.push('');

L.push('## 6. 45 项明细（182 原表）\n');
L.push('| 编号 | 能力 | 智能体 | Odoo | 知识库 | 业务模块 | 状态 |');
L.push('|---|---|---|---|---|---|---|');
for (const r of rows) {
  const esc = (s) => s.replace(/\|/g, '/');
  L.push(`| ${r.ids.join('/')} | ${esc(r.name)} | ${esc(r.agent)} | ${esc(r.odoo)} | ${esc(r.kb)} | ${esc(r.biz)} | ${esc(r.status)} |`);
}

fs.writeFileSync(path.join(OUT, 'report.md'), L.join('\n'));
fs.writeFileSync(
  path.join(OUT, 'summary.json'),
  JSON.stringify(
    {
      total45: all45.length,
      inDoc: idInDoc.size,
      rows: rows.length,
      missing,
      extra,
      profilesInDoc: agentProfiles.size,
      ghostProfiles,
      covered: covered.length,
      uncovered,
      kbPending,
      kbDash,
      bizNotBuilt,
      bizDash,
      agentUnassigned: flagged.agent.length,
    },
    null,
    2,
  ),
);

console.log(JSON.stringify(JSON.parse(fs.readFileSync(path.join(OUT, 'summary.json'), 'utf8')), null, 2));
