// 海关数据导入字段映射
//
// 供应商表格的列名不固定（中/英混排、叫法各异），所以「列名 → 内部字段」的
// 映射必须是**数据**而不是代码。这里提供：
//   - FIELD_ALIASES：每个内部字段的别名候选（用于自动建议映射）
//   - PRESETS：按 source 预设的映射（如国贸通默认列名）
//   - suggestMapping(columns)：拿列头猜一份映射，前端可改后回传
//
// 落库时映射以 JSON 存进 customs_import_batches.mapping，便于回溯"这批数据
// 当时是怎么映射的"。

/** 内部字段 */
export type ImportField =
  | 'record_no'
  | 'direction'
  | 'buyer_name'
  | 'buyer_country'
  | 'supplier_name'
  | 'hs_code'
  | 'product_desc'
  | 'quantity'
  | 'quantity_unit'
  | 'amount'
  | 'currency'
  | 'shipment_date'
  | 'port';

/** 字段 → 表格列名（值为表格里的列头） */
export type ImportMapping = Partial<Record<ImportField, string>>;

/** 必填字段：缺任一项该行计入 skipped */
export const REQUIRED_FIELDS: ImportField[] = [
  'buyer_name',
  'hs_code',
  'amount',
  'shipment_date',
];

/**
 * 字段的中文展示名。
 *
 * 用途：所有面向用户的报错都用它（「缺少必填列：金额、交易日期」），
 * 而不是把内部 key（amount / shipment_date）暴露给用户。
 */
export const FIELD_LABELS: Record<ImportField, string> = {
  record_no: '记录号',
  direction: '进出口方向',
  buyer_name: '买家名称',
  buyer_country: '进口国',
  supplier_name: '出口商',
  hs_code: 'HS 编码',
  product_desc: '商品描述',
  quantity: '数量',
  quantity_unit: '单位',
  amount: '金额',
  currency: '币种',
  shipment_date: '交易日期',
  port: '港口',
};

/** 把字段数组翻成「A、B、C」 */
export function fieldLabels(fields: ImportField[]): string {
  return fields.map((field) => FIELD_LABELS[field] ?? field).join('、');
}

/** 别名表（越靠前优先级越高） */
export const FIELD_ALIASES: Record<ImportField, string[]> = {
  record_no: ['记录号', '记录编号', '单号', '序号', '编号', 'Record No', 'Record No.', 'Record', 'No'],
  direction: ['方向', '进出口', '贸易方向', '贸易类型', 'Direction', 'Trade Direction', 'Flow'],
  buyer_name: [
    '进口商',
    '进口商名称',
    '收货人',
    '买方',
    '采购商',
    '买家',
    'Consignee',
    'Importer',
    'Buyer',
    'Buyer Name',
    'Importer Name',
  ],
  buyer_country: [
    '进口国',
    '进口国家',
    '目的国',
    '国家',
    '国别',
    'Country',
    'Buyer Country',
    'Import Country',
    'Destination Country',
  ],
  supplier_name: [
    '出口商',
    '出口商名称',
    '发货人',
    '供应商',
    '卖方',
    'Shipper',
    'Exporter',
    'Supplier',
    'Exporter Name',
    'Supplier Name',
  ],
  hs_code: ['HS编码', 'HS 编码', '海关编码', '商品编码', 'HS Code', 'HSCode', 'HS', 'HS6'],
  product_desc: [
    '品名',
    '商品名称',
    '商品描述',
    '产品描述',
    'Description',
    'Product',
    'Product Description',
    'Goods Description',
  ],
  quantity: ['数量', '成交数量', 'Quantity', 'Qty', 'Weight'],
  quantity_unit: ['单位', '计量单位', 'Unit', 'UOM'],
  amount: [
    '金额',
    '美元金额',
    '成交金额',
    '总金额',
    '总价',
    'Value',
    'Amount',
    'Total Value',
    'USD Value',
  ],
  currency: ['币种', '货币', '结算币种', 'Currency', 'Curr'],
  shipment_date: [
    '日期',
    '交易日期',
    '装运日期',
    '报关日期',
    '出运日期',
    'Date',
    'Shipment Date',
    'Trade Date',
  ],
  port: ['港口', '口岸', '目的港', '装货港', 'Port', 'Port of Discharge', 'Port of Loading'],
};

/** 按 source 的预设映射（列名与供应商导出模板一致时可直接用） */
export const PRESETS: Record<string, ImportMapping> = {
  'guomaotong.default': {
    record_no: '记录号',
    direction: '进出口',
    buyer_name: '进口商',
    buyer_country: '进口国',
    supplier_name: '出口商',
    hs_code: 'HS编码',
    product_desc: '品名',
    quantity: '数量',
    quantity_unit: '单位',
    amount: '美元金额',
    currency: '币种',
    shipment_date: '交易日期',
    port: '港口',
  },
};

/** 默认 source（导入批次与 shipments 的 source 字段） */
export const DEFAULT_SOURCE = 'VENDOR:GUOMAOTONG';

/**
 * 取预设映射，但**必须与文件实际列头对得上**才返回，否则返回 null。
 *
 * 背景：预设是按国贸通中文模板写的（进口商/HS编码/美元金额…）。用户传英文
 * 列头文件时若直接回预设，前端预填的映射全是不存在的列，虽然
 * `resolveMapping` 会静默回落，但界面上会显示一份「假映射」。
 *
 * 判定：4 个必填列全部命中，或整体命中率 ≥ 60%。
 */
