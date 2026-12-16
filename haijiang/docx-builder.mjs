// 最小 OOXML docx 生成器（零依赖）
// 服务器上没有 python-docx / pandoc / libreoffice，只能自己拼 zip + document.xml。
// 只实现用到的那点：段落、表格、加粗、底纹、字号、列宽。
import zlib from 'node:zlib';

/* ── CRC32 ──────────────────────────────────────────────────────────── */
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[i] = c;
  }
  return t;
})();

function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

/* ── 最小 ZIP 打包 ───────────────────────────────────────────────────── */
function zip(files) {
  const entries = [];
  const chunks = [];
  let offset = 0;

  for (const f of files) {
    const nameBuf = Buffer.from(f.name, 'utf8');
    const raw = Buffer.isBuffer(f.data) ? f.data : Buffer.from(f.data, 'utf8');
    const crc = crc32(raw);
    const deflated = zlib.deflateRawSync(raw, { level: 9 });
    const useDeflate = deflated.length < raw.length;
    const data = useDeflate ? deflated : raw;
    const method = useDeflate ? 8 : 0;

    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);          // version needed
    lfh.writeUInt16LE(0x0800, 6);      // flags: UTF-8 文件名
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt16LE(0, 10);          // time
    lfh.writeUInt16LE(0x21, 12);       // date (1980-01-01)
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(data.length, 18);
    lfh.writeUInt32LE(raw.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);

    entries.push({ nameBuf, crc, compSize: data.length, rawSize: raw.length, method, offset });
    chunks.push(lfh, nameBuf, data);
    offset += lfh.length + nameBuf.length + data.length;
  }

  const cdStart = offset;
  const cdChunks = [];
  for (const e of entries) {
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt16LE(e.method, 10);
    cd.writeUInt16LE(0, 12);
    cd.writeUInt16LE(0x21, 14);
    cd.writeUInt32LE(e.crc, 16);
    cd.writeUInt32LE(e.compSize, 20);
    cd.writeUInt32LE(e.rawSize, 24);
    cd.writeUInt16LE(e.nameBuf.length, 28);
    cd.writeUInt16LE(0, 30);
    cd.writeUInt16LE(0, 32);
    cd.writeUInt16LE(0, 34);
    cd.writeUInt16LE(0, 36);
    cd.writeUInt32LE(0, 38);
    cd.writeUInt32LE(e.offset, 42);
    cdChunks.push(cd, e.nameBuf);
    offset += cd.length + e.nameBuf.length;
  }

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(offset - cdStart, 12);
  eocd.writeUInt32LE(cdStart, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...chunks, ...cdChunks, eocd]);
}

/* ── OOXML 片段 ─────────────────────────────────────────────────────── */
const esc = (s) =>
  String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

/** 段落。opt: { bold, size(半磅), align, color, spaceAfter, shd } */
function p(text, opt = {}) {
  const size = opt.size || 21; // 10.5pt
  const rPr =
    `<w:rPr><w:rFonts w:ascii="Times New Roman" w:eastAsia="宋体" w:hAnsi="Times New Roman"/>` +
    (opt.bold ? '<w:b/>' : '') +
    (opt.color ? `<w:color w:val="${opt.color}"/>` : '') +
    `<w:sz w:val="${size}"/><w:szCs w:val="${size}"/></w:rPr>`;
  const pPr =
    '<w:pPr>' +
    (opt.align ? `<w:jc w:val="${opt.align}"/>` : '') +
    (opt.shd ? `<w:shd w:val="clear" w:color="auto" w:fill="${opt.shd}"/>` : '') +
    `<w:spacing w:after="${opt.spaceAfter == null ? 80 : opt.spaceAfter}" w:line="320" w:lineRule="auto"/>` +
    '</w:pPr>';
  const parts = String(text == null ? '' : text).split('\n');
  const runs = parts
    .map((line, i) => `<w:r>${rPr}${i ? '<w:br/>' : ''}<w:t xml:space="preserve">${esc(line)}</w:t></w:r>`)
    .join('');
  return `<w:p>${pPr}${runs}</w:p>`;
}

