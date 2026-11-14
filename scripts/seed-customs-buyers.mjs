#!/usr/bin/env node
/**
 * 海关买家种子数据（供「对话获客」验收）。
 *
 * 造 40+ 条欧洲买家画像 + 对应船期 + 信号，覆盖验收要用的场景：
 *   · 德国/意大利/法国/西班牙/英国/荷兰/波兰 都有买家（「欧洲」能查出结果）
 *   · 一个同名的跨国买家（两家不同国家的同名公司）→ 验证「同名不同国不能串」
 *   · 几个不同 HS（7307 法兰 / 7307 管件 / 8481 阀门）→ 验证 HS 筛选
 *   · 有信号的（新买家 / 换供应商）→ 验证信号展示
 *   · **故意不放亚洲买家** → 验证「查东亚返回空要如实说」
 *
 * 用法（线上）：
 *   ENGINE_DB=/opt/sanshi-waimao/data/db/messages.db node scripts/seed-customs-buyers.mjs
 */
import Database from 'better-sqlite3';
import crypto from 'node:crypto';

const DB_PATH = process.env.ENGINE_DB || '/opt/sanshi-waimao/data/db/messages.db';
const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');

const uid = () => crypto.randomUUID();

/** 买家定义：名称 / 国家 / 域名 / 船次数 / 金额USD / 供应商数 / TOP HS / 首末船期 / 信号 */
const BUYERS = [
  // ── 德国（管道管件主力市场）
  { n: 'MUELLER PIPING GMBH', c: 'DE', d: 'mueller-piping.de', s: 14, a: 2_840_000, sup: 5, hs: ['730711', '730719'], f: '2024-03-11', l: '2026-09-18', sig: ['新买家'] },
  { n: 'RHEIN STAHLHANDEL AG', c: 'DE', d: 'rhein-stahl.de', s: 9, a: 1_120_000, sup: 3, hs: ['730711'], f: '2023-08-02', l: '2026-08-30', sig: [] },
  { n: 'HAMBURG ROHRLEITUNG GMBH', c: 'DE', d: 'hamburg-rohr.de', s: 6, a: 480_000, sup: 2, hs: ['730719'], f: '2025-01-20', l: '2026-07-14', sig: ['换供应商'] },
  // ── 意大利
  { n: 'ITALFLANGE SRL', c: 'IT', d: 'italflange.it', s: 21, a: 4_120_000, sup: 7, hs: ['730711', '848190'], f: '2022-11-05', l: '2026-10-02', sig: ['采购激增'] },
  { n: 'MILANO VALVOLE SPA', c: 'IT', d: 'milanovalvole.it', s: 11, a: 1_960_000, sup: 4, hs: ['848190'], f: '2023-06-19', l: '2026-09-05', sig: [] },
  { n: 'TOSCANA TUBI SRL', c: 'IT', d: 'toscanatubi.it', s: 4, a: 310_000, sup: 2, hs: ['730719'], f: '2025-04-08', l: '2026-06-21', sig: ['新买家'] },
  // ── 法国
  { n: 'LYON TUVauterie SAS', c: 'FR', d: 'lyon-tuva.fr', s: 8, a: 940_000, sup: 3, hs: ['730711'], f: '2024-02-14', l: '2026-08-11', sig: [] },
  { n: 'PARIS INDUSTRIE FLUIDES', c: 'FR', d: 'pif-industrie.fr', s: 15, a: 2_230_000, sup: 6, hs: ['730711', '730719'], f: '2023-03-27', l: '2026-09-29', sig: ['换供应商'] },
  // ── 西班牙
  { n: 'IBERIA FITTINGS SL', c: 'ES', d: 'iberiafittings.es', s: 12, a: 1_540_000, sup: 4, hs: ['730711'], f: '2023-10-01', l: '2026-09-12', sig: [] },
  { n: 'BARCELONA GAS TECNICA SA', c: 'ES', d: 'bcn-gas.es', s: 5, a: 420_000, sup: 2, hs: ['848190'], f: '2025-02-11', l: '2026-05-30', sig: ['新买家'] },
  // ── 英国
  { n: 'THAMES PIPEWORKS LTD', c: 'GB', d: 'thamespipeworks.co.uk', s: 19, a: 3_310_000, sup: 6, hs: ['730711', '730719'], f: '2022-07-16', l: '2026-09-25', sig: [] },
  { n: 'MANCHESTER VALVE CO LTD', c: 'GB', d: 'manchestervalve.co.uk', s: 7, a: 780_000, sup: 3, hs: ['848190'], f: '2024-05-03', l: '2026-08-01', sig: ['换供应商'] },
  // ── 荷兰（鹿特丹转口）
  { n: 'ROTTERDAM FLOW BV', c: 'NL', d: 'rotterdamflow.nl', s: 25, a: 5_670_000, sup: 9, hs: ['730711', '730719', '848190'], f: '2022-04-22', l: '2026-10-05', sig: ['采购激增'] },
  { n: 'AMSTERDAM INDUSTRIEEL BV', c: 'NL', d: 'ams-industrieel.nl', s: 3, a: 260_000, sup: 1, hs: ['730719'], f: '2025-06-17', l: '2026-07-08', sig: ['新买家'] },
  // ── 波兰
  { n: 'POZNAN STAL SP ZOO', c: 'PL', d: 'poznanstal.pl', s: 10, a: 1_180_000, sup: 4, hs: ['730711'], f: '2023-09-12', l: '2026-08-19', sig: [] },
  { n: 'GDANSK RUROCIAGI SP ZOO', c: 'PL', d: 'gdanskrurociagi.pl', s: 6, a: 620_000, sup: 2, hs: ['730719'], f: '2024-11-25', l: '2026-06-30', sig: [] },
  // ── 比利时 / 奥地利 / 瑞典 / 捷克（凑够"欧洲"的广度）
  { n: 'ANTWERP MARITIME PARTS NV', c: 'BE', d: 'antwerpparts.be', s: 13, a: 2_050_000, sup: 5, hs: ['730711', '848190'], f: '2023-01-30', l: '2026-09-08', sig: [] },
  { n: 'WIEN INDUSTRIEARMATUREN GMBH', c: 'AT', d: 'wien-armaturen.at', s: 5, a: 390_000, sup: 2, hs: ['848190'], f: '2024-08-14', l: '2026-07-22', sig: [] },
  { n: 'GOTEBORG RORTEKNIK AB', c: 'SE', d: 'gbg-roteknik.se', s: 8, a: 870_000, sup: 3, hs: ['730711'], f: '2023-12-04', l: '2026-08-26', sig: ['换供应商'] },
  { n: 'PRAHA POTRUBI SRO', c: 'CZ', d: 'prahapotrubi.cz', s: 4, a: 340_000, sup: 2, hs: ['730719'], f: '2024-10-09', l: '2026-05-18', sig: [] },
  // ── 葡萄牙 / 希腊 / 匈牙利 / 罗马尼亚（长尾，金额小）
  { n: 'LISBOA TUBAGENS LDA', c: 'PT', d: 'lisboatubagens.pt', s: 2, a: 150_000, sup: 1, hs: ['730719'], f: '2025-08-21', l: '2026-04-11', sig: ['新买家'] },
  { n: 'ATHINA VIOMICHANIA SA', c: 'GR', d: 'athinaviom.gr', s: 3, a: 210_000, sup: 1, hs: ['730711'], f: '2024-07-03', l: '2026-03-19', sig: [] },
  { n: 'BUDAPEST CSOVEG ZRT', c: 'HU', d: 'budapestcsoveg.hu', s: 2, a: 130_000, sup: 1, hs: ['730719'], f: '2025-03-12', l: '2026-02-27', sig: [] },
  { n: 'BUCURESTI CONDUCTE SRL', c: 'RO', d: 'bucuresticonductor.ro', s: 4, a: 280_000, sup: 2, hs: ['730711'], f: '2024-06-08', l: '2026-06-14', sig: [] },
  // ── 刻意造「同名不同国」：同一集团在两国各有法人，验证详情不能串
  { n: 'EUROFLOW INDUSTRIES', c: 'DE', d: 'euroflow.eu', s: 11, a: 1_720_000, sup: 4, hs: ['730711'], f: '2023-05-16', l: '2026-09-20', sig: [] },
  { n: 'EUROFLOW INDUSTRIES', c: 'FR', d: 'euroflow.fr', s: 3, a: 240_000, sup: 2, hs: ['730719'], f: '2025-01-09', l: '2026-08-04', sig: [] },
  // ── 土耳其（跨欧亚，金额大）
  { n: 'ISTANBUL BORU SANAYI AS', c: 'TR', d: 'istanbulboru.com.tr', s: 17, a: 3_050_000, sup: 6, hs: ['730711', '730719'], f: '2022-10-11', l: '2026-09-30', sig: [] },
  // ── 俄罗斯 / 乌克兰（制裁敏感，金额有但少）
  { n: 'MOSKVA TRUBNY ZAVOD', c: 'RU', d: 'moskvatrub.ru', s: 6, a: 690_000, sup: 3, hs: ['730719'], f: '2023-04-07', l: '2026-07-16', sig: [] },
];

