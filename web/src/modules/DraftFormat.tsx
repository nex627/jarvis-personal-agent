// 标书正文排版（2026-12-16）
//
// 智能体写回的正文有两种形态：纯文本（一、/（一）/1. 编号）和 Markdown（# / 表格 / 列表）。
// 原样塞进 textarea 看起来就是「一坨字」，所以这里把正文解析成结构化块：
//   · 封面（投标文件 / 项目名称 / 投标人 / 日期）
//   · 标题层级（一级、二级、三级、目录）
//   · 段落（首行缩进 2 字，两端对齐）
//   · 表格（「序号X：+ 招标文件要求/我方响应/偏离情况」响应表；以及 Markdown 管线表）
//   · 【待补：…】统一高亮，方便复核补料
// 同一份解析结果同时用于页面「排版预览」和「导出 Word（.doc，可用 Word 继续编辑）」。
// 只做排版，不改写正文；正文以数据库 draft_text 为准。

import { useMemo, type ReactNode } from 'react';

export type DraftTableRow = { no: string; item: string; req: string; resp: string; dev: string };

export type DraftBlock =
  | { k: 'coverTitle'; text: string }
  | { k: 'coverSubtitle'; text: string }
  | { k: 'coverMeta'; text: string }
  | { k: 'tocTitle'; text: string }
  | { k: 'toc'; text: string }
  | { k: 'h1'; text: string }
  | { k: 'h2'; text: string }
  | { k: 'h3'; text: string }
  | { k: 'li'; text: string }
  | { k: 'p'; text: string; noIndent?: boolean }
  | { k: 'hr' }
  | { k: 'table'; rows: DraftTableRow[] }
  | { k: 'mdtable'; head: string[]; rows: string[][] };

const RE_COVER_TITLE = /^(投标文件|投标书|响应文件|投标响应文件|谈判响应文件|资格预审申请文件|报价文件)(（[^）]*）)?$/;
const RE_COVER_META = /^(项目名称|项目编号|招标编号|采购编号|标段名称|标段|投标人名称|投标人|投标单位|日期|投标日期|招标人|采购人|建设单位|代理机构)\s*[:：]/;
const RE_H1_CN = /^(第[一二三四五六七八九十百\d]+[章节篇]|[一二三四五六七八九十百]+、)/;
const RE_H2_CN = /^(第[一二三四五六七八九十百\d]+节|（[一二三四五六七八九十百]+）)/;
const RE_ORDERED = /^\d+[.、．)]\s*\S/;
const RE_BULLET = /^[-*•·]\s+\S/;
const RE_TABLE_NO = /^序号\s*([一二三四五六七八九十百\d]+)\s*[:：]\s*(.*)$/;
const RE_TABLE_FIELD = /^(招标文件要求|我方响应|偏离情况)\s*[:：]\s*(.*)$/;
const RE_HR = /^(-{3,}|\*{3,}|_{3,})$/;
const RE_MD_TABLE_SEP = /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?$/;

