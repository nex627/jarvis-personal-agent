/**
 * 合成「国贸通」海关数据样本生成器（**只生成文件，不写库**）。
 *
 * 背景：真实供应商表格（10 万条管件交易记录）稍后才到，先用合成样本把
 * 「上传 → 预检 → 入库 → 去重 → 回滚」整条管线跑通，并锁死字段映射的口径。
 *
 * 用法（工程根目录）：
 *   npx tsx scripts/gen-customs-sample.ts
 *   npx tsx scripts/gen-customs-sample.ts --out data/imports/sample --rows 200
 *
 * 产出（默认 data/imports/sample/）：
 *   guomaotong-sample.csv      中文列头（国贸通默认模板），1 个 sheet 语义
 *   guomaotong-sample.xlsx     中文列头 + 两张表（「交易记录」+「说明」）
 *   guomaotong-sample-en.csv   英文列头（验证别名映射）
 *
 * 数据口径（确定性，用固定种子的 PRNG，重复执行字节一致）：
 *   - 200 行 = 178 条有效 + 20 条重复 + 2 条坏数据（缺金额 / 缺日期）
 *   - 3 个国家：德国 / 美国 / 阿联酋
 *   - 10 个 HS 编码（7307 管件为主）
 *   - 50 家公司（25 个买家 + 25 个供应商，都是孟村/沧州管件产业带口吻）
 *   - 20 条重复行故意用「不同格式的同一笔交易」（千分位、日期格式、大小写、
 *     法律后缀），用来验证归一化 + 指纹去重确实把它们收敛成一个指纹
 */

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

// 复用归一化层的金额解析，避免脚本里再手写一套（欧洲写法容易解析错）
import { parseAmount } from '../src/services/customs/normalize.js';

const require = createRequire(import.meta.url);
// eslint-disable-next-line @typescript-eslint/no-var-requires
const XLSX = require('xlsx') as typeof import('xlsx');

// ── 确定性 PRNG（mulberry32）──────────────────────────────────────────
function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rand = mulberry32(20261017);

function pick<T>(list: readonly T[]): T {
  return list[Math.floor(rand() * list.length)];
}

function between(min: number, max: number): number {
  return min + rand() * (max - min);
}

// ── 样本字典 ─────────────────────────────────────────────────────────
/**
 * 25 个买家（**进口商 = 国别匹配的海外采购主体**，不是中国公司）。
 *
 * 海关数据的口径是「进口方所在国 + 出口方在中国」，所以进口商必须是
 * 德国/美国/阿联酋本地公司——否则买家榜会出现「沧州某某公司 | 美国」
 * 这种一眼假的组合。出口商（供应商）才用沧州/孟村管件厂。
 *
 * 名称刻意混入 `&`、`.`、`-`、变音符号（Müller）与 GmbH/LLC/Inc./Corp.
 * 后缀，用于同时验证归一化（去标点、剥法人形态词）与 URL 编码。
 */
interface BuyerEntry {
  name: string;
  country: string;
  city: string;
}

