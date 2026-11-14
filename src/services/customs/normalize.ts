// 海关数据归一化层
//
// 职责：把「国贸通」等供应商导出的表格字段收敛成稳定的内部表示，供导入去重、
// 买家聚合、与 CRM 客户匹配共用。这里只做纯函数变换，不碰数据库。
//
// 关键约定：
// - 公司名归一化只剥离**法人后缀**（LTD / GMBH / OOO …），绝不动
//   TRADING / IMPORT / EXPORT 这类业务词——那会把「XX Trading」和「XX」误并。
// - 金额一律折算成 USD 落库（amount_usd），汇率是**可配置常量**（见 FX_TO_USD），
//   后续接入实时汇率时只改这一处。
// - 指纹（fingerprint）用于幂等导入：同一笔交易无论金额写成 "1,234.56" 还是
//   1234.56、日期写成 2026/03/04 还是 04.03.2026，都必须落到同一个指纹。

import { createHash } from 'node:crypto';

/** 法人后缀（只在结尾逐个剥离，重复剥离以处理 "CO., LTD." 这类组合） */
const LEGAL_SUFFIXES = [
  'LTD',
  'LIMITED',
  'LLC',
  'INC',
  'CORP',
  'CO',
  'GMBH',
  'AG',
  'SA',
  'SAS',
  'SARL',
  'SRL',
  'BV',
  'NV',
  'PTE',
  'PVT',
  'PLC',
  'LLP',
  'KFT',
  'OOO',
  'OAO',
  'ZOO',
  // 西里尔写法（俄语区供应商常用原文，与上面的拉丁转写等价）
  'ООО',
  'ОАО',
  'ЗАО',
];

const LEGAL_SUFFIX_SET = new Set(LEGAL_SUFFIXES);

/**
 * 公司名归一化：NFKC → 大写 → 去标点 → 压缩空格 → 剥离结尾法人后缀。
 *
 * @param raw 原始公司名（任意语言/大小写/带标点）
 * @returns 归一化后的公司名（可能为空串）
 */
export function normalizeCompanyName(raw: unknown): string {
  if (raw === null || raw === undefined) return '';
  const text = String(raw).normalize('NFKC').toUpperCase();
  // 先把缩写点号收掉：S.R.L. → SRL、CO., LTD. → CO LTD
  // （否则「S.R.L.」会被拆成 S R L，后缀识别不出来）
  const collapsed = text.replace(/\b([A-Z])\.(?=[A-Z]\.)/g, '$1');
  // 保留字母（含 CJK）、数字与空格，其余一律当分隔符
  const cleaned = collapsed.replace(/[^\p{L}\p{N}\s]+/gu, ' ');
  const tokens = cleaned.split(/\s+/).filter(Boolean);
  // 从两端反复剥离法人形态词："SHANGHAI XX CO LTD" → "SHANGHAI XX"，
  // "OOO ROMASHKA" → "ROMASHKA"（俄语体系的法人形态词是前缀）。
  // 只认列表内的形态词，TRADING / IMPORT / EXPORT 这类业务词一律保留。
  while (tokens.length > 0 && LEGAL_SUFFIX_SET.has(tokens[0])) tokens.shift();
  while (tokens.length > 0) {
    const last = tokens[tokens.length - 1];
    if (LEGAL_SUFFIX_SET.has(last)) {
      tokens.pop();
      continue;
    }
    break;
  }
  return tokens.join(' ');
}

/**
 * 只保留数字并截取前 6 位（HS6）。
 *
 * @example normalizeHs('7307.19.00') === '730719'
 */
export function normalizeHs(raw: unknown): string {
  if (raw === null || raw === undefined) return '';
  const digits = String(raw).replace(/\D+/g, '');
  return digits.slice(0, 6);
}

/** HS 原始值（去空白，不截断），用于保留可读的商品编码 */
export function rawHsCode(raw: unknown): string {
  if (raw === null || raw === undefined) return '';
  return String(raw).normalize('NFKC').trim();
}

interface CountryEntry {
  iso2: string;
  zh: string;
  en: string[];
}

/**
 * 国家/地区对照表（中/EN/ISO2 双向）。
 * 覆盖需求里点名的主要贸易国；未收录的取值原样大写返回，不丢数据。
 */