/** 表格。rows: [[cell,...]]；widths 为百分比数组，内部换算成 twips（A4 减去左右边距 = 9354） */
const PAGE_CONTENT_TWIPS = 9354;

function table(rows, widths, opts = {}) {
  const totalW = PAGE_CONTENT_TWIPS;
  const tw = widths.map((w) => Math.round((totalW * w) / 100));
  const cols = tw.map((w) => `<w:gridCol w:w="${w}"/>`).join('');
  const border =
    '<w:tblBorders>' +
    ['top', 'left', 'bottom', 'right', 'insideH', 'insideV']
      .map((k) => `<w:${k} w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/>`)
      .join('') +
    '</w:tblBorders>';

  const body = rows
    .map((cells, ri) => {
      const isHead = opts.header && ri === 0;
      const trPr = isHead ? '<w:trPr><w:tblHeader/></w:trPr>' : '';
      const tds = cells
        .map((cell, ci) => {
          const shade = isHead ? 'F2F2F2' : (opts.cellShades && opts.cellShades[ri] && opts.cellShades[ri][ci]) || null;
          const tcPr =
            `<w:tcPr><w:tcW w:w="${tw[ci]}" w:type="dxa"/>` +
            (shade ? `<w:shd w:val="clear" w:color="auto" w:fill="${shade}"/>` : '') +
            '<w:vAlign w:val="center"/></w:tcPr>';
          const paras = String(cell == null ? '' : cell)
            .split('\n')
            .map((line) => p(line, { size: 18, bold: isHead }))
            .join('');
          return `<w:tc>${tcPr}${paras}</w:tc>`;
        })
        .join('');
      return `<w:tr>${trPr}${tds}</w:tr>`;
    })
    .join('');

  return (
    '<w:tbl><w:tblPr>' +
    `<w:tblW w:w="${totalW}" w:type="dxa"/>` +
    border +
    '<w:tblLayout w:type="fixed"/>' +
    '</w:tblPr>' +
    `<w:tblGrid>${cols}</w:tblGrid>` +
    body +
    '</w:tbl>' +
    p('', { spaceAfter: 40 })
  );
}

const NS =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ' +
  'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';

/**
 * 生成 docx。
 * blocks: { type:'p', text, opt } | { type:'table', rows, widths, opts } | { type:'pagebreak' }
 */
function buildDocx(blocks) {
  const body = blocks
    .map((b) => {
      if (b.type === 'table') return table(b.rows, b.widths, b.opts);
      if (b.type === 'pagebreak') return '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
      return p(b.text, b.opt);
    })
    .join('');

  const document =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:document ${NS}><w:body>${body}` +
    '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/>' +
    '<w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1418" w:header="851" w:footer="992" w:gutter="0"/>' +
    '</w:sectPr></w:body></w:document>';

  const contentTypes =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
    '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
    '</Types>';

  const rels =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
    '</Relationships>';

  const docRels =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
    '</Relationships>';

  const styles =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
    '<w:docDefaults><w:rPrDefault><w:rPr>' +
    '<w:rFonts w:ascii="Times New Roman" w:eastAsia="宋体" w:hAnsi="Times New Roman" w:cs="Times New Roman"/>' +
    '<w:sz w:val="21"/><w:szCs w:val="21"/></w:rPr></w:rPrDefault>' +
    '<w:pPrDefault><w:pPr><w:spacing w:line="320" w:lineRule="auto"/></w:pPr></w:pPrDefault>' +
    '</w:docDefaults></w:styles>';

  return zip([
    { name: '[Content_Types].xml', data: contentTypes },
    { name: '_rels/.rels', data: rels },
    { name: 'word/document.xml', data: document },
    { name: 'word/_rels/document.xml.rels', data: docRels },
    { name: 'word/styles.xml', data: styles },
  ]);
}

export { buildDocx, p, table };
