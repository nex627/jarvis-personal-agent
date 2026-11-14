#!/usr/bin/env node
/**
 * 补充「外贸新手第一课：认识发票与装箱单」三节课的正文。
 *
 * 背景：这三节当初是占位内容（40–50 字），学员点开只看到一句空话。内容按
 * UCP 600 / ISBP 745 的审单口径与海关「四单一致」要求重写，面向管道管件出口。
 *
 * 幂等：默认只在现有正文 < 200 字时才写入；已有长正文则跳过。
 * 强制覆盖：node scripts/seed-academy-lessons.mjs --force
 *
 * 用法：node scripts/seed-academy-lessons.mjs
 */
import crypto from 'node:crypto';
import path from 'node:path';
import Database from 'better-sqlite3';

const FORCE = process.argv.includes('--force');
const DB_PATH = process.env.SANSHI_DB_PATH ?? path.resolve('data/db/messages.db');

const LESSONS = [
  {
    title: '第1节：发票的要素与常见错误',
    content: `## 一句话定位

商业发票（Commercial Invoice）回答的是"卖了什么、值多少钱"。报关靠它计税、信用证靠它审单、客户靠它付款——它是整票单证的锚。

## 必备的 12 个要素

1. **单据名称**：显式写 Commercial Invoice。写 Proforma Invoice（形式发票）在信用证项下会被拒收。
2. **发票号与日期**
3. **卖方 / 信用证受益人**：名称、地址与信用证受益人完全一致
4. **买方 / 信用证申请人**：UCP 600 第 18 条(d) 要求必须开给**申请人**，不是收货人、也不是通知方
5. **合同号 / PO 号**；信用证项下还要写信用证号
6. **货物描述**：与信用证**逐词对应**（ISBP 745 A20），不能自行简化或翻译
7. **数量、单价、总价、币别**
8. **贸易术语**：CIF / FOB + 指定港口 + Incoterms 版本
9. **唛头**（没有就写 N/M）
10. **原产地**
11. **付款条件**
12. **签字**：ISBP 745 规定发票**无需签字**，除非信用证明确要求

## 三条硬红线

| 红线 | 依据 | 违反后果 |
| --- | --- | --- |
| 金额不得超过信用证金额 | UCP 600 18(c) | 不符点，开证行可拒付 |
| 必须开给信用证申请人 | UCP 600 18(d) | 不符点 |
| 发票日期不得晚于装运日 | ISBP 745 A23 | 装运时间逻辑被质疑 |

## 法兰管件的 5 个高频错误

1. **品名简写**：信用证写 Carbon Steel Forged Flange, ASME B16.5, CL150, RF, DN100，发票只写 flange —— 不符点。
2. **规格漏项**：法兰必须写全「材质 + 标准 + 压力等级 + 密封面 + 尺寸」五件套，缺一项客户清关就可能被质疑归类。
3. **单位混用**：法兰、管件按 PCS 计价，但报价单常按 SET 或吨——发票单位必须与合同一致。
4. **贸易术语漏港口**：只写 CIF 不写 CIF Rotterdam，等于没写。
5. **多塞费用**：把模具费、样品费、佣金塞进发票，既可能超出信用证金额，也属于信用证未要求的费用。

## 可操作示例

信用证原文：CARBON STEEL FORGED FLANGE, ASTM A105, ASME B16.5, CL150, RF, DN100, 500 PCS

- 正确写法：Carbon Steel Forged Flange, ASTM A105, ASME B16.5, CL150, RF, DN100, 500 PCS, USD 12.50/PC, USD 6,250.00, CIF Rotterdam Incoterms 2020
- 错误写法：Flange A105 DN100 500pcs —— 材质标准压力密封面全丢，银行必提不符点

## 出货前自查

- [ ] 抬头是 Commercial Invoice
- [ ] 买方 = 信用证申请人，不是收货人
- [ ] 货物描述与信用证逐词比对过
- [ ] 单价 × 数量 = 总价，且总价 ≤ 信用证金额
- [ ] 币别与信用证一致
- [ ] 贸易术语含港口与 Incoterms 版本
- [ ] 发票日期不晚于提单日期
- [ ] 没有信用证未要求的额外费用`,
  },
  {
    title: '第2节：装箱单的编制逻辑',
    content: `## 一句话定位

发票说"卖了什么"，装箱单（Packing List）说"货在哪、怎么装的"。它不显示价格，但报关、订舱、查验、收货全靠它。

## 要素清单

- 抬头 Packing List + 发票号 / 合同号（必须能对回发票）
- 收发货人（与发票一致）
- **唛头**：照抄外箱实际刷印内容；没有就写 N/M（No Mark），不能空着
- 品名与规格：与发票一致，不能只写 assorted parts
- HS 编码
- 箱号范围，如 1-5 CTNS
- 每箱：数量、净重、毛重、外箱尺寸
- 合计：总件数、总净重、总毛重、总体积 CBM
- 包装方式（木箱 / 托盘 / 纸箱）；木质包装必须注明 IPPC 熏蒸标识
- 整柜出运时写集装箱号与封条号

## 编制顺序：从实物倒推，不要从报价单正推

1. **先定包装单元**：法兰走木箱，管件走纸箱加托盘
2. **再定每箱装什么**：同一箱尽量同规格；混装必须逐项列清
3. **称毛重**：上秤实测，不允许估
4. **算净重**：净重 = 毛重 − 包装自重（木箱自重单独称一次记下来复用）
5. **量外箱尺寸算 CBM**：长 × 宽 × 高（单位米），**取外箱外沿**，不是内尺寸
6. **汇总校验**：总毛重、总件数、总体积三项必须与提单、报关单、舱单一致

## 法兰管件的实务细节

- 法兰按片（PCS）计；木箱内加垫木防变形，密封面朝上、涂防锈油、盖塑料保护盖
- 20GP 可用容积约 28 CBM，40HQ 约 68 CBM；计费吨取「重量吨与体积吨」中的较大者
- 托盘货要写清「托盘数 × 每托盘箱数」，总数对不上是最常见的查柜理由

## 常见错误对照

| 错误 | 后果 |
| --- | --- |
| 毛重比净重小（写反了） | 直接被判单证不实 |
| 单位混用 KG 与 LB | 海关误算税费，退单 |
| CBM 按内尺寸算 | 与提单体积不符，滞港 |
| 唛头与实际刷唛不一致 | 查验开箱核对不上 |
| 有唛头却留空、无唛头不写 N/M | 单证不完整 |
| 木箱漏 IPPC 标识 | 目的国检疫扣货 |

## 示例明细：法兰 500 片，5 个木箱

| 箱号 | 规格 | 数量 | 净重 | 毛重 | 尺寸 (cm) | CBM |
| --- | --- | --- | --- | --- | --- | --- |
| 1-5 | DN100 CL150 RF A105 | 500 PCS | 500 kg | 560 kg | 110×90×80 | 0.79 × 5 = 3.96 |

合计：5 CTNS / 500 PCS / N.W. 500 KGS / G.W. 560 KGS / 3.96 CBM`,
  },
  {
    title: '第3节：单证一致性检查',
    content: `## 三个维度，缺一不可

- **单证一致**：所有单据对得上信用证与合同
- **单单一致**：单据之间对得上（发票、箱单、提单、报关单、产地证、保险单）
- **单货一致**：单据对得上实际装运的货物

## 核心思路：先锁母单，再反填

提单和报关单是「货实际怎么走的」的客观记录，先锁定它们，再让发票、箱单、产地证、保险单向它们对齐。反过来做——先做发票再回头改提单——几乎一定出错。

## 必对的 8 个字段

| 字段 | 谁和谁对 |
| --- | --- |
| 品名规格 | 发票 ↔ 提单 ↔ 报关单 ↔ 产地证 |
| 数量 / 件数 | 发票 ↔ 箱单 ↔ 提单 ↔ 报关单 |
| 毛重 / 净重 | 箱单 ↔ 提单 ↔ 报关单 ↔ 舱单 |
| 体积 | 箱单 ↔ 提单 |
| 金额 / 币别 | 发票 ↔ 报关单 ↔ 保险单 |
| 贸易术语 | 发票 ↔ 合同 ↔ 保险单 |
| 装运港 / 目的港 | 提单 ↔ 报关单 ↔ 发票 |
| HS 编码 | 报关单 ↔ 产地证 ↔ 发票 |

## 高频不符点（按踩坑频率排序）

1. 发票货物描述与信用证不一致
2. 发票金额超过信用证金额
3. 迟装运：提单日已过信用证最迟装运日
4. 提单签署不规范：代理签但没写明代表谁
5. CIF 项下保险金额不足发票金额的 110%
6. 产地证 HS 编码与报关单不一致
7. 箱单毛重与提单差几公斤
8. 发票日期早于提单日期

## 保险单的三个易漏点

- 保险金额 ≥ 发票金额 × 110%（CIF 的最低要求）
- 险别覆盖信用证要求，海运通常为 Institute Cargo Clauses (A)
- 赔付地、币别与信用证一致

## 一页速查：出货前逐条打勾

- [ ] 发票 ↔ 报关单：品名、数量、金额
- [ ] 箱单 ↔ 提单 ↔ 报关单：毛净重、件数、体积
- [ ] 产地证 ↔ 报关单：HS 编码、签证机构有效
- [ ] 提单：发货人 / 收货人 / 通知方、装运日期、签署方式
- [ ] 保险单：金额 110%、险别、币别、赔付地
- [ ] 唛头：箱单写的与外箱刷的一致
- [ ] 信用证特殊条款逐条核对（装船通知、受益人证明等）`,
  },
];