export function presetForColumns(
  presetKey: string,
  columns: string[],
): ImportMapping | null {
  const preset = PRESETS[presetKey];
  if (!preset || columns.length === 0) return null;
  const entries = Object.entries(preset).filter(
    (entry): entry is [string, string] => !!entry[1],
  );
  if (entries.length === 0) return null;

  const matched = entries.filter(([, column]) => columns.includes(column));
  const requiredHit = REQUIRED_FIELDS.every((field) =>
    columns.includes(preset[field] ?? ''),
  );
  const ratio = matched.length / entries.length;
  return requiredHit || ratio >= 0.6 ? preset : null;
}

/** 归一化列头：NFKC、去空白与标点、小写，用于宽松比对 */
function normalizeHeader(value: string): string {
  return value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s_\-—/()（）[\]【】:：.、,，]+/g, '');
}

/**
 * 根据实际列头猜一份映射：
 * 1. 先精确匹配（归一化后全等）；
 * 2. 再包含匹配（列头里含别名 / 别名里含列头，取最短别名优先，避免
 *    'Buyer Country' 被 'Buyer' 抢走）。
 */
export function suggestMapping(columns: string[]): ImportMapping {
  const normalized = columns.map((c) => ({ raw: c, norm: normalizeHeader(c) }));
  const mapping: ImportMapping = {};
  const used = new Set<string>();

  for (const field of Object.keys(FIELD_ALIASES) as ImportField[]) {
    const aliases = FIELD_ALIASES[field].map((a) => ({
      raw: a,
      norm: normalizeHeader(a),
    }));

    let hit = normalized.find(
      (col) => !used.has(col.raw) && aliases.some((a) => a.norm === col.norm),
    );
    if (!hit) {
      // 包含匹配：按别名长度降序，长的更具体
      const sorted = [...aliases].sort((a, b) => b.norm.length - a.norm.length);
      for (const alias of sorted) {
        const found = normalized.find(
          (col) =>
            !used.has(col.raw) &&
            alias.norm.length >= 2 &&
            (col.norm.includes(alias.norm) || alias.norm.includes(col.norm)),
        );
        if (found) {
          hit = found;
          break;
        }
      }
    }
    if (hit) {
      mapping[field] = hit.raw;
      used.add(hit.raw);
    }
  }
  return mapping;
}

/**
 * 合并映射：调用方传入的映射优先，缺的字段用建议值补齐。
 * 这样前端只传用户改过的部分也能工作。
 *
 * 三态语义（重要）：
 *   - 键不存在（undefined）→ 用户没表态，用自动建议值补齐；
 *   - 键存在但为空串（''）→ 用户**明确清空**，该字段不导入（必填字段则会报错）；
 *   - 键存在且列名不在文件里 → 脏数据，忽略该键、回落到建议值。
 */
export function resolveMapping(
  columns: string[],
  provided?: ImportMapping | null,
): ImportMapping {
  const suggested = suggestMapping(columns);
  const merged: ImportMapping = { ...suggested };
  if (provided) {
    for (const [field, column] of Object.entries(provided)) {
      if (column === undefined) continue;
      if (!column) {
        delete merged[field as ImportField]; // 显式清空
        continue;
      }
      if (!columns.includes(column)) continue; // 脏列名：忽略，保留建议值
      merged[field as ImportField] = column;
    }
  }
  return merged;
}

/**
 * 上传闸门：这份表格像不像「交易明细表」。
 *
 * 判据：有效列数 > 1，且至少有一个列头能命中字段别名。
 * 目的是把「随便一个 txt / 说明文档」挡在上传接口，而不是让用户在
 * 字段映射页面对着一堆正文首行发愣。
 */
export function looksLikeShipmentTable(columns: string[]): {
  ok: boolean;
  matchedFields: number;
  reason?: 'too_few_columns' | 'no_known_columns';
} {
  const meaningful = columns.filter(
    (column) => !!column && !!column.trim() && !column.startsWith('__EMPTY'),
  );
  if (meaningful.length <= 1) {
    return { ok: false, matchedFields: 0, reason: 'too_few_columns' };
  }
  const matchedFields = Object.keys(suggestMapping(meaningful)).length;
  if (matchedFields === 0) {
    return { ok: false, matchedFields, reason: 'no_known_columns' };
  }
  return { ok: true, matchedFields };
}

/** 映射校验：必填字段是否都映射到了存在的列 */
export function validateMapping(
  columns: string[],
  mapping: ImportMapping,
): {
  ok: boolean;
  missing: ImportField[];
  /** 与 missing 等长的中文标签，直接拼进用户可见文案 */
  missingLabels: string[];
  unknownColumns: string[];
} {
  const missing = REQUIRED_FIELDS.filter((field) => {
    const column = mapping[field];
    return !column || !columns.includes(column);
  });
  const unknownColumns = Object.values(mapping).filter(
    (column): column is string => !!column && !columns.includes(column),
  );
  return {
    ok: missing.length === 0,
    missing,
    missingLabels: missing.map((field) => FIELD_LABELS[field] ?? field),
    unknownColumns,
  };
}