const BUYERS: BuyerEntry[] = [
  // ── 德国（9）──
  { name: 'Müller Rohrtechnik GmbH', country: '德国', city: '汉堡' },
  { name: 'Nordwest Armaturen GmbH', country: '德国', city: '不来梅' },
  { name: 'Rhein-Rohr Handels GmbH', country: '德国', city: '杜塞尔多夫' },
  { name: 'Stahl & Rohr Technik GmbH', country: '德国', city: '埃森' },
  { name: 'Bayerische Fittings AG', country: '德国', city: '慕尼黑' },
  { name: 'Hanse Pipe Trading GmbH', country: '德国', city: '汉堡' },
  { name: 'Ruhr Armaturen & Fittings GmbH', country: '德国', city: '多特蒙德' },
  { name: 'Schwarzwald Rohrsysteme GmbH', country: '德国', city: '斯图加特' },
  { name: 'Berlin Pipeline Solutions GmbH', country: '德国', city: '柏林' },
  // ── 美国（7 + 末尾 1 个新买家 = 8）──
  { name: 'Pacific Valve & Fitting Inc.', country: '美国', city: '洛杉矶' },
  { name: 'Gulf Coast Pipe Supply LLC', country: '美国', city: '休斯顿' },
  { name: 'Midwest Flow Control Corp.', country: '美国', city: '芝加哥' },
  { name: 'Atlantic Fitting & Flange Co.', country: '美国', city: '纽约' },
  { name: 'Lone Star Pipeline Supply LLC', country: '美国', city: '达拉斯' },
  { name: 'Cascade Industrial Valves Inc.', country: '美国', city: '西雅图' },
  { name: 'Great Lakes Pipe & Fitting LLC', country: '美国', city: '底特律' },
  // ── 阿联酋（7 + 末尾 1 个新买家 = 8）──
  { name: 'Al Mansoori Trading LLC', country: '阿联酋', city: '迪拜' },
  { name: 'Emirates Pipeline Services LLC', country: '阿联酋', city: '阿布扎比' },
  { name: 'Gulf Star Industrial Supplies LLC', country: '阿联酋', city: '沙迦' },
  { name: 'Al Habtoor Fittings Trading LLC', country: '阿联酋', city: '迪拜' },
  { name: 'Sharjah Pipe & Steel Trading LLC', country: '阿联酋', city: '沙迦' },
  { name: 'Desert Rose Industrial Supplies LLC', country: '阿联酋', city: '艾因' },
  { name: 'Falcon Crest Pipeline Trading LLC', country: '阿联酋', city: '迪拜' },
  // ── 末尾两个下标留给「最近 30 天才首次出现」的新买家（见 NEW_BUYER_INDICES）──
  { name: 'Sunbelt Flow Systems Corp.', country: '美国', city: '亚特兰大' },
  { name: 'Arabian Gulf Fittings Co. LLC', country: '阿联酋', city: '拉斯海马' },
];

/** 25 个供应商（中国出口方：沧州/孟村管件产业带） */
const SUPPLIERS = [
  '沧州冀东管件制造有限公司',
  '孟村宏发法兰管件有限公司',
  '沧州渤海石油管件有限公司',
  '孟村永兴弯头制造厂',
  '沧州天元管道装备有限公司',
  '孟村华通管件有限公司',
  '沧州万通高压管件有限公司',
  '孟村中信法兰有限公司',
  '沧州三环管件有限公司',
  '孟村宏盛管件科技有限公司',
  '沧州金龙管道设备有限公司',
  '孟村德昌管件有限公司',
  '沧州远洋管件制造有限公司',
  '孟村广盛法兰管件厂',
  '沧州嘉禾管道配件有限公司',
  '孟村同兴管件有限公司',
  '沧州海纳管业有限公司',
  '孟村宝丰管件有限公司',
  '沧州正大管道装备有限公司',
  '孟村利民法兰管件有限公司',
  '沧州恒星管件有限公司',
  '孟村双丰管件制造有限公司',
  '沧州盛世管道设备有限公司',
  '孟村通达法兰有限公司',
  '沧州合力管件有限公司',
];

/** 10 个 HS（7307 管件为主，掺 2 个相邻类目） */
const HS_CODES = [
  { code: '7307.19.00', desc: '不锈钢对焊弯头 DN50 Sch40' },
  { code: '7307.21.00', desc: '碳钢对焊法兰 WN DN80 CL150' },
  { code: '7307.29.00', desc: '不锈钢三通 DN100 Sch10S' },
  { code: '7307.91.00', desc: '合金钢异径管 DN200×DN150' },
  { code: '7307.99.00', desc: '管件卡箍 DN65 不锈钢' },
  { code: '7307.19.10', desc: '90E 长半径弯头 DN150 Sch80' },
  { code: '7307.23.00', desc: '螺纹三通 DN25 304' },
  { code: '7304.41.00', desc: '不锈钢无缝管 DN40 Sch40S' },
  { code: '7306.19.00', desc: '焊接钢管 DN100 镀锌' },
  { code: '8481.80.00', desc: '管件配套球阀 DN50 PN16' },
];