function main() {
  const db = new Database(DB_PATH);
  const course = db
    .prepare(
      "SELECT id FROM knowledge_items WHERE type = 'course' AND deleted_at IS NULL AND title LIKE '%认识发票与装箱单%' LIMIT 1",
    )
    .get();
  if (!course) {
    console.error('找不到课程「外贸新手第一课：认识发票与装箱单」，已中止');
    process.exit(1);
  }

  let written = 0;
  let skipped = 0;
  const now = new Date().toISOString();

  for (const lesson of LESSONS) {
    const row = db
      .prepare(
        "SELECT ki.id, ki.latest_version, (SELECT content FROM knowledge_item_versions v WHERE v.item_id = ki.id ORDER BY version_no DESC LIMIT 1) AS content FROM knowledge_items ki WHERE ki.type = 'lesson' AND ki.deleted_at IS NULL AND ki.title = ?",
      )
      .get(lesson.title);
    if (!row) {
      console.warn(`跳过（课节不存在）：${lesson.title}`);
      continue;
    }
    const currentLen = String(row.content ?? '').length;
    if (currentLen >= 200 && !FORCE) {
      console.log(`跳过（已有 ${currentLen} 字正文）：${lesson.title}`);
      skipped += 1;
      continue;
    }
    const nextVersion = Number(row.latest_version ?? 1) + 1;
    const tx = db.transaction(() => {
      db.prepare(
        'INSERT INTO knowledge_item_versions (id, item_id, version_no, content, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      ).run(
        crypto.randomUUID(),
        row.id,
        nextVersion,
        lesson.content,
        'seed-academy-lessons',
        now,
      );
      db.prepare('UPDATE knowledge_items SET latest_version = ?, updated_at = ? WHERE id = ?').run(
        nextVersion,
        now,
        row.id,
      );
    });
    tx();
    written += 1;
    console.log(`写入 v${nextVersion}（${lesson.content.length} 字）：${lesson.title}`);
  }

  db.close();
  console.log(`\n完成：写入 ${written} 节，跳过 ${skipped} 节`);
}

main();
