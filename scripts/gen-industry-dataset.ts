/**
 * 管件管道行业数据集生成器（F 包：内部演示数据填充）。
 *
 * 与 gen-customs-sample.ts（200 行管线验证样本）不同，本脚本生成
 * **行业规模的演示数据集**：更多国家、更多买家/供应商、跨 24 个月，
 * 用于把「数据资产」页面填成真实产品的样子（买家榜/详情/信号/客户匹配）。
 *
 * 产出：data/imports/industry/pipe-fittings-industry.csv（中文列头，
 * 可直接走「数据资产 → 导入」流程入库；入库前先 preview 确认统计）。
 *
 * 用法：
 *   npx tsx scripts/gen-industry-dataset.ts                  # 4000 行
 *   npx tsx scripts/gen-industry-dataset.ts --rows 400       # 小规模
 *   npx tsx scripts/gen-industry-dataset.ts --seed 42        # 换种子
 *
 * 口径：
 *   - 全部为「进口」方向：海外买家（进口商）× 沧州/孟村供应商（出口商）
 *   - 8 个国家、约 120 个海外买家、40 家供应商、12 个 HS（7307 为主）
 *   - 24 个月（2024-10 ~ 2026-10），月度有淡旺季；金额/数量随 HS 与规格
 *   - 含 ~2% 重复行（同指纹不同写法，验证去重）与 ~0.3% 坏行（缺金额/日期）
 *   - 部分买家近 90 天首现（触发 new_buyer）、部分买家中途换供应商
 *     （触发 supplier_switch）、部分买家近 3 月放量（触发 surge）
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// ── PRNG（确定性）──────────────────────────────────────────────
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

let rand = mulberry32(20261018);
function pick<T>(list: readonly T[]): T {
  return list[Math.floor(rand() * list.length)];
}
function between(min: number, max: number): number {
  return min + rand() * (max - min);
}
function intBetween(min: number, max: number): number {
  return Math.floor(between(min, max + 1));
}

// ── 国家与买家（进口商 = 海外主体）──────────────────────────────
interface BuyerEntry {
  name: string;
  country: string;
  tier: 'major' | 'mid' | 'small'; // 采购体量档位
}

const BUYERS: BuyerEntry[] = [
  // 德国 16
  { name: 'Müller Rohrtechnik GmbH', country: '德国', tier: 'major' },
  { name: 'Nordwest Armaturen GmbH', country: '德国', tier: 'major' },
  { name: 'Rhein-Rohr Handels GmbH', country: '德国', tier: 'mid' },
  { name: 'Stahl & Rohr Technik GmbH', country: '德国', tier: 'major' },
  { name: 'Bayerische Fittings AG', country: '德国', tier: 'mid' },
  { name: 'Hanse Pipe Trading GmbH', country: '德国', tier: 'small' },
  { name: 'Ruhr Armaturen & Fittings GmbH', country: '德国', tier: 'mid' },
  { name: 'Schwarzwald Rohrsysteme GmbH', country: '德国', tier: 'small' },
  { name: 'Berlin Pipeline Solutions GmbH', country: '德国', tier: 'mid' },
  { name: 'Kessler Industrie Technik GmbH', country: '德国', tier: 'small' },
  { name: 'Elbe Stahlhandel GmbH & Co. KG', country: '德国', tier: 'mid' },
  { name: 'Pfalz Rohrleitungsbau GmbH', country: '德国', tier: 'small' },
  { name: 'Donau Fittings Handelsges. mbH', country: '德国', tier: 'small' },
  { name: 'Westphalia Pipe & Steel GmbH', country: '德国', tier: 'mid' },
  { name: 'Frankfurt Armaturenmarkt AG', country: '德国', tier: 'small' },
  { name: 'Ostsee Marinetechnik GmbH', country: '德国', tier: 'small' },
  // 美国 18
  { name: 'Pacific Valve & Fitting Inc.', country: '美国', tier: 'major' },
  { name: 'Gulf Coast Pipe Supply LLC', country: '美国', tier: 'major' },
  { name: 'Midwest Flow Control Corp.', country: '美国', tier: 'major' },
  { name: 'Atlantic Fitting & Flange Co.', country: '美国', tier: 'mid' },
  { name: 'Lone Star Pipeline Supply LLC', country: '美国', tier: 'mid' },
  { name: 'Cascade Industrial Valves Inc.', country: '美国', tier: 'small' },
  { name: 'Great Lakes Pipe & Fitting LLC', country: '美国', tier: 'mid' },
  { name: 'Sunbelt Flow Systems Corp.', country: '美国', tier: 'mid' },
  { name: 'Rocky Mountain Fittings Inc.', country: '美国', tier: 'small' },
  { name: 'Bayou Steel & Tube Company', country: '美国', tier: 'small' },
  { name: 'Keystone Industrial Supply Inc.', country: '美国', tier: 'small' },
  { name: 'Sierra Pipe & Fittings Corp.', country: '美国', tier: 'mid' },
  { name: 'Pioneer Energy Tubular LLC', country: '美国', tier: 'small' },
  { name: 'Liberty Flange & Forge Co.', country: '美国', tier: 'small' },
  { name: 'Heartland Valve & Fitting Inc.', country: '美国', tier: 'small' },
  { name: 'Delta Pipeline Products LLC', country: '美国', tier: 'mid' },
  { name: 'Evergreen Industrial Trading Inc.', country: '美国', tier: 'small' },
  { name: 'Summit Oilfield Supply Corp.', country: '美国', tier: 'small' },
  // 阿联酋 14
  { name: 'Al Mansoori Trading LLC', country: '阿联酋', tier: 'major' },
  { name: 'Emirates Pipeline Services LLC', country: '阿联酋', tier: 'major' },
  { name: 'Gulf Star Industrial Supplies LLC', country: '阿联酋', tier: 'mid' },
  { name: 'Al Habtoor Fittings Trading LLC', country: '阿联酋', tier: 'mid' },
  { name: 'Sharjah Pipe & Steel Trading LLC', country: '阿联酋', tier: 'small' },
  { name: 'Desert Rose Industrial Supplies LLC', country: '阿联酋', tier: 'small' },
  { name: 'Falcon Crest Pipeline Trading LLC', country: '阿联酋', tier: 'mid' },
  { name: 'Arabian Gulf Fittings Co. LLC', country: '阿联酋', tier: 'small' },
  { name: 'Al Bahar Pipe Trading Est.', country: '阿联酋', tier: 'small' },
  { name: 'Rak Petroleum Supplies LLC', country: '阿联酋', tier: 'small' },
  { name: 'Noor Al Emirates Industrial LLC', country: '阿联酋', tier: 'mid' },
  { name: 'Ajman Steel Tubes Trading', country: '阿联酋', tier: 'small' },
  { name: 'Gold Sand Building Materials LLC', country: '阿联酋', tier: 'small' },
  { name: 'Meydan MEP Contracting LLC', country: '阿联酋', tier: 'small' },
  // 意大利 10
  { name: 'Milano Fittings S.r.l.', country: '意大利', tier: 'major' },
  { name: 'Torino Valvolaria Industriale S.p.A.', country: '意大利', tier: 'mid' },
  { name: 'Genova Tubi & Raccordi S.r.l.', country: '意大利', tier: 'mid' },
  { name: 'Bologna Fonderie Acciaio S.r.l.', country: '意大利', tier: 'small' },
  { name: 'Venezia Piping Systems S.r.l.', country: '意大利', tier: 'small' },
  { name: 'Sicilia Oilfield Supply S.r.l.', country: '意大利', tier: 'small' },
  { name: 'Lombardia Flange & Forging', country: '意大利', tier: 'mid' },
  { name: 'Roma Componenti Industriali', country: '意大利', tier: 'small' },
  { name: 'Padova Raccorderia Meccanica', country: '意大利', tier: 'small' },
  { name: 'Ancona Marine Fittings S.r.l.', country: '意大利', tier: 'small' },
  // 印度 12
  { name: 'Mumbai Tube Industries Pvt. Ltd.', country: '印度', tier: 'major' },
  { name: 'Reliance Pipe Traders India LLP', country: '印度', tier: 'mid' },
  { name: 'Gujarat Flange Manufacturers Pvt. Ltd.', country: '印度', tier: 'mid' },
  { name: 'Chennai Industrial Fittings Ltd.', country: '印度', tier: 'small' },
  { name: 'Delhi Steel & Fitting Co.', country: '印度', tier: 'small' },
  { name: 'Kolkata Pipe House', country: '印度', tier: 'small' },
  { name: 'Pune Process Piping Pvt. Ltd.', country: '印度', tier: 'mid' },
  { name: 'Hyderabad Valve & Fitting', country: '印度', tier: 'small' },
  { name: 'Bengaluru MEP Supplies LLP', country: '印度', tier: 'small' },
  { name: 'Ahmedabad Tube Trading Co.', country: '印度', tier: 'small' },
  { name: 'Jaipur Industrial Pipes Ltd.', country: '印度', tier: 'small' },
  { name: 'Kochi Marine Fittings Pvt. Ltd.', country: '印度', tier: 'small' },
  // 沙特 10
  { name: 'Riyadh Pipe Company LLC', country: '沙特', tier: 'major' },
  { name: 'Al Rajhi Industrial Trading Est.', country: '沙特', tier: 'mid' },
  { name: 'Jeddah Fittings Factory Co.', country: '沙特', tier: 'mid' },
  { name: 'Dammam Oilfield Supply Co. Ltd.', country: '沙特', tier: 'major' },
  { name: 'Saudi Petro Pipe Industries', country: '沙特', tier: 'small' },
  { name: 'Al Yamama Steel Trading', country: '沙特', tier: 'small' },
  { name: 'Tabuk Industrial Supplies', country: '沙特', tier: 'small' },
  { name: 'Mecca Building Materials Co.', country: '沙特', tier: 'small' },
  { name: 'Eastern Province Fittings LLC', country: '沙特', tier: 'mid' },
  { name: 'Najran Pipe & Steel Est.', country: '沙特', tier: 'small' },
  // 韩国 10
  { name: 'Seoul Pipe & Fitting Co., Ltd.', country: '韩国', tier: 'major' },
  { name: 'Busan Marine Fittings Inc.', country: '韩国', tier: 'mid' },
  { name: 'Incheon Steel Pipe Trading', country: '韩国', tier: 'small' },
  { name: 'Daegu Industrial Valves Co.', country: '韩国', tier: 'small' },
  { name: 'Ulsan Petro Fitting Co., Ltd.', country: '韩国', tier: 'mid' },
  { name: 'Gwangju Pipe Supply Co.', country: '韩国', tier: 'small' },
  { name: 'Daejeon Fittings Trading Co.', country: '韩国', tier: 'small' },
  { name: 'Changwon Machinery Fittings', country: '韩国', tier: 'small' },
  { name: 'Haeundae Marine Supplies Inc.', country: '韩国', tier: 'small' },
  { name: 'Pohang Steel Components Ltd.', country: '韩国', tier: 'small' },
  // 俄罗斯 12
  { name: 'Moscow Pipe Trading OOO', country: '俄罗斯', tier: 'major' },
  { name: 'St. Petersburg Fittings OAO', country: '俄罗斯', tier: 'mid' },
  { name: 'Novosibirsk Industrial Pipe Co.', country: '俄罗斯', tier: 'small' },
  { name: 'Yekaterinburg Steel House', country: '俄罗斯', tier: 'mid' },
  { name: 'Kazan Oilfield Fittings OOO', country: '俄罗斯', tier: 'mid' },
  { name: 'Rostov Pipe Supplies', country: '俄罗斯', tier: 'small' },
  { name: 'Samara Valve & Fitting', country: '俄罗斯', tier: 'small' },
  { name: 'Volgograd Metallurg Trading', country: '俄罗斯', tier: 'small' },
  { name: 'Nizhny Novgorod Fitting Co.', country: '俄罗斯', tier: 'small' },
  { name: 'Krasnodar Agro Pipe LLC', country: '俄罗斯', tier: 'small' },
  { name: 'Siberian Tube Industries', country: '俄罗斯', tier: 'small' },
  { name: 'Baltic Pipe & Flange OOO', country: '俄罗斯', tier: 'small' },
  // 新买家（近 90 天首现 → new_buyer 信号）
  { name: 'Hudson Yards Mechanical Supply Inc.', country: '美国', tier: 'mid' },
  { name: 'Bavaria Precision Fittings GmbH', country: '德国', tier: 'small' },
  { name: 'Abu Dhabi New Energy Fittings LLC', country: '阿联酋', tier: 'mid' },
  { name: 'Tamil Nadu Green Energy Pipes Pvt. Ltd.', country: '印度', tier: 'small' },
];

const SUPPLIERS = [
  '沧州冀东管件制造有限公司', '孟村宏发法兰管件有限公司', '沧州渤海石油管件有限公司',
  '孟村永兴弯头制造厂', '沧州天元管道装备有限公司', '孟村华通管件有限公司',
  '沧州万通高压管件有限公司', '孟村中信法兰有限公司', '沧州三环管件有限公司',
  '孟村宏盛管件科技有限公司', '沧州金龙管道设备有限公司', '孟村德昌管件有限公司',
  '沧州远洋管件制造有限公司', '孟村广盛法兰管件厂', '沧州嘉禾管道配件有限公司',
  '孟村同兴管件有限公司', '沧州海纳管业有限公司', '孟村宝丰管件有限公司',
  '沧州正大管道装备有限公司', '孟村利民法兰管件有限公司', '沧州恒星管件有限公司',
  '孟村双丰管件制造有限公司', '沧州盛世管道设备有限公司', '孟村通达法兰有限公司',
  '沧州合力管件有限公司', '盐山中原管道制造有限公司', '盐山瑞泰管道设备有限公司',
  '青县永兴管阀件有限公司', '沧州隆泰管道科技有限公司', '孟村凯达管件有限公司',
  '沧州鹏程管道装备有限公司', '孟村燕山法兰厂', '沧州德重石油机械有限公司',
  '盐山宏润管道有限公司', '孟村正大弯头厂', '沧州新旺管道配件有限公司',
  '孟村顺达法兰制造有限公司', '沧州安泰管道防腐工程有限公司', '盐山鑫达管件制造有限公司',
  '孟村金桥管件有限公司',
];

const HS_CODES = [
  { code: '7307.19.00', desc: '不锈钢对焊弯头 DN50 Sch40', base: 21000 },
  { code: '7307.21.00', desc: '碳钢对焊法兰 WN DN80 CL150', base: 15000 },
  { code: '7307.29.00', desc: '不锈钢三通 DN100 Sch10S', base: 26000 },
  { code: '7307.91.00', desc: '合金钢异径管 DN200×DN150', base: 34000 },
  { code: '7307.99.00', desc: '管件卡箍 DN65 不锈钢', base: 8000 },
  { code: '7307.19.10', desc: '90E 长半径弯头 DN150 Sch80', base: 22000 },
  { code: '7307.23.00', desc: '螺纹三通 DN25 304', base: 6000 },
  { code: '7307.11.00', desc: '铸铁法兰 DN50 PN16', base: 4000 },
  { code: '7304.41.00', desc: '不锈钢无缝管 DN40 Sch40S', base: 18000 },
  { code: '7306.19.00', desc: '焊接钢管 DN100 镀锌', base: 9500 },
  { code: '7306.30.00', desc: '碳钢无缝钢管 DN200 SCH40', base: 28000 },
  { code: '8481.80.00', desc: '管件配套球阀 DN50 PN16', base: 12000 },
];

const PORTS_BY_COUNTRY: Record<string, string[]> = {
  德国: ['汉堡港', '不来梅港'],
  美国: ['洛杉矶港', '休斯顿港', '纽约港'],
  阿联酋: ['杰贝阿里港', '阿布扎比港'],
  意大利: ['热那亚港', '那不勒斯港'],
  印度: ['孟买港', '金奈港', '蒙德拉港'],
  沙特: ['吉达港', '达曼港'],
  韩国: ['釜山港', '仁川港'],
  俄罗斯: ['圣彼得堡港', '符拉迪沃斯托克港', '新罗西斯克港'],
};

const PORT_EN: Record<string, string> = {
  汉堡港: 'Hamburg', 不来梅港: 'Bremen', 洛杉矶港: 'Los Angeles',
  休斯顿港: 'Houston', 纽约港: 'New York', 杰贝阿里港: 'Jebel Ali',
  阿布扎比港: 'Abu Dhabi', 热那亚港: 'Genoa', 那不勒斯港: 'Naples',
  孟买港: 'Mumbai', 金奈港: 'Chennai', 蒙德拉港: 'Mundra',
  吉达港: 'Jeddah', 达曼港: 'Dammam', 釜山港: 'Busan', 仁川港: 'Incheon',
  圣彼得堡港: 'St. Petersburg', 符拉迪沃斯托克港: 'Vladivostok',
  新罗西斯克港: 'Novorossiysk', 上海港: 'Shanghai', 天津港: 'Tianjin', 宁波港: 'Ningbo',
};

const UNITS = ['件', '千克', '吨'];

/** 月份权重：1 月与 Q3 为旺季（冬储 + 中东项目季），2 月春节淡季 */
const MONTH_WEIGHT: Record<number, number> = {
  1: 1.5, 2: 0.5, 3: 1.1, 4: 1.0, 5: 1.0, 6: 0.9,
  7: 1.2, 8: 1.4, 9: 1.5, 10: 1.2, 11: 0.9, 12: 1.1,
};