const COUNTRY_TABLE: CountryEntry[] = [
  { iso2: 'CN', zh: '中国', en: ['CHINA', 'PRC', "CHINA MAINLAND"] },
  { iso2: 'US', zh: '美国', en: ['UNITED STATES', 'USA', 'UNITED STATES OF AMERICA', 'US'] },
  { iso2: 'DE', zh: '德国', en: ['GERMANY', 'DEUTSCHLAND'] },
  { iso2: 'IT', zh: '意大利', en: ['ITALY', 'ITALIA'] },
  { iso2: 'FR', zh: '法国', en: ['FRANCE'] },
  { iso2: 'ES', zh: '西班牙', en: ['SPAIN', 'ESPANA'] },
  { iso2: 'GB', zh: '英国', en: ['UNITED KINGDOM', 'UK', 'GREAT BRITAIN', 'ENGLAND'] },
  { iso2: 'NL', zh: '荷兰', en: ['NETHERLANDS', 'HOLLAND'] },
  { iso2: 'PL', zh: '波兰', en: ['POLAND'] },
  { iso2: 'RU', zh: '俄罗斯', en: ['RUSSIA', 'RUSSIAN FEDERATION'] },
  { iso2: 'UA', zh: '乌克兰', en: ['UKRAINE'] },
  { iso2: 'TR', zh: '土耳其', en: ['TURKEY', 'TURKIYE'] },
  { iso2: 'AE', zh: '阿联酋', en: ['UNITED ARAB EMIRATES', 'UAE', 'DUBAI'] },
  { iso2: 'SA', zh: '沙特', en: ['SAUDI ARABIA', 'KSA'] },  { iso2: 'IN', zh: '印度', en: ['INDIA'] },
  { iso2: 'BR', zh: '巴西', en: ['BRAZIL', 'BRASIL'] },
  { iso2: 'MX', zh: '墨西哥', en: ['MEXICO'] },
  { iso2: 'VN', zh: '越南', en: ['VIETNAM', 'VIET NAM'] },
  { iso2: 'TH', zh: '泰国', en: ['THAILAND'] },
  { iso2: 'ID', zh: '印尼', en: ['INDONESIA'] },
  { iso2: 'MY', zh: '马来西亚', en: ['MALAYSIA'] },
  { iso2: 'KR', zh: '韩国', en: ['SOUTH KOREA', 'KOREA', 'REPUBLIC OF KOREA'] },
  { iso2: 'JP', zh: '日本', en: ['JAPAN'] },
  { iso2: 'AU', zh: '澳大利亚', en: ['AUSTRALIA'] },
  { iso2: 'ZA', zh: '南非', en: ['SOUTH AFRICA'] },
  { iso2: 'EG', zh: '埃及', en: ['EGYPT'] },
  { iso2: 'NG', zh: '尼日利亚', en: ['NIGERIA'] },
];

/** 查表索引：中文名 / 英文名 / ISO2 → ISO2 */
const COUNTRY_INDEX = new Map<string, string>();
for (const entry of COUNTRY_TABLE) {
  COUNTRY_INDEX.set(entry.zh.toUpperCase(), entry.iso2);
  COUNTRY_INDEX.set(entry.iso2, entry.iso2);
  for (const alias of entry.en) COUNTRY_INDEX.set(alias.toUpperCase(), entry.iso2);
}
// 常见全称/别称（表里用简称，但供应商常写全称）
const COUNTRY_EXTRA_ALIASES: Record<string, string> = {
  沙特阿拉伯: 'SA',
  阿拉伯联合酋长国: 'AE',
  阿联酋长国: 'AE',
  大不列颠: 'GB',
  美利坚合众国: 'US',
  俄罗斯联邦: 'RU',
  韩国: 'KR',
  南韩: 'KR',
  越南社会主义共和国: 'VN',
};
for (const [alias, iso2] of Object.entries(COUNTRY_EXTRA_ALIASES)) {
  COUNTRY_INDEX.set(alias.toUpperCase(), iso2);
}

/** ISO2 → 中文名（未收录返回原值） */
const ISO2_TO_ZH = new Map(COUNTRY_TABLE.map((e) => [e.iso2, e.zh]));

/**
 * 国家归一化：中文名 / 英文名 / ISO2 → ISO2 大写。
 * 未收录的取值返回去空白后的大写原文（保证指纹稳定且不丢信息）。
 */