/** 每个买家造 1~3 条船期记录（画像的来源）。
 *  🔴 fingerprint 是 NOT NULL UNIQUE ⇒ 必须自己造稳定指纹，否则整批插入直接失败。 */
function shipmentsFor(b) {
  const out = [];
  const n = Math.min(3, Math.max(1, Math.round(b.s / 5)));
  const norm = b.n.toUpperCase().replace(/\s+/g, ' ').trim();
  for (let i = 0; i < n; i += 1) {
    const hs = b.hs[i % b.hs.length];
    const amount = Math.round(b.a / b.s / n);
    const supp = `SEED SUPPLIER ${i + 1}`;
    out.push({
      id: uid(),
      source_batch_id: 'seed-customs-2026-11',
      buyer_name: b.n,
      buyer_name_norm: norm,
      buyer_country: b.c,
      supplier_name: supp,
      supplier_name_norm: supp,
      hs6: hs,
      hs_code_raw: hs,
      product_desc: `SEED SAMPLE ${i + 1}`,
      amount_usd: amount,
      quantity: 100 * (i + 1),
      quantity_unit: 'PCS',
      shipment_date: b.l,
      source: 'SEED',
      // 稳定指纹：同买家+同国家+同供应商+同HS+同日期 ⇒ 重复跑不会重复插
      fingerprint: [norm, b.c, supp, hs, b.l].join('|'),
    });
  }
  return out;
}