/** 买家活跃度（决定该买家被采样的概率）：major 高频、small 低频 */
function buyerWeight(tier: 'major' | 'mid' | 'small'): number {
  return tier === 'major' ? 6 : tier === 'mid' ? 3 : 1;
}

function weightedBuyer(): BuyerEntry {
  const total = BUYERS.reduce((s, b) => s + buyerWeight(b.tier), 0);
  let r = rand() * total;
  for (const b of BUYERS) {
    r -= buyerWeight(b.tier);
    if (r <= 0) return b;
  }
  return BUYERS[BUYERS.length - 1];
}

function isoDateIn(monthsAgo: number): string {
  // 以 2026-10-17 为“今天”回溯
  const base = new Date(Date.UTC(2026, 9, 17));
  const d = new Date(base);
  d.setUTCMonth(d.getUTCMonth() - monthsAgo);
  d.setUTCDate(intBetween(1, 28));
  return d.toISOString().slice(0, 10);
}

function formatAmount(value: number, style: number): string {
  const withCents = value.toFixed(2);
  switch (style % 4) {
    case 0: return withCents.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    case 1: return withCents;
    case 2: return `USD ${withCents.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}`;
    default: {
      const [i, d] = withCents.split('.');
      return `${i.replace(/\B(?=(\d{3})+(?!\d))/g, '.')},${d}`;
    }
  }
}