export function normalizeCountry(raw: unknown): string {
  if (raw === null || raw === undefined) return '';
  const text = String(raw).normalize('NFKC').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  const hit = COUNTRY_INDEX.get(text.toUpperCase());
  if (hit) return hit;
  // 兼容「阿联酋 · 迪拜」这类「国家 + 城市」写法：取首段再试一次
  const head = text.split(/[·|/,，、\-—]+/)[0]?.trim();
  if (head) {
    const headHit = COUNTRY_INDEX.get(head.toUpperCase());
    if (headHit) return headHit;
  }
  return text.toUpperCase();
}

/** ISO2 → 中文国家名；未收录原样返回 */
export function countryLabel(raw: unknown): string {
  const iso = normalizeCountry(raw);
  return ISO2_TO_ZH.get(iso) ?? iso;
}

/**
 * 折算汇率（**可配置常量**）：统一把金额换成 USD 落库。
 * 真实业务应改为按日拉取/落表；本轮固定值仅为把管线跑通，
 * 变更点只有这一张表。
 */
export const FX_TO_USD: Record<string, number> = {
  USD: 1,
  EUR: 1.08,
  CNY: 0.14,
  RMB: 0.14,
};

export interface ParsedAmount {
  /** 折算后的美元金额（保留 2 位） */
  amountUsd: number;
  /** 识别出的币种（默认 USD） */
  currency: string;
  /** 使用的汇率 */
  rate: number;
}

/**
 * 金额解析：去千分位、识别币种（USD/EUR/CNY/RMB/$/€/元/美元/欧元）并折算 USD。
 * 兼容「1.234,56」这类欧洲写法（逗号当小数点）。
 */
export function parseAmount(raw: unknown): ParsedAmount | null {
  if (raw === null || raw === undefined) return null;
  let text = String(raw).normalize('NFKC').trim();
  if (!text) return null;

  let currency = 'USD';
  // 顺序很重要：先判「美元」，否则会被「元」（人民币分支）抢先匹配
  if (/€|EUR|欧元/i.test(text)) currency = 'EUR';
  else if (/美元|USD|\$/i.test(text)) currency = 'USD';
  else if (/￥|¥|RMB|CNY|人民币|元/i.test(text)) currency = 'CNY';

  // 去掉币种与所有非数字字符（保留数字、点、逗号、负号）
  text = text.replace(/[^\d.,-]/g, '');
  if (!text) return null;

  const lastComma = text.lastIndexOf(',');
  const lastDot = text.lastIndexOf('.');
  if (lastComma > -1 && lastDot > -1) {
    if (lastComma > lastDot) {
      // 1.234,56 → 欧洲写法
      text = text.replace(/\./g, '').replace(',', '.');
    } else {
      text = text.replace(/,/g, '');
    }
  } else if (lastComma > -1) {
    // 只有逗号：1,234 视为千分位；1,5 视为小数
    const decimals = text.length - lastComma - 1;
    text = decimals === 3 ? text.replace(/,/g, '') : text.replace(',', '.');
  }

  const value = Number(text);
  if (!Number.isFinite(value)) return null;
  const rate = FX_TO_USD[currency] ?? 1;
  return {
    amountUsd: Math.round(value * rate * 100) / 100,
    currency,
    rate,
  };
}

/** Excel 序列号起点（1900 日期系统，含 1900-02-29 的历史 bug 补偿） */
const EXCEL_EPOCH_MS = Date.UTC(1899, 11, 30);

/**
 * 日期解析：YYYY-MM-DD / YYYY/MM/DD / DD.MM.YYYY / DD/MM/YYYY / Excel 序列号。
 *
 * @returns `YYYY-MM-DD`，无法解析返回 null
 */