/** 到货港按买家所在国取（进口方所在国的口岸，别让美国买家收货到汉堡） */
const PORTS_BY_COUNTRY: Record<string, string[]> = {
  德国: ['汉堡港', '不来梅港'],
  美国: ['洛杉矶港', '休斯顿港'],
  阿联酋: ['杰贝阿里港', '阿布扎比港'],
};

const UNITS = ['件', '千克', '吨'];

/** 港口中文名 → 英文写法（英文列头样本用） */
const PORT_EN: Record<string, string> = {
  汉堡港: 'Hamburg',
  不来梅港: 'Bremen',
  洛杉矶港: 'Los Angeles',
  休斯顿港: 'Houston',
  杰贝阿里港: 'Jebel Ali',
  阿布扎比港: 'Abu Dhabi',
  上海港: 'Shanghai',
  天津港: 'Tianjin',
  宁波港: 'Ningbo',
};

/** 按买家国别取到货港 */
function portFor(country: string): string {
  const list = PORTS_BY_COUNTRY[country] ?? ['上海港'];
  return pick(list);
}

/** 日期格式多样化的输出 */
function formatDate(iso: string, style: number): string {
  const [y, m, d] = iso.split('-');
  switch (style % 4) {
    case 0:
      return `${y}-${m}-${d}`;
    case 1:
      return `${y}/${m}/${d}`;
    case 2:
      return `${d}.${m}.${y}`;
    default:
      return `${d}/${m}/${y}`;
  }
}

/** 金额格式多样化：带千分位 / 纯数字 / 带币种前缀 / 欧洲写法 */
function formatAmount(value: number, style: number, currency: string): string {
  const withCents = value.toFixed(2);
  switch (style % 4) {
    case 0:
      return withCents.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    case 1:
      return withCents;
    case 2:
      return `${currency} ${withCents.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}`;
    default: {
      // 欧洲写法 1.234,56
      const [intPart, decPart] = withCents.split('.');
      return `${intPart.replace(/\B(?=(\d{3})+(?!\d))/g, '.')},${decPart}`;
    }
  }
}