function formatDate(iso: string, style: number): string {
  const [y, m, d] = iso.split('-');
  switch (style % 4) {
    case 0: return `${y}-${m}-${d}`;
    case 1: return `${y}/${m}/${d}`;
    case 2: return `${d}.${m}.${y}`;
    default: return `${d}/${m}/${y}`;
  }
}

/** 把本脚本产出的任意日期格式解回 ISO（重复行换写法用） */
function toIso(text: string): string {
  const t = text.trim();
  let m = t.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = t.match(/^(\d{1,2})[./](\d{1,2})[./](\d{4})$/);
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return t;
}

interface Row {
  记录号: string;
  进出口: string;
  进口商: string;
  进口国: string;
  出口商: string;
  HS编码: string;
  'HS 编码': string;
  品名: string;
  数量: string;
  单位: string;
  美元金额: string;
  币种: string;
  交易日期: string;
  港口: string;
}

function buildRow(seq: number, opts: {
  buyer: BuyerEntry;
  hsIndex: number;
  isoDate: string;
  supplier?: string;
  styleSeed?: number;
}): Row {
  const hs = HS_CODES[opts.hsIndex];
  const supplier = opts.supplier ?? pick(SUPPLIERS);
  // 金额 = HS 基准 × 买家体量系数 × 0.5~1.8 抖动
  const tierFactor = opts.buyer.tier === 'major' ? 2.2 : opts.buyer.tier === 'mid' ? 1.2 : 0.6;
  const amount = hs.base * tierFactor * between(0.5, 1.8);
  const unit = pick(UNITS);
  const qty = unit === '吨'
    ? (amount / between(1800, 2600)).toFixed(1)
    : unit === '千克'
      ? String(intBetween(1500, 90000))
      : String(intBetween(120, 6000));
  const style = (opts.styleSeed ?? seq) % 7;
  const currency = style % 3 === 0 ? 'EUR' : 'USD';
  return {
    记录号: `PFI-${String(seq).padStart(6, '0')}`,
    进出口: '进口',
    进口商: opts.buyer.name,
    进口国: opts.buyer.country,
    出口商: supplier,
    HS编码: hs.code,
    'HS 编码': hs.code,
    品名: hs.desc,
    数量: qty,
    单位: unit,
    美元金额: formatAmount(amount, style),
    币种: currency,
    交易日期: formatDate(opts.isoDate, style),
    港口: pick(PORTS_BY_COUNTRY[opts.buyer.country] ?? ['上海港']),
  };
}