/** 去掉行首 markdown 标记（# / 引用），保留行内 ** 由 inline 渲染处理 */
function stripLead(raw: string): { level: number; text: string } {
  const s = raw.trim();
  const m = s.match(/^(#{1,6})\s+(.*)$/);
  if (m) return { level: m[1].length, text: m[2].trim() };
  const q = s.match(/^>\s?(.*)$/);
  if (q) return { level: 0, text: q[1].trim() };
  return { level: 0, text: s };
}

/** 裸文本（用于识别封面元信息、比较标题，不含 markdown 强调符） */
function bareText(s: string): string {
  return s.replace(/\*\*([^*]+)\*\*/g, '$1').replace(/\*\*/g, '').trim();
}

export function countTodo(text: string): number {
  return (text.match(/【待补[:：][^】]*】|【待补】/g) || []).length;
}

export function parseDraft(text: string): DraftBlock[] {
  const rawLines = text.replace(/\r\n?/g, '\n').split('\n');
  const blocks: DraftBlock[] = [];
  const n = rawLines.length;
  let i = 0;

  /* ── 1) 封面区：从第一个非空行开始，遇到正文标题即结束 ── */
  while (i < n && !rawLines[i].trim()) i++;
  let sawTitle = false;
  for (; i < n; i++) {
    const raw = rawLines[i];
    const s = raw.trim();
    if (!s) continue;
    if (RE_HR.test(s)) {
      if (sawTitle) {
        blocks.push({ k: 'hr' });
        i++;
      }
      break;
    }
    const { level, text } = stripLead(s);
    const bare = bareText(text);
    if (RE_COVER_TITLE.test(bare.replace(/\s+/g, ''))) {
      blocks.push({ k: 'coverTitle', text: bare });
      sawTitle = true;
      continue;
    }
    if (sawTitle && (level === 2 || level === 3) && bare.length <= 60 && !RE_H1_CN.test(bare)) {
      blocks.push({ k: 'coverSubtitle', text });
      continue;
    }
    if (RE_COVER_META.test(bare) && bare.length <= 140) {
      blocks.push({ k: 'coverMeta', text });
      sawTitle = true;
      continue;
    }
    break;
  }
  if (!sawTitle) {
    blocks.length = 0;
    i = 0;
    while (i < n && !rawLines[i].trim()) i++;
  }

  /* ── 2) 正文区 ── */
  let inToc = false;
  let tableRows: DraftTableRow[] = [];
  let cur: DraftTableRow | null = null;

  const pushCur = () => {
    if (cur && (cur.item || cur.req || cur.resp || cur.dev)) tableRows.push(cur);
    cur = null;
  };
  const flushTable = () => {
    pushCur();
    if (tableRows.length) {
      blocks.push({ k: 'table', rows: tableRows });
      tableRows = [];
    }
  };

  for (; i < n; i++) {
    const raw = rawLines[i];
    const s = raw.trim();

    if (!s) {
      /* 空行：结束当前响应表行（同一张表仍可接下一行） */
      if (cur) pushCur();
      continue;
    }

    /* Markdown 管线表：连续以 | 开头/结尾的行 */
    if (/^\|.*\|$/.test(s)) {
      flushTable();
      const rows: string[][] = [];
      for (; i < n; i++) {
        const t = rawLines[i].trim();
        if (!/^\|.*\|$/.test(t)) {
          i--;
          break;
        }
        if (RE_MD_TABLE_SEP.test(t.replace(/\s/g, ''))) continue;
        rows.push(t.replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim()));
      }
      if (rows.length) blocks.push({ k: 'mdtable', head: rows[0], rows: rows.slice(1) });
      continue;
    }

    /* 响应表：「序号X：项目名」+ 招标文件要求 / 我方响应 / 偏离情况 */
    const mn = s.match(RE_TABLE_NO);
    if (mn) {
      pushCur();
      cur = { no: `序号${mn[1]}`, item: mn[2].trim(), req: '', resp: '', dev: '' };
      continue;
    }
    if (cur) {
      const mf = bareText(s).match(RE_TABLE_FIELD);
      if (mf) {
        if (mf[1] === '招标文件要求') cur.req = mf[2].trim();
        else if (mf[1] === '我方响应') cur.resp = mf[2].trim();
        else cur.dev = mf[2].trim();
        continue;
      }
    }
    if (tableRows.length || cur) flushTable();

    if (RE_HR.test(s)) {
      if (inToc) inToc = false;
      blocks.push({ k: 'hr' });
      continue;
    }

    const { level, text } = stripLead(s);
    if (!text) continue;
    const bare = bareText(text);

    /* 目录：标题为「目录」进入目录状态，直到遇到分隔线/正文标题 */
    if (level > 0 && bare.replace(/\s+/g, '') === '目录') {
      inToc = true;
      blocks.push({ k: 'tocTitle', text: bare });
      continue;
    }
    if (inToc) {
      if ((RE_ORDERED.test(bare) || RE_BULLET.test(bare)) && bare.length <= 60) {
        blocks.push({ k: 'toc', text: bare });
        continue;
      }
      if (level > 0 || RE_H1_CN.test(bare)) inToc = false;
    }

    if (level === 1) {
      blocks.push({ k: 'h1', text });
      continue;
    }
    if (level === 2) {
      blocks.push({ k: 'h2', text });
      continue;
    }
    if (level >= 3) {
      blocks.push({ k: 'h3', text });
      continue;
    }

    if (RE_BULLET.test(bare)) {
      blocks.push({ k: 'li', text: bare.replace(RE_BULLET, '') });
      continue;
    }
    if (RE_H1_CN.test(bare) && bare.length <= 44) {
      blocks.push({ k: 'h1', text: bare });
      continue;
    }
    if (RE_H2_CN.test(bare) && bare.length <= 26 && !/[。；;，,]$/.test(bare)) {
      blocks.push({ k: 'h2', text: bare });
      continue;
    }
    if (RE_ORDERED.test(bare)) {
      if (bare.length <= 28 && !/[。；;，,]$/.test(bare)) blocks.push({ k: 'h3', text: bare });
      else blocks.push({ k: 'li', text: bare });
      continue;
    }
    if (/^致\s*[:：]/.test(bare)) {
      blocks.push({ k: 'p', text, noIndent: true });
      continue;
    }
    blocks.push({ k: 'p', text });
  }
  flushTable();
  return blocks;
}

/* ── 行内：**加粗** 与【待补：…】高亮 ───────────────────────────── */

function renderInline(text: string): ReactNode {
  const out: ReactNode[] = [];
  const re = /【待补[:：][^】]*】|【待补】|\*\*([^*]+)\*\*/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let k = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    if (m[0].startsWith('**')) {
      out.push(
        <strong key={`b${k++}`} className="font-semibold">
          {m[1]}
        </strong>,
      );
    } else {
      out.push(
        <span key={`m${k++}`} className="mx-0.5 rounded-sm bg-amber-100 px-1 py-px text-[0.92em] font-medium text-amber-800">
          {m[0]}
        </span>,
      );
    }
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out.length ? out : text;
}

const SERIF = "'FangSong','STFangsong','KaiTi','SimSun',serif";
const SANS = "'SimHei','Heiti SC','Microsoft YaHei',sans-serif";
const TBL_BORDER = '1px solid #b6bcc4';

export function DraftFormattedView({ text }: { text: string }) {
  const blocks = useMemo(() => parseDraft(text), [text]);
  return (
    <div className="mt-4 max-h-[72vh] overflow-y-auto rounded-lg border border-navy-900/[0.10] bg-[#eceae5] px-2 py-3 sm:px-6 sm:py-6">
      <article
        aria-label="标书正文排版预览"
        className="mx-auto max-w-[820px] rounded-[2px] bg-white px-6 py-8 text-[#191919] shadow-[0_2px_10px_rgba(15,23,42,0.12)] sm:px-14 sm:py-14"
        style={{ fontFamily: SERIF, fontSize: 15, lineHeight: 1.95 }}
      >
        {blocks.map((b, idx) => {
          switch (b.k) {
            case 'coverTitle':
              return (
                <h1
                  key={idx}
                  style={{ fontFamily: SANS, fontSize: 27, fontWeight: 700, letterSpacing: '0.32em', textAlign: 'center', lineHeight: 1.5, margin: '8px 0 18px' }}
                >
                  {b.text}
                </h1>
              );
            case 'coverSubtitle':
              return (
                <p key={idx} className="text-center font-semibold" style={{ fontSize: 18, lineHeight: 1.7, margin: '0 0 22px' }}>
                  {renderInline(b.text)}
                </p>
              );
            case 'coverMeta':
              return (
                <p key={idx} className="text-center" style={{ fontSize: 15, lineHeight: 2.15, margin: 0, letterSpacing: 0.3 }}>
                  {renderInline(b.text)}
                </p>
              );
            case 'tocTitle':
              return (
                <h2
                  key={idx}
                  style={{ fontFamily: SANS, fontSize: 18, fontWeight: 700, letterSpacing: '0.3em', textAlign: 'center', margin: '18px 0 14px' }}
                >
                  {b.text}
                </h2>
              );
            case 'toc':
              return (
                <p key={idx} style={{ fontSize: 14.5, lineHeight: 2.05, margin: '0 0 0 12%', textDecoration: 'underline', textDecorationColor: 'rgba(0,0,0,0.18)', textUnderlineOffset: 5 }}>
                  {renderInline(b.text)}
                </p>
              );
            case 'h1':
              return (
                <h2 key={idx} style={{ fontFamily: SANS, fontSize: 17.5, fontWeight: 700, lineHeight: 1.65, margin: '28px 0 10px' }}>
                  {renderInline(b.text)}
                </h2>
              );
            case 'h2':
              return (
                <h3 key={idx} style={{ fontFamily: SANS, fontSize: 15.5, fontWeight: 700, lineHeight: 1.7, margin: '16px 0 6px' }}>
                  {renderInline(b.text)}
                </h3>
              );
            case 'h3':
              return (
                <h4 key={idx} style={{ fontFamily: SANS, fontSize: 15, fontWeight: 700, lineHeight: 1.7, margin: '12px 0 4px' }}>
                  {renderInline(b.text)}
                </h4>
              );
            case 'li':
              return (
                <p key={idx} style={{ margin: '2px 0', paddingLeft: '2em', textIndent: '-2em' }}>
                  {renderInline(b.text)}
                </p>
              );
            case 'p':
              return (
                <p key={idx} style={{ margin: '3px 0', textIndent: b.noIndent ? 0 : '2em', textAlign: 'justify' }}>
                  {renderInline(b.text)}
                </p>
              );
            case 'hr':
              return <hr key={idx} style={{ border: 0, borderTop: '1px solid rgba(15,23,42,0.12)', margin: '20px 0' }} />;
            case 'table':
              return (
                <div key={idx} className="my-4 overflow-x-auto">
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontFamily: SERIF, fontSize: 13, lineHeight: 1.75 }}>
                    <thead>
                      <tr>
                        {['技术参数项', '招标文件要求', '我方响应', '偏离情况'].map((h, hi) => (
                          <th
                            key={h}
                            style={{
                              border: TBL_BORDER,
                              background: '#f2f3f5',
                              fontFamily: SANS,
                              fontWeight: 700,
                              padding: '5px 8px',
                              textAlign: 'left',
                              width: hi === 0 ? '25%' : hi === 3 ? '13%' : '31%',
                            }}
                          >
                            {h}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {b.rows.map((r, ri) => (
                        <tr key={ri}>
                          <td style={{ border: TBL_BORDER, padding: '5px 8px', verticalAlign: 'top' }}>
                            <span style={{ display: 'block', fontSize: 11, color: '#6b7280', lineHeight: 1.5 }}>{r.no}</span>
                            <span style={{ fontWeight: 600 }}>{renderInline(r.item)}</span>
                          </td>
                          <td style={{ border: TBL_BORDER, padding: '5px 8px', verticalAlign: 'top' }}>{renderInline(r.req || '（未填）')}</td>
                          <td style={{ border: TBL_BORDER, padding: '5px 8px', verticalAlign: 'top' }}>{renderInline(r.resp || '（未填）')}</td>
                          <td style={{ border: TBL_BORDER, padding: '5px 8px', verticalAlign: 'top' }}>{renderInline(r.dev || '（未填）')}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              );
            case 'mdtable': {
              const cols = Math.max(1, b.head.length);
              return (
                <div key={idx} className="my-4 overflow-x-auto">
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontFamily: SERIF, fontSize: 13, lineHeight: 1.75 }}>
                    <thead>
                      <tr>
                        {Array.from({ length: cols }).map((_, hi) => (
                          <th
                            key={hi}
                            style={{ border: TBL_BORDER, background: '#f2f3f5', fontFamily: SANS, fontWeight: 700, padding: '5px 8px', textAlign: 'left' }}
                          >
                            {renderInline(b.head[hi] ?? '')}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {b.rows.map((r, ri) => (
                        <tr key={ri}>
                          {Array.from({ length: cols }).map((_, ci) => (
                            <td key={ci} style={{ border: TBL_BORDER, padding: '5px 8px', verticalAlign: 'top' }}>
                              {renderInline(r[ci] ?? '')}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              );
            }
            default:
              return null;
          }
        })}
        {blocks.length === 0 && <p className="text-center text-muted-foreground">正文为空</p>}
      </article>
    </div>
  );
}

/* ── 导出 Word（.doc，HTML 版；Word/WPS 可直接打开继续排版）────────── */

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function inlineHtml(text: string): string {
  return esc(text)
    .replace(/【待补[:：][^】]*】|【待补】/g, (m) => `<span class="bu">${m}</span>`)
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
}

export function draftDocHtml(title: string, text: string): string {
  const blocks = parseDraft(text);
  const body = blocks
    .map((b) => {
      switch (b.k) {
        case 'coverTitle':
          return `<h1 class="cover-title">${inlineHtml(b.text)}</h1>`;
        case 'coverSubtitle':
          return `<p class="cover-sub">${inlineHtml(b.text)}</p>`;
        case 'coverMeta':
          return `<p class="cover-meta">${inlineHtml(b.text)}</p>`;
        case 'tocTitle':
          return `<h2 class="toc-title">${inlineHtml(b.text)}</h2>`;
        case 'toc':
          return `<p class="toc">${inlineHtml(b.text)}</p>`;
        case 'h1':
          return `<h2>${inlineHtml(b.text)}</h2>`;
        case 'h2':
          return `<h3>${inlineHtml(b.text)}</h3>`;
        case 'h3':
          return `<h4>${inlineHtml(b.text)}</h4>`;
        case 'li':
          return `<p class="li">${inlineHtml(b.text)}</p>`;
        case 'p':
          return `<p${b.noIndent ? ' class="noindent"' : ''}>${inlineHtml(b.text)}</p>`;
        case 'hr':
          return '<hr/>';
        case 'table':
          return `<table><thead><tr><th style="width:25%">技术参数项</th><th style="width:31%">招标文件要求</th><th style="width:31%">我方响应</th><th style="width:13%">偏离情况</th></tr></thead><tbody>${b.rows
            .map(
              (r) =>
                `<tr><td><span class="tno">${inlineHtml(r.no)}</span><br/><b>${inlineHtml(r.item)}</b></td><td>${inlineHtml(
                  r.req || '（未填）',
                )}</td><td>${inlineHtml(r.resp || '（未填）')}</td><td>${inlineHtml(r.dev || '（未填）')}</td></tr>`,
            )
            .join('')}</tbody></table>`;
        case 'mdtable': {
          const cols = Math.max(1, b.head.length);
          const head = `<tr>${Array.from({ length: cols })
            .map((_, ci) => `<th>${inlineHtml(b.head[ci] ?? '')}</th>`)
            .join('')}</tr>`;
          const rows = b.rows
            .map((r) => `<tr>${Array.from({ length: cols }).map((_, ci) => `<td>${inlineHtml(r[ci] ?? '')}</td>`).join('')}</tr>`)
            .join('');
          return `<table><thead>${head}</thead><tbody>${rows}</tbody></table>`;
        }
        default:
          return '';
      }
    })
    .join('\n');

  return `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word" xmlns="http://www.w3.org/TR/REC-html40">
<head>
<meta charset="utf-8"/>
<title>${esc(title || '投标文件')}</title>
<!--[if gte mso 9]><xml><w:WordDocument><w:View>Print</w:View><w:Zoom>100</w:Zoom></w:WordDocument></xml><![endif]-->
<style>
@page WordSection1 { size: 21cm 29.7cm; margin: 2.54cm 3.17cm; }
div.WordSection1 { page: WordSection1; }
body { font-family: 仿宋, FangSong, SimSun, serif; font-size: 14pt; line-height: 1.85; color: #000; margin: 0; }
h1.cover-title { font-family: 黑体, SimHei, sans-serif; font-size: 26pt; font-weight: bold; text-align: center; letter-spacing: 8pt; margin: 12pt 0 18pt; }
p.cover-sub { text-align: center; font-size: 18pt; font-weight: bold; margin: 0 0 18pt; }
p.cover-meta { text-align: center; font-size: 14pt; margin: 0; line-height: 2; }
h2.toc-title { font-family: 黑体, SimHei, sans-serif; font-size: 18pt; font-weight: bold; text-align: center; letter-spacing: 6pt; margin: 16pt 0 12pt; }
p.toc { font-size: 14pt; margin: 0 0 0 18%; line-height: 2; }
h2 { font-family: 黑体, SimHei, sans-serif; font-size: 16pt; font-weight: bold; margin: 16pt 0 6pt; }
h3 { font-family: 黑体, SimHei, sans-serif; font-size: 14pt; font-weight: bold; margin: 10pt 0 4pt; }
h4 { font-family: 黑体, SimHei, sans-serif; font-size: 14pt; font-weight: bold; margin: 8pt 0 4pt; }
p { font-size: 14pt; line-height: 1.85; margin: 0 0 2pt; text-align: justify; text-indent: 2em; }
p.noindent { text-indent: 0; }
p.li { padding-left: 2em; text-indent: -2em; margin: 0 0 2pt; }
hr { border: 0; border-top: 1px solid #bbb; margin: 12pt 0; }
table { width: 100%; border-collapse: collapse; font-size: 10.5pt; line-height: 1.6; margin: 8pt 0; }
th, td { border: 1px solid #666; padding: 4pt 5pt; vertical-align: top; text-align: left; }
th { background: #f2f2f2; font-family: 黑体, SimHei, sans-serif; }
span.tno { font-size: 8.5pt; color: #666; }
span.bu { background: #ffefc2; color: #7a4500; font-weight: bold; }
</style>
</head>
<body><div class="WordSection1">
${body}
</div></body>
</html>`;
}

export function downloadDraftDoc(title: string, text: string): void {
  const html = draftDocHtml(title, text);
  const blob = new Blob(['\ufeff', html], { type: 'application/msword;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  const safe = (title || '投标项目').replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 60);
  a.download = `标书正文-${safe}.doc`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