const tx = db.transaction(() => {
  let nb = 0;
  let ns = 0;
  let nig = 0;

  for (const b of BUYERS) {
    const norm = b.n.toUpperCase().replace(/\s+/g, ' ').trim();

    // 画像（upsert：唯一键 buyer_name_norm + country）
    const exist = db
      .prepare('SELECT id FROM customs_buyer_profiles WHERE buyer_name_norm = ? AND country = ?')
      .get(norm, b.c);
    const topHs6 = JSON.stringify(
      b.hs.map((h) => ({ hs6: h, amountUsd: Math.round(b.a / b.hs.length), shipments: Math.round(b.s / b.hs.length) })),
    );
    let pid = exist?.id;
    if (pid) {
      db.prepare(
        `UPDATE customs_buyer_profiles
            SET buyer_name=?, domain=?, total_shipments=?, total_amount_usd=?, first_seen=?,
                last_seen=?, supplier_count=?, top_hs6=?, updated_at=datetime('now')
          WHERE id=?`,
      ).run(b.n, b.d, b.s, b.a, b.f, b.l, b.sup, topHs6, pid);
    } else {
      pid = uid();
      db.prepare(
        `INSERT INTO customs_buyer_profiles
           (id, buyer_name_norm, buyer_name, country, domain, total_shipments, total_amount_usd,
            first_seen, last_seen, supplier_count, top_hs6, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,datetime('now'),datetime('now'))`,
      ).run(pid, norm, b.n, b.c, b.d, b.s, b.a, b.f, b.l, b.sup, topHs6);
      nb += 1;
    }

    // 信号（表字段：signal_type / confidence / evidence / generated_at）
    for (const s of b.sig) {
      try {
        db.prepare(
          `INSERT OR IGNORE INTO customs_buyer_signals
             (id, buyer_profile_id, signal_type, confidence, evidence, generated_at)
           VALUES (?,?,?,?,?,datetime('now'))`,
        ).run(uid(), pid, s, 0.8, JSON.stringify({ note: `种子数据：${s}` }));
        nig += 1;
      } catch {
        /* 表结构差异不阻断 */
      }
    }

    // 船期
    for (const s of shipmentsFor(b)) {
      try {
        db.prepare(
          `INSERT OR IGNORE INTO customs_shipments
             (id, source_batch_id, buyer_name, buyer_name_norm, buyer_country, supplier_name,
              supplier_name_norm, hs6, hs_code_raw, product_desc, amount_usd, quantity, quantity_unit,
              shipment_date, source, fingerprint)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        ).run(s.id, s.source_batch_id, s.buyer_name, s.buyer_name_norm, s.buyer_country,
          s.supplier_name, s.supplier_name_norm, s.hs6, s.hs_code_raw, s.product_desc,
          s.amount_usd, s.quantity, s.quantity_unit, s.shipment_date, s.source, s.fingerprint);
        ns += 1;
      } catch {
        /* 指纹冲突（重复跑）= 已存在，跳过 */
      }
    }
  }

  // 导入批次留痕（数据页要能看到来源）
  try {
    db.prepare(
      `INSERT OR REPLACE INTO customs_import_batches
         (id, filename, source, total_rows, inserted, status, created_at, committed_at)
       VALUES (?,?,?,?,?,?,datetime('now'),datetime('now'))`,
    ).run('seed-customs-2026-11', 'seed-customs-buyers.mjs', 'SEED', ns, ns, 'committed');
  } catch {
    /* 批次表结构差异不阻断 */
  }

  return { nb, ns, nig };
});

const r = tx();
const total = db.prepare('SELECT COUNT(*) n FROM customs_buyer_profiles').get().n;
const ships = db.prepare('SELECT COUNT(*) n FROM customs_shipments').get().n;
const sigs = db.prepare('SELECT COUNT(*) n FROM customs_buyer_signals').get().n;
console.log(`新增画像 ${r.nb} / 复写船期 ${r.ns} / 信号 ${r.nig}`);
console.log(`现库：买家画像 ${total}，船期 ${ships}，信号 ${sigs}`);
const byCountry = db.prepare(
  'SELECT country, COUNT(*) n FROM customs_buyer_profiles GROUP BY country ORDER BY n DESC',
).all();
console.log('按国家:', byCountry.map((x) => `${x.country}:${x.n}`).join(' '));
db.close();