export function buildIndustryRows(total: number): Row[] {
  const rows: Row[] = [];
  const seen = new Set<string>();
  let seq = 1;

  // 新买家（近 90 天首现）：固定 4 个，首现日期控制在近 17~80 天
  const newBuyers = BUYERS.slice(-4);
  const newBuyerFirstAgo = [17, 45, 62, 80];

  // 供应商切换样本：固定 6 个 major/mid 买家，前 12 个月主供 A、近 6 个月主供 B
  const switchCandidates = BUYERS.filter((b) => b.tier === 'major').slice(0, 6);
  const switchSupplier: Record<string, { old: string; now: string }> = {};
  for (const b of switchCandidates) {
    let a = pick(SUPPLIERS);
    let c = pick(SUPPLIERS);
    while (c === a) c = pick(SUPPLIERS);
    switchSupplier[b.name] = { old: a, now: c };
  }

  // surge 买家：近 3 月交易密度翻 2.5 倍
  const surgeBuyers = new Set(
    BUYERS.filter((b) => b.tier === 'mid').slice(0, 4).map((b) => b.name),
  );

  while (rows.length < total) {
    const buyer = weightedBuyer();
    const isNew = newBuyers.includes(buyer);
    const monthsAgo = intBetween(0, 23);
    const month = ((10 - monthsAgo) + 24) % 12 || 12; // 从 10 月往回推
    // 淡旺季过滤
    if (rand() > MONTH_WEIGHT[month]) continue;
    // 新买家只出现在近 2 个月内（保证 first_seen 落在参考日前 90 天窗口内 → new_buyer 信号）
    if (isNew && monthsAgo > 1) continue;

    const iso = isoDateIn(monthsAgo);
    const hsIndex = intBetween(0, HS_CODES.length - 1);

    // 供应商选择：切换买家按时期选；surge 买家近 3 月多生成
    let supplier: string | undefined;
    const sw = switchSupplier[buyer.name];
    if (sw) supplier = monthsAgo > 6 ? sw.old : monthsAgo > 0 ? sw.now : sw.now;
    if (surgeBuyers.has(buyer.name) && monthsAgo <= 3 && rand() > 0.55) continue;

    const row = buildRow(seq, { buyer, hsIndex, isoDate: iso, supplier });
    // 粗指纹去重（同买家+同HS+同月+同供应商 只留一条，模拟真实提单粒度）
    const fp = `${row['进口商']}|${row['HS编码']}|${iso.slice(0, 7)}|${row['出口商']}|${row['数量']}`;
    if (seen.has(fp)) continue;
    seen.add(fp);
    rows.push(row);
    seq += 1;
  }

  // 重复行（~2%）：不同写法的同一笔交易
  const dupCount = Math.floor(rows.length * 0.02);
  for (let i = 0; i < dupCount; i += 1) {
    const src = rows[Math.floor(rand() * Math.min(400, rows.length))];
    const dup: Row = { ...src, 记录号: `PFI-D${String(i).padStart(4, '0')}` };
    dup['进口商'] = `${src['进口商']} LTD`;
    dup['美元金额'] = src['美元金额'].replace(/[,\.]/g, (m) => (m === '.' ? ',' : '.'));
    // 日期换写法：先把任意格式解回 ISO 再重新格式化，避免拼接出 undefined
    const iso = toIso(src['交易日期']);
    dup['交易日期'] = formatDate(iso, 2);
    rows.push(dup);
  }

  // 坏行（~0.3%）：缺金额 / 缺日期
  const bad = Math.max(2, Math.floor(rows.length * 0.003));
  for (let i = 0; i < bad; i += 1) {
    const src = rows[Math.floor(rand() * rows.length)];
    const badRow: Row = { ...src, 记录号: `PFI-B${String(i).padStart(3, '0')}` };
    if (i % 2 === 0) badRow['美元金额'] = '';
    else badRow['交易日期'] = '';
    rows.push(badRow);
  }

  return rows;
}