/** 一行原始数据（中文列头口径） */
interface RawRow {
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

/** 生成一条基准行（可指定行号与格式扰动） */
function buildRow(
  index: number,
  options: {
    buyerIndex?: number;
    supplierIndex?: number;
    hsIndex?: number;
    dateStyle?: number;
    amountStyle?: number;
    isoDate?: string;
  } = {},
): RawRow {
  const buyer = BUYERS[(options.buyerIndex ?? Math.floor(rand() * BUYERS.length)) % BUYERS.length];
  const supplier =
    SUPPLIERS[(options.supplierIndex ?? Math.floor(rand() * SUPPLIERS.length)) % SUPPLIERS.length];
  const hs = HS_CODES[(options.hsIndex ?? Math.floor(rand() * HS_CODES.length)) % HS_CODES.length];

  // 船期分布在近 12 个月内（含近 30 天的新买家，用于 new_buyer / surge 信号）
  const daysAgo = options.isoDate
    ? 0
    : Math.floor(between(0, 360));
  const iso =
    options.isoDate ??
    new Date(Date.UTC(2026, 8, 30) - daysAgo * 86_400_000).toISOString().slice(0, 10);

  const qtyUnit = pick(UNITS);
  const quantity = Math.round(between(50, 20000));
  const amount = Math.round(between(3000, 480000) * 100) / 100;

  return {
    记录号: `GMT-${String(index + 1).padStart(5, '0')}`,
    进出口: '进口',
    进口商: buyer.name,
    进口国: buyer.country,
    出口商: supplier,
    HS编码: hs.code,
    'HS 编码': hs.code,
    品名: hs.desc,
    数量: String(quantity),
    单位: qtyUnit,
    美元金额: formatAmount(amount, options.amountStyle ?? 0, 'USD'),
    币种: 'USD',
    交易日期: formatDate(iso, options.dateStyle ?? 0),
    港口: portFor(buyer.country),
  };
}

/**
 * 构造 200 行：
 *   [0,177]   178 条唯一有效行
 *   [178,197] 20 条重复行（指向前面某条，但用不同格式化写法）
 *   [198,199] 2 条坏数据（缺金额 / 缺日期）
 *
 * 注意：内部使用模块级 PRNG，同一进程内只应调用一次（测试可直接 import 使用）。
 */
export /** 前 5 行专供「新买家」信号：只让最近 30 天出现的买家落在这些行上 */
const NEW_BUYER_INDICES = [23, 24];

export function buildRows(): RawRow[] {
  const rows: RawRow[] = [];
  const unique: RawRow[] = [];
  const baseDate = new Date(Date.UTC(2026, 8, 30));
  // 常规买家池排除「新买家」下标，确保新买家的 first_seen 落在最近 30 天
  const regularBuyerCount = BUYERS.length - NEW_BUYER_INDICES.length;

  // 1) 有效行：保证 50 家公司都被覆盖，且前 5 行给「最近 30 天才出现」的新买家
  for (let i = 0; i < 178; i += 1) {
    const isRecent = i < 5;
    const buyerIndex = isRecent
      ? NEW_BUYER_INDICES[i % NEW_BUYER_INDICES.length]
      : i < regularBuyerCount * 2
        ? i % regularBuyerCount
        : Math.floor(rand() * regularBuyerCount);
    const hsIndex = i % HS_CODES.length;
    const daysAgo = isRecent
      ? Math.floor(between(1, 25))
      : Math.floor(between(60, 360));
    const iso = new Date(baseDate.getTime() - daysAgo * 86_400_000)
      .toISOString()
      .slice(0, 10);
    const row = buildRow(i, {
      buyerIndex,
      hsIndex,
      isoDate: iso,
      supplierIndex: Math.floor(rand() * SUPPLIERS.length),
      dateStyle: i % 4,
      amountStyle: i % 4,
    });
    // 每个买家至少有 2 个供应商，便于 supplier_switch 信号有样本
    if (i % 7 === 0) row['出口商'] = SUPPLIERS[(i + 3) % SUPPLIERS.length];
    unique.push({ ...row });
    rows.push(row);
  }

  // 2) 重复行：拿前 20 条，用不同的写法再写一遍（金额千分位/欧洲写法、
  //    日期换个格式、公司名换大小写与法律后缀），指纹必须一致
  for (let i = 0; i < 20; i += 1) {
    const source = unique[i];
    const dup: RawRow = { ...source };
    dup['记录号'] = `GMT-${String(179 + i).padStart(5, '0')}`;
    // 公司名扰动：加 LTD 后缀（归一化会把 GmbH/LLC/Inc./LTD 一起剥掉）
    dup['进口商'] = `${source['进口商']} LTD`;
    // 金额换写法：借助归一化层反解原始数值，避免欧洲写法（1.234,56）
    // 被当成 1.234 导致重复行金额失真
    const numeric = parseAmount(source['美元金额'])?.amountUsd ?? 0;
    dup['美元金额'] =
      i % 2 === 0
        ? numeric.toFixed(2)
        : `USD ${numeric.toLocaleString('en-US', { minimumFractionDigits: 2 })}`;
    // 日期换写法（同一笔交易，指纹按月相等）
    dup['交易日期'] = formatDate(
      toIso(source['交易日期']),
      (i % 2 === 0 ? 2 : 1),
    );
    rows.push(dup);
  }

  // 3) 坏数据：缺金额 / 缺日期（验证 skipped 与 skipReasons）
  const badAmount = buildRow(198, { buyerIndex: 0, hsIndex: 0, isoDate: '2026-08-15' });
  badAmount['美元金额'] = '';
  rows.push(badAmount);

  const badDate = buildRow(199, { buyerIndex: 1, hsIndex: 1, isoDate: '2026-07-20' });
  badDate['交易日期'] = '';
  rows.push(badDate);

  return rows;
}

/** 把多种日期写法解析回 ISO（只处理本脚本自己产出的格式） */
function toIso(value: string): string {
  const text = String(value).trim();
  let m = text.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = text.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return text;
}

/** 中文列头 → 英文列头（港口跟着买家的到货港走，不再按下标轮换） */
function toEnglishRows(rows: RawRow[]): Array<Record<string, string>> {
  return rows.map((row) => ({
    'Record No': row['记录号'],
    Direction: row['进出口'] === '进口' ? 'Import' : 'Export',
    Consignee: row['进口商'],
    'Buyer Country': row['进口国'],
    Exporter: row['出口商'],
    'HS Code': row['HS编码'],
    'Product Description': row['品名'],
    Quantity: row['数量'],
    Unit: row['单位'],
    'USD Value': row['美元金额'],
    Currency: row['币种'],
    'Shipment Date': row['交易日期'],
    Port: PORT_EN[row['港口']] ?? row['港口'],
  }));
}

function writeCsv(filePath: string, rows: Array<Record<string, unknown>>): void {
  const sheet = XLSX.utils.json_to_sheet(rows);
  const csv = XLSX.utils.sheet_to_csv(sheet);
  fs.writeFileSync(filePath, `\ufeff${csv}`, 'utf8'); // BOM 让 Excel 正确识别中文
}

/**
 * 生成三份样本文件到 outDir，返回文件路径与行数。
 * 被 import 时不会自动执行（见文件末尾的 isDirectRun 守卫）。
 */
export function writeSampleFiles(outDir: string): {
  rows: number;
  files: string[];
} {
  fs.mkdirSync(outDir, { recursive: true });
  const rows = buildRows();
  if (rows.length !== 200) {
    throw new Error(`预期 200 行，实际 ${rows.length} 行`);
  }

  // 1) 中文列头 CSV
  const csvPath = path.join(outDir, 'guomaotong-sample.csv');
  writeCsv(csvPath, rows as unknown as Array<Record<string, unknown>>);

  // 2) 中文列头 XLSX（两张表，验证 sheet 选择）
  const xlsxPath = path.join(outDir, 'guomaotong-sample.xlsx');
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    workbook,
    XLSX.utils.json_to_sheet(rows as unknown as Array<Record<string, unknown>>),
    '交易记录',
  );
  XLSX.utils.book_append_sheet(
    workbook,
    XLSX.utils.json_to_sheet([
      { 说明: '本文件为合成样本，仅用于验证导入管线' },
      { 说明: '列头与国贸通默认模板一致；第二张表不可导入' },
    ]),
    '说明',
  );
  XLSX.writeFile(workbook, xlsxPath);

  // 3) 英文列头 CSV（验证别名映射）
  const csvEnPath = path.join(outDir, 'guomaotong-sample-en.csv');
  writeCsv(csvEnPath, toEnglishRows(rows));

  return { rows: rows.length, files: [csvPath, xlsxPath, csvEnPath] };
}

function main(): void {
  const args = process.argv.slice(2);
  const outArgIndex = args.findIndex((a) => a === '--out');
  const outDir =
    outArgIndex >= 0 && args[outArgIndex + 1]
      ? path.resolve(args[outArgIndex + 1])
      : path.resolve('data', 'imports', 'sample');

  const result = writeSampleFiles(outDir);
  console.log(`已生成样本（${result.rows} 行，未写库）：`);
  for (const file of result.files) {
    const size = fs.statSync(file).size;
    console.log(`  ${path.relative(process.cwd(), file)}  ${(size / 1024).toFixed(1)} KB`);
  }
  console.log(
    '构成：178 条有效 + 20 条重复（不同格式的同一笔交易）+ 2 条坏数据（缺金额 / 缺日期）',
  );
}

// 只在直接执行时生成文件；被 import（如单测）时零副作用。
const isDirectRun =
  !!process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isDirectRun) main();