export function parseDate(raw: unknown): string | null {
  if (raw === null || raw === undefined || raw === '') return null;

  // Excel 序列号（xlsx 用 raw:true 读出来就是数字）
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    if (raw <= 0 || raw > 60000) return null;
    const ms = EXCEL_EPOCH_MS + Math.round(raw) * 86_400_000;
    return new Date(ms).toISOString().slice(0, 10);
  }

  const text = String(raw).normalize('NFKC').trim();
  if (!text) return null;

  // 纯数字：可能是 Excel 序列号（数字被读成字符串）
  if (/^\d{5}$/.test(text)) {
    return parseDate(Number(text));
  }

  // YYYY-MM-DD / YYYY/MM/DD / YYYY.MM.DD
  let m = text.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (m) return buildDate(Number(m[1]), Number(m[2]), Number(m[3]));

  // DD.MM.YYYY / DD/MM/YYYY / DD-MM-YYYY（欧洲惯例：日在前）
  m = text.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})/);
  if (m) {
    const day = Number(m[1]);
    const month = Number(m[2]);
    // 日 > 12 时一定是「日在前」；否则按「日在前」的欧洲惯例解释
    if (day <= 31 && month <= 12) return buildDate(Number(m[3]), month, day);
  }

  // ISO 时间戳兜底
  const parsed = Date.parse(text);
  if (!Number.isNaN(parsed)) {
    return new Date(parsed).toISOString().slice(0, 10);
  }
  return null;
}

function buildDate(year: number, month: number, day: number): string | null {
  if (
    !Number.isFinite(year) ||
    !Number.isFinite(month) ||
    !Number.isFinite(day) ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31
  ) {
    return null;
  }
  const d = new Date(Date.UTC(year, month - 1, day));
  if (
    d.getUTCFullYear() !== year ||
    d.getUTCMonth() !== month - 1 ||
    d.getUTCDate() !== day
  ) {
    return null; // 2026-02-31 这类非法日期
  }
  const p = (n: number) => String(n).padStart(2, '0');
  return `${year}-${p(month)}-${p(day)}`;
}

/** 数量的规范化字符串（用于指纹，避免 1234.5 / 1,234.50 生成不同指纹） */
function canonicalNumber(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '';
  const rounded = Math.round(value * 1000) / 1000;
  return String(rounded);
}

/** 数量解析（去千分位/单位干扰） */
export function parseQuantity(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  const digits = String(raw).normalize('NFKC').replace(/[^\d.-]/g, '');
  if (!digits) return null;
  const value = Number(digits);
  return Number.isFinite(value) ? value : null;
}

export interface FingerprintInput {
  buyerNameNorm?: string | null;
  country?: string | null;
  hs6?: string | null;
  shipmentDate?: string | null;
  quantity?: number | null;
  supplierNameNorm?: string | null;
}

/**
 * 去重指纹 = sha1(buyer_norm | country | hs6 | YYYY-MM | qty | supplier_norm)。
 *
 * 用「年-月」而不是完整日期：同一买家同月同品的同一批货，供应商导出的
 * 日期可能因报关/装船口径差几天，按整日期指纹会把同一笔算成两笔。
 */
export function makeFingerprint(row: FingerprintInput): string {
  const period = row.shipmentDate ? row.shipmentDate.slice(0, 7) : '';
  const payload = [
    (row.buyerNameNorm || '').trim(),
    (row.country || '').trim(),
    (row.hs6 || '').trim(),
    period,
    canonicalNumber(row.quantity ?? null),
    (row.supplierNameNorm || '').trim(),
  ].join('|');
  return createHash('sha1').update(payload).digest('hex');
}

/** 从任意文本里抽第一个域名（用于 CRM 客户 ↔ 海关买家匹配），排除公共邮箱域 */
const PUBLIC_EMAIL_DOMAINS = new Set([
  'gmail.com',
  'googlemail.com',
  'qq.com',
  '163.com',
  '126.com',
  'outlook.com',
  'hotmail.com',
  'yahoo.com',
  'foxmail.com',
  'sina.com',
  'sohu.com',
  'aliyun.com',
  'yeah.net',
]);

/**
 * 从文本（邮箱/网址/备注）中抽取公司域名。
 * 返回小写域名，公共邮箱域返回空串（否则所有人都匹配到 gmail）。
 */
export function extractDomain(raw: unknown): string {
  if (raw === null || raw === undefined) return '';
  const text = String(raw).toLowerCase();
  const matches = text.match(
    /[a-z0-9][a-z0-9-]*(?:\.[a-z0-9-]+)*\.[a-z]{2,}/g,
  );
  if (!matches) return '';
  for (const candidate of matches) {
    if (PUBLIC_EMAIL_DOMAINS.has(candidate)) continue;
    return candidate.replace(/^www\./, '');
  }
  return '';
}