function toCsv(rows: Row[]): string {
  const header = [
    '记录号', '进出口', '进口商', '进口国', '出口商', 'HS编码',
    '品名', '数量', '单位', '美元金额', '币种', '交易日期', '港口',
  ];
  const esc = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const lines = [header.join(',')];
  for (const r of rows) {
    lines.push([
      r['记录号'], r['进出口'], r['进口商'], r['进口国'], r['出口商'],
      r['HS编码'], r['品名'], r['数量'], r['单位'], r['美元金额'],
      r['币种'], r['交易日期'], r['港口'],
    ].map(esc).join(','));
  }
  return lines.join('\n');
}

function main(): void {
  const args = process.argv.slice(2);
  const rowsArg = args.findIndex((a) => a === '--rows');
  const total = rowsArg >= 0 ? Number(args[rowsArg + 1]) || 4000 : 4000;
  const seedArg = args.findIndex((a) => a === '--seed');
  if (seedArg >= 0) rand = mulberry32(Number(args[seedArg + 1]) || 20261018);

  const outDir = path.resolve('data', 'imports', 'industry');
  fs.mkdirSync(outDir, { recursive: true });
  const rows = buildIndustryRows(total);
  const out = path.join(outDir, 'pipe-fittings-industry.csv');
  fs.writeFileSync(out, `\ufeff${toCsv(rows)}`, 'utf8');

  const countries = new Set(rows.map((r) => r['进口国']));
  const buyers = new Set(rows.map((r) => r['进口商'].replace(/ LTD$/, '')));
  const suppliers = new Set(rows.map((r) => r['出口商']));
  const dates = rows.map((r) => r['交易日期']).sort();

  console.log(`已生成行业数据集（未写库）：`);
  console.log(`  ${path.relative(process.cwd(), out)}  ${(fs.statSync(out).size / 1024 / 1024).toFixed(2)} MB`);
  console.log(`  行数=${rows.length}｜买家=${buyers.size}｜供应商=${suppliers.size}｜国家=${countries.size}`);
  console.log(`  日期范围 ${dates[0]} ~ ${dates[dates.length - 1]}`);
  console.log(`  入库方式：数据资产 → 导入 → 上传该文件（先 preview 看统计，再 commit）`);
}

const isDirectRun =
  !!process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isDirectRun) main();
