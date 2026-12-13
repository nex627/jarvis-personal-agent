// 轻量 Markdown 渲染 —— 只覆盖引擎实际会吐的语法，不引第三方包
// （web/node_modules 是指向主仓的 junction，装包会踩本机小文件瓶颈）。
//
// 安全边界：全程走 React 节点，**不用 dangerouslySetInnerHTML**，
// 因此模型输出里的 <script>/<img onerror> 只会被当成文字渲染。
// 支持的块级：``` 代码块 / # 标题 / - 无序列表 / 1. 有序列表 / > 引用 / 空行分段
// 支持的行内：`code` / **粗体** / [文字](http(s) 链接)

import type { ReactNode } from 'react';

const INLINE = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(\[[^\]\n]+\]\((?:https?:\/\/)[^)\s]+\))/g;

function inlineNodes(text: string, keyPrefix: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let i = 0;
  INLINE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = INLINE.exec(text)) !== null) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const token = m[0];
    const key = `${keyPrefix}-i${i++}`;
    if (token.startsWith('`')) {
      out.push(
        <code key={key} className="rounded bg-muted px-1 py-0.5 font-mono text-[12px] text-foreground">
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith('**')) {
      out.push(<strong key={key} className="font-semibold text-foreground">{token.slice(2, -2)}</strong>);
    } else {
      const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token);
      if (link) {
        out.push(
          <a key={key} href={link[2]} target="_blank" rel="noreferrer" className="text-primary underline underline-offset-2">
            {link[1]}
          </a>,
        );
      } else {
        out.push(token);
      }
    }
    last = m.index + token.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

export function Markdown({ text }: { text: string }) {
  const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
  const blocks: ReactNode[] = [];
  let buf: string[] = [];
  let i = 0;
  let k = 0;

  const flushParagraph = () => {
    if (!buf.length) return;
    const body = buf.join('\n');
    buf = [];
    blocks.push(
      <p key={`p${k++}`} className="whitespace-pre-wrap break-words">
        {inlineNodes(body, `p${k}`)}
      </p>,
    );
  };

  while (i < lines.length) {
    const line = lines[i];

    // 代码块
    const fence = /^\s*```/.exec(line);
    if (fence) {
      flushParagraph();
      const code: string[] = [];
      i += 1;
      while (i < lines.length && !/^\s*```/.test(lines[i])) code.push(lines[i++]);
      i += 1; // 跳掉收尾的 ```
      blocks.push(
        <pre key={`c${k++}`} className="overflow-x-auto rounded-lg border border-border bg-muted/60 px-3 py-2.5 text-[12px] leading-[1.7]">
          <code className="font-mono">{code.join('\n')}</code>
        </pre>,
      );
      continue;
    }

    // 标题
    const h = /^(#{1,3})\s+(.*)$/.exec(line);
    if (h) {
      flushParagraph();
      const level = h[1].length;
      const cls = level === 1 ? 'text-[16px]' : level === 2 ? 'text-[15px]' : 'text-[14px]';
      blocks.push(
        <p key={`h${k++}`} className={`${cls} font-semibold leading-[1.5] text-foreground`}>
          {inlineNodes(h[2], `h${k}`)}
        </p>,
      );
      i += 1;
      continue;
    }

    // 列表（连续行合成一个列表）
    const isUl = /^\s*[-*•]\s+/.test(line);
    const isOl = /^\s*\d+[.)]\s+/.test(line);
    if (isUl || isOl) {
      flushParagraph();
      const items: string[] = [];
      while (i < lines.length && (isUl ? /^\s*[-*•]\s+/ : /^\s*\d+[.)]\s+/).test(lines[i])) {
        items.push(lines[i].replace(isUl ? /^\s*[-*•]\s+/ : /^\s*\d+[.)]\s+/, ''));
        i += 1;
      }
      const ListTag = isUl ? 'ul' : 'ol';
      blocks.push(
        <ListTag
          key={`l${k++}`}
          className={`space-y-1 pl-5 ${isUl ? 'list-disc' : 'list-decimal'} marker:text-muted-foreground`}
        >
          {items.map((it, idx) => (
            <li key={idx} className="break-words">{inlineNodes(it, `l${k}-${idx}`)}</li>
          ))}
        </ListTag>,
      );
      continue;
    }

    // 引用
    if (/^\s*>\s?/.test(line)) {
      flushParagraph();
      const quote: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) quote.push(lines[i++].replace(/^\s*>\s?/, ''));
      blocks.push(
        <blockquote key={`q${k++}`} className="border-l-2 border-border pl-3 text-muted-foreground">
          {inlineNodes(quote.join('\n'), `q${k}`)}
        </blockquote>,
      );
      continue;
    }

    if (!line.trim()) {
      flushParagraph();
      i += 1;
      continue;
    }

    buf.push(line);
    i += 1;
  }
  flushParagraph();

  return <div className="space-y-2.5">{blocks}</div>;
}
