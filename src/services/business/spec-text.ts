// 规格文本解析器 —— 「ASME B16.5 WN RF Class150 2" A105」→ 结构化行业字段。
// 只做识别，不做猜测：识别不到的字段返回空串，由人工确认后入库。
//
// 🔴 2026-11-25（docs/168）：原在 `routes/erp.ts`（旧 ERP 后端已整文件删除）。
//    `services/erp-odoo-misc.ts` 的「按规格找产品」要用它，故原样搬到服务层，
//    逻辑零改动。

type SpecPatternValue = string | ((m: RegExpMatchArray) => string);
const SPEC_STD_PATTERNS: [RegExp, SpecPatternValue][] = [
  [/ASME\s?B16\.5|ANSI\s?B16\.5/i, 'ASME B16.5'],
  [/ASME\s?B16\.9|ANSI\s?B16\.9/i, 'ASME B16.9'],
  [/ASME\s?B16\.47|ANSI\s?B16\.47/i, 'ASME B16.47'],
  [/ASME\s?B16\.11|ANSI\s?B16\.11/i, 'ASME B16.11'],
  [/MSS\s?SP-?44/i, 'MSS SP-44'],
  [/EN\s?1092-?1?/i, 'EN 1092-1'],
  [/EN\s?10253-?[12]?/i, 'EN 10253'],
  [/GB\/?T\s?9119/i, 'GB/T 9119'],
  [/GB\/?T\s?9124/i, 'GB/T 9124'],
  [/GB\/?T\s?12459/i, 'GB/T 12459'],
  [/JIS\s?B2220/i, 'JIS B2220'],
];

const SPEC_MATERIAL_PATTERNS: [RegExp, SpecPatternValue][] = [
  [
    /A182\s?F(304L?|316L?|321|347|51|55|60)\b/i,
    (m) => `A182 F${m[1].toUpperCase()}`,
  ],
  [/A350\s?LF2?\b/i, 'A350 LF2'],
  [/A694\s?F(42|46|48|52|56|60|65|70)\b/i, (m) => `A694 F${m[1]}`],
  [/A234\s?WP(B|C|304L?|316L?)\b/i, (m) => `A234 WP${m[1].toUpperCase()}`],
  [/A403\s?WP(304L?|316L?|321|347)\b/i, (m) => `A403 WP${m[1].toUpperCase()}`],
  [/A105\b/i, 'A105'],
  [/\bWCB\b/i, 'WCB'],
  [/\bLCB\b/i, 'LCB'],
  [/P250GH\b/i, 'P250GH'],
  [/S235JR?\b/i, 'S235JR'],
  [/S355JR?\b/i, 'S355JR'],
  [/C22\.8\b/i, 'C22.8'],
  [/16Mn\b/i, '16Mn'],
  [/Q345B\b/i, 'Q345B'],
  [/\b20#\b/, '20#'],
  [
    /\b(304L?|316L?|321|347)\b(?!\s?(L|H)?\s?不锈钢)/i,
    (m) => m[1].toUpperCase(),
  ],
  [/SS(304L?|316L?)\b/i, (m) => m[1].toUpperCase()],
];

const SPEC_TYPE_PATTERNS: [RegExp, SpecPatternValue][] = [
  [/\bWN\b/i, '对焊 WN'],
  [/\bSO\b/i, '板式平焊 SO'],
  [/\bSW\b/i, '承插焊 SW'],
  [/\bTH\b/i, '螺纹 TH'],
  [/\bBL\b/i, '盲板 BL'],
  [/\bLJ\b/i, '松套 LJ'],
  [/\b90E?\b|\bLR\b/i, '弯头 90E'],
  [/\b45E\b/i, '弯头 45E'],
  [/\bTEE\b|\bEQ\b/i, '三通 TEE'],
  [/\bRED\b|\bCONC\b|\bECC\b/i, '异径管 RED'],
  [/\bCAP\b/i, '管帽 CAP'],
];

export function parseSpecText(raw: unknown): Record<string, string> {
  const text = String(raw ?? '')
    .replace(/[，,；;]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const out: Record<string, string> = {
    std: '',
    pressure_class: '',
    size_spec: '',
    wall_sched: '',
    material: '',
    facing: '',
    product_type: '',
  };
  if (!text) return out;
  for (const [re, value] of SPEC_STD_PATTERNS) {
    const m = text.match(re);
    if (m) {
      out.std = typeof value === 'string' ? value : value(m);
      break;
    }
  }
  const cls =
    text.match(/\bClass\s?(\d{1,4})\b/i) ||
    text.match(/\b(\d{2,4})\s?(?:#|LBS|LB)\b/i);
  if (cls) out.pressure_class = `Class ${cls[1]}`;
  else {
    const pn = text.match(/\bPN\s?(\d{1,3})\b/i);
    if (pn) out.pressure_class = `PN${pn[1]}`;
    else {
      const k = text.match(/\b(\d{1,2})\s?K\b/i);
      if (k) out.pressure_class = `${k[1]}K`;
    }
  }
  const dn = text.match(/\bDN\s?(\d{2,3})\b/i);
  const nps = text.match(/\bNPS\s?(\d{1,2}(?:\.\d)?)\b/i);
  const inch = text.match(/\b(\d{1,2}(?:\.\d{1,2})?)\s?(?:"|″|''|INCH\b)/i);
  if (dn) out.size_spec = `DN${dn[1]}`;
  else if (nps) out.size_spec = `${nps[1]}"`;
  else if (inch) out.size_spec = `${inch[1]}"`;
  const sch = text.match(/\bSch\s?(\d{1,3}|STD|XS|XXS)\b/i);
  if (sch) {
    const v = sch[1].toUpperCase();
    out.wall_sched = /^\d+$/.test(v) ? `Sch${Number(v)}` : v;
  }
  for (const [re, value] of SPEC_MATERIAL_PATTERNS) {
    const m = text.match(re);
    if (m) {
      out.material = typeof value === 'string' ? value : value(m);
      break;
    }
  }
  const facing = text.match(/\b(RF|FF|RTJ|RJ|MFM|TG)\b/i);
  if (facing)
    out.facing =
      facing[1].toUpperCase() === 'RJ' ? 'RTJ' : facing[1].toUpperCase();
  for (const [re, value] of SPEC_TYPE_PATTERNS) {
    if (re.test(text)) {
      out.product_type = value as string;
      break;
    }
  }
  return out;
}
