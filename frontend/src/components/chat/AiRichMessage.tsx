'use client';

import React from 'react';

interface AiRichMessageProps {
  content: string;
  className?: string;
}

function isSafeUrl(url: string): boolean {
  const trimmed = url.trim().toLowerCase();
  return (
    trimmed.startsWith('https://') ||
    trimmed.startsWith('http://') ||
    trimmed.startsWith('mailto:') ||
    trimmed.startsWith('tel:') ||
    trimmed.startsWith('/')
  );
}

/**
 * Renders inline markdown tokens safely into React nodes (bold, italic, inline code, links, bare URLs).
 * Zero dangerouslySetInnerHTML.
 */
function renderInline(text: string, keyPrefix: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  // Order matters: markdown links, inline code, bold, italic, bare URLs
  const tokenRegex =
    /(\[([^\]]+)\]\(([^)\s]+)\)|`([^`]+)`|\*\*([^*]+)\*\*|\*([^*]+)\*|(https?:\/\/[^\s<)]+))/g;

  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let idx = 0;

  while ((match = tokenRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }

    const key = `${keyPrefix}-i-${idx++}`;
    if (match[2] && match[3]) {
      // [label](url)
      const label = match[2];
      const href = match[3];
      if (isSafeUrl(href)) {
        const isExternal = href.startsWith('http');
        nodes.push(
          <a
            key={key}
            href={href}
            target={isExternal ? '_blank' : undefined}
            rel={isExternal ? 'noopener noreferrer' : undefined}
            className="text-[#0D1B3D] font-medium underline underline-offset-2 decoration-[#0D1B3D]/35 hover:decoration-[#0D1B3D] transition-colors"
          >
            {label}
          </a>
        );
      } else {
        nodes.push(label);
      }
    } else if (match[4]) {
      // `code`
      nodes.push(
        <code
          key={key}
          className="px-1.5 py-0.5 rounded bg-[#F3F2EE] text-[#0D1B3D] font-mono text-[0.88em]"
        >
          {match[4]}
        </code>
      );
    } else if (match[5]) {
      // **bold**
      nodes.push(
        <strong key={key} className="font-semibold text-[#0D1B3D]">
          {match[5]}
        </strong>
      );
    } else if (match[6]) {
      // *italic*
      nodes.push(
        <em key={key} className="italic">
          {match[6]}
        </em>
      );
    } else if (match[7]) {
      // bare https:// URL
      const href = match[7].replace(/[.,;:!?]+$/, '');
      const trailing = match[7].slice(href.length);
      nodes.push(
        <React.Fragment key={key}>
          <a
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className="text-[#0D1B3D] font-medium underline underline-offset-2 decoration-[#0D1B3D]/35 hover:decoration-[#0D1B3D] break-all"
          >
            {href}
          </a>
          {trailing}
        </React.Fragment>
      );
    }

    lastIndex = tokenRegex.lastIndex;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }

  return nodes.length > 0 ? nodes : [text];
}

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('|')) return false;
  const cells = trimmed
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => c.trim());
  return cells.length >= 2 && cells.every((c) => /^:?-{2,}:?$/.test(c));
}

function parseTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => c.trim());
}

/**
 * Editorial, ChatGPT/Claude-grade Markdown renderer for Zalisk AI replies.
 * Supports headings, paragraphs, bullet/numbered lists, GFM tables, callouts (>), bold, italic, code & safe links.
 */
export const AiRichMessage: React.FC<AiRichMessageProps> = ({ content, className = '' }) => {
  const cleanContent = String(content || '').replace(/\r\n/g, '\n').trim();
  if (!cleanContent) return null;

  const lines = cleanContent.split('\n');
  const blocks: React.ReactNode[] = [];
  let i = 0;
  let blockIdx = 0;

  while (i < lines.length) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();

    // Skip blank lines
    if (!trimmed) {
      i += 1;
      continue;
    }

    // 1. Markdown Table
    if (
      trimmed.includes('|') &&
      i + 1 < lines.length &&
      isTableSeparator(lines[i + 1])
    ) {
      const headers = parseTableRow(trimmed);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim().includes('|') && lines[i].trim() !== '') {
        rows.push(parseTableRow(lines[i]));
        i += 1;
      }
      const key = `tbl-${blockIdx++}`;
      blocks.push(
        <div
          key={key}
          className="my-2 overflow-x-auto rounded-lg border border-[#E5E4DF] bg-white"
        >
          <table className="w-full text-left border-collapse text-[12px]">
            <thead>
              <tr className="bg-[#F6F5F1] border-b border-[#E5E4DF]">
                {headers.map((h, hIdx) => (
                  <th
                    key={`${key}-h-${hIdx}`}
                    className="px-2.5 py-1.5 font-semibold text-[#0D1B3D] whitespace-nowrap"
                  >
                    {renderInline(h, `${key}-h-${hIdx}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EFECE6]">
              {rows.map((row, rIdx) => (
                <tr key={`${key}-r-${rIdx}`}>
                  {headers.map((_, cIdx) => (
                    <td key={`${key}-c-${rIdx}-${cIdx}`} className="px-2.5 py-1.5 text-slate-700">
                      {renderInline(row[cIdx] || '', `${key}-c-${rIdx}-${cIdx}`)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
      continue;
    }

    // 2. Headings (#, ##, ###)
    const headingMatch = trimmed.match(/^(#{1,3})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const text = headingMatch[2];
      const key = `hd-${blockIdx++}`;
      blocks.push(
        <p
          key={key}
          className={`font-semibold text-[#0D1B3D] tracking-[-0.01em] ${
            level === 1
              ? 'text-[14.5px] mt-2 first:mt-0'
              : level === 2
              ? 'text-[13.5px] mt-2 first:mt-0'
              : 'text-[13px] mt-1.5 first:mt-0'
          }`}
        >
          {renderInline(text, key)}
        </p>
      );
      i += 1;
      continue;
    }

    // 3. Callout / Blockquote (> ...)
    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i += 1;
      }
      const key = `bq-${blockIdx++}`;
      blocks.push(
        <div
          key={key}
          className="my-1.5 pl-3 pr-2.5 py-2 rounded-r-lg border-l-2 border-[#0D1B3D]/60 bg-[#F7F6F2] text-slate-700 text-[0.94em] space-y-1"
        >
          {quoteLines.map((ql, qIdx) => (
            <p key={`${key}-${qIdx}`}>{renderInline(ql, `${key}-${qIdx}`)}</p>
          ))}
        </div>
      );
      continue;
    }

    // 4. Unordered list (-, *, •)
    if (/^[-*•]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*•]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*•]\s+/, ''));
        i += 1;
      }
      const key = `ul-${blockIdx++}`;
      blocks.push(
        <ul key={key} className="my-1 space-y-1 pl-4 list-disc marker:text-[#0D1B3D]/55">
          {items.map((item, idx) => (
            <li key={`${key}-${idx}`} className="leading-relaxed">
              {renderInline(item, `${key}-${idx}`)}
            </li>
          ))}
        </ul>
      );
      continue;
    }

    // 5. Ordered list (1. ...)
    if (/^\d+[.)]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+[.)]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+[.)]\s+/, ''));
        i += 1;
      }
      const key = `ol-${blockIdx++}`;
      blocks.push(
        <ol key={key} className="my-1 space-y-1 pl-4 list-decimal marker:text-[#0D1B3D]/60 marker:font-medium">
          {items.map((item, idx) => (
            <li key={`${key}-${idx}`} className="leading-relaxed">
              {renderInline(item, `${key}-${idx}`)}
            </li>
          ))}
        </ol>
      );
      continue;
    }

    // 6. Standard paragraph (group consecutive plain lines)
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !/^(#{1,3})\s+/.test(lines[i].trim()) &&
      !lines[i].trim().startsWith('>') &&
      !/^[-*•]\s+/.test(lines[i].trim()) &&
      !/^\d+[.)]\s+/.test(lines[i].trim()) &&
      !(lines[i].trim().includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1]))
    ) {
      paraLines.push(lines[i].trim());
      i += 1;
    }
    const key = `p-${blockIdx++}`;
    blocks.push(
      <p key={key} className="leading-relaxed">
        {paraLines.map((pl, pIdx) => (
          <React.Fragment key={`${key}-${pIdx}`}>
            {pIdx > 0 && <br />}
            {renderInline(pl, `${key}-${pIdx}`)}
          </React.Fragment>
        ))}
      </p>
    );
  }

  return <div className={`space-y-2 break-words ${className}`}>{blocks}</div>;
};
